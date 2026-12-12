import { BombaLogica } from './BombaLogica.js';
import { clamp, ComponenteFisico } from './BaseComponente.js';
import { ComponentEventPayloads } from '../events/ComponentEventPayloads.js';
import { FonteLogica } from './FonteLogica.js';
import { ValvulaLogica } from './ValvulaLogica.js';
import { cloneFluido, createFluidoFromProperties, mixFluidos } from './Fluido.js';
import { DEFAULT_ATMOSPHERIC_PRESSURE_BAR, EPSILON_FLOW, pressureFromHeadBar } from '../units/HydraulicUnits.js';
import {
    calculateLevelControl,
    createLevelControllerState,
    resetLevelControllerState
} from '../services/LevelController.js';

const TOLERANCIA_ERRO_SATURACAO = -0.02;
const FATOR_EXCESSO_ENTRADA = 1.02;
const U_SAIDA_TOTALMENTE_ABERTA = -0.99;
const ALTURA_UTIL_MINIMA_M = 0.5;
const FATOR_SEGURANCA_VAZAO_BOMBA_SETPOINT = 0.98;
const FATOR_SEGURANCA_VAZAO_FONTE_SETPOINT = 0.98;
const FATOR_DRENAGEM_TRANSITORIA_SETPOINT = 1.01;
const PRESSAO_MINIMA_DIMENSIONAMENTO_BOMBA_BAR = 0.5;
const PRESSAO_MAXIMA_DIMENSIONAMENTO_BOMBA_BAR = 20;
const BANDA_MORTA_SETPOINT_NORMALIZADA = 0.0025;
const BANDA_REATIVACAO_SETPOINT_NORMALIZADA = 0.0075;
const TEMPO_MINIMO_ALERTA_SATURACAO_S = 1.5;
export const TIPO_TANQUE_ATMOSFERICO = 'atmosferico';
export const TIPO_TANQUE_FECHADO = 'fechado';
const VOLUME_GAS_MINIMO_FRACAO = 0.02;
// PSV ideal do vaso fechado (bar manométrica): valor didático para tanques novos, editável na aba Avançado.
export const PRESSAO_ALIVIO_PADRAO_BAR = 10;

export class TanqueLogico extends ComponenteFisico {
    constructor(id, tag, x, y) {
        super(id, tag, x, y);
        this.capacidadeMaxima = 1000.0;
        this.volumeAtual = 0;
        this.lastQin = 0;
        this.lastQout = 0;
        this.alturaUtilMetros = 2.4;
        this.coeficienteSaida = 0.82;
        this.alturaBocalEntradaM = 2.2;
        this.alturaBocalSaidaM = 0.1;
        this.volumeInicial = 0;
        this.pressaoFundoBar = 0;
        // Padrão aberto (decisão do usuário, 2026-11-11); o tipo fica na aba Avançado.
        this.tipoTanque = TIPO_TANQUE_ATMOSFERICO;
        this.pressaoPreCargaBar = 0.5;
        // PSV ideal do vaso fechado: ao atingir este set (bar manométrica) a pressão do gás para e o excedente sai
        // como alívio contabilizado. null = sem PSV (o vaso enche até a trava hidráulica).
        this.pressaoAlivioBar = PRESSAO_ALIVIO_PADRAO_BAR;
        this.vazaoAlivioLps = 0;
        // Idealizações opcionais (aba Avançado): desligadas, o tanque se aproxima do vaso
        // passante do DWSIM estacionário, sem coluna de líquido nem perdas singulares nos bocais.
        // As perdas nos bocais vêm desligadas, como no DWSIM, que só as tem como acessório do cano.
        this.considerarColunaLiquido = true;
        this.considerarPerdasBocais = false;
        // Aba Avançado: perdas na velocidade do bocal (diametroConexaoM) e não na do cano.
        this.usarGeometriaBocal = false;
        this.vazaoTransbordoLps = 0;
        this.fluidoConteudo = createFluidoFromProperties();
        this.setpointAtivo = false;
        this.setpoint = 50;
        this.kp = 4;
        this.ki = 0.6;
        this.kd = 0;
        this.alertaSaturacao = null;
        this._levelControllerState = createLevelControllerState();
        this._ultimoEstadoControle = {
            u: 0,
            erro: 0,
            emRepouso: false,
            integral: 0,
            derivativo: 0
        };
        this._valvulasControleNivel = new Set();
        this._bombasMantidasControleNivel = new Map();
        this._tempoCandidatoSaturacao = 0;
    }

    // Vaso fechado com o toggle "Tanque real" desligado (padrão): passante, como o tanque do DWSIM
    // estacionário (P saída = P entrada, sem acúmulo). Pré-carga, PSV e controle de nível não atuam.
    // Ligado, vale o colchão de gás (Boyle). O tanque aberto não muda (≈ tanque dinâmico do DWSIM).
    // `usarTanqueReal` opcional: quem já tem o contexto (solver, métricas) passa a flag e evita montar outro.
    isPassante(usarTanqueReal = undefined) {
        if (this.tipoTanque !== TIPO_TANQUE_FECHADO) return false;
        const real = usarTanqueReal ?? this.getSimulationContext?.()?.usarTanqueReal;
        return real !== true;
    }

    // Ao entrar no modo passante (toggle desligado ou tipo trocado para fechado, inclusive com a simulação
    // pausada), devolve os atuadores capturados pelo controle de nível ao comando manual. Ao sair dele com o
    // controle ligado, recaptura as bombas na hora: pausada, nenhum tick do controlador faria isso, e o
    // painel deixaria editar à mão uma bomba que o PID trava ao dar play.
    sincronizarModoPassante() {
        if (!this.isPassante()) {
            if (this.isControleNivelAtuante()) {
                this._sincronizarBombasMantidasControleNivel(this.getAtuadoresControleNivel().bombas);
            }
            return;
        }
        // Sem nível variável não há PSV nem ladrão atuando (o passo do passante também zera os dois).
        this.vazaoAlivioLps = 0;
        this.vazaoTransbordoLps = 0;
        if (this._valvulasControleNivel.size > 0 || this._bombasMantidasControleNivel.size > 0) {
            this._liberarValvulasControleNivel();
            this._liberarBombasControleNivel();
        }
        this.resetControlador();
    }

    // O controle de nível só atua com nível variável: no passante o volume é constante.
    isControleNivelAtuante() {
        return this.setpointAtivo === true && !this.isPassante();
    }

    getNivelNormalizado() {
        return this.capacidadeMaxima > 0 ? clamp(this.volumeAtual / this.capacidadeMaxima, 0, 1) : 0;
    }

    getSetpointNormalizado() {
        return clamp(this.setpoint / 100, 0, 1);
    }

    normalizarAlturaUtil() {
        const alturaUtil = Number(this.alturaUtilMetros);
        this.alturaUtilMetros = Number.isFinite(alturaUtil) && alturaUtil >= ALTURA_UTIL_MINIMA_M
            ? alturaUtil
            : ALTURA_UTIL_MINIMA_M;
        return this.alturaUtilMetros;
    }

    getAlturaLiquidoParaNivelM(nivelNormalizado) {
        return clamp(nivelNormalizado, 0, 1) * this.normalizarAlturaUtil();
    }

    getAlturaLiquidoM() {
        return this.getAlturaLiquidoParaNivelM(this.getNivelNormalizado());
    }

    getVolumeMinimoSaidaL(considerarAlturaBocal = true) {
        if (this.capacidadeMaxima <= 0 || !considerarAlturaBocal) return 0;
        this.normalizarAlturasBocais();
        return clamp(this.alturaBocalSaidaM / this.normalizarAlturaUtil(), 0, 1) * this.capacidadeMaxima;
    }

    getVolumeDisponivelSaidaL(considerarAlturaBocal = true) {
        if (this.capacidadeMaxima <= 0) return 0;
        return Math.max(0, this.volumeAtual - this.getVolumeMinimoSaidaL(considerarAlturaBocal));
    }

    // Vaso fechado: o colchão de gás não comprime abaixo do piso de VOLUME_GAS_MINIMO_FRACAO. Nesse
    // ponto o vaso está cheio de líquido (trava hidráulica) e só entra o que sai; o solver global usa
    // este volume como parede do colchão. Tanque aberto: sem limite (o excedente transborda).
    getVolumeMaximoLiquidoL() {
        if (this.tipoTanque !== TIPO_TANQUE_FECHADO) return null;
        return this.capacidadeMaxima * (1 - VOLUME_GAS_MINIMO_FRACAO);
    }

    temLiquidoDisponivelSaida(considerarAlturaBocal = true) {
        // Passante: o que entra sai, sem depender do inventário.
        if (this.isPassante()) return true;
        return this.getVolumeDisponivelSaidaL(considerarAlturaBocal) > EPSILON_FLOW;
    }

    normalizarAlturasBocais() {
        const alturaUtil = this.normalizarAlturaUtil();
        const alturaEntrada = Number(this.alturaBocalEntradaM);
        const alturaSaida = Number(this.alturaBocalSaidaM);
        this.alturaBocalEntradaM = clamp(Number.isFinite(alturaEntrada) ? alturaEntrada : 0, 0, alturaUtil);
        this.alturaBocalSaidaM = clamp(Number.isFinite(alturaSaida) ? alturaSaida : 0, 0, alturaUtil);
    }

    _resolverFluidoHidrostatico(fluido = null) {
        if (fluido) return fluido;
        const context = this.getSimulationContext();
        return context.queries.getComponentFluid?.(this)
            || context.fluidoOperante
            || this.getFluidoConteudo();
    }

    _pressaoColunaBar(alturaM, fluido) {
        if (this.considerarColunaLiquido === false) return 0;
        return pressureFromHeadBar(alturaM, fluido?.densidade);
    }

    getPressaoHidrostaticaParaNivelBar(fluido, nivelNormalizado) {
        const fluidoAtual = this._resolverFluidoHidrostatico(fluido);
        return this._pressaoColunaBar(this.getAlturaLiquidoParaNivelM(nivelNormalizado), fluidoAtual);
    }

    getPressaoHidrostaticaBar(fluido) {
        return this.getPressaoHidrostaticaParaNivelBar(fluido, this.getNivelNormalizado());
    }

    getPressaoDisponivelSaidaParaNivelBar(fluido, nivelNormalizado, considerarAlturaBocal = true) {
        const fluidoAtual = this._resolverFluidoHidrostatico(fluido);
        this.normalizarAlturasBocais();
        const alturaLiquidoM = this.getAlturaLiquidoParaNivelM(nivelNormalizado);
        const headDisponivelM = considerarAlturaBocal
            ? Math.max(0, alturaLiquidoM - this.alturaBocalSaidaM)
            : Math.max(0, alturaLiquidoM);
        return this._pressaoColunaBar(headDisponivelM, fluidoAtual);
    }

    getPressaoDisponivelSaidaBar(fluido, considerarAlturaBocal = true) {
        return this.getPressaoDisponivelSaidaParaNivelBar(
            fluido,
            this.getNivelNormalizado(),
            considerarAlturaBocal
        );
    }

    getBackPressureAtInletParaNivelBar(fluido, nivelNormalizado, considerarAlturaBocal = true) {
        const fluidoAtual = this._resolverFluidoHidrostatico(fluido);
        this.normalizarAlturasBocais();
        if (!considerarAlturaBocal) return 0;

        const alturaLiquidoM = this.getAlturaLiquidoParaNivelM(nivelNormalizado);
        const alturaSubmersaM = Math.max(0, alturaLiquidoM - this.alturaBocalEntradaM);
        return this._pressaoColunaBar(alturaSubmersaM, fluidoAtual);
    }

    getBackPressureAtInletBar(fluido, considerarAlturaBocal = true) {
        return this.getBackPressureAtInletParaNivelBar(
            fluido,
            this.getNivelNormalizado(),
            considerarAlturaBocal
        );
    }

    // Pressão manométrica do gás no topo. Tanque atmosférico: 0. Vaso fechado: colchão de gás
    // isotérmico (Boyle) definido pela pré-carga com o vaso vazio, como em vasos hidropneumáticos.
    getPressaoGasParaNivelBar(fluido = null, nivelNormalizado = this.getNivelNormalizado()) {
        if (this.tipoTanque !== TIPO_TANQUE_FECHADO) return 0;
        const pressaoAtmosfericaBar = Number(this._resolverFluidoHidrostatico(fluido)?.pressaoAtmosfericaBar)
            || DEFAULT_ATMOSPHERIC_PRESSURE_BAR;
        const volumeTotalL = Math.max(EPSILON_FLOW, this.capacidadeMaxima);
        const volumeLiquidoL = clamp(Number(nivelNormalizado) || 0, 0, 1) * volumeTotalL;
        const volumeGasL = Math.max(volumeTotalL * VOLUME_GAS_MINIMO_FRACAO, volumeTotalL - volumeLiquidoL);
        const pressaoPreCargaAbsBar = Math.max(0, (Number(this.pressaoPreCargaBar) || 0) + pressaoAtmosfericaBar);
        return (pressaoPreCargaAbsBar * (volumeTotalL / volumeGasL)) - pressaoAtmosfericaBar;
    }

    getPressaoGasBar(fluido = null) {
        return this.getPressaoGasParaNivelBar(fluido, this.getNivelNormalizado());
    }

    // Set da PSV em vigor (bar manométrica), ou null: só o vaso fechado tem PSV. Um set abaixo da pré-carga
    // aliviaria o próprio gás; sem inventário de gás no modelo, o set efetivo não fica abaixo dela
    // (com set = pré-carga, V_set = 0 e o Boyle em V = 0 dá exatamente o set).
    getPressaoAlivioEfetivaBar() {
        if (this.tipoTanque !== TIPO_TANQUE_FECHADO) return null;
        const set = Number(this.pressaoAlivioBar);
        if (this.pressaoAlivioBar === null || this.pressaoAlivioBar === '' || !Number.isFinite(set)) return null;
        return Math.max(set, Math.max(0, Number(this.pressaoPreCargaBar) || 0));
    }

    // Volume de líquido em que o gás (Boyle) chega ao set da PSV: P_set,abs·V_gás = P_pré,abs·V_total.
    // Acima dele a pressão não sobe mais: o excedente é aliviado. null sem PSV.
    getVolumeAlivioL(fluido = null) {
        const setBar = this.getPressaoAlivioEfetivaBar();
        if (setBar === null) return null;
        const pressaoAtmosfericaBar = Number(this._resolverFluidoHidrostatico(fluido)?.pressaoAtmosfericaBar)
            || DEFAULT_ATMOSPHERIC_PRESSURE_BAR;
        const volumeTotalL = Math.max(0, this.capacidadeMaxima);
        const setAbsBar = setBar + pressaoAtmosfericaBar;
        if (!(setAbsBar > 0)) return 0;
        const preCargaAbsBar = Math.max(0, (Number(this.pressaoPreCargaBar) || 0) + pressaoAtmosfericaBar);
        return clamp(volumeTotalL * (1 - (preCargaAbsBar / setAbsBar)), 0, volumeTotalL);
    }

    getPressaoBocalEntradaParaNivelBar(fluido = null, nivelNormalizado = this.getNivelNormalizado(), considerarAlturaBocal = true) {
        return this.getPressaoGasParaNivelBar(fluido, nivelNormalizado)
            + this.getBackPressureAtInletParaNivelBar(fluido, nivelNormalizado, considerarAlturaBocal);
    }

    getPressaoBocalEntradaBar(fluido = null, considerarAlturaBocal = true) {
        return this.getPressaoBocalEntradaParaNivelBar(fluido, this.getNivelNormalizado(), considerarAlturaBocal);
    }

    getPressaoBocalSaidaParaNivelBar(fluido = null, nivelNormalizado = this.getNivelNormalizado(), considerarAlturaBocal = true) {
        return this.getPressaoGasParaNivelBar(fluido, nivelNormalizado)
            + this.getPressaoDisponivelSaidaParaNivelBar(fluido, nivelNormalizado, considerarAlturaBocal);
    }

    getPressaoBocalSaidaBar(fluido = null, considerarAlturaBocal = true) {
        return this.getPressaoBocalSaidaParaNivelBar(fluido, this.getNivelNormalizado(), considerarAlturaBocal);
    }

    getFluidoConteudo() {
        return this.fluidoConteudo || createFluidoFromProperties();
    }

    getFluidoSaidaAtual(fallback = null) {
        // Passante: sai a mistura que entra (sem a defasagem do CSTR).
        if (this.isPassante()) return this.getFluidoEntradaMisturado(fallback || this.getFluidoConteudo());
        if (this.volumeAtual > EPSILON_FLOW) return this.getFluidoConteudo();
        return this.getFluidoEntradaMisturado(fallback || this.getFluidoConteudo());
    }

    atualizarMisturaConteudo(dt, fluidoEntrada = null, volumeAnteriorL = this.volumeAtual) {
        const entradaVolumeL = Math.max(0, this.lastQin * dt);
        if (entradaVolumeL <= EPSILON_FLOW) return;

        const entrada = fluidoEntrada || this.getFluidoEntradaMisturado(this.getFluidoConteudo());
        const volumeConteudoAnteriorL = Math.max(0, volumeAnteriorL);
        const volumeFinalL = Math.max(0, this.volumeAtual);
        if (volumeFinalL <= EPSILON_FLOW) {
            this.fluidoConteudo = cloneFluido(entrada);
            return;
        }

        const volumeAntigoRetidoL = clamp(volumeFinalL - entradaVolumeL, 0, volumeConteudoAnteriorL);
        const entradaRetidaL = Math.max(0, volumeFinalL - volumeAntigoRetidoL);

        if (entradaRetidaL <= EPSILON_FLOW) return;

        if (volumeAntigoRetidoL <= EPSILON_FLOW) {
            this.fluidoConteudo = cloneFluido(entrada);
            return;
        }

        this.fluidoConteudo = mixFluidos([
            { fluido: this.getFluidoConteudo(), volumeL: volumeAntigoRetidoL },
            { fluido: entrada, volumeL: entradaRetidaL }
        ], this.getFluidoConteudo());
    }

    _coletarAtuadoresDaPerna(componentes) {
        const valvulas = new Set();
        const bombas = new Set();
        const registrar = (componente) => {
            if (componente instanceof ValvulaLogica) valvulas.add(componente);
            else if (componente instanceof BombaLogica) bombas.add(componente);
        };

        componentes.forEach((componente) => {
            registrar(componente);

            if (componente instanceof ValvulaLogica || componente instanceof BombaLogica) {
                componente.inputs.forEach(registrar);
                componente.outputs.forEach(registrar);
            }
        });

        return { valvulas, bombas };
    }

    _coletarComponentesMontanteEntrada() {
        const visitados = new Set();
        const fila = [...this.inputs];
        const fontes = new Set();
        const bombas = new Set();

        while (fila.length > 0) {
            const componente = fila.shift();
            if (!componente || visitados.has(componente.id)) continue;
            visitados.add(componente.id);

            if (componente instanceof FonteLogica) {
                fontes.add(componente);
                continue;
            }

            if (componente instanceof BombaLogica) bombas.add(componente);
            componente.inputs.forEach((entrada) => {
                if (entrada && !visitados.has(entrada.id)) fila.push(entrada);
            });
        }

        return {
            fontes: [...fontes],
            bombas: [...bombas]
        };
    }

    getAtuadoresControleNivel() {
        const entrada = this._coletarAtuadoresDaPerna(this.inputs);
        const saida = this._coletarAtuadoresDaPerna(this.outputs);

        return {
            valvulasEntrada: [...entrada.valvulas],
            valvulasSaida: [...saida.valvulas],
            bombas: [...new Set([...entrada.bombas, ...saida.bombas])]
        };
    }

    _criarAjustesDimensionamentoBombas(bombas, resumoBase) {
        const vazaoLimiteSetpointLps = Math.max(0, resumoBase.vazaoSaidaLimiteSetpointLps);
        if (bombas.length === 0 || vazaoLimiteSetpointLps <= EPSILON_FLOW) return [];

        const vazaoTotalAlvoLps = Math.max(
            EPSILON_FLOW,
            vazaoLimiteSetpointLps * FATOR_SEGURANCA_VAZAO_BOMBA_SETPOINT
        );
        const vazaoPorBombaLps = vazaoTotalAlvoLps / bombas.length;
        const pressaoMinimaPorAlturaBar = Math.max(
            PRESSAO_MINIMA_DIMENSIONAMENTO_BOMBA_BAR,
            resumoBase.pressaoBaseEntradaSetpointBar * 1.2
        );

        return bombas.map((bomba) => {
            const vazaoNominalAtualLps = Math.max(EPSILON_FLOW, Number(bomba.vazaoNominal) || 0);
            const pressaoMaximaAtualBar = Math.max(0, Number(bomba.pressaoMaxima) || 0);
            const pressaoMaximaRecomendadaBar = clamp(
                Math.max(pressaoMaximaAtualBar, pressaoMinimaPorAlturaBar),
                PRESSAO_MINIMA_DIMENSIONAMENTO_BOMBA_BAR,
                PRESSAO_MAXIMA_DIMENSIONAMENTO_BOMBA_BAR
            );

            return {
                bomba,
                bombaId: bomba.id,
                tag: bomba.tag,
                vazaoNominalAtualLps,
                vazaoNominalRecomendadaLps: clamp(vazaoPorBombaLps, EPSILON_FLOW, 500),
                pressaoMaximaAtualBar,
                pressaoMaximaRecomendadaBar,
                acionamentoOperacional: 100,
                motivo: 'A bomba fica operacionalmente fixa em 100%; o dimensionamento limita a vazao que ela consegue entregar ao tanque, sem transformar a bomba em atuador do PA.'
            };
        });
    }

    // A fonte entrega a vazão máxima sempre que a pressão permite, e com cano ideal quase não há perda
    // no caminho: baixar a pressão não reduz a entrada. O que reduz é a vazão especificada (teto da fonte),
    // como a vazão fixada na corrente de entrada do DWSIM.
    _criarAjustesVazaoFontes(fontes, resumoBase) {
        if (
            fontes.length === 0
            || resumoBase.possuiBombasMontante
            || resumoBase.vazaoEntradaAtualLps <= EPSILON_FLOW
        ) {
            return [];
        }

        const vazaoAlvoEntradaLps = Math.max(
            0,
            resumoBase.vazaoSaidaLimiteSetpointLps * FATOR_SEGURANCA_VAZAO_FONTE_SETPOINT
        );
        const fatorVazao = clamp(vazaoAlvoEntradaLps / resumoBase.vazaoEntradaAtualLps, 0, 1);
        if (fatorVazao >= 0.999) return [];

        // Com a simulação rodando, só as fontes que entregam vazão são ajustadas (uma parada não é
        // a causa do excesso nem deve ter o teto zerado). Sem vazões medidas, divide a entrada por igual.
        const fluxoRealFonteLps = (fonte) => Math.max(0, Number(fonte.fluxoReal) || 0);
        const vazoesMedidas = fontes.reduce((soma, fonte) => soma + fluxoRealFonteLps(fonte), 0) > EPSILON_FLOW;
        const fontesAjustaveis = vazoesMedidas
            ? fontes.filter((fonte) => fluxoRealFonteLps(fonte) > EPSILON_FLOW)
            : fontes;

        return fontesAjustaveis.map((fonte) => {
            const vazaoMaximaAtualLps = Math.max(0, Number(fonte.vazaoMaxima) || 0);
            // Cada fonte reduz a própria contribuição pelo mesmo fator, preservando a proporção entre elas.
            const vazaoAtualFonteLps = vazoesMedidas
                ? fluxoRealFonteLps(fonte)
                : resumoBase.vazaoEntradaAtualLps / fontes.length;
            const vazaoMaximaRecomendadaLps = Math.min(
                vazaoMaximaAtualLps,
                Math.max(EPSILON_FLOW, vazaoAtualFonteLps * fatorVazao)
            );

            return {
                fonte,
                fonteId: fonte.id,
                tag: fonte.tag,
                vazaoMaximaAtualLps,
                vazaoMaximaRecomendadaLps,
                fatorReducaoEntrada: fatorVazao,
                vazaoAlvoEntradaLps,
                motivo: 'Sem bomba a montante, o ajuste didatico reduz a vazao maxima da fonte uma unica vez para aproximar a entrada da capacidade fisica de saida no set point.'
            };
        }).filter((ajuste) => ajuste.vazaoMaximaRecomendadaLps < ajuste.vazaoMaximaAtualLps - 1e-6);
    }

    getValvulasDiretasSaidaControleNivel() {
        return this.outputs.filter((componente) => componente instanceof ValvulaLogica);
    }

    getDiagnosticoControleNivel() {
        const valvulasDiretasSaida = this.getValvulasDiretasSaidaControleNivel();
        const podeAtivar = valvulasDiretasSaida.length > 0;

        return {
            podeAtivar,
            valvulasDiretasSaida,
            quantidadeValvulasDiretasSaida: valvulasDiretasSaida.length,
            motivoBloqueio: podeAtivar
                ? ''
                : 'Conecte uma válvula diretamente à saída do tanque para habilitar o controlador de nível.'
        };
    }

    getResumoAjustePressaoSetpoint(
        fluido = this.getSimulationContext().queries.getComponentFluid?.(this) || this.getSimulationContext().fluidoOperante,
        usarAlturaRelativa = this.getSimulationContext().usarAlturaRelativa
    ) {
        const nivelAtual = this.getNivelNormalizado();
        const nivelSetpoint = this.getSetpointNormalizado();
        const qEntradaAtualLps = Math.max(0, this.lastQin);
        const qSaidaAtualLps = Math.max(0, this.lastQout);
        const pressaoSaidaAtualBar = this.getPressaoBocalSaidaParaNivelBar(
            fluido,
            nivelAtual,
            usarAlturaRelativa
        );
        const pressaoSaidaSetpointBar = this.getPressaoBocalSaidaParaNivelBar(
            fluido,
            nivelSetpoint,
            usarAlturaRelativa
        );
        const pressaoBaseEntradaAtualBar = this.getPressaoBocalEntradaParaNivelBar(
            fluido,
            nivelAtual,
            usarAlturaRelativa
        );
        const pressaoBaseEntradaSetpointBar = this.getPressaoBocalEntradaParaNivelBar(
            fluido,
            nivelSetpoint,
            usarAlturaRelativa
        );
        const { fontes, bombas } = this._coletarComponentesMontanteEntrada();
        const possuiBombasMontante = bombas.length > 0;
        // Sem pressão de saída no nível atual nem no setpoint (tanque aberto sem coluna de líquido),
        // a vazão de saída não depende do nível e não precisa ser reduzida.
        const fatorReducaoSaida = pressaoSaidaAtualBar > EPSILON_FLOW
            ? Math.sqrt(Math.max(0, pressaoSaidaSetpointBar / pressaoSaidaAtualBar))
            : (pressaoSaidaSetpointBar > EPSILON_FLOW ? 0 : 1);
        const vazaoSaidaLimiteSetpointLps = qSaidaAtualLps * fatorReducaoSaida;
        const fatorReducaoEntrada = qEntradaAtualLps > EPSILON_FLOW
            ? clamp(vazaoSaidaLimiteSetpointLps / qEntradaAtualLps, 0, 1)
            : 0;

        const resumoBase = {
            usarAlturaRelativa: usarAlturaRelativa === true,
            nivelAtual,
            nivelSetpoint,
            alturaAtualM: this.getAlturaLiquidoParaNivelM(nivelAtual),
            alturaSetpointM: this.getAlturaLiquidoParaNivelM(nivelSetpoint),
            vazaoEntradaAtualLps: qEntradaAtualLps,
            vazaoSaidaAtualLps: qSaidaAtualLps,
            vazaoSaidaLimiteSetpointLps,
            pressaoSaidaAtualBar,
            pressaoSaidaSetpointBar,
            pressaoBaseEntradaAtualBar,
            pressaoBaseEntradaSetpointBar,
            fatorReducaoEntrada,
            possuiBombasMontante,
            quantidadeBombasMontante: bombas.length,
            quantidadeFontesMontante: fontes.length
        };
        const ajustesBomba = this._criarAjustesDimensionamentoBombas(bombas, resumoBase);
        const ajustesFonte = ajustesBomba.length > 0
            ? []
            : this._criarAjustesVazaoFontes(fontes, resumoBase);
        const autoAjustavel = ajustesBomba.length > 0 || ajustesFonte.length > 0;

        return {
            ...resumoBase,
            ajustesFonte,
            ajustesBomba,
            autoAjustavel,
            motivoAutoAjuste: ajustesBomba.length > 0
                ? 'Dimensionamento didatico disponivel: o PA continua atuando somente nas valvulas, e a bomba a montante permanece operacionalmente em 100%, mas sua vazao nominal pode ser ajustada para a capacidade fisica da saida no set point.'
                : ajustesFonte.length > 0
                    ? 'Ajuste didatico disponivel: sem bomba a montante, a vazao maxima da fonte pode ser reduzida uma unica vez para aproximar a entrada da capacidade fisica da saida no set point.'
                    : 'O set point atua somente nas valvulas. Para estabilizar, conecte uma bomba dimensionavel a montante, adicione uma valvula de entrada controlavel ou aumente a capacidade de saida.'
        };
    }

    aplicarAjustePressaoSetpoint() {
        const resumo = this.getResumoAjustePressaoSetpoint();
        if (resumo.ajustesBomba?.length > 0) {
            resumo.ajustesBomba.forEach((ajuste) => {
                ajuste.bomba.vazaoNominal = ajuste.vazaoNominalRecomendadaLps;
                ajuste.bomba.pressaoMaxima = ajuste.pressaoMaximaRecomendadaBar;
                ajuste.bomba.recalcularMetricasDerivadasCurva?.();
                ajuste.bomba.notify(ComponentEventPayloads.state({
                    isOn: ajuste.bomba.isOn,
                    grau: ajuste.bomba.getAcionamentoAlvo?.() ?? ajuste.bomba.grauAcionamento,
                    grauManual: ajuste.bomba.grauAcionamento,
                    grauEfetivo: ajuste.bomba.acionamentoEfetivo,
                    bloqueadaPorSetpoint: ajuste.bomba.estaBloqueadaPorSetpoint?.() === true
                }));
            });

            this.notify(ComponentEventPayloads.setpointAutoPressure({
                tipoAjuste: 'dimensionamento_bomba',
                quantidadeBombas: resumo.ajustesBomba.length
            }));

            return {
                aplicado: true,
                tipoAjuste: 'dimensionamento_bomba',
                quantidadeBombas: resumo.ajustesBomba.length,
                quantidadeFontes: 0,
                motivo: resumo.ajustesBomba.length === 1
                    ? 'Bomba dimensionada para a capacidade fisica de saida no set point.'
                    : 'Bombas dimensionadas para a capacidade fisica de saida no set point.',
                resumo
            };
        }

        if (resumo.ajustesFonte?.length > 0) {
            resumo.ajustesFonte.forEach((ajuste) => {
                ajuste.fonte.definirVazaoMaximaLps(ajuste.vazaoMaximaRecomendadaLps);
                ajuste.fonte.sincronizarMetricasFisicas?.();
                ajuste.fonte.notify(ComponentEventPayloads.state({
                    vazaoMaxima: ajuste.fonte.vazaoMaxima
                }));
            });

            this.notify(ComponentEventPayloads.setpointAutoPressure({
                tipoAjuste: 'vazao_fonte',
                quantidadeFontes: resumo.ajustesFonte.length
            }));

            return {
                aplicado: true,
                tipoAjuste: 'vazao_fonte',
                quantidadeBombas: 0,
                quantidadeFontes: resumo.ajustesFonte.length,
                motivo: resumo.ajustesFonte.length === 1
                    ? 'Vazao maxima da fonte ajustada para a capacidade fisica de saida no set point.'
                    : 'Vazoes maximas das fontes ajustadas para a capacidade fisica de saida no set point.',
                resumo
            };
        }

        return {
            aplicado: false,
            tipoAjuste: 'nenhum',
            quantidadeBombas: 0,
            quantidadeFontes: 0,
            motivo: resumo.motivoAutoAjuste,
            resumo
        };
    }

    _atualizarAlertaSaturacao(fluido, dt = TEMPO_MINIMO_ALERTA_SATURACAO_S) {
        if (!this.setpointAtivo) {
            this.alertaSaturacao = null;
            this._tempoCandidatoSaturacao = 0;
            return;
        }

        const { u, erro } = this._ultimoEstadoControle;
        const resumo = this.getResumoAjustePressaoSetpoint(
            fluido,
            this.getSimulationContext().usarAlturaRelativa
        );
        const entradaExcedeCapacidadeNoSetpoint = resumo.vazaoEntradaAtualLps
            > (resumo.vazaoSaidaLimiteSetpointLps * FATOR_EXCESSO_ENTRADA);
        const drenandoEmDirecaoAoSetpoint = erro < TOLERANCIA_ERRO_SATURACAO
            && resumo.vazaoSaidaAtualLps > (resumo.vazaoEntradaAtualLps * FATOR_DRENAGEM_TRANSITORIA_SETPOINT);
        const candidatoSaturacao = u <= U_SAIDA_TOTALMENTE_ABERTA
            && erro < TOLERANCIA_ERRO_SATURACAO
            && entradaExcedeCapacidadeNoSetpoint
            && !drenandoEmDirecaoAoSetpoint;
        const safeDt = Number.isFinite(dt) && dt > 0
            ? dt
            : TEMPO_MINIMO_ALERTA_SATURACAO_S;

        this._tempoCandidatoSaturacao = candidatoSaturacao
            ? this._tempoCandidatoSaturacao + safeDt
            : 0;
        const saturado = this._tempoCandidatoSaturacao >= TEMPO_MINIMO_ALERTA_SATURACAO_S;

        this.alertaSaturacao = saturado
            ? {
                ativo: true,
                drenandoEmDirecaoAoSetpoint,
                ...resumo
            }
            : null;
    }

    isBombaControladaPorSetpoint(bomba) {
        if (!this.isControleNivelAtuante() || !(bomba instanceof BombaLogica)) return false;
        return this._bombasMantidasControleNivel.has(bomba.id);
    }

    isValvulaControladaPorSetpoint(valvula) {
        if (!this.isControleNivelAtuante() || !(valvula instanceof ValvulaLogica)) return false;
        const atuadores = this.getAtuadoresControleNivel();
        return atuadores.valvulasEntrada.includes(valvula) || atuadores.valvulasSaida.includes(valvula);
    }

    _sincronizarValvulasControleNivel(valvulas) {
        const valvulasAtuais = new Set(valvulas);
        this._valvulasControleNivel.forEach((valvula) => {
            if (!valvulasAtuais.has(valvula)) valvula.liberarControleNivel(this.id);
        });
        this._valvulasControleNivel = valvulasAtuais;
    }

    _sincronizarBombasMantidasControleNivel(bombas) {
        const bombasAtuais = new Set(bombas.map((bomba) => bomba.id));
        [...this._bombasMantidasControleNivel.keys()].forEach((bombaId) => {
            if (!bombasAtuais.has(bombaId)) this._bombasMantidasControleNivel.delete(bombaId);
        });

        bombas.forEach((bomba) => {
            if (this._bombasMantidasControleNivel.has(bomba.id)) return;
            this._bombasMantidasControleNivel.set(bomba.id, true);
            bomba.notify(ComponentEventPayloads.state({
                isOn: bomba.isOn,
                grau: bomba.getAcionamentoAlvo?.() ?? 100,
                grauManual: bomba.grauAcionamento,
                grauEfetivo: bomba.acionamentoEfetivo,
                bloqueadaPorSetpoint: true
            }));
        });
    }

    _liberarValvulasControleNivel(valvulasExtras = []) {
        const valvulas = new Set([...this._valvulasControleNivel, ...valvulasExtras]);
        valvulas.forEach((valvula) => valvula.liberarControleNivel(this.id));
        this._valvulasControleNivel.clear();
    }

    _liberarBombasControleNivel() {
        const bombas = this.getAtuadoresControleNivel().bombas;
        this._bombasMantidasControleNivel.clear();
        bombas.forEach((bomba) => bomba.notify(ComponentEventPayloads.state({
            isOn: bomba.isOn,
            grau: bomba.grauAcionamento,
            grauManual: bomba.grauAcionamento,
            grauEfetivo: bomba.acionamentoEfetivo,
            bloqueadaPorSetpoint: false
        })));
    }

    _desativarControleNivel(atuadoresAntes = this.getAtuadoresControleNivel(), payload = {}) {
        this.setpointAtivo = false;
        this.resetControlador();
        this._liberarValvulasControleNivel([
            ...atuadoresAntes.valvulasEntrada,
            ...atuadoresAntes.valvulasSaida
        ]);
        this._liberarBombasControleNivel();

        this.notify(ComponentEventPayloads.setpointUpdate({
            ativo: false,
            ...payload
        }));

        return {
            ativado: false,
            ...payload
        };
    }

    garantirConsistenciaControleNivel() {
        const diagnostico = this.getDiagnosticoControleNivel();
        if (!this.setpointAtivo || diagnostico.podeAtivar) return diagnostico;

        const atuadoresAntes = this.getAtuadoresControleNivel();
        this._desativarControleNivel(atuadoresAntes, {
            bloqueado: true,
            motivoControle: diagnostico.motivoBloqueio
        });

        return diagnostico;
    }

    setSetpointAtivo(ativo) {
        const atuadoresAntes = this.getAtuadoresControleNivel();
        const desejaAtivar = ativo === true;
        const diagnostico = this.getDiagnosticoControleNivel();

        if (desejaAtivar && !diagnostico.podeAtivar) {
            return this._desativarControleNivel(atuadoresAntes, {
                bloqueado: true,
                motivoControle: diagnostico.motivoBloqueio
            });
        }

        this.setpointAtivo = desejaAtivar;
        this.resetControlador();

        if (this.isControleNivelAtuante()) {
            this._sincronizarBombasMantidasControleNivel(atuadoresAntes.bombas);
        } else if (!this.setpointAtivo) {
            this._liberarValvulasControleNivel([
                ...atuadoresAntes.valvulasEntrada,
                ...atuadoresAntes.valvulasSaida
            ]);
            this._liberarBombasControleNivel();
        }

        this.notify(ComponentEventPayloads.setpointUpdate({
            ativo: this.setpointAtivo,
            bloqueado: false,
            motivoControle: ''
        }));

        return {
            ativado: this.setpointAtivo,
            bloqueado: false,
            motivoControle: ''
        };
    }

    _rodarControlador(dt) {
        this.garantirConsistenciaControleNivel();
        if (!this.setpointAtivo) return;
        // Passante: o nível não muda, e um PI acumularia erro até saturar os atuadores. Os atuadores
        // voltam ao comando manual; o setpoint fica guardado para quando o toggle for ligado.
        if (this.isPassante()) {
            this.sincronizarModoPassante();
            return;
        }

        const atuadores = this.getAtuadoresControleNivel();
        const valvulasControle = [...atuadores.valvulasEntrada, ...atuadores.valvulasSaida];
        const usarRepousoPorBanda = atuadores.valvulasEntrada.length > 0
            && atuadores.valvulasSaida.length > 0;
        const controle = calculateLevelControl({
            setpoint: this.getSetpointNormalizado(),
            measurement: this.getNivelNormalizado(),
            dt,
            kp: this.kp,
            ki: this.ki,
            kd: this.kd,
            state: this._levelControllerState,
            config: {
                deadband: usarRepousoPorBanda ? BANDA_MORTA_SETPOINT_NORMALIZADA : 0,
                reactivationBand: usarRepousoPorBanda ? BANDA_REATIVACAO_SETPOINT_NORMALIZADA : 0,
                outputMin: -1,
                outputMax: 1
            }
        });

        const { u, error: erro, inRest: emRepouso } = controle;
        const grauEntrada = emRepouso ? 0 : Math.max(0, u * 100);
        const grauSaida = emRepouso ? 0 : Math.max(0, -u * 100);
        const intensidadeEntrada = grauEntrada / 100;
        const intensidadeSaida = grauSaida / 100;

        this._ultimoEstadoControle = {
            u,
            erro,
            emRepouso,
            integral: controle.integral,
            derivativo: controle.derivative,
            saturado: controle.saturated
        };
        this._sincronizarValvulasControleNivel(valvulasControle);
        this._sincronizarBombasMantidasControleNivel(atuadores.bombas);

        atuadores.valvulasEntrada.forEach((valvula) => valvula.aplicarControleNivel({
            abertura: grauEntrada,
            intensidade: intensidadeEntrada,
            ownerId: this.id,
            fechamentoImediato: emRepouso
        }));
        atuadores.valvulasSaida.forEach((valvula) => valvula.aplicarControleNivel({
            abertura: grauSaida,
            intensidade: intensidadeSaida,
            ownerId: this.id,
            fechamentoImediato: emRepouso
        }));

        this.notify(ComponentEventPayloads.controlUpdate({
            grau: u * 100,
            erro,
            grauEntrada,
            grauSaida,
            intensidadeEntrada,
            intensidadeSaida,
            emRepouso,
            bombasFixas100: atuadores.bombas.length
        }));
    }

    resetControlador() {
        resetLevelControllerState(this._levelControllerState);
        this._ultimoEstadoControle = {
            u: 0,
            erro: 0,
            emRepouso: false,
            integral: 0,
            derivativo: 0
        };
        this.alertaSaturacao = null;
        this._tempoCandidatoSaturacao = 0;
    }

    // Cópia serializável do estado do PI de nível (integral, último erro, derivada e repouso). Vai no
    // snapshot de arquivo/desfazer: sem ele, ao restaurar, o 1º tick faria u = kp·e e a válvula saltaria.
    getEstadoControleNivel() {
        const { integral, lastError, derivative, resting } = this._levelControllerState;
        return { integral, lastError, derivative, resting };
    }

    // Valida (números finitos, resting booleano) e aplica; ausente ou inválido volta ao estado zerado.
    setEstadoControleNivel(estado) {
        this.resetControlador();
        const valido = estado
            && typeof estado === 'object'
            && Number.isFinite(estado.integral)
            && Number.isFinite(estado.lastError)
            && Number.isFinite(estado.derivative)
            && typeof estado.resting === 'boolean';
        if (!valido) return false;

        const state = this._levelControllerState;
        state.integral = estado.integral;
        state.lastError = estado.lastError;
        state.derivative = estado.derivative;
        state.resting = estado.resting;
        this._ultimoEstadoControle.integral = estado.integral;
        this._ultimoEstadoControle.derivativo = estado.derivative;
        this._ultimoEstadoControle.emRepouso = estado.resting;
        return true;
    }

    _notificarVolume() {
        const fluidoConteudo = this.getFluidoConteudo();
        this.notify(ComponentEventPayloads.volumeUpdate({
            perc: this.capacidadeMaxima > 0 ? this.volumeAtual / this.capacidadeMaxima : 0,
            abs: this.volumeAtual,
            qIn: this.lastQin,
            qOut: this.lastQout,
            pBottom: this.pressaoFundoBar,
            fluidoConteudo,
            fluidoEntrada: this.lastQin > EPSILON_FLOW
                ? this.getFluidoEntradaMisturado(fluidoConteudo)
                : null
        }));
    }

    atualizarFisica(dt, fluido) {
        this.normalizarAlturasBocais();
        const volumeAnteriorL = this.volumeAtual;
        this.lastQin = this.estadoHidraulico.entradaVazaoLps;
        this.lastQout = this.estadoHidraulico.saidaVazaoLps;
        if (this.isPassante()) {
            // Volume congelado (o resíduo do solver, ~1e-7 L/s, não é integrado); o conteúdo mostrado
            // é o que está passando.
            this.vazaoTransbordoLps = 0;
            this.vazaoAlivioLps = 0;
            if (this.lastQin > EPSILON_FLOW) {
                this.fluidoConteudo = cloneFluido(this.getFluidoEntradaMisturado(this.getFluidoConteudo()));
            }
            this.sincronizarMetricasFisicas(this.getFluidoConteudo());
            this.alertaSaturacao = null;
            this._notificarVolume();
            return;
        }
        const fluidoEntrada = this.getFluidoEntradaMisturado(this.getFluidoConteudo());
        const volumeBalancoL = this.volumeAtual + ((this.lastQin - this.lastQout) * dt);
        // Tanque aberto cheio transborda: o excedente sai pelo ladrão e a massa continua contabilizada.
        // Vaso fechado é estanque e não possui transbordo para a atmosfera.
        this.vazaoTransbordoLps = this.tipoTanque !== TIPO_TANQUE_FECHADO
            && dt > 0
            && volumeBalancoL > this.capacidadeMaxima
            ? (volumeBalancoL - this.capacidadeMaxima) / dt
            : 0;
        // Vaso fechado com PSV: no set, o solver segura o gás na pressão de alívio e o volume para em
        // V_set; o que entra além disso sai pela PSV, contabilizado (a massa continua fechando).
        const volumeAlivioL = this.getVolumeAlivioL(fluido);
        this.vazaoAlivioLps = volumeAlivioL !== null && dt > 0 && volumeBalancoL > volumeAlivioL
            ? (volumeBalancoL - volumeAlivioL) / dt
            : 0;
        const volumeLimiteL = volumeAlivioL !== null ? Math.min(volumeAlivioL, this.capacidadeMaxima) : this.capacidadeMaxima;
        this.volumeAtual = clamp(volumeBalancoL, 0, volumeLimiteL);
        this.atualizarMisturaConteudo(dt, fluidoEntrada, volumeAnteriorL);
        const fluidoAtual = this.getFluidoConteudo();
        this.pressaoFundoBar = this.getPressaoGasBar(fluidoAtual) + this.getPressaoHidrostaticaBar(fluidoAtual);
        this.sincronizarMetricasFisicas(fluidoAtual);
        this._atualizarAlertaSaturacao(fluidoAtual, dt);

        this._notificarVolume();
    }

    // Resultado do solver: true quando a pressão que chega à entrada é calculada (entrada monitor, fonte no
    // teto); a coluna de líquido segue sendo a pressão do bocal e o excesso se dissipa no jato de entrada.
    resetEstadoHidraulico() {
        super.resetEstadoHidraulico();
        this.entradaMonitorada = false;
    }

    onSimulationStop() {
        this.lastQin = 0;
        this.lastQout = 0;
        this.vazaoTransbordoLps = 0;
        this.vazaoAlivioLps = 0;
        this.resetEstadoHidraulico();
        this._notificarVolume();
    }

    sincronizarMetricasFisicas(fluido) {
        this.normalizarAlturasBocais();
        super.sincronizarMetricasFisicas(fluido);
        const context = this.getSimulationContext();
        const fluidoAtual = fluido || context.queries.getComponentFluid?.(this) || context.fluidoOperante;
        if (this.isPassante(context.usarTanqueReal)) {
            // Passante: as pressões são as que a rede resolveu nos bocais (P saída = P entrada).
            const entradaBar = this.estadoHidraulico.pressaoNoPorta?.in;
            const saidaBar = this.estadoHidraulico.pressaoNoPorta?.out;
            this.pressaoEntradaAtualBar = Number.isFinite(entradaBar) ? entradaBar : (Number.isFinite(saidaBar) ? saidaBar : 0);
            this.pressaoSaidaAtualBar = Number.isFinite(saidaBar) ? saidaBar : this.pressaoEntradaAtualBar;
            this.pressaoFundoBar = this.pressaoEntradaAtualBar;
            return;
        }
        this.pressaoFundoBar = this.getPressaoGasBar(fluidoAtual) + this.getPressaoHidrostaticaBar(fluidoAtual);

        // O tanque é uma fronteira de pressão: os bocais enxergam o gás do topo mais a coluna de líquido.
        // Exceção: no vaso travado (gás no piso de 2%), os bocais ficam na pressão que a rede impõe, e não
        // no Boyle do piso; aí vale a pressão que o solver resolveu. Fora da trava, a fórmula com o nível
        // do fim do passo (a nodal viria do início do passo e, com a saída no teto, seria a da rede).
        const volumeMaximoLiquidoL = this.getVolumeMaximoLiquidoL();
        const travado = volumeMaximoLiquidoL !== null && this.volumeAtual >= volumeMaximoLiquidoL - 1e-6;
        const pressaoResolvida = (porta) => {
            const pressaoBar = travado ? this.estadoHidraulico.pressaoNoPorta?.[porta] : null;
            return Number.isFinite(pressaoBar) ? pressaoBar : null;
        };
        this.pressaoEntradaAtualBar = pressaoResolvida('in')
            ?? this.getPressaoBocalEntradaBar(fluidoAtual, context.usarAlturaRelativa);
        this.pressaoSaidaAtualBar = pressaoResolvida('out')
            ?? (this.temLiquidoDisponivelSaida(context.usarAlturaRelativa)
                ? this.getPressaoBocalSaidaBar(fluidoAtual, context.usarAlturaRelativa)
                : this.getPressaoGasBar(fluidoAtual));
    }

    destroy() {
        const atuadores = this.getAtuadoresControleNivel();
        this._liberarValvulasControleNivel([
            ...atuadores.valvulasEntrada,
            ...atuadores.valvulasSaida
        ]);
        this._liberarBombasControleNivel();
        super.destroy();
    }
}

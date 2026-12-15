import { clamp, ComponenteFisico, pressureLossFromFlow, rampToTarget } from './BaseComponente.js';
import { ComponentEventPayloads } from '../events/ComponentEventPayloads.js';
import {
    aplicarAjusteDimensionamentoValvula,
    diagnosticarDimensionamentoValvula
} from '../services/ValveSizingDiagnostics.js';

const FATOR_MINIMO_AREA = 0.12;
const CV_MAX = 800;
const PERFIL_PERSONALIZADO = 'custom';
const PERFIL_PADRAO = 'equal_percentage';
// Convenções do DWSIM (Valve.vb): Kv = Cv/1,16 e ΔP[bar] = (Q[m³/h]/Kv)²·SG, com SG = ρ/1000.
const KV_PER_CV = 1 / 1.16;
const SECONDS_PER_HOUR = 3600;
const PA_PER_BAR = 1e5;
const SG_REFERENCE_DENSITY_KG_M3 = 1000;
const TIPOS_CARACTERISTICA = Object.freeze(['equal_percentage', 'linear', 'quick_opening', 'table']);
// Característica por tabela (DataTable do DWSIM): pontos de abertura (%) × Kv/Kvmáx (%).
const MIN_PONTOS_TABELA_CARACTERISTICA = 2;
const MAX_PONTOS_TABELA_CARACTERISTICA = 100;
const LIMIAR_FECHAMENTO_PERCENTUAL = 0.05;
const LIMIAR_FECHAMENTO_NORMALIZADO = LIMIAR_FECHAMENTO_PERCENTUAL / 100;
const CONSIDERAR_PERDA_ESTRANGULAMENTO_PADRAO = false;

export const VALVE_FLOW_COEFFICIENT_UNITS = Object.freeze({
    CV: 'cv',
    KV: 'kv'
});

export const VALVE_PROFILE_DEFINITIONS = Object.freeze({
    equal_percentage: Object.freeze({
        id: 'equal_percentage',
        tipoCaracteristica: 'equal_percentage',
        cv: 160.0,
        perdaLocalK: 0,
        considerarPerdaEstrangulamento: CONSIDERAR_PERDA_ESTRANGULAMENTO_PADRAO,
        rangeabilidade: 30,
        tempoCursoSegundos: 6.0
    }),
    linear: Object.freeze({
        id: 'linear',
        tipoCaracteristica: 'linear',
        cv: 220.0,
        perdaLocalK: 0,
        considerarPerdaEstrangulamento: CONSIDERAR_PERDA_ESTRANGULAMENTO_PADRAO,
        rangeabilidade: 50,
        tempoCursoSegundos: 4.0
    }),
    quick_opening: Object.freeze({
        id: 'quick_opening',
        tipoCaracteristica: 'quick_opening',
        cv: 280.0,
        perdaLocalK: 0,
        considerarPerdaEstrangulamento: CONSIDERAR_PERDA_ESTRANGULAMENTO_PADRAO,
        rangeabilidade: 15,
        tempoCursoSegundos: 2.0
    }),
    custom: Object.freeze({
        id: PERFIL_PERSONALIZADO,
        personalizado: true
    })
});

function normalizarTipoCaracteristica(tipo) {
    return TIPOS_CARACTERISTICA.includes(tipo) ? tipo : PERFIL_PADRAO;
}

// Tabela padrão: reta de 0 a 100% (equivale à linear até o usuário editar os pontos).
export function criarTabelaCaracteristicaPadrao() {
    return [
        { aberturaPct: 0, coeficientePct: 0 },
        { aberturaPct: 100, coeficientePct: 100 }
    ];
}

// Aceita pontos como { aberturaPct, coeficientePct } ou [abertura, coeficiente]. Devolve os pontos
// ordenados pela abertura ou null se a tabela não for utilizável: valor não finito ou fora de 0–100%,
// abertura repetida, menos de 2 ou mais de 100 pontos (o editor do DWSIM lê no máximo 100 linhas).
export function normalizarTabelaCaracteristica(pontos) {
    if (!Array.isArray(pontos)) return null;
    if (pontos.length < MIN_PONTOS_TABELA_CARACTERISTICA || pontos.length > MAX_PONTOS_TABELA_CARACTERISTICA) return null;

    const normalizados = [];
    for (const ponto of pontos) {
        const abertura = Number(Array.isArray(ponto) ? ponto[0] : ponto?.aberturaPct);
        const coeficiente = Number(Array.isArray(ponto) ? ponto[1] : ponto?.coeficientePct);
        if (!Number.isFinite(abertura) || !Number.isFinite(coeficiente)) return null;
        if (abertura < 0 || abertura > 100 || coeficiente < 0 || coeficiente > 100) return null;
        normalizados.push({ aberturaPct: abertura, coeficientePct: coeficiente });
    }

    normalizados.sort((a, b) => a.aberturaPct - b.aberturaPct);
    for (let i = 1; i < normalizados.length; i += 1) {
        if (normalizados[i].aberturaPct === normalizados[i - 1].aberturaPct) return null;
    }
    return normalizados;
}

// Interpolação linear por trechos entre os pontos; fora da faixa da tabela vale o ponto da ponta.
// (O DWSIM pretendia uma interpolação racional de Floater-Hormann, mas o Valve.vb passa a coluna de
// abertura nos dois argumentos e ignora a de Kv; ver docs/Equacoes_e_Fisica_GAAP.md.)
export function interpolarTabelaCaracteristica(tabela, aberturaPct) {
    if (!Array.isArray(tabela) || tabela.length === 0) return aberturaPct;
    if (aberturaPct <= tabela[0].aberturaPct) return tabela[0].coeficientePct;
    const ultimo = tabela[tabela.length - 1];
    if (aberturaPct >= ultimo.aberturaPct) return ultimo.coeficientePct;

    for (let i = 1; i < tabela.length; i += 1) {
        const fim = tabela[i];
        if (aberturaPct > fim.aberturaPct) continue;
        const inicio = tabela[i - 1];
        const fracao = (aberturaPct - inicio.aberturaPct) / (fim.aberturaPct - inicio.aberturaPct);
        return inicio.coeficientePct + ((fim.coeficientePct - inicio.coeficientePct) * fracao);
    }
    return ultimo.coeficientePct;
}

function copiarTabelaCaracteristica(tabela) {
    return (normalizarTabelaCaracteristica(tabela) ?? criarTabelaCaracteristicaPadrao())
        .map((ponto) => ({ ...ponto }));
}

function normalizarPerfil(perfilId) {
    return VALVE_PROFILE_DEFINITIONS[perfilId] ? perfilId : PERFIL_PADRAO;
}

function normalizarUnidadeCoeficienteVazao(unidade) {
    return unidade === VALVE_FLOW_COEFFICIENT_UNITS.KV
        ? VALVE_FLOW_COEFFICIENT_UNITS.KV
        : VALVE_FLOW_COEFFICIENT_UNITS.CV;
}

// Abaixo do limiar de vedação a válvula é tratada como fechada (sem vazão); vale também para o importador.
export function normalizarAberturaPercentual(valor) {
    const abertura = clamp(Number(valor) || 0, 0, 100);
    return abertura <= LIMIAR_FECHAMENTO_PERCENTUAL ? 0 : abertura;
}

export function cvToKv(cv) {
    const numero = Number(cv);
    return (Number.isFinite(numero) ? numero : 0) * KV_PER_CV;
}

export function kvToCv(kv) {
    const numero = Number(kv);
    return (Number.isFinite(numero) ? numero : 0) / KV_PER_CV;
}

function cvToLossCoeff(cv, areaM2) {
    const safeCv = Math.max(0.05, Number(cv) || 0);
    const safeAreaM2 = Math.max(0, Number(areaM2) || 0);
    if (safeAreaM2 <= 0) return 1e6;

    // K = 2·ΔP/(ρv²) com ΔP = 1e5·(3600·Q/Kv)²·ρ/1000 e v = Q/A: o ρ se cancela.
    const kv = safeCv * KV_PER_CV;
    return (
        (2 * PA_PER_BAR * SECONDS_PER_HOUR * SECONDS_PER_HOUR)
        / SG_REFERENCE_DENSITY_KG_M3
    ) * ((safeAreaM2 * safeAreaM2) / (kv * kv));
}

export class ValvulaLogica extends ComponenteFisico {
    constructor(id, tag, x, y) {
        super(id, tag, x, y);
        this.aberta = false;
        this.grauAbertura = 0;
        this.aberturaEfetiva = 0;
        this.fluxoReal = 0;
        const perfilPadrao = VALVE_PROFILE_DEFINITIONS[PERFIL_PADRAO];
        this.cv = perfilPadrao.cv;
        this.unidadeCoeficienteVazao = VALVE_FLOW_COEFFICIENT_UNITS.CV;
        this.perdaLocalK = perfilPadrao.perdaLocalK;
        this.considerarPerdaEstrangulamento = perfilPadrao.considerarPerdaEstrangulamento;
        this.perfilCaracteristica = perfilPadrao.id;
        this.tipoCaracteristica = perfilPadrao.tipoCaracteristica;
        this.rangeabilidade = perfilPadrao.rangeabilidade;
        this.tabelaCaracteristica = criarTabelaCaracteristicaPadrao();
        this.deltaPAtualBar = 0;
        this.tempoCursoSegundos = perfilPadrao.tempoCursoSegundos;
        // "Actuator Delay" do DWSIM: tempo morto entre o comando e a abertura (0 = abertura instantânea).
        this.atrasoAtuadorS = 0;
        this._relogioAtuadorS = 0;
        this._comandosAtuador = [];
        this._controleNivelAtivo = false;
        this._controleNivelOwnerId = null;
        this._parametrosManuaisControleNivel = null;
    }

    _notificarEstado(extra = {}) {
        this.notify(ComponentEventPayloads.state({
            aberta: this.aberta,
            grau: this.grauAbertura,
            grauEfetivo: this.aberturaEfetiva,
            cv: this.cv,
            unidadeCoeficienteVazao: this.unidadeCoeficienteVazao,
            perdaLocalK: this.perdaLocalK,
            considerarPerdaEstrangulamento: this.considerarPerdaEstrangulamento,
            perfilCaracteristica: this.perfilCaracteristica,
            tipoCaracteristica: this.tipoCaracteristica,
            tabelaCaracteristica: copiarTabelaCaracteristica(this.tabelaCaracteristica),
            rangeabilidade: this.rangeabilidade,
            tempoCursoSegundos: this.tempoCursoSegundos,
            atrasoAtuadorS: this.atrasoAtuadorS,
            controleSetpoint: this.estaControladaPorSetpoint(),
            ...extra
        }));
    }

    estaControladaPorSetpoint() {
        return this._controleNivelAtivo || this.getSimulationContext().queries.isValvulaBloqueadaPorSetpoint(this) === true;
    }

    getUnidadeCoeficienteVazao() {
        this.unidadeCoeficienteVazao = normalizarUnidadeCoeficienteVazao(this.unidadeCoeficienteVazao);
        return this.unidadeCoeficienteVazao;
    }

    getCoeficienteVazaoNaUnidade(unidade = this.getUnidadeCoeficienteVazao()) {
        const unidadeNormalizada = normalizarUnidadeCoeficienteVazao(unidade);
        return unidadeNormalizada === VALVE_FLOW_COEFFICIENT_UNITS.KV
            ? cvToKv(this.cv)
            : this.cv;
    }

    getCoeficienteVazaoMaximoNaUnidade(unidade = this.getUnidadeCoeficienteVazao()) {
        const unidadeNormalizada = normalizarUnidadeCoeficienteVazao(unidade);
        return unidadeNormalizada === VALVE_FLOW_COEFFICIENT_UNITS.KV
            ? cvToKv(CV_MAX)
            : CV_MAX;
    }

    setUnidadeCoeficienteVazao(unidade, options = {}) {
        const unidadeNormalizada = normalizarUnidadeCoeficienteVazao(unidade);
        if (unidadeNormalizada === this.getUnidadeCoeficienteVazao()) return true;

        this.unidadeCoeficienteVazao = unidadeNormalizada;
        this._sincronizarParametrosControleNivel();
        if (options.silent !== true) this._notificarEstado();
        return true;
    }

    getCharacteristicFactor(opening) {
        const safeOpening = clamp(opening, 0, 1);
        if (safeOpening <= LIMIAR_FECHAMENTO_NORMALIZADO) return 0;
        if (this.tipoCaracteristica === 'linear') return safeOpening;
        if (this.tipoCaracteristica === 'quick_opening') return Math.sqrt(safeOpening);
        if (this.tipoCaracteristica === 'table') {
            // Tabela inválida (arquivo editado à mão) cai na reta, como a tabela padrão.
            const tabela = normalizarTabelaCaracteristica(this.tabelaCaracteristica) ?? criarTabelaCaracteristicaPadrao();
            return clamp(interpolarTabelaCaracteristica(tabela, safeOpening * 100) / 100, 0, 1);
        }

        const minFactor = 1 / Math.max(2, this.rangeabilidade);
        const normalized = (Math.pow(this.rangeabilidade, safeOpening) - 1) / (this.rangeabilidade - 1);
        return clamp(minFactor + ((1 - minFactor) * normalized), minFactor, 1);
    }

    getAberturaNormalizadaAtual() {
        return normalizarAberturaPercentual(this.aberturaEfetiva) / 100.0;
    }

    getParametrosHidraulicos(opening = this.getAberturaNormalizadaAtual()) {
        const aberturaNormalizada = clamp(opening, 0, 1);
        if (aberturaNormalizada <= LIMIAR_FECHAMENTO_NORMALIZADO) {
            return {
                opening: 0,
                characteristicFactor: 0,
                effectiveCv: 0,
                hydraulicAreaM2: 0,
                localLossCoeff: 1e6,
                lossFromCv: 0,
                throttlingLoss: 0,
                appliedThrottlingLoss: 0
            };
        }

        const characteristicFactor = this.getCharacteristicFactor(aberturaNormalizada);
        // Cv efetivo segue a característica inerente sem piso artificial (como no DWSIM: Kv·f(x));
        // abaixo do limiar de fechamento a válvula veda totalmente.
        const effectiveCv = this.cv * characteristicFactor;
        const hydraulicAreaFactor = clamp((0.2 + (0.8 * characteristicFactor)), FATOR_MINIMO_AREA, 1);
        const hydraulicAreaM2 = this.getAreaConexaoM2() * hydraulicAreaFactor;
        const throttlingLoss = Math.max(0, (1 / Math.max(FATOR_MINIMO_AREA, characteristicFactor)) - 1);
        const lossFromCv = cvToLossCoeff(effectiveCv, hydraulicAreaM2);
        const appliedThrottlingLoss = this.considerarPerdaEstrangulamento ? throttlingLoss : 0;
        // perdaLocalK é o K da conexão (referido à área do cano); o solver usa K na área estrangulada,
        // então ele é reescalado por (A_estrangulada / A_cano)². Assim a perda do K não depende da abertura.
        const areaConexaoM2 = this.getAreaConexaoM2();
        const razaoAreas = areaConexaoM2 > 0 ? hydraulicAreaM2 / areaConexaoM2 : 1;
        const perdaLocalKNaAreaHidraulica = this.perdaLocalK * razaoAreas * razaoAreas;
        const localLossCoeff = Math.max(0, perdaLocalKNaAreaHidraulica + appliedThrottlingLoss + lossFromCv);

        return {
            opening: aberturaNormalizada,
            characteristicFactor,
            effectiveCv,
            hydraulicAreaM2,
            localLossCoeff,
            lossFromCv,
            throttlingLoss,
            appliedThrottlingLoss
        };
    }

    toggle() {
        this.setAbertura(this.grauAbertura > 0 ? 0 : 100);
    }

    setAbertura(valor, options = {}) {
        if (this.estaControladaPorSetpoint() && options.fromSetpoint !== true) {
            this._notificarEstado({ bloqueadaPorSetpoint: true });
            return false;
        }

        this.grauAbertura = normalizarAberturaPercentual(valor);
        const context = this.getSimulationContext();
        if (!context.isRunning) {
            this.aberturaEfetiva = this.grauAbertura;
            this._comandosAtuador.length = 0;
        } else if (context.usarAtuadorBancadaReal !== true) {
            this._comandarAtuadorPadrao(this.grauAbertura);
        }
        this.aberta = this.getAberturaNormalizadaAtual() > 0;
        this._notificarEstado();
        return true;
    }

    _getAtrasoAtuadorS() {
        const atraso = Number(this.atrasoAtuadorS);
        return Number.isFinite(atraso) && atraso > 0 ? atraso : 0;
    }

    // Atuador padrão (DWSIM): sem atraso a abertura é imediata; com atraso o comando vira tempo morto puro
    // (fila de comandos com o instante em que foram dados), sem rampa.
    _comandarAtuadorPadrao(valor) {
        if (this._getAtrasoAtuadorS() <= 0) {
            this._comandosAtuador.length = 0;
            this.aberturaEfetiva = valor;
            return;
        }

        const ultimo = this._comandosAtuador.length > 0
            ? this._comandosAtuador[this._comandosAtuador.length - 1].valor
            : this.aberturaEfetiva;
        if (valor === ultimo) return;
        this._comandosAtuador.push({ tempoS: this._relogioAtuadorS, valor });
    }

    _aplicarComandosAtuadorVencidos() {
        const atraso = this._getAtrasoAtuadorS();
        const limiteS = this._relogioAtuadorS + 1e-9;
        let ultimoVencido = -1;
        for (let i = 0; i < this._comandosAtuador.length; i += 1) {
            if (this._comandosAtuador[i].tempoS + atraso > limiteS) break;
            ultimoVencido = i;
        }
        if (ultimoVencido < 0) return;

        this.aberturaEfetiva = this._comandosAtuador[ultimoVencido].valor;
        this._comandosAtuador.splice(0, ultimoVencido + 1);
    }

    // Chamado quando o modelo de atuador muda: leva o estado efetivo ao comando atual (respeitando o atraso).
    sincronizarAtuadorComComando() {
        this._comandosAtuador.length = 0;
        if (!this.getSimulationContext().isRunning) {
            this.aberturaEfetiva = this.grauAbertura;
        } else if (this.getSimulationContext().usarAtuadorBancadaReal !== true) {
            this._comandarAtuadorPadrao(this.grauAbertura);
        }
        this.aberta = this.getAberturaNormalizadaAtual() > 0;
        this._notificarEstado();
    }

    _podeEditarParametros(options = {}) {
        if (this.estaControladaPorSetpoint() && options.fromSetpoint !== true) {
            this._notificarEstado({ bloqueadaPorSetpoint: true });
            return false;
        }

        return true;
    }

    _marcarPerfilPersonalizado(options = {}) {
        if (options.fromProfile === true || options.fromSetpoint === true) return;
        this.perfilCaracteristica = PERFIL_PERSONALIZADO;
    }

    _sincronizarParametrosControleNivel() {
        if (!this._parametrosManuaisControleNivel) return;

        this._parametrosManuaisControleNivel.cv = this.cv;
        this._parametrosManuaisControleNivel.unidadeCoeficienteVazao = this.unidadeCoeficienteVazao;
        this._parametrosManuaisControleNivel.perdaLocalK = this.perdaLocalK;
        this._parametrosManuaisControleNivel.considerarPerdaEstrangulamento = this.considerarPerdaEstrangulamento;
        this._parametrosManuaisControleNivel.perfilCaracteristica = this.perfilCaracteristica;
        this._parametrosManuaisControleNivel.tipoCaracteristica = this.tipoCaracteristica;
        this._parametrosManuaisControleNivel.tabelaCaracteristica = copiarTabelaCaracteristica(this.tabelaCaracteristica);
        this._parametrosManuaisControleNivel.rangeabilidade = this.rangeabilidade;
        this._parametrosManuaisControleNivel.tempoCursoSegundos = this.tempoCursoSegundos;
    }

    _aplicarPerfilBase(perfilId) {
        const perfilNormalizado = normalizarPerfil(perfilId);
        const perfil = VALVE_PROFILE_DEFINITIONS[perfilNormalizado];

        this.perfilCaracteristica = perfilNormalizado;
        if (perfil.personalizado) return;

        this.tipoCaracteristica = perfil.tipoCaracteristica;
        this.cv = perfil.cv;
        this.perdaLocalK = perfil.perdaLocalK;
        this.considerarPerdaEstrangulamento = perfil.considerarPerdaEstrangulamento ?? CONSIDERAR_PERDA_ESTRANGULAMENTO_PADRAO;
        this.rangeabilidade = perfil.rangeabilidade;
        this.tempoCursoSegundos = perfil.tempoCursoSegundos;
    }

    aplicarPerfilCaracteristica(perfilId, options = {}) {
        const permitirDuranteSetpoint = this.estaControladaPorSetpoint()
            && options.fromSetpoint !== true
            && options.allowDuringSetpoint !== false;
        if (!permitirDuranteSetpoint && !this._podeEditarParametros(options)) return false;

        this._aplicarPerfilBase(perfilId);
        this._sincronizarParametrosControleNivel();
        this._notificarEstado();
        return true;
    }

    setCoeficienteVazaoCv(valor, options = {}) {
        return this.setCoeficienteVazao(valor, {
            ...options,
            unidade: VALVE_FLOW_COEFFICIENT_UNITS.CV
        });
    }

    setCoeficienteVazao(valor, options = {}) {
        if (!this._podeEditarParametros(options)) return false;

        const numero = Number(valor);
        const unidade = normalizarUnidadeCoeficienteVazao(options.unidade ?? options.unit ?? VALVE_FLOW_COEFFICIENT_UNITS.CV);
        const valorCv = unidade === VALVE_FLOW_COEFFICIENT_UNITS.KV
            ? kvToCv(numero)
            : numero;
        this.cv = clamp(Number.isFinite(valorCv) ? valorCv : this.cv, 0.05, CV_MAX);
        this._marcarPerfilPersonalizado(options);
        this._notificarEstado();
        return true;
    }

    setCoeficientePerda(valor, options = {}) {
        if (!this._podeEditarParametros(options)) return false;

        const numero = Number(valor);
        this.perdaLocalK = clamp(Number.isFinite(numero) ? numero : 0, 0, 100);
        this._marcarPerfilPersonalizado(options);
        this._notificarEstado();
        return true;
    }

    setConsiderarPerdaEstrangulamento(valor, options = {}) {
        if (!this._podeEditarParametros(options)) return false;

        this.considerarPerdaEstrangulamento = valor === true
            || valor === 'true'
            || valor === '1'
            || valor === 1;
        this._marcarPerfilPersonalizado(options);
        this._notificarEstado();
        return true;
    }

    setTipoCaracteristica(valor, options = {}) {
        if (!this._podeEditarParametros(options)) return false;

        this.tipoCaracteristica = normalizarTipoCaracteristica(valor);
        this._marcarPerfilPersonalizado(options);
        this._notificarEstado();
        return true;
    }

    getTabelaCaracteristica() {
        return copiarTabelaCaracteristica(this.tabelaCaracteristica);
    }

    // Recusa a tabela inválida (devolve false e mantém a atual).
    setTabelaCaracteristica(pontos, options = {}) {
        if (!this._podeEditarParametros(options)) return false;

        const tabela = normalizarTabelaCaracteristica(pontos);
        if (!tabela) return false;
        this.tabelaCaracteristica = tabela;
        this._marcarPerfilPersonalizado(options);
        this._notificarEstado();
        return true;
    }

    setRangeabilidade(valor, options = {}) {
        if (!this._podeEditarParametros(options)) return false;

        const numero = Number(valor);
        this.rangeabilidade = clamp(Number.isFinite(numero) ? numero : this.rangeabilidade, 5, 1000);
        this._marcarPerfilPersonalizado(options);
        this._notificarEstado();
        return true;
    }

    setTempoCurso(valor, options = {}) {
        if (!this._podeEditarParametros(options)) return false;

        const numero = Number(valor);
        this.tempoCursoSegundos = clamp(Number.isFinite(numero) ? numero : this.tempoCursoSegundos, 0, 60);
        this._marcarPerfilPersonalizado(options);
        this._notificarEstado();
        return true;
    }

    setAtrasoAtuador(valor, options = {}) {
        if (!this._podeEditarParametros(options)) return false;

        const numero = Number(valor);
        this.atrasoAtuadorS = clamp(Number.isFinite(numero) ? numero : this.atrasoAtuadorS, 0, 600);
        this._notificarEstado();
        return true;
    }

    _iniciarControleNivel(ownerId) {
        if (!this._controleNivelAtivo) {
            this._parametrosManuaisControleNivel = {
                aberta: this.aberta,
                grauAbertura: this.grauAbertura,
                aberturaEfetiva: this.aberturaEfetiva,
                cv: this.cv,
                unidadeCoeficienteVazao: this.unidadeCoeficienteVazao,
                perdaLocalK: this.perdaLocalK,
                considerarPerdaEstrangulamento: this.considerarPerdaEstrangulamento,
                perfilCaracteristica: this.perfilCaracteristica,
                tipoCaracteristica: this.tipoCaracteristica,
                tabelaCaracteristica: copiarTabelaCaracteristica(this.tabelaCaracteristica),
                rangeabilidade: this.rangeabilidade,
                tempoCursoSegundos: this.tempoCursoSegundos
            };
        }

        this._controleNivelAtivo = true;
        this._controleNivelOwnerId = ownerId;
    }

    aplicarControleNivel({ abertura, ownerId = null, fechamentoImediato = false } = {}) {
        this._iniciarControleNivel(ownerId);

        const aberturaComandada = clamp(Number(abertura) || 0, 0, 100);
        const aplicado = this.setAbertura(aberturaComandada, { fromSetpoint: true });
        if (aplicado && fechamentoImediato === true && aberturaComandada <= LIMIAR_FECHAMENTO_PERCENTUAL) {
            this.aberturaEfetiva = 0;
            this._comandosAtuador.length = 0;
            this.aberta = false;
            this._notificarEstado();
        }

        return aplicado;
    }

    liberarControleNivel(ownerId = null) {
        if (!this._controleNivelAtivo) return;
        if (ownerId && this._controleNivelOwnerId && ownerId !== this._controleNivelOwnerId) return;

        if (this._parametrosManuaisControleNivel) {
            this.aberta = this._parametrosManuaisControleNivel.aberta;
            this.grauAbertura = this._parametrosManuaisControleNivel.grauAbertura;
            this.aberturaEfetiva = this._parametrosManuaisControleNivel.aberturaEfetiva;
            this.cv = this._parametrosManuaisControleNivel.cv;
            this.unidadeCoeficienteVazao = normalizarUnidadeCoeficienteVazao(this._parametrosManuaisControleNivel.unidadeCoeficienteVazao);
            this.perdaLocalK = this._parametrosManuaisControleNivel.perdaLocalK;
            this.considerarPerdaEstrangulamento = this._parametrosManuaisControleNivel.considerarPerdaEstrangulamento === true;
            this.perfilCaracteristica = this._parametrosManuaisControleNivel.perfilCaracteristica;
            this.tipoCaracteristica = this._parametrosManuaisControleNivel.tipoCaracteristica;
            this.tabelaCaracteristica = copiarTabelaCaracteristica(this._parametrosManuaisControleNivel.tabelaCaracteristica);
            this.rangeabilidade = this._parametrosManuaisControleNivel.rangeabilidade;
            this.tempoCursoSegundos = this._parametrosManuaisControleNivel.tempoCursoSegundos;
            this._comandosAtuador.length = 0;
        }

        this._controleNivelAtivo = false;
        this._controleNivelOwnerId = null;
        this._parametrosManuaisControleNivel = null;
        this._notificarEstado({ controleSetpoint: false });
    }

    atualizarDinamica(dt) {
        const previousOpening = this.aberturaEfetiva;
        this._relogioAtuadorS += dt > 0 ? dt : 0;

        let nextOpening;
        if (this.getSimulationContext().usarAtuadorBancadaReal === true) {
            nextOpening = rampToTarget(previousOpening, this.grauAbertura, dt, this.tempoCursoSegundos);
        } else {
            if (this._getAtrasoAtuadorS() <= 0) {
                this._comandosAtuador.length = 0;
                this.aberturaEfetiva = this.grauAbertura;
            } else {
                this._aplicarComandosAtuadorVencidos();
            }
            nextOpening = this.aberturaEfetiva;
        }
        this.aberturaEfetiva = this.grauAbertura <= LIMIAR_FECHAMENTO_PERCENTUAL
            && nextOpening <= LIMIAR_FECHAMENTO_PERCENTUAL
            ? 0
            : nextOpening;
        this.aberta = this.getAberturaNormalizadaAtual() > 0;

        if (Math.abs(this.aberturaEfetiva - previousOpening) > 0.05) {
            this._notificarEstado();
        }
    }

    sincronizarMetricasFisicas() {
        super.sincronizarMetricasFisicas();
        this.fluxoReal = this.estadoHidraulico.vazaoInternaLps ?? this.estadoHidraulico.saidaVazaoLps;
        const parametros = this.getParametrosHidraulicos();
        const context = this.getSimulationContext();
        const fluid = context.queries.getComponentFluid?.(this) || context.fluidoOperante;

        // Pressões manométricas: abaixo da atmosfera ficam negativas, como no nó resolvido pela rede.
        if (parametros.opening <= 0) {
            const pDownstream = this.getPressaoSaidaBar();
            this.pressaoSaidaAtualBar = pDownstream;
            this.deltaPAtualBar = Math.max(0, this.pressaoEntradaAtualBar - pDownstream);
        } else {
            this.deltaPAtualBar = fluid
                ? pressureLossFromFlow(this.fluxoReal, parametros.hydraulicAreaM2, fluid.densidade, parametros.localLossCoeff)
                : 0;
            this.pressaoSaidaAtualBar = this.pressaoEntradaAtualBar - this.deltaPAtualBar;
        }
    }

    getDiagnosticoDimensionamento() {
        return diagnosticarDimensionamentoValvula(this);
    }

    aplicarAjusteDimensionamento() {
        const resultado = aplicarAjusteDimensionamentoValvula(this);
        this._notificarEstado({
            ajusteDimensionamento: resultado
        });
        return resultado;
    }
}

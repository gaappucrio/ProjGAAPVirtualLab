import { ComponenteFisico } from './BaseComponente.js';
import { createFluidoFromProperties, getFluidMolarMassGMol, updateFluidoProperties } from './Fluido.js';
import { DEFAULT_SOURCE_MAX_FLOW_LPS, INITIAL_SOURCE_ABSOLUTE_PRESSURE_BAR } from '../units/HydraulicUnits.js';

// Grandeza em que o usuário especifica a vazão máxima da fonte. O solver sempre lê `vazaoMaxima` em L/s;
// nos modos mássico e molar o valor digitado (kg/s ou mol/s) é o que fica fixo, e o teto em L/s é
// recalculado a cada passo com a densidade (e a massa molar) atuais do fluido de entrada.
export const MODOS_VAZAO_FONTE = Object.freeze({
    VOLUMETRICA: 'volumetrica',
    MASSICA: 'massica',
    MOLAR: 'molar'
});

const MODOS_VALIDOS = new Set(Object.values(MODOS_VAZAO_FONTE));

export class FonteLogica extends ComponenteFisico {
    constructor(id, tag, x, y) {
        super(id, tag, x, y);
        this.vazaoMaxima = DEFAULT_SOURCE_MAX_FLOW_LPS;
        // Valor especificado no modo atual: kg/s (mássica) ou mol/s (molar). Sem uso na volumétrica.
        this.modoVazaoMaxima = MODOS_VAZAO_FONTE.VOLUMETRICA;
        this.vazaoMaximaEspecificada = null;
        this.fluxoReal = 0;
        this.fluidoEntrada = createFluidoFromProperties();
        this.fluidoEntradaPresetId = 'agua';
        // Fonte nova nasce a 1 bar absoluta; o estado interno é manométrico (−0,01325 bar com Patm padrão).
        this.pressaoFonteBar = INITIAL_SOURCE_ABSOLUTE_PRESSURE_BAR - this.fluidoEntrada.pressaoAtmosfericaBar;
    }

    atualizarFluidoEntrada(dados = {}, { presetId = this.fluidoEntradaPresetId } = {}) {
        this.fluidoEntradaPresetId = presetId || 'custom';
        // kg/s equivalentes à especificação molar, medidos com o fluido de antes da troca.
        const vazaoMassicaAnteriorKgS = this.getVazaoMaximaNoModo(MODOS_VAZAO_FONTE.MASSICA);
        const fluido = updateFluidoProperties(this.fluidoEntrada, dados);
        // Sem massa molar, a vazão molar não tem como virar L/s: a especificação passa a ser mássica,
        // preservando a massa por segundo (mol/s × M) que estava especificada.
        if (this.getModoVazaoMaxima() === MODOS_VAZAO_FONTE.MOLAR && getFluidMolarMassGMol(fluido) === null) {
            this.modoVazaoMaxima = MODOS_VAZAO_FONTE.MASSICA;
            this.vazaoMaximaEspecificada = vazaoMassicaAnteriorKgS;
        }
        this.sincronizarVazaoMaximaEspecificada();
        return fluido;
    }

    getModoVazaoMaxima() {
        return MODOS_VALIDOS.has(this.modoVazaoMaxima) ? this.modoVazaoMaxima : MODOS_VAZAO_FONTE.VOLUMETRICA;
    }

    podeUsarModoVazao(modo) {
        if (!MODOS_VALIDOS.has(modo)) return false;
        return modo !== MODOS_VAZAO_FONTE.MOLAR || getFluidMolarMassGMol(this.fluidoEntrada) !== null;
    }

    // Fator de conversão do modo para L/s: L/s = valor × fator. null quando falta propriedade do fluido.
    fatorModoParaLps(modo) {
        const densidade = Number(this.fluidoEntrada?.densidade);
        if (modo === MODOS_VAZAO_FONTE.VOLUMETRICA) return 1;
        if (!(densidade > 0)) return null;
        // kg/s ÷ ρ (kg/m³) = m³/s; × 1000 = L/s.
        if (modo === MODOS_VAZAO_FONTE.MASSICA) return 1000 / densidade;
        if (modo === MODOS_VAZAO_FONTE.MOLAR) {
            const massaMolarGMol = getFluidMolarMassGMol(this.fluidoEntrada);
            // mol/s × M (g/mol) ÷ 1000 = kg/s.
            return massaMolarGMol === null ? null : (massaMolarGMol / 1000) * (1000 / densidade);
        }
        return null;
    }

    converterLpsParaModo(vazaoLps, modo) {
        const fator = this.fatorModoParaLps(modo);
        return fator ? vazaoLps / fator : null;
    }

    // Vazão máxima atual expressa no modo pedido (para exibir as três grandezas lado a lado).
    getVazaoMaximaNoModo(modo) {
        return this.converterLpsParaModo(Math.max(0, Number(this.vazaoMaxima) || 0), modo);
    }

    // Troca a grandeza especificada mantendo o teto atual em L/s. Retorna false se o modo não é possível.
    definirModoVazaoMaxima(modo) {
        if (!this.podeUsarModoVazao(modo)) return false;
        this.modoVazaoMaxima = modo;
        this.vazaoMaximaEspecificada = modo === MODOS_VAZAO_FONTE.VOLUMETRICA
            ? null
            : this.getVazaoMaximaNoModo(modo);
        return true;
    }

    // Valor digitado no modo atual (L/s, kg/s ou mol/s).
    definirVazaoMaximaNoModo(valor) {
        const modo = this.getModoVazaoMaxima();
        const numero = Math.max(0, Number(valor) || 0);
        if (modo === MODOS_VAZAO_FONTE.VOLUMETRICA) {
            this.vazaoMaxima = numero;
            this.vazaoMaximaEspecificada = null;
            return;
        }
        this.vazaoMaximaEspecificada = numero;
        this.sincronizarVazaoMaximaEspecificada();
    }

    // Teto em L/s vindo de fora (ajuste automático do tanque, importador): a especificação do modo
    // atual acompanha, senão o próximo passo desfaria o ajuste.
    definirVazaoMaximaLps(vazaoLps) {
        this.vazaoMaxima = Math.max(0, Number(vazaoLps) || 0);
        const modo = this.getModoVazaoMaxima();
        if (modo !== MODOS_VAZAO_FONTE.VOLUMETRICA) {
            this.vazaoMaximaEspecificada = this.converterLpsParaModo(this.vazaoMaxima, modo);
        }
    }

    // Recalcula o teto em L/s a partir do valor especificado (kg/s ou mol/s) e do fluido atual.
    sincronizarVazaoMaximaEspecificada() {
        const modo = this.getModoVazaoMaxima();
        if (modo === MODOS_VAZAO_FONTE.VOLUMETRICA) return;
        const especificada = Number(this.vazaoMaximaEspecificada);
        const fator = this.fatorModoParaLps(modo);
        if (!Number.isFinite(especificada) || !fator) return;
        this.vazaoMaxima = Math.max(0, especificada * fator);
    }

    sincronizarMetricasFisicas() {
        super.sincronizarMetricasFisicas();
        this.fluxoReal = this.estadoHidraulico.saidaVazaoLps;
        // Saturada na vazão máxima, a fonte não sustenta a pressão nominal: mostra a pressão real na porta.
        this.pressaoSaidaAtualBar = this.fluxoReal > 0 ? this.getPressaoSaidaBar() : this.pressaoFonteBar;
    }
}

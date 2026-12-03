// ==================================
// APPLICATION: Detector de regime permanente
// Arquivo: js/application/engine/SteadyStateMonitor.js
// ==================================

import { TanqueLogico } from '../../domain/components/TanqueLogico.js';
import { TrocadorCalorLogico } from '../../domain/components/TrocadorCalorLogico.js';

// Critério de bancada: todas as leituras com taxa de variação abaixo da resolução prática
// dos instrumentos, sem interrupção, por um intervalo de observação.
//
// Tolerância de vazão = max(piso absoluto, tolRel x |vazão|), tolRel = 1e-4 por segundo: vazões
// grandes não exigem resolução de mL/s e as pequenas continuam protegidas pelo piso. Volume do
// tanque e temperatura seguem absolutos: a taxa do volume é o desbalanço Qin − Qout, que no regime
// tem de ser nulo qualquer que seja o porte do tanque (escalar pela capacidade aceitaria perda de massa).
// O passo da física é fixo (SimulationTickPipeline), então a taxa |Δ|/dt e a janela de
// observação (holdTimeS, contada em tempo de simulação, não em tempo de relógio) não dependem do fps.
export const STEADY_STATE_FLOW_RATE_TOLERANCE_LPS_PER_S = 1e-3;
export const STEADY_STATE_VOLUME_RATE_TOLERANCE_LPS = 1e-3;
export const STEADY_STATE_TEMPERATURE_RATE_TOLERANCE_C_PER_S = 1e-3;
export const STEADY_STATE_RELATIVE_RATE_TOLERANCE_PER_S = 1e-4;
export const STEADY_STATE_HOLD_TIME_S = 10;
// Transbordo/alívio abaixo da resolução prática da vazão não gera aviso.
export const OVERFLOW_WARNING_MIN_FLOW_LPS = 1e-3;

function finiteOrNull(value) {
    return Number.isFinite(value) ? value : null;
}

export class SteadyStateMonitor {
    constructor({
        flowRateTolerance = STEADY_STATE_FLOW_RATE_TOLERANCE_LPS_PER_S,
        volumeRateTolerance = STEADY_STATE_VOLUME_RATE_TOLERANCE_LPS,
        temperatureRateTolerance = STEADY_STATE_TEMPERATURE_RATE_TOLERANCE_C_PER_S,
        relativeRateTolerance = STEADY_STATE_RELATIVE_RATE_TOLERANCE_PER_S,
        holdTimeS = STEADY_STATE_HOLD_TIME_S
    } = {}) {
        this.tolerances = {
            flow: flowRateTolerance,
            volume: volumeRateTolerance,
            temperature: temperatureRateTolerance
        };
        this.relativeRateTolerance = relativeRateTolerance;
        this.holdTimeS = holdTimeS;
        this.reset();
    }

    reset() {
        this.overflows = [];
        this.previousSamples = null;
        this.stableTimeS = 0;
        this.steady = false;
        this.steadySinceS = null;
        this.dominantVariation = null;
    }

    collectSamples(engine) {
        const samples = new Map();
        const add = (key, kind, label, value) => {
            const numericValue = finiteOrNull(value);
            if (numericValue !== null) {
                samples.set(key, { kind, label, value: numericValue });
            }
        };

        engine.conexoes.forEach((connection) => {
            const source = engine.getComponentById?.(connection.sourceId);
            const target = engine.getComponentById?.(connection.targetId);
            const label = `${source?.tag || connection.sourceId} → ${target?.tag || connection.targetId}`;
            add(`flow:${connection.id}`, 'flow', label, engine.getConnectionState(connection).flowLps);
        });

        engine.componentes.forEach((component) => {
            if (component instanceof TanqueLogico) {
                add(`volume:${component.id}`, 'volume', component.tag, component.volumeAtual);
                add(`temperature:${component.id}`, 'temperature', component.tag, component.fluidoConteudo?.temperatura);
            } else if (component instanceof TrocadorCalorLogico) {
                add(`temperature:${component.id}:1`, 'temperature', `${component.tag} (1)`, component.temperaturaSaidaC);
                add(`temperature:${component.id}:2`, 'temperature', `${component.tag} (2)`, component.temperaturaSaida2C);
            }
        });

        return samples;
    }

    // Tanque aberto cheio joga o excedente fora e vaso fechado alivia pela PSV: as vazões ficam estáveis
    // e o nível trava, então o regime parece "permanente" mesmo com perda de massa. Reportar à parte.
    collectOverflows(engine) {
        const overflows = [];
        engine.componentes.forEach((component) => {
            if (!(component instanceof TanqueLogico)) return;
            const overflowLps = finiteOrNull(component.vazaoTransbordoLps) ?? 0;
            const reliefLps = finiteOrNull(component.vazaoAlivioLps) ?? 0;
            if (overflowLps > OVERFLOW_WARNING_MIN_FLOW_LPS) {
                overflows.push({ tag: component.tag, kind: 'overflow', flowLps: overflowLps });
            }
            if (reliefLps > OVERFLOW_WARNING_MIN_FLOW_LPS) {
                overflows.push({ tag: component.tag, kind: 'relief', flowLps: reliefLps });
            }
        });
        return overflows;
    }

    // Vazão: max(piso absoluto, tolRel x |vazão|). Volume e temperatura: só o piso absoluto.
    getTolerance(sample) {
        const absolute = this.tolerances[sample.kind];
        if (sample.kind !== 'flow') return absolute;
        return Math.max(absolute, this.relativeRateTolerance * Math.abs(sample.value));
    }

    update(engine, dt) {
        if (!(dt > 0)) return this.getStatus();

        this.overflows = this.collectOverflows(engine);
        const samples = this.collectSamples(engine);
        const previous = this.previousSamples;
        this.previousSamples = samples;

        // Sem histórico ou com a topologia alterada não há como medir taxa: reinicia a observação.
        const sameTopology = previous
            && previous.size === samples.size
            && [...samples.keys()].every((key) => previous.has(key));
        if (!sameTopology) {
            this.stableTimeS = 0;
            this.steady = false;
            this.steadySinceS = null;
            this.dominantVariation = null;
            return this.getStatus();
        }

        let dominant = null;
        samples.forEach((sample, key) => {
            const rate = Math.abs(sample.value - previous.get(key).value) / dt;
            const ratio = rate / this.getTolerance(sample);
            if (!dominant || ratio > dominant.ratio) {
                dominant = { kind: sample.kind, label: sample.label, rate, ratio };
            }
        });
        this.dominantVariation = dominant;

        if (!dominant || dominant.ratio <= 1) {
            this.stableTimeS += dt;
        } else {
            this.stableTimeS = 0;
        }

        const elapsedS = Number.isFinite(engine.elapsedTime) ? engine.elapsedTime : 0;
        const steady = this.stableTimeS >= this.holdTimeS;
        if (steady && !this.steady) this.steadySinceS = Math.max(0, elapsedS - this.stableTimeS);
        if (!steady) this.steadySinceS = null;
        this.steady = steady;

        return this.getStatus();
    }

    getStatus() {
        return {
            steady: this.steady,
            steadySinceS: this.steadySinceS,
            stableTimeS: this.stableTimeS,
            holdTimeS: this.holdTimeS,
            observing: this.previousSamples !== null,
            overflows: this.overflows.map((entry) => ({ ...entry })),
            dominantVariation: this.dominantVariation ? { ...this.dominantVariation } : null
        };
    }
}

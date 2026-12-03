// =============================================
// DEBUG: medidor de tempo por fase do tick
// Arquivo: js/debug/TickProfiler.js
// A lista de fases abaixo segue a ordem real de SimulationTickPipeline.run() (advance + updatePipesVisual).
// Com o passo fixo, um frame (run) roda de 0 a N passos de física (advance): cada linha é medida por
// frame, somando os passos dele. Frames sem nenhum passo (só visual) ficam fora das médias.
// =============================================

import { wrapMethod } from './MethodWrap.js';

export const TICK_PHASES = Object.freeze([
    { owner: 'pipeline', method: 'updateHighLevelControls', descricao: 'controle de nível (PID) dos tanques' },
    { owner: 'pipeline', method: 'updateComponentDynamics', descricao: 'rampas de bombas e curso de válvulas' },
    { owner: 'pipeline', method: 'solveHydraulicNetwork', descricao: 'solver hidráulico global' },
    { owner: 'pipeline', method: 'syncPhysicalMetrics', descricao: 'inventário dos tanques e métricas dos componentes' },
    { owner: 'monitor', method: 'update', key: 'steadyStateMonitor.update', descricao: 'detector de regime permanente' },
    { owner: 'engine', method: 'updatePipesVisual', descricao: 'visual dos canos + avisos de setpoint' }
]);

// Nome da fase na tabela e no relatório (o monitor tem método `update`, genérico demais).
export const phaseKey = ({ method, key }) => key || method;

function phaseTarget({ owner }, engine) {
    if (owner === 'engine') return engine;
    if (owner === 'monitor') return engine.steadyStateMonitor;
    return engine.tickPipeline;
}

function describeTotal(frameCount, steps, skipped) {
    // Passo a passo (__GAAP.passo): 1 passo por frame, e o texto continua "N tick(s)".
    if (steps === frameCount && skipped === 0) return `${frameCount} tick(s)`;
    const perFrame = Math.round((steps / frameCount) * 100) / 100;
    const extra = skipped > 0 ? ` · ${skipped} frame(s) sem passo fora da média` : '';
    return `${frameCount} frame(s) · ${steps} passo(s) de física (${perFrame} por frame)${extra}`;
}

const REST_LABEL = 'restante (evento update_painel → painéis e gráficos)';

function round(value, digits = 3) {
    const factor = 10 ** digits;
    return Math.round(value * factor) / factor;
}

export function createTickProfiler({ engine, now = () => globalThis.performance.now() } = {}) {
    let active = false;
    let restoreFns = [];
    let ticks = [];
    let currentTick = null;

    const createPhaseWrapper = (method) => (original) => function profiledPhase(...args) {
        if (!active || !currentTick) return original.apply(this, args);

        const start = now();
        try {
            return original.apply(this, args);
        } finally {
            currentTick.fases[method] = (currentTick.fases[method] || 0) + (now() - start);
        }
    };

    const createRunWrapper = (original) => function profiledRun(...args) {
        if (!active || currentTick || !engine.isRunning) return original.apply(this, args);

        currentTick = { fases: {}, totalMs: 0, passos: 0 };
        const start = now();
        try {
            return original.apply(this, args);
        } finally {
            currentTick.totalMs = now() - start;
            ticks.push(currentTick);
            currentTick = null;
        }
    };

    // Conta só os passos que de fato rodaram: o vigiar (pausarNoErro) pode descartar os
    // subpassos restantes do frame, e esta camada pode estar por fora da dele.
    const createAdvanceCounter = (original) => function countedAdvance(...args) {
        if (!active || !currentTick) return original.apply(this, args);
        const startTime = engine.elapsedTime;
        const result = original.apply(this, args);
        if (engine.elapsedTime !== startTime) currentTick.passos += 1;
        return result;
    };

    const profiler = {
        get ativo() {
            return active;
        },

        start() {
            ticks = [];
            if (active) return;

            active = true;
            const pipeline = engine.tickPipeline;
            restoreFns = [
                wrapMethod(pipeline, 'run', createRunWrapper),
                wrapMethod(pipeline, 'advance', createAdvanceCounter),
                ...TICK_PHASES
                    .filter((phase) => typeof phaseTarget(phase, engine)?.[phase.method] === 'function')
                    .map((phase) =>
                        wrapMethod(phaseTarget(phase, engine), phase.method, createPhaseWrapper(phaseKey(phase)))
                    )
            ];
        },

        stop() {
            active = false;
            restoreFns.forEach((restore) => restore());
            restoreFns = [];
            return profiler.report();
        },

        report() {
            // Frames sem passo de física só redesenham: entrariam como ~0 ms e puxariam a média para baixo.
            const frames = ticks.filter((tick) => tick.passos > 0);
            if (frames.length === 0) return [];
            const skipped = ticks.length - frames.length;
            const steps = frames.reduce((sum, tick) => sum + tick.passos, 0);

            const stats = (values) => ({
                mediaMs: round(values.reduce((sum, value) => sum + value, 0) / values.length),
                maxMs: round(Math.max(...values))
            });

            const rows = TICK_PHASES.map((phase, index) => ({
                ordem: index + 1,
                fase: phaseKey(phase),
                descricao: phase.descricao,
                ...stats(frames.map((tick) => tick.fases[phaseKey(phase)] || 0))
            }));

            const rest = frames.map((tick) => Math.max(0,
                tick.totalMs - TICK_PHASES.reduce((sum, phase) => sum + (tick.fases[phaseKey(phase)] || 0), 0)
            ));
            rows.push({ ordem: rows.length + 1, fase: 'notify(panelUpdate)', descricao: REST_LABEL, ...stats(rest) });
            rows.push({ ordem: '', fase: 'TOTAL', descricao: describeTotal(frames.length, steps, skipped), ...stats(frames.map((tick) => tick.totalMs)) });
            return rows;
        },

        get tickCount() {
            return ticks.length;
        }
    };

    return profiler;
}

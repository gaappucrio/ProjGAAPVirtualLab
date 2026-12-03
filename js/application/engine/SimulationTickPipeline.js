import { BombaLogica } from '../../domain/components/BombaLogica.js';
import { TanqueLogico } from '../../domain/components/TanqueLogico.js';
import { ValvulaLogica } from '../../domain/components/ValvulaLogica.js';
import { ComponentEventPayloads, EngineEventPayloads } from '../events/EventPayloads.js';

// Passo fixo de física (como o modo dinâmico do DWSIM): o resultado não depende do fps.
// O tempo real de cada frame (x velocidade) entra num acumulador e é consumido em passos de
// FIXED_PHYSICS_DT_S. Sobrecarga (aba oculta, travamento) não gera rajada de passos.
export const FIXED_PHYSICS_DT_S = 0.05;
export const MAX_SUBSTEPS_PER_FRAME = 40;
export const MAX_FRAME_REAL_SECONDS = 0.25;
// Tolerância de ponto flutuante: 3 frames de 1/60 s devem render exatamente 1 passo de 0,05 s.
const ACCUMULATOR_EPSILON_S = 1e-9;

export class SimulationTickPipeline {
    constructor({ engine }) {
        this.engine = engine;
        this.accumulatorS = 0;
        this.lastSeenTimestamp = undefined;
    }

    // Zera o acumulador. Também é feito sozinho quando engine.lastTime muda fora do run() (start()).
    resetClock() {
        this.accumulatorS = 0;
        this.lastSeenTimestamp = undefined;
    }

    // Tempo simulado (s) que este frame adiciona ao acumulador: tempo real limitado x velocidade.
    // lastTime = 0 (ainda sem frame anterior) conta como frame zero, sem salto.
    consumeFrameTime(timestamp) {
        const engine = this.engine;
        const previous = engine.lastTime;
        if (previous !== this.lastSeenTimestamp) this.accumulatorS = 0;
        engine.lastTime = timestamp;
        this.lastSeenTimestamp = timestamp;

        if (!(previous > 0)) return 0;
        let realDt = (timestamp - previous) / 1000.0;
        if (!Number.isFinite(realDt) || realDt < 0) return 0;
        if (realDt > MAX_FRAME_REAL_SECONDS) realDt = MAX_FRAME_REAL_SECONDS;
        const speed = Number(engine.velocidade);
        return Number.isFinite(speed) && speed > 0 ? realDt * speed : 0;
    }

    updateHighLevelControls(dt) {
        this.engine.componentes.forEach((component) => {
            if (component instanceof TanqueLogico) component._rodarControlador(dt);
        });
    }

    updateComponentDynamics(dt) {
        this.engine.componentes.forEach((component) => {
            component.atualizarDinamica(dt, this.engine.hydraulicContext.getComponentFluid(component));
        });
    }

    solveHydraulicNetwork(dt) {
        this.engine.resolveHydraulicNetwork(dt);
    }

    syncPhysicalMetrics(dt) {
        this.engine.componentes.forEach((component) => {
            const fluid = this.engine.hydraulicContext.getComponentFluid(component);
            if (component instanceof TanqueLogico) component.atualizarFisica(dt, fluid);
            else component.sincronizarMetricasFisicas(fluid);
        });
    }

    notifySetpointActuators() {
        if (!this.engine.isRunning) return;

        this.engine.componentes.forEach((component) => {
            if (!(component instanceof TanqueLogico) || !component.isControleNivelAtuante()) return;

            const notificarEstado = (equipment) => {
                if (!(equipment instanceof ValvulaLogica)) return;
                equipment.notify(ComponentEventPayloads.state({
                    aberta: equipment.aberta,
                    grau: equipment.grauAbertura
                }));
            };
            const notificarBombaMantida = (equipment) => {
                if (!(equipment instanceof BombaLogica)) return;
                equipment.notify(ComponentEventPayloads.state({
                    isOn: equipment.isOn,
                    grau: equipment.getAcionamentoAlvo?.() ?? 100,
                    grauManual: equipment.grauAcionamento,
                    grauEfetivo: equipment.acionamentoEfetivo,
                    bloqueadaPorSetpoint: true
                }));
            };

            component.inputs.forEach(notificarEstado);
            component.outputs.forEach(notificarEstado);
            component.getAtuadoresControleNivel?.().bombas.forEach(notificarBombaMantida);
        });
    }

    // Um passo completo da física, sem depender do relógio do navegador.
    advance(dt) {
        this.engine.elapsedTime += dt;

        this.updateHighLevelControls(dt);
        this.updateComponentDynamics(dt);
        this.solveHydraulicNetwork(dt);
        this.syncPhysicalMetrics(dt);
        this.engine.steadyStateMonitor?.update(this.engine, dt);
    }

    // Um frame do navegador. `stepDt` (opcional, para ferramentas de debug) ignora o acumulador
    // e executa um único passo desse tamanho.
    run(timestamp, { stepDt = null } = {}) {
        if (!this.engine.isRunning) return;

        let frameDt;
        if (stepDt !== null) {
            this.engine.lastTime = timestamp;
            this.lastSeenTimestamp = timestamp;
            frameDt = stepDt;
            this.advance(stepDt);
        } else {
            frameDt = this.consumeFrameTime(timestamp);
            this.accumulatorS += frameDt;
            let steps = 0;
            while (this.accumulatorS + ACCUMULATOR_EPSILON_S >= FIXED_PHYSICS_DT_S && steps < MAX_SUBSTEPS_PER_FRAME) {
                this.advance(FIXED_PHYSICS_DT_S);
                this.accumulatorS -= FIXED_PHYSICS_DT_S;
                steps += 1;
            }
            // Estourou o limite de subpassos: descarta o excedente em vez de acumular dívida.
            if (this.accumulatorS + ACCUMULATOR_EPSILON_S >= FIXED_PHYSICS_DT_S) this.accumulatorS = 0;
            if (this.accumulatorS < 0) this.accumulatorS = 0;
        }

        this.engine.updatePipesVisual();
        // dt do evento = tempo simulado que o frame alimentou (nunca 0 em frame sem passo, que
        // faria o monitor redesenhar os gráficos a cada frame); a soma acompanha o tempo simulado.
        this.engine.notify(EngineEventPayloads.panelUpdate(frameDt));
    }
}

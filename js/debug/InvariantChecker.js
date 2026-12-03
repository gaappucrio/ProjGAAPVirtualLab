// =============================================
// DEBUG: checagens físicas automáticas a cada tick
// Arquivo: js/debug/InvariantChecker.js
// Tolerâncias calibradas rodando as plantas de Testes/plantas teste por 1800
// ticks sem nenhuma violação. Se uma regra disparar, é sinal de bug real ou de
// cenário fora do previsto: vale investigar com __GAAP.passo() e __GAAP.rastrear().
// =============================================

import { DrenoLogico } from '../domain/components/DrenoLogico.js';
import { FonteLogica } from '../domain/components/FonteLogica.js';
import { TanqueLogico } from '../domain/components/TanqueLogico.js';
import { TrocadorCalorLogico } from '../domain/components/TrocadorCalorLogico.js';
import { DEFAULT_ATMOSPHERIC_PRESSURE_BAR } from '../domain/units/HydraulicUnits.js';
import { wrapMethod } from './MethodWrap.js';

const FLOW_ABS_TOLERANCE_LPS = 1e-3;
const FLOW_REL_TOLERANCE = 0.01;
const TEMPERATURE_TOLERANCE_C = 0.01;
const NEGATIVE_FLOW_TOLERANCE_LPS = 1e-6;
const VOLUME_TOLERANCE_L = 1e-6;
const CONNECTION_PRESSURE_FIELDS = ['pressureBar', 'outletPressureBar', 'pipeInletPressureBar', 'pipeOutletPressureBar', 'sourcePressureBar'];
// Pressões de estado dos componentes (entrada, saída, sucção, descarga, por corrente...).
const COMPONENT_PRESSURE_FIELD = /^pressao\w*AtualBar$|^pressaoFundoBar$/;

export const INVARIANT_RULES = Object.freeze({
    NAO_FINITO: 'valor NaN ou infinito',
    PRESSAO_ABAIXO_VACUO: 'pressão manométrica abaixo do vácuo absoluto (< -1,013 bar)',
    VAZAO_NEGATIVA: 'vazão negativa numa conexão (o modelo é direcional)',
    BALANCO_PASSANTE: 'vazão de entrada ≠ saída em componente sem inventário',
    BALANCO_TANQUE: 'vazão registrada no tanque ≠ soma das conexões',
    VOLUME_FORA_LIMITES: 'volume do tanque fora de [0, capacidade]',
    VOLUME_ACIMA_PSV: 'volume do vaso fechado acima do ponto em que o gás chega ao set da PSV',
    TEMPERATURA_TROCADOR: 'temperatura de saída do trocador fora da faixa das entradas (2ª lei)',
    SOLVER_NAO_CONVERGIU: 'solver atingiu o limite de iterações ou de passes de estado (Newton sem convergir ou conjunto ativo que não assenta)'
});

function round(value, digits = 6) {
    const factor = 10 ** digits;
    return Math.round(value * factor) / factor;
}

function flowTolerance(...flows) {
    return FLOW_ABS_TOLERANCE_LPS + FLOW_REL_TOLERANCE * Math.max(0, ...flows.map(Math.abs));
}

function streamOfPort(portId) {
    return String(portId || '').endsWith('2') ? 2 : 1;
}

function cavityGrowthLps(component, stream = null) {
    return Object.entries(component.estadoHidraulico?.cavidadePorPorta || {})
        .filter(([port]) => stream === null || streamOfPort(port) === stream)
        .reduce((sum, [, cavity]) => sum + (Number(cavity?.crescimentoLps) || 0), 0);
}

export function checkInvariants(engine, { solverHitsThisTick = 0 } = {}) {
    const violations = [];
    // `campo` identifica a violação para agrupar repetições; `detalhe` pode conter valores que mudam a cada tick.
    const report = (regra, onde, campo, detalhe, valor) => violations.push({ regra, onde, campo, detalhe, valor: round(valor) });

    const flowOf = (connection) => engine.connectionStateStore.get(connection)?.flowLps || 0;
    const sumFlows = (connections) => connections.reduce((sum, connection) => sum + flowOf(connection), 0);

    const checkFinite = (source, onde) => {
        if (!source) return;
        Object.entries(source).forEach(([field, value]) => {
            if (typeof value === 'number' && !Number.isFinite(value)) report('NAO_FINITO', onde, field, field, value);
        });
    };

    engine.conexoes.forEach((connection) => {
        const state = engine.connectionStateStore.get(connection);
        if (!state) return;
        checkFinite(state, connection.id);

        if (state.flowLps < -NEGATIVE_FLOW_TOLERANCE_LPS) {
            report('VAZAO_NEGATIVA', connection.id, 'flowLps', 'flowLps', state.flowLps);
        }
        CONNECTION_PRESSURE_FIELDS.forEach((field) => {
            if (state[field] < -DEFAULT_ATMOSPHERIC_PRESSURE_BAR) report('PRESSAO_ABAIXO_VACUO', connection.id, field, field, state[field]);
        });
    });

    engine.componentes.forEach((component) => {
        const onde = component.tag;
        checkFinite(component, onde);
        checkFinite(component.estadoHidraulico, onde);

        Object.keys(component).filter((field) => COMPONENT_PRESSURE_FIELD.test(field)).forEach((field) => {
            if (component[field] < -DEFAULT_ATMOSPHERIC_PRESSURE_BAR) report('PRESSAO_ABAIXO_VACUO', onde, field, field, component[field]);
        });

        if (component instanceof FonteLogica || component instanceof DrenoLogico) return;

        const inputs = engine.getInputConnections(component);
        const outputs = engine.getOutputConnections(component);

        if (component instanceof TanqueLogico) {
            const qIn = sumFlows(inputs);
            const qOut = sumFlows(outputs);
            if (Math.abs(component.lastQin - qIn) > flowTolerance(component.lastQin, qIn)) {
                report('BALANCO_TANQUE', onde, 'entrada', `entrada: tanque ${round(component.lastQin, 4)} × conexões ${round(qIn, 4)} L/s`, component.lastQin - qIn);
            }
            if (Math.abs(component.lastQout - qOut) > flowTolerance(component.lastQout, qOut)) {
                report('BALANCO_TANQUE', onde, 'saida', `saída: tanque ${round(component.lastQout, 4)} × conexões ${round(qOut, 4)} L/s`, component.lastQout - qOut);
            }
            if (component.volumeAtual < 0 || component.volumeAtual > component.capacidadeMaxima + 1e-9) {
                report('VOLUME_FORA_LIMITES', onde, 'volumeAtual', `volumeAtual (capacidade ${component.capacidadeMaxima} L)`, component.volumeAtual);
            }
            if (component.isPassante?.()) {
                // Vaso fechado passante (padrão, toggle "Tanque real" desligado): sem acúmulo, como o
                // tanque do DWSIM estacionário. O volume fica congelado; o que entra tem de sair, descontado
                // o crescimento da cavidade de vapor nos bocais (separação de coluna).
                if (Math.abs(qIn - qOut + cavityGrowthLps(component)) > flowTolerance(qIn, qOut)) {
                    report('BALANCO_PASSANTE', onde, 'vazao', `tanque passante: entra ${round(qIn, 4)} × sai ${round(qOut, 4)} L/s`, qIn - qOut);
                }
                return;
            }
            // Vaso fechado com PSV: o volume não passa de V_set (o excedente sai como alívio).
            const volumeAlivioL = component.getVolumeAlivioL?.(engine.hydraulicContext?.getComponentFluid(component));
            if (Number.isFinite(volumeAlivioL) && component.volumeAtual > volumeAlivioL + VOLUME_TOLERANCE_L) {
                report('VOLUME_ACIMA_PSV', onde, 'volumeAtual', `volumeAtual (V no set da PSV ${round(volumeAlivioL, 3)} L)`, component.volumeAtual);
            }
            return;
        }

        if (component instanceof TrocadorCalorLogico) {
            [1, 2].forEach((stream) => {
                const qIn = sumFlows(inputs.filter((connection) => streamOfPort(connection.targetEndpoint?.portId) === stream));
                const qOut = sumFlows(outputs.filter((connection) => streamOfPort(connection.sourceEndpoint?.portId) === stream));
                if (Math.abs(qIn - qOut + cavityGrowthLps(component, stream)) > flowTolerance(qIn, qOut)) {
                    report('BALANCO_PASSANTE', onde, `corrente${stream}`, `corrente ${stream}: entra ${round(qIn, 4)} × sai ${round(qOut, 4)} L/s`, qIn - qOut);
                }
            });
            checkHeatExchangerTemperatures(engine, component, report);
            return;
        }

        const qIn = sumFlows(inputs);
        const qOut = sumFlows(outputs);
        if (Math.abs(qIn - qOut + cavityGrowthLps(component)) > flowTolerance(qIn, qOut)) {
            report('BALANCO_PASSANTE', onde, 'vazao', `entra ${round(qIn, 4)} × sai ${round(qOut, 4)} L/s`, qIn - qOut);
        }
    });

    if (solverHitsThisTick > 0) {
        report('SOLVER_NAO_CONVERGIU', 'solver global', 'maxIterationsHit', 'chamadas no limite neste tick', solverHitsThisTick);
    }

    return violations;
}

// Lê o contador acumulado de cada solver persistente do engine (qualquer
// propriedade *Solver com getMetrics, então um solver novo entra sozinho).
export function readSolverIterationState(engine) {
    const instances = {};
    Object.entries(engine).forEach(([key, value]) => {
        if (key.endsWith('Solver') && typeof value?.getMetrics === 'function') {
            instances[key] = value.getMetrics().maxIterationsHit || 0;
        }
    });
    return { instances };
}

// Delta por instância: um solver que aparece no meio da sessão começa sem histórico.
export function solverHitsDuringTick(before, after) {
    return Object.entries(after.instances).reduce((sum, [key, hits]) =>
        sum + Math.max(0, hits - (before.instances[key] ?? hits)), 0);
}

// Com o atraso térmico (branch de refatoração), a saída real pode ficar fora da
// faixa durante um transitório; a 2ª lei vale para a temperatura de equilíbrio (alvo).
function outletTemperature(exchanger, stream) {
    return stream === 1
        ? (exchanger.temperaturaSaidaAlvoC ?? exchanger.temperaturaSaidaC)
        : (exchanger.temperaturaSaida2AlvoC ?? exchanger.temperaturaSaida2C);
}

// Cada corrente com vazão é checada contra [entrada própria, referência], onde a
// referência é a entrada da outra corrente (duas correntes) ou a temperatura de
// serviço (utilidade, inclusive quando só a corrente 2 está ligada).
function checkHeatExchangerTemperatures(engine, exchanger, report) {
    const dual = engine.isTrocadorComDuasCorrentes?.(exchanger) === true;
    const streams = [
        { stream: 1, flow: exchanger.vazao1Lps, inlet: exchanger.temperaturaEntradaC, otherInlet: exchanger.temperaturaEntrada2C },
        { stream: 2, flow: exchanger.vazao2Lps, inlet: exchanger.temperaturaEntrada2C, otherInlet: exchanger.temperaturaEntradaC }
    ];

    streams.forEach(({ stream, flow, inlet, otherInlet }) => {
        if (!(flow > 1e-6)) return;

        const reference = dual ? otherInlet : exchanger.temperaturaServicoC;
        const low = Math.min(inlet, reference);
        const high = Math.max(inlet, reference);
        const temperature = outletTemperature(exchanger, stream);
        if (temperature < low - TEMPERATURE_TOLERANCE_C || temperature > high + TEMPERATURE_TOLERANCE_C) {
            report('TEMPERATURA_TROCADOR', exchanger.tag, `corrente${stream}`,
                `saída da corrente ${stream} fora de [${round(low, 2)}, ${round(high, 2)}] °C`, temperature);
        }
    });
}

export function createInvariantMonitor({ engine, logger = console } = {}) {
    let active = false;
    let restore = null;
    let options = { pausarNoErro: false };
    let tickIndex = 0;
    let haltRequested = false;
    const occurrences = new Map();

    const record = (violation) => {
        const key = `${violation.regra}|${violation.onde}|${violation.campo}`;
        const existing = occurrences.get(key);
        if (existing) {
            existing.vezes += 1;
            existing.ultimoTick = tickIndex;
            existing.ultimoValor = violation.valor;
            return false;
        }

        occurrences.set(key, {
            regra: violation.regra,
            descricao: INVARIANT_RULES[violation.regra],
            onde: violation.onde,
            detalhe: violation.detalhe,
            valor: violation.valor,
            ultimoValor: violation.valor,
            vezes: 1,
            primeiroTick: tickIndex,
            tempoS: round(engine.elapsedTime, 3),
            ultimoTick: tickIndex
        });
        return true;
    };

    const afterTick = (solverHitsThisTick) => {
        tickIndex += 1;
        const violations = checkInvariants(engine, { solverHitsThisTick });
        const fresh = violations.filter(record);

        fresh.forEach((violation) => {
            logger.warn?.(
                `[GAAP debug] ⚠ ${INVARIANT_RULES[violation.regra]} · ${violation.onde} · ${violation.detalhe}` +
                ` = ${violation.valor} · tick ${tickIndex}, t = ${engine.elapsedTime.toFixed(3)} s`
            );
        });

        if (fresh.length > 0 && options.pausarNoErro) {
            haltRequested = true;
            if (engine.isRunning) engine.stop();
            logger.info?.('[GAAP debug] simulação pausada na violação. Use __GAAP.passo() para avançar.');
        }
    };

    // Checa cada passo de física (advance), não cada frame: com o passo fixo, um frame roda de 0 a
    // MAX_SUBSTEPS_PER_FRAME passos, e checar só no fim do frame esconderia violações intermediárias.
    const createCheckedAdvance = (original) => function checkedAdvance(...args) {
        if (!active) return original.apply(this, args);
        // pausarNoErro: o laço de subpassos de run() não relê isRunning; depois da parada,
        // os subpassos restantes do mesmo frame são descartados. Com a simulação de novo rodando
        // (▶ depois da pausa), o pedido antigo não vale mais.
        if (haltRequested) {
            if (!engine.isRunning) return undefined;
            haltRequested = false;
        }

        const solverBefore = readSolverIterationState(engine);
        const result = original.apply(this, args);
        afterTick(solverHitsDuringTick(solverBefore, readSolverIterationState(engine)));
        return result;
    };

    const monitor = {
        get ativo() {
            return active;
        },

        start(userOptions = {}) {
            options = { pausarNoErro: false, ...userOptions };
            if (active) return;
            active = true;
            restore = wrapMethod(engine.tickPipeline, 'advance', createCheckedAdvance);
        },

        stop() {
            active = false;
            restore?.();
            restore = null;
        },

        reset() {
            occurrences.clear();
            tickIndex = 0;
            haltRequested = false;
        },

        // Lido pelo passo a passo para interromper um passo(n) longo na violação.
        consumeHalt() {
            const halted = haltRequested;
            haltRequested = false;
            return halted;
        },

        report() {
            return [...occurrences.values()];
        }
    };

    return monitor;
}

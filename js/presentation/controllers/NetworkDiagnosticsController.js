import { ENGINE_EVENTS } from '../../application/events/EventTypes.js';
import { analyzeHydraulicNetwork } from '../../domain/services/HydraulicNetworkAnalyzer.js';
import { subscribeLanguageChanges, t } from '../i18n/LanguageManager.js';

// Diagnósticos do solver (metrics.lastDiagnostics) que o usuário precisa ver: sem o banner, só o console de
// debug os mostrava. Mensagens literais em pt-BR, como as demais deste arquivo.
const SOLVER_DIAGNOSTIC_MESSAGES = Object.freeze({
    global_not_converged: () => 'Solver hidráulico não convergiu neste passo: a última estimativa foi mantida.',
    global_status_not_settled: () => 'Solver hidráulico: retenções e tetos de vazão não assentaram; o resultado é aproximado.',
    pump_beyond_curve: (tags) => `Bomba além do fim da curva${tags}: ela não soma carga, dissipa como uma resistência.`,
    pump_shutoff: (tags) => `Bomba ligada sem vazão${tags}: toda a potência no eixo aquece o líquido parado na carcaça.`,
    pump_low_flow_heating: (tags) => `Vazão abaixo da mínima térmica${tags}: o líquido aquecido pelas perdas da bomba já não teria NPSH suficiente.`,
    global_vapor_floor: (tags) => `Pressão chegou à de vapor${tags}: a coluna de líquido se rompe e a vazão fica limitada pelo trecho de montante (sifão ou sucção alta demais).`,
    global_below_vapor_pressure: (tags) => `Pressão abaixo da pressão de vapor${tags}: haveria cavitação ou separação de coluna.`
});

// Uma mensagem por código (os componentes de ocorrências repetidas se juntam), na ordem de chegada.
export function describeSolverDiagnostics(diagnostics = []) {
    const byCode = new Map();
    (diagnostics || []).forEach((diagnostic) => {
        if (!SOLVER_DIAGNOSTIC_MESSAGES[diagnostic?.code]) return;
        if (!byCode.has(diagnostic.code)) byCode.set(diagnostic.code, []);
        (diagnostic.componentTags || []).forEach((tag) => {
            if (!byCode.get(diagnostic.code).includes(tag)) byCode.get(diagnostic.code).push(tag);
        });
    });
    return [...byCode.entries()].map(([code, tags]) => ({
        code,
        message: SOLVER_DIAGNOSTIC_MESSAGES[code](tags.length > 0 ? ` em ${tags.join(', ')}` : '')
    }));
}

function buildTopologyDiagnosticState(analysis) {
    if (!analysis?.hasDirectedCycle) {
        return {
            visible: false,
            severity: 'info',
            code: 'open_network'
        };
    }

    const cyclicIslandCount = analysis.cyclicIslands?.length || 0;
    const floatingCount = analysis.floatingCyclicIslands?.length || 0;
    const activePumpFloatingCount = (analysis.floatingCyclicIslands || [])
        .filter((island) => island.hasActivePump)
        .length;

    if (floatingCount > 0) {
        return {
            visible: true,
            severity: activePumpFloatingCount > 0 ? 'warning' : 'info',
            code: activePumpFloatingCount > 0
                ? 'floating_active_closed_loop'
                : 'floating_passive_closed_loop',
            cyclicIslandCount,
            floatingCount,
            activePumpFloatingCount
        };
    }

    return {
        visible: true,
        severity: 'warning',
        code: 'closed_loop_nodal',
        cyclicIslandCount,
        floatingCount: 0,
        activePumpFloatingCount: 0
    };
}

// Topologia (malhas fechadas) mais os diagnósticos do solver; o banner aparece se houver qualquer um.
export function buildNetworkDiagnosticState(analysis, solverDiagnostics = []) {
    const topology = buildTopologyDiagnosticState(analysis);
    const solverMessages = describeSolverDiagnostics(solverDiagnostics);
    if (solverMessages.length === 0) return { ...topology, topologyVisible: topology.visible };
    return {
        ...topology,
        topologyVisible: topology.visible,
        visible: true,
        severity: 'warning',
        solverMessages
    };
}

function topologyMessageForState(state) {
    if (state.code === 'floating_passive_closed_loop') {
        return t('networkDiagnostics.floatingPassive', { count: state.floatingCount });
    }
    if (state.code === 'floating_active_closed_loop') {
        return t('networkDiagnostics.floatingActive', { count: state.activePumpFloatingCount });
    }
    return t('networkDiagnostics.closedLoop', { count: state.cyclicIslandCount });
}

function messageForState(state) {
    if (!state.visible) return '';
    const parts = [];
    if (state.topologyVisible) parts.push(topologyMessageForState(state));
    (state.solverMessages || []).forEach((entry) => parts.push(entry.message));
    return parts.join(' • ');
}

export function setupNetworkDiagnosticsController({ engine } = {}) {
    if (!engine || typeof document === 'undefined') return null;

    const banner = document.getElementById('network-diagnostics-banner');
    if (!banner) return null;

    const render = () => {
        const analysis = analyzeHydraulicNetwork({
            componentes: engine.componentes,
            conexoes: engine.conexoes
        });
        const state = buildNetworkDiagnosticState(analysis, engine.getSolverMetrics?.().lastDiagnostics);

        banner.hidden = !state.visible;
        banner.style.display = state.visible ? 'block' : 'none';
        banner.dataset.severity = state.severity;
        const message = messageForState(state);
        if (banner.textContent !== message) banner.textContent = message;
    };

    const unsubscribeEngine = engine.subscribe((event) => {
        if ([
            ENGINE_EVENTS.SELECTION,
            ENGINE_EVENTS.PANEL_UPDATE,
            ENGINE_EVENTS.SIMULATION_CONFIG,
            ENGINE_EVENTS.CONNECTION_COMMITTED,
            ENGINE_EVENTS.CONNECTION_REMOVED
        ].includes(event.tipo)) {
            render();
        }
    });
    const unsubscribeLanguage = subscribeLanguageChanges(render);

    render();

    return () => {
        unsubscribeEngine();
        unsubscribeLanguage();
    };
}

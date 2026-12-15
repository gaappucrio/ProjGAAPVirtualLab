import { analyzeHydraulicNetwork } from '../../domain/services/HydraulicNetworkAnalyzer.js';
import { getLanguage } from '../i18n/LanguageManager.js';
import { createWorkspaceSnapshot, restoreWorkspaceSnapshot } from '../controllers/UndoController.js';
import { getComponentDefinition } from '../registry/ComponentDefinitionRegistry.js';
import { applyComponentClipboardSnapshot, cloneSnapshotValue } from '../controllers/ClipboardController.js';
import { ConnectionModel } from '../../domain/models/ConnectionModel.js';
import { DEFAULT_PIPE_SCHEMATIC_LENGTH_M } from '../../domain/units/HydraulicUnits.js';
import { getUnitPreferences, setUnitPreference } from '../units/DisplayUnits.js';

export const FLOWCHART_DOCUMENT_TYPE = 'gaap-virtual-lab-flowchart';
// Versões do documento:
//  1 - formato original (sem unidades; campos de componente acrescentados ao longo do tempo).
//  2 - inclui as preferências de unidade (`units`) e passa pelo passo de migração v1 -> v2.
// Campos opcionais não exigem nova versão: `snapshot.estadoControleNivel` (estado do PI do tanque, v2) ausente
// abre com o PI zerado, que é exatamente o comportamento anterior; ver applyComponentClipboardSnapshot.
export const FLOWCHART_DOCUMENT_VERSION = 2;

function setIfMissing(properties, key, value) {
    if (!(key in properties)) properties[key] = value;
}

// Passo v1 -> v2: campos que arquivos antigos não gravam recebem o valor que o comportamento da época
// implicava, e não o padrão atual do componente (que pode ser outro). Só preenche o que está ausente:
// um arquivo v1 recente, que já traz o campo, não é alterado.
const COMPONENT_V1_DEFAULTS = {
    valve: (properties) => {
        // Antes da opção, a perda de estrangulamento (1/f - 1) sempre entrava no K da válvula.
        setIfMissing(properties, 'considerarPerdaEstrangulamento', true);
        setIfMissing(properties, 'unidadeCoeficienteVazao', 'cv');
        setIfMissing(properties, 'atrasoAtuadorS', 0);
    },
    pump: (properties) => {
        setIfMissing(properties, 'modoCurva', 'curva');
        // Antes da curva de potência com P0, a bomba sem vazão não consumia nada.
        setIfMissing(properties, 'potenciaShutoffFracao', 0);
    },
    tank: (properties) => {
        // Arquivos antigos: tanque aberto, com coluna de líquido, perdas nos bocais ligadas e sem PSV.
        setIfMissing(properties, 'tipoTanque', 'atmosferico');
        setIfMissing(properties, 'considerarPerdasBocais', true);
        setIfMissing(properties, 'considerarColunaLiquido', true);
        setIfMissing(properties, 'usarGeometriaBocal', false);
        setIfMissing(properties, 'pressaoAlivioBar', null);
    },
    sink: (properties) => {
        setIfMissing(properties, 'usarGeometriaBocal', false);
    },
    heat_exchanger: (properties) => {
        // Só havia um K (valia para as duas correntes), sem fator F e com a temperatura de saída instantânea
        // (volume interno 0 desliga o atraso de primeira ordem).
        if ('perdaLocalK' in properties) setIfMissing(properties, 'perdaLocal2K', properties.perdaLocalK);
        setIfMissing(properties, 'fatorF', 1);
        setIfMissing(properties, 'volumeInternoL', 0);
        setIfMissing(properties, 'tipoPerfilGrafico', 'position');
    }
};

function migrateV1ToV2(document) {
    const workspace = document.workspace;

    (workspace.components || []).forEach((entry) => {
        const snapshot = entry?.snapshot;
        const applyDefaults = COMPONENT_V1_DEFAULTS[snapshot?.type];
        if (!applyDefaults) return;
        if (!snapshot.properties || typeof snapshot.properties !== 'object') snapshot.properties = {};
        applyDefaults(snapshot.properties);
    });

    (workspace.connections || []).forEach((connection) => {
        // Formato antigo: trecho esquemático fixo de 1 m + comprimento extra digitado.
        if (!('comprimentoM' in connection) && Number.isFinite(Number(connection.extraLengthM))) {
            connection.comprimentoM = DEFAULT_PIPE_SCHEMATIC_LENGTH_M + Math.max(0, Number(connection.extraLengthM));
        }
        delete connection.extraLengthM;
    });

    // Arquivo v1 não guarda unidades: ao abrir, as preferências atuais do usuário ficam como estão.
    delete document.units;
    return document;
}

// Um passo por versão: MIGRATIONS[n] leva o documento da versão n para n + 1.
const MIGRATIONS = {
    1: migrateV1ToV2
};

export function migrateFlowchartDocument(document) {
    let version = Number.isInteger(document?.version) && document.version >= 1 ? document.version : 1;
    if (version > FLOWCHART_DOCUMENT_VERSION) {
        throw new Error(`Arquivo de fluxograma da versao ${version}, mais nova que a suportada (${FLOWCHART_DOCUMENT_VERSION}).`);
    }

    while (version < FLOWCHART_DOCUMENT_VERSION) {
        document = MIGRATIONS[version](document);
        version += 1;
        document.version = version;
    }
    return document;
}

function cloneJsonValue(value) {
    return JSON.parse(JSON.stringify(value));
}

function safeFileNamePart(value) {
    const text = String(value || '').trim().toLowerCase();
    const normalized = text
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '');

    return normalized || 'fluxograma';
}

function summarizeNetworkAnalysis(analysis) {
    return {
        hasDirectedCycle: analysis.hasDirectedCycle,
        cyclicComponentIds: [...analysis.cyclicComponentIds],
        islands: analysis.islands.map((island) => ({
            componentIds: [...island.componentIds],
            connectionIds: [...island.connectionIds],
            hasDirectedCycle: island.hasDirectedCycle,
            hasPressureBoundary: island.hasPressureBoundary,
            hasActivePump: island.hasActivePump,
            isFloating: island.isFloating
        })),
        diagnostics: analysis.diagnostics.map((diagnostic) => ({ ...diagnostic }))
    };
}

export function createFlowchartDocument(engine, { name = 'Fluxograma GAAP' } = {}) {
    const workspace = createWorkspaceSnapshot(engine);
    const analysis = analyzeHydraulicNetwork({
        componentes: engine?.componentes || [],
        conexoes: engine?.conexoes || []
    });

    return {
        type: FLOWCHART_DOCUMENT_TYPE,
        version: FLOWCHART_DOCUMENT_VERSION,
        name,
        exportedAt: new Date().toISOString(),
        language: getLanguage(),
        app: 'GAAP Virtual Lab',
        units: getUnitPreferences(),
        workspace,
        analysis: summarizeNetworkAnalysis(analysis)
    };
}

function assertWorkspaceShape(workspace) {
    if (!workspace || typeof workspace !== 'object') {
        throw new Error('Arquivo de fluxograma invalido: workspace ausente.');
    }

    if (!Array.isArray(workspace.components) || !Array.isArray(workspace.connections)) {
        throw new Error('Arquivo de fluxograma invalido: componentes ou conexoes ausentes.');
    }

    workspace.components.forEach((entry) => {
        if (!entry?.id || !entry?.snapshot?.type) {
            throw new Error('Arquivo de fluxograma invalido: componente sem id ou tipo.');
        }
    });

    workspace.connections.forEach((connection) => {
        if (!connection?.sourceId || !connection?.targetId) {
            throw new Error('Arquivo de fluxograma invalido: conexao sem origem ou destino.');
        }
    });
}

export function parseFlowchartDocument(payload) {
    const parsed = typeof payload === 'string' ? JSON.parse(payload) : cloneJsonValue(payload);
    const isDocument = parsed?.type === FLOWCHART_DOCUMENT_TYPE;
    // Workspace solto (sem envelope) é o formato original: versão 1.
    const document = isDocument
        ? parsed
        : {
            type: FLOWCHART_DOCUMENT_TYPE,
            version: 1,
            name: 'Fluxograma importado',
            workspace: parsed
        };

    assertWorkspaceShape(document.workspace);
    migrateFlowchartDocument(document);

    return {
        document,
        workspace: document.workspace
    };
}

// Aplica as unidades salvas no arquivo; sem `units` (arquivo v1) as preferências atuais permanecem.
function applyDocumentUnits(units) {
    if (!units || typeof units !== 'object') return;
    Object.entries(units).forEach(([category, unitId]) => setUnitPreference(category, unitId));
}

function loadWorkspaceIntoEngine(engine, workspace) {
    if (!engine || !workspace) return false;

    if (engine.isRunning) engine.stop();
    engine.clear();
    engine.setUsarAlturaRelativa?.(workspace.config?.usarAlturaRelativa === true);
    engine.setUsarNpshaRealista?.(workspace.config?.usarNpshaRealista === true);
    engine.setUsarAtuadorBancadaReal?.(workspace.config?.usarAtuadorBancadaReal === true);
    engine.setUsarTanqueReal?.(workspace.config?.usarTanqueReal === true);

    const componentsById = new Map();

    (workspace.components || []).forEach((entry) => {
        const componentSnapshot = entry.snapshot;
        const spec = getComponentDefinition(componentSnapshot.type);
        if (!spec) return;

        const logica = new spec.Classe(entry.id, componentSnapshot.tag, componentSnapshot.x, componentSnapshot.y);
        applyComponentClipboardSnapshot(componentSnapshot, logica, { tag: componentSnapshot.tag });
        logica.x = componentSnapshot.x;
        logica.y = componentSnapshot.y;
        engine.add(logica);
        componentsById.set(entry.id, logica);
    });

    (workspace.connections || []).forEach((connectionSnapshot) => {
        const sourceComponent = componentsById.get(connectionSnapshot.sourceId);
        const targetComponent = componentsById.get(connectionSnapshot.targetId);
        if (!sourceComponent || !targetComponent) return;

        sourceComponent.conectarSaida(targetComponent);
        engine.addConnection(new ConnectionModel({
            ...connectionSnapshot,
            sourceEndpoint: cloneSnapshotValue(connectionSnapshot.sourceEndpoint),
            targetEndpoint: cloneSnapshotValue(connectionSnapshot.targetEndpoint)
        }));
    });

    engine.componentes.forEach((component) => {
        component.garantirConsistenciaControleNivel?.();
    });

    return true;
}

export function restoreFlowchartDocument(engine, payload, { undoManager } = {}) {
    const { workspace, document: doc } = parseFlowchartDocument(payload);
    if (engine?.componentes?.length || engine?.conexoes?.length) {
        undoManager?.record('import-flowchart');
    }

    const hasDomCanvas = typeof window !== 'undefined'
        && typeof document !== 'undefined'
        && Boolean(document.getElementById?.('workspace-canvas'));

    const restored = hasDomCanvas
        ? restoreWorkspaceSnapshot(engine, workspace, { undoManager })
        : loadWorkspaceIntoEngine(engine, workspace);

    if (restored) applyDocumentUnits(doc?.units);

    return {
        restored,
        document: doc
    };
}

function getFlowchartFileName(document = {}) {
    const baseName = safeFileNamePart(document.name || 'fluxograma-gaap');
    return `${baseName}.gaap-flow.json`;
}

export function downloadFlowchartDocument(engine, options = {}) {
    if (typeof document === 'undefined') return null;

    const flowchart = createFlowchartDocument(engine, options);
    const blob = new Blob([JSON.stringify(flowchart, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');

    link.href = url;
    link.download = getFlowchartFileName(flowchart);
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);

    return flowchart;
}

export function readFlowchartFile(file) {
    return new Promise((resolve, reject) => {
        if (!file) {
            reject(new Error('Nenhum arquivo selecionado.'));
            return;
        }

        const reader = new FileReader();
        reader.onload = () => {
            try {
                resolve(parseFlowchartDocument(String(reader.result || '')));
            } catch (error) {
                reject(error);
            }
        };
        reader.onerror = () => reject(reader.error || new Error('Falha ao ler arquivo.'));
        reader.readAsText(file, 'utf-8');
    });
}

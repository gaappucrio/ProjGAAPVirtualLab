import { ComponentEventPayloads } from '../../application/events/EventPayloads.js';
import { BombaLogica, POTENCIA_SHUTOFF_FRACAO_MAX, POTENCIA_SHUTOFF_FRACAO_PADRAO } from '../../domain/components/BombaLogica.js';
import { DrenoLogico } from '../../domain/components/DrenoLogico.js';
import { FonteLogica } from '../../domain/components/FonteLogica.js';
import { cloneFluido } from '../../domain/components/Fluido.js';
import { TanqueLogico } from '../../domain/components/TanqueLogico.js';
import { TrocadorCalorLogico } from '../../domain/components/TrocadorCalorLogico.js';
import { ValvulaLogica } from '../../domain/components/ValvulaLogica.js';
import { ConnectionModel } from '../../domain/models/ConnectionModel.js';
import { FabricaDeEquipamentos, updatePortStates } from '../../infrastructure/dom/ComponentVisualFactory.js';
import { applyComponentVisualRotation } from '../../infrastructure/dom/ComponentVisualTransform.js';
import { GRID_SIZE } from '../../infrastructure/dom/ComponentVisualConfig.js';
import { isEnglishLanguage } from '../i18n/LanguageManager.js';
import { makeComponentDraggable } from './DragDropController.js';
import { updateAllPipes } from './PipeController.js';
import { clearVisualSelection } from './WorkspaceSelectionController.js';

const PASTE_OFFSET = GRID_SIZE;

const COMMON_CLONEABLE_PROPERTIES = [
    'diametroConexaoM',
    'rotacaoVisualGraus'
];

const CLONEABLE_PROPERTIES_BY_TYPE = {
    source: [
        'pressaoFonteBar',
        'vazaoMaxima',
        'fluidoEntrada',
        'fluidoEntradaPresetId',
        // Ausentes em arquivos antigos: a fonte nova já nasce volumétrica, que era o único modo.
        'modoVazaoMaxima',
        'vazaoMaximaEspecificada'
    ],
    sink: [
        'pressaoSaidaBar',
        'perdaEntradaK',
        'usarGeometriaBocal'
    ],
    pump: [
        'isOn',
        'vazaoNominal',
        'grauAcionamento',
        'acionamentoEfetivo',
        'pressaoMaxima',
        'eficienciaHidraulica',
        'eficienciaAtual',
        'npshRequeridoM',
        'npshRequeridoAtualM',
        'tempoRampaSegundos',
        'fracaoMelhorEficiencia',
        'potenciaShutoffFracao',
        'modoCurva'
    ],
    valve: [
        'aberta',
        'grauAbertura',
        'aberturaEfetiva',
        'cv',
        'unidadeCoeficienteVazao',
        'perdaLocalK',
        'considerarPerdaEstrangulamento',
        'perfilCaracteristica',
        'tipoCaracteristica',
        'tabelaCaracteristica',
        'rangeabilidade',
        'tempoCursoSegundos',
        'atrasoAtuadorS'
    ],
    tank: [
        'capacidadeMaxima',
        'volumeAtual',
        'alturaUtilMetros',
        'coeficienteSaida',
        'considerarPerdasBocais',
        'considerarColunaLiquido',
        'usarGeometriaBocal',
        'alturaBocalEntradaM',
        'alturaBocalSaidaM',
        'volumeInicial',
        'tipoTanque',
        'pressaoPreCargaBar',
        'pressaoAlivioBar',
        'fluidoConteudo',
        'setpointAtivo',
        'setpoint',
        'kp',
        'ki',
        'kd'
    ],
    heat_exchanger: [
        'temperaturaServicoC',
        'areaM2',
        'uaWPorK',
        'perdaLocalK',
        'perdaLocal2K',
        'fatorF',
        'efetividadeMaxima',
        'volumeInternoL',
        'tipoPerfilGrafico'
    ]
};

function getComponentTypeKey(component) {
    if (component instanceof DrenoLogico) return 'sink';
    if (component instanceof BombaLogica) return 'pump';
    if (component instanceof ValvulaLogica) return 'valve';
    if (component instanceof TanqueLogico) return 'tank';
    if (component instanceof TrocadorCalorLogico) return 'heat_exchanger';
    if (component instanceof FonteLogica) return 'source';
    return null;
}

function isFluidLike(value) {
    return value
        && typeof value === 'object'
        && 'densidade' in value
        && 'viscosidadeDinamicaPaS' in value
        && 'pressaoVaporBar' in value;
}

export function cloneSnapshotValue(value) {
    if (isFluidLike(value)) return cloneFluido(value);
    if (Array.isArray(value)) return value.map((item) => cloneSnapshotValue(item));
    if (value && typeof value === 'object') {
        if (value instanceof Set) return new Set([...value].map((item) => cloneSnapshotValue(item)));
        if (value instanceof Map) {
            return new Map([...value].map(([key, item]) => [key, cloneSnapshotValue(item)]));
        }

        return Object.fromEntries(
            Object.entries(value).map(([key, item]) => [key, cloneSnapshotValue(item)])
        );
    }

    return value;
}

function getCloneablePropertyKeys(type) {
    return [
        ...COMMON_CLONEABLE_PROPERTIES,
        ...(CLONEABLE_PROPERTIES_BY_TYPE[type] || [])
    ];
}

function buildClonedComponentTag(originalTag) {
    const suffix = isEnglishLanguage() ? 'copy' : 'copia';
    return `${String(originalTag || '').trim()} - ${suffix}`.trim();
}

export function createComponentClipboardSnapshot(component) {
    const type = getComponentTypeKey(component);
    if (!type) return null;

    const properties = {};
    getCloneablePropertyKeys(type).forEach((key) => {
        if (!Object.hasOwn(component, key)) return;
        properties[key] = cloneSnapshotValue(component[key]);
    });

    const snapshot = {
        type,
        tag: component.tag,
        x: Number(component.x) || 0,
        y: Number(component.y) || 0,
        properties
    };
    // Estado do PI de nível: sem ele, restaurar (arquivo, desfazer, colar) zera a integral e a válvula salta.
    if (type === 'tank' && typeof component.getEstadoControleNivel === 'function') {
        snapshot.estadoControleNivel = cloneSnapshotValue(component.getEstadoControleNivel());
    }
    return snapshot;
}

function createConnectionClipboardSnapshot(connection) {
    return {
        sourceId: connection.sourceId,
        targetId: connection.targetId,
        sourceEndpoint: cloneSnapshotValue(connection.sourceEndpoint),
        targetEndpoint: cloneSnapshotValue(connection.targetEndpoint),
        diameterM: connection.diameterM,
        roughnessMm: connection.roughnessMm,
        comprimentoM: connection.comprimentoM,
        perdaLocalK: connection.perdaLocalK,
        designVelocityMps: connection.designVelocityMps,
        designFlowLps: connection.designFlowLps
    };
}

function createComponentGroupClipboardSnapshot(components, connections = []) {
    const selectedComponents = [...new Set((components || []).filter(Boolean))];
    if (selectedComponents.length === 0) return null;
    if (selectedComponents.length === 1) return createComponentClipboardSnapshot(selectedComponents[0]);

    const selectedIds = new Set(selectedComponents.map((component) => component.id));
    const componentSnapshots = selectedComponents
        .map((component) => ({
            originalId: component.id,
            snapshot: createComponentClipboardSnapshot(component)
        }))
        .filter((entry) => entry.snapshot);

    if (componentSnapshots.length === 0) return null;

    return {
        kind: 'component-group',
        components: componentSnapshots,
        connections: (connections || [])
            .filter((connection) => selectedIds.has(connection.sourceId) && selectedIds.has(connection.targetId))
            .map((connection) => createConnectionClipboardSnapshot(connection))
    };
}

export function applyComponentClipboardSnapshot(snapshot, component, { tag } = {}) {
    if (!snapshot || !component) return component;

    const allowedProperties = new Set(getCloneablePropertyKeys(snapshot.type));
    Object.entries(snapshot.properties || {}).forEach(([key, value]) => {
        if (!allowedProperties.has(key)) return;
        component[key] = cloneSnapshotValue(value);
    });
    // Arquivos anteriores ao tipo de tanque e às perdas nos bocais não os gravam;
    // eles foram feitos com o tanque aberto e com as perdas ligadas.
    if (snapshot.type === 'tank') {
        const properties = snapshot.properties || {};
        if (!('tipoTanque' in properties)) component.tipoTanque = 'atmosferico';
        if (!('considerarPerdasBocais' in properties)) component.considerarPerdasBocais = true;
        // Arquivos anteriores à PSV (2026-11-11) não tinham alívio: o vaso fechado ia até a trava.
        if (!('pressaoAlivioBar' in properties)) component.pressaoAlivioBar = null;
        // Campo ausente (arquivo antigo) ou inválido: PI zerado, como antes de o estado ser gravado.
        component.setEstadoControleNivel?.(snapshot.estadoControleNivel);
    }

    // Arquivos anteriores à potência no shutoff não a gravam: a bomba sem vazão não consumia nada (fração 0).
    if (snapshot.type === 'pump' && !('potenciaShutoffFracao' in (snapshot.properties || {}))) {
        component.potenciaShutoffFracao = 0;
    }
    // Potência no shutoff de arquivo editado à mão: fora de 0–200% (ou não numérica) volta ao padrão.
    if (snapshot.type === 'pump' && Object.hasOwn(component, 'potenciaShutoffFracao')) {
        const bruto = component.potenciaShutoffFracao;
        const fracao = typeof bruto === 'number' || (typeof bruto === 'string' && bruto.trim() !== '') ? Number(bruto) : NaN;
        component.potenciaShutoffFracao = Number.isFinite(fracao) && fracao >= 0 && fracao <= POTENCIA_SHUTOFF_FRACAO_MAX
            ? fracao
            : POTENCIA_SHUTOFF_FRACAO_PADRAO;
    }

    // Tabela da válvula vinda de arquivo editado à mão: guarda só a forma normalizada (ou a reta padrão),
    // para não regravar uma estrutura inválida ao salvar ou copiar de novo.
    if (snapshot.type === 'valve' && Object.hasOwn(component, 'tabelaCaracteristica')) {
        component.tabelaCaracteristica = component.getTabelaCaracteristica();
    }

    // Arquivos anteriores ao K por lado só tinham perdaLocalK, que valia para as duas correntes.
    if (snapshot.type === 'heat_exchanger') {
        const properties = snapshot.properties || {};
        if (!('perdaLocal2K' in properties) && 'perdaLocalK' in properties) component.perdaLocal2K = component.perdaLocalK;
    }

    if (tag !== undefined) component.tag = tag;
    component.x = Number(component.x) || 0;
    component.y = Number(component.y) || 0;

    return component;
}

function isTextEditingTarget(target) {
    const tagName = target?.tagName?.toLowerCase?.();
    return tagName === 'input'
        || tagName === 'textarea'
        || tagName === 'select'
        || target?.isContentEditable === true;
}

function snapToGrid(value) {
    return Math.round((Number(value) || 0) / GRID_SIZE) * GRID_SIZE;
}

export function syncComponentVisualState(component) {
    component.notify(ComponentEventPayloads.tagUpdate());

    if (component instanceof FonteLogica) {
        component.notify(ComponentEventPayloads.state({ fluidUpdate: true }));
        return;
    }

    if (component instanceof BombaLogica) {
        component.notify(ComponentEventPayloads.state({
            isOn: component.isOn,
            grau: component.grauAcionamento,
            grauEfetivo: component.acionamentoEfetivo
        }));
        return;
    }

    if (component instanceof ValvulaLogica) {
        component.notify(ComponentEventPayloads.state({
            aberta: component.aberta,
            grau: component.grauAbertura,
            grauEfetivo: component.aberturaEfetiva,
            cv: component.cv,
            unidadeCoeficienteVazao: component.unidadeCoeficienteVazao,
            perdaLocalK: component.perdaLocalK,
            considerarPerdaEstrangulamento: component.considerarPerdaEstrangulamento,
            perfilCaracteristica: component.perfilCaracteristica,
            tipoCaracteristica: component.tipoCaracteristica,
            tabelaCaracteristica: component.getTabelaCaracteristica?.(),
            rangeabilidade: component.rangeabilidade,
            tempoCursoSegundos: component.tempoCursoSegundos,
            atrasoAtuadorS: component.atrasoAtuadorS
        }));
        return;
    }

    if (component instanceof TanqueLogico) {
        component.sincronizarMetricasFisicas?.();
        const fluidoConteudo = component.getFluidoConteudo?.() || component.fluidoConteudo;
        component.notify(ComponentEventPayloads.volumeUpdate({
            perc: component.capacidadeMaxima > 0 ? component.volumeAtual / component.capacidadeMaxima : 0,
            abs: component.volumeAtual,
            qIn: component.lastQin || 0,
            qOut: component.lastQout || 0,
            pBottom: component.pressaoFundoBar,
            fluidoConteudo
        }));
        component.notify(ComponentEventPayloads.setpointUpdate());
        return;
    }

    if (component instanceof TrocadorCalorLogico) {
        component.sincronizarMetricasFisicas?.();
        component.notify(ComponentEventPayloads.state({
            fluxoReal: component.fluxoReal,
            temperaturaEntradaC: component.temperaturaEntradaC,
            temperaturaSaidaC: component.temperaturaSaidaC,
            deltaTemperaturaC: component.deltaTemperaturaC,
            cargaTermicaW: component.cargaTermicaW,
            efetividadeAtual: component.efetividadeAtual,
            deltaPAtualBar: component.deltaPAtualBar
        }));
    }
}

function getSelectedComponents(engine) {
    if (engine.selectedComponents?.length) return engine.selectedComponents;

    const selectedVisuals = [...document.querySelectorAll('.placed-component.selected')]
        .map((element) => element.logica)
        .filter(Boolean);

    if (selectedVisuals.length) return selectedVisuals;
    if (engine.selectedComponent) return [engine.selectedComponent];
    return [];
}

function pasteComponentFromSnapshot({ engine, snapshot, pasteCount, selectAfterPaste = true, undoManager = null }) {
    const workspaceCanvas = document.getElementById('workspace-canvas');
    if (!workspaceCanvas || !snapshot) return null;

    const x = snapToGrid(snapshot.x + (PASTE_OFFSET * pasteCount));
    const y = snapToGrid(snapshot.y + (PASTE_OFFSET * pasteCount));
    const tag = buildClonedComponentTag(snapshot.tag);
    const visual = FabricaDeEquipamentos.criar(snapshot.type, x, y, false, { tag });

    if (!visual?.logica) return null;

    applyComponentClipboardSnapshot(snapshot, visual.logica, { tag });
    visual.logica.x = x;
    visual.logica.y = y;
    visual.style.left = `${x}px`;
    visual.style.top = `${y}px`;
    applyComponentVisualRotation(visual.logica, visual.logica.rotacaoVisualGraus);

    workspaceCanvas.appendChild(visual);
    makeComponentDraggable(visual, { undoManager });
    syncComponentVisualState(visual.logica);

    if (selectAfterPaste) {
        clearVisualSelection();
        visual.classList.add('selected');
        engine.selectComponent(visual.logica);
        updatePortStates();
    }

    return visual.logica;
}

function pasteGroupFromSnapshot({ engine, snapshot, pasteCount, undoManager = null }) {
    if (!snapshot?.components?.length) return [];

    const clonedByOriginalId = new Map();
    const clonedComponents = [];

    snapshot.components.forEach((entry) => {
        const cloned = pasteComponentFromSnapshot({
            engine,
            snapshot: entry.snapshot,
            pasteCount,
            selectAfterPaste: false,
            undoManager
        });

        if (!cloned) return;
        clonedByOriginalId.set(entry.originalId, cloned);
        clonedComponents.push(cloned);
    });

    snapshot.connections?.forEach((connectionSnapshot) => {
        const sourceComponent = clonedByOriginalId.get(connectionSnapshot.sourceId);
        const targetComponent = clonedByOriginalId.get(connectionSnapshot.targetId);
        if (!sourceComponent || !targetComponent) return;

        sourceComponent.conectarSaida(targetComponent);
        const connection = new ConnectionModel({
            ...connectionSnapshot,
            sourceId: sourceComponent.id,
            targetId: targetComponent.id,
            sourceEndpoint: cloneSnapshotValue(connectionSnapshot.sourceEndpoint),
            targetEndpoint: cloneSnapshotValue(connectionSnapshot.targetEndpoint)
        });
        engine.addConnection(connection);
    });

    clearVisualSelection();
    const selectedIds = new Set(clonedComponents.map((component) => component.id));
    document.querySelectorAll('.placed-component').forEach((element) => {
        element.classList.toggle('selected', selectedIds.has(element.dataset.id));
    });
    engine.selectComponents(clonedComponents);
    updatePortStates();
    updateAllPipes();

    return clonedComponents;
}

function pasteClipboardSnapshot({ engine, snapshot, pasteCount, undoManager = null }) {
    if (snapshot?.kind === 'component-group') {
        return pasteGroupFromSnapshot({ engine, snapshot, pasteCount, undoManager });
    }

    return pasteComponentFromSnapshot({ engine, snapshot, pasteCount, undoManager });
}

export function setupClipboardController({ engine, undoManager } = {}) {
    if (!engine || typeof document === 'undefined') return;

    let copiedSnapshot = null;
    let pasteCount = 0;

    document.addEventListener('keydown', (event) => {
        if (isTextEditingTarget(event.target)) return;
        if (!(event.ctrlKey || event.metaKey) || event.altKey) return;

        const key = String(event.key || '').toLowerCase();

        if (key === 'c') {
            const selectedComponents = getSelectedComponents(engine);
            if (!selectedComponents.length) return;

            copiedSnapshot = createComponentGroupClipboardSnapshot(selectedComponents, engine.conexoes);
            pasteCount = 0;
            if (copiedSnapshot) event.preventDefault();
            return;
        }

        if (key === 'v') {
            if (!copiedSnapshot) return;

            event.preventDefault();
            undoManager?.record('paste-components');
            pasteCount += 1;
            pasteClipboardSnapshot({ engine, snapshot: copiedSnapshot, pasteCount, undoManager });
        }
    });
}

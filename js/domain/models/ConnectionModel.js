import {
    DEFAULT_PIPE_DIAMETER_M,
    DEFAULT_PIPE_LENGTH_M,
    DEFAULT_PIPE_SCHEMATIC_LENGTH_M,
    DEFAULT_PIPE_MINOR_LOSS,
    DEFAULT_PIPE_ROUGHNESS_MM,
    DEFAULT_DESIGN_VELOCITY_MPS,
    areaFromDiameter
} from '../units/HydraulicUnits.js';

let nextConnectionSequence = 1;

function nextConnectionId() {
    const id = `conn-${String(nextConnectionSequence).padStart(4, '0')}`;
    nextConnectionSequence += 1;
    return id;
}

// Ao reutilizar um id explicito (importacao/restauracao), avanca o contador para evitar ids duplicados.
function registerExplicitConnectionId(id) {
    const match = /^conn-(\d+)$/.exec(String(id ?? ''));
    if (!match) return;
    const sequence = Number(match[1]);
    if (Number.isFinite(sequence) && sequence + 1 > nextConnectionSequence) {
        nextConnectionSequence = sequence + 1;
    }
}

function normalizeEndpoint(endpoint, fallbackType) {
    const normalized = endpoint || {};
    return {
        portType: normalized.portType || fallbackType,
        portId: normalized.portId || normalized.dataset?.portId || normalized.portType || fallbackType,
        offsetX: Number(normalized.offsetX) || 0,
        offsetY: Number(normalized.offsetY) || 0,
        floorOffsetY: Number(normalized.floorOffsetY) || 0,
        dynamicHeight: normalized.dynamicHeight || null
    };
}

function finiteNumber(value) {
    const numericValue = Number(value);
    return Number.isFinite(numericValue) ? numericValue : null;
}

function positiveNumber(value, fallback) {
    const numericValue = finiteNumber(value);
    return numericValue !== null && numericValue > 0 ? numericValue : fallback;
}

function nonNegativeNumber(value, fallback) {
    const numericValue = finiteNumber(value);
    return numericValue !== null && numericValue >= 0 ? numericValue : fallback;
}

export class ConnectionModel {
    constructor({
        id = nextConnectionId(),
        sourceId,
        targetId,
        sourceEndpoint,
        targetEndpoint,
        diameterM = DEFAULT_PIPE_DIAMETER_M,
        roughnessMm = DEFAULT_PIPE_ROUGHNESS_MM,
        comprimentoM,
        // Formato antigo (até 2026-11): trecho esquemático de 1 m + comprimento extra.
        extraLengthM,
        perdaLocalK = DEFAULT_PIPE_MINOR_LOSS,
        designVelocityMps = DEFAULT_DESIGN_VELOCITY_MPS,
        designFlowLps = 0,
        transientFlowLps = 0,
        lastResolvedFlowLps = 0
    }) {
        this.id = id;
        registerExplicitConnectionId(id);
        this.sourceId = sourceId;
        this.targetId = targetId;
        this.sourceEndpoint = normalizeEndpoint(sourceEndpoint, 'out');
        this.targetEndpoint = normalizeEndpoint(targetEndpoint, 'in');
        this.diameterM = positiveNumber(diameterM, DEFAULT_PIPE_DIAMETER_M);
        this.roughnessMm = nonNegativeNumber(roughnessMm, DEFAULT_PIPE_ROUGHNESS_MM);
        const comprimentoLegadoM = finiteNumber(extraLengthM) === null
            ? null
            : DEFAULT_PIPE_SCHEMATIC_LENGTH_M + nonNegativeNumber(extraLengthM, 0);
        this.comprimentoM = nonNegativeNumber(comprimentoM ?? comprimentoLegadoM, DEFAULT_PIPE_LENGTH_M);
        this.perdaLocalK = nonNegativeNumber(perdaLocalK, DEFAULT_PIPE_MINOR_LOSS);
        this.designVelocityMps = positiveNumber(designVelocityMps, DEFAULT_DESIGN_VELOCITY_MPS);
        this.designFlowLps = nonNegativeNumber(designFlowLps, 0);
        this.transientFlowLps = nonNegativeNumber(transientFlowLps, 0);
        this.lastResolvedFlowLps = nonNegativeNumber(lastResolvedFlowLps, 0);
        this.areaM2 = areaFromDiameter(this.diameterM);
    }

    refreshDerivedState() {
        this.areaM2 = areaFromDiameter(this.diameterM);
        return this;
    }
}

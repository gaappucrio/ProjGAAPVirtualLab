// =======================================
// DOMAIN: Cálculos Hidráulicos de Tubulação
// Arquivo: js/domain/services/PipeHydraulics.js
// =======================================

import {
    DEFAULT_FLUID_VISCOSITY_PA_S,
    DEFAULT_PIPE_DIAMETER_M,
    DEFAULT_PIPE_LENGTH_M,
    DEFAULT_PIPE_FRICTION,
    DEFAULT_PIPE_MINOR_LOSS,
    DEFAULT_PIPE_ROUGHNESS_MM,
    DEFAULT_DESIGN_VELOCITY_MPS,
    areaFromDiameter,
    lpsToM3s
} from '../units/HydraulicUnits.js';
import { clamp } from '../components/BaseComponente.js';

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

/**
 * Calcula o diâmetro interno sugerido a partir da vazão em m³/s e da
 * velocidade média desejada. É a forma direta de d = sqrt(4Q / (pi v)).
 */
export function diameterFromM3sVelocity(flowM3s, velocityMps) {
    if (flowM3s <= 0 || velocityMps <= 0) return 0;
    return Math.sqrt((4 * flowM3s) / (Math.PI * velocityMps));
}

/**
 * Versão compatível com a base interna do simulador, onde vazão é L/s.
 */
export function diameterFromFlowVelocity(flowLps, velocityMps = DEFAULT_DESIGN_VELOCITY_MPS) {
    return diameterFromM3sVelocity(lpsToM3s(flowLps), velocityMps);
}

export function getCurrentDesignFlowCandidateLps(conn, state = {}) {
    return Math.max(
        0,
        state.targetFlowLps || 0,
        state.flowLps || 0,
        conn?.lastResolvedFlowLps || 0
    );
}

function ensureConnectionDesignFlowLps(conn, state = {}) {
    if (!conn) return 0;

    const currentCandidateLps = getCurrentDesignFlowCandidateLps(conn, state);
    if (!Number.isFinite(conn.designFlowLps) || conn.designFlowLps <= 0) {
        conn.designFlowLps = currentCandidateLps;
    }

    return Math.max(0, conn.designFlowLps || 0);
}

export function getSuggestedDiameterForConnection(conn, state = {}) {
    const designVelocityMps = positiveNumber(conn?.designVelocityMps, DEFAULT_DESIGN_VELOCITY_MPS);
    return diameterFromFlowVelocity(ensureConnectionDesignFlowLps(conn, state), designVelocityMps);
}

/**
 * Classifica o regime de escoamento pelo número de Reynolds.
 */
function classifyFlowRegime(reynolds) {
    if (reynolds <= 0) return 'sem fluxo';
    if (reynolds < 2100) return 'laminar';
    if (reynolds < 4000) return 'transição';
    return 'turbulento';
}

/**
 * Calcula o número de Reynolds para um escoamento.
 */
function reynoldsFromFlow(flowLps, diameterM, areaM2, density, viscosityPaS) {
    if (!(flowLps > 1e-12) || !(diameterM > 0) || !(areaM2 > 0)) return 0;
    const safeDensity = positiveNumber(density, 0);
    if (safeDensity <= 0) return 0;
    const velocity = lpsToM3s(flowLps) / areaM2;
    return (safeDensity * velocity * diameterM) / positiveNumber(viscosityPaS, DEFAULT_FLUID_VISCOSITY_PA_S);
}

/**
 * Fator de atrito de Churchill (1977), válido em todos os regimes. É a fórmula
 * que o DWSIM usa entre Re 2100 e 4000
 * (FlowPackageBaseClass.FrictionFactor).
 */
export function churchillFrictionFactor(reynolds, relativeRoughness) {
    const a = Math.pow(8 / reynolds, 12);
    const b = Math.pow(
        2.457 * Math.log(1 / (Math.pow(7 / reynolds, 0.9) + (0.27 * relativeRoughness))),
        16
    );
    const c = Math.pow(37530 / reynolds, 16);
    return 8 * Math.pow(a + (1 / Math.pow(b + c, 1.5)), 1 / 12);
}

/**
 * Fator de atrito de Chen (1979), explícito, a fórmula do DWSIM para Re > 4000
 * (FlowPackageBaseClass.FrictionFactor).
 */
export function chenFrictionFactor(reynolds, relativeRoughness) {
    const a1 = Math.log10(
        (Math.pow(relativeRoughness, 1.1096) / 2.8257) + Math.pow(5.8506 / reynolds, 0.8961)
    );
    const b1 = -2 * Math.log10((relativeRoughness / 3.7065) - ((5.0452 * a1) / reynolds));
    return Math.pow(1 / b1, 2);
}

// Faixas de suavização entre as fórmulas vizinhas (o DWSIM troca de fórmula em degrau em Re 2100 e 4000).
const BLEND_LAMINAR_TO_CHURCHILL = [2000, 2300];
const BLEND_CHURCHILL_TO_CHEN = [3500, 4500];
const MAX_FRICTION_FACTOR = 0.15;

// Smoothstep (3t² − 2t³): vale 0 em lo e 1 em hi, com derivada nula nas duas pontas (continuidade C1).
function smoothstep(reynolds, [low, high]) {
    const t = Math.min(1, Math.max(0, (reynolds - low) / (high - low)));
    return t * t * (3 - (2 * t));
}

/**
 * Fator de atrito de Darcy, as mesmas fórmulas do DWSIM: 64/Re (Re < 2100),
 * Churchill (2100 a 4000) e Chen (Re > 4000). Os degraus do DWSIM em 2100 e 4000
 * são suavizados com smoothstep (C1) em Re 2000–2300 (64/Re → Churchill) e
 * 3500–4500 (Churchill → Chen); fora dessas faixas o valor é idêntico ao do DWSIM.
 * Os degraus faziam o Newton do solver oscilar quando o Re cruzava a fronteira.
 * Teto de 0,15 fora do laminar.
 */
export function darcyFrictionFactor(reynolds, relativeRoughness) {
    if (!Number.isFinite(reynolds) || !(reynolds > 1e-9)) return DEFAULT_PIPE_FRICTION;
    if (reynolds < BLEND_LAMINAR_TO_CHURCHILL[0]) return 64 / reynolds;

    let factor;
    if (reynolds < BLEND_LAMINAR_TO_CHURCHILL[1]) {
        const weight = smoothstep(reynolds, BLEND_LAMINAR_TO_CHURCHILL);
        factor = ((1 - weight) * (64 / reynolds)) + (weight * churchillFrictionFactor(reynolds, relativeRoughness));
    } else if (reynolds <= BLEND_CHURCHILL_TO_CHEN[0]) {
        factor = churchillFrictionFactor(reynolds, relativeRoughness);
    } else if (reynolds < BLEND_CHURCHILL_TO_CHEN[1]) {
        const weight = smoothstep(reynolds, BLEND_CHURCHILL_TO_CHEN);
        factor = ((1 - weight) * churchillFrictionFactor(reynolds, relativeRoughness))
            + (weight * chenFrictionFactor(reynolds, relativeRoughness));
    } else {
        factor = chenFrictionFactor(reynolds, relativeRoughness);
    }
    return Math.min(factor, MAX_FRICTION_FACTOR);
}

/**
 * Obtém propriedades hidráulicas da tubulação para uma vazão.
 */
export function getPipeHydraulics(conn, geometry, areaM2, flowLps, density, viscosityPaS) {
    ensureConnectionProperties(conn);
    const safeAreaM2 = positiveNumber(areaM2, conn.areaM2);
    const lengthM = nonNegativeNumber(
        geometry?.lengthM,
        conn.comprimentoM
    );
    const reynolds = reynoldsFromFlow(flowLps, conn.diameterM, safeAreaM2, density, viscosityPaS);
    const relativeRoughness = conn.diameterM > 0
        ? (Math.max(0, conn.roughnessMm || 0) / 1000) / conn.diameterM
        : 0;
    const frictionFactor = darcyFrictionFactor(reynolds, relativeRoughness);
    const velocityMps = safeAreaM2 > 0 ? lpsToM3s(flowLps) / safeAreaM2 : 0;

    return {
        velocityMps,
        reynolds,
        relativeRoughness,
        frictionFactor,
        regime: classifyFlowRegime(reynolds),
        distributedLossCoeff: frictionFactor * (lengthM / Math.max(conn.diameterM, 0.001))
    };
}

/**
 * Calcula o tempo de resposta hidráulica da conexão.
 */
export function getConnectionResponseTimeS(conn, geometry, fluidoOperante) {
    ensureConnectionProperties(conn);
    const lengthM = nonNegativeNumber(
        geometry?.lengthM,
        conn.comprimentoM
    );
    const density = positiveNumber(fluidoOperante?.densidade, 997);
    const viscosityPaS = positiveNumber(fluidoOperante?.viscosidadeDinamicaPaS, DEFAULT_FLUID_VISCOSITY_PA_S);
    const lineVolumeL = lengthM * conn.areaM2 * 1000;
    const densityFactor = clamp(density / 997, 0.55, 1.8);
    const viscosityFactor = clamp(viscosityPaS / DEFAULT_FLUID_VISCOSITY_PA_S, 0.5, 8);
    const baseTimeS = 0.08 + (lengthM * 0.035) + (lineVolumeL * 0.018 * densityFactor);
    return clamp(baseTimeS * Math.pow(viscosityFactor, 0.12), 0.05, 2.8);
}

/**
 * Garante que a conexão tenha parâmetros hidráulicos padrão.
 */
export function ensureConnectionProperties(conn) {
    conn.diameterM = positiveNumber(conn.diameterM, DEFAULT_PIPE_DIAMETER_M);
    conn.roughnessMm = nonNegativeNumber(conn.roughnessMm, DEFAULT_PIPE_ROUGHNESS_MM);
    conn.comprimentoM = nonNegativeNumber(conn.comprimentoM, DEFAULT_PIPE_LENGTH_M);
    conn.perdaLocalK = nonNegativeNumber(conn.perdaLocalK, DEFAULT_PIPE_MINOR_LOSS);
    conn.designVelocityMps = positiveNumber(conn.designVelocityMps, DEFAULT_DESIGN_VELOCITY_MPS);
    conn.designFlowLps = nonNegativeNumber(conn.designFlowLps, 0);
    conn.transientFlowLps = nonNegativeNumber(conn.transientFlowLps, 0);
    conn.lastResolvedFlowLps = nonNegativeNumber(conn.lastResolvedFlowLps, 0);

    conn.areaM2 = areaFromDiameter(conn.diameterM);
    return conn;
}

// Constantes e conversoes usadas pelo dominio hidraulico.

const CONSTANTES_CONVERSAO = Object.freeze({
    barParaPa: 100000,
    gravidade: 9.81,
    lpsParaM3s: 0.001,
    m3sParaLps: 1000
});

const PADROES_HIDRAULICOS = Object.freeze({
    epsilonVazaoLps: 0.0001,
    diametroPadraoTuboM: 0.08,
    fatorAtritoPadrao: 0.028,
    rugosidadePadraoMm: 0.045,
    comprimentoRetoEsquematicoPadraoM: 1,
    // Cano novo é ideal (adimensional, 0 m, sem atrito de comprimento), como as correntes do DWSIM;
    // o usuário digita o comprimento na aba Avançado do cano.
    comprimentoPadraoM: 0,
    perdaLocalPadraoK: 0,
    perdaEntradaPadraoK: 0,
    velocidadeProjetoPadraoMps: 2.0,
    densidadePadraoKgM3: 997,
    viscosidadePadraoPaS: 0.00089,
    calorEspecificoPadraoJkgK: 4182,
    // Massa molar da água, H2O (IUPAC, pesos atômicos padrão): 18,015 g/mol = kg/kmol.
    massaMolarAguaGMol: 18.015,
    pressaoVaporPadraoBar: 0.0317,
    pressaoAtmosfericaPadraoBar: 1.01325,
    vazaoMaximaRedeLps: 500,
    vazaoPadraoFonteLps: 32 / 3.6,
    // Fallback do importador DWSIM quando a corrente não traz pressão (manométrica).
    pressaoPadraoFonteBar: 1.5,
    // Pressão inicial de uma fonte nova, absoluta (a manométrica sai da Patm do fluido de entrada).
    pressaoAbsolutaInicialFonteBar: 1
});

export const BAR_TO_PA = CONSTANTES_CONVERSAO.barParaPa;
export const GRAVITY = CONSTANTES_CONVERSAO.gravidade;
export const EPSILON_FLOW = PADROES_HIDRAULICOS.epsilonVazaoLps;
export const DEFAULT_PIPE_DIAMETER_M = PADROES_HIDRAULICOS.diametroPadraoTuboM;
export const DEFAULT_PIPE_FRICTION = PADROES_HIDRAULICOS.fatorAtritoPadrao;
export const DEFAULT_PIPE_ROUGHNESS_MM = PADROES_HIDRAULICOS.rugosidadePadraoMm;
export const DEFAULT_PIPE_SCHEMATIC_LENGTH_M = PADROES_HIDRAULICOS.comprimentoRetoEsquematicoPadraoM;
export const DEFAULT_PIPE_LENGTH_M = PADROES_HIDRAULICOS.comprimentoPadraoM;
export const DEFAULT_PIPE_MINOR_LOSS = PADROES_HIDRAULICOS.perdaLocalPadraoK;
export const DEFAULT_ENTRY_LOSS = PADROES_HIDRAULICOS.perdaEntradaPadraoK;
export const DEFAULT_DESIGN_VELOCITY_MPS = PADROES_HIDRAULICOS.velocidadeProjetoPadraoMps;
export const DEFAULT_FLUID_DENSITY_KG_M3 = PADROES_HIDRAULICOS.densidadePadraoKgM3;
export const DEFAULT_FLUID_VISCOSITY_PA_S = PADROES_HIDRAULICOS.viscosidadePadraoPaS;
export const DEFAULT_FLUID_SPECIFIC_HEAT_JKGK = PADROES_HIDRAULICOS.calorEspecificoPadraoJkgK;
export const WATER_MOLAR_MASS_G_MOL = PADROES_HIDRAULICOS.massaMolarAguaGMol;
export const DEFAULT_FLUID_VAPOR_PRESSURE_BAR = PADROES_HIDRAULICOS.pressaoVaporPadraoBar;
export const DEFAULT_ATMOSPHERIC_PRESSURE_BAR = PADROES_HIDRAULICOS.pressaoAtmosfericaPadraoBar;
export const MAX_NETWORK_FLOW_LPS = PADROES_HIDRAULICOS.vazaoMaximaRedeLps;
export const DEFAULT_SOURCE_MAX_FLOW_LPS = PADROES_HIDRAULICOS.vazaoPadraoFonteLps;
export const DEFAULT_SOURCE_PRESSURE_BAR = PADROES_HIDRAULICOS.pressaoPadraoFonteBar;
export const INITIAL_SOURCE_ABSOLUTE_PRESSURE_BAR = PADROES_HIDRAULICOS.pressaoAbsolutaInicialFonteBar;

export function lpsToM3s(value) {
    return value * CONSTANTES_CONVERSAO.lpsParaM3s;
}

export function m3sToLps(value) {
    return value * CONSTANTES_CONVERSAO.m3sParaLps;
}

export function areaFromDiameter(diameterM) {
    return Math.PI * Math.pow(diameterM / 2, 2);
}

export function pressureFromHeadBar(headM, density) {
    const safeHeadM = Number(headM);
    const safeDensity = Number(density);
    if (!Number.isFinite(safeHeadM) || !Number.isFinite(safeDensity) || safeDensity <= 0) return 0;
    return (safeDensity * GRAVITY * safeHeadM) / BAR_TO_PA;
}

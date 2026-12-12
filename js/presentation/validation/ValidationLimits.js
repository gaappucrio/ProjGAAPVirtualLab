// Limites de validação das entradas da interface (unidades base: m, L, bar, kg/m³, °C).
// Fonte única: os atributos min/max do HTML e os validadores leem daqui.
export const VALIDATION_LIMITS = Object.freeze({
    pipeDiameterM: Object.freeze({ min: 0.001, max: 2 }),
    nozzleDiameterM: Object.freeze({ min: 0.001, max: 2 }),
    pipeLengthM: Object.freeze({ min: 0, max: 10000 }),
    tankCapacityL: Object.freeze({ min: 0.1, max: 1000000 }),
    tankHeightM: Object.freeze({ min: 0.1, max: 50 }),
    sourcePressureBarG: Object.freeze({ max: 20 }),
    sinkPressureBarG: Object.freeze({ max: 20 }),
    // Água a 200 °C já passa de 15 bar de pressão de vapor.
    vaporPressureBar: Object.freeze({ min: 0, max: 20 }),
    sourceFlowLps: Object.freeze({ min: 0, max: 500 }),
    // Massa molar do fluido (g/mol): de H2 (~2) a óleos pesados (~1000), com folga.
    molarMassGMol: Object.freeze({ min: 1, max: 2000 }),
    pumpNominalFlowLps: Object.freeze({ min: 0, max: 500 })
});

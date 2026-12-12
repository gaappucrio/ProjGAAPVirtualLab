import {
    DEFAULT_ATMOSPHERIC_PRESSURE_BAR,
    DEFAULT_FLUID_VAPOR_PRESSURE_BAR,
    DEFAULT_FLUID_VISCOSITY_PA_S,
    WATER_MOLAR_MASS_G_MOL
} from '../../domain/units/HydraulicUnits.js';

export const FLUID_PRESETS = Object.freeze({
    agua: Object.freeze({
        nome: 'Água',
        densidade: 997,
        temperatura: 25,
        viscosidadeDinamicaPaS: DEFAULT_FLUID_VISCOSITY_PA_S,
        calorEspecificoJkgK: 4182,
        massaMolarGMol: WATER_MOLAR_MASS_G_MOL,
        pressaoVaporBar: DEFAULT_FLUID_VAPOR_PRESSURE_BAR,
        pressaoAtmosfericaBar: DEFAULT_ATMOSPHERIC_PRESSURE_BAR,
        corVisual: '#3498db'
    }),
    // Óleo hidráulico mineral ISO VG 32 (Shell Tellus S2 MX 32, ficha técnica v4.1): ρ e μ a 25 °C pela
    // expansão de Cragoe (NBS MP 97) e pela equação de Walther (ASTM D341); cp de Cragoe; Pv desprezível
    // (piso numérico). Detalhes em Fluido.js (OIL_*). O id fica 'oleo_leve' por compatibilidade com arquivos.
    oleo_leve: Object.freeze({
        nome: 'Óleo ISO VG 32',
        densidade: 847.07,
        temperatura: 25,
        viscosidadeDinamicaPaS: 0.05542,
        calorEspecificoJkgK: 1915.8,
        // Mistura de hidrocarbonetos sem massa molar definida: a vazão molar fica indisponível.
        massaMolarGMol: null,
        pressaoVaporBar: 0.0001,
        pressaoAtmosfericaBar: DEFAULT_ATMOSPHERIC_PRESSURE_BAR,
        corVisual: '#f1c40f'
    }),
    // Etilenoglicol 30% em massa em água (MEGlobal Ethylene Glycol Product Guide, 2013, Figs. 7, 8 e 17);
    // Pv por Raoult sobre a água (IAPWS-IF97). Detalhes em Fluido.js (GLYCOL_*).
    glicol_30: Object.freeze({
        nome: 'Etilenoglicol 30%',
        densidade: 1036.79,
        temperatura: 25,
        viscosidadeDinamicaPaS: 0.0018452,
        calorEspecificoJkgK: 3817.4,
        // Média pela fração mássica: 1 / (0,30/62,068 + 0,70/18,015) = 22,888 g/mol
        // (etilenoglicol C2H6O2 = 62,068 g/mol; água = 18,015 g/mol).
        massaMolarGMol: 1 / (0.30 / 62.068 + 0.70 / WATER_MOLAR_MASS_G_MOL),
        pressaoVaporBar: 0.028193,
        pressaoAtmosfericaBar: DEFAULT_ATMOSPHERIC_PRESSURE_BAR,
        corVisual: '#8b5a2b'
    })
});

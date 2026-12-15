import {
    DEFAULT_ATMOSPHERIC_PRESSURE_BAR,
    DEFAULT_FLUID_SPECIFIC_HEAT_JKGK,
    DEFAULT_FLUID_VAPOR_PRESSURE_BAR,
    DEFAULT_FLUID_VISCOSITY_PA_S,
    WATER_MOLAR_MASS_G_MOL
} from '../units/HydraulicUnits.js';

const DEFAULT_FLUID_NAME = '\u00c1gua'; // Nome deafault do fluido com código Unicode para o caractere "Á" para evitar problemas de codificação em diferentes ambientes.
const DEFAULT_FLUID_DENSITY = 997.0;
const DEFAULT_FLUID_TEMPERATURE = 25.0;
const DEFAULT_FLUID_VISUAL_COLOR = '#3498db';

function positiveNumber(value, fallback, minimum = Number.EPSILON) {
    const numericValue = Number(value);
    if (!Number.isFinite(numericValue)) return fallback;
    return Math.max(minimum, numericValue);
}

// Massa molar em g/mol (= kg/kmol); null quando o fluido não tem uma definida (óleo mineral, mistura com
// componente desconhecido). Não depende da temperatura.
function molarMassOrNull(value) {
    if (value === null || value === undefined || value === '') return null;
    const numericValue = Number(value);
    return Number.isFinite(numericValue) && numericValue > 0 ? numericValue : null;
}

export function getFluidMolarMassGMol(fluido) {
    return molarMassOrNull(fluido?.massaMolarGMol);
}

function isMixture(fluido) {
    if (!fluido || !fluido.composicao) return false;
    return Object.keys(fluido.composicao).length > 1;
}

export const FLUID_FAMILY = Object.freeze({
    WATER: 'water',
    OIL: 'oil',
    GLYCOL: 'glycol',
    CUSTOM: 'custom'
});

/**
 * Classifica o nome de um fluido/componente em sua família físico-química padronizada.
 * Centraliza em uma única fonte da verdade o mapeamento de sinônimos e termos em português e inglês.
 */
export function getFluidFamily(name) {
    const norm = (name || '').toLowerCase();
    if (norm.includes('água') || norm.includes('agua') || norm.includes('water')) return FLUID_FAMILY.WATER;
    if (norm.includes('óleo') || norm.includes('oleo') || norm.includes('oil')) return FLUID_FAMILY.OIL;
    if (norm.includes('glicol') || norm.includes('glycol')) return FLUID_FAMILY.GLYCOL;
    return FLUID_FAMILY.CUSTOM;
}

// Estados de referência a 25 °C. Óleo e glicol (passo 9h) têm fonte verificável para todas as
// propriedades; ver OIL_* e GLYCOL_* abaixo e o REFACTORING_SUMMARY.
const PRESET_REFERENCE_STATES = Object.freeze({
    [FLUID_FAMILY.WATER]: Object.freeze({ temp: 25, density: 997, vaporPressure: 0.0317, viscosity: 0.00089, specificHeat: 4182 }),
    [FLUID_FAMILY.OIL]: Object.freeze({ temp: 25, density: 847.07, vaporPressure: 0.0001, viscosity: 0.05542, specificHeat: 1915.8 }),
    [FLUID_FAMILY.GLYCOL]: Object.freeze({ temp: 25, density: 1036.79, vaporPressure: 0.028193, viscosity: 0.0018452, specificHeat: 3817.4 })
});

// ---- Óleo mineral (família OIL). Referência: Shell Tellus S2 MX 32 (ISO VG 32), ficha técnica v4.1 (2016):
// ρ15 = 0,854 kg/L; ν = 340 / 32 / 5,4 cSt a 0 / 40 / 100 °C. ----
// Viscosidade cinemática pela equação de Walther (ASTM D341), log log(ν + 0,7) = A − B·log T(K), com a
// inclinação B dos pontos de 40 e 100 °C; ela prevê 336 cSt a 0 °C (ficha: 340). A ancora a referência.
const OIL_WALTHER_SLOPE_B = 3.74658;
const OIL_WALTHER_MIN_CST = 0.35;
// Expansão térmica e cp: C. S. Cragoe, Thermal Properties of Petroleum Products, NBS Misc. Publ. 97 (1929),
// Tabela 20, forma métrica (d = massa específica a 15 °C em g/mL, t em °C):
//   V(t)/V15 = 1 + A(t − 15) + B(t − 15)²,  log(A·10⁵) = 1,09 + 0,70/d,  log(B·10⁸) = 2,10/d − 0,69  (±5%)
//   cp = (0,403 + 0,00081·t)/√d cal/(g·°C)  (±5%, d de 0,72 a 0,96, 0 a 400 °C)
const OIL_CP_A = 0.403;
const OIL_CP_B = 0.00081;
// Pv do óleo mineral: a ficha não informa (ponto de fulgor 220 °C); a referência fica no piso numérico de
// 1e-4 bar a 25 °C e a variação com T segue o Clausius genérico da família (sem fonte, desprezível).

// ---- Etilenoglicol 30% em massa (família GLYCOL). Referência: MEGlobal, Ethylene Glycol Product Guide (2013).
// Figura 7 (log10 μ = A − B/(x + C)) e Figura 17 (densidade relativa T/60 °F = A + Bx + Cx²) avaliadas
// em x = 30; interpolação linear em T (densidade) e em 1/T (log μ), ancorada na referência. ----
const GLYCOL_LOG10_MU_CP = Object.freeze([
    [-12.22, 0.88090], [-1.11, 0.64125], [10.00, 0.45277], [37.78, 0.12119],
    [65.56, -0.11711], [93.33, -0.29723], [121.11, -0.43793]
]);
const GLYCOL_SPECIFIC_GRAVITY = Object.freeze([
    [-17.78, 1.04820], [10.00, 1.04440], [37.78, 1.03220], [65.56, 1.01587], [93.33, 0.99664], [121.11, 0.97350]
]);
// Figura 8: cp = 0,89889 + 5,1554e-4·T Btu/(lb·°F), T em °C. A Pv segue a lei de Raoult sobre a água
// (x_água = 0,889 a 30%): Pv(T) = Pv,ref·Psat(T)/Psat(Tref). Conferido na própria fonte: a razão das Antoine
// de 50% e 0% a 25 °C é 0,776 e a fração molar de água a 50% é 0,775.
const GLYCOL_CP_A = 0.89889;
const GLYCOL_CP_B = 5.1554e-4;

// Interpolação linear por partes em x (extrapola com o segmento da borda).
function interpolateTable(table, xValue, xOf = (row) => row[0]) {
    const n = table.length;
    let i = 0;
    while (i < n - 2 && xValue > xOf(table[i + 1])) i += 1;
    const [a, b] = [table[i], table[i + 1]];
    const xa = xOf(a);
    const xb = xOf(b);
    return a[1] + ((b[1] - a[1]) * (xValue - xa)) / (xb - xa);
}

// Em −1/T (K), crescente com T, para a interpolação linear em 1/T.
const GLYCOL_LOG10_MU_BY_INV_T = Object.freeze(GLYCOL_LOG10_MU_CP.map(([t, value]) => [-1 / (t + 273.15), value]));

function glycolLog10ViscosityCp(T) {
    const Tk = Math.max(1, (Number(T) || 0) + 273.15);
    return interpolateTable(GLYCOL_LOG10_MU_BY_INV_T, -1 / Tk);
}

// Extrapolada linearmente fora de −18 a 121 °C; o piso evita razão nula ou negativa em T absurdo.
function glycolSpecificGravity(T) {
    return Math.max(0.1, interpolateTable(GLYCOL_SPECIFIC_GRAVITY, Number(T) || 0));
}

// Volume relativo V(t)/V15 do óleo pela Tabela 20 de Cragoe; d15 em g/mL.
function oilRelativeVolume(T, d15) {
    const d = Math.min(1.2, Math.max(0.5, d15));
    const A = Math.pow(10, 1.09 + (0.70 / d)) * 1e-5;
    const B = Math.pow(10, (2.10 / d) - 0.69) * 1e-8;
    const dt = (Number(T) || 0) - 15;
    return 1 + (A * dt) + (B * dt * dt);
}

// Densidade do óleo em T a partir da referência (ρref em Tref): ρ15 = ρref·V(Tref; d15), ρ(T) = ρ15/V(T; d15).
// Os coeficientes dependem do próprio d15, então ele sai por ponto fixo: assim ρ15 não depende da
// temperatura em que a referência foi gravada (ida e volta 25 → 80 → 25 °C devolve o mesmo ρ).
function oilDensityAtTemp(refDensity, refT, T) {
    // Na própria referência o valor é o digitado, exato (sem o resíduo de ponto flutuante do ponto fixo).
    if (Number(T) === Number(refT)) return refDensity;
    let rho15 = refDensity;
    for (let i = 0; i < 50; i += 1) {
        const next = refDensity * oilRelativeVolume(refT, rho15 / 1000);
        if (Math.abs(next - rho15) < 1e-12 * next) {
            rho15 = next;
            break;
        }
        rho15 = next;
    }
    return rho15 / oilRelativeVolume(T, rho15 / 1000);
}

// Formato linear do cp por família (cp ∝ a + b·T); null = cp constante.
function getLinearCpShape(family) {
    if (family === FLUID_FAMILY.OIL) return { a: OIL_CP_A, b: OIL_CP_B };
    if (family === FLUID_FAMILY.GLYCOL) return { a: GLYCOL_CP_A, b: GLYCOL_CP_B };
    return null;
}

// cp da água líquida (J/(kg·K)): polinômio de grau 7 em x = T/100 (T em °C) ajustado à IAPWS-IF97
// (região 1, a 1 atm até 99 °C e logo acima da saturação acima disso), de 0 a 250 °C, com erro
// máximo de 0,054%. Coeficientes do maior para o menor grau. Fora da faixa o cp fica no valor da
// borda e a entalpia segue linear, com derivada contínua.
const WATER_CP_POLY = Object.freeze([
    -7.716152913, 79.20377028, -320.2330813, 684.8990943,
    -822.4866861, 645.983407, -259.861236, 4216.693475
]);
const WATER_CP_MIN_T = 0;
const WATER_CP_MAX_T = 250;

function waterCpPolynomial(T) {
    const x = T / 100;
    return WATER_CP_POLY.reduce((acc, coef) => (acc * x) + coef, 0);
}

// ∫₀ᵀ cp dT do polinômio (T em °C, resultado em J/kg): primitiva termo a termo, × 100 pela troca x = T/100.
function waterCpIntegralFromZero(T) {
    const x = T / 100;
    const degree = WATER_CP_POLY.length - 1;
    const primitive = WATER_CP_POLY.reduce((acc, coef, index) => {
        const power = degree - index + 1;
        return acc + ((coef / power) * Math.pow(x, power));
    }, 0);
    return 100 * primitive;
}

function getWaterSpecificHeat(T) {
    const safeT = Math.max(WATER_CP_MIN_T, Math.min(WATER_CP_MAX_T, Number(T) || 0));
    return waterCpPolynomial(safeT);
}

function getWaterSensibleEnthalpy(T) {
    const t = Number(T) || 0;
    if (t < WATER_CP_MIN_T) return getWaterSpecificHeat(WATER_CP_MIN_T) * (t - WATER_CP_MIN_T);
    if (t > WATER_CP_MAX_T) {
        return waterCpIntegralFromZero(WATER_CP_MAX_T) + (getWaterSpecificHeat(WATER_CP_MAX_T) * (t - WATER_CP_MAX_T));
    }
    return waterCpIntegralFromZero(t);
}

function getComponentRefState(name, fluido) {
    const family = getFluidFamily(name);
    const fluidFamily = getFluidFamily(fluido?.nome);
    const isPure = !isMixture(fluido) && fluidFamily === family && family !== FLUID_FAMILY.CUSTOM;

    if (family === FLUID_FAMILY.CUSTOM) {
        return {
            temp: fluido && fluido.refTemperatura !== undefined ? fluido.refTemperatura : DEFAULT_FLUID_TEMPERATURE,
            density: fluido && fluido.refDensidade !== undefined ? fluido.refDensidade : DEFAULT_FLUID_DENSITY,
            vaporPressure: fluido && fluido.refPressaoVaporBar !== undefined ? fluido.refPressaoVaporBar : DEFAULT_FLUID_VAPOR_PRESSURE_BAR,
            viscosity: fluido && fluido.refViscosidadeDinamicaPaS !== undefined ? fluido.refViscosidadeDinamicaPaS : DEFAULT_FLUID_VISCOSITY_PA_S,
            specificHeat: getFluidRefSpecificHeat(fluido)
        };
    }

    const preset = PRESET_REFERENCE_STATES[family] || PRESET_REFERENCE_STATES[FLUID_FAMILY.WATER];

    return {
        temp: isPure && fluido.refTemperatura !== undefined ? fluido.refTemperatura : preset.temp,
        density: isPure && fluido.refDensidade !== undefined ? fluido.refDensidade : preset.density,
        vaporPressure: isPure && fluido.refPressaoVaporBar !== undefined ? fluido.refPressaoVaporBar : preset.vaporPressure,
        viscosity: isPure && fluido.refViscosidadeDinamicaPaS !== undefined ? fluido.refViscosidadeDinamicaPaS : preset.viscosity,
        specificHeat: isPure ? getFluidRefSpecificHeat(fluido, preset.specificHeat) : preset.specificHeat
    };
}

// cp de referência (na refTemperatura). Arquivos anteriores ao cp(T) não têm o campo: o cp gravado
// era constante, igual ao valor de referência do preset, então ele serve de referência.
function getFluidRefSpecificHeat(fluido, fallback = DEFAULT_FLUID_SPECIFIC_HEAT_JKGK) {
    const ref = Number(fluido?.refCalorEspecificoJkgK);
    if (Number.isFinite(ref) && ref > 0) return ref;
    const current = Number(fluido?.calorEspecificoJkgK);
    return Number.isFinite(current) && current > 0 ? current : fallback;
}

// Componentes da composição com peso em massa (fração volumétrica × ρ de referência) e estado de
// referência; base comum do cp e da entalpia da mistura ideal.
function getMassWeightedComponents(fluido) {
    const composition = fluido?.composicao || { [fluido?.nome || DEFAULT_FLUID_NAME]: 1 };
    return Object.entries(composition)
        .map(([name, fraction]) => {
            const ref = getComponentRefState(name, fluido);
            return { family: getFluidFamily(name), ref, massWeight: Number(fraction) * Math.max(1, ref.density) };
        })
        .filter((component) => Number.isFinite(component.massWeight) && component.massWeight > 0);
}

/**
 * cp (J/(kg·K)) do fluido na temperatura T (°C). A água segue a IAPWS-IF97 ancorada no cp de
 * referência: cp(T) = cp_ref · F(T)/F(T_ref). Óleo (Cragoe) e glicol 30% (MEGlobal) têm cp linear em T,
 * ancorado do mesmo modo; fluidos personalizados, cp constante. Misturas: média ponderada pela massa.
 */
export function calculateSpecificHeatAtTemp(fluido, temperature) {
    const T = Number(temperature) || 0;
    const components = getMassWeightedComponents(fluido);
    const totalMass = components.reduce((sum, component) => sum + component.massWeight, 0);
    if (!(totalMass > 0)) return getFluidRefSpecificHeat(fluido);
    const weighted = components.reduce((sum, { family, ref, massWeight }) => {
        const shape = getLinearCpShape(family);
        let cp = ref.specificHeat;
        if (family === FLUID_FAMILY.WATER) {
            cp = ref.specificHeat * (getWaterSpecificHeat(T) / getWaterSpecificHeat(ref.temp));
        } else if (shape) {
            cp = ref.specificHeat * ((shape.a + (shape.b * T)) / (shape.a + (shape.b * ref.temp)));
        }
        return sum + (massWeight * cp);
    }, 0);
    return weighted / totalMass;
}

/**
 * Entalpia sensível (J/kg) relativa a 0 °C: h(T) = ∫₀ᵀ cp dT, coerente com calculateSpecificHeatAtTemp.
 * Só diferenças de entalpia têm sentido físico; a referência comum se cancela nos balanços.
 */
export function calculateSensibleEnthalpyJkg(fluido, T) {
    const components = getMassWeightedComponents(fluido);
    const totalMass = components.reduce((sum, component) => sum + component.massWeight, 0);
    const t = Number(T) || 0;
    if (!(totalMass > 0)) return getFluidRefSpecificHeat(fluido) * t;
    const weighted = components.reduce((sum, { family, ref, massWeight }) => {
        const shape = getLinearCpShape(family);
        let h = ref.specificHeat * t;
        if (family === FLUID_FAMILY.WATER) {
            h = (ref.specificHeat / getWaterSpecificHeat(ref.temp)) * getWaterSensibleEnthalpy(t);
        } else if (shape) {
            h = (ref.specificHeat / (shape.a + (shape.b * ref.temp))) * ((shape.a * t) + (shape.b * t * t / 2));
        }
        return sum + (massWeight * h);
    }, 0);
    return weighted / totalMass;
}

/**
 * cp médio na faixa [T1, T2] = Δh/ΔT: com ele, m·cp·ΔT fecha o balanço de energia exatamente.
 */
export function calculateMeanSpecificHeat(fluido, T1, T2) {
    const t1 = Number(T1) || 0;
    const t2 = Number(T2) || 0;
    if (Math.abs(t2 - t1) < 1e-9) return calculateSpecificHeatAtTemp(fluido, t1);
    return (calculateSensibleEnthalpyJkg(fluido, t2) - calculateSensibleEnthalpyJkg(fluido, t1)) / (t2 - t1);
}

function getWaterDensityFactor(T) {
    const safeT = Math.max(-30, Math.min(350, Number(T) || 0));
    const term1 = Math.pow(safeT - 3.98, 2) * (safeT + 286.9);
    const term2 = 508929.2 * (safeT + 68.12);
    return Math.max(0.1, 1 - (term1 / term2));
}

function calculateDensityAtTemp(fluido, T) {
    const composition = fluido.composicao || { [fluido.nome || DEFAULT_FLUID_NAME]: 1 };
    let densitySum = 0;
    let totalFraction = 0;

    Object.entries(composition).forEach(([name, fraction]) => {
        totalFraction += fraction;
        const ref = getComponentRefState(name, fluido);
        const refDensity = ref.density;
        const refT = ref.temp;
        const family = getFluidFamily(name);

        let compDensity = refDensity;
        switch (family) {
            case FLUID_FAMILY.WATER: {
                const factorRef = getWaterDensityFactor(refT);
                const factorT = getWaterDensityFactor(T);
                compDensity = refDensity * (factorT / Math.max(0.1, factorRef));
                break;
            }
            case FLUID_FAMILY.OIL:
                compDensity = oilDensityAtTemp(refDensity, refT, T);
                break;
            case FLUID_FAMILY.GLYCOL:
                compDensity = refDensity * (glycolSpecificGravity(T) / glycolSpecificGravity(refT));
                break;
            default:
                compDensity = refDensity * (1 - 0.0005 * (T - refT));
                break;
        }

        densitySum += fraction * Math.max(100.0, compDensity);
    });

    return totalFraction > 0 ? (densitySum / totalFraction) : DEFAULT_FLUID_DENSITY;
}

// Viscosidade da água: ln(μ/μ25) é um polinômio de grau 5 em x = 1000/T − 1000/298,15 (T em K), ajustado por
// mínimos quadrados aos valores IAPWS (0 a 250 °C, a 1 atm ou saturação): erro ≤ 0,1% em todo o intervalo
// (a forma de Vogel antiga errava −2,2% a 0 °C e −1,2% a 100 °C). A viscosidade de referência do fluido ancora
// o valor (ver o chamador). Fora de −20 a 350 °C o valor fica no do limite (o polinômio não extrapola).
const WATER_VISCOSITY_POLY = Object.freeze([
    2.0246319134662, 0.6632848284647, 0.4410410146030, 0.2892391785458, 0.0821731222820
]);
const WATER_VISCOSITY_MIN_K = 253.15;
const WATER_VISCOSITY_MAX_K = 623.15;

function waterViscosityLogShape(Tk) {
    const T = Math.min(WATER_VISCOSITY_MAX_K, Math.max(WATER_VISCOSITY_MIN_K, Tk));
    const x = (1000 / T) - (1000 / 298.15);
    let sum = 0;
    for (let i = WATER_VISCOSITY_POLY.length - 1; i >= 0; i -= 1) sum = (sum + WATER_VISCOSITY_POLY[i]) * x;
    return sum;
}

function calculateViscosityAtTemp(fluido, T) {
    const composition = fluido.composicao || { [fluido.nome || DEFAULT_FLUID_NAME]: 1 };
    let logViscSum = 0;
    let totalFraction = 0;

    const Tk = Math.max(1, (Number(T) || 0) + 273.15);

    Object.entries(composition).forEach(([name, fraction]) => {
        totalFraction += fraction;
        const ref = getComponentRefState(name, fluido);
        const refVisc = ref.viscosity;
        const refT = ref.temp;
        const refTk = Math.max(1, (Number(refT) || 0) + 273.15);
        const family = getFluidFamily(name);

        let compVisc = refVisc;
        switch (family) {
            case FLUID_FAMILY.WATER:
                compVisc = refVisc * Math.exp(waterViscosityLogShape(Tk) - waterViscosityLogShape(refTk));
                break;
            case FLUID_FAMILY.OIL: {
                // Walther (ASTM D341) na viscosidade cinemática, ancorada na referência; μ = ν·ρ(T).
                const refRho = Math.max(1, ref.density);
                const refNuCst = (refVisc / refRho) * 1e6;
                if (Tk === refTk) {
                    compVisc = refVisc;
                } else if (refNuCst > OIL_WALTHER_MIN_CST) {
                    const anchor = Math.log10(Math.log10(refNuCst + 0.7)) + (OIL_WALTHER_SLOPE_B * Math.log10(refTk));
                    const nuCst = Math.pow(10, Math.pow(10, anchor - (OIL_WALTHER_SLOPE_B * Math.log10(Tk)))) - 0.7;
                    // Criogênico extremo via API transbordaria para Infinity; fica no teto do clamp de μ.
                    compVisc = Number.isFinite(nuCst)
                        ? Math.max(0, nuCst) * 1e-6 * oilDensityAtTemp(refRho, refT, T)
                        : 1e3;
                } else {
                    // Óleo personalizado fino demais para Walther (ν ≤ 0,35 cSt): Arrhenius como antes.
                    compVisc = refVisc * Math.exp(3645.4 * ((1 / Tk) - (1 / refTk)));
                }
                break;
            }
            case FLUID_FAMILY.GLYCOL:
                compVisc = refVisc * Math.pow(10, glycolLog10ViscosityCp(T) - glycolLog10ViscosityCp(refT));
                break;
            default:
                compVisc = refVisc * Math.exp(2500 * ((1 / Tk) - (1 / refTk)));
                break;
        }

        logViscSum += fraction * Math.log(Math.max(0.00001, compVisc));
    });

    return totalFraction > 0 ? Math.exp(logViscSum / totalFraction) : DEFAULT_FLUID_VISCOSITY_PA_S;
}

// IAPWS-IF97, região 4 (eq. 30): pressão de saturação da água em bar, explícita em T (K).
// Válida de 273,15 K ao ponto crítico (647,096 K); abaixo de 0 °C, extrapolação suave.
const IF97_N = Object.freeze([
    0,
    0.11670521452767e4, -0.72421316703206e6, -0.17073846940092e2,
    0.12020824702470e5, -0.32325550322333e7, 0.14915108613530e2,
    -0.48232657361591e4, 0.40511340542057e6, -0.23855557567849,
    0.65017534844798e3
]);

function waterSaturationPressureBar(Tk) {
    const T = Math.min(647.096, Math.max(233.15, Tk));
    const n = IF97_N;
    const theta = T + (n[9] / (T - n[10]));
    const A = (theta * theta) + (n[1] * theta) + n[2];
    const B = (n[3] * theta * theta) + (n[4] * theta) + n[5];
    const C = (n[6] * theta * theta) + (n[7] * theta) + n[8];
    const pMPa = Math.pow((2 * C) / (-B + Math.sqrt((B * B) - (4 * A * C))), 4);
    return pMPa * 10;
}

/**
 * Calcula a pressão de vapor saturado (Pvap) do fluido na temperatura T (°C), retornando o valor em bar.
 * Essa grandeza é essencial para o cálculo de NPSHa e previsão de cavitação em bombas centrífugas.
 *
 * Modelos empregados:
 * 1. Misturas: média ponderada pela fração VOLUMÉTRICA da composição (Pvap = Σ φi * Pvap,i). É uma
 *    aproximação: Raoult usaria fração molar (só para miscíveis) e imiscíveis somariam as pressões.
 * 2. Água: equação de saturação da IAPWS-IF97 (região 4), ancorada no Pvap de referência:
 *    Pvap(T) = Pvap,ref · Psat(T) / Psat(Tref).
 * 3. Óleos: Relação empírica tipo Clausius-Clapeyron base 10 (ΔHvap/R*ln(10) ≈ 2033.7, baixa volatilidade).
 * 4. Glicol (solução aquosa): lei de Raoult sobre a água, Pvap(T) = Pvap,ref · Psat(T) / Psat(Tref).
 * 5. Outros fluidos: Equação de Clausius-Clapeyron integrada com -ΔHvap/R ≈ -4000 K (padrão Trouton).
 */
export function calculateVaporPressureAtTemp(fluido, T) {
    // Obtém a composição da mistura ou cria um componente único para fluidos puros
    const composition = fluido.composicao || { [fluido.nome || DEFAULT_FLUID_NAME]: 1 };
    let vaporPressureSum = 0;
    let totalFraction = 0;

    // Higienização de temperatura: evita valores criogênicos extremos e divergências numéricas
    const safeT = Math.max(-50, Number(T) || 0);
    const Tk = Math.max(1, safeT + 273.15); // Temperatura absoluta em Kelvin (mínimo de 1 K contra divisão por zero)

    // Avalia a contribuição de cada componente segundo sua fração
    Object.entries(composition).forEach(([name, fraction]) => {
        totalFraction += fraction;

        // Recupera o estado de referência do componente (Tref, Pref de vapor)
        const ref = getComponentRefState(name, fluido);
        const refVap = ref.vaporPressure;
        const refT = Math.max(-50, Number(ref.temp) || 0);
        const refTk = Math.max(1, refT + 273.15);
        const family = getFluidFamily(name);

        let compVap = refVap;
        switch (family) {
            case FLUID_FAMILY.WATER:
                // IAPWS-IF97: exata de 0 °C ao ponto crítico (o Antoine B = 1730,63 só valia até 100 °C
                // e errava +4,4% a 250 °C).
                compVap = refVap * (waterSaturationPressureBar(Tk) / waterSaturationPressureBar(refTk));
                break;
            case FLUID_FAMILY.OIL:
                // Clausius-Clapeyron na base 10 (o fator 2033.7 corresponde a ΔHvap / (R * ln(10)),
                // ΔHvap ≈ 39 kJ/mol). Sem fonte para o óleo do preset, cuja Pv parte do piso de 1e-4 bar
                // a 25 °C e fica desprezível na faixa da UI (~0,002 bar a 100 °C). Manter constante no piso
                // travava a Pv de um óleo personalizado depois de uma reancoragem a frio.
                compVap = refVap * Math.pow(10, 2033.7 * ((1 / refTk) - (1 / Tk)));
                break;
            case FLUID_FAMILY.GLYCOL:
                // Raoult sobre a água (a Pv do etilenoglicol puro é ~1/500 da da água a 20 °C, MEGlobal Tab. 2).
                compVap = refVap * (waterSaturationPressureBar(Tk) / waterSaturationPressureBar(refTk));
                break;
            default:
                // Clausius-Clapeyron genérico na base e para fluidos não tabelados:
                // Assume -ΔHvap / R ≈ -4000 K (entalpia de vaporização média de ~33.2 kJ/mol).
                compVap = refVap * Math.exp(-4000 * ((1 / Tk) - (1 / refTk)));
                break;
        }

        // Ponderação pela fração volumétrica, com piso de segurança de 0.0001 bar (10 Pa) contra valores não-físicos
        vaporPressureSum += fraction * Math.max(0.0001, compVap);
    });

    // Normaliza pela fração total da mistura ou retorna a pressão de vapor padrão em caso de fração nula
    return totalFraction > 0 ? (vaporPressureSum / totalFraction) : DEFAULT_FLUID_VAPOR_PRESSURE_BAR;
}

function getFluidCompositionEntries(fluid) {
    if (!fluid) return [];
    if (fluid.composicao && typeof fluid.composicao === 'object') {
        return Object.entries(fluid.composicao)
            .map(([name, fraction]) => [name, Number(fraction)])
            .filter(([, fraction]) => Number.isFinite(fraction) && fraction > 0);
    }

    return [[fluid.nome || DEFAULT_FLUID_NAME, 1]];
}

function getFluidColorCompositionEntries(fluid) {
    if (!fluid) return [];
    if (fluid.corVisualComposicao && typeof fluid.corVisualComposicao === 'object') {
        return Object.entries(fluid.corVisualComposicao)
            .map(([color, fraction]) => [color, Number(fraction)])
            .filter(([, fraction]) => Number.isFinite(fraction) && fraction > 0);
    }

    return fluid.corVisual ? [[fluid.corVisual, 1]] : [];
}

function normalizeComposition(composition) {
    const entries = Object.entries(composition)
        .map(([name, fraction]) => [name, Number(fraction)])
        .filter(([, fraction]) => Number.isFinite(fraction) && fraction > 0);
    const total = entries.reduce((sum, [, fraction]) => sum + fraction, 0);
    if (total <= 0) return { [DEFAULT_FLUID_NAME]: 1 };

    return Object.fromEntries(entries.map(([name, fraction]) => [name, fraction / total]));
}

class Fluido {
    constructor(
        nome = DEFAULT_FLUID_NAME,
        densidade = DEFAULT_FLUID_DENSITY,
        viscosidadeDinamicaPaS = DEFAULT_FLUID_VISCOSITY_PA_S,
        temperatura = DEFAULT_FLUID_TEMPERATURE
    ) {
        this.nome = nome;
        this.densidade = densidade;
        this.viscosidade = viscosidadeDinamicaPaS;
        this.temperatura = temperatura;
        this.viscosidadeDinamicaPaS = viscosidadeDinamicaPaS;
        this.calorEspecificoJkgK = DEFAULT_FLUID_SPECIFIC_HEAT_JKGK;
        this.massaMolarGMol = null;
        this.pressaoVaporBar = DEFAULT_FLUID_VAPOR_PRESSURE_BAR;
        this.pressaoAtmosfericaBar = DEFAULT_ATMOSPHERIC_PRESSURE_BAR;
        this.corVisual = DEFAULT_FLUID_VISUAL_COLOR;
        this.corVisualComposicao = { [DEFAULT_FLUID_VISUAL_COLOR]: 1 };
    }
}

export function updateFluidoProperties(fluido, dados = {}) {
    if (!fluido) return fluido;

    const previousName = fluido.nome;
    fluido.nome = dados.nome ?? fluido.nome ?? DEFAULT_FLUID_NAME;

    if (fluido.refTemperatura === undefined) {
        fluido.refTemperatura = dados.refTemperatura !== undefined ? dados.refTemperatura : DEFAULT_FLUID_TEMPERATURE;
        fluido.refDensidade = fluido.densidade !== undefined ? fluido.densidade : DEFAULT_FLUID_DENSITY;
        fluido.refViscosidadeDinamicaPaS = fluido.viscosidadeDinamicaPaS !== undefined ? fluido.viscosidadeDinamicaPaS : DEFAULT_FLUID_VISCOSITY_PA_S;
        fluido.refPressaoVaporBar = fluido.pressaoVaporBar !== undefined ? fluido.pressaoVaporBar : DEFAULT_FLUID_VAPOR_PRESSURE_BAR;
        fluido.refCalorEspecificoJkgK = positiveNumber(
            dados.calorEspecificoJkgK,
            fluido.calorEspecificoJkgK ?? DEFAULT_FLUID_SPECIFIC_HEAT_JKGK,
            1
        );
    }

    if (dados.refTemperatura !== undefined) fluido.refTemperatura = dados.refTemperatura;
    if (dados.refDensidade !== undefined) fluido.refDensidade = dados.refDensidade;
    if (dados.refViscosidadeDinamicaPaS !== undefined) fluido.refViscosidadeDinamicaPaS = dados.refViscosidadeDinamicaPaS;
    if (dados.refPressaoVaporBar !== undefined) fluido.refPressaoVaporBar = dados.refPressaoVaporBar;
    if (dados.refCalorEspecificoJkgK !== undefined) fluido.refCalorEspecificoJkgK = dados.refCalorEspecificoJkgK;

    const hasExplicitDensity = dados.densidade !== undefined;
    const hasExplicitTemp = dados.temperatura !== undefined;
    const hasExplicitVisc = dados.viscosidadeDinamicaPaS !== undefined;
    const hasExplicitVapor = dados.pressaoVaporBar !== undefined;
    const hasExplicitCp = dados.calorEspecificoJkgK !== undefined;

    if (hasExplicitDensity || hasExplicitVisc || hasExplicitVapor || hasExplicitCp) {
        // Reancora as propriedades não informadas na temperatura em que o valor explícito vale; sem
        // isso, editar só a densidade a 90 °C deixaria μ e Pv de 25 °C presos à referência de 90 °C.
        // Sem temperatura no pedido, vale a atual: o painel só envia o campo editado, e ρ digitado
        // a 80 °C não pode virar a referência de 25 °C (a edição seguinte mudaria ρ sozinho).
        // Os valores reancorados saem todos do estado ANTES de qualquer ref* mudar: a μ do óleo
        // (Walther em ν = μ/ρ) lê a ρ de referência, e misturar ρ nova com Tref antiga deslocava μ.
        const reancorar = dados.refTemperatura === undefined;
        const novaRefTemperatura = hasExplicitTemp
            ? Number(dados.temperatura)
            : (fluido.temperatura ?? DEFAULT_FLUID_TEMPERATURE);
        const reancorados = reancorar ? {
            densidade: calculateDensityAtTemp(fluido, novaRefTemperatura),
            viscosidade: calculateViscosityAtTemp(fluido, novaRefTemperatura),
            pressaoVapor: calculateVaporPressureAtTemp(fluido, novaRefTemperatura),
            calorEspecifico: calculateSpecificHeatAtTemp(fluido, novaRefTemperatura)
        } : null;
        if (hasExplicitDensity && dados.refDensidade === undefined) {
            fluido.refDensidade = positiveNumber(dados.densidade, DEFAULT_FLUID_DENSITY, 1);
        }
        if (hasExplicitVisc && dados.refViscosidadeDinamicaPaS === undefined) {
            fluido.refViscosidadeDinamicaPaS = positiveNumber(dados.viscosidadeDinamicaPaS, DEFAULT_FLUID_VISCOSITY_PA_S, 0.00001);
        }
        if (hasExplicitVapor && dados.refPressaoVaporBar === undefined) {
            fluido.refPressaoVaporBar = positiveNumber(dados.pressaoVaporBar, DEFAULT_FLUID_VAPOR_PRESSURE_BAR, 0.0001);
        }
        if (hasExplicitCp && dados.refCalorEspecificoJkgK === undefined) {
            fluido.refCalorEspecificoJkgK = positiveNumber(dados.calorEspecificoJkgK, DEFAULT_FLUID_SPECIFIC_HEAT_JKGK, 1);
        }
        if (reancorar) {
            if (!hasExplicitDensity && dados.refDensidade === undefined) {
                fluido.refDensidade = reancorados.densidade;
            }
            if (!hasExplicitVisc && dados.refViscosidadeDinamicaPaS === undefined) {
                fluido.refViscosidadeDinamicaPaS = reancorados.viscosidade;
            }
            if (!hasExplicitVapor && dados.refPressaoVaporBar === undefined) {
                fluido.refPressaoVaporBar = reancorados.pressaoVapor;
            }
            if (!hasExplicitCp && dados.refCalorEspecificoJkgK === undefined) {
                fluido.refCalorEspecificoJkgK = reancorados.calorEspecifico;
            }
            fluido.refTemperatura = novaRefTemperatura;
        }
    }

    const targetTemp = hasExplicitTemp
        ? Number(dados.temperatura)
        : (fluido.temperatura ?? DEFAULT_FLUID_TEMPERATURE);
    fluido.temperatura = targetTemp;

    if (dados.corVisual !== undefined) {
        fluido.corVisual = dados.corVisual ? String(dados.corVisual) : null;
    }

    const colorCompositionSource = dados.corVisualComposicao
        ?? (dados.corVisual !== undefined && fluido.corVisual ? { [fluido.corVisual]: 1 } : fluido.corVisualComposicao);
    fluido.corVisualComposicao = colorCompositionSource ? normalizeComposition(colorCompositionSource) : null;
    const compositionSource = dados.composicao
        ?? (dados.nome !== undefined && dados.nome !== previousName ? { [fluido.nome]: 1 } : fluido.composicao)
        ?? { [fluido.nome]: 1 };
    fluido.composicao = normalizeComposition(compositionSource);

    if (hasExplicitDensity) {
        fluido.densidade = positiveNumber(dados.densidade, fluido.densidade ?? DEFAULT_FLUID_DENSITY, 1);
    } else {
        fluido.densidade = calculateDensityAtTemp(fluido, targetTemp);
    }

    if (hasExplicitVisc) {
        fluido.viscosidadeDinamicaPaS = positiveNumber(dados.viscosidadeDinamicaPaS, fluido.viscosidadeDinamicaPaS ?? DEFAULT_FLUID_VISCOSITY_PA_S, 0.00001);
    } else {
        fluido.viscosidadeDinamicaPaS = calculateViscosityAtTemp(fluido, targetTemp);
    }
    fluido.viscosidade = fluido.viscosidadeDinamicaPaS;

    if (hasExplicitCp) {
        fluido.calorEspecificoJkgK = positiveNumber(dados.calorEspecificoJkgK, fluido.calorEspecificoJkgK ?? DEFAULT_FLUID_SPECIFIC_HEAT_JKGK, 1);
    } else {
        fluido.calorEspecificoJkgK = calculateSpecificHeatAtTemp(fluido, targetTemp);
    }

    if (hasExplicitVapor) {
        fluido.pressaoVaporBar = positiveNumber(dados.pressaoVaporBar, fluido.pressaoVaporBar ?? DEFAULT_FLUID_VAPOR_PRESSURE_BAR, 0.0001);
    } else {
        fluido.pressaoVaporBar = calculateVaporPressureAtTemp(fluido, targetTemp);
    }

    if (dados.massaMolarGMol !== undefined) {
        fluido.massaMolarGMol = molarMassOrNull(dados.massaMolarGMol);
    } else if (fluido.massaMolarGMol === undefined) {
        fluido.massaMolarGMol = null;
    }

    fluido.pressaoAtmosfericaBar = positiveNumber(
        dados.pressaoAtmosfericaBar,
        fluido.pressaoAtmosfericaBar ?? DEFAULT_ATMOSPHERIC_PRESSURE_BAR,
        0.5
    );

    return fluido;
}

export function createFluidoFromProperties(dados = {}) {
    const fluido = new Fluido(
        dados.nome ?? DEFAULT_FLUID_NAME,
        positiveNumber(dados.densidade, DEFAULT_FLUID_DENSITY, 1),
        positiveNumber(dados.viscosidadeDinamicaPaS, DEFAULT_FLUID_VISCOSITY_PA_S, 0.00001),
        Number.isFinite(Number(dados.temperatura)) ? Number(dados.temperatura) : DEFAULT_FLUID_TEMPERATURE
    );
    // Sem massa molar informada, só a água padrão recebe a dela; um fluido importado ou personalizado
    // fica sem (null) em vez de herdar 18 g/mol por engano.
    if (dados.massaMolarGMol === undefined && fluido.nome === DEFAULT_FLUID_NAME) {
        fluido.massaMolarGMol = WATER_MOLAR_MASS_G_MOL;
    }

    return updateFluidoProperties(fluido, dados);
}

export function cloneFluido(fluido, overrides = {}) {
    const newTemp = overrides.temperatura !== undefined ? overrides.temperatura : (fluido?.temperatura ?? DEFAULT_FLUID_TEMPERATURE);
    const tempChanged = overrides.temperatura !== undefined && overrides.temperatura !== fluido?.temperatura;

    const baseProps = {
        nome: fluido?.nome ?? DEFAULT_FLUID_NAME,
        temperatura: newTemp,
        pressaoAtmosfericaBar: fluido?.pressaoAtmosfericaBar ?? DEFAULT_ATMOSPHERIC_PRESSURE_BAR,
        composicao: fluido?.composicao,
        corVisual: fluido?.corVisual,
        corVisualComposicao: fluido?.corVisualComposicao,
        massaMolarGMol: fluido?.massaMolarGMol,
        refTemperatura: fluido?.refTemperatura ?? fluido?.temperatura ?? DEFAULT_FLUID_TEMPERATURE,
        refDensidade: fluido?.refDensidade ?? fluido?.densidade ?? DEFAULT_FLUID_DENSITY,
        refPressaoVaporBar: fluido?.refPressaoVaporBar ?? fluido?.pressaoVaporBar ?? DEFAULT_FLUID_VAPOR_PRESSURE_BAR,
        refViscosidadeDinamicaPaS: fluido?.refViscosidadeDinamicaPaS ?? fluido?.viscosidadeDinamicaPaS ?? DEFAULT_FLUID_VISCOSITY_PA_S,
        refCalorEspecificoJkgK: getFluidRefSpecificHeat(fluido)
    };

    if (!tempChanged) {
        baseProps.calorEspecificoJkgK = fluido?.calorEspecificoJkgK ?? DEFAULT_FLUID_SPECIFIC_HEAT_JKGK;
        baseProps.densidade = fluido?.densidade ?? DEFAULT_FLUID_DENSITY;
        baseProps.pressaoVaporBar = fluido?.pressaoVaporBar ?? DEFAULT_FLUID_VAPOR_PRESSURE_BAR;
        baseProps.viscosidadeDinamicaPaS = fluido?.viscosidadeDinamicaPaS ?? DEFAULT_FLUID_VISCOSITY_PA_S;
    }

    return createFluidoFromProperties({
        ...baseProps,
        ...overrides
    });
}

export function mixFluidos(contributions = [], fallback = null, { nome = 'Mistura' } = {}) {
    const validContributions = contributions
        .map((entry) => ({
            fluido: entry?.fluido || entry?.fluid,
            weight: Number(entry?.peso ?? entry?.weight ?? entry?.volumeL ?? entry?.flowLps ?? entry?.vazaoLps)
        }))
        .filter((entry) => entry.fluido && Number.isFinite(entry.weight) && entry.weight > 0);

    if (validContributions.length === 0) {
        return fallback ? cloneFluido(fallback) : createFluidoFromProperties();
    }

    if (validContributions.length === 1) {
        return cloneFluido(validContributions[0].fluido);
    }

    const totalWeight = validContributions.reduce((sum, entry) => sum + entry.weight, 0);
    const composition = {};
    let density = 0;
    let refDensity = 0;
    let refTemperature = 0;
    let thermalEnergyWeighted = 0;
    let logViscosity = 0;
    let refLogViscosity = 0;
    let heatCapacityMassWeight = 0;
    let heatCapacityWeighted = 0;
    let vaporPressure = 0;
    let refVaporPressure = 0;
    let atmosphericPressure = 0;
    let enthalpyWeighted = 0;
    let refHeatCapacityWeighted = 0;
    const massContributions = [];
    const colorComposition = {};
    // Massa molar da mistura: M = Σm / Σ(m/M). Basta um componente sem M para a mistura ficar sem.
    let molarMassKnown = true;
    let molesWeighted = 0;

    validContributions.forEach(({ fluido, weight }) => {
        const fraction = weight / totalWeight;
        const fluidDensity = positiveNumber(fluido.densidade, DEFAULT_FLUID_DENSITY, 1);
        const fluidRefDensity = positiveNumber(fluido.refDensidade ?? fluido.densidade, fluidDensity, 1);
        const fluidRefTemp = Number.isFinite(Number(fluido.refTemperatura))
            ? Number(fluido.refTemperatura)
            : DEFAULT_FLUID_TEMPERATURE;
        const fluidTemperature = Number.isFinite(Number(fluido.temperatura)) ? Number(fluido.temperatura) : DEFAULT_FLUID_TEMPERATURE;
        const fluidSpecificHeat = positiveNumber(
            fluido.calorEspecificoJkgK,
            DEFAULT_FLUID_SPECIFIC_HEAT_JKGK,
            1
        );
        const fluidViscosity = positiveNumber(fluido.viscosidadeDinamicaPaS, DEFAULT_FLUID_VISCOSITY_PA_S, 0.00001);
        const fluidRefViscosity = positiveNumber(
            fluido.refViscosidadeDinamicaPaS ?? fluido.viscosidadeDinamicaPaS,
            fluidViscosity,
            0.00001
        );
        const fluidVaporPressure = positiveNumber(fluido.pressaoVaporBar, DEFAULT_FLUID_VAPOR_PRESSURE_BAR, 0.0001);
        const fluidRefVaporPressure = positiveNumber(
            fluido.refPressaoVaporBar ?? fluido.pressaoVaporBar,
            fluidVaporPressure,
            0.0001
        );

        density += fraction * fluidDensity;
        refDensity += fraction * fluidRefDensity;
        refTemperature += fraction * fluidRefTemp;
        logViscosity += fraction * Math.log(fluidViscosity);
        refLogViscosity += fraction * Math.log(fluidRefViscosity);
        const massWeight = weight * fluidDensity;
        const heatCapacityContribution = massWeight * fluidSpecificHeat;
        heatCapacityMassWeight += massWeight;
        heatCapacityWeighted += heatCapacityContribution;
        thermalEnergyWeighted += heatCapacityContribution * fluidTemperature;
        enthalpyWeighted += massWeight * calculateSensibleEnthalpyJkg(fluido, fluidTemperature);
        refHeatCapacityWeighted += massWeight * getFluidRefSpecificHeat(fluido);
        massContributions.push({ fluido, massWeight });
        const fluidMolarMass = getFluidMolarMassGMol(fluido);
        if (fluidMolarMass === null) molarMassKnown = false;
        else molesWeighted += massWeight / fluidMolarMass;
        vaporPressure += fraction * fluidVaporPressure;
        refVaporPressure += fraction * fluidRefVaporPressure;
        atmosphericPressure += fraction * positiveNumber(fluido.pressaoAtmosfericaBar, DEFAULT_ATMOSPHERIC_PRESSURE_BAR, 0.5);

        getFluidCompositionEntries(fluido).forEach(([componentName, componentFraction]) => {
            composition[componentName] = (composition[componentName] || 0) + (fraction * componentFraction);
        });

        getFluidColorCompositionEntries(fluido).forEach(([color, colorFraction]) => {
            colorComposition[color] = (colorComposition[color] || 0) + (fraction * colorFraction);
        });
    });

    const normalizedComposition = normalizeComposition(composition);
    const normalizedColorComposition = Object.keys(colorComposition).length > 0
        ? normalizeComposition(colorComposition)
        : null;
    const colorCompositionEntries = normalizedColorComposition ? Object.entries(normalizedColorComposition) : [];
    const dominantVisualColor = colorCompositionEntries.length === 1 ? colorCompositionEntries[0][0] : null;
    const compositionNames = Object.entries(normalizedComposition)
        .sort(([, a], [, b]) => b - a)
        .map(([componentName, fraction]) => `${componentName} ${(fraction * 100).toFixed(0)}%`);

    // Balanço de energia por entalpia (mistura ideal, sem calor de mistura): T_mix resolve
    // Σ mᵢ·hᵢ(T_mix) = Σ mᵢ·hᵢ(Tᵢ), por Newton com derivada Σ mᵢ·cpᵢ(T) > 0. Com cp constante,
    // a 1ª estimativa (Σ m·cp·T / Σ m·cp) já é a raiz.
    let mixTemperature = heatCapacityWeighted > 0
        ? thermalEnergyWeighted / heatCapacityWeighted
        : DEFAULT_FLUID_TEMPERATURE;
    let mixSpecificHeat = heatCapacityMassWeight > 0
        ? heatCapacityWeighted / heatCapacityMassWeight
        : DEFAULT_FLUID_SPECIFIC_HEAT_JKGK;
    if (heatCapacityMassWeight > 0) {
        for (let iteration = 0; iteration < 30; iteration += 1) {
            let residual = -enthalpyWeighted;
            let derivative = 0;
            massContributions.forEach(({ fluido, massWeight }) => {
                residual += massWeight * calculateSensibleEnthalpyJkg(fluido, mixTemperature);
                derivative += massWeight * calculateSpecificHeatAtTemp(fluido, mixTemperature);
            });
            if (!(derivative > 0)) break;
            mixSpecificHeat = derivative / heatCapacityMassWeight;
            const step = residual / derivative;
            mixTemperature -= step;
            if (Math.abs(step) < 1e-10) break;
        }
    }

    return createFluidoFromProperties({
        nome: compositionNames.length > 1 ? `${nome}: ${compositionNames.join(' / ')}` : compositionNames[0]?.replace(/\s\d+%$/, '') || nome,
        densidade: density,
        refDensidade: refDensity,
        refTemperatura: refTemperature,
        temperatura: mixTemperature,
        viscosidadeDinamicaPaS: Math.exp(logViscosity),
        refViscosidadeDinamicaPaS: Math.exp(refLogViscosity),
        calorEspecificoJkgK: mixSpecificHeat,
        refCalorEspecificoJkgK: heatCapacityMassWeight > 0
            ? refHeatCapacityWeighted / heatCapacityMassWeight
            : DEFAULT_FLUID_SPECIFIC_HEAT_JKGK,
        pressaoVaporBar: vaporPressure,
        refPressaoVaporBar: refVaporPressure,
        pressaoAtmosfericaBar: atmosphericPressure,
        massaMolarGMol: molarMassKnown && molesWeighted > 0 ? heatCapacityMassWeight / molesWeighted : null,
        composicao: normalizedComposition,
        corVisual: dominantVisualColor,
        corVisualComposicao: normalizedColorComposition
    });
}

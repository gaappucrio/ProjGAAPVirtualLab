// Preferencias e conversoes de exibicao da interface.

const DEFAULT_P_ATM_DISPLAY_BAR = 1.01325;
// Patm usada para somar/subtrair nas unidades absolutas (sem sufixo "g"). Segue a Patm do fluido operante quando a UI informa.
let displayAtmosphericBar = DEFAULT_P_ATM_DISPLAY_BAR;

// factor: unidade por bar. plainSymbol: símbolo sem referência (usado em ΔP e em pressões já absolutas na base).
// As unidades manométricas levam o sufixo "g" (kPag, atmg, kgf/cm²g) e as absolutas não levam sufixo (kPa); ΔP usa plainSymbol.
function pressureUnit(label, plainSymbol, factor, step, digits, absolute) {
    return {
        label,
        symbol: label,
        plainSymbol,
        factor,
        fromBase: (v) => (v + (absolute ? displayAtmosphericBar : 0)) * factor,
        toBase: (v) => (v / factor) - (absolute ? displayAtmosphericBar : 0),
        step,
        digits
    };
}

const UNIT_CONFIG = {
    // Pressão: sem sufixo = absoluta (padrão em bar; Patm somada na exibição, como o DWSIM guarda; 1,5 bar
    // manométrico na planta aparece como 2,51 bar). Sufixo "g" = manométrica (kPag, barg, psig).
    // O estado interno do solver continua manométrico em bar.
    pressure: {
        label: 'Pressão',
        default: 'barabs',
        units: {
            kpa: pressureUnit('kPag', 'kPa', 100, 1, 1, false),
            kpaabs: pressureUnit('kPa', 'kPa', 100, 1, 1, true),
            bar: pressureUnit('barg', 'bar', 1, 0.05, 2, false),
            barabs: pressureUnit('bar', 'bar', 1, 0.05, 2, true),
            psi: pressureUnit('psig', 'psi', 14.5037738, 0.5, 1, false),
            psiabs: pressureUnit('psi', 'psi', 14.5037738, 0.5, 1, true),
            // 1 atm = 1,01325 bar (padrão); 1 kgf/cm² = 0,980665 bar (gn = 9,80665 m/s², exato por definição).
            atm: pressureUnit('atmg', 'atm', 1 / 1.01325, 0.05, 3, false),
            atmabs: pressureUnit('atm', 'atm', 1 / 1.01325, 0.05, 3, true),
            kgfcm2: pressureUnit('kgf/cm²g', 'kgf/cm²', 1 / 0.980665, 0.05, 2, false),
            kgfcm2abs: pressureUnit('kgf/cm²', 'kgf/cm²', 1 / 0.980665, 0.05, 2, true),
            mca: pressureUnit('mca', 'mca', 1 / 0.0980665, 0.1, 2, false)
        }
    },
    flow: {
        label: 'Vazão',
        default: 'm3h',
        units: {
            m3s: { label: 'm³/s', symbol: 'm³/s', fromBase: (v) => v / 1000, toBase: (v) => v * 1000, step: 0.0001, digits: 5 },
            lps: { label: 'L/s', symbol: 'L/s', fromBase: (v) => v, toBase: (v) => v, step: 0.1, digits: 2 },
            lpm: { label: 'L/min', symbol: 'L/min', fromBase: (v) => v * 60, toBase: (v) => v / 60, step: 1, digits: 1 },
            m3h: { label: 'm³/h', symbol: 'm³/h', fromBase: (v) => v * 3.6, toBase: (v) => v / 3.6, step: 0.1, digits: 2 },
            gpm: { label: 'gpm', symbol: 'gpm', fromBase: (v) => v * 15.8503231, toBase: (v) => v / 15.8503231, step: 0.5, digits: 1 }
        }
    },
    // Vazão máxima da fonte especificada em massa ou em mols. Base: kg/s e mol/s.
    massFlow: {
        label: 'Vazão mássica',
        default: 'kgh',
        units: {
            kgs: { label: 'kg/s', symbol: 'kg/s', fromBase: (v) => v, toBase: (v) => v, step: 0.1, digits: 3 },
            kgh: { label: 'kg/h', symbol: 'kg/h', fromBase: (v) => v * 3600, toBase: (v) => v / 3600, step: 10, digits: 1 },
            th: { label: 't/h', symbol: 't/h', fromBase: (v) => v * 3.6, toBase: (v) => v / 3.6, step: 0.1, digits: 3 }
        }
    },
    molarFlow: {
        label: 'Vazão molar',
        default: 'kmolh',
        units: {
            mols: { label: 'mol/s', symbol: 'mol/s', fromBase: (v) => v, toBase: (v) => v, step: 1, digits: 2 },
            kmols: { label: 'kmol/s', symbol: 'kmol/s', fromBase: (v) => v / 1000, toBase: (v) => v * 1000, step: 0.01, digits: 4 },
            kmolh: { label: 'kmol/h', symbol: 'kmol/h', fromBase: (v) => v * 3.6, toBase: (v) => v / 3.6, step: 0.1, digits: 3 }
        }
    },
    length: {
        label: 'Comprimento',
        default: 'm',
        units: {
            m: { label: 'm', symbol: 'm', fromBase: (v) => v, toBase: (v) => v, step: 0.05, digits: 2 },
            cm: { label: 'cm', symbol: 'cm', fromBase: (v) => v * 100, toBase: (v) => v / 100, step: 1, digits: 1 },
            mm: { label: 'mm', symbol: 'mm', fromBase: (v) => v * 1000, toBase: (v) => v / 1000, step: 1, digits: 0 },
            ft: { label: 'ft', symbol: 'ft', fromBase: (v) => v * 3.2808399, toBase: (v) => v / 3.2808399, step: 0.1, digits: 2 },
            // 1 in = 0,0254 m (exato). Vale para todos os comprimentos (diâmetro, cano, cota, NPSH).
            in: { label: 'in', symbol: 'in', fromBase: (v) => v / 0.0254, toBase: (v) => v * 0.0254, step: 0.5, digits: 2 }
        }
    },
    volume: {
        label: 'Volume',
        default: 'm3',
        units: {
            l: { label: 'L', symbol: 'L', fromBase: (v) => v, toBase: (v) => v, step: 1, digits: 1 },
            // Volume de tanque em cm³ dá números grandes (1 m³ = 1.000.000 cm³): a exibição para em 4 algarismos significativos.
            cm3: { label: 'cm³', symbol: 'cm³', fromBase: (v) => v * 1000, toBase: (v) => v / 1000, step: 100, digits: 0, maxSignificantDigits: 4 },
            m3: { label: 'm³', symbol: 'm³', fromBase: (v) => v / 1000, toBase: (v) => v * 1000, step: 0.01, digits: 4 },
            gal: { label: 'gal', symbol: 'gal', fromBase: (v) => v * 0.264172052, toBase: (v) => v / 0.264172052, step: 0.5, digits: 1 }
        }
    },
    temperature: {
        label: 'Temperatura',
        default: 'c',
        units: {
            c: { label: '°C', symbol: '°C', fromBase: (v) => v, toBase: (v) => v, step: 1, digits: 1 },
            f: { label: '°F', symbol: '°F', fromBase: (v) => ((v * 9) / 5) + 32, toBase: (v) => ((v - 32) * 5) / 9, step: 1, digits: 1 },
            k: { label: 'K', symbol: 'K', fromBase: (v) => v + 273.15, toBase: (v) => v - 273.15, step: 1, digits: 1 }
        }
    }
};

const unitPreferences = Object.fromEntries(
    Object.entries(UNIT_CONFIG).map(([category, config]) => [category, config.default])
);

const listeners = new Set();

function getUnitEntry(category) {
    if (category === 'pressureBaseAbs') {
        // Pressões que já são absolutas na base (vapor, atmosférica): só o fator, com o símbolo absoluto
        // (sem sufixo). A mca só existe manométrica, então ali o rótulo diz "abs" para não confundir.
        const selected = UNIT_CONFIG.pressure.units[unitPreferences.pressure];
        if (!selected) return null;
        const label = unitPreferences.pressure === 'mca' ? 'mca abs' : selected.plainSymbol;
        return {
            label,
            symbol: label,
            fromBase: (v) => v * selected.factor,
            toBase: (v) => v / selected.factor,
            step: selected.step,
            digits: selected.digits
        };
    }
    if (category === 'pressureDiff') {
        // ΔP e carga (diferenças, sem referência): só o fator da unidade escolhida, sem deslocamento.
        const selected = UNIT_CONFIG.pressure.units[unitPreferences.pressure];
        if (!selected) return null;
        return {
            label: selected.plainSymbol,
            symbol: selected.plainSymbol,
            fromBase: (v) => v * selected.factor,
            toBase: (v) => v / selected.factor,
            step: selected.step,
            digits: selected.digits
        };
    }
    if (category === 'temperatureDiff') {
        // Diferença de temperatura: sem o deslocamento de zero da escala (°C e K iguais; °F só o fator 9/5).
        const selected = UNIT_CONFIG.temperature.units[unitPreferences.temperature];
        if (!selected) return null;
        const factor = unitPreferences.temperature === 'f' ? 9 / 5 : 1;
        return {
            label: selected.symbol,
            symbol: selected.symbol,
            fromBase: (v) => v * factor,
            toBase: (v) => v / factor,
            step: selected.step,
            digits: selected.digits
        };
    }
    const config = UNIT_CONFIG[category];
    const unitId = unitPreferences[category];
    return config?.units?.[unitId] || null;
}

// Patm usada na conversão manométrica <-> absoluta da exibição (Patm do fluido operante, quando conhecida).
export function setDisplayAtmosphericPressureBar(patmBar) {
    const next = Number.isFinite(patmBar) && patmBar > 0 ? patmBar : DEFAULT_P_ATM_DISPLAY_BAR;
    if (Math.abs(next - displayAtmosphericBar) < 1e-12) return;
    displayAtmosphericBar = next;
    listeners.forEach((listener) => listener(getUnitPreferences()));
}

export function getDisplayAtmosphericPressureBar() {
    return displayAtmosphericBar;
}

export function getUnitPreferences() {
    return { ...unitPreferences };
}

export function getUnitOptions(category) {
    return Object.entries(UNIT_CONFIG[category]?.units || {}).map(([id, unit]) => ({
        id,
        label: unit.label,
        symbol: unit.symbol
    }));
}

export function getUnitSymbol(category) {
    return getUnitEntry(category)?.symbol || '';
}

export function getUnitStep(category) {
    return getUnitEntry(category)?.step ?? 1;
}

export function getUnitDigits(category) {
    return getUnitEntry(category)?.digits ?? 2;
}

export function toDisplayValue(category, baseValue) {
    const unit = getUnitEntry(category);
    if (!unit || !Number.isFinite(baseValue)) return 0;
    return unit.fromBase(baseValue);
}

export function toBaseValue(category, displayValue) {
    const unit = getUnitEntry(category);
    if (!unit || !Number.isFinite(displayValue)) return NaN;
    return unit.toBase(displayValue);
}

export function formatUnitValue(category, baseValue, digits = null) {
    if (!Number.isFinite(baseValue)) return '';
    const unit = getUnitEntry(category);
    if (!unit) return String(baseValue);
    // As casas da unidade são um piso: m³/s ou m³ pedem mais casas que o padrão de 2 dos chamadores.
    const resolvedDigits = Math.max(digits ?? 0, unit.digits ?? 2);
    const displayValue = unit.fromBase(baseValue);
    return unit.maxSignificantDigits
        ? limitSignificantDigits(displayValue, unit.maxSignificantDigits, resolvedDigits)
        : displayValue.toFixed(resolvedDigits);
}

// Valor grande: corta as casas decimais e arredonda a parte inteira para `significant` algarismos
// (1.234.567 cm³ -> "1235000"). Valor pequeno: mantém as casas pedidas.
function limitSignificantDigits(value, significant, maxDecimals) {
    const magnitude = Math.abs(value);
    if (!(magnitude > 0)) return value.toFixed(0);
    const integerDigits = Math.floor(Math.log10(magnitude)) + 1;
    if (integerDigits >= significant) return Number(value.toPrecision(significant)).toFixed(0);
    return value.toFixed(Math.min(maxDecimals, significant - integerDigits));
}

export function setUnitPreference(category, unitId) {
    const config = UNIT_CONFIG[category];
    if (!config || !config.units[unitId] || unitPreferences[category] === unitId) return;

    unitPreferences[category] = unitId;
    listeners.forEach((listener) => listener(getUnitPreferences()));
}

export function subscribeUnitPreferences(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

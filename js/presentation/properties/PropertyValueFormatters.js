import {
    formatUnitValue,
    getUnitDigits,
    getUnitSymbol,
    toBaseValue,
    toDisplayValue
} from '../units/DisplayUnits.js';
import { parseStrictNumber } from '../validation/InputValidator.js';
import { translateLiteral } from '../i18n/LanguageManager.js';
import { byId } from './PropertyDomAdapter.js';

export function formatResidenceTime(valueS) {
    return Number.isFinite(valueS) ? `${valueS.toFixed(2)} s` : translateLiteral('Sem fluxo');
}

export function setFieldValue(id, value, category = null, digits = 2, suffix = '') {
    const element = byId(id);
    if (!element) return;
    element.value = category ? `${formatUnitValue(category, value, digits)}${suffix}` : value;
}

export function displayUnitValue(category, baseValue, digits = null) {
    return formatUnitValue(category, baseValue, digits);
}

const MIN_SIGNIFICANT_DIGITS = 4;
const MAX_EXTRA_DECIMALS = 3;

// Casas decimais para um valor de campo editável: o maior entre o pedido, as casas da unidade e o
// necessário para >= 4 algarismos significativos (4,5 L/s em m³/s = 0,0045 e não 0,005).
export function resolveEditableDecimals(category, displayValue, digits = 3) {
    const minDigits = Math.max(digits, getUnitDigits(category));
    const magnitude = Math.abs(displayValue);
    if (!(magnitude > 0)) return minDigits;
    const needed = MIN_SIGNIFICANT_DIGITS - 1 - Math.floor(Math.log10(magnitude));
    return Math.min(Math.max(minDigits, needed), minDigits + MAX_EXTRA_DECIMALS);
}

export function displayEditableUnitValue(category, baseValue, digits = 3) {
    const displayValue = toDisplayValue(category, baseValue);
    if (!Number.isFinite(displayValue)) return '';
    return Number(displayValue.toFixed(resolveEditableDecimals(category, displayValue, digits)));
}

export function displayBound(category, baseValue, digits = 3) {
    const displayValue = toDisplayValue(category, baseValue);
    if (!Number.isFinite(displayValue)) return displayValue;
    return Number(displayValue.toFixed(resolveEditableDecimals(category, displayValue, digits)));
}

export function displayStep(category, baseStep, digits = 6) {
    // O passo é uma diferença: tira o deslocamento da unidade (Patm em kPa abs, 273,15 em K, 32 em °F).
    return Math.max(Number((toDisplayValue(category, baseStep) - toDisplayValue(category, 0)).toFixed(digits)), Number.EPSILON);
}

// Cano ideal: sem comprimento e sem perda local (como uma corrente do DWSIM), logo sem perda por atrito.
export function isIdealPipe(connection) {
    return (Number(connection?.comprimentoM) || 0) === 0 && (Number(connection?.perdaLocalK) || 0) === 0;
}

// Potência da bomba em kW (hidráulica e no eixo).
export function formatPumpPowerKw(valueKw) {
    return Number.isFinite(valueKw) ? valueKw.toFixed(3) : '0.000';
}

// Potência no shutoff (fração da potência no BEP) mostrada em %.
export function formatShutoffPowerPct(fraction) {
    const number = Number(fraction);
    return Number.isFinite(number) ? Number((number * 100).toFixed(1)) : 0;
}

// Elevação de temperatura do líquido pelas perdas da bomba (diferença: °F escala 1,8; °C e K iguais).
export function formatPumpLossHeating(pump) {
    const condition = pump?.getCondicaoTermica?.() ?? 'ok';
    if (condition === 'shutoff') return translateLiteral('Shutoff: o líquido parado só aquece');
    const deltaC = Number(pump?.elevacaoTemperaturaPerdasC);
    if (!Number.isFinite(deltaC) || deltaC <= 0) return '—';
    const symbol = getUnitSymbol('temperature');
    const delta = symbol === '°F' ? deltaC * 1.8 : deltaC;
    const text = `+${delta < 0.1 ? delta.toFixed(3) : delta.toFixed(2)} ${symbol === 'K' ? 'K' : symbol}`;
    return condition === 'aquecimento' ? `${text} (${translateLiteral('NPSH insuficiente se aquecido')})` : text;
}

// Percentuais (abertura, acionamento, set point): aceitam decimais (0,1 %) em vez de inteiros.
export function displayPercent(value) {
    const number = Number(value);
    return Number.isFinite(number) ? Number(number.toFixed(1)) : 0;
}

export function parsePercentInput(rawValue) {
    const parsed = parseStrictNumber(rawValue);
    if (!Number.isFinite(parsed)) return 0;
    return Math.max(0, Math.min(100, parsed));
}

export function rawBaseValue(category, rawValue, fallback = NaN) {
    const displayValue = parseStrictNumber(rawValue);
    if (!Number.isFinite(displayValue)) return fallback;
    const value = toBaseValue(category, displayValue);
    return Number.isFinite(value) ? value : fallback;
}

export function formatMeasuredValue(category, baseValue, digits = 2) {
    return `${formatUnitValue(category, baseValue, digits)} ${getUnitSymbol(category)}`;
}

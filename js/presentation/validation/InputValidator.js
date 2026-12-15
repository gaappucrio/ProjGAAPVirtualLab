// ===================================
// PRESENTATION: Validação de Entradas
// Arquivo: js/presentation/validation/InputValidator.js
// ===================================

import { translateLiteral } from '../i18n/LanguageManager.js';
import { DEFAULT_ATMOSPHERIC_PRESSURE_BAR } from '../../domain/units/HydraulicUnits.js';
import { normalizarTabelaCaracteristica } from '../../domain/components/ValvulaLogica.js';
import { getUnitSymbol, toDisplayValue } from '../units/DisplayUnits.js';
import { VALIDATION_LIMITS } from './ValidationLimits.js';

export function parseStrictNumber(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;

    const text = String(value ?? '').trim();
    if (!text) return NaN;

    const decimalText = text.includes(',') && !text.includes('.')
        ? text.replace(',', '.')
        : text;
    const validDecimal = /^[+-]?(?:(?:\d+(?:\.\d*)?)|(?:\.\d+))(?:e[+-]?\d+)?$/i.test(decimalText);
    if (!validDecimal) return NaN;

    const number = Number(decimalText);
    return Number.isFinite(number) ? number : NaN;
}

// Limite (unidade base) escrito na unidade de exibição do campo, com a unidade selecionada.
// Sem categoria, devolve o número como veio (campos sem unidade configurável: %, K, Pa.s...).
export function formatValidationLimit(limit, unitCategory = null) {
    if (!unitCategory) return String(limit);
    const displayValue = toDisplayValue(unitCategory, limit);
    if (!Number.isFinite(displayValue)) return String(limit);
    const text = String(Number(displayValue.toPrecision(6)));
    const symbol = getUnitSymbol(unitCategory);
    return symbol ? `${text} ${symbol}` : text;
}

/**
 * Validador centralizado para entradas editadas pelo usuário.
 * O valor recebido e os limites estão na unidade base; `unitCategory` (opcional) só diz em que unidade
 * de exibição os limites aparecem na mensagem de erro (ex.: 'pressure', 'flow', 'length').
 */
// Texto do editor da tabela da válvula: uma linha por ponto, "abertura; Kv/Kvmáx" em %. Aceita ";",
// tabulação (colado de planilha) ou espaço entre os dois números, e vírgula decimal.
export function parseValveCharacteristicTableText(text) {
    const linhas = String(text ?? '').split(/\r?\n/).map((linha) => linha.trim()).filter(Boolean);
    const pontos = [];
    for (const linha of linhas) {
        let partes = linha.split(/\s*[;\t]\s*/).filter(Boolean);
        if (partes.length === 1) partes = linha.split(/\s+/);
        if (partes.length !== 2) return null;
        const abertura = parseStrictNumber(partes[0]);
        const coeficiente = parseStrictNumber(partes[1]);
        if (!Number.isFinite(abertura) || !Number.isFinite(coeficiente)) return null;
        pontos.push([abertura, coeficiente]);
    }
    return pontos;
}

export class InputValidator {
    /**
     * Valida valor numerico dentro de limites.
     */
    static validateNumber(value, min = -Infinity, max = Infinity, fieldName = 'valor', unitCategory = null) {
        const num = parseStrictNumber(value);
        const label = translateLiteral(fieldName);

        if (!Number.isFinite(num)) {
            return { valid: false, error: translateLiteral(`${label} deve ser um número válido`) };
        }

        if (num < min) {
            return { valid: false, error: translateLiteral(`${label} não pode ser menor que ${formatValidationLimit(min, unitCategory)}`) };
        }

        if (num > max) {
            return { valid: false, error: translateLiteral(`${label} não pode ser maior que ${formatValidationLimit(max, unitCategory)}`) };
        }

        return { valid: true, value: num };
    }

    /**
     * Valida a tabela de característica da válvula (abertura % × Kv/Kvmáx %).
     */
    static validateValveCharacteristicTable(text) {
        const pontos = parseValveCharacteristicTableText(text);
        if (!pontos) {
            return { valid: false, error: translateLiteral('Use uma linha por ponto: abertura (%); Kv/Kvmáx (%)') };
        }
        const tabela = normalizarTabelaCaracteristica(pontos);
        if (!tabela) {
            return { valid: false, error: translateLiteral('A tabela precisa de 2 a 100 pontos, valores de 0 a 100% e aberturas diferentes') };
        }
        return { valid: true, value: tabela };
    }

    /**
     * Valida valor estritamente positivo (> 0) com limite superior.
     */
    static validatePositiveNumber(value, max = Infinity, fieldName = 'valor', unitCategory = null) {
        const result = this.validateNumber(value, 0, max, fieldName, unitCategory);
        if (!result.valid) return result;
        if (!(result.value > 0)) {
            return { valid: false, error: translateLiteral(`${translateLiteral(fieldName)} deve ser maior que 0`) };
        }
        return result;
    }

    /**
     * Valida vazão em litros por segundo.
     */
    static validateFlow(value, maxFlow = 500, fieldName = 'Vazão', unitCategory = null) {
        return this.validateNumber(value, 0, maxFlow, fieldName, unitCategory);
    }

    /**
     * Valida pressão em bar.
     */
    static validatePressure(value, maxPressure = 100, fieldName = 'Pressão', unitCategory = null) {
        return this.validateNumber(value, 0, maxPressure, fieldName, unitCategory);
    }

    /**
     * Valida pressão manométrica de fronteira (bar). Negativa é vácuo, até o zero absoluto (−Patm),
     * como as correntes do DWSIM sob vácuo.
     */
    static validateGaugePressure(value, maxPressure = 100, fieldName = 'Pressão', atmosphericBar = DEFAULT_ATMOSPHERIC_PRESSURE_BAR, unitCategory = null) {
        const patm = Number.isFinite(Number(atmosphericBar)) && Number(atmosphericBar) > 0
            ? Number(atmosphericBar)
            : DEFAULT_ATMOSPHERIC_PRESSURE_BAR;
        return this.validateNumber(value, -patm, maxPressure, fieldName, unitCategory);
    }

    /**
     * Valida volume em litros.
     */
    static validateVolume(value, maxVolume = VALIDATION_LIMITS.tankCapacityL.max, fieldName = 'Volume', unitCategory = null) {
        return this.validateNumber(value, VALIDATION_LIMITS.tankCapacityL.min, maxVolume, fieldName, unitCategory);
    }

    /**
     * Valida NPSH em metros.
     */
    static validateNPSH(value, fieldName = 'NPSH', unitCategory = null) {
        return this.validateNumber(value, 0, 50, fieldName, unitCategory);
    }

    /**
     * Valida viscosidade dinâmica em Pa.s.
     */
    static validateViscosity(value, fieldName = 'Viscosidade') {
        return this.validateNumber(value, 0.0001, 10, fieldName);
    }

    /**
     * Valida densidade em kg/m3.
     */
    static validateDensity(value, fieldName = 'Densidade') {
        return this.validateNumber(value, 100, 2000, fieldName);
    }

    /**
     * Sanitiza entrada de texto removendo caracteres perigosos.
     */
    static sanitizeText(value, maxLength = 100) {
        return String(value)
            .trim()
            .substring(0, maxLength)
            .replace(/[<>]/g, '');
    }
}

/**
 * Valida apenas os campos editados (value !== defaultValue). Campos intactos não são validados, para que
 * um valor importado fora da faixa (ex.: ρ < 100 kg/m³ vindo do DWSIM) não bloqueie a edição dos demais.
 * `fields`: [{ key, input, validate: () => ({ valid, value, error }) }].
 */
export function collectEditedFieldValues(fields = []) {
    const values = {};
    const errors = [];
    fields.forEach(({ key, input, validate }) => {
        if (!input || input.value === input.defaultValue) return;
        const result = validate();
        if (result.valid) values[key] = result.value;
        else errors.push({ key, input, error: result.error });
    });
    return { values, errors };
}

/**
 * Mostra erro visual em campo de entrada.
 */
export function showInputError(inputElement, error) {
    inputElement.style.borderColor = '#e74c3c';
    inputElement.style.backgroundColor = '#fff0f0';
    inputElement.title = error;

    const timeout = setTimeout(() => {
        inputElement.style.borderColor = '';
        inputElement.style.backgroundColor = '';
    }, 3000);

    inputElement.addEventListener('input', () => {
        clearTimeout(timeout);
        inputElement.style.borderColor = '';
        inputElement.style.backgroundColor = '';
    }, { once: true });
}

/**
 * Limpa erro visual de campo de entrada.
 */
export function clearInputError(inputElement) {
    inputElement.style.borderColor = '';
    inputElement.style.backgroundColor = '';
    inputElement.title = '';
}

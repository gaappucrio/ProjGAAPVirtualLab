import { FLUID_PRESETS } from '../../../application/config/FluidPresets.js';
import { MODOS_VAZAO_FONTE } from '../../../domain/components/FonteLogica.js';
import { getFluidMolarMassGMol } from '../../../domain/components/Fluido.js';
import { DEFAULT_ATMOSPHERIC_PRESSURE_BAR } from '../../../domain/units/HydraulicUnits.js';
import {
    CUSTOM_FLUID_COLOR_OPTIONS,
    getFluidVisualStyle,
    resolveCustomFluidColor
} from '../../../infrastructure/rendering/FluidVisualStyle.js';
import { getUnitStep, getUnitSymbol, toDisplayValue } from '../../units/DisplayUnits.js';
import { getFluidNameVariants, translateFluidName, translateLiteral } from '../../i18n/LanguageManager.js';
import {
    ComponentEventPayloads,
    InputValidator,
    TOOLTIP,
    TOOLTIPS,
    baseFromDisplay,
    bind,
    byId,
    clearInputError,
    displayBound,
    displayEditableUnitValue,
    displayStep,
    displayUnitValue,
    escapeHtml,
    getPresentationEngine,
    hintAttr,
    makeLabel,
    makeUnitLabel,
    notifyPanelRefresh,
    renderPropertyTabs,
    setValue,
    showInputError,
    validateInputWithFeedback,
    valueOf
} from '../PropertyPresenterShared.js';
import { resolveSinkPressureProfile } from '../../monitoring/SinkPressureProfile.js';
import { collectEditedFieldValues } from '../../validation/InputValidator.js';
import { VALIDATION_LIMITS } from '../../validation/ValidationLimits.js';
import { bindNozzleGeometryFields, renderNozzleGeometryFields } from './NozzleGeometryFields.js';

function ensureSourceFluid(comp) {
    if (!comp.fluidoEntrada && typeof comp.atualizarFluidoEntrada === 'function') {
        comp.atualizarFluidoEntrada({});
    }

    return comp.fluidoEntrada;
}

function getCurrentSourceFluidPresetId(comp) {
    if (comp.fluidoEntradaPresetId === 'custom') return 'custom';
    const fluido = ensureSourceFluid(comp);
    // Arquivo salvo antes do passo 9h guarda o id do preset ('oleo_leve', 'glicol_30') com o fluido antigo
    // ("Óleo leve", 860 kg/m³…). Se o nome não é mais o do preset, o fluido é tratado como personalizado,
    // e escolher o preset no seletor aplica os valores novos.
    const presetSalvo = comp.fluidoEntradaPresetId && FLUID_PRESETS[comp.fluidoEntradaPresetId];
    if (presetSalvo && getFluidNameVariants(presetSalvo.nome).some((name) =>
        String(name || '').trim() === String(fluido.nome || '').trim())) {
        completarMassaMolarDoPreset(fluido, presetSalvo);
        return comp.fluidoEntradaPresetId;
    }

    const match = Object.entries(FLUID_PRESETS).find(([, preset]) =>
        getFluidNameVariants(preset.nome).some((name) =>
            String(name || '').trim() === String(fluido.nome || '').trim()
        ) &&
        Math.abs(preset.densidade - fluido.densidade) < 0.5 &&
        Math.abs(preset.temperatura - fluido.temperatura) < 0.05 &&
        Math.abs(preset.viscosidadeDinamicaPaS - fluido.viscosidadeDinamicaPaS) < 0.00001 &&
        Math.abs((preset.calorEspecificoJkgK || 0) - (fluido.calorEspecificoJkgK || 0)) < 1 &&
        Math.abs(preset.pressaoVaporBar - fluido.pressaoVaporBar) < 0.0001
    );

    const inferredPresetId = match ? match[0] : 'custom';
    if (match) completarMassaMolarDoPreset(fluido, match[1]);
    comp.fluidoEntradaPresetId = inferredPresetId;
    return inferredPresetId;
}

// Arquivos anteriores à massa molar gravam o fluido do preset sem ela: completa com a do preset.
function completarMassaMolarDoPreset(fluido, preset) {
    if (getFluidMolarMassGMol(fluido) === null && preset?.massaMolarGMol) {
        fluido.massaMolarGMol = preset.massaMolarGMol;
    }
}

function getDefaultCustomFluidColor(fluido) {
    return resolveCustomFluidColor(fluido?.corVisual)
        || resolveCustomFluidColor(getFluidVisualStyle(fluido).stroke)
        || CUSTOM_FLUID_COLOR_OPTIONS.find((option) => option.id === 'azul_claro')?.color
        || CUSTOM_FLUID_COLOR_OPTIONS[0].color;
}

function renderCustomColorSwatches(fluido, currentPreset) {
    const selectedColor = getDefaultCustomFluidColor(fluido);
    const swatches = CUSTOM_FLUID_COLOR_OPTIONS.map((option) => `
        <button
            type="button"
            class="fluid-color-swatch${selectedColor === option.color ? ' selected' : ''}"
            data-fluid-color="${option.color}"
            title="${option.label}"
            aria-label="${option.label}"
            aria-pressed="${selectedColor === option.color ? 'true' : 'false'}"
            style="--swatch-color: ${option.color};"
            ${currentPreset === 'custom' ? '' : 'disabled'}
        ></button>
    `).join('');

    return `
        <div class="prop-group source-fluid-color-group" ${currentPreset === 'custom' ? '' : 'hidden'}>
            <label>Cor do Fluido</label>
            <input type="hidden" id="input-source-fluid-color" value="${selectedColor}">
            <div class="fluid-color-grid">
                ${swatches}
            </div>
        </div>
    `;
}

// Texto de cada campo do fluido, igual na renderização e na ressincronização depois de aplicar.
function sourceFluidFieldValues(fluido) {
    return {
        'input-source-fluid-density': String(Number(Number(fluido.densidade).toFixed(2))),
        'input-source-fluid-temp': toDisplayValue('temperature', fluido.temperatura).toFixed(1),
        'input-source-fluid-viscosity': String(Number(Number(fluido.viscosidadeDinamicaPaS).toPrecision(4))),
        'input-source-fluid-cp': String(Number(Number(fluido.calorEspecificoJkgK).toFixed(1))),
        // Algarismos significativos: a Pv do óleo (1e-4 bar) aparecia como 0.000.
        'input-source-fluid-vapor': String(displayEditableUnitValue('pressureBaseAbs', fluido.pressaoVaporBar, 3)),
        'input-source-fluid-atm': displayUnitValue('pressureBaseAbs', fluido.pressaoAtmosfericaBar, 3),
        'input-source-fluid-molar-mass': getFluidMolarMassGMol(fluido) === null
            ? ''
            : String(Number(getFluidMolarMassGMol(fluido).toFixed(3)))
    };
}

// O painel só é redesenhado na troca de seleção. Sem isto, os campos ficavam com o valor antigo e,
// como value ≠ defaultValue, a próxima edição de temperatura reenviava ρ/μ/Pv do preset como
// "editados", travando-os na temperatura do preset.
function syncSourceFluidInputs(fluido, { manterNomeDigitado = false } = {}) {
    Object.entries(sourceFluidFieldValues(fluido)).forEach(([id, text]) => {
        const input = byId(id);
        if (!input) return;
        input.value = text;
        input.defaultValue = text;
    });
    // O nome é aplicado a cada tecla: reescrevê-lo durante a digitação apagaria espaços no fim.
    const inputName = byId('input-source-fluid-name');
    if (inputName) {
        if (!manterNomeDigitado) inputName.value = translateFluidName(fluido.nome);
        inputName.defaultValue = inputName.value;
    }
}

// Ponto único de aplicação: grava no domínio e realinha seletor, cores e campos com o estado real.
function applySourceFluid(comp, dados, presetId, { manterNomeDigitado = false } = {}) {
    comp.atualizarFluidoEntrada(dados, { presetId });
    const presetSelect = byId('sel-source-fluid-preset');
    if (presetSelect) presetSelect.value = presetId;
    updateCustomColorControls(presetId === 'custom');
    syncSourceFluidInputs(comp.fluidoEntrada, { manterNomeDigitado });
    // ρ e M mudam os equivalentes, e sem massa molar o modo molar cai para mássico.
    syncSourceFlowFields(comp);
    comp.notify(ComponentEventPayloads.state({ fluidUpdate: true }));
    notifyPanelRefresh();
}

// Piso da pressão manométrica da fonte: o zero absoluto na Patm do próprio fluido de entrada.
function sourceAtmosphericBar(comp) {
    const patm = Number(comp?.fluidoEntrada?.pressaoAtmosfericaBar);
    return Number.isFinite(patm) && patm > 0 ? patm : DEFAULT_ATMOSPHERIC_PRESSURE_BAR;
}

const SOURCE_FLOW_MODE_CATEGORY = Object.freeze({
    [MODOS_VAZAO_FONTE.VOLUMETRICA]: 'flow',
    [MODOS_VAZAO_FONTE.MASSICA]: 'massFlow',
    [MODOS_VAZAO_FONTE.MOLAR]: 'molarFlow'
});

const SOURCE_FLOW_EQUIVALENT_LABELS = Object.freeze({
    [MODOS_VAZAO_FONTE.VOLUMETRICA]: 'Equivalente volumétrico',
    [MODOS_VAZAO_FONTE.MASSICA]: 'Equivalente mássico',
    [MODOS_VAZAO_FONTE.MOLAR]: 'Equivalente molar'
});

const SOURCE_FLOW_MODES = [MODOS_VAZAO_FONTE.VOLUMETRICA, MODOS_VAZAO_FONTE.MASSICA, MODOS_VAZAO_FONTE.MOLAR];

// Valores e atributos dos campos de vazão máxima no modo atual: a mesma fonte para a renderização e
// para a ressincronização depois de trocar o modo ou o fluido.
export function sourceFlowFieldState(comp) {
    const modo = comp.getModoVazaoMaxima();
    const categoria = SOURCE_FLOW_MODE_CATEGORY[modo];
    const valorModo = comp.getVazaoMaximaNoModo(modo) ?? 0;
    const limiteMaximoModo = comp.converterLpsParaModo(VALIDATION_LIMITS.sourceFlowLps.max, modo);
    const equivalentes = SOURCE_FLOW_MODES
        .filter((outroModo) => outroModo !== modo)
        .map((outroModo) => {
            const valor = comp.getVazaoMaximaNoModo(outroModo);
            const outraCategoria = SOURCE_FLOW_MODE_CATEGORY[outroModo];
            return {
                modo: outroModo,
                rotulo: `${translateLiteral(SOURCE_FLOW_EQUIVALENT_LABELS[outroModo])} (${getUnitSymbol(outraCategoria)})`,
                texto: valor === null ? translateLiteral('Não definida') : displayUnitValue(outraCategoria, valor, 3)
            };
        });
    return {
        modo,
        rotulo: `${translateLiteral('Vazão máxima')} (${getUnitSymbol(categoria)})`,
        valor: displayEditableUnitValue(categoria, valorModo, 3),
        // Passo de 1 L/s convertido para o modo (≈ 1 kg/s de água), como era o passo volumétrico.
        passo: displayStep(categoria, comp.converterLpsParaModo(1, modo) || 1),
        maximo: limiteMaximoModo === null ? '' : displayBound(categoria, limiteMaximoModo),
        molarDisponivel: comp.podeUsarModoVazao(MODOS_VAZAO_FONTE.MOLAR),
        equivalentes
    };
}

function renderSourceFlowFields(comp) {
    const estado = sourceFlowFieldState(comp);
    const opcao = (modo, rotulo, disabled = false) => `<option value="${modo}" ${estado.modo === modo ? 'selected' : ''} ${disabled ? 'disabled' : ''}>${translateLiteral(rotulo)}</option>`;
    const equivalentes = estado.equivalentes.map((item, indice) => `
            <div class="prop-group">
                <label for="disp-vazao-fonte-equivalente-${indice}" id="label-vazao-fonte-equivalente-${indice}" ${hintAttr(TOOLTIP.sourceFlowEquivalent)}>${escapeHtml(item.rotulo)}</label>
                <input type="text" id="disp-vazao-fonte-equivalente-${indice}" ${hintAttr(TOOLTIP.sourceFlowEquivalent)} value="${escapeHtml(item.texto)}" disabled>
            </div>`).join('');

    return `
            <div class="prop-group">
                <label for="sel-source-flow-mode" ${hintAttr(TOOLTIP.sourceFlowMode)}>${translateLiteral('Especificar vazão por')}</label>
                <select id="sel-source-flow-mode" ${hintAttr(TOOLTIP.sourceFlowMode)}>
                    ${opcao(MODOS_VAZAO_FONTE.VOLUMETRICA, 'Volumétrica')}
                    ${opcao(MODOS_VAZAO_FONTE.MASSICA, 'Mássica')}
                    ${opcao(MODOS_VAZAO_FONTE.MOLAR, estado.molarDisponivel ? 'Molar' : 'Molar (requer massa molar)', !estado.molarDisponivel)}
                </select>
            </div>
            <div class="prop-group">
                <label for="input-vazao-fonte-max" id="label-vazao-fonte-max" ${hintAttr(TOOLTIP.sourceFlow)}>${escapeHtml(estado.rotulo)}</label>
                <input type="number" id="input-vazao-fonte-max" ${hintAttr(TOOLTIP.sourceFlow)} value="${estado.valor}" step="${estado.passo}" min="0" ${estado.maximo === '' ? '' : `max="${estado.maximo}"`}>
            </div>
            ${equivalentes}`;
}

// O painel não é redesenhado na troca de modo nem de fluido: realinha rótulo, valor e equivalentes.
function syncSourceFlowFields(comp) {
    const estado = sourceFlowFieldState(comp);
    const select = byId('sel-source-flow-mode');
    if (select) {
        select.value = estado.modo;
        const opcaoMolar = select.querySelector?.(`option[value="${MODOS_VAZAO_FONTE.MOLAR}"]`);
        if (opcaoMolar) {
            opcaoMolar.disabled = !estado.molarDisponivel;
            opcaoMolar.textContent = translateLiteral(estado.molarDisponivel ? 'Molar' : 'Molar (requer massa molar)');
        }
    }
    const label = byId('label-vazao-fonte-max');
    if (label) label.textContent = estado.rotulo;
    const input = byId('input-vazao-fonte-max');
    if (input) {
        input.value = estado.valor;
        input.defaultValue = String(estado.valor);
        input.step = estado.passo;
        if (estado.maximo === '') input.removeAttribute?.('max');
        else input.max = estado.maximo;
    }
    estado.equivalentes.forEach((item, indice) => {
        const labelEquivalente = byId(`label-vazao-fonte-equivalente-${indice}`);
        if (labelEquivalente) labelEquivalente.textContent = item.rotulo;
        const campo = byId(`disp-vazao-fonte-equivalente-${indice}`);
        if (campo) campo.value = item.texto;
    });
}

function renderSourceFluidFields(comp) {
    const fluido = ensureSourceFluid(comp);
    const campos = sourceFluidFieldValues(fluido);
    const currentPreset = getCurrentSourceFluidPresetId(comp);
    const fluidOptions = Object.entries(FLUID_PRESETS)
        .map(([id, preset]) => `<option value="${id}" ${currentPreset === id ? 'selected' : ''}>${preset.nome}</option>`)
        .join('');

    return `
        <div class="prop-group">
            <label title="${TOOLTIPS.fluido.preset}">Predefinição do Fluido</label>
            <select id="sel-source-fluid-preset" title="${TOOLTIPS.fluido.preset}">
                ${fluidOptions}
                <option value="custom" ${currentPreset === 'custom' ? 'selected' : ''}>Personalizado</option>
            </select>
        </div>
        <div class="prop-group">
            <label title="${TOOLTIPS.fluido.nome}">Nome do Fluido</label>
            <input type="text" id="input-source-fluid-name" title="${TOOLTIPS.fluido.nome}" value="${escapeHtml(fluido.nome)}">
        </div>
        <div class="prop-group">
            <label title="${TOOLTIPS.fluido.densidade}">Densidade (kg/m³)</label>
            <input type="number" id="input-source-fluid-density" title="${TOOLTIPS.fluido.densidade}" value="${campos['input-source-fluid-density']}" step="any" min="100">
        </div>
        <div class="prop-group">
            ${makeUnitLabel('Temperatura', 'temperature', TOOLTIPS.fluido.temperatura)}
            <input type="number" id="input-source-fluid-temp" title="${TOOLTIPS.fluido.temperatura}" value="${campos['input-source-fluid-temp']}" step="${getUnitStep('temperature')}" min="${toDisplayValue('temperature', -20).toFixed(1)}" max="${toDisplayValue('temperature', 200).toFixed(1)}">
        </div>
        <div class="prop-group">
            <label title="${TOOLTIPS.fluido.viscosidade}">Viscosidade Dinâmica (Pa.s)</label>
            <input type="number" id="input-source-fluid-viscosity" title="${TOOLTIPS.fluido.viscosidade}" value="${campos['input-source-fluid-viscosity']}" step="0.0001" min="0.0001">
        </div>
        <div class="prop-group">
            <label title="${TOOLTIPS.fluido.calorEspecifico}">Calor Específico (J/kg.K)</label>
            <input type="number" id="input-source-fluid-cp" title="${TOOLTIPS.fluido.calorEspecifico}" value="${campos['input-source-fluid-cp']}" step="any" min="500" max="10000">
        </div>
        <div class="prop-group">
            ${makeUnitLabel('Pressão de Vapor', 'pressureBaseAbs', TOOLTIPS.fluido.pressaoVapor)}
            <input type="number" id="input-source-fluid-vapor" title="${TOOLTIPS.fluido.pressaoVapor}" value="${campos['input-source-fluid-vapor']}" step="${displayStep('pressureBaseAbs', 0.001)}" min="${displayBound('pressureBaseAbs', 0.0001)}" max="${displayBound('pressureBaseAbs', VALIDATION_LIMITS.vaporPressureBar.max)}">
        </div>
        <div class="prop-group">
            ${makeUnitLabel('Pressão Atmosférica', 'pressureBaseAbs', TOOLTIPS.fluido.pressaoAtmosferica)}
            <input type="number" id="input-source-fluid-atm" title="${TOOLTIPS.fluido.pressaoAtmosferica}" value="${campos['input-source-fluid-atm']}" step="${displayStep('pressureBaseAbs', 0.001)}" min="${displayBound('pressureBaseAbs', 0.5)}" max="${displayBound('pressureBaseAbs', 2)}">
        </div>
        <div class="prop-group">
            <label for="input-source-fluid-molar-mass" title="${TOOLTIPS.fluido.massaMolar}">Massa molar (g/mol)</label>
            <input type="number" id="input-source-fluid-molar-mass" title="${TOOLTIPS.fluido.massaMolar}" value="${campos['input-source-fluid-molar-mass']}" placeholder="${translateLiteral('Não definida')}" step="any" min="${VALIDATION_LIMITS.molarMassGMol.min}" max="${VALIDATION_LIMITS.molarMassGMol.max}">
        </div>
        ${renderCustomColorSwatches(fluido, currentPreset)}
    `;
}

function pressureInputValue(id, fallback) {
    return baseFromDisplay('pressureDiff', valueOf(id), fallback);
}

function temperatureInputValue(id, fallback) {
    return baseFromDisplay('temperature', valueOf(id), fallback);
}

function getSourceFluidColorValue(fluido, presetId) {
    if (presetId !== 'custom') return FLUID_PRESETS[presetId]?.corVisual || null;
    return resolveCustomFluidColor(valueOf('input-source-fluid-color')) || getDefaultCustomFluidColor(fluido);
}

function applySourceFluidFromInputs(comp) {
    const fluido = ensureSourceFluid(comp);
    const inputDensity = byId('input-source-fluid-density');
    const inputViscosity = byId('input-source-fluid-viscosity');
    const inputSpecificHeat = byId('input-source-fluid-cp');
    const inputTemp = byId('input-source-fluid-temp');
    const inputVapor = byId('input-source-fluid-vapor');
    const inputAtm = byId('input-source-fluid-atm');
    const inputMolarMass = byId('input-source-fluid-molar-mass');

    // Só vai ao domínio (e só é validado) o que o aluno editou. O resto fica como está (cp, Patm, nome) ou
    // é recalculado na nova temperatura (ρ, μ, Pv). Reenviar o texto da tela arredondaria valores: 25 °C
    // exibido como 298,1 K voltava como 24,95 °C, e Patm 1,01325 virava 1,013. Validar campos intactos
    // bloquearia a edição de um fluido importado com ρ ou Pv fora da faixa da interface.
    const inputName = byId('input-source-fluid-name');
    const { values, errors } = collectEditedFieldValues([
        { key: 'densidade', input: inputDensity, validate: () => InputValidator.validateDensity(inputDensity.value, 'Densidade') },
        { key: 'viscosidadeDinamicaPaS', input: inputViscosity, validate: () => InputValidator.validateViscosity(inputViscosity.value, 'Viscosidade') },
        { key: 'calorEspecificoJkgK', input: inputSpecificHeat, validate: () => InputValidator.validateNumber(inputSpecificHeat.value, 500, 10000, 'Calor específico') },
        {
            key: 'temperatura',
            input: inputTemp,
            validate: () => InputValidator.validateNumber(temperatureInputValue('input-source-fluid-temp', NaN), -20, 200, 'Temperatura', 'temperature')
        },
        {
            key: 'pressaoVaporBar',
            input: inputVapor,
            validate: () => InputValidator.validateNumber(
                pressureInputValue('input-source-fluid-vapor', NaN),
                VALIDATION_LIMITS.vaporPressureBar.min,
                VALIDATION_LIMITS.vaporPressureBar.max,
                'Pressão de Vapor',
                'pressureBaseAbs'
            )
        },
        {
            key: 'pressaoAtmosfericaBar',
            input: inputAtm,
            validate: () => InputValidator.validatePressure(pressureInputValue('input-source-fluid-atm', NaN), 2, 'Pressão Atmosférica', 'pressureBaseAbs')
        },
        {
            key: 'massaMolarGMol',
            input: inputMolarMass,
            // Campo vazio = massa molar não definida (a vazão molar fica indisponível).
            validate: () => (String(inputMolarMass.value).trim() === ''
                ? { valid: true, value: null }
                : InputValidator.validateNumber(
                    inputMolarMass.value,
                    VALIDATION_LIMITS.molarMassGMol.min,
                    VALIDATION_LIMITS.molarMassGMol.max,
                    'Massa molar'
                ))
        }
    ]);
    [inputDensity, inputViscosity, inputSpecificHeat, inputTemp, inputVapor, inputAtm, inputMolarMass].forEach((input) => {
        if (input) clearInputError(input);
    });
    errors.forEach(({ input, error }) => showInputError(input, error));
    if (errors.length > 0) {
        // Valor recusado não fica na tela como se valesse (massa molar 0 parecia aceita): o campo volta ao
        // valor do domínio, e o erro continua na borda e no title.
        const textosAtuais = sourceFluidFieldValues(fluido);
        errors.forEach(({ input }) => {
            if (input.id in textosAtuais) input.value = textosAtuais[input.id];
        });
        return;
    }

    const dados = {
        ...(inputName && inputName.value !== inputName.defaultValue ? { nome: InputValidator.sanitizeText(inputName.value, 50) } : {}),
        ...values
    };
    if (Object.keys(dados).length === 0) return;

    applySourceFluid(
        comp,
        { ...dados, corVisual: getSourceFluidColorValue(fluido, 'custom') },
        'custom',
        { manterNomeDigitado: dados.nome !== undefined }
    );
}

function updateCustomColorControls(isCustom) {
    const group = byId('input-source-fluid-color')?.closest?.('.source-fluid-color-group');
    if (!group) return;

    group.hidden = !isCustom;
    group.querySelectorAll('.fluid-color-swatch').forEach((button) => {
        button.disabled = !isCustom;
    });
}

function setSelectedCustomColor(color) {
    const resolvedColor = resolveCustomFluidColor(color);
    if (!resolvedColor) return;

    setValue('input-source-fluid-color', resolvedColor);
    document.querySelectorAll?.('.fluid-color-swatch').forEach((button) => {
        const selected = button.dataset.fluidColor === resolvedColor;
        button.classList.toggle('selected', selected);
        button.setAttribute('aria-pressed', selected ? 'true' : 'false');
    });
}

function bindSourceFluidProperties(comp) {
    const fluido = ensureSourceFluid(comp);
    syncSourceFluidInputs(fluido);

    bind('sel-source-fluid-preset', 'change', (event) => {
        const presetId = event.target.value;
        if (presetId === 'custom') {
            setSelectedCustomColor(getDefaultCustomFluidColor(comp.fluidoEntrada));
            applySourceFluid(comp, { corVisual: getSourceFluidColorValue(comp.fluidoEntrada, 'custom') }, 'custom');
            return;
        }

        const preset = FLUID_PRESETS[presetId];
        if (!preset) return;
        // Valores exatos do preset, sem passar pelo texto arredondado dos campos.
        applySourceFluid(comp, {
            nome: preset.nome,
            densidade: preset.densidade,
            temperatura: preset.temperatura,
            viscosidadeDinamicaPaS: preset.viscosidadeDinamicaPaS,
            calorEspecificoJkgK: preset.calorEspecificoJkgK,
            pressaoVaporBar: preset.pressaoVaporBar,
            pressaoAtmosfericaBar: preset.pressaoAtmosfericaBar,
            massaMolarGMol: preset.massaMolarGMol ?? null,
            corVisual: preset.corVisual || null
        }, presetId);
    });

    // Trocar a cor não mexe nas propriedades físicas (antes reancorava ρ/μ/Pv no texto arredondado).
    document.querySelectorAll?.('.fluid-color-swatch').forEach((button) => {
        button.addEventListener('click', () => {
            if (button.disabled) return;
            setSelectedCustomColor(button.dataset.fluidColor);
            applySourceFluid(comp, { corVisual: getSourceFluidColorValue(comp.fluidoEntrada, 'custom') }, 'custom');
        });
    });

    [
        'input-source-fluid-name',
        'input-source-fluid-density',
        'input-source-fluid-viscosity',
        'input-source-fluid-cp',
        'input-source-fluid-temp',
        'input-source-fluid-vapor',
        'input-source-fluid-atm',
        'input-source-fluid-molar-mass'
    ].forEach((id) => {
        bind(id, id === 'input-source-fluid-name' ? 'input' : 'change', () => applySourceFluidFromInputs(comp));
    });
}

export const SOURCE_PROPERTIES_PRESENTER = {
    render: (comp) => {
        const basicContent = `
            <div class="prop-group">
                ${makeUnitLabel('Pressão de alimentação', 'pressure', TOOLTIP.sourcePressure)}
                <input type="number" id="input-pressao-fonte" ${hintAttr(TOOLTIP.sourcePressure)} value="${displayEditableUnitValue('pressure', comp.pressaoFonteBar, 3)}" step="${displayStep('pressure', 0.01)}" min="${displayBound('pressure', -sourceAtmosphericBar(comp))}" max="${displayBound('pressure', VALIDATION_LIMITS.sourcePressureBarG.max)}">
            </div>
            ${renderSourceFlowFields(comp)}
            <div class="prop-group">
                ${makeUnitLabel('Vazão atual', 'flow', TOOLTIP.sourceCurrentFlow)}
                <input type="text" id="disp-vazao-fonte" ${hintAttr(TOOLTIP.sourceCurrentFlow)} value="${displayUnitValue('flow', comp.fluxoReal, 2)}" disabled>
            </div>
        `;

        return renderPropertyTabs({
            basicContent,
            advancedLabel: 'Fluido',
            advancedDescription: 'Propriedades registradas nesta fronteira de entrada para suportar futuras misturas de fluidos.',
            advancedContent: renderSourceFluidFields(comp)
        });
    },
    bind: (comp) => {
        const inputPressure = byId('input-pressao-fonte');
        const inputFlow = byId('input-vazao-fonte-max');

        bind('input-pressao-fonte', 'change', () => {
            validateInputWithFeedback(
                inputPressure,
                (value, name) => InputValidator.validateGaugePressure(baseFromDisplay('pressure', value), VALIDATION_LIMITS.sourcePressureBarG.max, name, sourceAtmosphericBar(comp), 'pressure'),
                'Pressão da fonte',
                (value) => { comp.pressaoFonteBar = value; }
            );
        });

        bind('input-vazao-fonte-max', 'change', () => {
            const modo = comp.getModoVazaoMaxima();
            const categoria = SOURCE_FLOW_MODE_CATEGORY[modo];
            const fatorLps = comp.fatorModoParaLps(modo);
            validateInputWithFeedback(
                inputFlow,
                // O limite continua o de antes, em L/s: o valor do modo é convertido só para conferir.
                (value, name) => {
                    const valorBase = baseFromDisplay(categoria, value);
                    const resultado = InputValidator.validateFlow(
                        Number.isFinite(valorBase) && fatorLps ? valorBase * fatorLps : NaN,
                        VALIDATION_LIMITS.sourceFlowLps.max,
                        name,
                        'flow'
                    );
                    return resultado.valid ? { valid: true, value: valorBase } : resultado;
                },
                'Vazão máxima',
                (value) => { comp.definirVazaoMaximaNoModo(value); }
            );
            syncSourceFlowFields(comp);
        });

        bind('sel-source-flow-mode', 'change', (event) => {
            if (!comp.definirModoVazaoMaxima(event.target.value)) {
                event.target.value = comp.getModoVazaoMaxima();
            }
            syncSourceFlowFields(comp);
            comp.notify(ComponentEventPayloads.state({ vazaoMaxima: comp.vazaoMaxima }));
            notifyPanelRefresh();
        });

        bindSourceFluidProperties(comp);
    }
};

export const SINK_PROPERTIES_PRESENTER = {
    render: (comp) => {
        const pressureProfile = resolveSinkPressureProfile({
            engine: getPresentationEngine(),
            sink: comp
        });
        // Dreno monitor: a pressão é calculada pela rede; o valor digitado segue editável porque é o limite
        // abaixo do qual a saída volta a impor a contrapressão.
        const monitorando = comp.pressaoMonitorada === true;
        const basicContent = `
            <div class="prop-group">
                ${makeLabel('Modo da pressão', TOOLTIP.sinkPressureMode)}
                <input type="text" id="disp-modo-pressao-dreno" ${hintAttr(TOOLTIP.sinkPressureMode)} value="${translateLiteral(monitorando ? 'Calculada (monitor)' : 'Imposta')}" disabled>
            </div>
            <div class="prop-group">
                ${makeUnitLabel('Contrapressão imposta', 'pressure', TOOLTIP.sinkPressure)}
                <input type="number" id="input-pressao-dreno" ${hintAttr(TOOLTIP.sinkPressure)} value="${displayEditableUnitValue('pressure', comp.pressaoSaidaBar, 3)}" step="${displayStep('pressure', 0.01)}" min="${displayBound('pressure', -DEFAULT_ATMOSPHERIC_PRESSURE_BAR)}" max="${displayBound('pressure', VALIDATION_LIMITS.sinkPressureBarG.max)}">
            </div>
            <div class="prop-group">
                ${makeUnitLabel('Vazão recebida', 'flow', TOOLTIP.sinkCurrentFlow)}
                <input type="text" id="disp-vazao-dreno" ${hintAttr(TOOLTIP.sinkCurrentFlow)} value="${displayUnitValue('flow', comp.vazaoRecebidaLps, 2)}" disabled>
            </div>
            <div class="prop-group">
                ${makeUnitLabel('Pressão final da rede', 'pressure', TOOLTIP.sinkFinalPressure)}
                <input type="text" id="disp-pressao-final-dreno" ${hintAttr(TOOLTIP.sinkFinalPressure)} value="${displayUnitValue('pressure', pressureProfile.finalNetworkPressureBar, 2)}" disabled>
            </div>
            <div class="prop-group">
                ${makeUnitLabel('Queda na entrada da saída', 'pressureDiff', TOOLTIP.sinkEntryPressureDrop)}
                <input type="text" id="disp-deltap-entrada-dreno" ${hintAttr(TOOLTIP.sinkEntryPressureDrop)} value="${displayUnitValue('pressureDiff', pressureProfile.entryPressureDropBar, 2)}" disabled>
            </div>
            <div class="prop-group">
                <label title="Fluido atualmente recebido nesta saída.">Fluido Recebido</label>
                <input type="text" id="disp-dreno-fluid" title="Fluido atualmente recebido nesta saída." value="${comp.getFluidoEntradaMisturado?.()?.nome || '-'}" disabled>
            </div>
            <div class="prop-group">
                ${makeUnitLabel('Temperatura do Fluido', 'temperature', 'Temperatura do fluido recebido nesta saída.')}
                <input type="text" id="disp-dreno-fluid-temp" title="Temperatura do fluido recebido nesta saída." value="${displayUnitValue('temperature', comp.getFluidoEntradaMisturado?.()?.temperatura ?? 25, 2)}" disabled>
            </div>
        `;
        const advancedContent = `
            <div class="prop-group">
                ${makeLabel('Perda de entrada (K)', TOOLTIP.sinkEntryK)}
                <input type="number" id="input-k-entrada-dreno" ${hintAttr(TOOLTIP.sinkEntryK)} value="${comp.perdaEntradaK}" step="0.1" min="0" max="50">
            </div>
            ${renderNozzleGeometryFields(comp, 'dreno')}
        `;

        return renderPropertyTabs({
            basicContent,
            advancedContent,
            advancedDescription: 'A contrapressão é a fronteira imposta pela saída. A pressão final da rede é medida antes da perda de entrada configurada pelo K do dreno.'
        });
    },
    bind: (comp) => {
        const inputPressure = byId('input-pressao-dreno');
        const inputEntryK = byId('input-k-entrada-dreno');

        bind('input-pressao-dreno', 'change', () => {
            validateInputWithFeedback(
                inputPressure,
                (value, name) => InputValidator.validateGaugePressure(baseFromDisplay('pressure', value), VALIDATION_LIMITS.sinkPressureBarG.max, name, undefined, 'pressure'),
                'Contrapressão da saída',
                (value) => {
                    comp.pressaoSaidaBar = value;
                    notifyPanelRefresh();
                }
            );
        });

        bind('input-k-entrada-dreno', 'change', () => {
            validateInputWithFeedback(
                inputEntryK,
                (value, name) => InputValidator.validateNumber(value, 0, 50, name),
                'Perda de entrada da saída',
                (value) => {
                    comp.perdaEntradaK = value;
                    notifyPanelRefresh();
                }
            );
        });

        bindNozzleGeometryFields(comp, 'dreno');
    }
};

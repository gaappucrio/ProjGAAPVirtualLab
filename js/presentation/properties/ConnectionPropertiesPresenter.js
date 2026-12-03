import { EngineEventPayloads } from '../../application/events/EventPayloads.js';
import { getPresentationEngine } from '../context/PresentationEngineContext.js';
import { escapeHtml, makeUnitLabel } from './PropertyPresenterShared.js';
import { clearInputError, InputValidator, showInputError } from '../validation/InputValidator.js';
import { bindPropertyTabs, renderPropertyTabs } from './PropertyTabs.js';
import { TOOLTIPS } from './PropertyTooltips.js';
import { localizeElement, translateLiteral } from '../i18n/LanguageManager.js';
import {
    DEFAULT_DESIGN_VELOCITY_MPS,
    MAX_NETWORK_FLOW_LPS
} from '../../domain/units/HydraulicUnits.js';
import {
    getUnitSymbol
} from '../units/DisplayUnits.js';
import {
    getCurrentDesignFlowCandidateLps,
    getSuggestedDiameterForConnection
} from '../../domain/services/PipeHydraulics.js';
import { calculateConnectionResidenceTimeS } from '../../domain/services/ResidenceTime.js';
import {
    displayBound,
    displayEditableUnitValue,
    displayStep,
    displayUnitValue,
    formatResidenceTime,
    isIdealPipe,
    rawBaseValue
} from './PropertyValueFormatters.js';
import { VALIDATION_LIMITS } from '../validation/ValidationLimits.js';
import { bind, setValue } from './PropertyDomAdapter.js';
import { bindUnitControls, renderUnitControls } from './PropertyUnitsPresenter.js';
import { resolvePipePressureProfile } from '../monitoring/PipePressureProfile.js';

function getConnectionDisplay(engine, connection) {
    const source = engine.componentes.find((component) => component.id === connection.sourceId);
    const target = engine.componentes.find((component) => component.id === connection.targetId);
    return {
        sourceLabel: source ? source.tag : connection.sourceId,
        targetLabel: target ? target.tag : connection.targetId
    };
}

function lengthInputValue(rawValue, fallback = NaN) {
    return rawBaseValue('length', rawValue, fallback);
}

function getSuggestedDiameterM(connection, state) {
    return getSuggestedDiameterForConnection(connection, state);
}

function getDesignFlowCandidateM(connection, state) {
    return getCurrentDesignFlowCandidateLps(connection, state);
}

function formatFluidName(fluid) {
    return fluid?.nome || '-';
}

export function renderConnectionProperties({
    propContent,
    connection,
    onRerender
}) {
    const engine = getPresentationEngine();
    engine.ensureConnectionProperties(connection);
    const state = engine.getConnectionState(connection);
    const labels = getConnectionDisplay(engine, connection);
    const geometry = engine.getConnectionGeometry(connection);
    const source = engine.getComponentById(connection.sourceId);
    const pressureProfile = resolvePipePressureProfile({ state, source });
    const suggestedDiameterM = getSuggestedDiameterM(connection, state);
    const currentFluid = state.fluid || engine.hydraulicContext?.getConnectionFluid?.(connection);
    const residenceTimeS = calculateConnectionResidenceTimeS(
        connection,
        { ...geometry, lengthM: state.lengthM || geometry.lengthM },
        state.flowLps
    );

    const basicContent = `
        <div class="prop-group">
            <label title="${TOOLTIPS.conexao.Cano}">${TOOLTIPS.conexao.titulo}</label>
            <input type="text" title="${TOOLTIPS.conexao.Cano}" value="${escapeHtml(labels.sourceLabel)} -> ${escapeHtml(labels.targetLabel)}" disabled>
        </div>
        <div class="prop-group">
            <label title="${TOOLTIPS.conexao.diametro}">Diâmetro Interno (${getUnitSymbol('length')})</label>
            <input type="number" id="input-pipe-diameter" title="${TOOLTIPS.conexao.diametro}" value="${displayEditableUnitValue('length', connection.diameterM, 4)}" step="${displayStep('length', 0.005)}" min="${displayBound('length', VALIDATION_LIMITS.pipeDiameterM.min)}" max="${displayBound('length', VALIDATION_LIMITS.pipeDiameterM.max)}">
        </div>
        <div class="prop-group">
            <label title="${TOOLTIPS.conexao.comprimento}">Comprimento (${getUnitSymbol('length')})</label>
            <input type="number" id="input-pipe-length" title="${TOOLTIPS.conexao.comprimento}" value="${displayEditableUnitValue('length', connection.comprimentoM || 0, 4)}" step="${displayStep('length', 0.1)}" min="${displayBound('length', VALIDATION_LIMITS.pipeLengthM.min)}" max="${displayBound('length', VALIDATION_LIMITS.pipeLengthM.max)}">
            <p id="pipe-ideal-notice" class="prop-hint" style="margin:6px 0 0; font-size:11px; color:#7f8c8d;" ${isIdealPipe(connection) ? '' : 'hidden'}>Cano ideal (L = 0 m): sem perda por atrito</p>
        </div>
        <div class="prop-group">
            ${makeUnitLabel('Desnível Δz', 'length', TOOLTIPS.conexao.desnivel)}
            <input type="text" id="disp-pipe-elevation" title="${TOOLTIPS.conexao.desnivel}" value="${displayUnitValue('length', geometry.headGainM || 0, 2)}" disabled>
        </div>
        <div class="prop-group">
            <label title="${TOOLTIPS.conexao.vazaoAtual}">Vazão Atual (${getUnitSymbol('flow')})</label>
            <input type="text" id="disp-pipe-flow" title="${TOOLTIPS.conexao.vazaoAtual}" value="${displayUnitValue('flow', state.flowLps, 2)}" disabled>
        </div>
        <div class="prop-group">
            <label title="Fluido atualmente transportado neste Cano.">Fluido no Cano</label>
            <input type="text" id="disp-pipe-fluid" title="Fluido atualmente transportado neste Cano." value="${formatFluidName(currentFluid)}" disabled>
        </div>
        <div class="prop-group">
            ${makeUnitLabel('Temperatura do Fluido', 'temperature', 'Temperatura atual do fluido que escoa neste Cano.')}
            <input type="text" id="disp-pipe-fluid-temp" title="Temperatura atual do fluido que escoa neste Cano." value="${displayUnitValue('temperature', currentFluid?.temperatura ?? 25, 2)}" disabled>
        </div>
        <div class="prop-group">
            <label title="${TOOLTIPS.conexao.deltaPTrecho}">Queda de Pressão no Cano (${getUnitSymbol('pressureDiff')})</label>
            <input type="text" id="disp-pipe-deltap" title="${TOOLTIPS.conexao.deltaPTrecho}" value="${displayUnitValue('pressureDiff', pressureProfile.pressureDropBar, 3)}" disabled>
        </div>
        <div class="prop-group">
            <label title="${TOOLTIPS.conexao.comprimentoTotal}">Comprimento Total (${getUnitSymbol('length')})</label>
            <input type="text" id="disp-pipe-length" title="${TOOLTIPS.conexao.comprimentoTotal}" value="${displayUnitValue('length', state.lengthM || geometry.lengthM, 2)}" disabled>
        </div>
        <div class="prop-group">
            <label title="${TOOLTIPS.conexao.tempoResidencia}">Tempo de Residência (s)</label>
            <input type="text" id="disp-pipe-residence-time" title="${TOOLTIPS.conexao.tempoResidencia}" value="${formatResidenceTime(residenceTimeS)}" disabled>
        </div>
    `;

    const advancedContent = `
        <div class="prop-group">
            <label title="${TOOLTIPS.conexao.velocidadeProjeto}">Velocidade desejada (m/s)</label>
            <input type="number" id="input-pipe-design-velocity" title="${TOOLTIPS.conexao.velocidadeProjeto}" value="${connection.designVelocityMps || DEFAULT_DESIGN_VELOCITY_MPS}" step="0.1" min="0.1" max="8">
        </div>
        <div class="prop-group">
            <label title="${TOOLTIPS.conexao.vazaoProjeto}">Vazão de referência (${getUnitSymbol('flow')})</label>
            <input type="number" id="input-pipe-design-flow" title="${TOOLTIPS.conexao.vazaoProjeto}" value="${displayEditableUnitValue('flow', connection.designFlowLps || 0, 4)}" step="${displayStep('flow', 0.1)}" min="${displayBound('flow', 0)}" max="${displayBound('flow', MAX_NETWORK_FLOW_LPS)}">
            <button id="btn-use-current-design-flow" type="button" title="${TOOLTIPS.conexao.usarVazaoAtualProjeto}" ${getDesignFlowCandidateM(connection, state) > 0 ? '' : 'disabled'} style="margin-top:6px; padding:6px 8px; border:1px solid #bdc3c7; border-radius:4px; background:#fff; font-size:11px; cursor:pointer;">Capturar vazão atual</button>
        </div>
        <div class="prop-group">
            <label title="${TOOLTIPS.conexao.diametroSugerido}">Sugestão de diâmetro (${getUnitSymbol('length')})</label>
            <input type="text" id="disp-pipe-suggested-diameter" title="${TOOLTIPS.conexao.diametroSugerido}" value="${displayUnitValue('length', suggestedDiameterM, 4)}" disabled>
            <button id="btn-apply-pipe-suggested-diameter" type="button" title="${TOOLTIPS.conexao.aplicarDiametroSugerido}" ${suggestedDiameterM > 0 ? '' : 'disabled'} style="margin-top:6px; padding:6px 8px; border:1px solid #bdc3c7; border-radius:4px; background:#fff; font-size:11px; cursor:pointer;">Aplicar diâmetro sugerido</button>
        </div>
        <div class="prop-group">
            <label title="${TOOLTIPS.conexao.vazaoAlvo}">Vazão transitória alvo (${getUnitSymbol('flow')})</label>
            <input type="text" id="disp-pipe-target-flow" title="${TOOLTIPS.conexao.vazaoAlvo}" value="${displayUnitValue('flow', state.targetFlowLps, 2)}" disabled>
        </div>
        <div class="prop-group">
            <label title="${TOOLTIPS.conexao.rugosidade}">Rugosidade Absoluta (${getUnitSymbol('length')})</label>
            <input type="number" id="input-pipe-roughness" title="${TOOLTIPS.conexao.rugosidade}" value="${displayEditableUnitValue('length', connection.roughnessMm / 1000, 6)}" step="${displayStep('length', 0.000005, 6)}" min="${displayBound('length', 0, 6)}" max="${displayBound('length', 0.005, 6)}">
        </div>
        <div class="prop-group">
            <label title="${TOOLTIPS.conexao.perdaLocal}">Perda Local K</label>
            <input type="number" id="input-pipe-loss-k" title="${TOOLTIPS.conexao.perdaLocal}" value="${connection.perdaLocalK}" step="0.1" min="0" max="100">
        </div>
        <div class="prop-group">
            <label title="${TOOLTIPS.conexao.velocidade}">Velocidade (m/s)</label>
            <input type="text" id="disp-pipe-velocity" title="${TOOLTIPS.conexao.velocidade}" value="${state.velocityMps.toFixed(2)}" disabled>
        </div>
        <div class="prop-group">
            <label title="${TOOLTIPS.conexao.reynolds}">Reynolds</label>
            <input type="text" id="disp-pipe-reynolds" title="${TOOLTIPS.conexao.reynolds}" value="${Math.round(state.reynolds)}" disabled>
        </div>
        <div class="prop-group">
            <label title="${TOOLTIPS.conexao.fatorAtritoDarcy}">Fator de Atrito Darcy</label>
            <input type="text" id="disp-pipe-friction" title="${TOOLTIPS.conexao.fatorAtritoDarcy}" value="${state.frictionFactor.toFixed(4)}" disabled>
        </div>
        <div class="prop-group">
            <label title="${TOOLTIPS.conexao.regime}">Regime</label>
            <input type="text" id="disp-pipe-regime" title="${TOOLTIPS.conexao.regime}" value="${translateLiteral(state.regime)}" disabled>
        </div>
        <div class="prop-group">
            <label title="Densidade do fluido ou mistura que está no Cano.">Densidade do Fluido (kg/m³)</label>
            <input type="text" id="disp-pipe-fluid-density" title="Densidade do fluido ou mistura que está no Cano." value="${(currentFluid?.densidade || 0).toFixed(1)}" disabled>
        </div>
        <div class="prop-group">
            <label title="Viscosidade dinâmica do fluido ou mistura que está no Cano.">Viscosidade do Fluido (Pa.s)</label>
            <input type="text" id="disp-pipe-fluid-viscosity" title="Viscosidade dinâmica do fluido ou mistura que está no Cano." value="${(currentFluid?.viscosidadeDinamicaPaS || 0).toFixed(5)}" disabled>
        </div>
        <div class="prop-group">
            <label title="${TOOLTIPS.conexao.respostaHidraulica}">Resposta Hidráulica (s)</label>
            <input type="text" id="disp-pipe-response" title="${TOOLTIPS.conexao.respostaHidraulica}" value="${state.responseTimeS.toFixed(2)}" disabled>
        </div>
    `;

    propContent.innerHTML = `
        ${renderUnitControls()}
        ${renderPropertyTabs({
            basicContent,
            advancedContent,
            advancedDescription: 'Os parâmetros desta aba refinam perdas distribuídas, perdas locais e a resposta transitória da linha. São úteis quando você quer aproximar melhor a hidráulica do Cano.'
        })}
    `;
    localizeElement(propContent);

    bindUnitControls({ onChange: onRerender });
    bindPropertyTabs(propContent);

    const validatePipeInput = (element, validator, fieldName, setter) => {
        if (!element) return;
        try {
            const result = validator(element.value, fieldName);
            if (!result.valid) {
                showInputError(element, result.error);
                console.warn(`Validação falhou para ${fieldName}: ${result.error}`);
                return;
            }
            clearInputError(element);
            setter(result.value);
            engine.ensureConnectionProperties(connection);
            engine.clearConnectionDynamics?.();
            if (!engine.isRunning) engine.resetHydraulicState?.();
            engine.updatePipesVisual?.();
            engine.notify(EngineEventPayloads.panelUpdate(0));
        } catch (error) {
            console.error(`Erro ao validar ${fieldName}:`, error);
            showInputError(element, `Erro: ${error.message}`);
        }
    };

    bind('input-pipe-diameter', 'change', (event) => {
        validatePipeInput(
            event.target,
            (value, name) => InputValidator.validateNumber(lengthInputValue(value), VALIDATION_LIMITS.pipeDiameterM.min, VALIDATION_LIMITS.pipeDiameterM.max, name, 'length'),
            'Diâmetro',
            (value) => { connection.diameterM = value; }
        );
    });

    bind('input-pipe-length', 'change', (event) => {
        validatePipeInput(
            event.target,
            (value, name) => InputValidator.validateNumber(lengthInputValue(value), VALIDATION_LIMITS.pipeLengthM.min, VALIDATION_LIMITS.pipeLengthM.max, name, 'length'),
            'Comprimento',
            (value) => { connection.comprimentoM = value; }
        );
    });

    bind('input-pipe-roughness', 'change', (event) => {
        validatePipeInput(
            event.target,
            (value, name) => InputValidator.validateNumber(lengthInputValue(value), 0, 0.005, name, 'length'),
            'Rugosidade',
            (value) => { connection.roughnessMm = value * 1000; }
        );
    });

    bind('input-pipe-loss-k', 'change', (event) => {
        validatePipeInput(
            event.target,
            (value, name) => InputValidator.validateNumber(value, 0, 100, name),
            'Coeficiente Perda',
            (value) => { connection.perdaLocalK = value; }
        );
    });

    bind('input-pipe-design-velocity', 'change', (event) => {
        const result = InputValidator.validateNumber(event.target.value, 0.1, 8, 'Velocidade desejada');
        if (!result.valid) {
            showInputError(event.target, result.error);
            return;
        }

        clearInputError(event.target);
        connection.designVelocityMps = result.value;
        const suggested = getSuggestedDiameterM(connection, engine.getConnectionState(connection));
        setValue('disp-pipe-suggested-diameter', displayUnitValue('length', suggested, 4));
        engine.notify(EngineEventPayloads.panelUpdate(0));
    });

    bind('input-pipe-design-flow', 'change', (event) => {
        const baseFlowLps = rawBaseValue('flow', event.target.value, NaN);
        const result = InputValidator.validateNumber(baseFlowLps, 0, MAX_NETWORK_FLOW_LPS, 'Vazão de referência', 'flow');
        if (!result.valid) {
            showInputError(event.target, result.error);
            return;
        }

        clearInputError(event.target);
        connection.designFlowLps = result.value;
        const suggested = getSuggestedDiameterM(connection, engine.getConnectionState(connection));
        setValue('input-pipe-design-flow', displayEditableUnitValue('flow', connection.designFlowLps || 0, 4));
        setValue('disp-pipe-suggested-diameter', displayUnitValue('length', suggested, 4));
        engine.notify(EngineEventPayloads.panelUpdate(0));
    });

    bind('btn-use-current-design-flow', 'click', () => {
        const state = engine.getConnectionState(connection);
        const candidate = getDesignFlowCandidateM(connection, state);
        if (candidate <= 0) return;

        connection.designFlowLps = candidate;
        const suggested = getSuggestedDiameterM(connection, state);
        setValue('input-pipe-design-flow', displayEditableUnitValue('flow', connection.designFlowLps, 4));
        setValue('disp-pipe-suggested-diameter', displayUnitValue('length', suggested, 4));
        engine.notify(EngineEventPayloads.panelUpdate(0));
    });

    bind('btn-apply-pipe-suggested-diameter', 'click', () => {
        const suggested = getSuggestedDiameterM(connection, engine.getConnectionState(connection));
        if (suggested <= 0) return;

        connection.diameterM = suggested;
        engine.ensureConnectionProperties(connection);
        setValue('input-pipe-diameter', displayEditableUnitValue('length', connection.diameterM, 4));
        setValue('disp-pipe-suggested-diameter', displayUnitValue('length', suggested, 4));
        engine.clearConnectionDynamics?.();
        if (!engine.isRunning) engine.resetHydraulicState?.();
        engine.updatePipesVisual?.();
        engine.notify(EngineEventPayloads.panelUpdate(0));
    });
}

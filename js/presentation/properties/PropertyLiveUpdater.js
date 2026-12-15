import { BombaLogica } from '../../domain/components/BombaLogica.js';
import { DrenoLogico } from '../../domain/components/DrenoLogico.js';
import { FonteLogica } from '../../domain/components/FonteLogica.js';
import { TanqueLogico } from '../../domain/components/TanqueLogico.js';
import { TrocadorCalorLogico } from '../../domain/components/TrocadorCalorLogico.js';
import {
    VALVE_FLOW_COEFFICIENT_UNITS,
    ValvulaLogica
} from '../../domain/components/ValvulaLogica.js';
import {
    getCurrentDesignFlowCandidateLps,
    getSuggestedDiameterForConnection
} from '../../domain/services/PipeHydraulics.js';
import {
    calculateConnectionResidenceTimeS,
    calculateTankResidenceTimeS
} from '../../domain/services/ResidenceTime.js';
import { formatUnitValue } from '../units/DisplayUnits.js';
import { localizeElement, translateLiteral } from '../i18n/LanguageManager.js';
import { resolvePipePressureProfile } from '../monitoring/PipePressureProfile.js';
import { resolveSinkPressureProfile } from '../monitoring/SinkPressureProfile.js';
import { byId, isActive, setValue } from './PropertyDomAdapter.js';
import {
    displayPercent,
    formatMeasuredValue,
    formatPumpLossHeating,
    formatPumpPowerKw,
    formatResidenceTime,
    isIdealPipe,
    setFieldValue
} from './PropertyValueFormatters.js';
import { updateTankControlAvailabilityUI } from './TankSaturationAlertPresenter.js';
import { syncCustomSelectValue } from './CustomSelect.js';
import { syncValveCharacteristicTableField } from './component/ValveComponentPropertiesPresenter.js';

function getPumpNpshMargin(component) {
    const npshRequeridoAtualM = component.npshRequeridoAtualM ?? component.npshRequeridoM ?? 0;
    return component.getMargemNpshAtualM?.() ?? (component.npshDisponivelM - npshRequeridoAtualM);
}

function getPumpNpshCondition(component) {
    return component.getCondicaoSucaoAtual?.() ?? 'Sem leitura';
}

function getThemeAwarePumpAlertColors(isDark, severity) {
    if (severity === 'danger') {
        return isDark
            ? { severity, border: '#e74c3c', background: '#2d1b1b', color: '#ff6b6b', bodyColor: '#f7d8d4' }
            : { severity, border: '#c0392b', background: '#fdeaea', color: '#922b21', bodyColor: '#34495e' };
    }
    if (severity === 'warning') {
        return isDark
            ? { severity, border: '#f39c12', background: '#2d2418', color: '#f0b36b', bodyColor: '#f6dfbd' }
            : { severity, border: '#e67e22', background: '#fff3e6', color: '#a84300', bodyColor: '#34495e' };
    }
    if (severity === 'caution') {
        return isDark
            ? { severity, border: '#f1c40f', background: '#2d2a18', color: '#f4d03f', bodyColor: '#f5eac2' }
            : { severity, border: '#f39c12', background: '#fff8e5', color: '#8a5a00', bodyColor: '#34495e' };
    }
    if (severity === 'success') {
        return isDark
            ? { severity, border: '#27ae60', background: '#1b2d1f', color: '#58d68d', bodyColor: '#d4f3df' }
            : { severity, border: '#27ae60', background: '#edf8f1', color: '#1e8449', bodyColor: '#34495e' };
    }

    return isDark
        ? { severity: 'neutral', border: '#7f8c8d', background: '#1a252f', color: '#95a5a6', bodyColor: '#d8e4ec' }
        : { severity: 'neutral', border: '#95a5a6', background: '#ecf0f1', color: '#34495e', bodyColor: '#34495e' };
}

function getPumpSuctionAlertState(condition) {
    const isDark = document.body.classList.contains('theme-dark');

    if (condition === 'Sem líquido suficiente') {
        return {
            title: 'Sem líquido suficiente na sucção',
            message: 'A bomba está acionada, mas não recebeu fluido suficiente. Verifique o nível do tanque, o bocal de saída e as conexões a montante.',
            ...getThemeAwarePumpAlertColors(isDark, 'danger')
        };
    }
    if (condition === 'Cavitando') {
        return {
            title: 'Bomba cavitando',
            message: 'O NPSHa está abaixo do NPSHr e o desempenho já foi reduzido pelo solver. A bomba não deve conseguir sustentar essa vazão sem melhorar a sucção.',
            ...getThemeAwarePumpAlertColors(isDark, 'danger')
        };
    }
    if (condition === 'Risco de cavitação') {
        return {
            title: 'Risco de cavitação',
            message: 'O NPSHa está menor que o NPSHr. Aumente a pressão ou o nível na sucção, reduza perdas a montante ou diminua a vazão da bomba.',
            ...getThemeAwarePumpAlertColors(isDark, 'warning')
        };
    }
    if (condition === 'No limite') {
        return {
            title: 'Sucção no limite',
            message: 'A folga entre NPSHa e NPSHr está baixa. A bomba ainda opera, mas pequenas perdas ou queda de nível podem levar à cavitação.',
            ...getThemeAwarePumpAlertColors(isDark, 'caution')
        };
    }
    if (condition === 'Sem bombeamento') {
        return {
            title: 'Sem bombeamento',
            message: 'A bomba está sem acionamento efetivo. As condições de sucção serão avaliadas quando houver bombeamento.',
            ...getThemeAwarePumpAlertColors(isDark, 'neutral')
        };
    }
    return {
        title: 'Sucção com folga',
        message: 'A bomba possui líquido e margem positiva entre NPSHa e NPSHr nas condições atuais.',
        ...getThemeAwarePumpAlertColors(isDark, 'success')
    };
}

function updatePumpSuctionAlert(component) {
    const alertEl = byId('painel-alerta-succao-bomba');
    if (!alertEl) return;

    const condition = getPumpNpshCondition(component);
    const state = getPumpSuctionAlertState(condition);
    const margin = getPumpNpshMargin(component);
    const titleEl = byId('titulo-alerta-succao-bomba');
    const textEl = byId('texto-alerta-succao-bomba');
    const metricsEl = byId('metricas-alerta-succao-bomba');

    alertEl.classList.remove(
        'gaap-alert--danger',
        'gaap-alert--warning',
        'gaap-alert--caution',
        'gaap-alert--success',
        'gaap-alert--neutral'
    );
    alertEl.classList.add('gaap-alert', `gaap-alert--${state.severity}`);
    alertEl.dataset.alertSeverity = state.severity;
    alertEl.style.borderLeftColor = state.border;
    alertEl.style.borderColor = state.border;
    alertEl.style.background = state.background;
    if (titleEl) {
        titleEl.classList.add('gaap-alert__title');
        titleEl.textContent = state.title;
        titleEl.style.color = state.color;
    }
    if (textEl) {
        textEl.classList.add('gaap-alert__body');
        textEl.textContent = state.message;
        textEl.style.color = state.bodyColor;
    }
    if (metricsEl) {
        metricsEl.classList.add('gaap-alert__metrics');
        metricsEl.style.color = state.color;
        metricsEl.textContent = `NPSHa: ${formatMeasuredValue('length', component.npshDisponivelM, 2)} | NPSHr: ${formatMeasuredValue('length', component.npshRequeridoAtualM ?? component.npshRequeridoM, 2)} | Folga: ${formatMeasuredValue('length', margin, 2)}`;
    }
    
    const btnAjuste = byId('btn-ajustar-npshr-bomba');
    const feedbackAjuste = byId('texto-acao-alerta-npsh');
    if (btnAjuste) {
        // Bomba parada também tem NPSHa (estático), mas não há o que ajustar enquanto ela não bombeia.
        if (condition !== 'Sem bombeamento' && margin < 0 && component.npshDisponivelM > 0) {
            btnAjuste.style.display = 'inline-flex';
            const isDark = document.body.classList.contains('theme-dark');
            btnAjuste.style.borderColor = isDark ? '#e74c3c' : '#c0392b';
            btnAjuste.style.backgroundColor = isDark ? '#2d1b1b' : '#fff';
            btnAjuste.style.color = isDark ? '#ff6b6b' : '#c0392b';
        } else {
            btnAjuste.style.display = 'none';
        }
    }
    if (feedbackAjuste && margin >= 0) {
        feedbackAjuste.hidden = true;
    }
}

function updateConnectionValues(engine, connection) {
    if (!connection) return;

    const state = engine.getConnectionState(connection);
    const source = engine.getComponentById(connection.sourceId);
    const pressureProfile = resolvePipePressureProfile({ state, source });
    const fluid = state.fluid || engine.hydraulicContext?.getConnectionFluid?.(connection);
    setFieldValue('disp-pipe-flow', state.flowLps, 'flow', 2);
    setFieldValue('disp-pipe-target-flow', state.targetFlowLps, 'flow', 2);
    setValue('disp-pipe-velocity', state.velocityMps.toFixed(2));
    setValue('disp-pipe-reynolds', Math.round(state.reynolds));
    setValue('disp-pipe-friction', state.frictionFactor.toFixed(4));
    setValue('disp-pipe-regime', translateLiteral(state.regime));
    setValue('disp-pipe-fluid', fluid?.nome || '-');
    setFieldValue('disp-pipe-fluid-temp', fluid?.temperatura ?? 25, 'temperature', 2);
    setValue('disp-pipe-fluid-density', fluid?.densidade ? fluid.densidade.toFixed(1) : '0.0');
    setValue('disp-pipe-fluid-viscosity', fluid?.viscosidadeDinamicaPaS ? fluid.viscosidadeDinamicaPaS.toFixed(5) : '0.00000');
    setFieldValue('disp-pipe-deltap', pressureProfile.pressureDropBar, 'pressureDiff', 3);
    setFieldValue('disp-pipe-length', state.lengthM, 'length', 2);
    setFieldValue('disp-pipe-elevation', engine.getConnectionGeometry?.(connection)?.headGainM || 0, 'length', 2);
    const idealPipeNotice = byId('pipe-ideal-notice');
    if (idealPipeNotice) idealPipeNotice.hidden = !isIdealPipe(connection);
    setValue('disp-pipe-residence-time', formatResidenceTime(calculateConnectionResidenceTimeS(
        connection,
        { lengthM: state.lengthM },
        state.flowLps
    )));
    setValue('disp-pipe-response', state.responseTimeS.toFixed(2));

    const suggestedDiameterM = getSuggestedDiameterForConnection(connection, state);
    const designFlowInput = byId('input-pipe-design-flow');
    if (designFlowInput && !isActive(designFlowInput)) {
        setFieldValue('input-pipe-design-flow', connection.designFlowLps || 0, 'flow', 4);
    }
    setFieldValue('disp-pipe-suggested-diameter', suggestedDiameterM, 'length', 4);
    const useCurrentButton = byId('btn-use-current-design-flow');
    if (useCurrentButton) useCurrentButton.disabled = getCurrentDesignFlowCandidateLps(connection, state) <= 0;
    const applySuggestedButton = byId('btn-apply-pipe-suggested-diameter');
    if (applySuggestedButton) applySuggestedButton.disabled = suggestedDiameterM <= 0;
}

function updateTankValues(component) {
    const volumeInput = byId('input-volume-tanque');
    if (volumeInput && !isActive(volumeInput)) {
        volumeInput.value = formatUnitValue('volume', component.volumeAtual, 2);
    }

    setFieldValue('disp-pressao-tanque', component.pressaoFundoBar, 'pressure', 2);
    setFieldValue('disp-nível-tanque', component.getAlturaLiquidoM(), 'length', 2);
    setFieldValue('disp-qin-tanque', component.lastQin, 'flow', 2);
    setFieldValue('disp-qout-tanque', component.lastQout, 'flow', 2);
    setFieldValue('disp-transbordo-tanque', component.vazaoTransbordoLps || 0, 'flow', 2);
    setFieldValue('disp-alivio-tanque', component.vazaoAlivioLps || 0, 'flow', 2);
    setValue('disp-tempo-residencia-tanque', formatResidenceTime(calculateTankResidenceTimeS(component).timeS));
    const fluid = component.getFluidoConteudo?.() || component.fluidoConteudo;
    setValue('disp-tank-fluid', fluid?.nome || '-');
    setFieldValue('disp-tank-fluid-temp', fluid?.temperatura ?? 25, 'temperature', 2);
    setValue('disp-tank-fluid-density', fluid?.densidade ? fluid.densidade.toFixed(1) : '0.0');
    updateTankControlAvailabilityUI(component);
}

function getValveSizingAlertState(diagnostico) {
    const isDark = document.body.classList.contains('theme-dark');
    const severity = diagnostico?.status === 'undersized' ? 'danger' : 'warning';

    if (diagnostico?.status === 'undersized') {
        return isDark
            ? {
                severity,
                title: 'Válvula restritiva',
                message: 'A válvula manual está muito aberta e ainda consome uma parcela alta da pressão disponível. Aumente o Cv ou reduza K manual para liberar a passagem sem mascarar a perda nos canos.',
                border: '#e74c3c',
                background: '#2d1b1b',
                color: '#ff6b6b',
                bodyColor: '#f7d8d4'
            }
            : {
                severity,
                title: 'Válvula restritiva',
                message: 'A válvula manual está muito aberta e ainda consome uma parcela alta da pressão disponível. Aumente o Cv ou reduza K manual para liberar a passagem sem mascarar a perda nos canos.',
                border: '#c0392b',
                background: '#fdeaea',
                color: '#922b21',
                bodyColor: '#34495e'
            };
    }

    return isDark
        ? {
            severity,
            title: 'Válvula no limite',
            message: 'A queda de pressão na válvula manual já é relevante para a abertura atual. O sistema ainda opera, mas vale revisar Cv, K ou o perfil se ela não deveria limitar a rede.',
            border: '#f39c12',
            background: '#2d2418',
            color: '#f0b36b',
            bodyColor: '#f6dfbd'
        }
        : {
            severity,
            title: 'Válvula no limite',
            message: 'A queda de pressão na válvula manual já é relevante para a abertura atual. O sistema ainda opera, mas vale revisar Cv, K ou o perfil se ela não deveria limitar a rede.',
            border: '#e67e22',
            background: '#fff3e6',
            color: '#a84300',
            bodyColor: '#34495e'
        };
}

function updateValveSizingAlert(component, blockedBySetpoint) {
    const alertEl = byId('painel-alerta-dimensionamento-valvula');
    if (!alertEl) return;

    const diagnostico = component.getDiagnosticoDimensionamento?.();
    if (!diagnostico?.ativo) {
        alertEl.style.display = 'none';
        return;
    }

    const state = getValveSizingAlertState(diagnostico);
    const titleEl = byId('titulo-alerta-dimensionamento-valvula');
    const textEl = byId('texto-alerta-dimensionamento-valvula');
    const metricsEl = byId('metricas-alerta-dimensionamento-valvula');
    const actionButton = byId('btn-ajustar-dimensionamento-valvula');

    alertEl.style.display = 'block';
    alertEl.classList.remove('gaap-alert--danger', 'gaap-alert--warning', 'gaap-alert--caution', 'gaap-alert--success', 'gaap-alert--neutral');
    alertEl.classList.add('gaap-alert', `gaap-alert--${state.severity}`);
    alertEl.dataset.alertSeverity = state.severity;
    alertEl.style.borderLeftColor = state.border;
    alertEl.style.borderColor = state.border;
    alertEl.style.background = state.background;

    if (titleEl) {
        titleEl.textContent = state.title;
        titleEl.style.color = state.color;
    }
    if (textEl) {
        textEl.textContent = state.message;
        textEl.style.color = state.bodyColor;
    }
    if (metricsEl) {
        metricsEl.style.color = state.color;
        metricsEl.textContent = [
            `ΔP: ${formatMeasuredValue('pressureDiff', diagnostico.quedaPressaoBar, 2)}`,
            `Abertura: ${diagnostico.aberturaPercent.toFixed(1)}%`,
            `Cv: ${diagnostico.cvAtual.toFixed(1)} -> ${diagnostico.cvSugerido.toFixed(1)}`,
            `K: ${diagnostico.perdaLocalKAtual.toFixed(3)} -> ${diagnostico.perdaLocalKSugerida.toFixed(3)}`
        ].join(' | ');
    }
    if (actionButton) actionButton.disabled = blockedBySetpoint || !diagnostico.aplicavel;
}

function updateValveValues(engine, component, { monitorController } = {}) {
    const abEl = byId('input-abertura');
    const numInput = byId('val-abertura');
    const cvInput = byId('input-cv');
    const unidadeCoeficienteInput = byId('input-unidade-coeficiente-valvula');
    const coeficienteLabel = byId('label-coeficiente-valvula');
    const perdaInput = byId('input-perda-k');
    const perdaEstrangulamentoInput = byId('input-perda-estrangulamento-valvula');
    const perfilInput = byId('input-perfil-valvula');
    const caracteristicaInput = byId('input-caracteristica-valvula');
    const rangeabilidadeInput = byId('input-rangeabilidade-valvula');
    const cursoInput = byId('input-curso-valvula');
    const bloqueadaPorSetpoint = engine.isValvulaBloqueadaPorSetpoint?.(component) === true
        || component.estaControladaPorSetpoint?.() === true;
    const perfilAtual = component.perfilCaracteristica ?? 'custom';
    const bloqueioParametros = bloqueadaPorSetpoint || perfilAtual !== 'custom';

    [abEl, numInput]
        .forEach((input) => {
            if (input) input.disabled = bloqueadaPorSetpoint;
        });
    if (perfilInput) perfilInput.disabled = false;
    [cvInput, perdaInput, perdaEstrangulamentoInput, caracteristicaInput, rangeabilidadeInput, cursoInput]
        .forEach((input) => {
            if (input) input.disabled = bloqueioParametros;
        });
    if (unidadeCoeficienteInput) unidadeCoeficienteInput.disabled = false;
    syncValveCharacteristicTableField(component, bloqueioParametros);

    if (abEl && !isActive(numInput) && !isActive(abEl)) {
        abEl.value = displayPercent(component.grauAbertura);
        if (numInput) numInput.value = displayPercent(component.grauAbertura);
    }
    if (perfilInput && !isActive(perfilInput)) perfilInput.value = perfilAtual;
    if (caracteristicaInput && !isActive(caracteristicaInput)) caracteristicaInput.value = component.tipoCaracteristica;
    const unidadeCoeficiente = component.getUnidadeCoeficienteVazao?.() === VALVE_FLOW_COEFFICIENT_UNITS.KV
        ? VALVE_FLOW_COEFFICIENT_UNITS.KV
        : VALVE_FLOW_COEFFICIENT_UNITS.CV;
    const unidadeLabel = unidadeCoeficiente === VALVE_FLOW_COEFFICIENT_UNITS.KV ? 'Kv' : 'Cv';
    if (unidadeCoeficienteInput && !isActive(unidadeCoeficienteInput)) unidadeCoeficienteInput.value = unidadeCoeficiente;
    if (cvInput && !isActive(cvInput)) {
        cvInput.value = (component.getCoeficienteVazaoNaUnidade?.(unidadeCoeficiente) ?? component.cv).toFixed(2);
        cvInput.max = (component.getCoeficienteVazaoMaximoNaUnidade?.(unidadeCoeficiente) ?? 800).toFixed(2);
    }
    if (coeficienteLabel) coeficienteLabel.textContent = `Coeficiente de vazão (${unidadeLabel})`;
    if (perdaInput && !isActive(perdaInput)) perdaInput.value = component.perdaLocalK.toFixed(3);
    if (perdaEstrangulamentoInput && !isActive(perdaEstrangulamentoInput)) {
        perdaEstrangulamentoInput.checked = component.considerarPerdaEstrangulamento === true;
    }
    if (rangeabilidadeInput && !isActive(rangeabilidadeInput)) rangeabilidadeInput.value = component.rangeabilidade;
    if (cursoInput && !isActive(cursoInput)) cursoInput.value = component.tempoCursoSegundos;
    setValue('disp-abertura-efetiva-valvula', component.aberturaEfetiva.toFixed(1));
    setFieldValue('disp-vazao-valvula', component.fluxoReal, 'flow', 2);
    setFieldValue('disp-deltap-valvula', component.deltaPAtualBar, 'pressureDiff', 2);
    updateValveSizingAlert(component, bloqueadaPorSetpoint);
    monitorController?.refreshValve(component);
}

function updatePumpValues(component, { monitorController } = {}) {
    const acEl = byId('input-acionamento');
    const numInput = byId('val-acionamento');
    if (acEl && !isActive(numInput) && !isActive(acEl)) {
        acEl.value = displayPercent(component.grauAcionamento);
        if (numInput) numInput.value = displayPercent(component.grauAcionamento);
    }
    setValue('disp-acionamento-real-bomba', component.acionamentoEfetivo.toFixed(1));
    setFieldValue('disp-vazao-bomba', component.fluxoReal, 'flow', 2);
    setValue('disp-potencia-hidraulica-bomba', formatPumpPowerKw(component.getPotenciaHidraulicaKw?.()));
    setValue('disp-potencia-eixo-bomba', formatPumpPowerKw(component.getPotenciaEixoKw?.()));
    setFieldValue('disp-carga-bomba', component.cargaGeradaBar, 'pressureDiff', 2);
    setFieldValue('disp-succao-bomba', component.pressaoSucaoAtualBar, 'pressure', 2);
    setFieldValue('disp-descarga-bomba', component.pressaoDescargaAtualBar, 'pressure', 2);
    setValue('disp-cavitacao-bomba', `${(component.fatorCavitacaoAtual * 100).toFixed(0)}%`);
    setFieldValue('disp-npsha-bomba', component.npshDisponivelM, 'length', 2);
    setFieldValue('disp-margem-npsh-bomba', getPumpNpshMargin(component), 'length', 2);
    updatePumpSuctionAlert(component);
    setValue('disp-eficiencia-bomba', `${(component.eficienciaAtual * 100).toFixed(0)}%`);
    setValue('disp-aquecimento-bomba', formatPumpLossHeating(component));
    monitorController?.refreshPump(component);
}

function updateHeatExchangerValues(component, engine = null, { monitorController } = {}) {
    const inputTempServico = byId('input-hx-service-temp');
    const painelAlerta = byId('painel-alerta-duas-correntes-hx');
    const textoAviso = byId('texto-aviso-temp-servico-hx');
    const duasCorrentes = component.temDuasCorrentesConectadas?.(engine) === true;

    if (inputTempServico && !isActive(inputTempServico)) {
        inputTempServico.disabled = duasCorrentes;
    }
    if (painelAlerta) {
        painelAlerta.style.display = duasCorrentes ? 'block' : 'none';
    }
    if (textoAviso) {
        textoAviso.style.display = duasCorrentes ? 'block' : 'none';
    }
    const painelEbulicao = byId('painel-alerta-ebulicao-hx');
    if (painelEbulicao) {
        painelEbulicao.style.display = component.temRiscoEbulicao?.() === true ? 'block' : 'none';
    }

    setValue('disp-hx-duty', `${(component.cargaTermicaW / 1000).toFixed(2)} kW`);
    setValue('disp-hx-max-duty', `${((component.cargaTermicaMaximaW || 0) / 1000).toFixed(2)} kW`);
    setValue('disp-hx-effectiveness', `${(component.efetividadeAtual * 100).toFixed(1)}%`);
    setValue('disp-hx-lmtd', formatMeasuredValue('temperatureDiff', component.lmtdC || 0, 2));
    setValue('disp-hx-pinch', formatMeasuredValue('temperatureDiff', component.pinchPointMinDeltaTC || 0, 2));
    setValue('disp-hx-ft', `${(component.fatorCorrecaoLmtd || 1.0).toFixed(2)}`);
    setValue('disp-hx-flow-mode', translateLiteral(component.getModoEscoamento?.(engine) === 'paralelo' ? 'Corrente Paralela (Co-corrente)' : 'Contracorrente'));

    const currentMode = component.tipoPerfilGrafico || 'position';
    syncCustomSelectValue(
        'input-hx-chart-mode',
        currentMode,
        currentMode === 'thermal' ? translateLiteral('Perfil Térmico (T × Q)') : translateLiteral('Perfil Espacial (T × Comprimento)')
    );

    // Corrente 1
    setFieldValue('disp-hx-flow', component.vazao1Lps ?? component.fluxoReal, 'flow', 2);
    setFieldValue('disp-hx-temp-in', component.temperaturaEntradaC, 'temperature', 2);
    setFieldValue('disp-hx-temp-out', component.temperaturaSaidaC, 'temperature', 2);
    setFieldValue('disp-hx-delta-t', component.deltaTemperaturaC || 0, 'temperatureDiff', 2);
    setFieldValue('disp-hx-deltap', component.deltaPAtualBar, 'pressureDiff', 2);

    // Corrente 2
    setFieldValue('disp-hx-flow-2', component.vazao2Lps ?? 0, 'flow', 2);
    setFieldValue('disp-hx-temp-in-2', component.temperaturaEntrada2C ?? component.temperaturaServicoC, 'temperature', 2);
    setFieldValue('disp-hx-temp-out-2', component.temperaturaSaida2C ?? component.temperaturaServicoC, 'temperature', 2);
    setFieldValue('disp-hx-delta-t-2', component.deltaTemperatura2C || 0, 'temperatureDiff', 2);
    setFieldValue('disp-hx-deltap-2', component.deltaP2AtualBar ?? 0, 'pressureDiff', 2);

    monitorController?.refreshHeatExchanger(component);
}

export function updatePropertyPanelValues({
    engine,
    component,
    connection,
    monitorController
}) {
    updateConnectionValues(engine, connection);

    if (component instanceof FonteLogica) {
        setFieldValue('disp-vazao-fonte', component.fluxoReal, 'flow', 2);
    }

    if (component instanceof DrenoLogico) {
        const pressureProfile = resolveSinkPressureProfile({ engine, sink: component });
        const drenoFluid = component.getFluidoEntradaMisturado?.(engine.fluidoOperante);
        setFieldValue('disp-vazao-dreno', component.vazaoRecebidaLps, 'flow', 2);
        const monitorando = component.pressaoMonitorada === true;
        setValue('disp-modo-pressao-dreno', translateLiteral(monitorando ? 'Calculada (monitor)' : 'Imposta'));
        setFieldValue('disp-pressao-final-dreno', pressureProfile.finalNetworkPressureBar, 'pressure', 2);
        setFieldValue('disp-deltap-entrada-dreno', pressureProfile.entryPressureDropBar, 'pressureDiff', 2);
        setValue('disp-dreno-fluid', drenoFluid?.nome || '-');
        setFieldValue('disp-dreno-fluid-temp', drenoFluid?.temperatura ?? 25, 'temperature', 2);
    }

    if (component instanceof TanqueLogico) {
        updateTankValues(component);
    }

    if (component instanceof ValvulaLogica) {
        updateValveValues(engine, component, { monitorController });
    }

    if (component instanceof BombaLogica) {
        updatePumpValues(component, { monitorController });
    }

    if (component instanceof TrocadorCalorLogico) {
        updateHeatExchangerValues(component, engine, { monitorController });
    }

    if (typeof document !== 'undefined') {
        localizeElement(document.getElementById('prop-content'));
    }
}

import {
    COMPONENT_EVENTS,
    InputValidator,
    TOOLTIP,
    baseFromDisplay,
    bindCustomSelect,
    displayEditableUnitValue,
    displayStep,
    displayUnitValue,
    getPresentationEngine,
    hintAttr,
    makeLabel,
    makeUnitLabel,
    renderCustomSelectHtml,
    renderPropertyTabs,
    setValue,
    validateInputWithFeedback
} from '../PropertyPresenterShared.js';
import { bind, byId } from '../PropertyDomAdapter.js';
import { translateLiteral } from '../../i18n/LanguageManager.js';
import { formatMeasuredValue } from '../PropertyValueFormatters.js';

function resolvePresentationEngine() {
    try {
        return getPresentationEngine();
    } catch {
        return null;
    }
}

function thermalPowerText(valueW) {
    const value = Number(valueW);
    if (!Number.isFinite(value)) return '0.00 kW';
    return `${(value / 1000).toFixed(2)} kW`;
}

function refreshNetworkAfterThermalChange() {
    const engine = resolvePresentationEngine();
    if (!engine) return;
    engine.clearConnectionDynamics?.();
    if (!engine.isRunning) engine.resetHydraulicState?.();
    engine.updatePipesVisual?.();
}

function getThemeAwareHeatExchangerAlertColors(isDark) {
    return isDark
        ? { severity: 'warning', border: '#f39c12', background: '#2d2418', color: '#f0b36b', bodyColor: '#f6dfbd' }
        : { severity: 'warning', border: '#e67e22', background: '#fff3e6', color: '#a84300', bodyColor: '#34495e' };
}

function renderHeatExchangerDualStreamAlert(duasCorrentesConectadas) {
    const isDark = typeof document !== 'undefined' && document.body?.classList?.contains('theme-dark');
    const colors = getThemeAwareHeatExchangerAlertColors(isDark);
    const display = duasCorrentesConectadas ? 'block' : 'none';

    return `
        <div id="painel-alerta-duas-correntes-hx" class="prop-group gaap-alert gaap-alert--warning" data-alert-severity="warning" style="display:${display}; border-left:4px solid ${colors.border}; border-color:${colors.border}; background:${colors.background}; padding:10px 12px; margin-bottom:12px;">
            <h4 id="titulo-alerta-duas-correntes-hx" class="gaap-alert__title" style="margin:0 0 6px; color:${colors.color}; font-size:13px;">${translateLiteral('Duas Correntes Conectadas')}</h4>
            <p id="texto-alerta-duas-correntes-hx" class="gaap-alert__body" style="margin:0; font-size:11px; line-height:1.45; color:${colors.bodyColor};">${translateLiteral('O trocador opera com troca térmica acoplada entre as Correntes 1 e 2. A temperatura de serviço fixa está desabilitada pois a temperatura da Corrente 2 governa o processo.')}</p>
        </div>
    `;
}

function renderHeatExchangerBoilingAlert(riscoEbulicao) {
    const isDark = typeof document !== 'undefined' && document.body?.classList?.contains('theme-dark');
    const colors = getThemeAwareHeatExchangerAlertColors(isDark);
    const display = riscoEbulicao ? 'block' : 'none';

    return `
        <div id="painel-alerta-ebulicao-hx" class="prop-group gaap-alert gaap-alert--warning" data-alert-severity="warning" style="display:${display}; border-left:4px solid ${colors.border}; border-color:${colors.border}; background:${colors.background}; padding:10px 12px; margin-bottom:12px;">
            <h4 class="gaap-alert__title" style="margin:0 0 6px; color:${colors.color}; font-size:13px;">${translateLiteral('Risco de ebulição na saída')}</h4>
            <p class="gaap-alert__body" style="margin:0; font-size:11px; line-height:1.45; color:${colors.bodyColor};">${translateLiteral('A pressão de vapor do fluido na temperatura de saída atinge a pressão absoluta local. O simulador trata o escoamento como líquido monofásico; em uma planta real haveria vaporização (flashing).')}</p>
        </div>
    `;
}

export const HEAT_EXCHANGER_PROPERTIES_PRESENTER = {
    render: (comp) => {
        const engine = resolvePresentationEngine();
        const diagnostico = comp.getDiagnosticoOperacao?.(engine) ?? {
            duasCorrentesConectadas: comp.temDuasCorrentesConectadas?.(engine) === true
        };
        const duasCorrentesConectadas = diagnostico.duasCorrentesConectadas === true;
        const bloqueioServicoAttr = duasCorrentesConectadas ? 'disabled' : '';
        const isDark = typeof document !== 'undefined' && document.body?.classList?.contains('theme-dark');
        const inlineAvisoCor = isDark ? '#ffd08a' : '#c0392b';
        const serviceTempTooltip = duasCorrentesConectadas
            ? (TOOLTIP.heatExchangerServiceTemperatureDisabled || TOOLTIP.heatExchangerServiceTemperature)
            : TOOLTIP.heatExchangerServiceTemperature;

        const basicContent = `
            ${renderHeatExchangerDualStreamAlert(duasCorrentesConectadas)}
            ${renderHeatExchangerBoilingAlert(comp.temRiscoEbulicao?.() === true)}
            <div style="font-weight: bold; margin-bottom: 8px; color: ${isDark ? '#d8e4ec' : '#2c3e50'}; border-bottom: 1px solid ${isDark ? '#2d3748' : '#e2e8f0'}; padding-bottom: 4px;">${translateLiteral('Troca Térmica Global')}</div>
            <div class="prop-group">
                ${makeLabel('Modo do gráfico', 'Define a exibição do perfil térmico no monitor: Espacial (T vs Comprimento) ou Térmico (T vs Q).')}
                ${renderCustomSelectHtml({
                    id: 'input-hx-chart-mode',
                    value: comp.tipoPerfilGrafico || 'position',
                    title: translateLiteral('Define a exibição do perfil térmico no monitor: Espacial (T vs Comprimento) ou Térmico (T vs Q).'),
                    options: [
                        { value: 'position', label: translateLiteral('Perfil Espacial (T × Comprimento)') },
                        { value: 'thermal', label: translateLiteral('Perfil Térmico (T × Q)') }
                    ]
                })}
            </div>
            <div class="prop-group" id="grp-hx-service-temp">
                ${makeUnitLabel('Temperatura de serviço', 'temperature', serviceTempTooltip)}
                <input type="number" id="input-hx-service-temp" ${hintAttr(serviceTempTooltip)} value="${displayEditableUnitValue('temperature', comp.temperaturaServicoC, 2)}" step="${displayStep('temperature', 1)}" min="${displayEditableUnitValue('temperature', -20, 2)}" max="${displayEditableUnitValue('temperature', 250, 2)}" ${bloqueioServicoAttr}>
                <p id="texto-aviso-temp-servico-hx" style="margin:6px 0 0; font-size:11px; line-height:1.45; color:${inlineAvisoCor}; display:${duasCorrentesConectadas ? 'block' : 'none'};">${translateLiteral('Desabilitada: a Corrente 2 está conectada e governa a temperatura de troca.')}</p>
            </div>
            <div class="prop-group">
                ${makeLabel('Área de troca (m²)', 'Área superficial total de transferência de calor.')}
                <input type="number" id="input-hx-area" value="${(comp.areaM2 || 1.0).toFixed(2)}" step="0.1" min="0.01" max="10000">
            </div>
            <div class="prop-group">
                ${makeLabel('Coeficiente global U (W/m²·K)', 'Coeficiente global de transferência de calor U.')}
                <input type="number" id="input-hx-u" value="${(comp.uWPorM2K || 2500).toFixed(1)}" step="50" min="0" max="50000">
            </div>
            <div class="prop-group">
                ${makeLabel('Coeficiente global UA (W/K)', TOOLTIP.heatExchangerUA)}
                <input type="number" id="input-hx-ua" ${hintAttr(TOOLTIP.heatExchangerUA)} value="${comp.uaWPorK}" step="100" min="0" max="100000">
            </div>
            <div class="prop-group">
                ${makeLabel('Calor Trocado', TOOLTIP.heatExchangerDuty)}
                <input type="text" id="disp-hx-duty" ${hintAttr(TOOLTIP.heatExchangerDuty)} value="${thermalPowerText(comp.cargaTermicaW)}" disabled>
            </div>
            <div class="prop-group">
                ${makeLabel('Calor Trocado máximo', 'Troca térmica teórica máxima admissível pela Segunda Lei da Termodinâmica.')}
                <input type="text" id="disp-hx-max-duty" value="${thermalPowerText(comp.cargaTermicaMaximaW)}" disabled>
            </div>
            <div class="prop-group">
                ${makeLabel('Efetividade atual', TOOLTIP.heatExchangerEffectiveness)}
                <input type="text" id="disp-hx-effectiveness" ${hintAttr(TOOLTIP.heatExchangerEffectiveness)} value="${(comp.efetividadeAtual * 100).toFixed(1)}%" disabled>
            </div>
            <div class="prop-group">
                ${makeLabel('Direção do Fluxo')}
                <input type="text" id="disp-hx-flow-mode" value="${comp.getModoEscoamento?.(engine) === 'paralelo' ? translateLiteral('Corrente Paralela (Co-corrente)') : translateLiteral('Contracorrente')}" disabled>
            </div>

            <div style="font-weight: bold; margin: 12px 0 8px 0; color: ${isDark ? '#5dade2' : '#2980b9'}; border-bottom: 1px solid ${isDark ? '#2d3748' : '#e2e8f0'}; padding-bottom: 4px;">${translateLiteral('Corrente 1 (Processo - in1 / out1)')}</div>
            <div class="prop-group">
                ${makeUnitLabel('Vazão Corrente 1', 'flow', TOOLTIP.heatExchangerFlow)}
                <input type="text" id="disp-hx-flow" ${hintAttr(TOOLTIP.heatExchangerFlow)} value="${displayUnitValue('flow', comp.vazao1Lps ?? comp.fluxoReal, 2)}" disabled>
            </div>
            <div class="prop-group">
                ${makeUnitLabel('Temperatura de entrada 1', 'temperature', TOOLTIP.heatExchangerInletTemperature1 || TOOLTIP.heatExchangerInletTemperature)}
                <input type="text" id="disp-hx-temp-in" ${hintAttr(TOOLTIP.heatExchangerInletTemperature1 || TOOLTIP.heatExchangerInletTemperature)} value="${displayUnitValue('temperature', comp.temperaturaEntradaC, 2)}" disabled>
            </div>
            <div class="prop-group">
                ${makeUnitLabel('Temperatura de saída 1', 'temperature', TOOLTIP.heatExchangerOutletTemperature1 || TOOLTIP.heatExchangerOutletTemperature)}
                <input type="text" id="disp-hx-temp-out" ${hintAttr(TOOLTIP.heatExchangerOutletTemperature1 || TOOLTIP.heatExchangerOutletTemperature)} value="${displayUnitValue('temperature', comp.temperaturaSaidaC, 2)}" disabled>
            </div>
            <div class="prop-group">
                ${makeUnitLabel('Delta T Corrente 1', 'temperatureDiff', TOOLTIP.heatExchangerDeltaT)}
                <input type="text" id="disp-hx-delta-t" ${hintAttr(TOOLTIP.heatExchangerDeltaT)} value="${displayUnitValue('temperatureDiff', comp.deltaTemperaturaC || 0, 2)}" disabled>
            </div>
            <div class="prop-group">
                ${makeUnitLabel('Queda de pressão 1', 'pressureDiff', TOOLTIP.heatExchangerPressureDrop)}
                <input type="text" id="disp-hx-deltap" ${hintAttr(TOOLTIP.heatExchangerPressureDrop)} value="${displayUnitValue('pressureDiff', comp.deltaPAtualBar, 2)}" disabled>
            </div>

            <div style="font-weight: bold; margin: 12px 0 8px 0; color: ${isDark ? '#f39c12' : '#d35400'}; border-bottom: 1px solid ${isDark ? '#2d3748' : '#e2e8f0'}; padding-bottom: 4px;">${translateLiteral('Corrente 2 (Serviço - in2 / out2)')}</div>
            <div class="prop-group">
                ${makeUnitLabel('Vazão Corrente 2', 'flow', TOOLTIP.heatExchangerFlow2 || TOOLTIP.heatExchangerFlow)}
                <input type="text" id="disp-hx-flow-2" ${hintAttr(TOOLTIP.heatExchangerFlow2 || TOOLTIP.heatExchangerFlow)} value="${displayUnitValue('flow', comp.vazao2Lps ?? 0, 2)}" disabled>
            </div>
            <div class="prop-group">
                ${makeUnitLabel('Temperatura de entrada 2', 'temperature', TOOLTIP.heatExchangerInletTemperature2 || TOOLTIP.heatExchangerInletTemperature)}
                <input type="text" id="disp-hx-temp-in-2" ${hintAttr(TOOLTIP.heatExchangerInletTemperature2 || TOOLTIP.heatExchangerInletTemperature)} value="${displayUnitValue('temperature', comp.temperaturaEntrada2C ?? comp.temperaturaServicoC, 2)}" disabled>
            </div>
            <div class="prop-group">
                ${makeUnitLabel('Temperatura de saída 2', 'temperature', TOOLTIP.heatExchangerOutletTemperature2 || TOOLTIP.heatExchangerOutletTemperature)}
                <input type="text" id="disp-hx-temp-out-2" ${hintAttr(TOOLTIP.heatExchangerOutletTemperature2 || TOOLTIP.heatExchangerOutletTemperature)} value="${displayUnitValue('temperature', comp.temperaturaSaida2C ?? comp.temperaturaServicoC, 2)}" disabled>
            </div>
            <div class="prop-group">
                ${makeUnitLabel('Delta T Corrente 2', 'temperatureDiff', TOOLTIP.heatExchangerDeltaT2 || TOOLTIP.heatExchangerDeltaT)}
                <input type="text" id="disp-hx-delta-t-2" ${hintAttr(TOOLTIP.heatExchangerDeltaT2 || TOOLTIP.heatExchangerDeltaT)} value="${displayUnitValue('temperatureDiff', comp.deltaTemperatura2C || 0, 2)}" disabled>
            </div>
            <div class="prop-group">
                ${makeUnitLabel('Queda de pressão 2', 'pressureDiff', TOOLTIP.heatExchangerPressureDrop2 || TOOLTIP.heatExchangerPressureDrop)}
                <input type="text" id="disp-hx-deltap-2" ${hintAttr(TOOLTIP.heatExchangerPressureDrop2 || TOOLTIP.heatExchangerPressureDrop)} value="${displayUnitValue('pressureDiff', comp.deltaP2AtualBar ?? 0, 2)}" disabled>
            </div>
        `;

        const advancedContent = `
            <div style="font-weight: bold; margin-bottom: 8px; color: ${isDark ? '#d8e4ec' : '#2c3e50'}; border-bottom: 1px solid ${isDark ? '#2d3748' : '#e2e8f0'}; padding-bottom: 4px;">${translateLiteral('Análise Térmica Rigorosa')}</div>
            <div class="prop-group">
                ${makeLabel('MLDT (Média Logarítmica)', 'Diferença Média Logarítmica de Temperatura entre as correntes: força motriz térmica média ao longo do trocador.')}
                <input type="text" id="disp-hx-lmtd" value="${formatMeasuredValue('temperatureDiff', comp.lmtdC || 0, 2)}" disabled>
            </div>
            <div class="prop-group">
                ${makeLabel('Fator de correção FT', 'Fator FT de correção geométrica shell-and-tube aplicado ao LMTD em arranjos multipasse/misto.')}
                <input type="text" id="disp-hx-ft" value="${(comp.fatorCorrecaoLmtd || 1.0).toFixed(2)}" disabled>
            </div>
            <div class="prop-group">
                ${makeLabel('Diferença Mínima de Temperaturas', 'Menor diferença pontual de temperatura entre os dois fluidos ao longo do trocador (ponto de estrangulamento térmico).')}
                <input type="text" id="disp-hx-pinch" value="${formatMeasuredValue('temperatureDiff', comp.pinchPointMinDeltaTC || 0, 2)}" disabled>
            </div>
            <div style="font-weight: bold; margin: 12px 0 8px 0; color: ${isDark ? '#d8e4ec' : '#2c3e50'}; border-bottom: 1px solid ${isDark ? '#2d3748' : '#e2e8f0'}; padding-bottom: 4px;">${translateLiteral('Parâmetros Hidráulicos e de Limite')}</div>
            <div class="prop-group">
                ${makeLabel('Perda local K (corrente 1)', TOOLTIP.heatExchangerK)}
                <input type="number" id="input-hx-loss-k" ${hintAttr(TOOLTIP.heatExchangerK)} value="${comp.perdaLocalK}" step="0.1" min="0" max="100">
            </div>
            <div class="prop-group">
                ${makeLabel('Perda local K (corrente 2)', TOOLTIP.heatExchangerK2)}
                <input type="number" id="input-hx-loss-k2" ${hintAttr(TOOLTIP.heatExchangerK2)} value="${comp.perdaLocal2K ?? comp.perdaLocalK}" step="0.1" min="0" max="100">
            </div>
            <div class="prop-group">
                ${makeLabel('Fator de correção F da LMTD', TOOLTIP.heatExchangerFactorF)}
                <input type="number" id="input-hx-factor-f" ${hintAttr(TOOLTIP.heatExchangerFactorF)} value="${comp.getFatorF?.() ?? comp.fatorF ?? 1}" step="0.01" min="0.05" max="1">
            </div>
            <div class="prop-group">
                ${makeLabel('Efetividade máxima (%)', TOOLTIP.heatExchangerMaxEffectiveness)}
                <input type="number" id="input-hx-max-effectiveness" ${hintAttr(TOOLTIP.heatExchangerMaxEffectiveness)} value="${(comp.efetividadeMaxima * 100).toFixed(1)}" step="0.1" min="0" max="100">
            </div>
            <div class="prop-group">
                ${makeLabel('Volume interno por corrente (L)', TOOLTIP.heatExchangerHoldupVolume)}
                <input type="number" id="input-hx-holdup-volume" ${hintAttr(TOOLTIP.heatExchangerHoldupVolume)} value="${Number(comp.volumeInternoL ?? 0)}" step="0.1" min="0" max="10000">
            </div>
        `;

        return renderPropertyTabs({
            basicContent,
            advancedContent,
            advancedDescription: 'Parâmetros de análise térmica rigorosa (LMTD, fator FT, pinch point), limites de efetividade e perda de carga do trocador.'
        });
    },
    bind: (comp) => {
        const engine = resolvePresentationEngine();
        const inputTempServico = byId('input-hx-service-temp');
        const painelAlerta = byId('painel-alerta-duas-correntes-hx');
        const textoAviso = byId('texto-aviso-temp-servico-hx');

        const sincronizarBloqueioDuasCorrentes = () => {
            const duasCorrentes = comp.temDuasCorrentesConectadas?.(engine) === true;
            if (inputTempServico) {
                inputTempServico.disabled = duasCorrentes;
                const tooltip = duasCorrentes
                    ? (TOOLTIP.heatExchangerServiceTemperatureDisabled || TOOLTIP.heatExchangerServiceTemperature)
                    : TOOLTIP.heatExchangerServiceTemperature;
                inputTempServico.title = tooltip;
            }
            if (painelAlerta) {
                painelAlerta.style.display = duasCorrentes ? 'block' : 'none';
            }
            if (textoAviso) {
                textoAviso.style.display = duasCorrentes ? 'block' : 'none';
            }
        };

        bind('input-hx-service-temp', 'change', (event) => {
            const duasCorrentes = comp.temDuasCorrentesConectadas?.(engine) === true;
            if (duasCorrentes) {
                sincronizarBloqueioDuasCorrentes();
                setValue('input-hx-service-temp', displayEditableUnitValue('temperature', comp.temperaturaServicoC, 2));
                return;
            }
            validateInputWithFeedback(
                event.target,
                (value, name) => InputValidator.validateNumber(baseFromDisplay('temperature', value), -20, 250, name, 'temperature'),
                'Temperatura de serviço',
                (validated) => {
                    comp.setTemperaturaServico(validated, { engine });
                    refreshNetworkAfterThermalChange();
                    setValue('input-hx-service-temp', displayEditableUnitValue('temperature', comp.temperaturaServicoC, 2));
                }
            );
        });

        bindCustomSelect('input-hx-chart-mode');

        const handleChartModeChange = (event) => {
            const newMode = event.target.value;
            comp.setTipoPerfilGrafico(newMode);
            const engine = resolvePresentationEngine();
            if (engine?.monitorController) {
                engine.monitorController.refreshHeatExchanger?.(comp);
            }
        };
        bind('input-hx-chart-mode', 'change', handleChartModeChange);
        bind('input-hx-chart-mode', 'input', handleChartModeChange);

        bind('input-hx-area', 'change', (event) => {
            validateInputWithFeedback(
                event.target,
                (value, name) => InputValidator.validateNumber(value, 0.01, 10000, name),
                'Área de troca',
                (validated) => {
                    comp.setArea(validated);
                    setValue('input-hx-ua', comp.uaWPorK.toFixed(1));
                    setValue('input-hx-u', comp.uWPorM2K.toFixed(1));
                    refreshNetworkAfterThermalChange();
                }
            );
        });

        bind('input-hx-u', 'change', (event) => {
            validateInputWithFeedback(
                event.target,
                (value, name) => InputValidator.validateNumber(value, 0, 50000, name),
                'Coeficiente U',
                (validated) => {
                    comp.setU(validated);
                    setValue('input-hx-ua', comp.uaWPorK.toFixed(1));
                    refreshNetworkAfterThermalChange();
                }
            );
        });

        bind('input-hx-ua', 'change', (event) => {
            validateInputWithFeedback(
                event.target,
                (value, name) => InputValidator.validateNumber(value, 0, 100000, name),
                'Coeficiente UA',
                (validated) => {
                    comp.setUA(validated);
                    setValue('input-hx-u', comp.uWPorM2K.toFixed(1));
                    refreshNetworkAfterThermalChange();
                }
            );
        });

        bind('input-hx-loss-k', 'change', (event) => {
            validateInputWithFeedback(
                event.target,
                (value, name) => InputValidator.validateNumber(value, 0, 100, name),
                'Perda local',
                (validated) => {
                    comp.setPerdaLocal(validated);
                    refreshNetworkAfterThermalChange();
                }
            );
        });

        bind('input-hx-loss-k2', 'change', (event) => {
            validateInputWithFeedback(
                event.target,
                (value, name) => InputValidator.validateNumber(value, 0, 100, name),
                'Perda local',
                (validated) => {
                    comp.setPerdaLocal2(validated);
                    refreshNetworkAfterThermalChange();
                }
            );
        });

        bind('input-hx-factor-f', 'change', (event) => {
            validateInputWithFeedback(
                event.target,
                (value, name) => InputValidator.validateNumber(value, 0.05, 1, name),
                'Fator F',
                (validated) => {
                    setValue('input-hx-factor-f', comp.setFatorF(validated));
                    refreshNetworkAfterThermalChange();
                }
            );
        });

        bind('input-hx-max-effectiveness', 'change', (event) => {
            validateInputWithFeedback(
                event.target,
                (value, name) => InputValidator.validateNumber(value, 0, 100, name),
                'Efetividade máxima',
                (validated) => {
                    comp.setEfetividadeMaxima(validated);
                    refreshNetworkAfterThermalChange();
                    setValue('input-hx-max-effectiveness', (comp.efetividadeMaxima * 100).toFixed(1));
                }
            );
        });

        bind('input-hx-holdup-volume', 'change', (event) => {
            validateInputWithFeedback(
                event.target,
                (value, name) => InputValidator.validateNumber(value, 0, 10000, name),
                'Volume interno por corrente',
                (validated) => {
                    setValue('input-hx-holdup-volume', comp.setVolumeInterno(validated));
                }
            );
        });

        const unsubscribeComponent = comp.subscribe((dados) => {
            if (dados.tipo === COMPONENT_EVENTS.STATE) {
                sincronizarBloqueioDuasCorrentes();
            }
        });

        sincronizarBloqueioDuasCorrentes();
        return unsubscribeComponent;
    }
};

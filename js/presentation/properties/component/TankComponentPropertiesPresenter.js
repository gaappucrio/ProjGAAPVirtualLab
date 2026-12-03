import {
    COMPONENT_EVENTS,
    ComponentEventPayloads,
    InputValidator,
    TOOLTIP,
    baseFromDisplay,
    bind,
    bindCustomSelect,
    byId,
    displayBound,
    displayEditableUnitValue,
    displayStep,
    displayUnitValue,
    hintAttr,
    makeLabel,
    makeUnitLabel,
    notifyPanelRefresh,
    renderCustomSelectHtml,
    renderPropertyTabs,
    setValue,
    validateInputWithFeedback
} from '../PropertyPresenterShared.js';
import { translateLiteral } from '../../i18n/LanguageManager.js';
import { bindNozzleGeometryFields, renderNozzleGeometryFields } from './NozzleGeometryFields.js';
import { displayPercent, formatResidenceTime, parsePercentInput } from '../PropertyValueFormatters.js';
import { VALIDATION_LIMITS } from '../../validation/ValidationLimits.js';
import { calculateTankResidenceTimeS } from '../../../domain/services/ResidenceTime.js';
import { PRESSAO_ALIVIO_PADRAO_BAR } from '../../../domain/components/TanqueLogico.js';
import { DEFAULT_ATMOSPHERIC_PRESSURE_BAR } from '../../../domain/units/HydraulicUnits.js';

// Pré-carga mínima: zero absoluto (vácuo parcial é permitido).
const PRE_CARGA_MINIMA_BAR = -DEFAULT_ATMOSPHERIC_PRESSURE_BAR;

function getTankControlVisualState(active, available) {
    if (active) return 'active';
    return available ? 'ready' : 'blocked';
}

function syncTankControlVisualState(groupEl, state) {
    if (!groupEl) return;

    groupEl.dataset.controlState = state;
    groupEl.classList.toggle('is-active', state === 'active');
    groupEl.classList.toggle('is-ready', state === 'ready');
    groupEl.classList.toggle('is-blocked', state === 'blocked');
}

export const TANK_PROPERTIES_PRESENTER = {
    render: (comp) => {
        const diagnosticoControleNivel = comp.getDiagnosticoControleNivel?.() ?? {
            podeAtivar: true,
            motivoBloqueio: ''
        };
        const controleNivelDisponivel = diagnosticoControleNivel.podeAtivar !== false;
        const bloqueioControleAttr = controleNivelDisponivel ? '' : 'disabled';
        const isDark = document.body.classList.contains('theme-dark');
        const corBordaControle = comp.setpointAtivo 
            ? '#e74c3c' 
            : (controleNivelDisponivel 
                ? (isDark ? '#2d3d4b' : '#eee') 
                : '#f39c12');
        const fundoControle = comp.setpointAtivo 
            ? (isDark ? '#2d1b1b' : '#fdf5f4') 
            : (controleNivelDisponivel 
                ? (isDark ? '#1d2a35' : '#f9fbfb') 
                : (isDark ? '#2d2418' : '#fff8ee'));
        const textoStatusControle = controleNivelDisponivel
            ? translateLiteral('O controlador usa a válvula de saída para modular o escoamento e estabilizar o nível.')
            : translateLiteral(diagnosticoControleNivel.motivoBloqueio);
        const corStatusControle = controleNivelDisponivel 
            ? (isDark ? '#93a8b8' : '#5f6f7f') 
            : (isDark ? '#ff6b6b' : '#c0392b');
        const estadoVisualControle = getTankControlVisualState(comp.setpointAtivo, controleNivelDisponivel);
        const fluidoConteudo = comp.getFluidoConteudo?.() || comp.fluidoConteudo;
        const residence = calculateTankResidenceTimeS(comp);
        // Sintonia só com o controle atuando (no vaso passante o setpoint fica guardado, mas não atua).
        const mostrarSintoniaPid = comp.isControleNivelAtuante?.() ?? comp.setpointAtivo;
        const fechado = comp.tipoTanque === 'fechado';
        const psvAtiva = comp.pressaoAlivioBar !== null && comp.pressaoAlivioBar !== undefined && comp.pressaoAlivioBar !== '';

        const basicContent = `
            <div class="prop-group">
                ${makeUnitLabel('Capacidade total', 'volume', TOOLTIP.tankCapacity)}
                <input type="number" id="input-cap" ${hintAttr(TOOLTIP.tankCapacity)} value="${displayEditableUnitValue('volume', comp.capacidadeMaxima, 3)}" step="${displayStep('volume', 10)}" min="${displayBound('volume', VALIDATION_LIMITS.tankCapacityL.min)}" max="${displayBound('volume', VALIDATION_LIMITS.tankCapacityL.max)}">
            </div>
            <div class="prop-group">
                ${makeUnitLabel('Volume atual', 'volume', TOOLTIP.tankVolume)}
                <input type="number" id="input-volume-tanque" ${hintAttr(TOOLTIP.tankVolume)} value="${displayEditableUnitValue('volume', comp.volumeAtual, 3)}" step="${displayStep('volume', 10)}" min="${displayBound('volume', 0)}" max="${displayBound('volume', comp.capacidadeMaxima)}">
            </div>
            <div class="prop-group">
                ${makeUnitLabel('Altura útil', 'length', TOOLTIP.tankHeight)}
                <input type="number" id="input-altura-tanque" ${hintAttr(TOOLTIP.tankHeight)} value="${displayEditableUnitValue('length', comp.alturaUtilMetros, 3)}" step="${displayStep('length', 0.05)}" min="${displayBound('length', VALIDATION_LIMITS.tankHeightM.min)}" max="${displayBound('length', VALIDATION_LIMITS.tankHeightM.max)}">
            </div>
            <div class="prop-group">
                ${makeUnitLabel('Pressão no fundo', 'pressure', TOOLTIP.tankBottomPressure)}
                <input type="text" id="disp-pressao-tanque" ${hintAttr(TOOLTIP.tankBottomPressure)} value="${displayUnitValue('pressure', comp.pressaoFundoBar, 2)}" disabled>
            </div>
            <div class="prop-group">
                ${makeUnitLabel('Nível líquido', 'length', TOOLTIP.tankLiquidLevel)}
                <input type="text" id="disp-nível-tanque" ${hintAttr(TOOLTIP.tankLiquidLevel)} value="${displayUnitValue('length', comp.getAlturaLiquidoM(), 2)}" disabled>
            </div>
            <div class="prop-group">
                ${makeUnitLabel('Vazão de entrada', 'flow', TOOLTIP.tankInletFlow)}
                <input type="text" id="disp-qin-tanque" ${hintAttr(TOOLTIP.tankInletFlow)} value="${displayUnitValue('flow', comp.lastQin, 2)}" disabled>
            </div>
            <div class="prop-group">
                ${makeUnitLabel('Vazão de saída', 'flow', TOOLTIP.tankOutletFlow)}
                <input type="text" id="disp-qout-tanque" ${hintAttr(TOOLTIP.tankOutletFlow)} value="${displayUnitValue('flow', comp.lastQout, 2)}" disabled>
            </div>
            <div class="prop-group" id="grp-alivio-display-tanque" style="display:${fechado ? 'block' : 'none'};">
                ${makeUnitLabel('Vazão de alívio (PSV)', 'flow', TOOLTIP.tankReliefFlow)}
                <input type="text" id="disp-alivio-tanque" ${hintAttr(TOOLTIP.tankReliefFlow)} value="${displayUnitValue('flow', comp.vazaoAlivioLps || 0, 2)}" disabled>
            </div>
            <div class="prop-group">
                ${makeUnitLabel('Vazão de transbordo', 'flow', TOOLTIP.tankOverflow)}
                <input type="text" id="disp-transbordo-tanque" ${hintAttr(TOOLTIP.tankOverflow)} value="${displayUnitValue('flow', comp.vazaoTransbordoLps || 0, 2)}" disabled>
            </div>
            <div class="prop-group">
                ${makeLabel('Tempo de residência (s)', TOOLTIP.tankResidenceTime)}
                <input type="text" id="disp-tempo-residencia-tanque" ${hintAttr(TOOLTIP.tankResidenceTime)} value="${formatResidenceTime(residence.timeS)}" disabled>
            </div>
            <div class="prop-group">
                <label title="Fluido ou mistura atualmente armazenado no tanque.">Fluido no Tanque</label>
                <input type="text" id="disp-tank-fluid" title="Fluido ou mistura atualmente armazenado no tanque." value="${fluidoConteudo?.nome || '-'}" disabled>
            </div>
            <div class="prop-group">
                <label title="Densidade do fluido ou mistura armazenado no tanque.">Densidade do Fluido (kg/m³)</label>
                <input type="text" id="disp-tank-fluid-density" title="Densidade do fluido ou mistura armazenado no tanque." value="${(fluidoConteudo?.densidade || 0).toFixed(1)}" disabled>
            </div>
            <div class="prop-group">
                ${makeUnitLabel('Temperatura do Fluido', 'temperature', 'Temperatura do fluido ou mistura atualmente armazenado no tanque.')}
                <input type="text" id="disp-tank-fluid-temp" title="Temperatura do fluido ou mistura atualmente armazenado no tanque." value="${displayUnitValue('temperature', fluidoConteudo?.temperatura ?? 25, 2)}" disabled>
            </div>
            <div class="prop-group tank-control-panel is-${estadoVisualControle}" id="grp-sp-main" data-control-state="${estadoVisualControle}" style="border-color:${corBordaControle}; background:${fundoControle};${comp.isPassante?.() ? ' display:none;' : ''}">
                <label class="tank-control-title" ${hintAttr(TOOLTIP.tankPiController)} style="color:#c0392b; font-size:13px; text-transform:uppercase; letter-spacing:0.5px;">
                    Controlador de nível (PID)
                </label>
                <div style="display:flex; align-items:center; gap:8px; margin-bottom:10px;">
                    <input type="checkbox" id="input-sp-ativo" ${hintAttr(TOOLTIP.tankSpActive)} ${comp.setpointAtivo ? 'checked' : ''} ${bloqueioControleAttr} style="width:16px; height:16px; cursor:pointer;">
                    <span class="tank-control-switch-label" ${hintAttr(TOOLTIP.tankSpActive)} style="font-size:13px; font-weight:bold;">Ativar controle automático</span>
                </div>
                <p id="tank-sp-status-text" ${hintAttr(TOOLTIP.tankSpActive)} style="margin:0 0 10px; font-size:11px; color:${corStatusControle};">${textoStatusControle}</p>
                <label ${hintAttr(TOOLTIP.tankSetpoint)}>Ponto de ajuste
                    <span style="display:flex; align-items:center; gap:2px;">
                        <input type="number" id="val-sp" class="val-display-input" ${hintAttr(TOOLTIP.tankSetpoint)} value="${displayPercent(comp.setpoint)}" step="0.1" min="0" max="100">%
                    </span>
                </label>
                <input type="range" id="input-sp" min="0" max="100" step="0.1" value="${displayPercent(comp.setpoint)}" style="accent-color:#e74c3c;" ${hintAttr(TOOLTIP.tankSetpoint)}>
            </div>
        `;

        const advancedContent = `
            <div class="prop-group">
                ${makeLabel('Tipo de tanque', TOOLTIP.tankType)}
                ${renderCustomSelectHtml({
                    id: 'input-tipo-tanque',
                    value: comp.tipoTanque === 'fechado' ? 'fechado' : 'atmosferico',
                    title: TOOLTIP.tankType,
                    options: [
                        { value: 'atmosferico', label: translateLiteral('Aberto (atmosférico)') },
                        { value: 'fechado', label: translateLiteral('Fechado (colchão de gás)') }
                    ]
                })}
            </div>
            <p id="nota-passante-tanque" ${hintAttr(TOOLTIP.tankPassthroughNote)} style="display:${comp.isPassante?.() ? 'block' : 'none'}; margin:0 0 8px; font-size:11px; color:#e67e22;">${TOOLTIP.tankPassthroughNote}</p>
            <div class="prop-group" id="grp-precarga-tanque" style="display:${fechado ? 'block' : 'none'};">
                ${makeUnitLabel('Pré-carga do gás (vaso vazio)', 'pressure', TOOLTIP.tankPrecharge)}
                <input type="number" id="input-precarga-tanque" ${hintAttr(TOOLTIP.tankPrecharge)} value="${displayEditableUnitValue('pressure', comp.pressaoPreCargaBar, 3)}" step="${displayStep('pressure', 0.1)}" min="${displayBound('pressure', PRE_CARGA_MINIMA_BAR)}" max="${displayBound('pressure', 20)}">
            </div>
            <div id="grp-psv-tanque" style="display:${fechado ? 'block' : 'none'};">
            <div class="prop-group">
                <label ${hintAttr(TOOLTIP.tankRelief)} class="checkbox-label">
                    <input type="checkbox" id="input-psv-ativa-tanque" ${hintAttr(TOOLTIP.tankRelief)} ${psvAtiva ? 'checked' : ''}>
                    <span>Válvula de alívio (PSV)</span>
                </label>
            </div>
            <div class="prop-group">
                ${makeUnitLabel('Pressão de alívio (PSV)', 'pressure', TOOLTIP.tankRelief)}
                <input type="number" id="input-pressao-alivio-tanque" ${hintAttr(TOOLTIP.tankRelief)} value="${displayEditableUnitValue('pressure', psvAtiva ? comp.pressaoAlivioBar : PRESSAO_ALIVIO_PADRAO_BAR, 3)}" step="${displayStep('pressure', 0.1)}" min="${displayBound('pressure', 0)}" max="${displayBound('pressure', 100)}" ${psvAtiva ? '' : 'disabled'}>
            </div>
            </div>
            <div class="prop-group">
                ${makeUnitLabel('Elevação do bocal de entrada', 'length', TOOLTIP.tankInletHeight)}
                <input type="number" id="input-altura-entrada-tanque" ${hintAttr(TOOLTIP.tankInletHeight)} value="${displayEditableUnitValue('length', comp.alturaBocalEntradaM, 3)}" step="${displayStep('length', 0.01)}" min="${displayBound('length', 0)}" max="${displayBound('length', comp.alturaUtilMetros)}">
            </div>
            <div class="prop-group">
                ${makeUnitLabel('Elevação do bocal de saída', 'length', TOOLTIP.tankOutletHeight)}
                <input type="number" id="input-altura-saída-tanque" ${hintAttr(TOOLTIP.tankOutletHeight)} value="${displayEditableUnitValue('length', comp.alturaBocalSaidaM, 3)}" step="${displayStep('length', 0.01)}" min="${displayBound('length', 0)}" max="${displayBound('length', comp.alturaUtilMetros)}">
            </div>
            <div class="prop-group">
                ${makeLabel('Coeficiente de descarga (Cd)', TOOLTIP.tankCd)}
                <input type="number" id="input-cd-tanque" ${hintAttr(TOOLTIP.tankCd)} value="${comp.coeficienteSaida}" step="0.01" min="0.1" max="1" ${comp.considerarPerdasBocais === false ? 'disabled' : ''}>
            </div>
            <div class="prop-group">
                <label ${hintAttr(TOOLTIP.tankNozzleLosses)} class="checkbox-label">
                    <input type="checkbox" id="input-perdas-bocais-tanque" ${hintAttr(TOOLTIP.tankNozzleLosses)} ${comp.considerarPerdasBocais !== false ? 'checked' : ''}>
                    <span>Considerar perdas nos bocais</span>
                </label>
            </div>
            ${renderNozzleGeometryFields(comp, 'tanque')}
            <div class="prop-group">
                <label ${hintAttr(TOOLTIP.tankLiquidColumn)} class="checkbox-label">
                    <input type="checkbox" id="input-coluna-liquido-tanque" ${hintAttr(TOOLTIP.tankLiquidColumn)} ${comp.considerarColunaLiquido !== false ? 'checked' : ''}>
                    <span>Considerar coluna de líquido</span>
                </label>
            </div>
            <div class="prop-group" id="group-ctrl-params" style="display:${mostrarSintoniaPid ? 'block' : 'none'};">
                ${makeLabel('Ganho proporcional (Kp)', TOOLTIP.tankKp)}
                <input type="number" id="input-kp" ${hintAttr(TOOLTIP.tankKp)} value="${comp.kp}" step="0.1" min="0" max="20">
            </div>
            <div class="prop-group" id="group-ctrl-ki" style="display:${mostrarSintoniaPid ? 'block' : 'none'};">
                ${makeLabel('Ganho integral (Ki)', TOOLTIP.tankKi)}
                <input type="number" id="input-ki" ${hintAttr(TOOLTIP.tankKi)} value="${comp.ki}" step="0.1" min="0" max="10">
            </div>
            <div class="prop-group" id="group-ctrl-kd" style="display:${mostrarSintoniaPid ? 'block' : 'none'};">
                ${makeLabel('Ganho derivativo (Kd)', TOOLTIP.tankKd)}
                <input type="number" id="input-kd" ${hintAttr(TOOLTIP.tankKd)} value="${comp.kd}" step="0.1" min="0" max="20">
            </div>
        `;

        return renderPropertyTabs({
            basicContent,
            advancedContent,
            advancedDescription: 'Aqui ficam o tipo de tanque (aberto ou fechado, com pré-carga e válvula de alívio), os parâmetros de bocais e a sintonia do controlador PID. Eles refinam a dinâmica do tanque e costumam ser ajustados só em estudos mais detalhados. Desligar as perdas nos bocais e a coluna de líquido aproxima o tanque do vaso ideal dos simuladores estacionários, como o DWSIM.'
        });
    },
    bind: (comp) => {
        const diagnosticoControleNivel = () => comp.getDiagnosticoControleNivel?.() ?? {
            podeAtivar: true,
            motivoBloqueio: ''
        };
        const atualizarEstadoControleNivel = () => {
            const diagnostico = diagnosticoControleNivel();
            const grp = byId('grp-sp-main');
            const statusEl = byId('tank-sp-status-text');
            const spAtivoEl = byId('input-sp-ativo');
            const mostrarParametrosPid = (comp.isControleNivelAtuante?.() ?? comp.setpointAtivo) ? 'block' : 'none';
            const isDark = document.body.classList.contains('theme-dark');

            if (spAtivoEl) {
                spAtivoEl.disabled = !diagnostico.podeAtivar;
                spAtivoEl.checked = comp.setpointAtivo;
            }

            if (statusEl) {
                statusEl.textContent = diagnostico.podeAtivar
                    ? translateLiteral('O controlador usa a válvula de saída para modular o escoamento e estabilizar o nível.')
                    : translateLiteral(diagnostico.motivoBloqueio);
                statusEl.style.color = diagnostico.podeAtivar 
                    ? (isDark ? '#93a8b8' : '#5f6f7f') 
                    : (isDark ? '#ff6b6b' : '#c0392b');
            }

            if (grp) {
                // Vaso passante: sem nível variável o controle não atua; o grupo some e volta com o modo real.
                grp.style.display = comp.isPassante?.() ? 'none' : '';
                syncTankControlVisualState(grp, getTankControlVisualState(comp.setpointAtivo, diagnostico.podeAtivar));

                if (comp.setpointAtivo) {
                    grp.style.borderColor = '#e74c3c';
                    grp.style.background = isDark ? '#2d1b1b' : '#fdf5f4';
                } else if (diagnostico.podeAtivar) {
                    grp.style.borderColor = isDark ? '#2d3d4b' : '#eee';
                    grp.style.background = isDark ? '#1d2a35' : '#f9fbfb';
                } else {
                    grp.style.borderColor = '#f39c12';
                    grp.style.background = isDark ? '#2d2418' : '#fff8ee';
                }
            }

            const kpGroup = byId('group-ctrl-params');
            const kiGroup = byId('group-ctrl-ki');
            const kdGroup = byId('group-ctrl-kd');
            if (kpGroup) kpGroup.style.display = mostrarParametrosPid;
            if (kiGroup) kiGroup.style.display = mostrarParametrosPid;
            if (kdGroup) kdGroup.style.display = mostrarParametrosPid;
        };

        const emitirVolumeAtualizado = () => {
            comp.notify(ComponentEventPayloads.volumeUpdate({
                perc: comp.capacidadeMaxima > 0 ? comp.volumeAtual / comp.capacidadeMaxima : 0,
                abs: comp.volumeAtual,
                qIn: comp.lastQin,
                qOut: comp.lastQout,
                pBottom: comp.pressaoFundoBar
            }));

            setValue('disp-pressao-tanque', displayUnitValue('pressure', comp.pressaoFundoBar, 2));
            setValue('disp-nível-tanque', displayUnitValue('length', comp.getAlturaLiquidoM(), 2));
            const residence = calculateTankResidenceTimeS(comp);
            setValue('disp-tempo-residencia-tanque', formatResidenceTime(residence.timeS));
            const fluidoAtual = comp.getFluidoConteudo?.() || comp.fluidoConteudo;
            setValue('disp-tank-fluid', fluidoAtual?.nome || '-');
            setValue('disp-tank-fluid-density', fluidoAtual?.densidade ? fluidoAtual.densidade.toFixed(1) : '0.0');
            notifyPanelRefresh();
        };

        bind('input-cap', 'change', (event) => {
            validateInputWithFeedback(
                event.target,
                (value, name) => InputValidator.validateVolume(baseFromDisplay('volume', value), VALIDATION_LIMITS.tankCapacityL.max, name, 'volume'),
                'Capacidade máxima',
                (validated) => {
                    comp.capacidadeMaxima = validated;
                    comp.volumeAtual = Math.min(comp.volumeAtual, comp.capacidadeMaxima);
                    const volumeInput = byId('input-volume-tanque');
                    if (volumeInput) volumeInput.max = displayBound('volume', comp.capacidadeMaxima);
                    comp.sincronizarMetricasFisicas();
                    emitirVolumeAtualizado();
                }
            );
        });

        bind('input-volume-tanque', 'change', (event) => {
            validateInputWithFeedback(
                event.target,
                (value, name) => InputValidator.validateNumber(baseFromDisplay('volume', value), 0, comp.capacidadeMaxima, name, 'volume'),
                'Volume atual',
                (validated) => {
                    comp.volumeAtual = Math.max(0, Math.min(comp.capacidadeMaxima, validated));
                    comp.volumeInicial = comp.volumeAtual;
                    comp.sincronizarMetricasFisicas();
                    emitirVolumeAtualizado();
                }
            );
        });

        bind('input-altura-tanque', 'change', (event) => {
            validateInputWithFeedback(
                event.target,
                (value, name) => InputValidator.validateNumber(baseFromDisplay('length', value), VALIDATION_LIMITS.tankHeightM.min, VALIDATION_LIMITS.tankHeightM.max, name, 'length'),
                'Altura útil',
                (validated) => {
                    comp.alturaUtilMetros = validated;
                    comp.normalizarAlturasBocais?.();
                    const inletHeight = byId('input-altura-entrada-tanque');
                    const outletHeight = byId('input-altura-saída-tanque');
                    if (inletHeight) inletHeight.max = displayBound('length', comp.alturaUtilMetros);
                    if (outletHeight) outletHeight.max = displayBound('length', comp.alturaUtilMetros);
                    setValue('input-altura-tanque', displayEditableUnitValue('length', comp.alturaUtilMetros, 3));
                    setValue('input-altura-entrada-tanque', displayEditableUnitValue('length', comp.alturaBocalEntradaM, 3));
                    setValue('input-altura-saída-tanque', displayEditableUnitValue('length', comp.alturaBocalSaidaM, 3));
                    comp.sincronizarMetricasFisicas();
                    emitirVolumeAtualizado();
                }
            );
        });

        bind('input-altura-entrada-tanque', 'change', (event) => {
            validateInputWithFeedback(
                event.target,
                (value, name) => InputValidator.validateNumber(baseFromDisplay('length', value), 0, comp.alturaUtilMetros, name, 'length'),
                'Elevação do bocal de entrada',
                (validated) => {
                    comp.alturaBocalEntradaM = Math.max(0, Math.min(comp.alturaUtilMetros, validated));
                    comp.sincronizarMetricasFisicas();
                    emitirVolumeAtualizado();
                }
            );
        });

        bind('input-altura-saída-tanque', 'change', (event) => {
            validateInputWithFeedback(
                event.target,
                (value, name) => InputValidator.validateNumber(baseFromDisplay('length', value), 0, comp.alturaUtilMetros, name, 'length'),
                'Elevação do bocal de saída',
                (validated) => {
                    comp.alturaBocalSaidaM = Math.max(0, Math.min(comp.alturaUtilMetros, validated));
                    comp.sincronizarMetricasFisicas();
                    emitirVolumeAtualizado();
                }
            );
        });

        bindCustomSelect('input-tipo-tanque');
        bind('input-tipo-tanque', 'change', (event) => {
            comp.tipoTanque = event.target.value === 'fechado' ? 'fechado' : 'atmosferico';
            const display = comp.tipoTanque === 'fechado' ? 'block' : 'none';
            // Aberto não tem PSV: zera a vazão de alívio que ficaria na tela e na exportação com a simulação pausada.
            if (comp.tipoTanque !== 'fechado') comp.vazaoAlivioLps = 0;
            ['grp-precarga-tanque', 'grp-psv-tanque', 'grp-alivio-display-tanque'].forEach((id) => {
                const grupo = byId(id);
                if (grupo) grupo.style.display = display;
            });
            const notaPassante = byId('nota-passante-tanque');
            if (notaPassante) notaPassante.style.display = comp.isPassante?.() ? 'block' : 'none';
            comp.sincronizarModoPassante?.();
            // Atualiza o grupo do controle de nível e a linha/selo de SP no canvas para o novo modo.
            comp.notify(ComponentEventPayloads.setpointUpdate({ ativo: comp.setpointAtivo, bloqueado: false, motivoControle: '' }));
            comp.sincronizarMetricasFisicas();
            setValue('disp-pressao-tanque', displayUnitValue('pressure', comp.pressaoFundoBar, 2));
            notifyPanelRefresh();
        });

        bind('input-precarga-tanque', 'change', (event) => {
            validateInputWithFeedback(
                event.target,
                (value, name) => {
                    // O arredondamento da unidade exibida (ex.: -14,696 psi) pode passar de -Patm por ~1e-5 bar:
                    // só essa folga é presa no mínimo; abaixo dela o validador recusa normalmente.
                    const bar = baseFromDisplay('pressure', value);
                    const ajustado = bar < PRE_CARGA_MINIMA_BAR && bar >= PRE_CARGA_MINIMA_BAR - 1e-3 ? PRE_CARGA_MINIMA_BAR : bar;
                    return InputValidator.validateNumber(ajustado, PRE_CARGA_MINIMA_BAR, 20, name, 'pressure');
                },
                'Pré-carga do gás',
                (validated) => {
                    comp.pressaoPreCargaBar = validated;
                    comp.sincronizarMetricasFisicas();
                    setValue('disp-pressao-tanque', displayUnitValue('pressure', comp.pressaoFundoBar, 2));
                }
            );
        });

        bind('input-psv-ativa-tanque', 'change', (event) => {
            const campo = byId('input-pressao-alivio-tanque');
            if (event.target.checked) {
                const valor = baseFromDisplay('pressure', campo?.value);
                comp.pressaoAlivioBar = Number.isFinite(valor) && valor >= 0 ? valor : PRESSAO_ALIVIO_PADRAO_BAR;
            } else {
                comp.pressaoAlivioBar = null;
            }
            if (campo) campo.disabled = !event.target.checked;
            comp.sincronizarMetricasFisicas();
            notifyPanelRefresh();
        });

        bind('input-pressao-alivio-tanque', 'change', (event) => {
            validateInputWithFeedback(
                event.target,
                // O set abaixo da pré-carga aliviaria o próprio gás, e o GAAP não modela o inventário de gás.
                (value, name) => InputValidator.validateNumber(baseFromDisplay('pressure', value), Math.max(0, Number(comp.pressaoPreCargaBar) || 0), 100, name, 'pressure'),
                'Pressão de alívio',
                (validated) => {
                    comp.pressaoAlivioBar = validated;
                    comp.sincronizarMetricasFisicas();
                }
            );
        });

        bind('input-cd-tanque', 'change', (event) => {
            validateInputWithFeedback(
                event.target,
                (value, name) => InputValidator.validateNumber(value, 0.05, 1, name),
                'Coeficiente de descarga',
                (validated) => { comp.coeficienteSaida = validated; }
            );
        });

        bind('input-perdas-bocais-tanque', 'change', (event) => {
            comp.considerarPerdasBocais = event.target.checked;
            const cdInput = byId('input-cd-tanque');
            if (cdInput) cdInput.disabled = !event.target.checked;
            notifyPanelRefresh();
        });

        bindNozzleGeometryFields(comp, 'tanque');

        bind('input-coluna-liquido-tanque', 'change', (event) => {
            comp.considerarColunaLiquido = event.target.checked;
            comp.sincronizarMetricasFisicas();
            setValue('disp-pressao-tanque', displayUnitValue('pressure', comp.pressaoFundoBar, 2));
            notifyPanelRefresh();
        });

        bind('input-sp-ativo', 'change', (event) => {
            comp.setSetpointAtivo(event.target.checked);
            atualizarEstadoControleNivel();
            notifyPanelRefresh();
        });

        const spSlider = byId('input-sp');
        const spNum = byId('val-sp');

        const updateFromSlider = (value) => {
            spNum.value = value;
            comp.setpoint = parsePercentInput(value);
            comp.resetControlador();
            comp.notify(ComponentEventPayloads.setpointUpdate());
            notifyPanelRefresh();
        };

        const updateFromInput = (value) => {
            const clamped = parsePercentInput(value);
            spNum.value = clamped;
            spSlider.value = clamped;
            comp.setpoint = clamped;
            comp.resetControlador();
            comp.notify(ComponentEventPayloads.setpointUpdate());
            notifyPanelRefresh();
        };

        bind('input-sp', 'input', (event) => updateFromSlider(event.target.value));
        bind('val-sp', 'change', (event) => updateFromInput(event.target.value));
        bind('input-kp', 'change', (event) => {
            validateInputWithFeedback(
                event.target,
                (value, name) => InputValidator.validateNumber(value, 0, 20, name),
                'Ganho proporcional',
                (validated) => {
                    comp.kp = validated;
                    comp.resetControlador();
                }
            );
        });
        bind('input-ki', 'change', (event) => {
            validateInputWithFeedback(
                event.target,
                (value, name) => InputValidator.validateNumber(value, 0, 10, name),
                'Ganho integral',
                (validated) => {
                    comp.ki = validated;
                    comp.resetControlador();
                }
            );
        });
        bind('input-kd', 'change', (event) => {
            validateInputWithFeedback(
                event.target,
                (value, name) => InputValidator.validateNumber(value, 0, 20, name),
                'Ganho derivativo',
                (validated) => {
                    comp.kd = validated;
                    comp.resetControlador();
                }
            );
        });

        const unsubscribeComponent = comp.subscribe((dados) => {
            if (dados.tipo === COMPONENT_EVENTS.SETPOINT_UPDATE) {
                atualizarEstadoControleNivel();
            }
        });

        atualizarEstadoControleNivel();
        return unsubscribeComponent;
    }
};

import { getPresentationEngine } from '../context/PresentationEngineContext.js';
import { localizeElement, t } from '../i18n/LanguageManager.js';
import { TOOLTIPS } from './PropertyTooltips.js';
import { bindUnitControls, renderUnitControls } from './PropertyUnitsPresenter.js';
import { bindCustomSelect, escapeHtml, renderCustomSelectHtml } from './PropertyPresenterShared.js';
import { bindPropertyTabs, renderPropertyTabs } from './PropertyTabs.js';

// Toggle de modelo físico. A mudança é tratada pelo ToolbarController (delegação no document, com
// undo); o painel é re-renderizado no evento de configuração, então o estado vem sempre do engine.
function renderPhysicalModelToggle({ id, checked, label: rawLabel, title: rawTitle }) {
    const label = escapeHtml(rawLabel);
    const title = escapeHtml(rawTitle);
    return `
        <div class="prop-group">
            <label for="${id}" title="${title}" style="display:flex; align-items:center; justify-content:flex-start; gap:8px; cursor:pointer; user-select:none;">
                <input type="checkbox" id="${id}" ${checked ? 'checked' : ''} style="width:16px; height:16px; cursor:pointer;">
                <span style="font-size:13px; font-weight:bold;">${label}</span>
            </label>
            <p style="margin:6px 0 0; font-size:11px; color:#95a5a6;">${title}</p>
        </div>
    `;
}

export function renderDefaultProperties({
    propContent,
    onRerender
}) {
    const engine = getPresentationEngine();

    const speedOptions = [
        { value: 1, label: '1x (Tempo real)' },
        { value: 2, label: '2x (Acelerado)' },
        { value: 5, label: '5x (Rápido)' },
        { value: 10, label: '10x (Muito rápido)' }
    ];

    const basicContent = `
        ${renderUnitControls()}
        <div class="prop-group">
            <label title="${TOOLTIPS.fluido.velocidadeSimulacao}">Velocidade da Simulação</label>
            ${renderCustomSelectHtml({
                id: 'sel-vel',
                value: engine.velocidade || 1,
                title: TOOLTIPS.fluido.velocidadeSimulacao,
                options: speedOptions
            })}
        </div>
    `;

    const advancedContent = `
        ${renderPhysicalModelToggle({
            id: 'toggle-npsha-realista',
            checked: engine.usarNpshaRealista === true,
            label: t('toolbar.npshaRealistic'),
            title: t('toolbar.npshaRealisticTitle')
        })}
        ${renderPhysicalModelToggle({
            id: 'toggle-atuador-bancada',
            checked: engine.usarAtuadorBancadaReal === true,
            label: t('toolbar.benchActuator'),
            title: t('toolbar.benchActuatorTitle')
        })}
        ${renderPhysicalModelToggle({
            id: 'toggle-tanque-real',
            checked: engine.usarTanqueReal === true,
            label: t('toolbar.realTank'),
            title: t('toolbar.realTankTitle')
        })}
    `;

    propContent.innerHTML = `
        ${renderPropertyTabs({
            basicContent,
            advancedContent,
            advancedDescription: t('toolbar.physicalModelDescription')
        })}
        <p title="${TOOLTIPS.painel.estadoVazio}" style="font-size: 12px; color:#95a5a6; text-align:center;">${TOOLTIPS.painel.estadoVazio}</p>
    `;
    localizeElement(propContent);

    bindPropertyTabs(propContent);
    bindUnitControls({ onChange: onRerender });
    bindCustomSelect('sel-vel', (val) => {
        engine.velocidade = parseFloat(val);
    });
}

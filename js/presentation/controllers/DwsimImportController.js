// =============================================
// CONTROLLER: Botão "Importar DWSIM" no toolbar
// Arquivo: js/presentation/controllers/DwsimImportController.js
// =============================================
//
// Liga o botão #btn-import-dwsim ao input de arquivo #input-import-dwsim,
// chama o importDwsimDocument e exibe feedback (alerta) ao usuário.

import { DWSIM_TANK_MODEL, importDwsimDocument } from '../import/DwsimImporter.js';
import { getLanguage, subscribeLanguageChanges, t } from '../i18n/LanguageManager.js';

// Máximo de linhas de cada lista (avisos, padrões) no alerta; a lista completa vai para o console.
const MAX_ALERT_LINES = 8;

// Textos de cabeçalho do relatório da importação (as mensagens dos avisos já vêm prontas do importador).
const REPORT_LABELS = {
    pt: {
        skippedTypes: (types) => `Tipos DWSIM sem equivalente: ${types}.`,
        warnings: 'Avisos da importação:',
        defaults: 'Propriedades ausentes no arquivo (valor padrão usado):',
        more: (count) => `… e mais ${count} (veja o console)`
    },
    en: {
        skippedTypes: (types) => `DWSIM types without an equivalent: ${types}.`,
        warnings: 'Import warnings:',
        defaults: 'Properties missing in the file (default value used):',
        more: (count) => `… and ${count} more (see the console)`
    }
};

function formatList(header, lines, labels) {
    if (!lines || lines.length === 0) return '';
    const shown = lines.slice(0, MAX_ALERT_LINES).map((line) => `\n • ${line}`).join('');
    const rest = lines.length > MAX_ALERT_LINES ? `\n ${labels.more(lines.length - MAX_ALERT_LINES)}` : '';
    return `\n${header}${shown}${rest}`;
}

// Monta o trecho do alerta com tipos ignorados, avisos de fidelidade e padrões usados.
export function formatImportReport(stats, language = getLanguage()) {
    const labels = REPORT_LABELS[language === 'en' ? 'en' : 'pt'];
    const skippedTypes = [...(stats.skippedTypes || [])];
    const skippedMsg = skippedTypes.length > 0 ? '\n' + labels.skippedTypes(skippedTypes.join(', ')) : '';
    const defaultLines = (stats.defaults || []).map((item) => `${item.componente}: ${item.propriedade} = ${item.valor}`);
    return skippedMsg
        + formatList(labels.warnings, stats.warnings, labels)
        + formatList(labels.defaults, defaultLines, labels);
}

function alertUser(message) {
    if (typeof globalThis.alert === 'function') {
        globalThis.alert(message);
        return;
    }
    // Fallback para ambientes sem alert (testes): registra no console.
    console.warn('[DwsimImportController]', message);
}

export function setupDwsimImportController({ engine, undoManager } = {}) {
    if (!engine || typeof document === 'undefined') return null;

    const btnImport = document.getElementById('btn-import-dwsim');
    const importInput = document.getElementById('input-import-dwsim');
    const importText = btnImport?.querySelector('span');
    // Escolha de tradução do tanque, lida só na hora de importar (depois, o tipo fica no snapshot do tanque).
    const passanteToggle = document.getElementById('toggle-import-dwsim-passante');
    const passanteLabel = document.getElementById('label-import-dwsim-passante');
    const passanteText = passanteLabel?.querySelector('span');

    const updateLabels = () => {
        if (importText) importText.textContent = t('toolbar.importDwsim');
        if (btnImport) btnImport.title = t('toolbar.importDwsimTitle');
        if (passanteText) passanteText.textContent = t('toolbar.importDwsimPassThrough');
        if (passanteLabel) passanteLabel.title = t('toolbar.importDwsimPassThroughTitle');
    };

    btnImport?.addEventListener('click', () => {
        importInput?.click();
    });

    importInput?.addEventListener('change', async (event) => {
        const file = event.target.files?.[0];
        if (!file) return;

        try {
            // Sem a caixa no DOM, vale o padrão do importador (passante).
            const modeloTanque = passanteToggle
                ? (passanteToggle.checked ? DWSIM_TANK_MODEL.PASSANTE : DWSIM_TANK_MODEL.ATMOSFERICO)
                : undefined;
            const result = await importDwsimDocument(engine, file, { undoManager, modeloTanque });

            if (!result.restored || result.workspace.components.length === 0) {
                alertUser(t('toolbar.importDwsimEmpty'));
                return;
            }

            const { stats } = result;
            const successMsg = t('toolbar.importDwsimSuccess', { count: stats.created });
            const skippedMsg = stats.skipped > 0
                ? '\n' + t('toolbar.importDwsimSkipped', { count: stats.skipped })
                : '';
            const elevationMsg = (stats.ignoredElevations || []).map((item) => '\n' + t('toolbar.importDwsimElevationIgnored', {
                pipes: item.pipeTags.join(', ') || '?',
                elevationM: item.elevationM,
                // Ordem de grandeza para água (ρ ≈ 1000 kg/m³): ρ·g·Δz em bar.
                headBar: Math.abs(item.elevationM) * 1000 * 9.80665 / 1e5
            })).join('');
            const elevationHint = elevationMsg ? '\n' + t('toolbar.importDwsimElevationHint') : '';
            const reportMsg = formatImportReport(stats);
            if ((stats.warnings || []).length > 0 || (stats.defaults || []).length > 0) {
                console.warn('[DwsimImportController] avisos:', stats.warnings, 'padrões:', stats.defaults);
            }
            alertUser(successMsg + skippedMsg + reportMsg + elevationMsg + elevationHint);
        } catch (error) {
            console.error('Falha ao importar DWSIM:', error);
            alertUser(`${t('toolbar.importDwsimError')}\n${error?.message || ''}`);
        } finally {
            event.target.value = '';
        }
    });

    updateLabels();
    const unsubscribeLanguage = subscribeLanguageChanges(updateLabels);

    return () => unsubscribeLanguage();
}

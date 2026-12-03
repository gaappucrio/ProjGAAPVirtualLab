// =============================================
// CONTROLLER: Botão "Importar DWSIM" no toolbar
// Arquivo: js/presentation/controllers/DwsimImportController.js
// =============================================
//
// Liga o botão #btn-import-dwsim a um popup (#dwsim-import-modal) que pergunta
// como importar os tanques; a opção escolhida abre o input #input-import-dwsim,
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

// Converte a opção do popup (data-tank-model) no modelo do importador; o padrão é passante.
export function resolveDwsimTankModel(choice) {
    return choice === DWSIM_TANK_MODEL.ATMOSFERICO ? DWSIM_TANK_MODEL.ATMOSFERICO : DWSIM_TANK_MODEL.PASSANTE;
}

const MODAL_TEXT_KEYS = [
    ['dwsim-import-title', 'toolbar.importDwsimChooseTitle'],
    ['dwsim-import-intro', 'toolbar.importDwsimChooseIntro'],
    ['btn-dwsim-import-cancel', 'toolbar.importDwsimCancel']
];
const OPTION_TEXT_KEYS = [
    ['btn-dwsim-import-passante', 'toolbar.importDwsimPassThroughOption', 'toolbar.importDwsimPassThroughDesc'],
    ['btn-dwsim-import-atmosferico', 'toolbar.importDwsimAtmosphericOption', 'toolbar.importDwsimAtmosphericDesc']
];

function alertUser(message) {
    if (typeof globalThis.alert === 'function') {
        globalThis.alert(message);
        return;
    }
    // Fallback para ambientes sem alert (testes): registra no console.
    console.warn('[DwsimImportController]', message);
}

// importDocument é injetável só para os testes (padrão: o importador real).
export function setupDwsimImportController({ engine, undoManager, importDocument = importDwsimDocument } = {}) {
    if (!engine || typeof document === 'undefined') return null;

    const btnImport = document.getElementById('btn-import-dwsim');
    const importInput = document.getElementById('input-import-dwsim');
    const importText = btnImport?.querySelector('span');
    // Popup que pergunta como importar os tanques. A escolha vale só para esta
    // importação (depois, o tipo fica no snapshot de cada tanque).
    const modal = document.getElementById('dwsim-import-modal');
    const closeButton = document.getElementById('btn-dwsim-import-close');
    const optionButtons = modal ? [...modal.querySelectorAll('[data-tank-model]')] : [];
    let modeloTanque = DWSIM_TANK_MODEL.PASSANTE;

    const updateLabels = () => {
        if (importText) importText.textContent = t('toolbar.importDwsim');
        if (btnImport) btnImport.title = t('toolbar.importDwsimTitle');
        MODAL_TEXT_KEYS.forEach(([id, key]) => {
            const element = document.getElementById(id);
            if (element) element.textContent = t(key);
        });
        OPTION_TEXT_KEYS.forEach(([id, titleKey, descKey]) => {
            const option = document.getElementById(id);
            const title = option?.querySelector('b');
            const desc = option?.querySelector('span');
            if (title) title.textContent = t(titleKey);
            if (desc) desc.textContent = t(descKey);
        });
        if (closeButton) {
            closeButton.title = t('toolbar.importDwsimCancel');
            closeButton.setAttribute('aria-label', t('toolbar.importDwsimCancel'));
        }
    };

    const isModalOpen = () => modal?.classList.contains('is-open') ?? false;
    const closeModal = () => {
        if (!modal) return;
        // O foco sai do popup antes do aria-hidden (o navegador bloqueia aria-hidden com foco dentro).
        // focus() não gasta o gesto do usuário: o seletor de arquivo ainda abre depois.
        btnImport?.focus();
        modal.classList.remove('is-open');
        modal.setAttribute('aria-hidden', 'true');
    };

    btnImport?.addEventListener('click', () => {
        // Sem o popup no DOM, abre o arquivo direto com o padrão do importador (passante).
        if (!modal) {
            modeloTanque = DWSIM_TANK_MODEL.PASSANTE;
            importInput?.click();
            return;
        }
        modal.classList.add('is-open');
        modal.setAttribute('aria-hidden', 'false');
        optionButtons[0]?.focus();
    });

    optionButtons.forEach((option) => option.addEventListener('click', () => {
        modeloTanque = resolveDwsimTankModel(option.dataset.tankModel);
        closeModal();
        // Síncrono, dentro do clique: o navegador só abre o seletor de arquivo durante um gesto do usuário.
        importInput?.click();
    }));

    modal?.querySelectorAll('[data-dwsim-import-close]').forEach((target) => {
        target.addEventListener('click', () => closeModal());
    });

    const onKeydown = (event) => {
        if (event.key !== 'Escape' || !isModalOpen()) return;
        closeModal();
    };
    document.addEventListener('keydown', onKeydown);

    importInput?.addEventListener('change', async (event) => {
        const file = event.target.files?.[0];
        if (!file) return;

        try {
            const result = await importDocument(engine, file, { undoManager, modeloTanque });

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

    return () => {
        unsubscribeLanguage();
        document.removeEventListener('keydown', onKeydown);
    };
}

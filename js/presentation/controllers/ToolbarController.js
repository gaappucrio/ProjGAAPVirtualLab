import { ENGINE_EVENTS } from '../../application/events/EventTypes.js';
import {
    isEnglishLanguage,
    setLanguage,
    subscribeLanguageChanges,
    t
} from '../i18n/LanguageManager.js';
import { exportSimulationData } from '../export/SimulationDataExporter.js';
import { formatMeasuredValue } from '../properties/PropertyValueFormatters.js';

const THEME_STORAGE_KEY = 'gaap-lab-theme';
const DARK_THEME_CLASS = 'theme-dark';

function readStoredTheme() {
    try {
        return globalThis.localStorage?.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
    } catch {
        return 'light';
    }
}

function storeTheme(theme) {
    try {
        globalThis.localStorage?.setItem(THEME_STORAGE_KEY, theme);
    } catch {
        // Ignora ambientes sem localStorage.
    }
}

export function setupToolbar({ engine, onClearCanvas, onTopologyVisualChange, onThemeChange, undoManager } = {}) {
    const btnRun = document.getElementById('btn-run');
    const btnClear = document.getElementById('btn-clear');
    const relativeHeightToggle = document.getElementById('toggle-relative-height');
    const relativeHeightNote = document.getElementById('toolbar-height-note');
    const steadyStateIndicator = document.getElementById('steady-state-indicator');
    const physicalModelTitle = document.getElementById('physical-model-title');
    const npshaToggle = document.getElementById('toggle-npsha-realista');
    const npshaLabel = npshaToggle?.closest('label');
    const npshaText = npshaLabel?.querySelector('span');
    const benchActuatorToggle = document.getElementById('toggle-atuador-bancada');
    const benchActuatorLabel = benchActuatorToggle?.closest('label');
    const benchActuatorText = benchActuatorLabel?.querySelector('span');
    const relativeHeightLabel = relativeHeightToggle?.closest('label');
    const relativeHeightText = relativeHeightLabel?.querySelector('span');
    const languageToggle = document.getElementById('toggle-language');
    const languageLabel = languageToggle?.closest('label');
    const languageText = languageLabel?.querySelector('span');
    const themeButton = document.getElementById('btn-theme-toggle');
    const btnExportData = document.getElementById('btn-export-data');
    const exportDataText = btnExportData?.querySelector('span');
    let currentTheme = readStoredTheme();

    function applyTheme(theme) {
        currentTheme = theme === 'dark' ? 'dark' : 'light';
        document.body.classList.toggle(DARK_THEME_CLASS, currentTheme === 'dark');
        document.documentElement.dataset.theme = currentTheme;
        storeTheme(currentTheme);

        onThemeChange?.();

        if (themeButton) {
            const dark = currentTheme === 'dark';
            themeButton.classList.toggle('is-dark', dark);
            themeButton.setAttribute('aria-pressed', String(dark));
            themeButton.title = dark ? t('toolbar.themeDarkTitle') : t('toolbar.themeLightTitle');
            themeButton.setAttribute('aria-label', themeButton.title);
        }
    }

    function updateRunButtonUI(isRunning) {
        if (isRunning) {
            btnRun.innerHTML = t('toolbar.pause');
            btnRun.style.background = '#e74c3c';
            btnRun.style.borderColor = '#c0392b';
            return;
        }

        btnRun.innerHTML = t('toolbar.start');
        btnRun.style.background = '#2ecc71';
        btnRun.style.borderColor = '#27ae60';
    }

    function updateRelativeHeightUI(enabled) {
        if (relativeHeightText) relativeHeightText.textContent = t('toolbar.relativeHeight');
        if (!relativeHeightNote) return;

        const isSameState = relativeHeightNote.dataset.state === (enabled ? 'enabled' : 'disabled');
        if (isSameState) return;

        // Force inline-block and nowrap for width calculations
        relativeHeightNote.style.boxSizing = 'border-box';
        relativeHeightNote.style.display = 'inline-block';
        relativeHeightNote.style.whiteSpace = 'nowrap';
        relativeHeightNote.style.overflow = 'hidden';

        // Get old width
        const oldWidth = relativeHeightNote.getBoundingClientRect().width;
        
        relativeHeightNote.dataset.state = enabled ? 'enabled' : 'disabled';

        if (enabled) {
            relativeHeightNote.textContent = t('toolbar.heightEnabled');
            relativeHeightNote.style.color = '#5f6f7f';
            relativeHeightNote.style.background = '#f4f7f8';
            relativeHeightNote.style.borderColor = '#ecf0f1';
        } else {
            relativeHeightNote.textContent = t('toolbar.heightDisabled');
            relativeHeightNote.style.color = '#a84300';
            relativeHeightNote.style.background = '#fff4e8';
            relativeHeightNote.style.borderColor = '#f3c89f';
        }

        if (oldWidth > 0) {
            // Measure new width
            relativeHeightNote.style.width = 'auto';
            const newWidth = relativeHeightNote.getBoundingClientRect().width;
            
            // Set back to old width to start transition
            relativeHeightNote.style.width = oldWidth + 'px';
            relativeHeightNote.offsetHeight; // Force reflow
            
            // Add width to the existing transition properties
            relativeHeightNote.style.transition = 'width 0.35s ease, background-color 0.35s ease, border-color 0.35s ease, color 0.35s ease';
            relativeHeightNote.style.width = newWidth + 'px';
            
            // Clean up explicit width after transition completes
            setTimeout(() => {
                relativeHeightNote.style.width = 'auto';
                relativeHeightNote.style.transition = '';
            }, 350);
        }
    }

    // Toggles de "Modelo físico": o padrão (desligado) segue o DWSIM.
    function updatePhysicalModelUI() {
        if (physicalModelTitle) physicalModelTitle.textContent = t('toolbar.physicalModel');
        if (npshaText) npshaText.textContent = t('toolbar.npshaRealistic');
        if (npshaLabel) npshaLabel.title = t('toolbar.npshaRealisticTitle');
        if (benchActuatorText) benchActuatorText.textContent = t('toolbar.benchActuator');
        if (benchActuatorLabel) benchActuatorLabel.title = t('toolbar.benchActuatorTitle');
    }

    function syncPhysicalModelToggles(config = engine) {
        if (npshaToggle) npshaToggle.checked = config.usarNpshaRealista === true;
        if (benchActuatorToggle) benchActuatorToggle.checked = config.usarAtuadorBancadaReal === true;
    }

    function formatSeconds(value) {
        return Number(value || 0).toFixed(1);
    }

    // Indica, como num ensaio de bancada, se todas as leituras já se estabilizaram.
    const STEADY_STATE_COLORS = {
        steady: { color: '#1e7e45', backgroundColor: '#eafaf1', borderColor: '#9fdfb8' },
        transient: { color: '#5f6f7f', backgroundColor: '#f4f7f8', borderColor: '#dfe6e9' },
        overflow: { color: '#8a4b00', backgroundColor: '#fff4e0', borderColor: '#f0c27a' }
    };

    function setIfChanged(target, key, value) {
        if (target[key] !== value) target[key] = value;
    }

    function updateSteadyStateUI(force = false) {
        if (!steadyStateIndicator) return;
        const status = engine.getSteadyStateStatus?.();
        if (!status || !(engine.elapsedTime > 0)) {
            steadyStateIndicator.hidden = true;
            return;
        }

        // Cores só mudam na troca de estado: reescrevê-las a cada quadro reinicia as transições CSS.
        const overflows = status.overflows || [];
        const state = overflows.length > 0 ? 'overflow' : (status.steady ? 'steady' : 'transient');
        if (force || steadyStateIndicator.hidden || steadyStateIndicator.dataset.state !== state) {
            steadyStateIndicator.dataset.state = state;
            steadyStateIndicator.style.borderStyle = 'solid';
            steadyStateIndicator.style.borderWidth = '1px';
            Object.assign(steadyStateIndicator.style, STEADY_STATE_COLORS[state]);
            steadyStateIndicator.hidden = false;
        }

        const criterion = t('toolbar.steadyStateTitle', { hold: formatSeconds(status.holdTimeS) });
        if (overflows.length > 0) {
            const describe = (entry) => t(entry.kind === 'relief' ? 'toolbar.reliefItem' : 'toolbar.overflowItem', {
                tag: entry.tag,
                flow: formatMeasuredValue('flow', entry.flowLps, 2)
            });
            setIfChanged(steadyStateIndicator, 'textContent', t('toolbar.overflowState', { items: overflows.map(describe).join(' · ') }));
            setIfChanged(steadyStateIndicator, 'title', [t('toolbar.overflowTitle'), status.steady ? criterion : ''].filter(Boolean).join('\n'));
            return;
        }
        if (status.steady) {
            setIfChanged(steadyStateIndicator, 'textContent', t('toolbar.steadyStateSince', { time: formatSeconds(status.steadySinceS) }));
            setIfChanged(steadyStateIndicator, 'title', criterion);
            return;
        }

        const dominant = status.dominantVariation;
        const variable = dominant ? t(`toolbar.steadyStateVariable.${dominant.kind}`) : '';
        setIfChanged(steadyStateIndicator, 'textContent', t('toolbar.transientState'));
        setIfChanged(steadyStateIndicator, 'title', [
            criterion,
            dominant ? t('toolbar.transientDominant', { label: dominant.label, variable }) : ''
        ].filter(Boolean).join('\n'));
    }

    function updateLanguageUI() {
        if (btnClear) btnClear.textContent = t('toolbar.clear');
        if (exportDataText) exportDataText.textContent = t('toolbar.exportData');
        if (btnExportData) btnExportData.title = t('toolbar.exportDataTitle');
        if (languageToggle) languageToggle.checked = isEnglishLanguage();
        if (languageLabel) languageLabel.title = t('toolbar.languageTitle');
        if (languageText) languageText.textContent = t('toolbar.language');
        if (themeButton) {
            themeButton.title = currentTheme === 'dark'
                ? t('toolbar.themeDarkTitle')
                : t('toolbar.themeLightTitle');
            themeButton.setAttribute('aria-label', themeButton.title);
        }
    }

    applyTheme(currentTheme);
    updateRunButtonUI(engine.isRunning);
    relativeHeightToggle.checked = engine.usarAlturaRelativa;
    updateRelativeHeightUI(engine.usarAlturaRelativa);
    updatePhysicalModelUI();
    syncPhysicalModelToggles();
    updateLanguageUI();
    updateSteadyStateUI(true);

    btnRun.addEventListener('click', () => {
        if (engine.isRunning) engine.stop();
        else engine.start();

        updateRunButtonUI(engine.isRunning);
    });

    relativeHeightToggle.addEventListener('change', (e) => {
        undoManager?.record('toggle-relative-height');
        engine.setUsarAlturaRelativa(e.target.checked);
        updateRelativeHeightUI(engine.usarAlturaRelativa);
        onTopologyVisualChange?.();
    });

    npshaToggle?.addEventListener('change', (e) => {
        undoManager?.record('toggle-npsha-realista');
        engine.setUsarNpshaRealista(e.target.checked);
    });

    benchActuatorToggle?.addEventListener('change', (e) => {
        undoManager?.record('toggle-atuador-bancada');
        engine.setUsarAtuadorBancadaReal(e.target.checked);
    });

    languageToggle?.addEventListener('change', (event) => {
        setLanguage(event.target.checked ? 'en' : 'pt');
    });

    themeButton?.addEventListener('click', () => {
        applyTheme(currentTheme === 'dark' ? 'light' : 'dark');
    });

    btnExportData?.addEventListener('click', () => {
        exportSimulationData(engine);
    });

    btnClear.addEventListener('click', () => {
        if (engine.componentes.length > 0 || engine.conexoes.length > 0) {
            undoManager?.record('clear-canvas');
        }
        onClearCanvas?.();
        engine.clear();
    });

    const unsubscribeEngine = engine.subscribe((dados) => {
        if (dados.tipo === ENGINE_EVENTS.MOTOR_STATE) {
            updateRunButtonUI(dados.rodando);
        }

        if (dados.tipo === ENGINE_EVENTS.PANEL_UPDATE || dados.tipo === ENGINE_EVENTS.SIMULATION_CONFIG) {
            updateSteadyStateUI();
        }

        if (dados.tipo === ENGINE_EVENTS.SIMULATION_CONFIG) {
            relativeHeightToggle.checked = dados.usarAlturaRelativa;
            updateRelativeHeightUI(dados.usarAlturaRelativa);
            syncPhysicalModelToggles(dados);
        }
    });

    const unsubscribeLanguage = subscribeLanguageChanges(() => {
        updateRunButtonUI(engine.isRunning);
        updateRelativeHeightUI(engine.usarAlturaRelativa);
        updatePhysicalModelUI();
        updateLanguageUI();
        updateSteadyStateUI(true);
    });

    return () => {
        unsubscribeEngine();
        unsubscribeLanguage();
    };
}

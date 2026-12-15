import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { SistemaSimulacao } from '../js/application/engine/SimulationEngine.js';
import { BombaLogica } from '../js/domain/components/BombaLogica.js';
import { DrenoLogico } from '../js/domain/components/DrenoLogico.js';
import { FonteLogica } from '../js/domain/components/FonteLogica.js';
import { TanqueLogico } from '../js/domain/components/TanqueLogico.js';
import { TrocadorCalorLogico } from '../js/domain/components/TrocadorCalorLogico.js';
import { ValvulaLogica } from '../js/domain/components/ValvulaLogica.js';
import { ConnectionModel } from '../js/domain/models/ConnectionModel.js';
import {
    COMPONENT_COLUMNS,
    CONNECTION_COLUMNS,
    PRESSURE_COLUMN_KINDS,
    buildExportHtml,
    getUnitRule
} from '../js/presentation/export/SimulationDataExporter.js';
import {
    FLOWCHART_DOCUMENT_TYPE,
    FLOWCHART_DOCUMENT_VERSION,
    createFlowchartDocument,
    migrateFlowchartDocument,
    parseFlowchartDocument,
    restoreFlowchartDocument
} from '../js/presentation/flowchart/FlowchartPersistence.js';
import { createPropertyPanelContextStore } from '../js/presentation/controllers/PropertyPanelContextController.js';
import {
    applyComponentClipboardSnapshot,
    createComponentClipboardSnapshot
} from '../js/presentation/controllers/ClipboardController.js';
import { createWorkspaceSnapshot } from '../js/presentation/controllers/UndoController.js';
import { setLanguage, translateLiteral, t } from '../js/presentation/i18n/LanguageManager.js';
import {
    displayBound,
    displayEditableUnitValue,
    displayPercent,
    formatPumpPowerKw,
    isIdealPipe,
    parsePercentInput
} from '../js/presentation/properties/PropertyValueFormatters.js';
import {
    getDisplayAtmosphericPressureBar,
    getUnitOptions,
    getUnitPreferences,
    getUnitSymbol,
    setDisplayAtmosphericPressureBar,
    setUnitPreference,
    toDisplayValue
} from '../js/presentation/units/DisplayUnits.js';
import { InputValidator, collectEditedFieldValues } from '../js/presentation/validation/InputValidator.js';
import { VALIDATION_LIMITS } from '../js/presentation/validation/ValidationLimits.js';

// Com --test-isolation=none, listeners de idioma registrados por outros testes (painel de propriedades) podem
// falhar sem DOM depois que o idioma já foi trocado; aqui só interessa o idioma ativo.
function setLanguageSafe(language) {
    try {
        setLanguage(language);
    } catch {
        // listener de outro teste sem DOM
    }
}

function withUnits(preferences, fn) {
    const before = getUnitPreferences();
    Object.entries(preferences).forEach(([category, id]) => setUnitPreference(category, id));
    try {
        return fn();
    } finally {
        Object.entries(before).forEach(([category, id]) => setUnitPreference(category, id));
    }
}

// --- 1. ids de conexão ---------------------------------------------------------------------------------

test('ConnectionModel: id explícito conn-NNNN avança o contador (sem ids duplicados após restaurar)', () => {
    const restaurada = new ConnectionModel({ id: 'conn-7000', sourceId: 'a', targetId: 'b' });
    assert.equal(restaurada.id, 'conn-7000');

    const nova = new ConnectionModel({ sourceId: 'a', targetId: 'b' });
    assert.equal(nova.id, 'conn-7001', 'o próximo id automático vem depois do maior id restaurado');

    new ConnectionModel({ id: 'conn-0005', sourceId: 'a', targetId: 'b' });
    const seguinte = new ConnectionModel({ sourceId: 'a', targetId: 'b' });
    assert.equal(seguinte.id, 'conn-7002', 'id restaurado menor não faz o contador voltar');

    new ConnectionModel({ id: 'minha-conexao', sourceId: 'a', targetId: 'b' });
    assert.equal(new ConnectionModel({ sourceId: 'a', targetId: 'b' }).id, 'conn-7003', 'id fora do formato é ignorado');
});

// --- 5. rótulos de pressão ------------------------------------------------------------------------------

test('unidades de pressão: manométricas com sufixo "g", absolutas e diferenças sem sufixo', () => {
    const rotulos = Object.fromEntries(getUnitOptions('pressure').map((option) => [option.id, option.label]));
    assert.equal(rotulos.kpa, 'kPag');
    assert.equal(rotulos.bar, 'barg');
    assert.equal(rotulos.psi, 'psig');
    assert.equal(rotulos.kpaabs, 'kPa');
    assert.equal(rotulos.barabs, 'bar');
    assert.equal(rotulos.psiabs, 'psi');
    assert.equal(rotulos.atm, 'atmg');
    assert.equal(rotulos.atmabs, 'atm');
    assert.equal(rotulos.kgfcm2, 'kgf/cm²g');
    assert.equal(rotulos.kgfcm2abs, 'kgf/cm²');

    withUnits({ pressure: 'bar' }, () => {
        assert.equal(getUnitSymbol('pressure'), 'barg');
        assert.equal(getUnitSymbol('pressureDiff'), 'bar');
        assert.equal(getUnitSymbol('pressureBaseAbs'), 'bar');
    });
});

test('texto resumoSi descreve o padrão real (m³/h) e não m³/s', () => {
    assert.equal(getUnitPreferences().flow, 'm3h');
    setLanguageSafe('pt');
    assert.doesNotMatch(t('tooltips.unidades.resumoSi'), /m³\/s/);
    assert.match(t('tooltips.unidades.resumoSi'), /m³\/h/);
    setLanguageSafe('en');
    try {
        assert.doesNotMatch(t('tooltips.unidades.resumoSi'), /m³\/s/);
        assert.match(t('tooltips.unidades.resumoSi'), /m³\/h/);
    } finally {
        setLanguageSafe('pt');
    }
});

test('Patm de exibição das unidades "abs" segue a Patm informada', () => {
    const padrao = getDisplayAtmosphericPressureBar();
    try {
        withUnits({ pressure: 'kpaabs' }, () => {
            setDisplayAtmosphericPressureBar(1.01325);
            assert.ok(Math.abs(toDisplayValue('pressure', 0) - 101.325) < 1e-9);
            setDisplayAtmosphericPressureBar(0.9);
            assert.ok(Math.abs(toDisplayValue('pressure', 0) - 90) < 1e-9, '0 barg com Patm 0,9 bar = 90 kPa abs');
            setDisplayAtmosphericPressureBar(undefined);
            assert.equal(getDisplayAtmosphericPressureBar(), 1.01325, 'valor inválido volta ao padrão');
        });
    } finally {
        setDisplayAtmosphericPressureBar(padrao);
    }
});

// --- 6. casas decimais por unidade ----------------------------------------------------------------------

test('campos editáveis mantêm >= 4 algarismos significativos: 4,5 L/s em m³/s não vira 0,005', () => {
    withUnits({ flow: 'm3s', volume: 'm3' }, () => {
        assert.equal(displayEditableUnitValue('flow', 4.5, 3), 0.0045);
        assert.equal(displayEditableUnitValue('volume', 5), 0.005, '5 L = 0,005 m³');
        assert.equal(displayEditableUnitValue('volume', 1234.5), 1.2345);
        assert.ok(displayBound('flow', 0.001) > 0, 'limite pequeno não arredonda para zero');
    });
    withUnits({ flow: 'm3h' }, () => {
        assert.equal(displayEditableUnitValue('flow', 4.5, 3), 16.2);
    });
    withUnits({ length: 'mm' }, () => {
        assert.equal(displayEditableUnitValue('length', 0.0254), 25.4);
    });
});

test('campos percentuais aceitam decimais', () => {
    assert.equal(parsePercentInput('12,5'), 12.5);
    assert.equal(parsePercentInput('45.7'), 45.7);
    assert.equal(parsePercentInput('150'), 100);
    assert.equal(parsePercentInput('-3'), 0);
    assert.equal(parsePercentInput('abc'), 0);
    assert.equal(displayPercent(33.333), 33.3);
    assert.equal(displayPercent(100), 100);
});

// --- 7. mensagens de validação na unidade do campo -------------------------------------------------------

test('validação: mensagens trazem min/max na unidade de exibição do campo', () => {
    setLanguageSafe('pt');
    withUnits({ pressure: 'kpa' }, () => {
        const abaixo = InputValidator.validateGaugePressure(-5, 20, 'Pressão', 1.01325, 'pressure');
        assert.equal(abaixo.valid, false);
        assert.match(abaixo.error, /-101\.325 kPag/);
        assert.doesNotMatch(abaixo.error, /-1\.01325/);

        const acima = InputValidator.validateGaugePressure(25, 20, 'Pressão', 1.01325, 'pressure');
        assert.match(acima.error, /2000 kPag/);
    });
    withUnits({ pressure: 'barabs' }, () => {
        const abaixo = InputValidator.validateGaugePressure(-5, 20, 'Pressão', 1.01325, 'pressure');
        assert.match(abaixo.error, /0 bar$/, 'o zero absoluto aparece como 0 bar');
    });
    withUnits({ flow: 'm3h' }, () => {
        const acima = InputValidator.validateFlow(200, 100, 'Vazão', 'flow');
        assert.match(acima.error, /360 m³\/h/, '100 L/s = 360 m³/h');
    });
    withUnits({ length: 'mm' }, () => {
        const abaixo = InputValidator.validateNumber(0.0005, VALIDATION_LIMITS.pipeDiameterM.min, 2, 'Diâmetro', 'length');
        assert.match(abaixo.error, /1 mm/);
    });
    // sem categoria o comportamento antigo é mantido
    const semUnidade = InputValidator.validateNumber(150, 0, 100, 'Eficiência');
    assert.match(semUnidade.error, /maior que 100$/);
});

// --- 11. limites de validação ----------------------------------------------------------------------------

test('limites de validação ampliados e coerentes entre validador e campos', () => {
    assert.deepEqual({ ...VALIDATION_LIMITS.pipeDiameterM }, { min: 0.001, max: 2 });
    assert.deepEqual({ ...VALIDATION_LIMITS.nozzleDiameterM }, { min: 0.001, max: 2 });
    assert.equal(VALIDATION_LIMITS.pipeLengthM.max, 10000);
    assert.equal(VALIDATION_LIMITS.tankCapacityL.max, 1000000);
    assert.deepEqual({ ...VALIDATION_LIMITS.tankHeightM }, { min: 0.1, max: 50 });
    assert.equal(VALIDATION_LIMITS.sinkPressureBarG.max, VALIDATION_LIMITS.sourcePressureBarG.max, 'dreno igual à fonte');
    assert.equal(VALIDATION_LIMITS.sourcePressureBarG.max, 20);
    assert.equal(VALIDATION_LIMITS.vaporPressureBar.max, 20);

    const { pipeDiameterM, pipeLengthM, tankHeightM, vaporPressureBar } = VALIDATION_LIMITS;
    assert.equal(InputValidator.validateNumber(0.001, pipeDiameterM.min, pipeDiameterM.max, 'Diâmetro').valid, true);
    assert.equal(InputValidator.validateNumber(2, pipeDiameterM.min, pipeDiameterM.max, 'Diâmetro').valid, true);
    assert.equal(InputValidator.validateNumber(2.5, pipeDiameterM.min, pipeDiameterM.max, 'Diâmetro').valid, false);
    assert.equal(InputValidator.validateNumber(10000, pipeLengthM.min, pipeLengthM.max, 'Comprimento').valid, true);
    assert.equal(InputValidator.validateNumber(10001, pipeLengthM.min, pipeLengthM.max, 'Comprimento').valid, false);
    assert.equal(InputValidator.validateVolume(1000000).valid, true, 'tanque de até 1 000 000 L');
    assert.equal(InputValidator.validateVolume(1000001).valid, false);
    assert.equal(InputValidator.validateNumber(50, tankHeightM.min, tankHeightM.max, 'Altura').valid, true);
    assert.equal(InputValidator.validateNumber(0.1, tankHeightM.min, tankHeightM.max, 'Altura').valid, true);
    assert.equal(InputValidator.validateGaugePressure(15, VALIDATION_LIMITS.sinkPressureBarG.max, 'Pressão').valid, true);
    assert.equal(InputValidator.validateNumber(15.5, vaporPressureBar.min, vaporPressureBar.max, 'Pv').valid, true,
        'água a 200 °C (Pv ≈ 15,5 bar) cabe na validação');
    assert.equal(InputValidator.validateNumber(21, vaporPressureBar.min, vaporPressureBar.max, 'Pv').valid, false);

    // vazão nominal da bomba: > 0 (zero não vale)
    assert.equal(InputValidator.validatePositiveNumber(0, 500, 'Vazão nominal').valid, false);
    assert.equal(InputValidator.validatePositiveNumber(0.5, 500, 'Vazão nominal').valid, true);
    assert.equal(InputValidator.validatePositiveNumber(501, 500, 'Vazão nominal').valid, false);

    // os campos do painel leem os mesmos limites (nada de 0,01–0,3 m fixo no HTML)
    const fontes = [
        '../js/presentation/properties/ConnectionPropertiesPresenter.js',
        '../js/presentation/properties/component/NozzleGeometryFields.js',
        '../js/presentation/properties/component/TankComponentPropertiesPresenter.js',
        '../js/presentation/properties/component/BoundaryComponentPropertiesPresenter.js',
        '../js/presentation/properties/component/PumpComponentPropertiesPresenter.js'
    ].map((arquivo) => fs.readFileSync(new URL(arquivo, import.meta.url), 'utf8'));
    fontes.forEach((texto) => assert.match(texto, /VALIDATION_LIMITS/));
    assert.doesNotMatch(fontes[0], /displayBound\('length', 0\.3\)|displayBound\('length', 500\)/);
    assert.doesNotMatch(fontes[3], /displayBound\('pressure', 10\)/);
});

// --- 12. edição de fluido da fonte -------------------------------------------------------------------------

test('edição do fluido da fonte valida só os campos editados', () => {
    // fluido importado fora da faixa da interface: ρ = 50 kg/m³ e Pv = 12 bar, ambos intactos
    const campo = (value, defaultValue = value) => ({ value, defaultValue });
    const densidade = campo('50');
    const pressaoVapor = campo('12');
    const temperatura = campo('90', '25');

    const resultado = collectEditedFieldValues([
        { key: 'densidade', input: densidade, validate: () => InputValidator.validateDensity(densidade.value, 'Densidade') },
        { key: 'pressaoVaporBar', input: pressaoVapor, validate: () => InputValidator.validatePressure(pressaoVapor.value, 5, 'Pressão de Vapor') },
        { key: 'temperatura', input: temperatura, validate: () => InputValidator.validateNumber(temperatura.value, -20, 200, 'Temperatura') }
    ]);
    assert.deepEqual(resultado.errors, [], 'campos não editados (mesmo fora da faixa) não bloqueiam');
    assert.deepEqual(resultado.values, { temperatura: 90 }, 'só o campo editado vai ao domínio');

    // campo editado e inválido continua sendo recusado, apontando o campo
    densidade.value = '50.5';
    const invalido = collectEditedFieldValues([
        { key: 'densidade', input: densidade, validate: () => InputValidator.validateDensity(densidade.value, 'Densidade') }
    ]);
    assert.equal(invalido.errors.length, 1);
    assert.equal(invalido.errors[0].input, densidade);
    assert.deepEqual(invalido.values, {});

    // entrada ausente é ignorada
    assert.deepEqual(collectEditedFieldValues([{ key: 'x', input: null, validate: () => ({ valid: false }) }]), { values: {}, errors: [] });
});

// --- 13. i18n ----------------------------------------------------------------------------------------------

test('i18n: rótulos de dreno, cano e tanque têm tradução EN (inclusive com unidade no fim)', () => {
    const rotulos = [
        'Contrapressão imposta',
        'Pressão final da rede',
        'Queda na entrada da saída',
        'Perda de entrada (K)',
        'Temperatura do Fluido',
        'Potência hidráulica',
        'Potência no eixo',
        'Desnível Δz'
    ];
    setLanguageSafe('en');
    try {
        rotulos.forEach((rotulo) => {
            assert.notEqual(translateLiteral(rotulo), rotulo, `${rotulo} sem tradução EN`);
        });
        assert.equal(translateLiteral('Contrapressão imposta (kPa (g))'), 'Imposed backpressure (kPa (g))');
        assert.equal(translateLiteral('Temperatura do Fluido (°C)'), 'Fluid temperature (°C)');
        assert.equal(translateLiteral('Cano ideal (L = 0 m): sem perda por atrito'), 'Ideal pipe (L = 0 m): no friction loss');
    } finally {
        setLanguageSafe('pt');
    }
});

// --- 4/8/9. leituras do painel -------------------------------------------------------------------------------

test('potência da bomba: formatação e colunas do exportador', () => {
    assert.equal(formatPumpPowerKw(1.23456), '1.235');
    assert.equal(formatPumpPowerKw(undefined), '0.000');

    const engine = new SistemaSimulacao();
    const bomba = new BombaLogica('P-1', 'P-1', 0, 0);
    // No BEP (72% de 45 L/s, acionamento 100%) não há perda de baixa vazão: P_eixo = P_hid / η máx.
    bomba.acionamentoEfetivo = 100;
    bomba.eficienciaHidraulica = 0.5;
    bomba.fluxoReal = 32.4;
    bomba.cargaGeradaBar = 2;
    engine.add(bomba);
    assert.ok(Math.abs(bomba.getPotenciaHidraulicaKw() - 6.48) < 1e-9);
    assert.ok(Math.abs(bomba.getPotenciaEixoKw() - 12.96) < 1e-9);

    const html = buildExportHtml(engine);
    assert.match(html, /Potência hidráulica da bomba \(kW\)/);
    assert.match(html, /Potência no eixo da bomba \(kW\)/);
});

test('cano ideal: comprimento 0 e K = 0', () => {
    assert.equal(isIdealPipe({ comprimentoM: 0, perdaLocalK: 0 }), true);
    assert.equal(isIdealPipe({ comprimentoM: 2, perdaLocalK: 0 }), false);
    assert.equal(isIdealPipe({ comprimentoM: 0, perdaLocalK: 0.5 }), false);
});

// --- 15. persistência versionada ---------------------------------------------------------------------------------

function criarDocumentoV1() {
    // Arquivo antigo: sem units, sem os campos novos de válvula/trocador e conexão no formato 1 m + extra.
    return {
        type: FLOWCHART_DOCUMENT_TYPE,
        version: 1,
        name: 'planta antiga',
        workspace: {
            config: { usarAlturaRelativa: false },
            components: [
                { id: 'F-1', snapshot: { type: 'source', tag: 'F-1', x: 0, y: 0, properties: { pressaoFonteBar: 2, vazaoMaxima: 40 } } },
                { id: 'V-1', snapshot: { type: 'valve', tag: 'V-1', x: 160, y: 0, properties: { grauAbertura: 100, aberturaEfetiva: 100, cv: 50, perdaLocalK: 0 } } },
                { id: 'H-1', snapshot: { type: 'heat_exchanger', tag: 'H-1', x: 320, y: 0, properties: { perdaLocalK: 3, uaWPorK: 900 } } },
                { id: 'D-1', snapshot: { type: 'sink', tag: 'D-1', x: 480, y: 0, properties: { pressaoSaidaBar: 0 } } }
            ],
            connections: [
                { sourceId: 'F-1', targetId: 'V-1', extraLengthM: 4 },
                { sourceId: 'V-1', targetId: 'H-1', comprimentoM: 2 },
                { sourceId: 'H-1', targetId: 'D-1', comprimentoM: 0 }
            ]
        }
    };
}

test('persistência: documento novo sai na versão 2 com as unidades e idempotente na migração', () => {
    assert.equal(FLOWCHART_DOCUMENT_VERSION, 2);
    const engine = new SistemaSimulacao();
    const documento = withUnits({ pressure: 'bar', flow: 'lps' }, () => createFlowchartDocument(engine));
    assert.equal(documento.version, 2);
    assert.equal(documento.units.pressure, 'bar');
    assert.equal(documento.units.flow, 'lps');
    assert.equal(documento.units.length, 'm');

    const { document: lido } = parseFlowchartDocument(JSON.stringify(documento));
    assert.deepEqual(lido.workspace, documento.workspace, 'documento v2 não é alterado pelo parse');
    assert.deepEqual(lido.units, documento.units);
});

test('persistência: v1 -> v2 preenche o que a época implicava, sem sobrescrever campos presentes', () => {
    const { document: migrado } = parseFlowchartDocument(JSON.stringify(criarDocumentoV1()));
    assert.equal(migrado.version, 2);
    assert.equal(migrado.units, undefined, 'v1 não tem unidades');

    const props = (id) => migrado.workspace.components.find((c) => c.id === id).snapshot.properties;
    assert.equal(props('V-1').unidadeCoeficienteVazao, 'cv');
    assert.equal(props('V-1').atrasoAtuadorS, 0);
    assert.equal(props('H-1').perdaLocal2K, 3, 'K da corrente 2 = o K único do arquivo');
    assert.equal(props('H-1').fatorF, 1);
    assert.equal(props('H-1').volumeInternoL, 0, 'sem volume interno = saída instantânea, como antes');
    assert.equal(props('D-1').usarGeometriaBocal, false);

    const [antiga, comComprimento] = migrado.workspace.connections;
    assert.equal(antiga.comprimentoM, 5, '1 m esquemático + 4 m extra');
    assert.equal('extraLengthM' in antiga, false);
    assert.equal(comComprimento.comprimentoM, 2);

    // um v1 recente que já traz o campo não é alterado
    const recente = criarDocumentoV1();
    recente.workspace.components[1].snapshot.properties.unidadeCoeficienteVazao = 'kv';
    recente.workspace.components[2].snapshot.properties.volumeInternoL = 5;
    const { document: recenteMigrado } = parseFlowchartDocument(recente);
    assert.equal(recenteMigrado.workspace.components[1].snapshot.properties.unidadeCoeficienteVazao, 'kv');
    assert.equal(recenteMigrado.workspace.components[2].snapshot.properties.volumeInternoL, 5);

    // workspace solto (sem envelope) é tratado como v1
    const { document: solto } = parseFlowchartDocument(criarDocumentoV1().workspace);
    assert.equal(solto.version, 2);
    assert.equal(solto.workspace.components[1].snapshot.properties.unidadeCoeficienteVazao, 'cv');

    // versão futura é recusada
    assert.throws(() => migrateFlowchartDocument({ version: 99, workspace: {} }), /mais nova/);
});

test('persistência: arquivo v1 abre com o comportamento antigo; unidades salvas são restauradas', () => {
    const engine = new SistemaSimulacao();
    assert.equal(restoreFlowchartDocument(engine, JSON.stringify(criarDocumentoV1())).restored, true);

    const valvula = engine.componentes.find((c) => c instanceof ValvulaLogica);
    const trocador = engine.componentes.find((c) => c instanceof TrocadorCalorLogico);
    // A opção de estrangulamento extra foi removida (contava a perda duas vezes): arquivos antigos
    // abrem com a perda só do Cv efetivo e do K.
    const parametrosValvula = valvula.getParametrosHidraulicos();
    assert.ok(Math.abs(parametrosValvula.localLossCoeff - parametrosValvula.lossFromCv) < 1e-12);
    assert.equal(trocador.volumeInternoL, 0);
    assert.equal(trocador.perdaLocal2K, 3);
    assert.equal(trocador.fatorF, 1);
    assert.equal(engine.conexoes[0].comprimentoM, 5);
    assert.ok(engine.componentes.some((c) => c instanceof FonteLogica));
    assert.ok(engine.componentes.some((c) => c instanceof DrenoLogico));

    // v1 sem unidades: preferências atuais permanecem
    withUnits({ pressure: 'psi', temperature: 'k' }, () => {
        restoreFlowchartDocument(new SistemaSimulacao(), JSON.stringify(criarDocumentoV1()));
        assert.equal(getUnitPreferences().pressure, 'psi');
        assert.equal(getUnitPreferences().temperature, 'k');
    });

    // v2 com unidades: salvar -> mudar preferências -> abrir devolve as unidades salvas
    const salvo = withUnits({ pressure: 'barabs', flow: 'gpm', length: 'ft' }, () => createFlowchartDocument(engine));
    withUnits({ pressure: 'kpa', flow: 'm3h', length: 'm' }, () => {
        restoreFlowchartDocument(new SistemaSimulacao(), JSON.stringify(salvo));
        const unidades = getUnitPreferences();
        assert.equal(unidades.pressure, 'barabs');
        assert.equal(unidades.flow, 'gpm');
        assert.equal(unidades.length, 'ft');
    });
});

// --- 15b. estado do PI de nível sobrevive a arquivo, desfazer e copiar/colar ------------------------------------

const ESTADO_PI_EXEMPLO = Object.freeze({ integral: -0.0473, lastError: -0.0488, derivative: -0.0236, resting: false });
const ESTADO_PI_ZERADO = Object.freeze({ integral: 0, lastError: 0, derivative: 0, resting: false });

function criarTanqueComPi(estado = ESTADO_PI_EXEMPLO) {
    const tanque = new TanqueLogico('T-pi', 'T-pi', 0, 0);
    tanque.kp = 5;
    tanque.ki = 0.8;
    // setpointAtivo fica desligado: sem válvulas ligadas, garantirConsistenciaControleNivel() o desativaria e zeraria o PI.
    assert.equal(tanque.setEstadoControleNivel({ ...estado }), true);
    return tanque;
}

test('estado do PI de nível: getter devolve cópia e o setter valida (inválido/ausente = zerado)', () => {
    const tanque = criarTanqueComPi();
    const copia = tanque.getEstadoControleNivel();
    assert.deepEqual(copia, ESTADO_PI_EXEMPLO);
    copia.integral = 99;
    assert.equal(tanque.getEstadoControleNivel().integral, ESTADO_PI_EXEMPLO.integral, 'cópia não alias o estado interno');

    [undefined, null, 'x', {}, { ...ESTADO_PI_EXEMPLO, integral: Number.NaN }, { ...ESTADO_PI_EXEMPLO, lastError: Infinity },
        { ...ESTADO_PI_EXEMPLO, derivative: '1' }, { ...ESTADO_PI_EXEMPLO, resting: 1 }].forEach((invalido) => {
        const t = criarTanqueComPi();
        assert.equal(t.setEstadoControleNivel(invalido), false);
        assert.deepEqual(t.getEstadoControleNivel(), ESTADO_PI_ZERADO);
    });

    const emRepouso = criarTanqueComPi({ ...ESTADO_PI_EXEMPLO, resting: true });
    assert.equal(emRepouso.getEstadoControleNivel().resting, true);
});

test('estado do PI de nível: round-trip de arquivo preserva o estado e arquivo sem o campo abre zerado', () => {
    const engine = new SistemaSimulacao();
    engine.add(criarTanqueComPi());

    const documento = JSON.parse(JSON.stringify(createFlowchartDocument(engine)));
    assert.deepEqual(documento.workspace.components[0].snapshot.estadoControleNivel, ESTADO_PI_EXEMPLO);
    assert.equal(documento.version, 2, 'campo opcional: sem mudança de versão');

    const restaurado = new SistemaSimulacao();
    assert.equal(restoreFlowchartDocument(restaurado, documento).restored, true);
    assert.deepEqual(restaurado.componentes[0].getEstadoControleNivel(), ESTADO_PI_EXEMPLO);

    // arquivo gravado antes do campo existir: PI zerado, como antes
    const antigo = JSON.parse(JSON.stringify(documento));
    delete antigo.workspace.components[0].snapshot.estadoControleNivel;
    const aberto = new SistemaSimulacao();
    assert.equal(restoreFlowchartDocument(aberto, antigo).restored, true);
    assert.deepEqual(aberto.componentes[0].getEstadoControleNivel(), ESTADO_PI_ZERADO);

    // campo corrompido: também zerado, sem derrubar a abertura
    const corrompido = JSON.parse(JSON.stringify(documento));
    corrompido.workspace.components[0].snapshot.estadoControleNivel = { integral: 'abc', resting: 'sim' };
    const aberto2 = new SistemaSimulacao();
    assert.equal(restoreFlowchartDocument(aberto2, corrompido).restored, true);
    assert.deepEqual(aberto2.componentes[0].getEstadoControleNivel(), ESTADO_PI_ZERADO);
});

test('estado do PI de nível: desfazer (snapshot do workspace) e copiar/colar levam o estado', () => {
    const engine = new SistemaSimulacao();
    const tanque = criarTanqueComPi();
    engine.add(tanque);

    // O desfazer do navegador usa createWorkspaceSnapshot + applyComponentClipboardSnapshot (restoreWorkspaceSnapshot).
    const workspace = JSON.parse(JSON.stringify(createWorkspaceSnapshot(engine)));
    const entrada = workspace.components[0];
    const refeito = applyComponentClipboardSnapshot(entrada.snapshot, new TanqueLogico(entrada.id, entrada.snapshot.tag, 0, 0));
    assert.deepEqual(refeito.getEstadoControleNivel(), ESTADO_PI_EXEMPLO);

    // Mudanças posteriores no tanque original não vazam para o snapshot já gravado.
    tanque.resetControlador();
    assert.deepEqual(refeito.getEstadoControleNivel(), ESTADO_PI_EXEMPLO);

    // Copiar/colar usa o mesmo snapshot: a cópia nasce com o estado do original (volume e ganhos também são copiados).
    const colado = applyComponentClipboardSnapshot(
        createComponentClipboardSnapshot(criarTanqueComPi()),
        new TanqueLogico('T-colado', 'T-colado', 0, 0)
    );
    assert.deepEqual(colado.getEstadoControleNivel(), ESTADO_PI_EXEMPLO);
    assert.equal(colado.kp, 5);
});

// --- 16. contexto do painel do cano ------------------------------------------------------------------------------

test('painel do cano: canos paralelos (mesma origem e destino) têm contextos distintos', () => {
    const store = createPropertyPanelContextStore({});
    const a = { id: 'conn-0001', sourceId: 'F', targetId: 'D' };
    const b = { id: 'conn-0002', sourceId: 'F', targetId: 'D' };
    assert.notEqual(store.getContextKey(null, a), store.getContextKey(null, b));
    assert.equal(store.getContextKey(null, a), store.getContextKey(null, { ...a }), 'mesma conexão, mesma chave');
    assert.equal(store.getContextKey({ id: 'P-1' }, null), 'component:P-1');
    assert.equal(store.getContextKey(), 'default');
});

// --- 17. exportador -----------------------------------------------------------------------------------------------

test('exportador: toda coluna de pressão em bar tem tipo declarado e a classificação não mudou', () => {
    const colunasBar = [...COMPONENT_COLUMNS, ...CONNECTION_COLUMNS].filter((coluna) => coluna.includes('(bar)'));
    assert.ok(colunasBar.length > 10);
    colunasBar.forEach((coluna) => {
        assert.ok(['gauge', 'absolute', 'difference'].includes(PRESSURE_COLUMN_KINDS[coluna]), `${coluna} sem tipo declarado`);
    });
    Object.keys(PRESSURE_COLUMN_KINDS).forEach((coluna) => {
        assert.ok(colunasBar.includes(coluna), `${coluna} declarada mas não exportada`);
    });

    // classificação anterior (por regex no nome): a saída atual tem de ser a mesma
    const categoriaPorRegex = (coluna) => {
        if (/Pressão de vapor|Pressão atmosférica/.test(coluna)) return 'pressureBaseAbs';
        return /Queda|Delta P|Perda|Carga gerada|Pressão máxima da bomba/.test(coluna) ? 'pressureDiff' : 'pressure';
    };
    colunasBar.forEach((coluna) => {
        assert.equal(getUnitRule(coluna).category, categoriaPorRegex(coluna), coluna);
    });

    assert.equal(getUnitRule('Pressão de vapor (bar)').category, 'pressureBaseAbs');
    assert.equal(getUnitRule('Carga gerada (bar)').category, 'pressureDiff');
    assert.equal(getUnitRule('Pressão de sucção (bar)').category, 'pressure');
    assert.equal(getUnitRule('Potência no eixo da bomba (kW)'), null);
});

test('export: coluna "Preset do fluido" mostra o nome do preset (PT e EN), não o id', () => {
    const engine = new SistemaSimulacao();
    const fonte = new FonteLogica('F-preset', 'F-preset', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    engine.add(fonte);
    const celula = (html) => html.match(/<td>(Água|Water|agua|Personalizado|Custom)<\/td>/)?.[1];

    try {
        assert.equal(celula(buildExportHtml(engine)), 'Água');
        setLanguageSafe('en');
        assert.equal(celula(buildExportHtml(engine)), 'Water');
        setLanguageSafe('pt');
        fonte.fluidoEntrada.nome = 'Óleo leve'; // arquivo antigo: id de preset com outro fluido
        assert.equal(celula(buildExportHtml(engine)), 'Personalizado');
    } finally {
        setLanguageSafe('pt');
    }
});

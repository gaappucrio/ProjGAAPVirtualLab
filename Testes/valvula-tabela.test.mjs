// Característica da válvula por tabela (abertura % × Kv/Kvmáx %), a opção DataTable do DWSIM.
// O Valve.vb do DWSIM interpola RationalWithoutPoles(X, X): passa a coluna de abertura nos dois
// argumentos e ignora a de Kv, então lá a "tabela" sempre dá uma válvula linear. O GAAP usa a coluna Kv.
import assert from 'node:assert/strict';
import test from 'node:test';

import { SistemaSimulacao } from '../js/application/engine/SimulationEngine.js';
import { ConnectionModel } from '../js/domain/models/ConnectionModel.js';
import { DrenoLogico } from '../js/domain/components/DrenoLogico.js';
import { FonteLogica } from '../js/domain/components/FonteLogica.js';
import {
    ValvulaLogica,
    interpolarTabelaCaracteristica,
    normalizarTabelaCaracteristica
} from '../js/domain/components/ValvulaLogica.js';
import {
    applyComponentClipboardSnapshot,
    createComponentClipboardSnapshot
} from '../js/presentation/controllers/ClipboardController.js';
import { buildExportHtml } from '../js/presentation/export/SimulationDataExporter.js';
import { InputValidator } from '../js/presentation/validation/InputValidator.js';

// Tabela de igual porcentagem aproximada (a mesma usada para mostrar o bug do DWSIM).
const TABELA = [[0, 0], [10, 1.5], [20, 3], [30, 5], [50, 12], [70, 28], [90, 65], [100, 100]];

function approx(actual, expected, tolerance, label) {
    assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: esperado ${expected} ± ${tolerance}, obtido ${actual}`);
}

function valvulaComTabela(tabela = TABELA) {
    const valvula = new ValvulaLogica('V-tab', 'V-tab', 0, 0);
    valvula.setTipoCaracteristica('table');
    assert.equal(valvula.setTabelaCaracteristica(tabela), true);
    return valvula;
}

test('tabela: normaliza, ordena e recusa tabela inválida', () => {
    assert.deepEqual(normalizarTabelaCaracteristica([[100, 100], [0, 0], [50, 20]]), [
        { aberturaPct: 0, coeficientePct: 0 },
        { aberturaPct: 50, coeficientePct: 20 },
        { aberturaPct: 100, coeficientePct: 100 }
    ], 'ordena pela abertura');
    assert.equal(normalizarTabelaCaracteristica([[50, 20]]), null, 'um ponto só');
    assert.equal(normalizarTabelaCaracteristica([[0, 0], [50, 20], [50, 30]]), null, 'abertura repetida');
    assert.equal(normalizarTabelaCaracteristica([[0, 0], [100, 120]]), null, 'Kv acima de 100%');
    assert.equal(normalizarTabelaCaracteristica([[-5, 0], [100, 100]]), null, 'abertura negativa');
    assert.equal(normalizarTabelaCaracteristica([[0, 0], [100, Number.NaN]]), null, 'valor não numérico');
    assert.equal(normalizarTabelaCaracteristica(Array.from({ length: 101 }, (_, i) => [i, i])), null, 'mais de 100 pontos');

    const valvula = valvulaComTabela();
    assert.equal(valvula.setTabelaCaracteristica([[10, 5]]), false, 'tabela inválida é recusada');
    assert.equal(valvula.getTabelaCaracteristica().length, TABELA.length, 'e a tabela anterior fica');
});

test('tabela: Kv efetivo segue a coluna Kv/Kvmáx com interpolação linear (não a abertura, como no DWSIM)', () => {
    const valvula = valvulaComTabela();
    const fator = (abertura) => valvula.getCharacteristicFactor(abertura / 100);
    approx(fator(50), 0.12, 1e-12, 'no ponto da tabela');
    approx(fator(60), 0.20, 1e-12, 'meio do caminho entre 50 (12%) e 70 (28%)');
    approx(fator(95), 0.825, 1e-12, 'entre 90 (65%) e 100 (100%)');
    approx(fator(100), 1, 1e-12, 'aberta');
    assert.equal(fator(0), 0, 'fechada');

    valvula.aberturaEfetiva = 60;
    approx(valvula.getParametrosHidraulicos().effectiveCv, valvula.cv * 0.20, 1e-9, 'Cv efetivo = Cv · Kv/Kvmáx');

    // Fora da faixa da tabela vale o ponto da ponta.
    const parcial = normalizarTabelaCaracteristica([[20, 10], [80, 90]]);
    assert.equal(interpolarTabelaCaracteristica(parcial, 5), 10);
    assert.equal(interpolarTabelaCaracteristica(parcial, 95), 90);
});

test('tabela: muda a vazão na rede em relação à linear na mesma abertura', () => {
    const vazaoCom = (configurar) => {
        const engine = new SistemaSimulacao();
        engine.isRunning = true;
        engine.usarAlturaRelativa = false;
        const fonte = new FonteLogica('F', 'F', 0, 0);
        fonte.pressaoFonteBar = 2;
        fonte.vazaoMaxima = 1000;
        const valvula = new ValvulaLogica('V', 'V', 100, 0);
        const dreno = new DrenoLogico('D', 'D', 200, 0);
        dreno.pressaoSaidaBar = 0;
        [fonte, valvula, dreno].forEach((c) => engine.add(c));
        fonte.conectarSaida(valvula);
        engine.addConnection(new ConnectionModel({ sourceId: fonte.id, targetId: valvula.id }));
        valvula.conectarSaida(dreno);
        engine.addConnection(new ConnectionModel({ sourceId: valvula.id, targetId: dreno.id }));
        valvula.aplicarPerfilCaracteristica('custom');
        valvula.setCoeficienteVazaoCv(20);
        configurar(valvula);
        valvula.setAbertura(50);
        for (let i = 0; i < 50; i += 1) engine.tickPipeline.advance(0.1);
        return valvula.fluxoReal;
    };
    const linear = vazaoCom((v) => v.setTipoCaracteristica('linear'));
    const tabela = vazaoCom((v) => { v.setTipoCaracteristica('table'); v.setTabelaCaracteristica(TABELA); });
    // Sem perdas no cano, Q ∝ Kv efetivo: 12% da tabela contra 50% da linear.
    approx(tabela / linear, 0.12 / 0.5, 1e-3, `razão das vazões (tabela ${tabela}, linear ${linear})`);
});

test('tabela: vai no snapshot (copiar/colar, arquivo) e volta depois do controle de nível', () => {
    const original = valvulaComTabela();
    const copia = applyComponentClipboardSnapshot(createComponentClipboardSnapshot(original), new ValvulaLogica('V-c', 'V-c', 0, 0));
    assert.equal(copia.tipoCaracteristica, 'table');
    assert.deepEqual(copia.getTabelaCaracteristica(), original.getTabelaCaracteristica());
    copia.tabelaCaracteristica[0].coeficientePct = 50;
    assert.equal(original.getTabelaCaracteristica()[0].coeficientePct, 0, 'cópia independente');

    // Arquivo antigo, sem o campo: tabela padrão (reta).
    const antiga = applyComponentClipboardSnapshot({ type: 'valve', tag: 'V-a', properties: { cv: 100 } }, new ValvulaLogica('V-a', 'V-a', 0, 0));
    assert.deepEqual(antiga.getTabelaCaracteristica(), [
        { aberturaPct: 0, coeficientePct: 0 },
        { aberturaPct: 100, coeficientePct: 100 }
    ]);

    const controlada = valvulaComTabela();
    controlada.aplicarControleNivel({ abertura: 30, ownerId: 'T' });
    controlada.tabelaCaracteristica = [{ aberturaPct: 0, coeficientePct: 0 }, { aberturaPct: 100, coeficientePct: 100 }];
    controlada.liberarControleNivel('T');
    assert.deepEqual(controlada.getTabelaCaracteristica(), normalizarTabelaCaracteristica(TABELA), 'controle de nível restaura a tabela manual');
});

test('tabela: o editor aceita ";", tabulação, espaço e vírgula decimal e recusa texto inválido', () => {
    const ok = InputValidator.validateValveCharacteristicTable('0; 0\n50\t12,5\n\n100 100\n');
    assert.equal(ok.valid, true);
    assert.deepEqual(ok.value.map((p) => [p.aberturaPct, p.coeficientePct]), [[0, 0], [50, 12.5], [100, 100]]);
    assert.equal(InputValidator.validateValveCharacteristicTable('0; 0; 3\n100; 100').valid, false, 'três colunas');
    assert.equal(InputValidator.validateValveCharacteristicTable('0; abc\n100; 100').valid, false, 'texto');
    assert.equal(InputValidator.validateValveCharacteristicTable('50; 20').valid, false, 'um ponto');
});

test('tabela: exportação leva os pontos só para a válvula com tabela', () => {
    const engine = new SistemaSimulacao();
    engine.add(valvulaComTabela([[0, 0], [30, 10], [100, 100]]));
    const linear = new ValvulaLogica('V-lin', 'V-lin', 100, 0);
    linear.setTipoCaracteristica('linear');
    engine.add(linear);
    const html = buildExportHtml(engine);
    assert.match(html, /Tabela da característica/);
    assert.match(html, /0: 0; 30: 10; 100: 100/);
});

test('tabela: painel mostra o editor com <label> só na característica por tabela', async () => {
    const { setPresentationEngine } = await import('../js/presentation/context/PresentationEngineContext.js');
    const { VALVE_PROPERTIES_PRESENTER } = await import('../js/presentation/properties/component/ValveComponentPropertiesPresenter.js');
    const prevDoc = global.document;
    try {
        global.document = { body: { classList: { contains: () => false } } };
        setPresentationEngine(new SistemaSimulacao());
        const valvula = valvulaComTabela([[0, 0], [50, 12.5], [100, 100]]);
        valvula.aplicarPerfilCaracteristica('custom');
        const html = VALVE_PROPERTIES_PRESENTER.render(valvula);
        assert.match(html, /<label for="input-tabela-caracteristica-valvula"/, 'label associado ao textarea');
        assert.match(html, /id="grupo-tabela-caracteristica-valvula" style=""/, 'visível na tabela');
        assert.match(html, /<textarea id="input-tabela-caracteristica-valvula"[^>]*>0; 0\n50; 12.5\n100; 100<\/textarea>/);
        assert.match(html, /data-value="table"/, 'opção Tabela no seletor');

        valvula.setTipoCaracteristica('linear');
        assert.match(VALVE_PROPERTIES_PRESENTER.render(valvula), /id="grupo-tabela-caracteristica-valvula" style="display:none;"/, 'escondido fora da tabela');
    } finally {
        global.document = prevDoc;
    }
});

test('tabela: snapshot com tabela inválida (arquivo editado à mão) vira a reta padrão', () => {
    const valvula = applyComponentClipboardSnapshot(
        { type: 'valve', tag: 'V-x', properties: { tipoCaracteristica: 'table', tabelaCaracteristica: [[50, 20]] } },
        new ValvulaLogica('V-x', 'V-x', 0, 0)
    );
    assert.deepEqual(valvula.tabelaCaracteristica, [
        { aberturaPct: 0, coeficientePct: 0 },
        { aberturaPct: 100, coeficientePct: 100 }
    ]);
    assert.deepEqual(createComponentClipboardSnapshot(valvula).properties.tabelaCaracteristica, valvula.tabelaCaracteristica, 'não regrava o inválido');
});

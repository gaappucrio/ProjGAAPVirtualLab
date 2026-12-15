// Bomba em shutoff e baixa vazão: curva de potência com P0 > 0 (η = P_hid/P_eixo vai a 0 em Q = 0)
// e aviso de aquecimento pelas perdas, ΔT = (P_eixo − P_hid)/(ṁ·cp), com o NPSHa do líquido aquecido.
import assert from 'node:assert/strict';
import test from 'node:test';

import { SistemaSimulacao } from '../js/application/engine/SimulationEngine.js';
import { ConnectionModel } from '../js/domain/models/ConnectionModel.js';
import { BombaLogica, POTENCIA_SHUTOFF_FRACAO_PADRAO } from '../js/domain/components/BombaLogica.js';
import { DrenoLogico } from '../js/domain/components/DrenoLogico.js';
import { TanqueLogico } from '../js/domain/components/TanqueLogico.js';
import { ValvulaLogica } from '../js/domain/components/ValvulaLogica.js';
import { calculateVaporPressureAtTemp, createFluidoFromProperties } from '../js/domain/components/Fluido.js';
import {
    applyComponentClipboardSnapshot,
    createComponentClipboardSnapshot
} from '../js/presentation/controllers/ClipboardController.js';
import { describeSolverDiagnostics } from '../js/presentation/controllers/NetworkDiagnosticsController.js';
import { buildExportHtml } from '../js/presentation/export/SimulationDataExporter.js';
import { buildPumpDwsimJsonData } from '../js/presentation/export/PumpDwsimJsonExporter.js';
import { setLanguage } from '../js/presentation/i18n/LanguageManager.js';
import { checkInvariants } from '../js/debug/InvariantChecker.js';

function approx(actual, expected, tolerance, label) {
    assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: esperado ${expected} ± ${tolerance}, obtido ${actual}`);
}

function ligar(engine, origem, destino) {
    origem.conectarSaida(destino);
    engine.addConnection(new ConnectionModel({ sourceId: origem.id, targetId: destino.id, comprimentoM: 5 }));
}

// Tanque → bomba → válvula → dreno; com desnível > 0 a bomba fica acima do tanque (altura relativa ligada).
function montar({ abertura, desnivelM = 0, fracao = POTENCIA_SHUTOFF_FRACAO_PADRAO, modoCurva = 'curva' }) {
    const engine = new SistemaSimulacao();
    engine.isRunning = true;
    engine.usarAlturaRelativa = desnivelM > 0;
    const yBomba = 400 - (desnivelM * 80);
    const tanque = new TanqueLogico('T', 'T', 0, 400);
    const bomba = new BombaLogica('B', 'B', 200, yBomba);
    const valvula = new ValvulaLogica('V', 'V', 400, yBomba);
    const dreno = new DrenoLogico('D', 'D', 600, yBomba);
    [tanque, bomba, valvula, dreno].forEach((c) => engine.add(c));
    tanque.capacidadeMaxima = 1000;
    tanque.volumeAtual = 500;
    ligar(engine, tanque, bomba);
    ligar(engine, bomba, valvula);
    ligar(engine, valvula, dreno);
    bomba.potenciaShutoffFracao = fracao;
    bomba.modoCurva = modoCurva;
    valvula.setAbertura(abertura);
    bomba.setAcionamento(100);
    for (let i = 0; i < 100; i += 1) engine.tickPipeline.advance(0.1);
    const codigos = engine.globalHydraulicSolver.getMetrics().lastDiagnostics.map((d) => d.code);
    return { engine, bomba, codigos };
}

test('curva de potência: P0 = fração × P_BEP no shutoff, η = 0 em Q = 0 e η máx. intacta no BEP', () => {
    const bomba = new BombaLogica('B', 'B', 0, 0);
    const pBep = bomba.getPotenciaBepKw(1, 1000);
    const qBep = 45 * 0.72;
    approx(bomba.getCurvaPotenciaEixoKw(0, 1, 1000), POTENCIA_SHUTOFF_FRACAO_PADRAO * pBep, 1e-9, 'P no shutoff');
    approx(bomba.getCurvaPotenciaEixoKw(qBep, 1, 1000), pBep, 1e-9, 'P no BEP');
    assert.equal(bomba.getCurvaEficiencia(0, 1), 0, 'η no shutoff');
    approx(bomba.getCurvaEficiencia(qBep, 1), bomba.eficienciaHidraulica, 1e-12, 'η máx. no BEP');
    for (let q = 0; q <= 50; q += 0.5) {
        const eta = bomba.getCurvaEficiencia(q, 1);
        assert.ok(eta <= bomba.eficienciaHidraulica + 1e-12, `η(${q}) acima do máximo`);
        // Consistência: P_eixo da curva × η = P_hid da curva.
        const pHid = bomba.getPotenciaHidraulicaKw(q, bomba.getCurvaPressaoBar(q, 1, 1000));
        approx(bomba.getCurvaPotenciaEixoKw(q, 1, 1000) * eta, pHid, 1e-9, `P_eixo·η = P_hid em ${q} L/s`);
    }
    // Leis de afinidade: com metade da rotação, P0 cai com n³.
    approx(bomba.getCurvaPotenciaEixoKw(0, 0.5, 1000), bomba.getCurvaPotenciaEixoKw(0, 1, 1000) / 8, 1e-9, 'P0 ∝ n³');
});

test('curva de potência: fração 0 e ΔP fixo reproduzem o modelo antigo (sem perda de baixa vazão)', () => {
    const bomba = new BombaLogica('B', 'B', 0, 0);
    bomba.potenciaShutoffFracao = 0;
    for (const q of [0, 5, 20, 40]) approx(bomba.getCurvaEficiencia(q, 1), bomba.getCurvaEficienciaBase(q, 1), 1e-12, `η(${q}) sem P0`);
    assert.equal(bomba.getCurvaPotenciaEixoKw(0, 1, 1000), 0);
    bomba.potenciaShutoffFracao = 0.5;
    bomba.modoCurva = 'dpFixo';
    assert.equal(bomba.getPerdaBaixaVazaoKw(0, 1), 0, 'ΔP fixo não tem BEP');
    assert.equal(bomba.getCurvaEficiencia(0, 1), bomba.eficienciaHidraulica);
});

test('shutoff na rede: a bomba ligada consome P0, aquece o líquido parado e o solver avisa', () => {
    const { bomba, codigos } = montar({ abertura: 0 });
    approx(bomba.fluxoReal, 0, 1e-6, 'sem vazão');
    approx(bomba.getPotenciaEixoKw(), POTENCIA_SHUTOFF_FRACAO_PADRAO * bomba.getPotenciaBepKw(1), 1e-6, 'P_eixo = P0');
    assert.equal(bomba.getCondicaoTermica(), 'shutoff');
    assert.ok(codigos.includes('pump_shutoff'), `aviso de shutoff: ${codigos}`);
    assert.match(describeSolverDiagnostics([{ code: 'pump_shutoff', componentTags: ['B'] }])[0].message, /sem vazão em B/);
});

test('shutoff: estado finito para o InvariantChecker e sem aviso quando a bomba não consome nada parada', () => {
    const { engine, bomba } = montar({ abertura: 0 });
    assert.equal(bomba.elevacaoTemperaturaPerdasC, null, 'ΔT não finito vira null');
    assert.deepEqual(checkInvariants(engine).filter((v) => v.regra === 'NAO_FINITO'), []);

    for (const opcoes of [{ fracao: 0 }, { modoCurva: 'dpFixo' }]) {
        const caso = montar({ abertura: 0, ...opcoes });
        assert.equal(caso.bomba.getPotenciaEixoKw(), 0, `P_eixo 0 (${JSON.stringify(opcoes)})`);
        assert.equal(caso.bomba.getCondicaoTermica(), 'ok');
        assert.ok(!caso.codigos.includes('pump_shutoff'), `${caso.codigos}`);
    }
});

test('shutoff: editar a bomba com a simulação pausada não deixa o aviso térmico velho', () => {
    const { engine, bomba } = montar({ abertura: 0 });
    assert.equal(bomba.getCondicaoTermica(), 'shutoff');
    engine.isRunning = false;
    bomba.potenciaShutoffFracao = 0;
    bomba.recalcularMetricasDerivadasCurva();
    assert.equal(bomba.getCondicaoTermica(), 'ok', 'fração 0 não consome nada parada');

    const outra = montar({ abertura: 0 });
    outra.engine.resetHydraulicState();
    assert.equal(outra.bomba.getCondicaoTermica(), 'ok', 'reset hidráulico limpa o estado térmico');
});

test('operação normal: ΔT pelas perdas é centésimos de grau e não há aviso; altura relativa só muda o NPSHa', () => {
    const { bomba, codigos } = montar({ abertura: 100 });
    assert.ok(bomba.fluxoReal > 30);
    assert.ok(bomba.elevacaoTemperaturaPerdasC > 0 && bomba.elevacaoTemperaturaPerdasC < 0.05, `ΔT ${bomba.elevacaoTemperaturaPerdasC}`);
    // ΔT = (P_eixo − P_hid)/(ṁ·cp), água a 25 °C.
    const perdasW = bomba.getPotenciaPerdasKw() * 1000;
    approx(bomba.elevacaoTemperaturaPerdasC, perdasW / ((bomba.fluxoReal / 1000) * bomba.densidadeOperacaoKgM3 * 4182), 0.002, 'ΔT pelo balanço');
    assert.equal(bomba.getCondicaoTermica(), 'ok');
    assert.ok(!codigos.includes('pump_shutoff') && !codigos.includes('pump_low_flow_heating'), `${codigos}`);

    const acima = montar({ abertura: 0, desnivelM: 3 }).bomba;
    assert.equal(acima.getCondicaoTermica(), 'shutoff', 'bomba acima do tanque em shutoff também avisa');
    assert.ok(acima.npshDisponivelM < montar({ abertura: 0 }).bomba.npshDisponivelM - 2.5, 'NPSHa ~3 m menor com 3 m de desnível');
});

test('vazão mínima térmica: NPSHa frio basta, o do líquido aquecido pelas perdas não', () => {
    const engine = new SistemaSimulacao();
    const bomba = new BombaLogica('B', 'B', 0, 0);
    const fluido = createFluidoFromProperties({ temperatura: 90 });
    const solver = engine.globalHydraulicSolver;
    const link = { component: bomba, drive: 1, density: fluido.densidade, fluid: fluido };
    const vazaoLps = 0.5;
    // Sucção ajustada para o NPSHa frio ficar 0,1 m acima do NPSHr.
    const npshRequeridoM = bomba.getCurvaNpshRequeridoM(vazaoLps, 1);
    const pVapor = calculateVaporPressureAtTemp(fluido, 90);
    const npshFrioM = npshRequeridoM + 0.1;
    const succaoBar = pVapor + ((npshFrioM * fluido.densidade * 9.81) / 1e5) - fluido.pressaoAtmosfericaBar;
    const quente = solver.evaluatePumpHeating(link, vazaoLps, succaoBar, npshFrioM, npshRequeridoM);
    assert.ok(quente.deltaTC > 1, `ΔT a 0,5 L/s: ${quente.deltaTC}`);
    assert.ok(quente.npshHeatedM < npshRequeridoM, `NPSHa aquecido ${quente.npshHeatedM} < NPSHr ${npshRequeridoM}`);
    assert.equal(quente.condition, 'aquecimento');
    // Na vazão do BEP, o ΔT é pequeno e o NPSH aquecido ainda basta.
    const bep = solver.evaluatePumpHeating(link, 32.4, succaoBar, npshFrioM, npshRequeridoM);
    assert.equal(bep.condition, 'ok');
});

test('potência no shutoff vai no arquivo e na exportação; curva DWSIM exportada tem P0 e volta no import', async () => {
    const bomba = new BombaLogica('B', 'B', 0, 0);
    bomba.potenciaShutoffFracao = 0.3;
    const copia = applyComponentClipboardSnapshot(createComponentClipboardSnapshot(bomba), new BombaLogica('C', 'C', 0, 0));
    assert.equal(copia.potenciaShutoffFracao, 0.3);
    // Arquivo salvo antes da mudança abre no estado em que foi salvo: sem P0.
    const antiga = applyComponentClipboardSnapshot({ type: 'pump', tag: 'X', properties: {} }, new BombaLogica('X', 'X', 0, 0));
    assert.equal(antiga.potenciaShutoffFracao, 0, 'arquivo antigo abre com fração 0');
    assert.equal(antiga.getCurvaPotenciaEixoKw(0, 1, 1000), 0, 'arquivo antigo: shutoff sem potência, como antes');

    const engine = new SistemaSimulacao();
    engine.add(bomba);
    const html = buildExportHtml(engine);
    assert.match(html, /Potência no shutoff \/ potência no BEP/);
    assert.match(html, /Delta T pelas perdas da bomba/);
    assert.match(html, /Condição térmica da bomba/);
    try {
        setLanguage('en');
        const htmlEn = buildExportHtml(engine);
        assert.match(htmlEn, /Pump thermal condition/);
        assert.match(htmlEn, /Shutoff power \/ BEP power/);
        assert.match(buildExportHtml(montar({ abertura: 0 }).engine), /Shutoff \(running with no flow\)/, 'valor da condição traduzido');
    } finally {
        setLanguage('pt');
    }
    for (const valor of [-1, null, '', 'abc', 3]) {
        const invalida = applyComponentClipboardSnapshot({ type: 'pump', tag: 'Y', properties: { potenciaShutoffFracao: valor } }, new BombaLogica('Y', 'Y', 0, 0));
        assert.equal(invalida.potenciaShutoffFracao, POTENCIA_SHUTOFF_FRACAO_PADRAO, `fração inválida ${JSON.stringify(valor)} volta ao padrão`);
    }

    // Documento v1 (workspace solto) migrado: a bomba sem o campo abre com fração 0.
    const { migrateFlowchartDocument } = await import('../js/presentation/flowchart/FlowchartPersistence.js');
    const migrado = migrateFlowchartDocument({ version: 1, workspace: { components: [{ snapshot: { type: 'pump', tag: 'P', properties: {} } }], connections: [] } });
    assert.equal(migrado.workspace.components[0].snapshot.properties.potenciaShutoffFracao, 0, 'migração v1 -> v2');

    const dados = buildPumpDwsimJsonData(null, bomba);
    approx(dados.CurvePower.Y[0], 0.3 * bomba.getPotenciaBepKw(1, 1000), 1e-5, 'P(0) exportado');
    assert.equal(dados.CurveEfficiency.Y[0], 0.1, 'η(0) exportada com piso de 0,1% (o Pump.vb recusa η <= 0)');
});

test('painel: campo da potência no shutoff com <label> e escondido no ΔP fixo; leitura do aquecimento', async () => {
    const { setPresentationEngine } = await import('../js/presentation/context/PresentationEngineContext.js');
    const { PUMP_PROPERTIES_PRESENTER } = await import('../js/presentation/properties/component/PumpComponentPropertiesPresenter.js');
    const { formatPumpLossHeating } = await import('../js/presentation/properties/PropertyValueFormatters.js');
    const prevDoc = global.document;
    try {
        global.document = { body: { classList: { contains: () => false } } };
        setPresentationEngine(new SistemaSimulacao());
        const bomba = new BombaLogica('B', 'B', 0, 0);
        const html = PUMP_PROPERTIES_PRESENTER.render(bomba);
        assert.match(html, /<label for="input-potencia-shutoff-bomba"/);
        assert.match(html, /id="input-potencia-shutoff-bomba"[^>]*value="45"/);
        assert.match(html, /id="grp-potencia-shutoff-bomba" style="display:block;"/);
        assert.match(html, /<label for="disp-aquecimento-bomba"/);
        bomba.modoCurva = 'dpFixo';
        assert.match(PUMP_PROPERTIES_PRESENTER.render(bomba), /id="grp-potencia-shutoff-bomba" style="display:none;"/);

        bomba.condicaoTermica = 'shutoff';
        assert.match(formatPumpLossHeating(bomba), /Shutoff/);
        bomba.condicaoTermica = 'aquecimento';
        bomba.elevacaoTemperaturaPerdasC = 3.456;
        assert.match(formatPumpLossHeating(bomba), /^\+3\.46 °C \(NPSH insuficiente/);
    } finally {
        global.document = prevDoc;
    }
});

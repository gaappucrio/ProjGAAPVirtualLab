import assert from 'node:assert/strict';
import test from 'node:test';

import fs from 'node:fs';
import path from 'node:path';

import { SistemaSimulacao, FLUID_PRESETS } from '../js/application/engine/SimulationEngine.js';
import { ConnectionModel } from '../js/domain/models/ConnectionModel.js';
import { BombaLogica } from '../js/domain/components/BombaLogica.js';
import { DrenoLogico } from '../js/domain/components/DrenoLogico.js';
import { FonteLogica } from '../js/domain/components/FonteLogica.js';
import { TanqueLogico } from '../js/domain/components/TanqueLogico.js';
import { TrocadorCalorLogico } from '../js/domain/components/TrocadorCalorLogico.js';
import { ValvulaLogica } from '../js/domain/components/ValvulaLogica.js';
import { analyzeHydraulicNetwork } from '../js/domain/services/HydraulicNetworkAnalyzer.js';
import {
    createFlowchartDocument,
    FLOWCHART_DOCUMENT_TYPE,
    parseFlowchartDocument,
    restoreFlowchartDocument
} from '../js/presentation/flowchart/FlowchartPersistence.js';
import { applyComponentClipboardSnapshot } from '../js/presentation/controllers/ClipboardController.js';
import { HEAT_EXCHANGER_PROPERTIES_PRESENTER } from '../js/presentation/properties/component/HeatExchangerComponentPropertiesPresenter.js';
import { buildHeatExchangerCurveDatasets } from '../js/infrastructure/charts/HeatExchangerChartAdapter.js';
import { setLanguage, translateLiteral, t } from '../js/presentation/i18n/LanguageManager.js';
import {
    createConnectionVisual,
    updateConnectionVisualLayout,
    removeConnectionVisual
} from '../js/infrastructure/rendering/PipeRenderer.js';
import {
    findConnectionByPath,
    getConnectionVisual
} from '../js/infrastructure/rendering/ConnectionVisualRegistry.js';

function approx(actual, expected, tolerance = 1e-4, message = '') {
    assert.ok(
        Math.abs(actual - expected) <= tolerance,
        `${message ? `${message}: ` : ''}esperado ${expected} +/- ${tolerance}, recebido ${actual}`
    );
}

function createEngine() {
    const engine = new SistemaSimulacao();
    engine.isRunning = true;
    return engine;
}

test('remoção de conexão limpa estado hidráulico e índices de topologia', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-01', 'Fonte-01', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const dreno = new DrenoLogico('D-01', 'Dreno-01', 120, 0);
    const connection = new ConnectionModel({ sourceId: fonte.id, targetId: dreno.id });

    engine.add(fonte);
    engine.add(dreno);
    engine.addConnection(connection);
    engine.getConnectionState(connection).flowLps = 12;

    engine.removeConnection(connection);

    assert.equal(engine.conexoes.length, 0);
    assert.equal(engine.getOutputConnections(fonte).length, 0);
    assert.equal(engine.getInputConnections(dreno).length, 0);
    assert.equal(engine.connectionStates.has(connection), false);
});

test('remoção de atuador desativa controle de nível inconsistente', () => {
    const engine = createEngine();
    const tanque = new TanqueLogico('T-01', 'Tanque-01', 0, 0);
    const valvula = new ValvulaLogica('V-01', 'Valvula-01', 120, 0);
    const dreno = new DrenoLogico('D-01', 'Dreno-01', 240, 0);

    tanque.conectarSaida(valvula);
    valvula.conectarSaida(dreno);
    engine.add(tanque);
    engine.add(valvula);
    engine.add(dreno);
    engine.addConnection(new ConnectionModel({ sourceId: tanque.id, targetId: valvula.id }));
    engine.addConnection(new ConnectionModel({ sourceId: valvula.id, targetId: dreno.id }));

    const activation = tanque.setSetpointAtivo(true);
    assert.equal(activation.ativado, true);

    engine.removeComponent(valvula);

    assert.equal(tanque.setpointAtivo, false);
    assert.equal(tanque.getDiagnosticoControleNivel().podeAtivar, false);
    assert.equal(engine.conexoes.length, 0);
});

test('geometria de conexão considera altura relativa somente quando habilitada', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-01', 'Fonte-01', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const tanque = new TanqueLogico('T-01', 'Tanque-01', 160, 80);
    const connection = new ConnectionModel({
        sourceId: fonte.id,
        targetId: tanque.id,
        sourceEndpoint: { portType: 'out', offsetX: 65, offsetY: 40 },
        targetEndpoint: { portType: 'in', offsetX: 80, offsetY: 0, floorOffsetY: 240 },
        extraLengthM: 0
    });

    tanque.alturaBocalEntradaM = 2.0;
    engine.add(fonte);
    engine.add(tanque);
    engine.addConnection(connection);

    engine.usarAlturaRelativa = false;
    const schematicGeometry = engine.getConnectionGeometry(connection);

    engine.usarAlturaRelativa = true;
    const relativeGeometry = engine.getConnectionGeometry(connection);
    tanque.rotacaoVisualGraus = 90;
    const rotatedVisualGeometry = engine.getConnectionGeometry(connection);

    assert.equal(schematicGeometry.straightLengthM, 1);
    assert.equal(schematicGeometry.headGainM, 0);
    assert.notEqual(relativeGeometry.straightLengthM, schematicGeometry.straightLengthM);
    assert.notEqual(relativeGeometry.headGainM, 0);
    assert.deepEqual(rotatedVisualGeometry, relativeGeometry, 'Rotação visual não deve alterar geometria física da conexão');
    // Só o desnível conta: dy = 120 px = 1,5 m, então L = max(1 m, |Δz|) = 1,5 m.
    assert.equal(relativeGeometry.straightLengthM, 1.5);
    assert.equal(relativeGeometry.headGainM, 1.5);
    tanque.x += 400;
    assert.deepEqual(engine.getConnectionGeometry(connection), relativeGeometry, 'afastar na horizontal não muda a geometria física');
});

test('pausa da simulação preserva último estado hidráulico visível', () => {
    const engine = createEngine();
    const tanque = new TanqueLogico('T-02', 'Tanque-02', 0, 0);
    const dreno = new DrenoLogico('D-02', 'Dreno-02', 120, 0);
    const connection = new ConnectionModel({ sourceId: tanque.id, targetId: dreno.id });
    const volumeAntesDaPausa = 420;

    tanque.volumeAtual = volumeAntesDaPausa;
    tanque.capacidadeMaxima = 1000;
    tanque.lastQin = 12;
    tanque.lastQout = 4;
    tanque.registrarEntrada(12, 1.2);
    tanque.registrarSaida(4, 1.1);

    engine.add(tanque);
    engine.add(dreno);
    engine.addConnection(connection);
    const state = engine.getConnectionState(connection);
    state.flowLps = 4;
    state.targetFlowLps = 4.5;
    state.velocityMps = 1.6;
    connection.transientFlowLps = 4;
    connection.lastResolvedFlowLps = 4.5;

    engine.stop();

    assert.equal(engine.isRunning, false);
    assert.equal(tanque.volumeAtual, volumeAntesDaPausa);
    assert.equal(tanque.lastQin, 12);
    assert.equal(tanque.lastQout, 4);
    assert.equal(tanque.estadoHidraulico.entradaVazaoLps, 12);
    assert.equal(tanque.estadoHidraulico.saidaVazaoLps, 4);
    assert.equal(engine.getConnectionState(connection).flowLps, 4);
    assert.equal(engine.getConnectionState(connection).targetFlowLps, 4.5);
    assert.equal(connection.transientFlowLps, 4);
    assert.equal(connection.lastResolvedFlowLps, 4.5);
});

test('exportação de fluxograma completo preserva componentes, conexões e análise', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-01', 'Entrada-01', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const tanque = new TanqueLogico('T-01', 'Tanque-01', 160, 0);
    const dreno = new DrenoLogico('D-01', 'Saida-01', 320, 0);
    const entradaTanque = new ConnectionModel({ id: 'C-01', sourceId: fonte.id, targetId: tanque.id });
    const saidaTanque = new ConnectionModel({ id: 'C-02', sourceId: tanque.id, targetId: dreno.id });

    fonte.pressaoFonteBar = 1.2;
    tanque.volumeAtual = 350;
    fonte.conectarSaida(tanque);
    tanque.conectarSaida(dreno);
    [fonte, tanque, dreno].forEach((component) => engine.add(component));
    [entradaTanque, saidaTanque].forEach((connection) => engine.addConnection(connection));

    const document = createFlowchartDocument(engine, { name: 'Caso de teste' });
    const parsed = parseFlowchartDocument(JSON.stringify(document));

    assert.equal(document.type, FLOWCHART_DOCUMENT_TYPE);
    assert.equal(document.workspace.components.length, 3);
    assert.equal(document.workspace.connections.length, 2);
    assert.equal(document.analysis.hasDirectedCycle, false);
    assert.equal(parsed.workspace.components[1].snapshot.properties.volumeAtual, 350);
});

test('trocador de calor com duas correntes no motor preserva independência hidráulica e acoplamento térmico', () => {
    const engine = createEngine();
    const fonte1 = new FonteLogica('F-01', 'Fonte-Fria', 0, 0);
    fonte1.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    fonte1.pressaoFonteBar = 2.0;
    fonte1.atualizarFluidoEntrada({ ...FLUID_PRESETS.agua, temperatura: 15 }, { presetId: 'custom' });

    const dreno1 = new DrenoLogico('D-01', 'Dreno-Frio', 300, 0);
    dreno1.pressaoSaidaBar = 0.5;

    const fonte2 = new FonteLogica('F-02', 'Fonte-Quente', 0, 100);
    fonte2.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    fonte2.pressaoFonteBar = 2.0;
    fonte2.atualizarFluidoEntrada({ ...FLUID_PRESETS.agua, temperatura: 85 }, { presetId: 'custom' });

    const dreno2 = new DrenoLogico('D-02', 'Dreno-Quente', 300, 100);
    dreno2.pressaoSaidaBar = 0.5;

    const trocador = new TrocadorCalorLogico('TC-01', 'TC-01', 150, 50);
    trocador.uaWPorK = 3000;

    const c1In = new ConnectionModel({ id: 'C1-IN', sourceId: fonte1.id, targetId: trocador.id, targetEndpoint: { portId: 'in1', portType: 'in' } });
    const c1Out = new ConnectionModel({ id: 'C1-OUT', sourceId: trocador.id, targetId: dreno1.id, sourceEndpoint: { portId: 'out1', portType: 'out' } });
    const c2In = new ConnectionModel({ id: 'C2-IN', sourceId: fonte2.id, targetId: trocador.id, targetEndpoint: { portId: 'in2', portType: 'in' } });
    const c2Out = new ConnectionModel({ id: 'C2-OUT', sourceId: trocador.id, targetId: dreno2.id, sourceEndpoint: { portId: 'out2', portType: 'out' } });

    [fonte1, dreno1, fonte2, dreno2, trocador].forEach((comp) => engine.add(comp));
    [c1In, c1Out, c2In, c2Out].forEach((conn) => engine.addConnection(conn));

    assert.equal(engine.isTrocadorComDuasCorrentes(trocador), true);
    assert.equal(trocador.getDiagnosticoOperacao(engine).temperaturaServicoEditavel, false);

    for (let i = 0; i < 30; i += 1) {
        engine.componentes.forEach((c) => c.atualizarDinamica(0.1, engine.hydraulicContext.getComponentFluid(c) || engine.fluidoOperante));
        engine.resolveHydraulicNetwork(0.1);
        engine.componentes.forEach((c) => c.sincronizarMetricasFisicas(engine.hydraulicContext.getComponentFluid(c) || engine.fluidoOperante));
    }

    assert.ok(trocador.vazao1Lps > 0, 'Corrente 1 deve ter vazao positiva');
    assert.ok(trocador.vazao2Lps > 0, 'Corrente 2 deve ter vazao positiva');
    const flow1In = engine.getConnectionState(c1In).flowLps;
    const flow1Out = engine.getConnectionState(c1Out).flowLps;
    const flow2In = engine.getConnectionState(c2In).flowLps;
    const flow2Out = engine.getConnectionState(c2Out).flowLps;
    assert.ok(Math.abs(flow1In - flow1Out) < 0.001, `Vazao de entrada e saida da corrente 1 devem coincidir: ${flow1In} vs ${flow1Out}`);
    assert.ok(Math.abs(flow2In - flow2Out) < 0.001, `Vazao de entrada e saida da corrente 2 devem coincidir: ${flow2In} vs ${flow2Out}`);
    assert.ok(trocador.temperaturaSaidaC > 15, 'Corrente 1 deve aquecer acima de 15°C');
    assert.ok(trocador.temperaturaSaida2C < 85, 'Corrente 2 deve resfriar abaixo de 85°C');
    assert.ok(trocador.cargaTermicaW > 0, 'Carga termica trocada deve ser maior que zero');

    // Tentativa de alterar temperatura de serviço deve ser ignorada com duas correntes conectadas
    trocador.temperaturaServicoC = 65;
    trocador.setTemperaturaServico(40);
    assert.equal(trocador.temperaturaServicoC, 65, 'Temperatura de serviço não deve mudar com duas correntes conectadas');
    trocador.setTemperaturaServico(40, { force: true });
    assert.equal(trocador.temperaturaServicoC, 40, 'Alteração forçada deve atualizar');

    // Ao desconectar a corrente 2, o trocador volta para modo utilidade com temperatura de servico editavel
    engine.removeConnection(c2In);
    engine.removeConnection(c2Out);
    assert.equal(engine.isTrocadorComDuasCorrentes(trocador), false);
    assert.equal(trocador.getDiagnosticoOperacao(engine).temperaturaServicoEditavel, true);
    trocador.setTemperaturaServico(75);
    assert.equal(trocador.temperaturaServicoC, 75, 'Temperatura de serviço volta a ser editável');
});

test('trocador de calor opera em contracorrente no motor com troca térmica superior ao modo paralelo', () => {
    const engine = createEngine();

    const fonteFria = new FonteLogica('F-FRIA', 'Fonte-Fria', 0, 0);
    fonteFria.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    fonteFria.pressaoFonteBar = 2.0;
    fonteFria.atualizarFluidoEntrada({ ...FLUID_PRESETS.agua, temperatura: 20 }, { presetId: 'custom' });

    const drenoFrio = new DrenoLogico('D-FRIO', 'Dreno-Frio', 300, 0);
    drenoFrio.pressaoSaidaBar = 0.5;

    const fonteQuente = new FonteLogica('F-QUENTE', 'Fonte-Quente', 0, 100);
    fonteQuente.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    fonteQuente.pressaoFonteBar = 2.0;
    fonteQuente.atualizarFluidoEntrada({ ...FLUID_PRESETS.agua, temperatura: 80 }, { presetId: 'custom' });

    const drenoQuente = new DrenoLogico('D-QUENTE', 'Dreno-Quente', 300, 100);
    drenoQuente.pressaoSaidaBar = 0.5;

    const trocador = new TrocadorCalorLogico('TC-CC', 'TC-Contracorrente', 150, 50);
    trocador.uaWPorK = 10000;

    const c1In = new ConnectionModel({ id: 'C1-IN', sourceId: fonteFria.id, targetId: trocador.id, targetEndpoint: { portId: 'in1', portType: 'in' } });
    const c1Out = new ConnectionModel({ id: 'C1-OUT', sourceId: trocador.id, targetId: drenoFrio.id, sourceEndpoint: { portId: 'out1', portType: 'out' } });
    const c2In = new ConnectionModel({ id: 'C2-IN', sourceId: fonteQuente.id, targetId: trocador.id, targetEndpoint: { portId: 'out2', portType: 'in' } });
    const c2Out = new ConnectionModel({ id: 'C2-OUT', sourceId: trocador.id, targetId: drenoQuente.id, sourceEndpoint: { portId: 'in2', portType: 'out' } });

    [fonteFria, drenoFrio, fonteQuente, drenoQuente, trocador].forEach((comp) => engine.add(comp));
    [c1In, c1Out, c2In, c2Out].forEach((conn) => engine.addConnection(conn));

    assert.equal(engine.isTrocadorComDuasCorrentes(trocador), true);
    assert.equal(trocador.getModoEscoamento(engine), 'contracorrente', 'Topologia deve configurar modo contracorrente');

    for (let i = 0; i < 30; i += 1) {
        engine.componentes.forEach((c) => c.atualizarDinamica(0.1, engine.hydraulicContext.getComponentFluid(c) || engine.fluidoOperante));
        engine.resolveHydraulicNetwork(0.1);
        engine.componentes.forEach((c) => c.sincronizarMetricasFisicas(engine.hydraulicContext.getComponentFluid(c) || engine.fluidoOperante));
    }

    assert.ok(trocador.vazao1Lps > 0, 'Corrente 1 deve escoar em contracorrente');
    assert.ok(trocador.vazao2Lps > 0, 'Corrente 2 deve escoar em contracorrente');
    assert.ok(trocador.temperaturaSaidaC > 20, 'Corrente 1 deve aquecer');
    assert.ok(trocador.temperaturaSaida2C < 80, 'Corrente 2 deve resfriar');
    assert.ok(trocador.efetividadeAtual > 0, 'Efetividade em contracorrente deve ser positiva');

    // Valida que para as mesmas vazões e fluidos, a efetividade em contracorrente é superior à do modo paralelo
    const f1 = engine.hydraulicContext.getComponentFluid(fonteFria);
    const f2 = engine.hydraulicContext.getComponentFluid(fonteQuente);
    const resParalelo = trocador.calcularTrocaTermicaGlobal(f1, trocador.vazao1Lps, f2, trocador.vazao2Lps, 'paralelo');
    assert.ok(
        trocador.efetividadeAtual > resParalelo.ef,
        `Efetividade contracorrente (${trocador.efetividadeAtual.toFixed(4)}) deve ser maior que paralelo (${resParalelo.ef.toFixed(4)})`
    );
});

test('trocador de calor com válvulas a jusante mantém independência hidráulica estrita ao abrir e fechar', () => {
    function simulateScenario(aberturaV1) {
        const engine = createEngine();

        const fonte1 = new FonteLogica('F-01', 'Fonte-1', 0, 0);
        fonte1.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
        fonte1.pressaoFonteBar = 2.0;
        // Teto folgado: com o padrão (8,89 L/s) a vazão ficaria no teto mesmo com a válvula a 50%, e a
        // comparação aberta x 50% mediria só ruído numérico.
        fonte1.vazaoMaxima = 100;

        const tc = new TrocadorCalorLogico('TC-01', 'TC-01', 100, 0);
        tc.uaWPorK = 3000;

        const valvula1 = new ValvulaLogica('V-01', 'Valvula-1', 150, 0);
        valvula1.setAbertura(aberturaV1);
        valvula1.aberturaEfetiva = aberturaV1;

        const dreno1 = new DrenoLogico('D-01', 'Dreno-1', 200, 0);
        dreno1.pressaoSaidaBar = 0;

        const fonte2 = new FonteLogica('F-02', 'Fonte-2', 0, 100);
        fonte2.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
        fonte2.pressaoFonteBar = 2.0;

        const valvula2 = new ValvulaLogica('V-02', 'Valvula-2', 150, 100);
        valvula2.setAbertura(100);
        valvula2.aberturaEfetiva = 100;

        const dreno2 = new DrenoLogico('D-02', 'Dreno-2', 200, 100);
        dreno2.pressaoSaidaBar = 0;

        const c1In = new ConnectionModel({ id: 'C1-IN', sourceId: fonte1.id, targetId: tc.id, targetEndpoint: { portId: 'in1', portType: 'in' } });
        const c1Mid = new ConnectionModel({ id: 'C1-MID', sourceId: tc.id, targetId: valvula1.id, sourceEndpoint: { portId: 'out1', portType: 'out' } });
        const c1Out = new ConnectionModel({ id: 'C1-OUT', sourceId: valvula1.id, targetId: dreno1.id });

        const c2In = new ConnectionModel({ id: 'C2-IN', sourceId: fonte2.id, targetId: tc.id, targetEndpoint: { portId: 'in2', portType: 'in' } });
        const c2Mid = new ConnectionModel({ id: 'C2-MID', sourceId: tc.id, targetId: valvula2.id, sourceEndpoint: { portId: 'out2', portType: 'out' } });
        const c2Out = new ConnectionModel({ id: 'C2-OUT', sourceId: valvula2.id, targetId: dreno2.id });

        [fonte1, tc, valvula1, dreno1, fonte2, valvula2, dreno2].forEach(c => engine.add(c));
        [c1In, c1Mid, c1Out, c2In, c2Mid, c2Out].forEach(c => engine.addConnection(c));

        for (let i = 0; i < 80; i++) {
            engine.componentes.forEach((c) => c.atualizarDinamica(0.1, engine.hydraulicContext.getComponentFluid(c) || engine.fluidoOperante));
            engine.resolveHydraulicNetwork(0.1);
            engine.componentes.forEach((c) => c.sincronizarMetricasFisicas(engine.hydraulicContext.getComponentFluid(c) || engine.fluidoOperante));
        }

        return {
            vazao1: tc.vazao1Lps,
            vazao2: tc.vazao2Lps,
            pressaoSaida1: tc.pressaoSaidaAtualBar,
            fluxoC2In: engine.getConnectionState(c2In).flowLps,
            fluxoC2Out: engine.getConnectionState(c2Out).flowLps
        };
    }

    const open = simulateScenario(100);
    const half = simulateScenario(50);
    const closed = simulateScenario(0);

    assert.ok(open.vazao1 > 1.0, 'Corrente 1 deve ter vazão aberta');
    assert.equal(closed.vazao1, 0, 'Corrente 1 deve zerar com válvula fechada');
    assert.equal(closed.pressaoSaida1, 0, 'Pressão de saída da Corrente 1 deve ser zero quando fechada');
    assert.ok(half.vazao1 > 0 && half.vazao1 < open.vazao1, 'Corrente 1 intermediária a 50%');

    approx(closed.vazao2, open.vazao2, 1e-9, 'Vazão da Corrente 2 deve ser idêntica com V1 fechada');
    approx(half.vazao2, open.vazao2, 1e-9, 'Vazão da Corrente 2 deve ser idêntica com V1 a 50%');
    approx(closed.fluxoC2In, open.fluxoC2In, 1e-9, 'Fluxo de entrada da Corrente 2 deve ser idêntico');
    approx(closed.fluxoC2Out, open.fluxoC2Out, 1e-9, 'Fluxo de saída da Corrente 2 deve ser idêntico');
});

test('análise de rede hidráulica separa correntes do trocador em ilhas independentes sem contaminação de ciclo', () => {
    const t1 = new TanqueLogico('T1', 'T-01', 0, 0);
    t1.volumeAtual = 1000;
    t1.capacidadeMaxima = 2000;

    const b1 = new BombaLogica('B1', 'B-01', 50, 0);
    b1.isOn = true;
    b1.grauAcionamento = 100;
    b1.acionamentoEfetivo = 100;

    const tc = new TrocadorCalorLogico('TC', 'TC-01', 150, 0);

    const f2 = new FonteLogica('F2', 'F-02', 0, 100);
    f2.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    f2.pressaoFonteBar = 2.0;

    const d2 = new DrenoLogico('D2', 'D-02', 200, 100);
    d2.pressaoSaidaBar = 0;

    const conns = [
        new ConnectionModel({ id: 'c1_1', sourceId: t1.id, targetId: b1.id }),
        new ConnectionModel({ id: 'c1_2', sourceId: b1.id, targetId: tc.id, targetEndpoint: { portId: 'in1', portType: 'in' } }),
        new ConnectionModel({ id: 'c1_3', sourceId: tc.id, targetId: t1.id, sourceEndpoint: { portId: 'out1', portType: 'out' } }),

        new ConnectionModel({ id: 'c2_1', sourceId: f2.id, targetId: tc.id, targetEndpoint: { portId: 'in2', portType: 'in' } }),
        new ConnectionModel({ id: 'c2_2', sourceId: tc.id, targetId: d2.id, sourceEndpoint: { portId: 'out2', portType: 'out' } })
    ];

    const componentes = [t1, b1, tc, f2, d2];
    const analysis = analyzeHydraulicNetwork({ componentes, conexoes: conns });

    assert.equal(analysis.islands.length, 2, 'Deve identificar exatamente 2 ilhas hidráulicas desacopladas');

    const islandLoop = analysis.islands.find(isl => isl.componentIds.includes(t1.id));
    const islandOpen = analysis.islands.find(isl => isl.componentIds.includes(f2.id));

    assert.ok(islandLoop, 'Ilha do circuito fechado deve existir');
    assert.ok(islandOpen, 'Ilha do circuito aberto deve existir');

    assert.equal(islandLoop.hasDirectedCycle, true, 'Ilha do circuito de recirculação deve ter ciclo dirigido');
    assert.equal(islandOpen.hasDirectedCycle, false, 'Ilha do circuito aberto NÃO deve ter ciclo dirigido');
    assert.ok(islandLoop.connectionIds.includes('c1_2'), 'Conexões da Corrente 1 pertencem à ilha em ciclo');
    assert.ok(islandOpen.connectionIds.includes('c2_1'), 'Conexões da Corrente 2 pertencem à ilha aberta');
    assert.ok(!islandOpen.connectionIds.includes('c1_2'), 'Conexões da Corrente 1 não devem vazar para a ilha 2');
});

test('solver nodal resolve circuito fechado com bomba na corrente 2 do trocador em contracorrente e conserva massa', () => {
    const engine = createEngine();

    const b2 = new BombaLogica('B2', 'Bomba-2', 0, 100);
    b2.isOn = true;
    b2.grauAcionamento = 100;
    b2.acionamentoEfetivo = 100;
    b2.pressaoMaxima = 3.0;

    const tc = new TrocadorCalorLogico('TC-LOOP', 'TC-01', 150, 100);
    tc.uaWPorK = 5000;

    // Circuito fechado na Corrente 2 em contracorrente:
    // Bomba -> Entrada da corrente 2 (out2)
    // Saída da corrente 2 (in2) -> Sucção da Bomba
    const connBombaParaTC = new ConnectionModel({
        id: 'conn_b_tc',
        sourceId: b2.id,
        targetId: tc.id,
        targetEndpoint: { portId: 'out2', portType: 'in' }
    });
    const connTCParaBomba = new ConnectionModel({
        id: 'conn_tc_b',
        sourceId: tc.id,
        targetId: b2.id,
        sourceEndpoint: { portId: 'in2', portType: 'out' }
    });

    engine.add(b2);
    engine.add(tc);
    engine.addConnection(connBombaParaTC);
    engine.addConnection(connTCParaBomba);

    assert.equal(tc.getModoEscoamento(engine), 'contracorrente');
    assert.equal(tc.isContracorrente(engine), true);

    for (let i = 0; i < 40; i++) {
        engine.componentes.forEach((c) => c.atualizarDinamica(0.1, engine.hydraulicContext.getComponentFluid(c) || engine.fluidoOperante));
        engine.resolveHydraulicNetwork(0.1);
        engine.componentes.forEach((c) => c.sincronizarMetricasFisicas(engine.hydraulicContext.getComponentFluid(c) || engine.fluidoOperante));
    }

    assert.ok(tc.vazao2Lps > 0.5, `Vazão na Corrente 2 deve ser positiva (atual: ${tc.vazao2Lps})`);
    approx(b2.fluxoReal, tc.vazao2Lps, 1e-3, 'Vazão da bomba deve coincidir com vazão da corrente 2');
    assert.ok(tc.vazaoMassa2KgS > 0, `Vazão mássica da Corrente 2 deve ser calculada (atual: ${tc.vazaoMassa2KgS})`);
    assert.equal(tc.vazao1Lps, 0, 'Corrente 1 não conectada deve permanecer em 0');
});

test('trocador opera em modo utilidade quando apenas a corrente 2 está conectada', () => {
    const engine = createEngine();

    const fonte = new FonteLogica('F-SERV', 'Fonte-Serv', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    fonte.pressaoFonteBar = 2.0;
    fonte.atualizarFluidoEntrada({ ...FLUID_PRESETS.agua, temperatura: 20 }, { presetId: 'custom' });

    const dreno = new DrenoLogico('D-SERV', 'Dreno-Serv', 200, 0);
    dreno.pressaoSaidaBar = 0;

    const tc = new TrocadorCalorLogico('TC-SERV', 'TC-01', 100, 0);
    tc.uaWPorK = 8000;
    tc.temperaturaServicoC = 80;

    const cIn = new ConnectionModel({ id: 'c_in', sourceId: fonte.id, targetId: tc.id, targetEndpoint: { portId: 'in2', portType: 'in' } });
    const cOut = new ConnectionModel({ id: 'c_out', sourceId: tc.id, targetId: dreno.id, sourceEndpoint: { portId: 'out2', portType: 'out' } });

    [fonte, tc, dreno].forEach(c => engine.add(c));
    [cIn, cOut].forEach(c => engine.addConnection(c));

    for (let i = 0; i < 30; i++) {
        engine.componentes.forEach((c) => c.atualizarDinamica(0.1, engine.hydraulicContext.getComponentFluid(c) || engine.fluidoOperante));
        engine.resolveHydraulicNetwork(0.1);
        engine.componentes.forEach((c) => c.sincronizarMetricasFisicas(engine.hydraulicContext.getComponentFluid(c) || engine.fluidoOperante));
    }

    assert.ok(tc.vazao2Lps > 0, 'Corrente 2 deve escoar');
    assert.equal(tc.vazao1Lps, 0, 'Corrente 1 deve ser 0');
    assert.ok(tc.temperaturaSaida2C > 25, `Corrente 2 deve aquecer em direção à temperatura de serviço (atual: ${tc.temperaturaSaida2C})`);
    assert.ok(tc.cargaTermicaW > 0, 'Carga térmica deve ser transferida para a corrente 2');
});

test('solver nodal resolve circuitos fechados simultaneos nas correntes 1 e 2 do trocador', () => {
    const engine = createEngine();

    const b1 = new BombaLogica('B1', 'Bomba-1', 0, 0);
    b1.isOn = true;
    b1.grauAcionamento = 100;
    b1.acionamentoEfetivo = 100;
    b1.pressaoMaxima = 2.5;

    const b2 = new BombaLogica('B2', 'Bomba-2', 0, 100);
    b2.isOn = true;
    b2.grauAcionamento = 100;
    b2.acionamentoEfetivo = 100;
    b2.pressaoMaxima = 3.5;

    const tc = new TrocadorCalorLogico('TC-DUAL-LOOP', 'TC-01', 150, 50);
    tc.uaWPorK = 5000;

    // Loop 1: Bomba 1 -> TC in1 -> out1 -> Bomba 1
    const c1_1 = new ConnectionModel({ id: 'c1_1', sourceId: b1.id, targetId: tc.id, targetEndpoint: { portId: 'in1', portType: 'in' } });
    const c1_2 = new ConnectionModel({ id: 'c1_2', sourceId: tc.id, targetId: b1.id, sourceEndpoint: { portId: 'out1', portType: 'out' } });

    // Loop 2: Bomba 2 -> TC out2 -> in2 -> Bomba 2 (contracorrente)
    const c2_1 = new ConnectionModel({ id: 'c2_1', sourceId: b2.id, targetId: tc.id, targetEndpoint: { portId: 'out2', portType: 'in' } });
    const c2_2 = new ConnectionModel({ id: 'c2_2', sourceId: tc.id, targetId: b2.id, sourceEndpoint: { portId: 'in2', portType: 'out' } });

    [b1, b2, tc].forEach(c => engine.add(c));
    [c1_1, c1_2, c2_1, c2_2].forEach(c => engine.addConnection(c));

    assert.equal(tc.getModoEscoamento(engine), 'contracorrente');

    for (let i = 0; i < 40; i++) {
        engine.componentes.forEach((c) => c.atualizarDinamica(0.1, engine.hydraulicContext.getComponentFluid(c) || engine.fluidoOperante));
        engine.resolveHydraulicNetwork(0.1);
        engine.componentes.forEach((c) => c.sincronizarMetricasFisicas(engine.hydraulicContext.getComponentFluid(c) || engine.fluidoOperante));
    }

    assert.ok(tc.vazao1Lps > 0.5, `Vazão na Corrente 1 deve ser positiva (atual: ${tc.vazao1Lps})`);
    assert.ok(tc.vazao2Lps > 0.5, `Vazão na Corrente 2 deve ser positiva (atual: ${tc.vazao2Lps})`);
    approx(b1.fluxoReal, tc.vazao1Lps, 1e-3, 'Vazão da bomba 1 deve coincidir com corrente 1');
    approx(b2.fluxoReal, tc.vazao2Lps, 1e-3, 'Vazão da bomba 2 deve coincidir com corrente 2');
    assert.ok(tc.vazaoMassaKgS > 0);
    assert.ok(tc.vazaoMassa2KgS > 0);
});

test('monitorController gerencia trocador de calor sem erro de referencia em modo compacto e expandido', async () => {
    const prevDoc = global.document;
    const prevWin = global.window;
    const prevRaf = global.requestAnimationFrame;
    const prevChart = global.Chart;

    try {
        class MockChart {
            constructor(ctx, config) {
                this.ctx = ctx;
                this.config = config;
                this.data = config.data || { datasets: [] };
                this.options = config.options || { scales: { x: { ticks: {} }, y: { ticks: {} } }, plugins: { tooltip: { callbacks: {} } } };
                this.destroyed = false;
            }
            update() {}
            destroy() { this.destroyed = true; }
            resize() {}
        }
        global.Chart = MockChart;

        const elements = {};
        const createMockEl = (tag, id = '') => {
            const el = {
                tagName: tag.toUpperCase(),
                id,
                attributes: {},
                setAttribute(name, val) { this.attributes[name] = String(val); },
                getAttribute(name) { return this.attributes[name] || null; },
                classList: {
                    _s: new Set(),
                    add(...c) { c.forEach(x => this._s.add(x)); },
                    remove(...c) { c.forEach(x => this._s.delete(x)); },
                    contains(x) { return this._s.has(x); },
                    toggle(x) { if (this._s.has(x)) { this._s.delete(x); return false; } this._s.add(x); return true; }
                },
                style: {
                    removeProperty() {}
                },
                children: [],
                parentElement: null,
                parentNode: null,
                dataset: {},
                getContext() {
                    return {
                        clearRect() {},
                        fillRect() {},
                        beginPath() {},
                        moveTo() {},
                        lineTo() {},
                        stroke() {}
                    };
                },
                appendChild(c) {
                    this.children.push(c);
                    c.parentElement = this;
                    c.parentNode = this;
                    return c;
                },
                insertBefore(n) {
                    this.children.push(n);
                    n.parentElement = this;
                    n.parentNode = this;
                    return n;
                },
                querySelector(sel) {
                    if (sel === '.chart-compare-card-header') return elements['header-1'] || null;
                    return null;
                },
                querySelectorAll() { return []; },
                addEventListener() {},
                removeEventListener() {},
                remove() {}
            };
            if (id) elements[id] = el;
            return el;
        };

        const chartWrapper = createMockEl('div', 'chart-wrapper');
        const compactStage = createMockEl('div', 'chart-compact-stage');
        const compareGrid = createMockEl('div', 'chart-compare-grid');
        const compactCanvas = createMockEl('canvas', 'gaap-volume-chart');
        const card1 = createMockEl('div', 'chart-compare-card-1');
        const header1 = createMockEl('div', 'header-1');
        elements['header-1'] = header1;
        card1.appendChild(header1);
        const card2 = createMockEl('div', 'chart-compare-card-2');
        const title1 = createMockEl('h4', 'chart-compare-title-1');
        const subtitle1 = createMockEl('p', 'chart-compare-subtitle-1');
        const title2 = createMockEl('h4', 'chart-compare-title-2');
        const subtitle2 = createMockEl('p', 'chart-compare-subtitle-2');
        const canvas1 = createMockEl('canvas', 'gaap-compare-chart-1');
        const canvas2 = createMockEl('canvas', 'gaap-compare-chart-2');
        const wrap1 = createMockEl('div', 'chart-compare-wrap-1');
        const wrap2 = createMockEl('div', 'chart-compare-wrap-2');
        const empty1 = createMockEl('div', 'chart-compare-empty-1');
        const empty2 = createMockEl('div', 'chart-compare-empty-2');
        const badge = createMockEl('span', 'chart-max-badge');
        const status = createMockEl('p', 'chart-max-status');

        global.document = {
            getElementById(id) { return elements[id] || null; },
            querySelector(sel) {
                if (sel === '#chart-compact-stage') return compactStage;
                if (sel === '#chart-compare-grid') return compareGrid;
                return null;
            },
            querySelectorAll() { return []; },
            createElement(tag) { return createMockEl(tag); }
        };

        global.window = {
            addEventListener() {},
            removeEventListener() {}
        };
        global.requestAnimationFrame = (fn) => fn();

        const { createMonitorController } = await import('../js/presentation/controllers/MonitorController.js');
        const engine = createEngine();
        const tc = new TrocadorCalorLogico('tc-test-mon', 'TC-MON', 0, 0);
        tc.temperaturaEntradaC = 25;
        tc.temperaturaSaidaC = 50;
        tc.cargaTermicaW = 25000;
        engine.add(tc);

        const monitor = createMonitorController({ engine });
        monitor.setup();

        // 1. Seleciona o trocador em modo compacto
        monitor.refreshSelection(tc);
        assert.doesNotThrow(() => {
            monitor.refreshHeatExchanger(tc);
        }, 'Atualização do trocador no modo compacto não deve lançar erro');

        // 2. Expande o monitor e atualiza o layout
        chartWrapper.classList.add('maximized');
        assert.doesNotThrow(() => {
            monitor.updateLayout();
        }, 'updateLayout com trocador no histórico não deve lançar ReferenceError');

        assert.ok(subtitle1.textContent.includes('Perfil'), 'Subtítulo deve indicar o perfil do trocador');

        // 3. Altera para modo térmico e atualiza
        tc.setTipoPerfilGrafico('thermal');
        assert.doesNotThrow(() => {
            monitor.refreshHeatExchanger(tc);
        }, 'Atualização em modo térmico não deve lançar erro');
        assert.ok(subtitle1.textContent.includes('kW'), 'Subtítulo no modo térmico deve mencionar kW');

        // 4. Alterna de volta para modo espacial
        tc.setTipoPerfilGrafico('position');
        assert.doesNotThrow(() => {
            monitor.refreshHeatExchanger(tc);
        }, 'Atualização retornando ao modo espacial não deve lançar erro');
        assert.ok(!subtitle1.textContent.includes('kW'), 'Subtítulo no modo espacial não deve mencionar kW');
    } finally {
        global.document = prevDoc;
        global.window = prevWin;
        global.requestAnimationFrame = prevRaf;
        global.Chart = prevChart;
    }
});

test('ao abrir 2 gráficos na versão expandida e fechar um deles, o seletor de modo do gráfico restante permanece funcional e interativo', async () => {
    const prevDoc = global.document;
    const prevWin = global.window;
    const prevRaf = global.requestAnimationFrame;
    const prevChart = global.Chart;

    try {
        class MockChart {
            constructor(ctx, config) {
                this.ctx = ctx;
                this.config = config;
                this.data = config.data || { datasets: [] };
                this.options = config.options || { scales: { x: { ticks: {} }, y: { ticks: {} } }, plugins: { tooltip: { callbacks: {} } } };
                this.destroyed = false;
            }
            update() {}
            destroy() { this.destroyed = true; }
            resize() {}
        }
        global.Chart = MockChart;

        const elements = {};
        const createMockEl = (tag, id = '') => {
            let _id = id;
            const el = {
                tagName: tag.toUpperCase(),
                get id() { return _id; },
                set id(val) {
                    if (_id && elements[_id] === this) delete elements[_id];
                    _id = String(val || '');
                    if (_id) elements[_id] = this;
                },
                attributes: {},
                textContent: '',
                _innerHTML: '',
                setAttribute(name, val) { this.attributes[name] = String(val); },
                getAttribute(name) { return this.attributes[name] || null; },
                classList: {
                    _s: new Set(),
                    add(...c) { c.forEach(x => this._s.add(x)); },
                    remove(...c) { c.forEach(x => this._s.delete(x)); },
                    contains(x) { return this._s.has(x); },
                    toggle(x) { if (this._s.has(x)) { this._s.delete(x); return false; } this._s.add(x); return true; }
                },
                get className() { return Array.from(this.classList._s).join(' '); },
                set className(val) {
                    this.classList._s.clear();
                    String(val || '').split(/\s+/).filter(Boolean).forEach(c => this.classList.add(c));
                },
                style: {
                    removeProperty() {}
                },
                children: [],
                parentElement: null,
                parentNode: null,
                dataset: {},
                listeners: {},
                addEventListener(evt, fn) {
                    if (!this.listeners[evt]) this.listeners[evt] = [];
                    this.listeners[evt].push(fn);
                },
                removeEventListener(evt, fn) {
                    if (this.listeners[evt]) {
                        this.listeners[evt] = this.listeners[evt].filter(f => f !== fn);
                    }
                },
                click() {
                    const fns = this.listeners['click'] || [];
                    const ev = { stopPropagation() {}, preventDefault() {} };
                    fns.forEach(fn => fn(ev));
                },
                getContext() {
                    return {
                        clearRect() {},
                        fillRect() {},
                        beginPath() {},
                        moveTo() {},
                        lineTo() {},
                        stroke() {}
                    };
                },
                appendChild(c) {
                    this.children.push(c);
                    c.parentElement = this;
                    c.parentNode = this;
                    return c;
                },
                insertBefore(n, ref) {
                    const idx = this.children.indexOf(ref);
                    if (idx >= 0) this.children.splice(idx, 0, n);
                    else this.children.push(n);
                    n.parentElement = this;
                    n.parentNode = this;
                    return n;
                },
                querySelector(sel) {
                    if (sel.startsWith('#')) {
                        const targetId = sel.slice(1);
                        return this._findDescendant(c => c.id === targetId);
                    }
                    if (sel.startsWith('.')) {
                        const targetClass = sel.slice(1);
                        return this._findDescendant(c => c.classList?.contains?.(targetClass));
                    }
                    return null;
                },
                querySelectorAll(sel) {
                    const res = [];
                    this._collectDescendants(sel, res);
                    return res;
                },
                _findDescendant(pred) {
                    for (const c of this.children) {
                        if (pred(c)) return c;
                        const found = c._findDescendant?.(pred);
                        if (found) return found;
                    }
                    return null;
                },
                _collectDescendants(sel, res) {
                    for (const c of this.children) {
                        if (sel.startsWith('.')) {
                            if (c.classList?.contains?.(sel.slice(1))) res.push(c);
                        } else if (sel.startsWith('#')) {
                            if (c.id === sel.slice(1)) res.push(c);
                        }
                        c._collectDescendants?.(sel, res);
                    }
                },
                remove() {
                    if (this.parentElement) {
                        this.parentElement.children = this.parentElement.children.filter(x => x !== this);
                        this.parentElement = null;
                        this.parentNode = null;
                    }
                    if (this.id) delete elements[this.id];
                }
            };
            Object.defineProperty(el, 'innerHTML', {
                get() { return this._innerHTML; },
                set(html) {
                    this._innerHTML = html;
                    this.children = [];
                    if (html.includes('custom-select-trigger')) {
                        const trig = createMockEl('div', `${this.id}-trigger`);
                        trig.classList.add('custom-select-trigger');
                        const lbl = createMockEl('span', `${this.id}-label`);
                        trig.appendChild(lbl);
                        this.appendChild(trig);
                    }
                    if (html.includes('custom-select-options')) {
                        const ul = createMockEl('ul', `${this.id}-options`);
                        ul.classList.add('custom-select-options');
                        const regex = /class="custom-select-option([^"]*)" data-value="([^"]+)">([^<]+)<\/li>/g;
                        let match;
                        while ((match = regex.exec(html)) !== null) {
                            const li = createMockEl('li');
                            li.classList.add('custom-select-option');
                            if (match[1].includes('selected')) li.classList.add('selected');
                            li.dataset.value = match[2];
                            li.textContent = match[3];
                            ul.appendChild(li);
                        }
                        this.appendChild(ul);
                    }
                }
            });
            if (id) elements[id] = el;
            return el;
        };

        const chartWrapper = createMockEl('div', 'chart-wrapper');
        const compactStage = createMockEl('div', 'chart-compact-stage');
        const compareGrid = createMockEl('div', 'chart-compare-grid');
        const compactCanvas = createMockEl('canvas', 'gaap-volume-chart');
        chartWrapper.appendChild(compactStage);
        compactStage.appendChild(compactCanvas);
        chartWrapper.appendChild(compareGrid);

        const card1 = createMockEl('div', 'chart-compare-card-1');
        card1.classList.add('chart-compare-card');
        const header1 = createMockEl('div');
        header1.classList.add('chart-compare-card-header');
        card1.appendChild(header1);
        const body1 = createMockEl('div');
        body1.classList.add('chart-compare-card-body');
        const wrap1 = createMockEl('div', 'chart-compare-wrap-1');
        const canvas1 = createMockEl('canvas', 'gaap-compare-chart-1');
        wrap1.appendChild(canvas1);
        body1.appendChild(wrap1);
        const empty1 = createMockEl('div', 'chart-compare-empty-1');
        body1.appendChild(empty1);
        card1.appendChild(body1);

        const card2 = createMockEl('div', 'chart-compare-card-2');
        card2.classList.add('chart-compare-card');
        const header2 = createMockEl('div');
        header2.classList.add('chart-compare-card-header');
        card2.appendChild(header2);
        const body2 = createMockEl('div');
        body2.classList.add('chart-compare-card-body');
        const wrap2 = createMockEl('div', 'chart-compare-wrap-2');
        const canvas2 = createMockEl('canvas', 'gaap-compare-chart-2');
        wrap2.appendChild(canvas2);
        body2.appendChild(wrap2);
        const empty2 = createMockEl('div', 'chart-compare-empty-2');
        body2.appendChild(empty2);
        card2.appendChild(body2);

        compareGrid.appendChild(card1);
        compareGrid.appendChild(card2);

        createMockEl('span', 'chart-max-badge');
        createMockEl('p', 'chart-max-status');
        createMockEl('h4', 'chart-compare-title-1');
        createMockEl('p', 'chart-compare-subtitle-1');
        createMockEl('h4', 'chart-compare-title-2');
        createMockEl('p', 'chart-compare-subtitle-2');

        global.document = {
            getElementById(id) { return elements[id] || null; },
            querySelector(sel) {
                if (sel === '#chart-compact-stage') return compactStage;
                if (sel === '#chart-compare-grid') return compareGrid;
                return chartWrapper.querySelector(sel);
            },
            querySelectorAll(sel) {
                return chartWrapper.querySelectorAll(sel);
            },
            createElement(tag) { return createMockEl(tag); },
            addEventListener() {},
            removeEventListener() {}
        };

        global.window = {
            addEventListener() {},
            removeEventListener() {}
        };
        global.requestAnimationFrame = (fn) => fn();

        const { createMonitorController } = await import('../js/presentation/controllers/MonitorController.js');
        const engine = createEngine();
        const p1 = new BombaLogica('p-mon-1', 'B-1', 0, 0);
        const p2 = new BombaLogica('p-mon-2', 'B-2', 0, 0);
        engine.add(p1);
        engine.add(p2);

        const monitor = createMonitorController({ engine });
        monitor.setup();

        chartWrapper.classList.add('maximized');

        // Cenário A: Abrir 2 bombas, fechar Card 1 (índice 0). A bomba 2 passa para o Card 1.
        monitor.refreshSelection(p1);
        monitor.refreshSelection(p2);

        const dismiss1 = document.getElementById('chart-compare-dismiss-1');
        assert.ok(dismiss1, 'Botão fechar do Card 1 deve existir');
        dismiss1.click();

        // O seletor no Card 1 deve continuar existindo e ser interativo
        const selAfterDismiss1 = document.getElementById('chart-compare-axis-select-1');
        assert.ok(selAfterDismiss1, 'Seletor de modo do Card 1 deve existir após fechar o primeiro gráfico');

        // Abrir dropdown
        const trigger1 = selAfterDismiss1.querySelector('.custom-select-trigger');
        assert.ok(trigger1, 'Gatilho do dropdown deve existir');
        trigger1.click();
        assert.strictEqual(selAfterDismiss1.classList.contains('open'), true, 'Dropdown deve abrir ao clicar no gatilho');

        // Selecionar rendimento ('yEff')
        const optEff = selAfterDismiss1.querySelectorAll('.custom-select-option').find(o => o.dataset.value === 'yEff');
        assert.ok(optEff, 'Opção yEff deve estar presente');
        optEff.click();

        const updatedSel1 = document.getElementById('chart-compare-axis-select-1');
        assert.strictEqual(updatedSel1?.dataset.activeMode, 'yEff', 'activeMode deve ter sido atualizado para yEff');

        // Cenário B: Abrir novamente 2 gráficos e fechar o Card 2 (índice 1).
        monitor.refreshSelection(p1);
        const dismiss2 = document.getElementById('chart-compare-dismiss-2');
        assert.ok(dismiss2, 'Botão fechar do Card 2 deve existir');
        dismiss2.click();

        const selAfterDismiss2 = document.getElementById('chart-compare-axis-select-1');
        assert.ok(selAfterDismiss2, 'Seletor do Card 1 deve permanecer funcional após fechar Card 2');
        const trigger2 = selAfterDismiss2.querySelector('.custom-select-trigger');
        trigger2.click();
        assert.strictEqual(selAfterDismiss2.classList.contains('open'), true, 'Dropdown deve abrir após fechar Card 2');

        const optNpsh = selAfterDismiss2.querySelectorAll('.custom-select-option').find(o => o.dataset.value === 'yNpsh');
        assert.ok(optNpsh, 'Opção yNpsh deve estar presente');
        optNpsh.click();

        const updatedSel2 = document.getElementById('chart-compare-axis-select-1');
        assert.strictEqual(updatedSel2?.dataset.activeMode, 'yNpsh', 'activeMode deve ter sido atualizado para yNpsh');
    } finally {
        global.document = prevDoc;
        global.window = prevWin;
        global.requestAnimationFrame = prevRaf;
        global.Chart = prevChart;
    }
});

const PLANTAS_TESTE_DIR = path.resolve('Testes/plantas teste');

// Usa o mesmo passo da aplicação (inclui o PID dos tanques e o monitor de regime permanente).
function simulateTicks(engine, ticks = 30, dt = 0.1) {
    for (let i = 0; i < ticks; i += 1) engine.tickPipeline.advance(dt);
}

test('tanque novo nasce aberto e o tipo gravado no arquivo é respeitado ao abrir', () => {
    const novo = new TanqueLogico('T-novo', 'T-novo', 0, 0);
    assert.equal(novo.tipoTanque, 'atmosferico', 'padrão aberto (decisão do usuário, 2026-11-11)');
    assert.equal(novo.pressaoAlivioBar, 10, 'PSV padrão de 10 bar manométrica, usada só se o tanque virar fechado');
    assert.equal(novo.considerarPerdasBocais, false, 'Tanque novo sem perdas nos bocais, como no DWSIM');
    assert.equal(novo.usarGeometriaBocal, false, 'Perdas na velocidade do cano por padrao');
    assert.equal(new DrenoLogico('D-novo', 'D-novo', 0, 0).usarGeometriaBocal, false, 'K do dreno na velocidade do cano por padrao');

    const engine = createEngine();
    const tanque = new TanqueLogico('T-aberto', 'T-aberto', 0, 0);
    tanque.tipoTanque = 'atmosferico';
    tanque.considerarColunaLiquido = false;
    tanque.considerarPerdasBocais = false;
    tanque.usarGeometriaBocal = true;
    tanque.diametroConexaoM = 0.05;
    engine.add(tanque);
    const fechado = new TanqueLogico('T-fechado', 'T-fechado', 200, 0);
    fechado.tipoTanque = 'fechado';
    fechado.pressaoAlivioBar = 3.5;
    engine.add(fechado);
    const restaurado = createEngine();
    assert.equal(restoreFlowchartDocument(restaurado, createFlowchartDocument(engine)).restored, true);
    const tipoDe = (tag) => restaurado.componentes.find((c) => c.tag === tag).tipoTanque;
    assert.equal(tipoDe('T-aberto'), 'atmosferico');
    assert.equal(tipoDe('T-fechado'), 'fechado');
    assert.equal(restaurado.componentes.find((c) => c.tag === 'T-fechado').pressaoAlivioBar, 3.5, 'set da PSV é salvo no arquivo');
    const aberto = restaurado.componentes.find((c) => c.tag === 'T-aberto');
    assert.equal(aberto.considerarColunaLiquido, false, 'Check da coluna de liquido e salvo no arquivo');
    assert.equal(aberto.considerarPerdasBocais, false, 'Check das perdas nos bocais e salvo no arquivo');
    assert.equal(aberto.usarGeometriaBocal, true, 'Check da geometria do bocal e salvo no arquivo');
    assert.equal(aberto.diametroConexaoM, 0.05, 'Diametro do bocal e salvo no arquivo');

    // O navegador restaura pelo UndoController, que também passa por applyComponentClipboardSnapshot.
    const legado = applyComponentClipboardSnapshot(
        { type: 'tank', tag: 'T-legado', properties: { capacidadeMaxima: 500 } },
        new TanqueLogico('T-legado', 'T-legado', 0, 0)
    );
    assert.equal(legado.tipoTanque, 'atmosferico', 'Snapshot sem tipoTanque abre aberto em qualquer caminho');
    assert.equal(legado.considerarPerdasBocais, true, 'Snapshot sem o check abre com as perdas nos bocais ligadas, como foi feito');
});

test('bomba ΔP fixo: modo vai no snapshot/arquivo, arquivo antigo abre em curva e o painel esconde a vazão máxima', async () => {
    const { createComponentClipboardSnapshot } = await import('../js/presentation/controllers/ClipboardController.js');
    const { setPresentationEngine } = await import('../js/presentation/context/PresentationEngineContext.js');
    const { PUMP_PROPERTIES_PRESENTER } = await import('../js/presentation/properties/component/PumpComponentPropertiesPresenter.js');
    const original = new BombaLogica('P-dp', 'P-dp', 0, 0);
    original.modoCurva = 'dpFixo';
    original.pressaoMaxima = 3;
    const copia = applyComponentClipboardSnapshot(createComponentClipboardSnapshot(original), new BombaLogica('P-copia', 'P-copia', 0, 0));
    assert.equal(copia.modoCurva, 'dpFixo', 'o modo acompanha copiar/colar, desfazer e arquivo');
    assert.equal(copia.pressaoMaxima, 3);
    const antigo = applyComponentClipboardSnapshot({ type: 'pump', tag: 'P-antiga', properties: { pressaoMaxima: 5 } }, new BombaLogica('P-antiga', 'P-antiga', 0, 0));
    assert.equal(antigo.modoCurva, 'curva', 'arquivo sem o campo abre como curva');

    const prevDoc = global.document;
    try {
        global.document = { body: { classList: { contains: () => false } } };
        setPresentationEngine(new SistemaSimulacao());
        const htmlDp = PUMP_PROPERTIES_PRESENTER.render(original);
        assert.match(htmlDp, /id="grp-vazmax-bomba" style="display:none;"/, 'ΔP fixo não tem vazão máxima');
        assert.match(htmlDp, /id="input-modo-curva-bomba"[^>]*value="dpFixo"/);
        const htmlCurva = PUMP_PROPERTIES_PRESENTER.render(new BombaLogica('P-c', 'P-c', 0, 0));
        assert.match(htmlCurva, /id="grp-vazmax-bomba" style="display:block;"/);
        assert.match(htmlCurva, /id="input-modo-curva-bomba"[^>]*value="curva"/);
    } finally {
        setPresentationEngine(null);
        global.document = prevDoc;
    }
});

test('importacao de planta teste: teste planta.json (6 ilhas / cenarios integrados)', () => {
    const raw = fs.readFileSync(path.join(PLANTAS_TESTE_DIR, 'teste planta.json'), 'utf8');
    const engine = createEngine();
    const { restored } = restoreFlowchartDocument(engine, raw);

    assert.equal(restored, true);
    assert.equal(engine.componentes.length, 23);
    assert.equal(engine.conexoes.length, 17);
    engine.componentes.filter((c) => c instanceof TanqueLogico).forEach((tanque) => {
        assert.equal(tanque.tipoTanque, 'atmosferico', `${tanque.tag}: arquivo sem tipoTanque abre com o tanque aberto`);
        assert.equal(tanque.considerarColunaLiquido, true, `${tanque.tag}: arquivo antigo mantem a coluna de liquido`);
        assert.equal(tanque.considerarPerdasBocais, true, `${tanque.tag}: arquivo antigo mantem as perdas nos bocais`);
    });

    simulateTicks(engine, 35, 0.1);
    const byTag = (tag) => engine.componentes.find((c) => c.tag === tag);
    const pressaoVaporAbsBar = 0.0317;
    const pressaoAtmosfericaBar = 1.01325;

    // Fechamento de energia nas fronteiras: tudo que chega a um dreno chega na contrapressão dele,
    // e todo tanque aberto entrega na saída apenas a pressão da coluna de líquido.
    engine.conexoes.forEach((conn) => {
        const state = engine.getConnectionState(conn);
        if (state.flowLps <= 0) return;
        const target = engine.getComponentById(conn.targetId);
        const source = engine.getComponentById(conn.sourceId);
        if (target instanceof DrenoLogico) {
            // Dreno monitor (fonte no teto, sem tanque no caminho): a pressão de chegada é resultado, não a fixa.
            if (!target.pressaoMonitorada) approx(state.outletPressureBar, target.pressaoSaidaBar, 1e-9, `Pressao de chegada em ${target.tag}`);
            else approx(state.outletPressureBar, target.pressaoEntradaAtualBar, 1e-9, `Pressao de chegada em ${target.tag} (monitor)`);
        }
        if (source instanceof TanqueLogico) {
            // Euler explícito (como no DWSIM dinâmico): a vazão do passo usa a coluna do início do passo,
            // então a comparação com o nível já integrado admite a variação de nível de um único passo.
            const coluna = source.getPressaoBocalSaidaBar(source.getFluidoConteudo(), engine.usarAlturaRelativa);
            approx(state.sourcePressureBar, coluna, 1e-3, `Saida do tanque aberto ${source.tag}`);
        }
    });

    // Ilha 1: fonte limitada a 8,89 L/s (0,5 bar manométrica) alimentando uma bomba de 45 L/s, dreno em 0.
    // O teto da fonte está ativo e não há tanque: o dreno vira monitor (como o DWSIM). A fonte mantém a
    // pressão, a bomba entrega a carga da curva em 8,89 L/s e a pressão do dreno é resultado.
    const p1 = byTag('P-01');
    const dreno1 = byTag('Saída-01');
    approx(p1.fluxoReal, 32 / 3.6, 1e-3, 'P-01 limitada pela vazao maxima da fonte');
    approx(p1.pressaoSucaoAtualBar, 0.5, 0.01, 'P-01: a fonte mantém a pressão na sucção (só a perda do cano)');
    assert.equal(p1.fatorCavitacaoAtual, 1, 'P-01 não cavita: a sucção não é puxada abaixo da fonte');
    assert.equal(p1.getCondicaoSucaoAtual(), 'Com folga');
    assert.equal(dreno1.pressaoMonitorada, true, 'dreno em modo monitor');
    assert.equal(dreno1.pressaoSaidaBar, 0, 'o valor informado do dreno não é sobrescrito');
    approx(dreno1.pressaoEntradaAtualBar, p1.pressaoDescargaAtualBar, 0.01, 'pressão do dreno = descarga da bomba menos a perda do cano');
    approx(p1.pressaoDescargaAtualBar - p1.pressaoSucaoAtualBar, p1.cargaGeradaBar, 1e-6, 'Ganho de P-01 igual a carga entregue');

    // Ilha 2: tanque aberto com nível baixo enche (entrada limitada pela fonte, saída por Torricelli).
    const t1 = byTag('T-01');
    approx(t1.lastQin, 50 / 3, 1e-3, 'T-01 recebe a vazao maxima da fonte');
    assert.ok(t1.lastQout > 0 && t1.lastQout < t1.lastQin, `T-01 ainda enchendo: in=${t1.lastQin}, out=${t1.lastQout}`);

    // Ilha 3: tanque cheio com válvula que não drena a vazão de entrada só pela coluna: transborda.
    const t1c = byTag('T-01 - copia');
    const v1 = byTag('V-01');
    assert.equal(t1c.volumeAtual, t1c.capacidadeMaxima);
    assert.ok(t1c.vazaoTransbordoLps > 1, `T-01 - copia deve transbordar: ${t1c.vazaoTransbordoLps}`);
    approx(t1c.vazaoTransbordoLps, t1c.lastQin - t1c.lastQout, 1e-6, 'Massa conservada com transbordo');
    approx(v1.fluxoReal, t1c.lastQout, 1e-9, 'V-01 escoa a saida do tanque');

    // Ilhas 4 e 6: bombas alimentadas por fonte limitada (0,5 bar manométrica, 27,8 L/s) empurrando para tanque
    // aberto. Com o teto ativo, a entrada do tanque aberto vira monitor como o dreno: a fonte mantém a
    // pressão, a bomba entrega a carga da curva no teto e a pressão que chega ao tanque é resultado
    // (o excesso sobre a coluna de líquido se dissipa no jato de entrada). Antes a sucção ia à pressão
    // de vapor e as bombas cavitavam.
    ['P-02', 'P-05'].forEach((tag) => {
        const pump = byTag(tag);
        const saida = engine.conexoes.find((conn) => conn.sourceId === pump.id);
        const tanque = engine.getComponentById(saida.targetId);
        approx(pump.fluxoReal, 100 / 3.6, 1e-3, `${tag} limitada pela vazao maxima da fonte`);
        approx(pump.pressaoSucaoAtualBar, 0.5, 0.05, `${tag}: a fonte mantem a pressao na succao (so a perda do cano)`);
        assert.equal(pump.fatorCavitacaoAtual, 1, `${tag} nao cavita`);
        assert.equal(pump.getCondicaoSucaoAtual(), 'Com folga');
        assert.equal(tanque.entradaMonitorada, true, `${tanque.tag}: entrada em modo monitor`);
        assert.ok(
            engine.getConnectionState(saida).outletPressureBar > tanque.pressaoEntradaAtualBar,
            `${tag}: chega ao tanque acima da coluna de liquido (excesso dissipado no jato)`
        );
    });

    // Ilha 5: válvula igual porcentagem a 50%: vazão dada pelo Cv efetivo com a pressão da fonte
    // (Q = Kv·√(ΔP/SG), mesma equação do DWSIM), descontadas só as pequenas perdas dos tubos.
    const v2 = byTag('V-02');
    const kvEfetivo = v2.cv * Math.pow(v2.rangeabilidade, 0.5 - 1) * 0.8649786130809;
    const vazaoIdealLps = (kvEfetivo * Math.sqrt(0.5 / (997 / 999.016))) / 3.6;
    approx(v2.fluxoReal, vazaoIdealLps, 0.02 * vazaoIdealLps, `V-02 deve seguir a equacao do Cv (ideal ${vazaoIdealLps} L/s)`);

    // Ilha 6: controle de nível ativo no arquivo. O tanque está acima do set point, então o PID
    // abre a válvula de saída na proporção do sinal (o arquivo grava 34,4%; só o PID a move) e a
    // bomba de alimentação fica travada pelo controle de nível.
    const t7 = byTag('T-07');
    assert.equal(t7.setpointAtivo, true);
    assert.equal(t7.setpoint, 57);
    const controleT7 = t7._ultimoEstadoControle;
    assert.ok(controleT7 && controleT7.u < 0, `PID da T-07 deve pedir saida: ${controleT7?.u}`);
    approx(byTag('V-05').grauAbertura, -controleT7.u * 100, 1e-9, 'V-05 segue o sinal do PID');
    assert.equal(byTag('P-05').estaBloqueadaPorSetpoint(), true, 'P-05 travada pelo controle de nivel');

    const activeConns = engine.conexoes.filter((c) => engine.getConnectionState(c).flowLps > 0.001);
    assert.equal(activeConns.length, 17, 'Todas as 17 conexoes de teste planta.json devem estar ativas');
});

test('controle de nivel PID estabiliza o tanque no set point sem ciclo limite', () => {
    // Planta fisicamente viável: com a coluna do set point, o bocal DN80 e a válvula de saída conseguem
    // drenar a vazão de entrada (8 L/s). (Na Ilha 6 de teste planta.json, 27,8 L/s não drenam por
    // gravidade com 1,37 m de coluna: lá o tanque transborda e o PID satura, como numa planta real.)
    const engine = createEngine();
    const fonte = new FonteLogica('F-PID', 'Entrada-PID', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const tanque = new TanqueLogico('T-PID', 'T-PID', 120, 0);
    tanque.tipoTanque = 'atmosferico';
    const valvula = new ValvulaLogica('V-PID', 'V-PID', 240, 0);
    const dreno = new DrenoLogico('D-PID', 'Saida-PID', 360, 0);
    fonte.pressaoFonteBar = 0.5;
    fonte.vazaoMaxima = 8;
    tanque.capacidadeMaxima = 1000;
    tanque.volumeAtual = 400;
    tanque.alturaUtilMetros = 2.4;
    valvula.aplicarPerfilCaracteristica('linear');

    [fonte, tanque, valvula, dreno].forEach((c) => engine.add(c));
    fonte.conectarSaida(tanque);
    tanque.conectarSaida(valvula);
    valvula.conectarSaida(dreno);
    [[fonte, tanque], [tanque, valvula], [valvula, dreno]].forEach(([source, target]) => {
        engine.addConnection(new ConnectionModel({ sourceId: source.id, targetId: target.id, extraLengthM: 0 }));
    });
    tanque.setpoint = 57;
    assert.equal(tanque.setSetpointAtivo(true).ativado, true);

    const tick = () => simulateTicks(engine, 1, 0.1);
    for (let i = 0; i < 3500; i += 1) tick();
    const volumes = [];
    for (let i = 0; i < 300; i += 1) {
        tick();
        volumes.push(tanque.volumeAtual);
    }

    const amplitudeL = Math.max(...volumes) - Math.min(...volumes);
    assert.ok(amplitudeL < 0.5, `Nivel deve ficar estavel apos o transiente (amplitude ${amplitudeL} L)`);
    approx(tanque.volumeAtual, 570, 1, 'Volume deve convergir ao set point de 57%');
    approx(tanque.lastQout, tanque.lastQin, 0.02, 'Em regime a saida iguala a entrada');
    assert.equal(tanque.vazaoTransbordoLps, 0);
});

test('importacao de planta teste: teste_trocatroca.json (3 cenarios termicos: utilidade, paralelo e contracorrente)', async () => {
    const raw = fs.readFileSync(path.join(PLANTAS_TESTE_DIR, 'teste_trocatroca.json'), 'utf8');
    const engine = createEngine();
    const { restored } = restoreFlowchartDocument(engine, raw);

    assert.equal(restored, true);
    assert.equal(engine.componentes.length, 18);
    assert.equal(engine.conexoes.length, 15);

    // As saidas dos trocadores tem atraso termico (tau = V/Q = 2 L / 1 L/s = 2 s):
    // 60 s >> tau garante o regime permanente que o e-NTU analitico descreve.
    simulateTicks(engine, 600, 0.1);

    const tcList = engine.componentes.filter((c) => c.constructor.name === 'TrocadorCalorLogico');
    assert.equal(tcList.length, 3, 'Devem existir exatamente 3 trocadores de calor na planta');

    // Cenário 1: Trocador em Modo Utilidade (TC-01, topo)
    const tcUtil = tcList.find((c) => c.y === 400);
    assert.ok(tcUtil, 'Trocador de utilidade deve ser localizado na cota y=400');
    assert.equal(tcUtil.temDuasCorrentesConectadas(), false);
    // A válvula a 10% passaria mais que a fonte entrega: a vazão é a máxima da fonte (1 L/s).
    approx(tcUtil.vazao1Lps, 1, 1e-3, 'Corrente 1 limitada pela vazao maxima da fonte');
    // Água com cp(T): capacidade pelo cp médio na faixa percorrida (Δh/ΔT entre 25 °C e a saída).
    const { calculateMeanSpecificHeat, createFluidoFromProperties } = await import('../js/domain/components/Fluido.js');
    // Fluido que entra em cada porta (o arquivo grava a fonte quente a 80 °C com a própria referência).
    const capacidadeCorrente = (tc, porta, massKgS, tEntrada, tSaida) => massKgS
        * calculateMeanSpecificHeat(tc.getFluidoEntradaMisturadoPorPorta(porta) || createFluidoFromProperties({ temperatura: tEntrada }), tEntrada, tSaida);
    const capacidade = (massKgS) => capacidadeCorrente(tcUtil, 'in1', massKgS, 25, tcUtil.temperaturaSaidaC);
    const ntuUtil = tcUtil.uaWPorK / capacidade(tcUtil.vazaoMassaKgS);
    approx(tcUtil.efetividadeAtual, 1 - Math.exp(-ntuUtil), 1e-6, 'Utilidade: e = 1 - exp(-NTU)');
    approx(tcUtil.temperaturaSaidaC, 25 + (tcUtil.efetividadeAtual * (80 - 25)), 1e-6, 'Saida em utilidade pelo e-NTU');

    // Cenário 2: Trocador Dual-Stream em Co-corrente / Paralelo (TC-01 - copia, meio)
    const tcParalelo = tcList.find((c) => c.y === 680);
    assert.ok(tcParalelo, 'Trocador em paralelo deve ser localizado na cota y=680');
    assert.equal(tcParalelo.temDuasCorrentesConectadas(), true);
    assert.equal(tcParalelo.getModoEscoamento(engine), 'paralelo');
    // Capacidade de cada corrente na própria faixa (fria 25 °C → saída 1; quente 80 °C → saída 2).
    const c1ParaleloWK = capacidadeCorrente(tcParalelo, 'in1', tcParalelo.vazaoMassaKgS, 25, tcParalelo.temperaturaSaidaC);
    const c2ParaleloWK = capacidadeCorrente(tcParalelo, 'in2', tcParalelo.vazaoMassa2KgS, 80, tcParalelo.temperaturaSaida2C);
    const cMinParalelo = Math.min(c1ParaleloWK, c2ParaleloWK);
    const crAnaliticoParalelo = cMinParalelo / Math.max(c1ParaleloWK, c2ParaleloWK);
    const ntuParalelo = tcParalelo.uaWPorK / cMinParalelo;
    approx(
        tcParalelo.efetividadeAtual,
        (1 - Math.exp(-ntuParalelo * (1 + crAnaliticoParalelo))) / (1 + crAnaliticoParalelo),
        1e-6,
        'Paralelo: e = (1 - exp(-NTU(1+Cr)))/(1+Cr)'
    );
    // Co-corrente: as correntes se aproximam sem cruzar e a efetividade respeita o teto 1 / (1 + Cr).
    assert.ok(tcParalelo.temperaturaSaida2C > tcParalelo.temperaturaSaidaC, `T2 out paralelo nao pode cruzar T1 out: T1=${tcParalelo.temperaturaSaidaC}, T2=${tcParalelo.temperaturaSaida2C}`);
    const c1Paralelo = tcParalelo.vazaoMassaKgS;
    const c2Paralelo = tcParalelo.vazaoMassa2KgS;
    const crParalelo = Math.min(c1Paralelo, c2Paralelo) / Math.max(c1Paralelo, c2Paralelo);
    assert.ok(tcParalelo.efetividadeAtual <= 1 / (1 + crParalelo) + 1e-6, `Efetividade em paralelo nao pode ultrapassar o teto termodinamico 1/(1+Cr): ${tcParalelo.efetividadeAtual}`);
    // Balanço por entalpia (m·Δh): com o cp médio da faixa ele fecha exatamente.
    const calorRecebido = c1ParaleloWK * (tcParalelo.temperaturaSaidaC - 25);
    const calorCedido = c2ParaleloWK * (80 - tcParalelo.temperaturaSaida2C);
    assert.ok(Math.abs(calorRecebido - calorCedido) / calorCedido < 1e-6, `Balanco de energia deve fechar: recebido=${calorRecebido}, cedido=${calorCedido}`);

    // Cenário 3: Trocador Dual-Stream em Contracorrente (TC-01 - copia, inferior)
    const tcContra = tcList.find((c) => c.y === 960);
    assert.ok(tcContra, 'Trocador em contracorrente deve ser localizado na cota y=960');
    assert.equal(tcContra.temDuasCorrentesConectadas(), true);
    assert.equal(tcContra.getModoEscoamento(engine), 'contracorrente');
    const c1ContraWK = capacidadeCorrente(tcContra, 'in1', tcContra.vazaoMassaKgS, 25, tcContra.temperaturaSaidaC);
    const c2ContraWK = capacidadeCorrente(tcContra, 'out2', tcContra.vazaoMassa2KgS, 80, tcContra.temperaturaSaida2C);
    const crContra = Math.min(c1ContraWK, c2ContraWK) / Math.max(c1ContraWK, c2ContraWK);
    const ntuContra = tcContra.uaWPorK / Math.min(c1ContraWK, c2ContraWK);
    const efetividadeContraAnalitica = Math.abs(1 - crContra) < 1e-3
        ? ntuContra / (1 + ntuContra)
        : (1 - Math.exp(-ntuContra * (1 - crContra))) / (1 - (crContra * Math.exp(-ntuContra * (1 - crContra))));
    approx(tcContra.efetividadeAtual, efetividadeContraAnalitica, 1e-4, 'Contracorrente: e-NTU analitico');
    // Cruzamento térmico (T1out > T2out) só ocorre com e > 1/(1+Cr); com a vazão real (1 L/s, NTU ~0,6) não ocorre.
    assert.equal(
        tcContra.temperaturaSaidaC > tcContra.temperaturaSaida2C,
        tcContra.efetividadeAtual > 1 / (1 + crContra),
        'Cruzamento termico coerente com a efetividade'
    );
    assert.ok(
        tcContra.efetividadeAtual > tcParalelo.efetividadeAtual,
        `Efetividade em contracorrente (${tcContra.efetividadeAtual}) deve ser superior a paralelo (${tcParalelo.efetividadeAtual})`
    );
});

test('trocador operado com apenas uma corrente adota modo contracorrente por padrao', () => {
    const engine = createEngine();
    const tc = new TrocadorCalorLogico('tc-monostream', 'TC-Mono', 0, 0);
    tc.temperaturaEntradaC = 20;
    tc.temperaturaServicoC = 80;
    tc.uaWPorK = 3000;
    engine.add(tc);

    // Sem conexões ou com apenas 1 corrente, modo deve ser contracorrente
    assert.equal(tc.temDuasCorrentesConectadas(engine), false);
    assert.equal(tc.getModoEscoamento(engine), 'contracorrente', 'Modo padrão deve ser o termicamente mais eficiente: contracorrente');

    // Dataset gráfico deve orientar a utilidade/segunda corrente em contracorrente (in2 em 100%, out2 em 0%)
    const datasets = buildHeatExchangerCurveDatasets(tc);
    const ptIn2 = datasets.operationPoints.find((pt) => pt.pointRole === 'in2');
    const ptOut2 = datasets.operationPoints.find((pt) => pt.pointRole === 'out2');
    assert.equal(ptIn2?.x, 100, 'Ponto de entrada da Corrente 2 deve estar em x=100% no modo contracorrente');
    assert.equal(ptOut2?.x, 0, 'Ponto de saída da Corrente 2 deve estar em x=0% no modo contracorrente');
});

test('traduções em inglês do modo da pressão do dreno', () => {
    try {
        setLanguage('en');
        assert.equal(translateLiteral('Calculada (monitor)'), 'Calculated (monitor)');
        assert.equal(translateLiteral('Imposta'), 'Imposed');
        assert.equal(translateLiteral('Modo da pressão'), 'Pressure mode');
    } finally {
        setLanguage('pt');
    }
});

test('traduções em inglês para o trocador de calor e seletor estão completas', () => {
    try {
        setLanguage('en');
        const tc = new TrocadorCalorLogico('tc-i18n', 'TC-I18N', 0, 0);
        const html = HEAT_EXCHANGER_PROPERTIES_PRESENTER.render(tc);

        // Seletor de gráfico e modos em inglês
        assert.equal(translateLiteral('Modo do gráfico'), 'Chart profile mode');
        assert.equal(translateLiteral('Perfil Espacial (T × Comprimento)'), 'Spatial Profile (T × Length)');
        assert.equal(translateLiteral('Perfil Térmico (T × Q)'), 'Thermal Profile (T × Q)');

        // Arranjo e modos de escoamento
        assert.equal(translateLiteral('Arranjo térmico'), 'Flow arrangement');
        assert.equal(translateLiteral('Contracorrente'), 'Countercurrent');
        assert.equal(translateLiteral('Corrente Paralela (Co-corrente)'), 'Parallel Flow (Co-current)');
        assert.equal(translateLiteral('Contra'), 'Counter');
        assert.equal(translateLiteral('Paralelo'), 'Parallel');
        assert.equal(t('visual.counter'), 'Counter');
        assert.equal(t('visual.parallel'), 'Parallel');
        assert.equal(translateLiteral('S1: 25.0°C→25.0°C | S2: 80.0°C→80.0°C (Paralelo)'), 'S1: 25.0°C→25.0°C | S2: 80.0°C→80.0°C (Parallel)');
        assert.equal(translateLiteral('S1: 25.0°C→25.0°C | S2: 80.0°C→80.0°C (Contra)'), 'S1: 25.0°C→25.0°C | S2: 80.0°C→80.0°C (Counter)');

        // Seções e métricas térmicas
        assert.equal(translateLiteral('Troca Térmica Global'), 'Global Heat Transfer');
        assert.equal(translateLiteral('Análise Térmica Rigorosa'), 'Rigorous Thermal Analysis');
        assert.equal(translateLiteral('Corrente 1 (Processo - in1 / out1)'), 'Stream 1 (Process - in1 / out1)');
        assert.equal(translateLiteral('Corrente 2 (Serviço - in2 / out2)'), 'Stream 2 (Service - in2 / out2)');
        assert.equal(translateLiteral('Parâmetros Hidráulicos e de Limite'), 'Hydraulic and Limit Parameters');
        assert.equal(translateLiteral('LMTD (Média Logarítmica)'), 'Log Mean Temperature Difference (LMTD)');
        assert.equal(translateLiteral('Fator de correção FT'), 'FT correction factor');

        // Nomes alinhados ao DWSIM (PT = resx base do DWSIM)
        assert.equal(translateLiteral('Calor Trocado'), 'Heat Exchanged');
        assert.equal(translateLiteral('Direção do Fluxo'), 'Flow Direction');
        assert.equal(translateLiteral('MLDT (Média Logarítmica)'), 'Log Mean Temperature Difference (LMTD)');
        assert.equal(translateLiteral('Diferença Mínima de Temperaturas'), 'Min Temperature Difference');
        assert.equal(translateLiteral('Tipo do Coeficiente'), 'Flow Coefficient Type');
        assert.equal(translateLiteral('Pressão na Saída (kPa)'), 'Outlet Pressure (kPa)');
        assert.equal(translateLiteral('Pressão na Entrada (bar)'), 'Inlet Pressure (bar)');

        // Renderização do HTML deve conter as strings traduzidas
        assert.ok(html.includes('Spatial Profile (T × Length)'), 'HTML do painel deve conter opções do seletor em inglês');
        assert.ok(html.includes('Thermal Profile (T × Q)'), 'HTML do painel deve conter opção Perfil Térmico em inglês');
        assert.ok(html.includes('Countercurrent'), 'Valor inicial do arranjo térmico deve ser Countercurrent em inglês');
        assert.ok(html.includes('Global Heat Transfer'), 'HTML deve conter Troca Térmica Global traduzida');
        assert.ok(html.includes('Stream 1 (Process - in1 / out1)'), 'HTML deve conter Corrente 1 traduzida');
        assert.ok(html.includes('Stream 2 (Service - in2 / out2)'), 'HTML deve conter Corrente 2 traduzida');
        assert.ok(html.includes('Rigorous Thermal Analysis'), 'HTML deve conter Análise Térmica Rigorosa traduzida');
        assert.ok(html.includes('Hydraulic and Limit Parameters'), 'HTML deve conter Parâmetros Hidráulicos e de Limite traduzido');
    } finally {
        setLanguage('pt');
    }
});

test('visual de conexão renderiza hitbox acessível para clique e sincroniza geometria e remoção', () => {
    const prevDoc = global.document;
    try {
        const createMockElement = (tag) => {
            const attrs = {};
            const listeners = {};
            const element = {
                tagName: tag,
                attrs,
                classList: {
                    classes: new Set(),
                    add(c) { this.classes.add(c); },
                    remove(c) { this.classes.delete(c); },
                    contains(c) { return this.classes.has(c); },
                    toggle(c, force) {
                        if (force !== undefined) {
                            if (force) this.classes.add(c);
                            else this.classes.delete(c);
                            return force;
                        }
                        if (this.classes.has(c)) {
                            this.classes.delete(c);
                            return false;
                        }
                        this.classes.add(c);
                        return true;
                    }
                },
                setAttribute(k, v) { attrs[k] = String(v); },
                getAttribute(k) { return attrs[k] ?? null; },
                addEventListener(evt, fn) {
                    if (!listeners[evt]) listeners[evt] = [];
                    listeners[evt].push(fn);
                },
                dispatchEvent(evt, payload) {
                    listeners[evt]?.forEach((fn) => fn(payload));
                },
                remove() {
                    element.removed = true;
                }
            };
            return element;
        };

        const appended = [];
        const pipeLayer = {
            appendChild(el) { appended.push(el); }
        };

        global.document = {
            createElementNS(ns, tag) {
                return createMockElement(tag);
            }
        };

        let clickedPath = null;
        let dblClickedPath = null;
        const fakeConn = { id: 'conn-1', sourceId: 'src-1', targetId: 'dst-1' };

        const visual = createConnectionVisual(pipeLayer, fakeConn, {
            onMouseDown: (conn, evt, pathEl) => { clickedPath = pathEl; },
            onDoubleClick: (conn, evt, pathEl) => { dblClickedPath = pathEl; }
        });

        assert.ok(visual, 'Visual de conexão deve ser criado e registrado');
        assert.ok(visual.hitbox, 'Visual deve possuir elemento de hitbox');
        assert.ok(visual.path, 'Visual deve possuir elemento de path visível');
        assert.equal(visual.hitbox.getAttribute('class'), 'pipe-hitbox');
        assert.equal(visual.path.getAttribute('class'), 'pipe-line');

        // Ambos os elementos devem estar associados à mesma conexão
        assert.equal(findConnectionByPath(visual.path), fakeConn);
        assert.equal(findConnectionByPath(visual.hitbox), fakeConn);

        // Disparar mousedown na hitbox deve encaminhar o path visível para o handler
        visual.hitbox.dispatchEvent('mousedown', { stopPropagation() {} });
        assert.equal(clickedPath, visual.path, 'Clique na hitbox deve acionar seleção passando o path visível');

        // Disparar dblclick na hitbox deve acionar handler de double click
        visual.hitbox.dispatchEvent('dblclick', { stopPropagation() {} });
        assert.equal(dblClickedPath, visual.path, 'Duplo clique na hitbox deve acionar remoção');

        // Atualizar layout deve sincronizar a geometria curva tanto na linha quanto na hitbox
        updateConnectionVisualLayout(fakeConn, { x: 10, y: 20 }, { x: 100, y: 120 }, { headGainM: 0 }, false);
        assert.ok(visual.path.getAttribute('d'), 'Path visível deve receber atributo d');
        assert.equal(visual.hitbox.getAttribute('d'), visual.path.getAttribute('d'), 'Hitbox e path devem ter a mesma curva d');

        // Remover conexão deve limpar ambos os elementos
        removeConnectionVisual(fakeConn);
        assert.equal(visual.hitbox.removed, true, 'Hitbox deve ser removida do DOM');
        assert.equal(visual.path.removed, true, 'Path visível deve ser removido do DOM');
        assert.equal(getConnectionVisual(fakeConn), null, 'Visual deve ser desregistrado do registro');
        assert.equal(findConnectionByPath(visual.path), null);
        assert.equal(findConnectionByPath(visual.hitbox), null);
    } finally {
        global.document = prevDoc;
    }
});

test('selecionar bomba e alternar entre componentes preserva funcionalidade do painel de propriedades e gráficos', async () => {
    const prevDoc = global.document;
    const prevWin = global.window;
    const prevRaf = global.requestAnimationFrame;
    const prevChart = global.Chart;

    try {
        const chartInstances = new Map();
        class MockChart {
            constructor(ctx, config) {
                this.ctx = ctx;
                this.canvas = ctx.canvas;
                this.config = config;
                this.data = config.data || { datasets: [] };
                this.options = config.options || {
                    scales: {
                        x: { ticks: {}, grid: {}, border: {} },
                        y: { ticks: {}, grid: {}, border: {} },
                        yHead: { ticks: {}, grid: {}, border: {} },
                        yEff: { ticks: {}, grid: {}, border: {} },
                        yNpsh: { ticks: {}, grid: {}, border: {} }
                    },
                    plugins: { tooltip: { callbacks: {} }, legend: { labels: {} } }
                };
                this.destroyed = false;
                if (this.canvas) {
                    chartInstances.set(this.canvas, this);
                }
            }
            update() {}
            destroy() {
                this.destroyed = true;
                if (this.canvas) chartInstances.delete(this.canvas);
            }
            resize() {}
            static getChart(canvas) {
                return chartInstances.get(canvas) || null;
            }
        }
        global.Chart = MockChart;

        const elements = {};
        const createMockEl = (tag, id = '') => {
            const el = {
                tagName: tag.toUpperCase(),
                id,
                attributes: {},
                setAttribute(name, val) { this.attributes[name] = String(val); },
                getAttribute(name) { return this.attributes[name] || null; },
                classList: {
                    _s: new Set(),
                    add(...c) { c.forEach(x => this._s.add(x)); },
                    remove(...c) { c.forEach(x => this._s.delete(x)); },
                    contains(x) { return this._s.has(x); },
                    toggle(x) { if (this._s.has(x)) { this._s.delete(x); return false; } this._s.add(x); return true; }
                },
                style: {
                    removeProperty() {}
                },
                children: [],
                parentElement: null,
                parentNode: null,
                dataset: {},
                getContext() {
                    return {
                        canvas: el,
                        clearRect() {},
                        fillRect() {},
                        beginPath() {},
                        moveTo() {},
                        lineTo() {},
                        stroke() {}
                    };
                },
                appendChild(c) {
                    this.children.push(c);
                    c.parentElement = this;
                    c.parentNode = this;
                    return c;
                },
                insertBefore(n) {
                    this.children.push(n);
                    n.parentElement = this;
                    n.parentNode = this;
                    return n;
                },
                querySelector(sel) {
                    if (sel === '.chart-compare-card-header') return elements['header-1'] || null;
                    if (sel === '#properties .side-panel-content') return propScroll;
                    return null;
                },
                querySelectorAll() { return []; },
                addEventListener() {},
                removeEventListener() {},
                remove() {}
            };
            if (id) elements[id] = el;
            return el;
        };

        const propContent = createMockEl('div', 'prop-content');
        const propScroll = createMockEl('div', 'prop-scroll');
        const chartWrapper = createMockEl('div', 'chart-wrapper');
        const compactStage = createMockEl('div', 'chart-compact-stage');
        const compareGrid = createMockEl('div', 'chart-compare-grid');
        const compactCanvas = createMockEl('canvas', 'gaap-volume-chart');

        for (let i = 1; i <= 2; i++) {
            const card = createMockEl('div', `chart-compare-card-${i}`);
            const header = createMockEl('div', `header-${i}`);
            elements[`header-${i}`] = header;
            card.appendChild(header);
            createMockEl('h4', `chart-compare-title-${i}`);
            createMockEl('p', `chart-compare-subtitle-${i}`);
            createMockEl('canvas', `gaap-compare-chart-${i}`);
            createMockEl('div', `chart-compare-wrap-${i}`);
            createMockEl('div', `chart-compare-empty-${i}`);
        }
        createMockEl('span', 'chart-max-badge');
        createMockEl('p', 'chart-max-status');

        global.document = {
            getElementById(id) { return elements[id] || null; },
            querySelector(sel) {
                if (sel === '#chart-compact-stage') return compactStage;
                if (sel === '#chart-compare-grid') return compareGrid;
                if (sel === '#properties .side-panel-content') return propScroll;
                return null;
            },
            querySelectorAll() { return []; },
            createElement(tag) { return createMockEl(tag); },
            body: { classList: { contains: () => false } },
            addEventListener() {},
            removeEventListener() {}
        };

        global.window = {
            addEventListener() {},
            removeEventListener() {}
        };
        global.requestAnimationFrame = (fn) => fn();

        const { createMonitorController } = await import('../js/presentation/controllers/MonitorController.js');
        const { setupPropertyPanelController } = await import('../js/presentation/controllers/PropertyPanelController.js');

        const engine = createEngine();
        const bomba = new BombaLogica('B-TEST', 'Bomba 01', 100, 100);
        const tanque = new TanqueLogico('T-TEST', 'Tanque 01', 200, 100);
        const valvula = new ValvulaLogica('V-TEST', 'Válvula 01', 300, 100);
        engine.add(bomba);
        engine.add(tanque);
        engine.add(valvula);

        const monitorController = createMonitorController({ engine });
        monitorController.setup();

        setupPropertyPanelController({ engine, monitorController });

        // 1. Seleciona bomba
        engine.selectedComponent = bomba;
        engine.notify({ tipo: 'selecao', elemento: bomba });
        assert.ok(propContent.innerHTML.includes('Bomba') || propContent.innerHTML.includes('B-TEST'), 'Painel deve renderizar propriedades da bomba');

        // 2. Seleciona tanque subsequentemente
        engine.selectedComponent = tanque;
        engine.notify({ tipo: 'selecao', elemento: tanque });
        assert.ok(propContent.innerHTML.includes('Tanque') || propContent.innerHTML.includes('T-TEST'), 'Painel deve renderizar propriedades do tanque apos clicar na bomba');

        // 3. Seleciona válvula subsequentemente
        engine.selectedComponent = valvula;
        engine.notify({ tipo: 'selecao', elemento: valvula });
        assert.ok(propContent.innerHTML.includes('Válvula') || propContent.innerHTML.includes('V-TEST'), 'Painel deve renderizar propriedades da válvula');
    } finally {
        global.document = prevDoc;
        global.window = prevWin;
        global.requestAnimationFrame = prevRaf;
        global.Chart = prevChart;
    }
});

test('monitorController sincroniza historico de slots e compact chart ao restaurar snapshot ou limpar engine', async () => {
    const prevDoc = global.document;
    const prevWin = global.window;
    const prevRaf = global.requestAnimationFrame;
    const prevChart = global.Chart;

    try {
        global.document = {
            getElementById: () => null,
            querySelectorAll: () => [],
            body: { classList: { contains: () => false } }
        };
        global.window = {
            innerWidth: 1024,
            innerHeight: 768,
            addEventListener() {},
            removeEventListener() {}
        };
        global.requestAnimationFrame = (fn) => fn();

        const { createMonitorController } = await import('../js/presentation/controllers/MonitorController.js');

        const engine = createEngine();
        const monitorController = createMonitorController({ engine });
        engine.monitorController = monitorController;
        monitorController.setup();

        const t1 = new TanqueLogico('T-01', 'Tanque 01', 100, 100);
        const t2 = new TanqueLogico('T-02', 'Tanque 02', 200, 100);
        const conn1 = new ConnectionModel({ id: 'conn-0001', sourceId: t1.id, targetId: t2.id });
        engine.add(t1);
        engine.add(t2);
        engine.addConnection(conn1);

        // Seleciona conn1 e t1 para preencher os dois slots
        monitorController.refreshSelection(null, conn1);
        monitorController.refreshSelection(t1, null);

        // Remove conexão e tanque do engine (simulando Ctrl+Z / desfazimento)
        engine.removeConnection(conn1);
        engine.removeComponent(t2);

        // syncWithEngine sincroniza o monitor e elimina referências mortas
        monitorController.syncWithEngine();

        // Adiciona e seleciona nova bomba; deve ser aceita sem falso bloqueio de slots
        const bomba = new BombaLogica('B-01', 'Bomba 01', 300, 100);
        engine.add(bomba);

        monitorController.refreshSelection(bomba, null);

        // Ao limpar o engine completamente, o monitor também sincroniza
        engine.clear();
        assert.equal(engine.componentes.length, 0);
        assert.equal(engine.conexoes.length, 0);
    } finally {
        global.document = prevDoc;
        global.window = prevWin;
        global.requestAnimationFrame = prevRaf;
        global.Chart = prevChart;
    }
});




test('Limpar Área avisa a UI: botão de rodar e indicador de R.P. voltam ao estado inicial', async () => {
    const { ENGINE_EVENTS } = await import('../js/application/events/EventTypes.js');
    const engine = createEngine();
    const fonte = new FonteLogica('F-01', 'Fonte 01', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const dreno = new DrenoLogico('D-01', 'Dreno 01', 200, 0);
    engine.add(fonte);
    engine.add(dreno);
    engine.addConnection(new ConnectionModel({ id: 'conn-0001', sourceId: fonte.id, targetId: dreno.id }));
    for (let i = 0; i < 20; i++) engine.tickPipeline.advance(0.1);
    assert.ok(engine.elapsedTime > 0);

    const eventos = [];
    engine.subscribe((dados) => eventos.push(dados));
    engine.clear();

    const motor = eventos.find((e) => e.tipo === ENGINE_EVENTS.MOTOR_STATE);
    assert.equal(motor?.rodando, false, 'clear com a simulação rodando deve avisar que o motor parou');
    assert.ok(eventos.some((e) => e.tipo === ENGINE_EVENTS.PANEL_UPDATE), 'clear deve pedir atualização do painel/indicador');
    assert.equal(engine.elapsedTime, 0);
    assert.equal(engine.getSteadyStateStatus().steady, false);

    eventos.length = 0;
    engine.clear();
    assert.ok(!eventos.some((e) => e.tipo === ENGINE_EVENTS.MOTOR_STATE), 'parado, não repete o aviso de motor');
});

test('painel da fonte: preset não trava ρ/μ/Pv e o domínio não recebe o texto arredondado dos campos', async () => {
    const { setPresentationEngine } = await import('../js/presentation/context/PresentationEngineContext.js');
    const { SOURCE_PROPERTIES_PRESENTER } = await import('../js/presentation/properties/component/BoundaryComponentPropertiesPresenter.js');
    const { createFluidoFromProperties, updateFluidoProperties } = await import('../js/domain/components/Fluido.js');
    const { setUnitPreference } = await import('../js/presentation/units/DisplayUnits.js');
    const prevDoc = global.document;
    const elementos = new Map();
    const swatches = [];
    const criarElemento = (id, value) => {
        const ouvintes = {};
        return {
            id, value, defaultValue: value, dataset: {}, style: {}, title: '', hidden: false, disabled: false,
            classList: { toggle() {}, add() {}, remove() {} },
            setAttribute() {}, closest: () => null,
            addEventListener(evento, fn) { (ouvintes[evento] ||= []).push(fn); },
            disparar(evento) { (ouvintes[evento] || []).forEach((fn) => fn({ target: this })); }
        };
    };
    const montarPainel = (fonte) => {
        elementos.clear();
        swatches.length = 0;
        const html = SOURCE_PROPERTIES_PRESENTER.render(fonte);
        for (const tag of html.match(/<(?:input|select)[^>]*>/g)) {
            const id = tag.match(/id="([^"]+)"/)?.[1];
            if (id) elementos.set(id, criarElemento(id, tag.match(/value="([^"]*)"/)?.[1] ?? ''));
        }
        for (const cor of html.matchAll(/data-fluid-color="([^"]+)"/g)) {
            const botao = criarElemento(null, '');
            botao.dataset.fluidColor = cor[1];
            swatches.push(botao);
        }
        SOURCE_PROPERTIES_PRESENTER.bind(fonte);
    };
    const editar = (id, valor) => {
        const input = elementos.get(id);
        input.value = valor;
        input.disparar('change');
    };
    try {
        global.document = {
            getElementById: (id) => elementos.get(id) || null,
            querySelectorAll: (seletor) => (seletor === '.fluid-color-swatch' ? swatches : []),
            querySelector: () => null
        };
        const engine = new SistemaSimulacao();
        setPresentationEngine(engine);

        // 1) Preset e depois só a temperatura: ρ/μ/Pv seguem a correlação, como no domínio puro.
        const fonte = new FonteLogica('F-01', 'Fonte 01', 0, 0);
        fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
        engine.add(fonte);
        montarPainel(fonte);
        editar('sel-source-fluid-preset', 'oleo_leve');
        const oleo = FLUID_PRESETS.oleo_leve;
        approx(fonte.fluidoEntrada.densidade, oleo.densidade, 1e-9);

        editar('input-source-fluid-temp', '80');
        const fluido = fonte.fluidoEntrada;
        assert.equal(fluido.temperatura, 80);
        const referencia = updateFluidoProperties(createFluidoFromProperties({ ...oleo }), { temperatura: 80 });
        approx(fluido.densidade, referencia.densidade, 1e-6, 'ρ recalculado a 80 °C');
        approx(fluido.viscosidadeDinamicaPaS, referencia.viscosidadeDinamicaPaS, 1e-9, 'μ recalculado a 80 °C');
        approx(fluido.pressaoVaporBar, referencia.pressaoVaporBar, 1e-9, 'Pv recalculado a 80 °C');
        assert.ok(fluido.viscosidadeDinamicaPaS < oleo.viscosidadeDinamicaPaS, 'o óleo aquecido fica menos viscoso');
        assert.equal(elementos.get('input-source-fluid-density').value, String(Number(fluido.densidade.toFixed(2))),
            'o campo mostra a densidade atual, não a do preset');

        // 2) Trocar a cor não mexe nas propriedades físicas.
        const densidadeAntes = fluido.densidade;
        swatches[1].disparar('click');
        assert.equal(fonte.fluidoEntrada.densidade, densidadeAntes, 'a cor não reancora ρ no valor arredondado');

        editar('input-source-fluid-temp', '25');
        approx(fonte.fluidoEntrada.densidade, oleo.densidade, 1e-6, 'voltar a 25 °C devolve o preset');
        approx(fonte.fluidoEntrada.viscosidadeDinamicaPaS, oleo.viscosidadeDinamicaPaS, 1e-9);

        // 2b) ρ digitado a 80 °C vale a 80 °C: editar outro campo depois não pode mudá-lo sozinho.
        editar('input-source-fluid-temp', '80');
        editar('input-source-fluid-density', '800');
        editar('input-source-fluid-cp', '2000');
        assert.equal(fonte.fluidoEntrada.densidade, 800, 'ρ ancorado na temperatura em que foi digitado');
        assert.equal(fonte.fluidoEntrada.refTemperatura, 80);

        // 3) Em kelvin, o preset e a edição de outro campo não arredondam T nem Patm.
        setUnitPreference('temperature', 'k');
        const fonteK = new FonteLogica('F-02', 'Fonte 02', 0, 0);
        fonteK.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
        engine.add(fonteK);
        montarPainel(fonteK);
        editar('sel-source-fluid-preset', 'agua');
        editar('input-source-fluid-cp', '4100');
        assert.equal(fonteK.fluidoEntrada.calorEspecificoJkgK, 4100);
        assert.equal(fonteK.fluidoEntrada.temperatura, FLUID_PRESETS.agua.temperatura, '25 °C exibido como 298,1 K não volta 24,95 °C');
        assert.equal(fonteK.fluidoEntrada.pressaoAtmosfericaBar, FLUID_PRESETS.agua.pressaoAtmosfericaBar, 'Patm não vira 1,013');
    } finally {
        setUnitPreference('temperature', 'c');
        setPresentationEngine(null);
        global.document = prevDoc;
    }
});

test('painel do dreno mostra o modo da pressão e mantém a contrapressão editável em modo monitor', async () => {
    const { setPresentationEngine } = await import('../js/presentation/context/PresentationEngineContext.js');
    const { SINK_PROPERTIES_PRESENTER } = await import('../js/presentation/properties/component/BoundaryComponentPropertiesPresenter.js');
    const engine = new SistemaSimulacao();
    setPresentationEngine(engine);
    const dreno = new DrenoLogico('D-modo', 'Dreno modo', 0, 0);
    engine.add(dreno);

    const campo = (html, id) => html.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`))?.[0] || '';
    let html = SINK_PROPERTIES_PRESENTER.render(dreno);
    assert.match(campo(html, 'disp-modo-pressao-dreno'), /value="Imposta"/);
    assert.doesNotMatch(campo(html, 'input-pressao-dreno'), /disabled/, 'pressão imposta: campo editável');

    dreno.pressaoMonitorada = true;
    html = SINK_PROPERTIES_PRESENTER.render(dreno);
    assert.match(campo(html, 'disp-modo-pressao-dreno'), /value="Calculada \(monitor\)"/);
    assert.doesNotMatch(campo(html, 'input-pressao-dreno'), /disabled/, 'monitor: o valor digitado é o limite de volta à pressão imposta');
});

test('fonte e dreno aceitam pressão manométrica negativa (vácuo) até o zero absoluto', async () => {
    const { setPresentationEngine } = await import('../js/presentation/context/PresentationEngineContext.js');
    const { SOURCE_PROPERTIES_PRESENTER, SINK_PROPERTIES_PRESENTER } = await import('../js/presentation/properties/component/BoundaryComponentPropertiesPresenter.js');
    const { InputValidator } = await import('../js/presentation/validation/InputValidator.js');
    const { setUnitPreference, getUnitPreferences } = await import('../js/presentation/units/DisplayUnits.js');
    const prevPressao = getUnitPreferences().pressure;

    // Validador: vácuo até −Patm; a validação comum (não manométrica) segue sem negativos.
    assert.equal(InputValidator.validateGaugePressure(-0.6, 20, 'P').valid, true);
    assert.equal(InputValidator.validateGaugePressure(-1.01325, 20, 'P').valid, true, 'zero absoluto é o limite');
    assert.equal(InputValidator.validateGaugePressure(-1.02, 20, 'P').valid, false, 'abaixo do zero absoluto é impossível');
    assert.equal(InputValidator.validateGaugePressure(-0.95, 20, 'P', 0.9).valid, false, 'o piso segue a Patm informada');
    assert.equal(InputValidator.validatePressure(-0.1, 20, 'P').valid, false);

    const prevDoc = global.document;
    const elementos = new Map();
    const criarElemento = (id, value) => {
        const ouvintes = {};
        return {
            id, value, defaultValue: value, dataset: {}, style: {}, title: '', hidden: false, disabled: false,
            classList: { toggle() {}, add() {}, remove() {} },
            setAttribute() {}, closest: () => null,
            addEventListener(evento, fn) { (ouvintes[evento] ||= []).push(fn); },
            disparar(evento) { (ouvintes[evento] || []).forEach((fn) => fn({ target: this })); }
        };
    };
    const montar = (presenter, comp) => {
        elementos.clear();
        const html = presenter.render(comp);
        for (const tag of html.match(/<(?:input|select)[^>]*>/g)) {
            const id = tag.match(/id="([^"]+)"/)?.[1];
            if (id) elementos.set(id, Object.assign(criarElemento(id, tag.match(/value="([^"]*)"/)?.[1] ?? ''), { tag }));
        }
        presenter.bind(comp);
    };
    try {
        global.document = { getElementById: (id) => elementos.get(id) || null, querySelectorAll: () => [], querySelector: () => null };
        setUnitPreference('pressure', 'kpa');
        const engine = new SistemaSimulacao();
        setPresentationEngine(engine);

        const dreno = new DrenoLogico('D-01', 'Dreno 01', 0, 0);
        engine.add(dreno);
        montar(SINK_PROPERTIES_PRESENTER, dreno);
        const campoDreno = elementos.get('input-pressao-dreno');
        assert.match(campoDreno.tag, /min="-101\.325"/, 'o campo do dreno aceita até −1 atm em kPa');
        campoDreno.value = '-62';
        campoDreno.disparar('change');
        approx(dreno.pressaoSaidaBar, -0.62, 1e-12, 'dreno sob vácuo (como no template do DWSIM)');

        const fonte = new FonteLogica('F-01', 'Fonte 01', 0, 0);
        fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
        engine.add(fonte);
        montar(SOURCE_PROPERTIES_PRESENTER, fonte);
        const campoFonte = elementos.get('input-pressao-fonte');
        assert.match(campoFonte.tag, /min="-101\.325"/);
        campoFonte.value = '-51';
        campoFonte.disparar('change');
        approx(fonte.pressaoFonteBar, -0.51, 1e-12, 'fonte sob vácuo');
    } finally {
        setUnitPreference('pressure', prevPressao);
        setPresentationEngine(null);
        global.document = prevDoc;
    }
});

test('unidades: polegada em comprimento e cm³ em volume (cm³ grande limitado a 4 algarismos significativos)', async () => {
    const du = await import('../js/presentation/units/DisplayUnits.js');
    const anteriores = du.getUnitPreferences();
    try {
        du.setUnitPreference('length', 'in');
        assert.equal(du.getUnitSymbol('length'), 'in');
        assert.ok(Math.abs(du.toDisplayValue('length', 0.0254) - 1) < 1e-12, '0,0254 m = 1 in');
        assert.ok(Math.abs(du.toDisplayValue('length', 0.08) - 3.1496063) < 1e-6, 'diâmetro padrão 80 mm = 3,15 in');
        assert.ok(Math.abs(du.toBaseValue('length', du.toDisplayValue('length', 1.234)) - 1.234) < 1e-12);

        du.setUnitPreference('volume', 'cm3');
        assert.equal(du.getUnitSymbol('volume'), 'cm³');
        assert.ok(Math.abs(du.toDisplayValue('volume', 1) - 1000) < 1e-12, '1 L = 1000 cm³');
        assert.ok(Math.abs(du.toBaseValue('volume', 2500) - 2.5) < 1e-12);
        assert.equal(du.formatUnitValue('volume', 1234.5678, 2), '1235000', 'grande: 4 significativos, sem casas');
        assert.equal(du.formatUnitValue('volume', 1000, 2), '1000000');
        assert.equal(du.formatUnitValue('volume', 0.0123456, 2), '12.35', 'pequeno: mantém as casas pedidas até 4 significativos');
        assert.equal(du.formatUnitValue('volume', 0, 2), '0');
        // as outras unidades não são afetadas pelo limite
        du.setUnitPreference('volume', 'l');
        assert.equal(du.formatUnitValue('volume', 1234.5678, 2), '1234.57');
    } finally {
        du.setUnitPreference('length', anteriores.length);
        du.setUnitPreference('volume', anteriores.volume);
    }
});

test('unidades de pressão: sufixo "g" = manométrica, sem sufixo = absoluta (padrão); ΔP e pressões absolutas na base não levam Patm', async () => {
    const du = await import('../js/presentation/units/DisplayUnits.js');
    const anterior = du.getUnitPreferences().pressure;
    try {
        assert.equal(anterior, 'barabs', 'padrão = bar absoluta (1,5 bar manométrico na planta = 2,51325 bar)');
        const casos = [
            ['kpa', 'kPag', 'kPa', 'kPa', 0, 0],
            ['kpaabs', 'kPa', 'kPa', 'kPa', 0, 101.325],
            ['bar', 'barg', 'bar', 'bar', 2, 2],
            ['barabs', 'bar', 'bar', 'bar', 2, 3.01325],
            ['psi', 'psig', 'psi', 'psi', 1, 14.5037738],
            ['psiabs', 'psi', 'psi', 'psi', 0, 14.6959488],
            ['atm', 'atmg', 'atm', 'atm', 1.01325, 1],
            ['atmabs', 'atm', 'atm', 'atm', 0, 1],
            ['kgfcm2', 'kgf/cm²g', 'kgf/cm²', 'kgf/cm²', 0.980665, 1],
            ['kgfcm2abs', 'kgf/cm²', 'kgf/cm²', 'kgf/cm²', 0, 1.0332275]
        ];
        for (const [id, simbolo, simboloPlano, simboloAbsBase, baseBar, esperado] of casos) {
            du.setUnitPreference('pressure', id);
            assert.equal(du.getUnitSymbol('pressure'), simbolo);
            assert.equal(du.getUnitSymbol('pressureDiff'), simboloPlano, 'ΔP não tem referência');
            assert.equal(du.getUnitSymbol('pressureBaseAbs'), simboloAbsBase, 'Pvap/Patm usam o símbolo absoluto (sem sufixo)');
            assert.ok(Math.abs(du.toDisplayValue('pressure', baseBar) - esperado) < 1e-4, `${id}: ${du.toDisplayValue('pressure', baseBar)} ≠ ${esperado}`);
            // ida e volta
            assert.ok(Math.abs(du.toBaseValue('pressure', du.toDisplayValue('pressure', 1.7)) - 1.7) < 1e-12);
            // ΔP e pressão absoluta da base: só o fator, sem Patm
            for (const categoria of ['pressureDiff', 'pressureBaseAbs']) {
                const fator = du.toDisplayValue(categoria, 1);
                assert.ok(Math.abs(du.toDisplayValue(categoria, 0)) < 1e-12);
                assert.ok(Math.abs(du.toBaseValue(categoria, fator) - 1) < 1e-12);
            }
        }
        du.setUnitPreference('pressure', 'kpaabs');
        assert.ok(Math.abs(du.toDisplayValue('pressureBaseAbs', 0.0234) - 2.34) < 1e-9, 'Pvap (absoluta na base) em kPa abs = fator puro');
        assert.ok(Math.abs(du.toBaseValue('pressure', 101.325)) < 1e-12, '101,325 kPa abs = 0 kPa manométrica');
        du.setUnitPreference('pressure', 'kpa');
        assert.ok(Math.abs(du.toDisplayValue('pressure', 1.5) - 150) < 1e-9, 'padrão: 1,5 bar manométrica aparece como 150 kPa');
        // fatores absolutos (um fator errado não pode passar só pela ida e volta)
        assert.ok(Math.abs(du.toDisplayValue('pressureDiff', 1) - 100) < 1e-9, 'ΔP: 1 bar = 100 kPa');
        du.setUnitPreference('pressure', 'mca');
        assert.ok(Math.abs(du.toDisplayValue('pressure', 1) - 10.1972) < 1e-3, '1 bar = 10,197 mca');
        assert.equal(du.getUnitSymbol('pressureBaseAbs'), 'mca abs');
        // passo de um campo é uma diferença: sem somar Patm nem o zero da escala
        const { displayStep } = await import('../js/presentation/properties/PropertyValueFormatters.js');
        du.setUnitPreference('pressure', 'kpaabs');
        assert.equal(displayStep('pressure', 0.01), 1, 'passo de 0,01 bar em kPa abs = 1 kPa (não 102,325)');
        du.setUnitPreference('pressure', 'barabs');
        assert.equal(displayStep('pressure', 0.01), 0.01);
        du.setUnitPreference('temperature', 'k');
        try { assert.equal(displayStep('temperature', 1), 1, 'passo de 1 °C em K = 1'); } finally { du.setUnitPreference('temperature', 'c'); }
    } finally {
        du.setUnitPreference('pressure', anterior);
    }
});

test('painel do tanque: tipo, pré-carga e PSV ficam na aba Avançado; PSV e alívio só aparecem no vaso fechado', async () => {
    const { setPresentationEngine } = await import('../js/presentation/context/PresentationEngineContext.js');
    const { TANK_PROPERTIES_PRESENTER } = await import('../js/presentation/properties/component/TankComponentPropertiesPresenter.js');
    const prevDoc = global.document;
    try {
        global.document = { body: { classList: { contains: () => false } } };
        const engine = new SistemaSimulacao();
        setPresentationEngine(engine);
        const tanque = new TanqueLogico('T-ui', 'T-ui', 0, 0);
        engine.add(tanque);

        let html = TANK_PROPERTIES_PRESENTER.render(tanque);
        const inicioAvancado = html.indexOf('data-tab-panel="advanced"');
        assert.ok(inicioAvancado > 0);
        ['input-tipo-tanque', 'input-precarga-tanque', 'input-psv-ativa-tanque', 'input-pressao-alivio-tanque'].forEach((id) => {
            assert.ok(html.indexOf(`id="${id}"`) > inicioAvancado, `${id} fica na aba Avançado`);
        });
        assert.match(html, /id="grp-psv-tanque" style="display:none;"/, 'tanque aberto (padrão) esconde a PSV');
        assert.match(html, /id="grp-alivio-display-tanque" style="display:none;"/);

        tanque.tipoTanque = 'fechado';
        html = TANK_PROPERTIES_PRESENTER.render(tanque);
        assert.match(html, /id="grp-psv-tanque" style="display:block;"/, 'vaso fechado mostra a PSV');
        assert.match(html, /id="grp-alivio-display-tanque" style="display:block;"/);
        assert.match(html, /id="input-psv-ativa-tanque"[^>]*checked/, 'PSV ligada por padrão no vaso fechado');
        // Checkbox e set em prop-groups separados: o associador automático liga cada <label> ao 1º input do grupo.
        const trechoPsv = html.slice(html.indexOf('id="input-psv-ativa-tanque"'), html.indexOf('id="input-pressao-alivio-tanque"'));
        assert.match(trechoPsv, /<\/div>\s*<div class="prop-group">/, 'rótulo do set não pode cair no checkbox');

        tanque.pressaoAlivioBar = null;
        html = TANK_PROPERTIES_PRESENTER.render(tanque);
        assert.doesNotMatch(html, /id="input-psv-ativa-tanque"[^>]*checked/);
        assert.match(html, /id="input-pressao-alivio-tanque"[^>]*disabled/, 'sem PSV, o campo do set fica desabilitado');
    } finally {
        setPresentationEngine(null);
        global.document = prevDoc;
    }
});

test('planta padrão fonte→tanque aberto→dreno com cano de 0 m fecha o balanço sem transbordar', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-p', 'F-p', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const tanque = new TanqueLogico('T-p', 'T-p', 160, 0);
    const dreno = new DrenoLogico('D-p', 'D-p', 320, 0);
    fonte.conectarSaida(tanque);
    tanque.conectarSaida(dreno);
    [fonte, tanque, dreno].forEach((c) => engine.add(c));
    const entrada = new ConnectionModel({ sourceId: fonte.id, targetId: tanque.id });
    const saida = new ConnectionModel({ sourceId: tanque.id, targetId: dreno.id });
    engine.addConnection(entrada);
    engine.addConnection(saida);
    assert.equal(saida.comprimentoM, 0);

    for (let i = 0; i < 6000; i += 1) engine.tickPipeline.advance(0.1);

    const qIn = engine.getConnectionState(entrada).flowLps;
    const qOut = engine.getConnectionState(saida).flowLps;
    approx(qIn, 32 / 3.6, 1e-3, 'vazão de entrada é o padrão de 32 m³/h');
    approx(qOut, qIn, 1e-3, 'saída = entrada em regime');
    assert.equal(tanque.vazaoTransbordoLps, 0);
    assert.ok(tanque.getNivelNormalizado() < 0.5, 'tanque não enche até o transbordo');

    // Digitando 100 m no cano de saída, ele estrangula a saída (24,71 m³/h) e o tanque transborda.
    saida.comprimentoM = 100;
    for (let i = 0; i < 6000; i += 1) engine.tickPipeline.advance(0.1);
    assert.ok(engine.getConnectionState(saida).flowLps < qIn - 1, 'cano longo estrangula a saída');
    assert.ok(tanque.vazaoTransbordoLps > 0);
});

test('comprimentoM é salvo no arquivo e arquivo antigo (1 m + extraLengthM) abre com o mesmo comprimento', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-s', 'F-s', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const dreno = new DrenoLogico('D-s', 'D-s', 160, 0);
    fonte.conectarSaida(dreno);
    engine.add(fonte);
    engine.add(dreno);
    engine.addConnection(new ConnectionModel({ sourceId: fonte.id, targetId: dreno.id, comprimentoM: 12.5 }));

    const documento = createFlowchartDocument(engine);
    const restaurado = createEngine();
    assert.equal(restoreFlowchartDocument(restaurado, documento).restored, true);
    assert.equal(restaurado.conexoes[0].comprimentoM, 12.5, 'comprimento sobrevive ao salvar/abrir');

    const antigo = JSON.parse(JSON.stringify(documento));
    antigo.workspace.connections.forEach((c) => { delete c.comprimentoM; c.extraLengthM = 99; });
    const aberto = createEngine();
    assert.equal(restoreFlowchartDocument(aberto, antigo).restored, true);
    assert.equal(aberto.conexoes[0].comprimentoM, 100, 'antigo: 1 m esquemático + 99 m extra');
    assert.equal(aberto.getConnectionGeometry(aberto.conexoes[0]).lengthM, 100);
});

test('regime com tanque transbordando é reportado à parte do regime permanente', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-o', 'F-o', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const tanque = new TanqueLogico('T-o', 'T-o', 160, 0);
    const valvula = new ValvulaLogica('V-o', 'V-o', 320, 0);
    const dreno = new DrenoLogico('D-o', 'D-o', 480, 0);
    fonte.conectarSaida(tanque);
    tanque.conectarSaida(valvula);
    valvula.conectarSaida(dreno);
    [fonte, tanque, valvula, dreno].forEach((c) => engine.add(c));
    [[fonte, tanque], [tanque, valvula], [valvula, dreno]].forEach(([a, b]) => {
        engine.addConnection(new ConnectionModel({ sourceId: a.id, targetId: b.id }));
    });
    valvula.setAbertura(50);

    for (let i = 0; i < 6000; i += 1) engine.tickPipeline.advance(0.1);

    const status = engine.getSteadyStateStatus();
    assert.equal(status.steady, true, 'as vazões estão estáveis');
    assert.equal(status.overflows.length, 1);
    assert.equal(status.overflows[0].tag, 'T-o');
    assert.equal(status.overflows[0].kind, 'overflow');
    // 32 m³/h entram e ~12,25 saem pela válvula a 50%: o resto transborda (balanço de massa fecha).
    approx(status.overflows[0].flowLps * 3.6, 32 - 12.25, 0.1, 'vazão de transbordo (m³/h)');

    valvula.setAbertura(100);
    for (let i = 0; i < 6000; i += 1) engine.tickPipeline.advance(0.1);
    assert.equal(engine.getSteadyStateStatus().overflows.length, 0, 'sem excedente, sem aviso');
});

test('ajuste automático da fonte reduz a vazão máxima e some o transbordo com saída saturada no set point', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-a', 'F-a', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const tanque = new TanqueLogico('T-a', 'T-a', 160, 0);
    const valvula = new ValvulaLogica('V-a', 'V-a', 320, 0);
    const dreno = new DrenoLogico('D-a', 'D-a', 480, 0);
    fonte.conectarSaida(tanque);
    tanque.conectarSaida(valvula);
    valvula.conectarSaida(dreno);
    [fonte, tanque, valvula, dreno].forEach((c) => engine.add(c));
    const conexoes = [[fonte, tanque], [tanque, valvula], [valvula, dreno]].map(([a, b]) => {
        const c = new ConnectionModel({ sourceId: a.id, targetId: b.id });
        engine.addConnection(c);
        return c;
    });
    valvula.cv = 60; // saída pequena: mesmo 100% aberta não escoa os 32 m³/h da fonte
    valvula.setAbertura(50);
    tanque.setpoint = 50;
    assert.equal(tanque.setSetpointAtivo(true).ativado, true);

    const rodar = () => { for (let i = 0; i < 6000; i += 1) engine.tickPipeline.advance(0.1); };
    rodar();
    assert.equal(tanque.alertaSaturacao?.ativo, true, 'saída saturada gera o alerta');
    assert.ok(tanque.vazaoTransbordoLps > 0, 'tanque cheio transborda');
    const pressaoAntes = fonte.pressaoFonteBar;
    const tetoAntes = fonte.vazaoMaxima;

    const resultado = tanque.aplicarAjustePressaoSetpoint();
    assert.equal(resultado.aplicado, true);
    assert.equal(resultado.tipoAjuste, 'vazao_fonte');
    assert.ok(fonte.vazaoMaxima < tetoAntes, 'o teto de vazão da fonte caiu');
    assert.equal(fonte.pressaoFonteBar, pressaoAntes, 'a pressão da fonte não é mexida');

    rodar();
    const qIn = engine.getConnectionState(conexoes[0]).flowLps;
    const qOut = engine.getConnectionState(conexoes[2]).flowLps;
    approx(qIn, fonte.vazaoMaxima, 1e-6, 'a entrada passou a seguir o novo teto');
    // O tanque ainda drena do nível cheio rumo ao set point de 50%: a saída fica um pouco acima da entrada.
    assert.ok(qOut >= qIn - 1e-6 && qOut < qIn * 1.1, 'saída ligeiramente acima da entrada enquanto drena');
    assert.ok(tanque.getNivelNormalizado() < 0.6, 'nível desceu do cheio rumo ao set point');
    assert.equal(tanque.vazaoTransbordoLps, 0, 'sem transbordo');
    assert.equal(tanque.alertaSaturacao, null, 'alerta de saturação some');
    assert.equal(engine.getSteadyStateStatus().overflows.length, 0);
});

test('ajuste automático da fonte com duas fontes só reduz a que entrega vazão e mantém a proporção', () => {
    const engine = createEngine();
    const ativa = new FonteLogica('F-ativa', 'F-ativa', 0, 0);
    ativa.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const parada = new FonteLogica('F-parada', 'F-parada', 0, 80);
    parada.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const outra = new FonteLogica('F-outra', 'F-outra', 0, 160);
    outra.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const tanque = new TanqueLogico('T-2f', 'T-2f', 160, 0);
    const valvula = new ValvulaLogica('V-2f', 'V-2f', 320, 0);
    [ativa, parada, outra].forEach((f) => f.conectarSaida(tanque));
    tanque.conectarSaida(valvula);
    [ativa, parada, outra, tanque, valvula].forEach((c) => engine.add(c));
    // Sem coluna de líquido a saída no set point segue em 10 L/s (mesma premissa do teste de uma fonte).
    tanque.tipoTanque = 'atmosferico';
    tanque.considerarColunaLiquido = false;
    tanque.capacidadeMaxima = 1000;
    tanque.volumeAtual = 800;
    tanque.setpoint = 50;
    tanque.lastQin = 20;
    tanque.lastQout = 10;
    tanque.setpointAtivo = true;
    tanque._ultimoEstadoControle = { u: -1, erro: -0.3 };
    ativa.vazaoMaxima = 15; ativa.fluxoReal = 15;
    outra.vazaoMaxima = 5; outra.fluxoReal = 5;
    parada.vazaoMaxima = 30; parada.fluxoReal = 0;

    const resumo = tanque.getResumoAjustePressaoSetpoint(engine.fluidoOperante, true);
    const ajustes = new Map(resumo.ajustesFonte.map((a) => [a.tag, a]));
    assert.equal(ajustes.has('F-parada'), false, 'fonte parada não é ajustada (teto intocado)');
    const fator = (10 * 0.98) / 20;
    approx(ajustes.get('F-ativa').vazaoMaximaRecomendadaLps, 15 * fator, 1e-9);
    approx(ajustes.get('F-outra').vazaoMaximaRecomendadaLps, 5 * fator, 1e-9);

    tanque.aplicarAjustePressaoSetpoint();
    assert.equal(parada.vazaoMaxima, 30);
    approx(ativa.vazaoMaxima + outra.vazaoMaxima, 20 * fator, 1e-9, 'a soma das entradas vai ao alvo de 98% da saída');
});

test('bomba com a sucção no piso da pressão de vapor não alterna a condição a cada passo', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-v', 'F-v', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const bomba = new BombaLogica('P-v', 'P-v', 80, 0);
    const dreno = new DrenoLogico('D-v', 'D-v', 160, 0);
    // Teto de 100 m³/h bem abaixo do que a bomba (45 L/s) puxa: a sucção cai ao piso da pressão de vapor.
    fonte.vazaoMaxima = 100 / 3.6;
    // NPSHr logo abaixo da carga cinética (~1,6 m a 100 m³/h em Ø 0,08 m): com degrau no NPSHa o
    // aviso alternava entre "Cavitando" e "No limite" a cada passo.
    bomba.npshRequeridoM = 1.4;
    fonte.conectarSaida(bomba);
    bomba.conectarSaida(dreno);
    [fonte, bomba, dreno].forEach((c) => engine.add(c));
    engine.addConnection(new ConnectionModel({ sourceId: fonte.id, targetId: bomba.id }));
    engine.addConnection(new ConnectionModel({ sourceId: bomba.id, targetId: dreno.id }));
    bomba.setAcionamento(100);

    for (let i = 0; i < 400; i += 1) engine.tickPipeline.advance(0.05);

    let anterior = bomba.getCondicaoSucaoAtual();
    let trocas = 0;
    const margens = [];
    for (let i = 0; i < 800; i += 1) {
        engine.tickPipeline.advance(0.05);
        const condicao = bomba.getCondicaoSucaoAtual();
        if (condicao !== anterior) trocas += 1;
        anterior = condicao;
        margens.push(bomba.margemNpshM);
    }
    assert.ok(trocas <= 1, `a condição da sucção não pode oscilar (trocas: ${trocas})`);
    assert.ok(Math.max(...margens) - Math.min(...margens) < 0.2, 'a folga de NPSH não salta entre passos');
});

test('modelo físico: toggles de NPSHa e atuador vão ao arquivo e ao snapshot do undo, e arquivo antigo abre desligado', async () => {
    const { createWorkspaceSnapshot } = await import('../js/presentation/controllers/UndoController.js');
    const engine = createEngine();
    assert.equal(engine.usarNpshaRealista, false, 'padrão do DWSIM: NPSHa estático');
    assert.equal(engine.usarAtuadorBancadaReal, false, 'padrão do DWSIM: atuador sem rampa');
    assert.equal(engine.hydraulicContext.usarNpshaRealista, false);
    assert.equal(engine.hydraulicContext.usarAtuadorBancadaReal, false);

    const eventos = [];
    engine.subscribe((dados) => { if (dados.tipo === 'config_simulacao') eventos.push(dados); });
    engine.setUsarNpshaRealista(true);
    engine.setUsarAtuadorBancadaReal(true);
    assert.equal(engine.hydraulicContext.usarNpshaRealista, true);
    assert.equal(engine.hydraulicContext.usarAtuadorBancadaReal, true);
    assert.deepEqual(
        [eventos.at(-1).usarNpshaRealista, eventos.at(-1).usarAtuadorBancadaReal],
        [true, true],
        'o evento de config carrega os dois toggles para a UI'
    );

    const fonte = new FonteLogica('F-mf', 'F-mf', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const dreno = new DrenoLogico('D-mf', 'D-mf', 160, 0);
    fonte.conectarSaida(dreno);
    engine.add(fonte);
    engine.add(dreno);
    engine.addConnection(new ConnectionModel({ sourceId: fonte.id, targetId: dreno.id }));

    assert.deepEqual(
        { ...createWorkspaceSnapshot(engine).config },
        { usarAlturaRelativa: false, usarNpshaRealista: true, usarAtuadorBancadaReal: true, usarTanqueReal: false },
        'snapshot do undo guarda os toggles'
    );

    const documento = createFlowchartDocument(engine);
    assert.equal(documento.workspace.config.usarNpshaRealista, true);
    assert.equal(documento.workspace.config.usarAtuadorBancadaReal, true);

    const restaurado = createEngine();
    assert.equal(restoreFlowchartDocument(restaurado, documento).restored, true);
    assert.equal(restaurado.usarNpshaRealista, true, 'NPSHa realista sobrevive a salvar/abrir');
    assert.equal(restaurado.usarAtuadorBancadaReal, true, 'atuador de bancada sobrevive a salvar/abrir');

    const antigo = JSON.parse(JSON.stringify(documento));
    delete antigo.workspace.config.usarNpshaRealista;
    delete antigo.workspace.config.usarAtuadorBancadaReal;
    restoreFlowchartDocument(restaurado, antigo);
    assert.equal(restaurado.usarNpshaRealista, false, 'arquivo sem a chave abre desligado');
    assert.equal(restaurado.usarAtuadorBancadaReal, false, 'arquivo sem a chave abre desligado');
});

test('engine.start é idempotente: chamada dupla não agenda dois laços de animação', () => {
    const anterior = globalThis.requestAnimationFrame;
    const agendados = [];
    globalThis.requestAnimationFrame = (callback) => { agendados.push(callback); return agendados.length; };
    try {
        const engine = new SistemaSimulacao();
        engine.start();
        engine.start();
        assert.equal(agendados.length, 1, 'um único rAF pendente');
        assert.equal(engine.isRunning, true);

        // Quadro dispara: o laço continua com um único rAF novo.
        agendados.shift()(performance.now() + 16);
        assert.equal(agendados.length, 1);
        engine.start();
        assert.equal(agendados.length, 1, 'start com o laço ativo não duplica');

        // Pausa: o próximo quadro encerra o laço; religar depois agenda de novo.
        engine.stop();
        agendados.shift()(performance.now() + 32);
        assert.equal(agendados.length, 0, 'laço encerrado ao pausar');
        engine.start();
        assert.equal(agendados.length, 1, 'religar após encerrar o laço agenda um novo');
    } finally {
        globalThis.requestAnimationFrame = anterior;
    }
});

test('atuador padrão (DWSIM): válvula abre na hora e a bomba muda de rotação na hora; rampa só com o toggle ligado', () => {
    const engine = createEngine();
    const valvula = new ValvulaLogica('V-at', 'V-at', 0, 0);
    const bomba = new BombaLogica('P-at', 'P-at', 80, 0);
    engine.add(valvula);
    engine.add(bomba);
    valvula.aberturaEfetiva = 0;
    valvula.grauAbertura = 0;
    bomba.acionamentoEfetivo = 0;
    bomba.grauAcionamento = 0;

    valvula.setAbertura(100);
    bomba.setAcionamento(100);
    assert.equal(valvula.aberturaEfetiva, 100, 'padrão: abertura instantânea ao comandar');
    assert.equal(bomba.acionamentoEfetivo, 100, 'padrão: rotação imediata');
    valvula.setAbertura(30);
    valvula.atualizarDinamica(0.1);
    assert.equal(valvula.aberturaEfetiva, 30, 'padrão: sem rampa mesmo com tempo de curso configurado');

    engine.setUsarAtuadorBancadaReal(true);
    valvula.aberturaEfetiva = 0;
    valvula.setAbertura(100);
    assert.equal(valvula.aberturaEfetiva, 0, 'bancada: o comando não move a abertura efetiva de imediato');
    valvula.atualizarDinamica(1);
    assert.ok(valvula.aberturaEfetiva > 0 && valvula.aberturaEfetiva < 100, 'bancada: rampa pelo tempo de curso');
    approx(valvula.aberturaEfetiva, 100 / valvula.tempoCursoSegundos, 1e-9, 'bancada: velocidade = 100%/tempo de curso');

    bomba.setAcionamento(0);
    bomba.atualizarDinamica(0.1);
    assert.ok(bomba.acionamentoEfetivo > 0 && bomba.acionamentoEfetivo < 100, 'bancada: rampa de rotação da bomba');

    // Ao desligar o modelo de bancada, o estado efetivo vai direto ao comando atual.
    engine.setUsarAtuadorBancadaReal(false);
    assert.equal(valvula.aberturaEfetiva, 100, 'desligar o toggle leva a válvula ao comando');
    assert.equal(bomba.acionamentoEfetivo, 0, 'desligar o toggle leva a bomba ao comando');
});

test('atuador padrão (DWSIM): atraso do atuador é tempo morto, não rampa', () => {
    const engine = createEngine();
    const valvula = new ValvulaLogica('V-delay', 'V-delay', 0, 0);
    engine.add(valvula);
    valvula.setAtrasoAtuador(2);
    assert.equal(valvula.atrasoAtuadorS, 2);
    valvula.aberturaEfetiva = 0;
    valvula.grauAbertura = 0;

    valvula.setAbertura(100);
    assert.equal(valvula.aberturaEfetiva, 0, 'comando ainda não aplicado');
    for (let i = 0; i < 19; i += 1) valvula.atualizarDinamica(0.1);
    assert.equal(valvula.aberturaEfetiva, 0, 'antes de 2 s nada se move');
    valvula.atualizarDinamica(0.1);
    assert.equal(valvula.aberturaEfetiva, 100, 'aos 2 s o comando entra de uma vez (sem rampa)');

    // Comandos sucessivos: vale o último cujo instante já passou.
    valvula.setAbertura(40);
    valvula.atualizarDinamica(1);
    valvula.setAbertura(70);
    valvula.atualizarDinamica(1);
    assert.equal(valvula.aberturaEfetiva, 40, 'aos 2 s do primeiro comando entra 40, o segundo ainda espera');
    valvula.atualizarDinamica(1);
    assert.equal(valvula.aberturaEfetiva, 70, 'aos 2 s do segundo comando entra 70');

    // Com a simulação pausada, o ajuste é imediato.
    engine.isRunning = false;
    valvula.setAbertura(10);
    assert.equal(valvula.aberturaEfetiva, 10, 'pausada: o ajuste é imediato');
    engine.isRunning = true;

    // Atraso 0 volta a abertura instantânea.
    valvula.setAtrasoAtuador(0);
    valvula.setAbertura(55);
    assert.equal(valvula.aberturaEfetiva, 55);

    // O atraso vai no arquivo.
    valvula.setAtrasoAtuador(3.5);
    const documento = createFlowchartDocument(engine);
    const restaurado = createEngine();
    restoreFlowchartDocument(restaurado, documento);
    assert.equal(restaurado.componentes.find((c) => c.id === 'V-delay').atrasoAtuadorS, 3.5);
});

test('trocador: fator F e K da corrente 2 vão ao arquivo; arquivo antigo mantém o K nas duas correntes', async () => {
    const { createComponentClipboardSnapshot } = await import('../js/presentation/controllers/ClipboardController.js');
    const original = new TrocadorCalorLogico('HX-s', 'HX-s', 0, 0);
    original.perdaLocalK = 2;
    original.setPerdaLocal2(4);
    original.setFatorF(0.8);
    const copia = applyComponentClipboardSnapshot(createComponentClipboardSnapshot(original), new TrocadorCalorLogico('HX-c', 'HX-c', 0, 0));
    assert.equal(copia.perdaLocal2K, 4);
    assert.equal(copia.fatorF, 0.8);

    const antigo = applyComponentClipboardSnapshot(
        { type: 'heat_exchanger', tag: 'HX-old', properties: { perdaLocalK: 3 } },
        new TrocadorCalorLogico('HX-old', 'HX-old', 0, 0)
    );
    assert.equal(antigo.perdaLocal2K, 3, 'arquivo antigo: K único valia para as duas correntes');
    assert.equal(antigo.fatorF, 1, 'arquivo antigo: F = 1');
});

test('restaurar "teste planta.json" salvo após N ticks não faz a válvula do PI de nível saltar (V-05)', () => {
    const raw = fs.readFileSync(path.join(PLANTAS_TESTE_DIR, 'teste planta.json'), 'utf8');
    const dt = 1 / 60;
    const original = createEngine();
    assert.equal(restoreFlowchartDocument(original, raw).restored, true);
    for (let i = 0; i < 100; i += 1) original.tickPipeline.advance(dt);

    const valvulaDe = (engine) => engine.componentes.find((c) => c.tag === 'V-05');
    const aberturaAntes = valvulaDe(original).grauAbertura;
    const tanqueControlado = original.componentes.find((c) => c instanceof TanqueLogico && c.setpointAtivo);
    assert.ok(tanqueControlado, 'a planta tem um tanque com PI de nível ativo');
    assert.notDeepEqual(tanqueControlado.getEstadoControleNivel(), { integral: 0, lastError: 0, derivative: 0, resting: false },
        'após 100 ticks o PI tem estado acumulado');

    // Mesma função de serialização do app (salvar -> texto JSON -> abrir).
    const salvo = JSON.stringify(createFlowchartDocument(original));
    const restaurado = createEngine();
    assert.equal(restoreFlowchartDocument(restaurado, salvo).restored, true);
    restaurado.tickPipeline.advance(dt);
    const salto = Math.abs(valvulaDe(restaurado).grauAbertura - aberturaAntes);
    assert.ok(salto < 0.5, `V-05 saltou ${salto.toFixed(3)} pp ao restaurar (antes ${aberturaAntes.toFixed(3)} %)`);

    // Controle: arquivo sem o estado do PI (formato anterior) abre zerado, e aí o salto de u = kp·e reaparece.
    const semEstado = JSON.parse(salvo);
    semEstado.workspace.components.forEach((c) => { delete c.snapshot.estadoControleNivel; });
    const zerado = createEngine();
    assert.equal(restoreFlowchartDocument(zerado, semEstado).restored, true);
    const tanqueZerado = zerado.componentes.find((c) => c instanceof TanqueLogico && c.setpointAtivo);
    assert.deepEqual(tanqueZerado.getEstadoControleNivel(), { integral: 0, lastError: 0, derivative: 0, resting: false });
    zerado.tickPipeline.advance(dt);
    assert.ok(Math.abs(valvulaDe(zerado).grauAbertura - aberturaAntes) > 0.5,
        'sem o campo o comportamento antigo (salto) é mantido; o teste acima só passa por causa do estado gravado');
});

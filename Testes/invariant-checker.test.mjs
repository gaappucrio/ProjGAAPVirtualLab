import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { SistemaSimulacao } from '../js/application/engine/SimulationEngine.js';
import { DrenoLogico } from '../js/domain/components/DrenoLogico.js';
import { FonteLogica } from '../js/domain/components/FonteLogica.js';
import { TanqueLogico } from '../js/domain/components/TanqueLogico.js';
import { TrocadorCalorLogico } from '../js/domain/components/TrocadorCalorLogico.js';
import { ValvulaLogica } from '../js/domain/components/ValvulaLogica.js';
import { ConnectionModel } from '../js/domain/models/ConnectionModel.js';
import { restoreFlowchartDocument } from '../js/presentation/flowchart/FlowchartPersistence.js';
import { checkInvariants, createInvariantMonitor, solverHitsDuringTick } from '../js/debug/InvariantChecker.js';
import { createTickStepper } from '../js/debug/TickStepper.js';

const silentLogger = {};
const PLANTAS_TESTE_DIR = path.resolve('Testes/plantas teste');

function createEngine() {
    const engine = new SistemaSimulacao();
    engine.usarAlturaRelativa = false;
    return engine;
}

function connect(engine, source, target) {
    source.conectarSaida(target);
    return engine.addConnection(new ConnectionModel({ sourceId: source.id, targetId: target.id }));
}

function createValveLine() {
    const engine = createEngine();
    const fonte = new FonteLogica('F-01', 'inlet-01', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const valvula = new ValvulaLogica('V-01', 'valve-01', 160, 0);
    const dreno = new DrenoLogico('D-01', 'outlet-01', 320, 0);
    fonte.pressaoFonteBar = 2;
    fonte.vazaoMaxima = 40;
    [fonte, valvula, dreno].forEach((component) => engine.add(component));
    const entrada = connect(engine, fonte, valvula);
    const saida = connect(engine, valvula, dreno);
    valvula.setAbertura(100);
    return { engine, fonte, valvula, dreno, entrada, saida };
}

function rulesOf(violations) {
    return violations.map((violation) => `${violation.regra}@${violation.onde}`);
}

['teste planta.json', 'teste_trocatroca.json'].forEach((fileName) => {
    test(`checagens: planta de teste "${fileName}" roda 600 ticks sem violações`, () => {
        const engine = createEngine();
        const raw = fs.readFileSync(path.join(PLANTAS_TESTE_DIR, fileName), 'utf8');
        assert.equal(restoreFlowchartDocument(engine, raw).restored, true);

        const monitor = createInvariantMonitor({ engine, logger: silentLogger });
        monitor.start();
        createTickStepper({ engine, logger: silentLogger }).step(600);
        monitor.stop();

        assert.deepEqual(monitor.report(), []);
    });
});

test('checagens: linha simples resolvida não gera violação', () => {
    const { engine, saida } = createValveLine();
    createTickStepper({ engine, logger: silentLogger }).step(60);
    assert.ok(engine.connectionStateStore.get(saida).flowLps > 0, 'a válvula aberta deve deixar passar vazão');
    assert.deepEqual(checkInvariants(engine), []);
});

test('checagens: detecta NaN, vazão negativa e pressão abaixo do vácuo', () => {
    const { engine, entrada, saida, valvula } = createValveLine();
    createTickStepper({ engine, logger: silentLogger }).step(5);

    valvula.pressaoSaidaAtualBar = Number.NaN;
    engine.connectionStateStore.get(entrada).pipeOutletPressureBar = -2;
    const saidaState = engine.connectionStateStore.get(saida);
    saidaState.flowLps = -saidaState.flowLps;

    const rules = rulesOf(checkInvariants(engine));
    assert.ok(rules.includes('NAO_FINITO@valve-01'));
    assert.ok(rules.includes(`PRESSAO_ABAIXO_VACUO@${entrada.id}`));
    assert.ok(rules.includes(`VAZAO_NEGATIVA@${saida.id}`));
});

test('checagens: detecta desbalanço de massa em componente passante', () => {
    const { engine, saida } = createValveLine();
    createTickStepper({ engine, logger: silentLogger }).step(30);

    engine.connectionStateStore.get(saida).flowLps *= 0.5;

    const violations = checkInvariants(engine);
    assert.deepEqual(rulesOf(violations), ['BALANCO_PASSANTE@valve-01']);
    assert.match(violations[0].detalhe, /entra .* × sai .* L\/s/);
});

test('checagens: balanço passante desconta o crescimento da cavidade de vapor', () => {
    const { engine, saida, valvula } = createValveLine();
    createTickStepper({ engine, logger: silentLogger }).step(30);

    engine.connectionStateStore.get(saida).flowLps += 2;
    assert.deepEqual(rulesOf(checkInvariants(engine)), ['BALANCO_PASSANTE@valve-01']);

    // A cavidade na porta de saída cresce 2 L/s: a válvula recebe 2 L/s a mais do que entrega a jusante.
    valvula.estadoHidraulico.cavidadePorPorta = { out: { volumeL: 0.1, crescimentoLps: 2 } };
    assert.deepEqual(checkInvariants(engine), []);
});

test('checagens: detecta tanque inconsistente com conexões e volume fora dos limites', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-01', 'inlet-01', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const tanque = new TanqueLogico('T-01', 'tank-01', 160, 0);
    fonte.pressaoFonteBar = 2;
    fonte.vazaoMaxima = 40;
    [fonte, tanque].forEach((component) => engine.add(component));
    connect(engine, fonte, tanque);
    createTickStepper({ engine, logger: silentLogger }).step(30);
    assert.deepEqual(checkInvariants(engine), []);

    tanque.lastQin += 5;
    tanque.volumeAtual = tanque.capacidadeMaxima + 1;

    const rules = rulesOf(checkInvariants(engine));
    assert.ok(rules.includes('BALANCO_TANQUE@tank-01'));
    assert.ok(rules.includes('VOLUME_FORA_LIMITES@tank-01'));
});

test('checagens: detecta trocador violando a 2ª lei', () => {
    const engine = createEngine();
    const trocador = new TrocadorCalorLogico('TC-01', 'hx-01', 0, 0);
    engine.add(trocador);
    trocador.vazao1Lps = 1;
    trocador.temperaturaEntradaC = 20;
    trocador.temperaturaServicoC = 80;
    trocador.temperaturaSaidaC = 50;
    assert.deepEqual(checkInvariants(engine), []);

    trocador.temperaturaSaidaC = 85;
    assert.deepEqual(rulesOf(checkInvariants(engine)), ['TEMPERATURA_TROCADOR@hx-01']);
});

test('checagens: contagem do solver é o delta do acumulado de cada instância', () => {
    const state = (hits) => ({ instances: { globalHydraulicSolver: hits } });

    assert.equal(solverHitsDuringTick(state(3), state(5)), 2, 'delta do acumulado');
    assert.equal(solverHitsDuringTick(state(3), state(3)), 0);
    assert.equal(solverHitsDuringTick({ instances: {} }, state(9)), 0, 'solver novo começa sem histórico');
});

test('checagens: solver que atinge o limite durante o tick é reportado', () => {
    const { engine } = createValveLine();
    const monitor = createInvariantMonitor({ engine, logger: silentLogger });
    const originalSolve = engine.tickPipeline.solveHydraulicNetwork.bind(engine.tickPipeline);
    engine.tickPipeline.solveHydraulicNetwork = (dt) => {
        originalSolve(dt);
        engine.globalHydraulicSolver.metrics.maxIterationsHit += 1;
    };

    monitor.start();
    createTickStepper({ engine, logger: silentLogger }).step(3);
    monitor.stop();

    const row = monitor.report().find((violation) => violation.regra === 'SOLVER_NAO_CONVERGIU');
    assert.equal(row.vezes, 3);
});

test('checagens: trocador só pela corrente 2 (utilidade) também é checado', () => {
    const engine = createEngine();
    const trocador = new TrocadorCalorLogico('TC-01', 'hx-01', 0, 0);
    engine.add(trocador);
    trocador.vazao1Lps = 0;
    trocador.vazao2Lps = 1;
    trocador.temperaturaEntrada2C = 20;
    trocador.temperaturaServicoC = 80;
    trocador.temperaturaSaida2C = 60;
    assert.deepEqual(checkInvariants(engine), []);

    trocador.temperaturaSaida2C = 95;
    const [violation] = checkInvariants(engine);
    assert.equal(violation.regra, 'TEMPERATURA_TROCADOR');
    assert.equal(violation.campo, 'corrente2');
});

test('checagens: 2ª lei usa a temperatura de equilíbrio quando há atraso térmico', () => {
    const engine = createEngine();
    const trocador = new TrocadorCalorLogico('TC-01', 'hx-01', 0, 0);
    engine.add(trocador);
    trocador.vazao1Lps = 1;
    trocador.temperaturaEntradaC = 20;
    trocador.temperaturaServicoC = 50;
    trocador.temperaturaSaidaC = 69;
    trocador.temperaturaSaidaAlvoC = 45;

    assert.deepEqual(checkInvariants(engine), [], 'saída ainda esfriando (inércia) não é violação');
});

test('checagens: pressões de sucção/descarga e por corrente também são checadas', () => {
    const { engine, valvula } = createValveLine();
    valvula.pressaoSucaoAtualBar = -1.5;
    valvula.pressaoEntrada2AtualBar = -2;

    const violations = checkInvariants(engine).filter((violation) => violation.regra === 'PRESSAO_ABAIXO_VACUO');
    assert.deepEqual(violations.map((violation) => violation.campo).sort(), ['pressaoEntrada2AtualBar', 'pressaoSucaoAtualBar']);
});

test('checagens: repetições com valores variando viram uma única ocorrência', () => {
    const { engine, saida } = createValveLine();
    const warnings = [];
    const monitor = createInvariantMonitor({ engine, logger: { warn: (message) => warnings.push(message) } });
    const stepper = createTickStepper({ engine, logger: silentLogger });
    stepper.step(30);

    let factor = 0.5;
    const originalSync = engine.tickPipeline.syncPhysicalMetrics.bind(engine.tickPipeline);
    engine.tickPipeline.syncPhysicalMetrics = (dt) => {
        originalSync(dt);
        factor *= 0.9;
        engine.connectionStateStore.get(saida).flowLps *= factor;
    };

    monitor.start();
    stepper.step(10);
    monitor.stop();

    const rows = monitor.report();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].regra, 'BALANCO_PASSANTE');
    assert.equal(rows[0].vezes, 10);
    assert.notEqual(rows[0].valor, rows[0].ultimoValor);
    assert.equal(warnings.length, 1);
});

test('checagens: monitor agrupa repetições e avisa só na primeira ocorrência', () => {
    const { engine, valvula } = createValveLine();
    const warnings = [];
    const monitor = createInvariantMonitor({ engine, logger: { warn: (message) => warnings.push(message) } });
    const stepper = createTickStepper({ engine, logger: silentLogger });

    monitor.start();
    stepper.step(5);
    const originalSync = valvula.sincronizarMetricasFisicas.bind(valvula);
    valvula.sincronizarMetricasFisicas = (...args) => {
        originalSync(...args);
        valvula.pressaoSaidaAtualBar = Number.NaN;
    };
    stepper.step(10);
    monitor.stop();

    const [row] = monitor.report();
    assert.equal(row.regra, 'NAO_FINITO');
    assert.equal(row.onde, 'valve-01');
    assert.equal(row.vezes, 10);
    assert.equal(row.primeiroTick, 6);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /valve-01 · pressaoSaidaAtualBar = NaN · tick 6/);
});

test('checagens: pausarNoErro interrompe passo(n) no tick da violação', () => {
    const { engine, valvula } = createValveLine();
    const monitor = createInvariantMonitor({ engine, logger: silentLogger });
    const stepper = createTickStepper({ engine, logger: silentLogger, shouldHalt: () => monitor.consumeHalt() });

    let ticks = 0;
    const originalSync = valvula.sincronizarMetricasFisicas.bind(valvula);
    valvula.sincronizarMetricasFisicas = (...args) => {
        originalSync(...args);
        ticks += 1;
        if (ticks >= 7) valvula.pressaoSaidaAtualBar = Number.NaN;
    };

    monitor.start({ pausarNoErro: true });
    const result = stepper.step(100);
    monitor.stop();

    assert.equal(result.interrompido, true);
    assert.equal(result.ticks, 7);
    assert.equal(engine.isRunning, false);
});

// Frame de 150 ms reais a velocidade 1: 3 passos fixos de 0,05 s dentro de um único run().
function runLiveFrameWithThreeSubsteps(engine) {
    engine.isRunning = true;
    engine.tickPipeline.run(1000); // 1º frame: só registra o relógio
    engine.tickPipeline.run(1150);
}

test('checagens: com passo fixo, cada subpasso do frame é checado', () => {
    const { engine, valvula } = createValveLine();
    const monitor = createInvariantMonitor({ engine, logger: silentLogger });
    valvula.campoDeTeste = Number.NaN;

    monitor.start();
    runLiveFrameWithThreeSubsteps(engine);
    monitor.stop();

    const [row] = monitor.report();
    assert.equal(row.regra, 'NAO_FINITO');
    assert.equal(row.vezes, 3);
    assert.equal(row.ultimoTick, 3);
});

test('checagens: pausarNoErro descarta os subpassos restantes do frame', () => {
    const { engine, valvula } = createValveLine();
    const monitor = createInvariantMonitor({ engine, logger: silentLogger });
    valvula.campoDeTeste = Number.NaN;

    monitor.start({ pausarNoErro: true });
    runLiveFrameWithThreeSubsteps(engine);
    monitor.stop();

    assert.equal(engine.isRunning, false);
    assert.ok(Math.abs(engine.elapsedTime - 0.05) < 1e-9, `elapsedTime = ${engine.elapsedTime}`);
    assert.equal(monitor.report()[0].vezes, 1);
});

test('checagens: depois da pausa por violação, o ▶ volta a avançar a física', () => {
    const { engine, valvula } = createValveLine();
    const monitor = createInvariantMonitor({ engine, logger: silentLogger });
    valvula.campoDeTeste = Number.NaN;
    monitor.start({ pausarNoErro: true });
    runLiveFrameWithThreeSubsteps(engine);
    delete valvula.campoDeTeste; // usuário corrige e dá ▶

    engine.isRunning = true;
    engine.tickPipeline.advance(0.05);
    engine.isRunning = false;
    engine.tickPipeline.advance(0.05); // pausado de novo: passo direto ainda roda
    monitor.stop();

    assert.ok(Math.abs(engine.elapsedTime - 0.15) < 1e-9, `elapsedTime = ${engine.elapsedTime}`);
});

test('medir: com vigiar pausando no erro, passos descartados não contam', async () => {
    const { createTickProfiler } = await import('../js/debug/TickProfiler.js');
    const { engine, valvula } = createValveLine();
    const monitor = createInvariantMonitor({ engine, logger: silentLogger });
    const profiler = createTickProfiler({ engine, now: () => 0 });
    valvula.campoDeTeste = Number.NaN;
    monitor.start({ pausarNoErro: true }); // ligado antes, como no boot do modo debug
    profiler.start(); // camada por fora da do vigiar
    runLiveFrameWithThreeSubsteps(engine);
    const rows = profiler.stop();
    monitor.stop();

    assert.match(rows.at(-1).descricao, /^1 frame\(s\) · 1 passo\(s\) de física \(1 por frame\)/);
});

function createClosedTankLine({ tanqueReal = false } = {}) {
    const engine = createEngine();
    if (tanqueReal) engine.setUsarTanqueReal(true); // colchão de gás: toggle "Tanque real" ligado
    const fonte = new FonteLogica('F-01', 'inlet-01', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const tanque = new TanqueLogico('T-01', 'tank-01', 160, 0);
    const dreno = new DrenoLogico('D-01', 'outlet-01', 320, 0);
    tanque.tipoTanque = 'fechado';
    fonte.pressaoFonteBar = 2;
    fonte.vazaoMaxima = 40;
    [fonte, tanque, dreno].forEach((component) => engine.add(component));
    connect(engine, fonte, tanque);
    const saida = connect(engine, tanque, dreno);
    createTickStepper({ engine, logger: silentLogger }).step(30);
    return { engine, tanque, saida };
}

// Corta a saída pela metade, com o tanque registrando o mesmo valor (só o balanço entrada × saída quebra).
function halveTankOutlet(engine, tanque, saida) {
    const state = engine.connectionStateStore.get(saida);
    state.flowLps *= 0.5;
    tanque.lastQout = state.flowLps;
}

test('checagens: tanque passante (padrão) exige entrada = saída', () => {
    const { engine, tanque, saida } = createClosedTankLine();
    assert.equal(tanque.isPassante(), true);
    assert.ok(engine.connectionStateStore.get(saida).flowLps > 0, 'o passante deve deixar passar vazão');
    assert.deepEqual(checkInvariants(engine), []);

    halveTankOutlet(engine, tanque, saida);
    assert.deepEqual(rulesOf(checkInvariants(engine)), ['BALANCO_PASSANTE@tank-01']);
});

test('checagens: tanque real acumula; entrada ≠ saída não é violação', () => {
    const { engine, tanque, saida } = createClosedTankLine({ tanqueReal: true });
    assert.equal(tanque.isPassante(), false);
    halveTankOutlet(engine, tanque, saida);
    assert.deepEqual(checkInvariants(engine), []);
});

test('checagens: vaso fechado real não passa do volume no set da PSV', () => {
    const { engine, tanque } = createClosedTankLine({ tanqueReal: true });
    assert.deepEqual(checkInvariants(engine), []);
    const volumeAlivioL = tanque.getVolumeAlivioL(engine.hydraulicContext.getComponentFluid(tanque));
    assert.ok(volumeAlivioL < tanque.capacidadeMaxima, 'com a PSV padrão, V_set fica abaixo da capacidade');

    tanque.volumeAtual = volumeAlivioL + 1;
    assert.deepEqual(rulesOf(checkInvariants(engine)), ['VOLUME_ACIMA_PSV@tank-01']);

    tanque.pressaoAlivioBar = null; // sem PSV: o limite volta a ser só a capacidade
    assert.deepEqual(checkInvariants(engine), []);
});

import assert from 'node:assert/strict';
import test from 'node:test';

import { SistemaSimulacao } from '../js/application/engine/SimulationEngine.js';
import {
    FIXED_PHYSICS_DT_S,
    MAX_FRAME_REAL_SECONDS,
    MAX_SUBSTEPS_PER_FRAME
} from '../js/application/engine/SimulationTickPipeline.js';
import { SteadyStateMonitor } from '../js/application/engine/SteadyStateMonitor.js';
import { DrenoLogico } from '../js/domain/components/DrenoLogico.js';
import { FonteLogica } from '../js/domain/components/FonteLogica.js';
import { TanqueLogico } from '../js/domain/components/TanqueLogico.js';
import { ConnectionModel } from '../js/domain/models/ConnectionModel.js';

const T0_MS = 1000;

function createPlant() {
    const engine = new SistemaSimulacao();
    engine.usarAlturaRelativa = false;

    const fonte = new FonteLogica('F-01', 'inlet-01', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const tanque = new TanqueLogico('T-01', 'tank-01', 160, 0);
    const dreno = new DrenoLogico('D-01', 'outlet-01', 320, 0);
    fonte.pressaoFonteBar = 2;
    fonte.vazaoMaxima = 40;
    fonte.conectarSaida(tanque);
    tanque.conectarSaida(dreno);

    [fonte, tanque, dreno].forEach((component) => engine.add(component));
    engine.addConnection(new ConnectionModel({ sourceId: fonte.id, targetId: tanque.id }));
    engine.addConnection(new ConnectionModel({ sourceId: tanque.id, targetId: dreno.id }));

    const counter = { steps: 0, dts: [] };
    const originalAdvance = engine.tickPipeline.advance.bind(engine.tickPipeline);
    engine.tickPipeline.advance = (dt) => {
        counter.steps += 1;
        counter.dts.push(dt);
        return originalAdvance(dt);
    };

    // Equivale a engine.start() sem requestAnimationFrame.
    engine.isRunning = true;
    engine.lastTime = T0_MS;
    return { engine, tanque, counter };
}

function runFrames(engine, { fps, seconds, startMs = T0_MS }) {
    const frames = Math.round(fps * seconds);
    for (let i = 1; i <= frames; i += 1) engine.tickPipeline.run(startMs + (i * 1000) / fps);
}

test('passo fixo: 60 fps e 30 fps por 20 s dão o mesmo número de passos e o mesmo estado', () => {
    const a = createPlant();
    const b = createPlant();

    runFrames(a.engine, { fps: 60, seconds: 20 });
    runFrames(b.engine, { fps: 30, seconds: 20 });

    assert.equal(a.counter.steps, 400);
    assert.equal(b.counter.steps, a.counter.steps);
    assert.ok(a.counter.dts.every((dt) => dt === FIXED_PHYSICS_DT_S));
    assert.ok(Math.abs(a.engine.elapsedTime - b.engine.elapsedTime) <= FIXED_PHYSICS_DT_S);
    assert.ok(Math.abs(a.engine.elapsedTime - 20) <= FIXED_PHYSICS_DT_S);
    assert.equal(a.tanque.volumeAtual, b.tanque.volumeAtual, 'mesma sequência de passos, mesmo estado');
    assert.ok(a.tanque.volumeAtual > 0);
});

test('passo fixo: velocidade 10x a 60 fps avança ~10x o tempo real (sem corte em 0,1 s)', () => {
    const { engine } = createPlant();
    engine.velocidade = 10;

    runFrames(engine, { fps: 60, seconds: 5 });

    assert.ok(Math.abs(engine.elapsedTime - 50) <= FIXED_PHYSICS_DT_S + 1e-9, `elapsed=${engine.elapsedTime}`);
});

test('passo fixo: frame de 5 s (aba oculta) é limitado a 0,25 s reais e a 40 subpassos', () => {
    const slow = createPlant();
    slow.engine.tickPipeline.run(T0_MS + 5000);
    assert.equal(slow.counter.steps, Math.round(MAX_FRAME_REAL_SECONDS / FIXED_PHYSICS_DT_S));
    assert.ok(slow.engine.elapsedTime <= MAX_FRAME_REAL_SECONDS + 1e-9);

    const fast = createPlant();
    fast.engine.velocidade = 10;
    fast.engine.tickPipeline.run(T0_MS + 5000);
    // 0,25 s x 10 = 2,5 s = 50 passos pedidos; o limite corta em 40.
    assert.equal(fast.counter.steps, MAX_SUBSTEPS_PER_FRAME);
    assert.ok(Math.abs(fast.engine.elapsedTime - MAX_SUBSTEPS_PER_FRAME * FIXED_PHYSICS_DT_S) < 1e-9);
    assert.equal(fast.engine.tickPipeline.accumulatorS, 0, 'o excedente é descartado, sem dívida');

    const stepsBefore = fast.counter.steps;
    fast.engine.tickPipeline.run(T0_MS + 5000 + 1000 / 60);
    assert.ok(fast.counter.steps - stepsBefore <= 4, 'o frame seguinte volta ao ritmo normal');
});

test('passo fixo: primeiro frame (lastTime = 0) e retomada após pausa não geram salto', () => {
    const { engine, counter } = createPlant();

    engine.lastTime = 0;
    engine.tickPipeline.run(987654);
    assert.equal(counter.steps, 0, 'lastTime = 0 conta como frame zero');
    assert.equal(engine.lastTime, 987654);

    // Acumula resíduo e simula stop() + start(): o engine regrava lastTime e o acumulador reinicia.
    engine.tickPipeline.run(987654 + 40);
    assert.ok(engine.tickPipeline.accumulatorS > 0);
    engine.isRunning = false;
    engine.tickPipeline.run(987654 + 60000);
    assert.equal(counter.steps, 0, 'run() parado não faz nada');
    engine.isRunning = true;
    engine.lastTime = 987654 + 60000;
    engine.tickPipeline.run(987654 + 60000 + 10);
    assert.equal(counter.steps, 0, 'primeiro frame após retomar não gera passo');
    assert.ok(Math.abs(engine.tickPipeline.accumulatorS - 0.01) < 1e-9, 'resíduo antigo descartado');

    engine.tickPipeline.resetClock();
    assert.equal(engine.tickPipeline.accumulatorS, 0);
});

test('passo fixo: advance(dt) continua sendo um passo do tamanho pedido e run(stepDt) ignora o acumulador', () => {
    const { engine, counter } = createPlant();

    engine.tickPipeline.advance(0.1);
    assert.ok(Math.abs(engine.elapsedTime - 0.1) < 1e-12);

    engine.tickPipeline.run(T0_MS + 1, { stepDt: 0.02 });
    assert.equal(counter.steps, 2);
    assert.ok(Math.abs(engine.elapsedTime - 0.12) < 1e-12);
    assert.equal(engine.tickPipeline.accumulatorS, 0);
});

test('regime permanente: tolerância de vazão é max(piso, 1e-4 x |vazão|); volume e temperatura são absolutos', () => {
    const monitor = new SteadyStateMonitor();

    assert.equal(monitor.getTolerance({ kind: 'flow', value: 0.5 }), 1e-3, 'piso absoluto');
    assert.ok(Math.abs(monitor.getTolerance({ kind: 'flow', value: 100 }) - 1e-2) < 1e-12);
    assert.equal(monitor.getTolerance({ kind: 'volume', value: 5000 }), 1e-3, 'desbalanço de massa não escala com o tanque');
    assert.equal(monitor.getTolerance({ kind: 'temperature', value: 500 }), 1e-3);
});

test('regime permanente: a janela de 10 s é contada em tempo simulado, independente do fps', () => {
    const results = [60, 30].map((fps) => {
        const { engine } = createPlant();
        let steadyAtS = null;
        const frames = fps * 600;
        for (let i = 1; i <= frames && steadyAtS === null; i += 1) {
            engine.tickPipeline.run(T0_MS + (i * 1000) / fps);
            if (engine.getSteadyStateStatus().steady) steadyAtS = engine.elapsedTime;
        }
        return steadyAtS;
    });

    assert.ok(results[0] !== null, 'a planta simples chega ao regime');
    assert.ok(Math.abs(results[0] - results[1]) <= FIXED_PHYSICS_DT_S + 1e-9);
});

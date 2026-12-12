import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { FLUID_PRESETS, SistemaSimulacao } from '../js/application/engine/SimulationEngine.js';
import { ConnectionModel } from '../js/domain/models/ConnectionModel.js';
import { analyzeHydraulicNetwork } from '../js/domain/services/HydraulicNetworkAnalyzer.js';
import { BombaLogica } from '../js/domain/components/BombaLogica.js';
import { DrenoLogico } from '../js/domain/components/DrenoLogico.js';
import { FonteLogica } from '../js/domain/components/FonteLogica.js';
import { TanqueLogico } from '../js/domain/components/TanqueLogico.js';
import { TrocadorCalorLogico } from '../js/domain/components/TrocadorCalorLogico.js';
import { ValvulaLogica } from '../js/domain/components/ValvulaLogica.js';
import { buildNetworkDiagnosticState, describeSolverDiagnostics } from '../js/presentation/controllers/NetworkDiagnosticsController.js';

const DOMAIN_ROOT = path.resolve('js/domain');

function createEngine() {
    const engine = new SistemaSimulacao();
    engine.isRunning = true;
    engine.usarAlturaRelativa = false;
    return engine;
}

function runSinglePhysicsStep(engine, dt = 0.1) {
    engine.componentes.forEach((component) => {
        component.atualizarDinamica(dt, engine.hydraulicContext.getComponentFluid(component) || engine.fluidoOperante);
    });
    engine.resolveHydraulicNetwork(dt);
    engine.componentes.forEach((component) => {
        component.sincronizarMetricasFisicas(engine.hydraulicContext.getComponentFluid(component) || engine.fluidoOperante);
    });
}

function runPhysicsSteps(engine, steps = 120, dt = 0.1) {
    for (let i = 0; i < steps; i += 1) {
        runSinglePhysicsStep(engine, dt);
    }
}

function runAutomaticPhysicsStep(engine, dt = 0.1) {
    engine.componentes.forEach((component) => {
        component.atualizarDinamica(dt, engine.hydraulicContext.getComponentFluid(component) || engine.fluidoOperante);
    });
    engine.resolveHydraulicNetwork(dt);
    engine.componentes.forEach((component) => {
        const fluid = engine.hydraulicContext.getComponentFluid(component) || engine.fluidoOperante;
        if (component instanceof TanqueLogico) component.atualizarFisica(dt, fluid);
        else component.sincronizarMetricasFisicas(fluid);
    });
}

function runAutomaticPhysicsSteps(engine, steps = 60, dt = 0.1) {
    for (let i = 0; i < steps; i += 1) {
        runAutomaticPhysicsStep(engine, dt);
    }
}

// Passo real da aplicação (inclui o PID dos tanques).
function runControlledAutomaticPhysicsStep(engine, dt = 0.1) {
    engine.tickPipeline.advance(dt);
}

function runControlledAutomaticPhysicsSteps(engine, steps = 60, dt = 0.1) {
    for (let i = 0; i < steps; i += 1) {
        runControlledAutomaticPhysicsStep(engine, dt);
    }
}

function listDomainFiles(dirPath) {
    return fs.readdirSync(dirPath, { withFileTypes: true }).flatMap((entry) => {
        const fullPath = path.join(dirPath, entry.name);
        if (entry.isDirectory()) return listDomainFiles(fullPath);
        return entry.isFile() && fullPath.endsWith('.js') ? [fullPath] : [];
    });
}

test('módulos de domínio não importam engine global, DOM, Chart ou controllers', () => {
    const domainFiles = listDomainFiles(DOMAIN_ROOT);
    const forbiddenImportPatterns = [
        /from\s+['"][^'"]*MotorFisico\.js['"]/,
        /from\s+['"][^'"]*controllers\/[^'"]*['"]/,
        /from\s+['"][^'"]*Chart[^'"]*['"]/,
        /from\s+['"][^'"]*document[^'"]*['"]/
    ];

    domainFiles.forEach((filePath) => {
        const content = fs.readFileSync(filePath, 'utf8');
        forbiddenImportPatterns.forEach((pattern) => {
            assert.ok(
                !pattern.test(content),
                `Import indevido encontrado em ${filePath}: ${pattern}`
            );
        });

        assert.ok(!content.includes('document.'), `Referência direta a document encontrada em ${filePath}`);
        assert.ok(!content.includes('Chart('), `Referência direta a Chart encontrada em ${filePath}`);
    });
});

test('Cano que sai da fonte usa o fluido definido na entrada', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-01', 'inlet-01', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const dreno = new DrenoLogico('D-01', 'outlet-01', 160, 0);

    fonte.pressaoFonteBar = 2;
    fonte.vazaoMaxima = 40;
    fonte.atualizarFluidoEntrada({
        nome: 'Fluido viscoso',
        densidade: 1200,
        viscosidadeDinamicaPaS: 2,
        pressaoVaporBar: 0.002
    });
    dreno.pressaoSaidaBar = 0;
    fonte.conectarSaida(dreno);

    const connection = new ConnectionModel({ sourceId: fonte.id, targetId: dreno.id });
    engine.add(fonte);
    engine.add(dreno);
    engine.addConnection(connection);

    runSinglePhysicsStep(engine);

    const state = engine.getConnectionState(connection);
    assert.equal(engine.hydraulicContext.getConnectionFluid(connection), fonte.fluidoEntrada);
    assert.ok(state.flowLps > 0, 'A fonte deve fornecer vazao com o fluido de entrada');
    assert.ok(state.reynolds < 1000, 'Reynolds deve refletir a viscosidade configurada na entrada');
});

test('agua tem maior vazao que oleo leve em ramais equivalentes para tanque', () => {
    const measureFlowToTank = (presetId) => {
        const engine = createEngine();
        const fonte = new FonteLogica(`F-${presetId}`, `inlet-${presetId}`, 0, 0);
        fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
        const tanque = new TanqueLogico(`T-${presetId}`, `tank-${presetId}`, 160, 0);
        tanque.tipoTanque = 'atmosferico';
        const connection = new ConnectionModel({ comprimentoM: 100, sourceId: fonte.id, targetId: tanque.id });

        fonte.pressaoFonteBar = 0.5;
        fonte.vazaoMaxima = 500;
        fonte.atualizarFluidoEntrada(FLUID_PRESETS[presetId], { presetId });
        tanque.volumeAtual = 0;
        tanque.capacidadeMaxima = 100000;
        fonte.conectarSaida(tanque);

        engine.add(fonte);
        engine.add(tanque);
        engine.addConnection(connection);
        runPhysicsSteps(engine, 120, 0.1);

        return engine.getConnectionState(connection).flowLps;
    };

    const waterFlowLps = measureFlowToTank('agua');
    const lightOilFlowLps = measureFlowToTank('oleo_leve');

    assert.ok(
        waterFlowLps > lightOilFlowLps,
        `Água deve escoar mais rápido que óleo leve em ramais iguais: água=${waterFlowLps}, óleo=${lightOilFlowLps}`
    );
});

test('bomba ativa na saida do tanque aumenta vazao sem pressao incoerente', () => {
    const measureTankDrainFlow = (usarAlturaRelativa, withPump) => {
        const engine = createEngine();
        engine.usarAlturaRelativa = usarAlturaRelativa;

        const tanque = new TanqueLogico('T-01', 'T-01', 180, 120);
        tanque.tipoTanque = 'atmosferico';
        tanque.considerarPerdasBocais = true;
        const dreno = new DrenoLogico('D-01', 'outlet-01', 520, 260);

        tanque.volumeAtual = 999;
        tanque.capacidadeMaxima = 1000;
        tanque.alturaUtilMetros = 2.4;
        tanque.fluidoConteudo = { ...FLUID_PRESETS.agua };
        tanque.conectarSaida(dreno);
        dreno.pressaoSaidaBar = 0;

        engine.add(tanque);
        engine.add(dreno);

        let pump = null;
        let pumpOutletConnection = null;

        if (withPump) {
            pump = new BombaLogica('P-01', 'P-01', 380, 210);
            pump.vazaoNominal = 45;
            pump.pressaoMaxima = 5;
            pump.grauAcionamento = 100;
            pump.acionamentoEfetivo = 100;
            tanque.saidas = [];
            tanque.conectarSaida(pump);
            pump.conectarSaida(dreno);
            // Linhas curtas: com o padrão de 100 m em DN80, a sucção perto da vazão máxima da curva
            // cavitaria de verdade (só o atrito passaria de 7 bar); o cenário-base aqui é sem cavitação.
            const tankPump = new ConnectionModel({ sourceId: tanque.id, targetId: pump.id, extraLengthM: 0 });
            pumpOutletConnection = new ConnectionModel({ sourceId: pump.id, targetId: dreno.id, extraLengthM: 0 });
            engine.add(pump);
            engine.addConnection(tankPump);
            engine.addConnection(pumpOutletConnection);
        } else {
            const tankDrain = new ConnectionModel({ sourceId: tanque.id, targetId: dreno.id, extraLengthM: 0 });
            engine.addConnection(tankDrain);
        }

        runPhysicsSteps(engine, 30, 0.1);

        if (!withPump) return { flowLps: dreno.vazaoRecebidaLps };

        const outletState = engine.getConnectionState(pumpOutletConnection);
        return {
            flowLps: outletState.flowLps,
            pump
        };
    };

    [false, true].forEach((usarAlturaRelativa) => {
        const direct = measureTankDrainFlow(usarAlturaRelativa, false);
        const pumped = measureTankDrainFlow(usarAlturaRelativa, true);

        // A bomba (qMax 45 L/s) satura perto de 43 L/s. Com altura relativa o cano direto tem só o
        // desnível (1,75 m; o dx é layout) e já escoa ~33 L/s, então a razão fica em ~1,32 (43,47/32,86).
        assert.ok(
            pumped.flowLps > direct.flowLps * (usarAlturaRelativa ? 1.2 : 1.5),
            `Bomba deve elevar a vazao do tanque: altura=${usarAlturaRelativa}, direto=${direct.flowLps}, bomba=${pumped.flowLps}`
        );
        assert.ok(
            pumped.pump.pressaoDescargaAtualBar > pumped.pump.pressaoSucaoAtualBar,
            `Pressao da bomba deve subir atraves do rotor: succao=${pumped.pump.pressaoSucaoAtualBar}, descarga=${pumped.pump.pressaoDescargaAtualBar}`
        );
        assert.ok(
            pumped.pump.fatorCavitacaoAtual > 0.95,
            `Bomba nao deveria cavitar nesse cenario base: fator=${pumped.pump.fatorCavitacaoAtual}`
        );
    });
});

test('bomba na saida de tanque vazio indica falta de liquido na succao', () => {
    const engine = createEngine();
    engine.usarAlturaRelativa = true;

    const tanque = new TanqueLogico('T-01', 'T-01', 180, 120);
    const bomba = new BombaLogica('P-01', 'P-01', 360, 180);
    const dreno = new DrenoLogico('D-01', 'outlet-01', 520, 240);

    tanque.volumeAtual = 0;
    tanque.capacidadeMaxima = 1000;
    tanque.alturaUtilMetros = 2.4;
    tanque.alturaBocalSaidaM = 0.1;
    tanque.fluidoConteudo = { ...FLUID_PRESETS.agua };
    bomba.vazaoNominal = 45;
    bomba.pressaoMaxima = 5;
    bomba.grauAcionamento = 100;
    bomba.acionamentoEfetivo = 100;

    tanque.conectarSaida(bomba);
    bomba.conectarSaida(dreno);

    const tankPump = new ConnectionModel({ sourceId: tanque.id, targetId: bomba.id });
    const pumpDrain = new ConnectionModel({ sourceId: bomba.id, targetId: dreno.id });

    engine.add(tanque);
    engine.add(bomba);
    engine.add(dreno);
    engine.addConnection(tankPump);
    engine.addConnection(pumpDrain);

    runPhysicsSteps(engine, 5, 0.1);

    assert.equal(tanque.volumeAtual, 0);
    assert.equal(bomba.fluxoReal, 0);
    assert.equal(bomba.npshDisponivelM, 0);
    assert.ok(bomba.margemNpshM < 0, `Bomba sem liquido deve ter margem negativa: ${bomba.margemNpshM}`);
    assert.equal(bomba.fatorCavitacaoAtual, 0);
    assert.equal(bomba.getCondicaoSucaoAtual(), 'Sem líquido suficiente');
});

test('bomba sem NPSHa suficiente entra em cavitacao e nao sustenta succao impossivel', () => {
    const engine = createEngine();
    engine.usarAlturaRelativa = true;

    const fonte = new FonteLogica('F-HIGH-LIFT', 'inlet-high-lift', 0, 1000);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const bomba = new BombaLogica('P-HIGH-LIFT', 'P-HIGH-LIFT', 160, -1000);
    const dreno = new DrenoLogico('D-HIGH-LIFT', 'outlet-high-lift', 320, -900);

    fonte.pressaoFonteBar = 0.5;
    fonte.vazaoMaxima = 500;
    bomba.vazaoNominal = 45;
    bomba.pressaoMaxima = 5;
    bomba.grauAcionamento = 100;
    bomba.acionamentoEfetivo = 100;
    dreno.pressaoSaidaBar = 0;

    fonte.conectarSaida(bomba);
    bomba.conectarSaida(dreno);

    const entradaBomba = new ConnectionModel({ sourceId: fonte.id, targetId: bomba.id });
    const saidaBomba = new ConnectionModel({ sourceId: bomba.id, targetId: dreno.id });

    [fonte, bomba, dreno].forEach((component) => engine.add(component));
    [entradaBomba, saidaBomba].forEach((connection) => engine.addConnection(connection));

    runPhysicsSteps(engine, 20, 0.1);

    assert.equal(engine.getConnectionState(saidaBomba).flowLps, 0);
    assert.equal(bomba.fluxoReal, 0);
    assert.equal(bomba.fatorCavitacaoAtual, 0);
    assert.ok(bomba.margemNpshM < 0, `Bomba sem NPSHa deve ter margem negativa: ${bomba.margemNpshM}`);
    assert.equal(bomba.getCondicaoSucaoAtual(), 'Cavitando');
});

test('vazao em bomba responde a pressao de entrada sem interferencia do set point', () => {
    const medirVazaoComPressaoEntrada = (pressaoFonteBar) => {
        const engine = createEngine();
        const fonte = new FonteLogica(`F-${pressaoFonteBar}`, `Fonte-${pressaoFonteBar}`, 0, 0);
        fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
        const bomba = new BombaLogica(`B-${pressaoFonteBar}`, `Bomba-${pressaoFonteBar}`, 120, 0);
        const dreno = new DrenoLogico(`D-${pressaoFonteBar}`, `Dreno-${pressaoFonteBar}`, 240, 0);

        fonte.pressaoFonteBar = pressaoFonteBar;
        fonte.vazaoMaxima = 500;
        bomba.vazaoNominal = 90;
        bomba.pressaoMaxima = 2;
        bomba.grauAcionamento = 100;
        bomba.acionamentoEfetivo = 100;
        dreno.pressaoSaidaBar = 0;

        fonte.conectarSaida(bomba);
        bomba.conectarSaida(dreno);
        const entradaBomba = new ConnectionModel({ sourceId: fonte.id, targetId: bomba.id });
        const saidaBomba = new ConnectionModel({ sourceId: bomba.id, targetId: dreno.id });

        [fonte, bomba, dreno].forEach((component) => engine.add(component));
        [entradaBomba, saidaBomba].forEach((connection) => engine.addConnection(connection));
        runPhysicsSteps(engine, 40, 0.1);

        return {
            vazao: engine.getConnectionState(saidaBomba).flowLps,
            bomba
        };
    };

    const baixaPressao = medirVazaoComPressaoEntrada(0.1);
    const altaPressao = medirVazaoComPressaoEntrada(1.5);

    assert.ok(
        altaPressao.vazao > baixaPressao.vazao * 1.05,
        `A vazao deve crescer com maior pressao de entrada: baixa=${baixaPressao.vazao}, alta=${altaPressao.vazao}`
    );
    assert.ok(
        altaPressao.bomba.pressaoSucaoAtualBar > baixaPressao.bomba.pressaoSucaoAtualBar,
        'A pressao de succao da bomba deve refletir a pressao imposta na entrada'
    );
});

test('valvula totalmente aberta com Cv alto se aproxima de tubo equivalente', () => {
    const buildTank = (id) => {
        const tanque = new TanqueLogico(id, id, 0, 0);
        tanque.considerarPerdasBocais = true;
        tanque.volumeAtual = 999;
        tanque.capacidadeMaxima = 1000;
        tanque.alturaUtilMetros = 2.4;
        tanque.fluidoConteudo = { ...FLUID_PRESETS.agua };
        return tanque;
    };

    const measureEquivalentPipe = () => {
        const engine = createEngine();
        const tanque = buildTank('T-pipe');
        const dreno = new DrenoLogico('D-pipe', 'D-pipe', 200, 0);
        const connection = new ConnectionModel({
            sourceId: tanque.id,
            targetId: dreno.id,
            extraLengthM: 1,
            perdaLocalK: 0
        });

        tanque.conectarSaida(dreno);
        engine.add(tanque);
        engine.add(dreno);
        engine.addConnection(connection);
        runPhysicsSteps(engine, 60, 0.1);

        return engine.getConnectionState(connection).flowLps;
    };

    const measureTransparentValve = () => {
        const engine = createEngine();
        const tanque = buildTank('T-valve');
        const valvula = new ValvulaLogica('V-transparent', 'V-transparent', 100, 0);
        const dreno = new DrenoLogico('D-valve', 'D-valve', 200, 0);

        valvula.aplicarPerfilCaracteristica('custom');
        valvula.setCoeficienteVazao(800);
        valvula.setCoeficientePerda(0);
        valvula.setTipoCaracteristica('linear');
        valvula.setAbertura(100);
        valvula.aberturaEfetiva = 100;

        tanque.conectarSaida(valvula);
        valvula.conectarSaida(dreno);

        const entradaValvula = new ConnectionModel({ sourceId: tanque.id, targetId: valvula.id, extraLengthM: 0, perdaLocalK: 0 });
        const saidaValvula = new ConnectionModel({ sourceId: valvula.id, targetId: dreno.id, extraLengthM: 0, perdaLocalK: 0 });

        [tanque, valvula, dreno].forEach((component) => engine.add(component));
        [entradaValvula, saidaValvula].forEach((connection) => engine.addConnection(connection));
        runPhysicsSteps(engine, 60, 0.1);

        return engine.getConnectionState(saidaValvula).flowLps;
    };

    const pipeFlow = measureEquivalentPipe();
    const valveFlow = measureTransparentValve();
    const relativeDifference = Math.abs(pipeFlow - valveFlow) / pipeFlow;

    // Cv = 800 em DN80 ainda equivale a K ~ 0,14 (perda física de uma válvula aberta),
    // então a válvula fica levemente abaixo do tubo equivalente, sem virar gargalo.
    assert.ok(valveFlow <= pipeFlow, `Valvula aberta nao pode escoar mais que o tubo equivalente: tubo=${pipeFlow}, valvula=${valveFlow}`);
    assert.ok(
        relativeDifference < 0.05,
        `Valvula transparente deve se aproximar de tubo equivalente: tubo=${pipeFlow}, valvula=${valveFlow}`
    );
});

test('cano a jusante de valvula usa pressao fisica apos queda da valvula', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-valve-downstream', 'Entrada-01', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const valvula = new ValvulaLogica('V-valve-downstream', 'V-01', 120, 0);
    const dreno = new DrenoLogico('D-valve-downstream', 'Saida-01', 240, 0);

    fonte.pressaoFonteBar = 0.5;
    fonte.vazaoMaxima = 8.1;
    fonte.atualizarFluidoEntrada(FLUID_PRESETS.agua, { presetId: 'agua' });
    dreno.pressaoSaidaBar = 0.0296;
    dreno.perdaEntradaK = 1.1;
    valvula.aplicarPerfilCaracteristica('quick_opening');
    valvula.setCoeficienteVazao(280);
    valvula.setCoeficientePerda(0.35);
    valvula.setAbertura(50);
    valvula.aberturaEfetiva = 50;

    fonte.conectarSaida(valvula);
    valvula.conectarSaida(dreno);

    const entradaValvula = new ConnectionModel({
        sourceId: fonte.id,
        targetId: valvula.id,
        diameterM: 0.08,
        extraLengthM: 1,
        perdaLocalK: 0
    });
    const saidaValvula = new ConnectionModel({
        sourceId: valvula.id,
        targetId: dreno.id,
        diameterM: 0.08,
        extraLengthM: 1,
        perdaLocalK: 0
    });

    [fonte, valvula, dreno].forEach((component) => engine.add(component));
    [entradaValvula, saidaValvula].forEach((connection) => engine.addConnection(connection));
    runPhysicsSteps(engine, 80, 0.1);

    const upstreamState = engine.getConnectionState(entradaValvula);
    const downstreamState = engine.getConnectionState(saidaValvula);
    const expectedAfterValveBar = Math.max(0, upstreamState.pipeOutletPressureBar - valvula.deltaPAtualBar);

    assert.ok(downstreamState.flowLps > 0, 'O trecho a jusante da valvula deve receber vazao');
    assert.ok(
        Math.abs(downstreamState.pipeInletPressureBar - expectedAfterValveBar) < 0.02,
        `Pressao inicial do cano deve seguir a saida fisica da valvula: esperado=${expectedAfterValveBar}, obtido=${downstreamState.pipeInletPressureBar}`
    );
    assert.ok(
        downstreamState.pipeInletPressureBar > dreno.pressaoSaidaBar + downstreamState.pipePressureDropBar,
        `Pressao inicial do cano nao deve ser recalculada pela saida: entrada=${downstreamState.pipeInletPressureBar}, dreno=${dreno.pressaoSaidaBar}, perdaCano=${downstreamState.pipePressureDropBar}`
    );
});

test('saida apos valvula equal percentage usa pressoes recompostas por perdas reais', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-valve-eq-outlet', 'Entrada-01', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const valvula = new ValvulaLogica('V-valve-eq-outlet', 'V-01', 120, 0);
    const dreno = new DrenoLogico('D-valve-eq-outlet', 'Saida-01', 240, 0);

    fonte.pressaoFonteBar = 0.5;
    fonte.vazaoMaxima = 500;
    fonte.atualizarFluidoEntrada(FLUID_PRESETS.agua, { presetId: 'agua' });
    dreno.pressaoSaidaBar = 0;
    dreno.perdaEntradaK = 0;
    valvula.aplicarPerfilCaracteristica('equal_percentage');
    valvula.setCoeficienteVazao(280);
    valvula.setCoeficientePerda(0);
    valvula.setAbertura(50);
    valvula.aberturaEfetiva = 50;

    fonte.conectarSaida(valvula);
    valvula.conectarSaida(dreno);

    const entradaValvula = new ConnectionModel({
        sourceId: fonte.id,
        targetId: valvula.id,
        diameterM: 0.08,
        extraLengthM: 1,
        perdaLocalK: 0
    });
    const saidaValvula = new ConnectionModel({
        sourceId: valvula.id,
        targetId: dreno.id,
        diameterM: 0.08,
        extraLengthM: 1,
        perdaLocalK: 0
    });

    [fonte, valvula, dreno].forEach((component) => engine.add(component));
    [entradaValvula, saidaValvula].forEach((connection) => engine.addConnection(connection));
    runPhysicsSteps(engine, 80, 0.1);

    const downstreamState = engine.getConnectionState(saidaValvula);
    const expectedPipeOutletBar = Math.max(0, valvula.pressaoSaidaAtualBar - downstreamState.pipePressureDropBar);

    assert.ok(valvula.deltaPAtualBar > 0, 'Valvula deve registrar queda propria');
    assert.ok(downstreamState.pipePressureDropBar > 0, 'Cano a jusante deve registrar perda propria');
    assert.ok(
        Math.abs(downstreamState.pipeInletPressureBar - valvula.pressaoSaidaAtualBar) < 1e-9,
        `Inicio do Cano deve usar a saida fisica da valvula: ${downstreamState.pipeInletPressureBar} vs ${valvula.pressaoSaidaAtualBar}`
    );
    assert.ok(
        Math.abs(downstreamState.pipeOutletPressureBar - expectedPipeOutletBar) < 1e-9,
        `Fim do Cano deve descontar somente a perda do Cano: esperado=${expectedPipeOutletBar}, obtido=${downstreamState.pipeOutletPressureBar}`
    );
    assert.ok(
        Math.abs(downstreamState.pressureBar - downstreamState.pipeOutletPressureBar) < 1e-9,
        'Pressao de chegada exibida deve seguir o extremo final do Cano'
    );
    assert.equal(downstreamState.targetLossBar, 0, 'K zerado da saida nao deve criar queda de entrada');
    assert.ok(
        Math.abs(downstreamState.outletPressureBar - downstreamState.pipeOutletPressureBar) < 1e-9,
        'Sem perda de entrada, pressao recebida pela saida deve igualar o extremo do Cano'
    );
});

test('valvula controlada quase fechada nao vaza quando exibida como 0.0%', () => {
    const engine = createEngine();
    const tanque = new TanqueLogico('T-fecha-sp', 'T-fecha-sp', 0, 0);
    const valvula = new ValvulaLogica('V-fecha-sp', 'V-fecha-sp', 120, 0);
    const dreno = new DrenoLogico('D-fecha-sp', 'D-fecha-sp', 240, 0);

    tanque.volumeAtual = 800;
    tanque.capacidadeMaxima = 1000;
    tanque.alturaUtilMetros = 2.4;
    tanque.fluidoConteudo = { ...FLUID_PRESETS.agua };
    valvula.aplicarControleNivel({ abertura: 0.01, intensidade: 0.0001, ownerId: tanque.id });
    valvula.aberturaEfetiva = 0.01;

    tanque.conectarSaida(valvula);
    valvula.conectarSaida(dreno);

    const entradaValvula = new ConnectionModel({ sourceId: tanque.id, targetId: valvula.id });
    const saidaValvula = new ConnectionModel({ sourceId: valvula.id, targetId: dreno.id });

    [tanque, valvula, dreno].forEach((component) => engine.add(component));
    [entradaValvula, saidaValvula].forEach((connection) => engine.addConnection(connection));

    const volumeInicial = tanque.volumeAtual;
    runAutomaticPhysicsSteps(engine, 3, 0.1);

    assert.equal(valvula.grauAbertura, 0);
    assert.equal(valvula.getAberturaNormalizadaAtual(), 0);
    assert.equal(engine.getConnectionState(entradaValvula).flowLps, 0);
    assert.equal(engine.getConnectionState(saidaValvula).flowLps, 0);
    assert.equal(tanque.volumeAtual, volumeInicial);
});

test('mudar a configuracao zera a memoria de inercia dos canos usada pelo solver global', () => {
    // O termo inercial do solver global usa a vazao do passo anterior gravada na conexao
    // (transientFlowLps); sem zerar, a nova configuracao partiria da vazao antiga.
    const engine = createEngine();
    const fonte = new FonteLogica('F-inercia', 'F-inercia', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const dreno = new DrenoLogico('D-inercia', 'D-inercia', 120, 0);
    fonte.pressaoFonteBar = 1;
    [fonte, dreno].forEach((component) => engine.add(component));
    fonte.conectarSaida(dreno);
    const conexao = new ConnectionModel({ sourceId: fonte.id, targetId: dreno.id });
    engine.addConnection(conexao);

    runControlledAutomaticPhysicsSteps(engine, 20, 0.1);
    assert.ok(conexao.transientFlowLps > 0, `Cano deve guardar a vazao do passo: ${conexao.transientFlowLps}`);

    engine.setUsarAlturaRelativa(true);
    assert.equal(conexao.transientFlowLps, 0);
    assert.equal(conexao.lastResolvedFlowLps, 0);
});

test('valvula mistura fluidos de multiplas entradas e entrega composicao ao tanque', () => {
    const engine = createEngine();
    const fonteAgua = new FonteLogica('F-agua', 'inlet-agua', 0, -40);
    fonteAgua.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const fonteOleo = new FonteLogica('F-oleo', 'inlet-oleo', 0, 40);
    fonteOleo.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const valvula = new ValvulaLogica('V-mix', 'V-mix', 140, 0);
    const tanque = new TanqueLogico('T-mix', 'tank-mix', 280, 0);

    fonteAgua.pressaoFonteBar = 1.5;
    fonteOleo.pressaoFonteBar = 1.5;
    fonteAgua.vazaoMaxima = 80;
    fonteOleo.vazaoMaxima = 80;
    fonteAgua.atualizarFluidoEntrada(FLUID_PRESETS.agua, { presetId: 'agua' });
    fonteOleo.atualizarFluidoEntrada(FLUID_PRESETS.oleo_leve, { presetId: 'oleo_leve' });
    valvula.aberta = true;
    valvula.grauAbertura = 100;
    valvula.aberturaEfetiva = 100;
    tanque.capacidadeMaxima = 100000;
    tanque.volumeAtual = 0;

    fonteAgua.conectarSaida(valvula);
    fonteOleo.conectarSaida(valvula);
    valvula.conectarSaida(tanque);

    const aguaValvula = new ConnectionModel({ sourceId: fonteAgua.id, targetId: valvula.id });
    const oleoValvula = new ConnectionModel({ sourceId: fonteOleo.id, targetId: valvula.id });
    const valvulaTanque = new ConnectionModel({ sourceId: valvula.id, targetId: tanque.id });

    [fonteAgua, fonteOleo, valvula, tanque].forEach((component) => engine.add(component));
    [aguaValvula, oleoValvula, valvulaTanque].forEach((connection) => engine.addConnection(connection));

    for (let i = 0; i < 3; i += 1) {
        engine.componentes.forEach((component) => component.atualizarDinamica(0.1, engine.fluidoOperante));
        engine.resolveHydraulicNetwork(0.1);
        tanque.atualizarFisica(0.1, engine.hydraulicContext.getComponentFluid(tanque));
        [fonteAgua, fonteOleo, valvula].forEach((component) => component.sincronizarMetricasFisicas(engine.hydraulicContext.getComponentFluid(component)));
    }

    const mixedState = engine.getConnectionState(valvulaTanque);
    const mixedFluid = mixedState.fluid;

    assert.ok(mixedState.flowLps > 0, 'A valvula deve entregar vazao ao tanque');
    assert.ok(mixedFluid.composicao['Água'] > 0, 'Mistura deve conter agua');
    assert.ok(mixedFluid.composicao[FLUID_PRESETS.oleo_leve.nome] > 0, 'Mistura deve conter oleo');
    assert.ok(
        mixedFluid.densidade > FLUID_PRESETS.oleo_leve.densidade && mixedFluid.densidade < FLUID_PRESETS.agua.densidade,
        `Densidade misturada deve ficar entre oleo e agua: ${mixedFluid.densidade}`
    );
    assert.ok(tanque.fluidoConteudo.composicao['Água'] > 0, 'Tanque deve armazenar agua da mistura');
    assert.ok(tanque.fluidoConteudo.composicao[FLUID_PRESETS.oleo_leve.nome] > 0, 'Tanque deve armazenar oleo da mistura');
});

test('topologia indexa componentes e conexões sem depender de DOM', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-01', 'Fonte-01', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const valvula = new ValvulaLogica('V-01', 'Valvula-01', 80, 0);
    const dreno = new DrenoLogico('D-01', 'Dreno-01', 160, 0);

    engine.add(fonte);
    engine.add(valvula);
    engine.add(dreno);

    const conn1 = new ConnectionModel({ sourceId: fonte.id, targetId: valvula.id });
    const conn2 = new ConnectionModel({ sourceId: valvula.id, targetId: dreno.id });

    engine.addConnection(conn1);
    engine.addConnection(conn2);

    assert.equal(engine.getComponentById('F-01'), fonte, 'Lookup de componente deve vir do índice da topologia');
    assert.deepEqual(engine.getOutputConnections(fonte).map((conn) => conn.id), [conn1.id], 'Fonte deve enxergar a conexão de saída');
    assert.deepEqual(engine.getInputConnections(dreno).map((conn) => conn.id), [conn2.id], 'Dreno deve enxergar a conexão de entrada');

    engine.removeConnection(conn1);
    assert.equal(engine.getOutputConnections(fonte).length, 0, 'Remoção de conexão deve atualizar o índice de saída');

    engine.removeComponent(valvula);
    assert.equal(engine.getComponentById(valvula.id), null, 'Componente removido não deve permanecer no índice');
    assert.equal(engine.conexoes.length, 0, 'Conexões remanescentes do componente removido devem ser eliminadas');
});

test('solver mantém fluxo em série com conexão puramente lógica', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-01', 'Fonte-01', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const valvula = new ValvulaLogica('V-01', 'Valvula-01', 80, 0);
    const dreno = new DrenoLogico('D-01', 'Dreno-01', 160, 0);

    fonte.pressaoFonteBar = 1.8;
    fonte.vazaoMaxima = 40;
    valvula.setAbertura(100);
    dreno.pressaoSaidaBar = 0;

    fonte.conectarSaida(valvula);
    valvula.conectarSaida(dreno);

    const entradaValvula = new ConnectionModel({ sourceId: fonte.id, targetId: valvula.id });
    const saidaValvula = new ConnectionModel({ sourceId: valvula.id, targetId: dreno.id });

    engine.add(fonte);
    engine.add(valvula);
    engine.add(dreno);
    engine.addConnection(entradaValvula);
    engine.addConnection(saidaValvula);

    runSinglePhysicsStep(engine);

    const entradaState = engine.getConnectionState(entradaValvula);
    const saidaState = engine.getConnectionState(saidaValvula);

    assert.ok(fonte.fluxoReal > 0, 'A fonte deve fornecer vazão');
    assert.ok(valvula.fluxoReal > 0, 'A válvula deve receber vazão na malha em série');
    assert.ok(dreno.vazaoRecebidaLps > 0, 'O dreno deve receber vazão na malha em série');
    assert.ok(Math.abs(entradaState.flowLps - saidaState.flowLps) < 1e-6, 'Conexões em série devem conservar a vazão');
    assert.ok(entradaState.sourcePressureBar > saidaState.outletPressureBar, 'Pressão deve cair de montante para jusante em ramo passivo');
    assert.ok(engine.conexoes.every((conn) => conn.lastResolvedFlowLps >= 0), 'As conexões devem registrar vazões resolvidas válidas');
});

test('solver propaga temperatura alterada pelo trocador de calor', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-HX', 'Fonte-HX', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const trocador = new TrocadorCalorLogico('HX-01', 'TC-01', 120, 0);
    const dreno = new DrenoLogico('D-HX', 'Dreno-HX', 240, 0);

    fonte.pressaoFonteBar = 2;
    fonte.vazaoMaxima = 40;
    fonte.atualizarFluidoEntrada({
        ...FLUID_PRESETS.agua,
        temperatura: 20
    }, { presetId: 'agua' });
    trocador.temperaturaServicoC = 80;
    trocador.uaWPorK = 8000;
    dreno.pressaoSaidaBar = 0;

    fonte.conectarSaida(trocador);
    trocador.conectarSaida(dreno);

    const entradaHx = new ConnectionModel({ sourceId: fonte.id, targetId: trocador.id });
    const saidaHx = new ConnectionModel({ sourceId: trocador.id, targetId: dreno.id });

    [fonte, trocador, dreno].forEach((component) => engine.add(component));
    [entradaHx, saidaHx].forEach((connection) => engine.addConnection(connection));

    runPhysicsSteps(engine, 30, 0.1);

    const entradaState = engine.getConnectionState(entradaHx);
    const saidaState = engine.getConnectionState(saidaHx);

    assert.ok(saidaState.flowLps > 0, 'O trocador deve entregar vazao ao dreno');
    assert.ok(trocador.fluxoReal > 0, 'O trocador deve registrar vazao passante');
    assert.ok(saidaState.fluid.temperatura > entradaState.fluid.temperatura, 'A conexao de saida deve carregar fluido aquecido');
    assert.ok(trocador.cargaTermicaW > 0, 'A carga termica deve ser positiva no aquecimento');
    assert.ok(
        Math.abs(fonte.fluxoReal - dreno.vazaoRecebidaLps) < 1e-6,
        'A vazao deve ser conservada atraves do trocador'
    );
});

test('solver distribui fluxo em bifurcação simples', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-01', 'Fonte-01', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const drenoA = new DrenoLogico('D-01', 'Dreno-01', 120, -40);
    const drenoB = new DrenoLogico('D-02', 'Dreno-02', 120, 40);

    fonte.pressaoFonteBar = 2.0;
    fonte.vazaoMaxima = 60;

    fonte.conectarSaida(drenoA);
    fonte.conectarSaida(drenoB);

    const ramoA = new ConnectionModel({ sourceId: fonte.id, targetId: drenoA.id });
    const ramoB = new ConnectionModel({ sourceId: fonte.id, targetId: drenoB.id });

    engine.add(fonte);
    engine.add(drenoA);
    engine.add(drenoB);
    engine.addConnection(ramoA);
    engine.addConnection(ramoB);

    runSinglePhysicsStep(engine);

    const flowA = engine.getConnectionState(ramoA).flowLps;
    const flowB = engine.getConnectionState(ramoB).flowLps;

    assert.ok(drenoA.vazaoRecebidaLps > 0, 'O primeiro ramo da bifurcação deve receber fluxo');
    assert.ok(drenoB.vazaoRecebidaLps > 0, 'O segundo ramo da bifurcação deve receber fluxo');
    assert.ok(Math.abs(flowA - flowB) < 1e-6, `Ramos equivalentes devem receber vazões equivalentes: A=${flowA}, B=${flowB}`);
    assert.ok(fonte.fluxoReal >= drenoA.vazaoRecebidaLps + drenoB.vazaoRecebidaLps - 1e-9, 'A fonte deve suprir a soma dos ramos');
});

test('fonte no teto de vazao mantem a pressao e o dreno monitor mostra a pressao resultante', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-limited', 'F-limited', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const dreno = new DrenoLogico('D-limited', 'D-limited', 160, 0);

    fonte.pressaoFonteBar = 10;
    fonte.vazaoMaxima = 1;
    dreno.pressaoSaidaBar = 0;
    fonte.conectarSaida(dreno);

    const connection = new ConnectionModel({ sourceId: fonte.id, targetId: dreno.id, extraLengthM: 0 });
    engine.add(fonte);
    engine.add(dreno);
    engine.addConnection(connection);

    runPhysicsSteps(engine, 60, 0.1);

    const state = engine.getConnectionState(connection);

    assert.ok(Math.abs(state.flowLps - fonte.vazaoMaxima) < 1e-6, `Fonte deve respeitar limite de vazao: ${state.flowLps}`);
    // Antes o dreno em 0 mandava: a fonte soltava a pressão e todos os pontos caíam a ~0.
    assert.ok(Math.abs(state.sourcePressureBar - fonte.pressaoFonteBar) < 1e-6, `Fonte mantem a pressao no teto: ${state.sourcePressureBar}`);
    assert.equal(dreno.pressaoMonitorada, true, 'dreno em modo monitor');
    assert.equal(dreno.pressaoSaidaBar, 0, 'o valor informado do dreno nao e sobrescrito');
    assert.ok(
        Math.abs(dreno.pressaoEntradaAtualBar - (fonte.pressaoFonteBar - state.totalLossBar)) < 1e-6,
        `Pressao do dreno = pressao da fonte menos a perda do cano: ${dreno.pressaoEntradaAtualBar}`
    );
    assert.ok(
        Math.abs(state.deltaPBar + state.targetLossBar - state.totalLossBar) < 1e-9,
        'Perdas registradas devem ser consistentes com a vazao efetiva'
    );
});

test('dreno volta a pressao fixa quando a fonte nao esta no teto', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-free', 'F-free', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const dreno = new DrenoLogico('D-free', 'D-free', 160, 0);
    fonte.pressaoFonteBar = 1;
    fonte.vazaoMaxima = 500;
    dreno.pressaoSaidaBar = 0;
    fonte.conectarSaida(dreno);
    const connection = new ConnectionModel({ sourceId: fonte.id, targetId: dreno.id, extraLengthM: 0 });
    engine.add(fonte);
    engine.add(dreno);
    engine.addConnection(connection);

    runPhysicsSteps(engine, 60, 0.1);

    const state = engine.getConnectionState(connection);
    assert.ok(state.flowLps > 0 && state.flowLps < fonte.vazaoMaxima, `vazao natural abaixo do teto: ${state.flowLps}`);
    assert.equal(dreno.pressaoMonitorada, false);
    assert.ok(Math.abs(state.outletPressureBar - dreno.pressaoSaidaBar) < 1e-9, 'chegada na pressao fixa do dreno');
});

function aproximadamente(atual, esperado, tolerancia, mensagem) {
    assert.ok(Math.abs(atual - esperado) <= tolerancia, `${mensagem}: esperado ${esperado} +/- ${tolerancia}, recebido ${atual}`);
}

function montarFonteLimitadaAteDreno({ comprimentoM = 0, valvula = false, bomba = false, pressaoDrenoBar = 0 } = {}) {
    const engine = createEngine();
    const fonte = new FonteLogica('F-mon', 'F-mon', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const dreno = new DrenoLogico('D-mon', 'D-mon', 400, 0);
    fonte.pressaoFonteBar = 10;
    fonte.vazaoMaxima = 1;
    dreno.pressaoSaidaBar = pressaoDrenoBar;
    const meio = [];
    if (valvula) meio.push(new ValvulaLogica('V-mon', 'V-mon', 150, 0));
    if (bomba) {
        const pump = new BombaLogica('B-mon', 'B-mon', 150, 0);
        pump.grauAcionamento = 100;
        pump.acionamentoEfetivo = 100;
        meio.push(pump);
    }
    const cadeia = [fonte, ...meio, dreno];
    cadeia.forEach((component) => engine.add(component));
    const connections = [];
    for (let i = 0; i < cadeia.length - 1; i += 1) {
        const connection = new ConnectionModel({ comprimentoM, sourceId: cadeia[i].id, targetId: cadeia[i + 1].id });
        connections.push(connection);
        engine.addConnection(connection);
    }
    return { engine, fonte, dreno, meio, connections };
}

test('dreno monitor: valvula fechada e reaberta cai na pressao fixa e volta, sem perder massa', () => {
    const { engine, dreno, meio, connections } = montarFonteLimitadaAteDreno({ valvula: true });
    const [valvula] = meio;
    const codigosProibidos = ['global_singular_matrix', 'global_status_not_settled', 'global_not_converged'];
    const conferirSolver = (etapa) => {
        const metrics = engine.getSolverMetrics();
        assert.ok(metrics.lastError < 1e-6, `${etapa}: balanco de massa fecha (${metrics.lastError})`);
        codigosProibidos.forEach((codigo) => {
            assert.ok(!metrics.lastDiagnostics.some((diagnostic) => diagnostic.code === codigo), `${etapa}: sem ${codigo}`);
        });
    };
    const abrir = (percentual) => {
        valvula.setAbertura(percentual);
        valvula.aberturaEfetiva = percentual;
    };

    abrir(100);
    runPhysicsSteps(engine, 20, 0.1);
    assert.equal(dreno.pressaoMonitorada, true, 'aberta e no teto: monitor');
    aproximadamente(engine.getConnectionState(connections[1]).flowLps, 1, 1e-6, 'vazao no teto');
    conferirSolver('aberta');

    abrir(0);
    runPhysicsSteps(engine, 20, 0.1);
    assert.equal(dreno.pressaoMonitorada, false, 'fechada: sem caminho, volta a pressao fixa');
    assert.equal(engine.getConnectionState(connections[1]).flowLps, 0);
    conferirSolver('fechada');

    abrir(100);
    runPhysicsSteps(engine, 20, 0.1);
    assert.equal(dreno.pressaoMonitorada, true, 'reaberta: monitor de novo');
    aproximadamente(engine.getConnectionState(connections[1]).flowLps, 1, 1e-6, 'vazao volta ao teto');
    conferirSolver('reaberta');
});

test('dreno monitor: NPSHa da bomba nao depende da pressao informada no dreno', () => {
    const resultados = [0, 3].map((pressaoDrenoBar) => {
        const { engine, dreno, meio, connections } = montarFonteLimitadaAteDreno({ bomba: true, pressaoDrenoBar });
        const [bomba] = meio;
        runPhysicsSteps(engine, 40, 0.1);
        assert.equal(dreno.pressaoMonitorada, true, `dreno em ${pressaoDrenoBar}: monitor`);
        aproximadamente(engine.getConnectionState(connections[1]).flowLps, 1, 1e-6, 'vazao no teto');
        return { npsh: bomba.npshDisponivelM, sucao: bomba.pressaoSucaoAtualBar, dreno: dreno.pressaoEntradaAtualBar };
    });
    aproximadamente(resultados[0].npsh, resultados[1].npsh, 1e-9, 'NPSHa igual nos dois drenos');
    aproximadamente(resultados[0].sucao, resultados[1].sucao, 1e-9, 'pressao de succao igual nos dois drenos');
    aproximadamente(resultados[0].dreno, resultados[1].dreno, 1e-9, 'a pressao informada no dreno nao interfere no resultado');
});

test('entrada de tanque aberto vira monitor com a fonte no teto; vaso fechado nao', () => {
    const montar = (tipoTanque) => {
        const engine = createEngine();
        engine.setUsarTanqueReal(true); // vaso fechado com colchão de gás: toggle "Tanque real" ligado
        const fonte = new FonteLogica('F-t', 'F-t', 0, 0);
        fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
        const bomba = new BombaLogica('B-t', 'B-t', 100, 0);
        const tanque = new TanqueLogico('T-t', 'T-t', 200, 0);
        fonte.pressaoFonteBar = 0.5;
        fonte.vazaoMaxima = 5;
        bomba.grauAcionamento = 100;
        bomba.acionamentoEfetivo = 100;
        tanque.tipoTanque = tipoTanque;
        tanque.capacidadeMaxima = 100000;
        tanque.volumeAtual = 1000;
        tanque.fluidoConteudo = { ...FLUID_PRESETS.agua };
        [fonte, bomba, tanque].forEach((component) => engine.add(component));
        const entrada = new ConnectionModel({ sourceId: fonte.id, targetId: bomba.id });
        const saida = new ConnectionModel({ sourceId: bomba.id, targetId: tanque.id });
        engine.addConnection(entrada);
        engine.addConnection(saida);
        runPhysicsSteps(engine, 30, 0.1);
        return { engine, fonte, bomba, tanque, entrada, saida };
    };

    const aberto = montar('atmosferico');
    assert.equal(aberto.tanque.entradaMonitorada, true, 'tanque aberto: entrada monitor');
    aproximadamente(aberto.engine.getConnectionState(aberto.saida).flowLps, 5, 1e-6, 'vazao no teto da fonte');
    aproximadamente(aberto.engine.getConnectionState(aberto.entrada).sourcePressureBar, 0.5, 1e-9, 'a fonte mantem a pressao');
    assert.equal(aberto.bomba.fatorCavitacaoAtual, 1, 'a bomba nao cavita');
    assert.ok(
        aberto.engine.getConnectionState(aberto.saida).outletPressureBar > aberto.tanque.pressaoEntradaAtualBar,
        'chega ao tanque acima da coluna de liquido'
    );
    assert.ok(aberto.engine.getSolverMetrics().lastError < 1e-6, 'massa fecha');
    aberto.engine.resetHydraulicState();
    assert.equal(aberto.tanque.entradaMonitorada, false, 'sem solucao hidraulica nao ha monitor');

    const fechado = montar('fechado');
    assert.equal(fechado.tanque.entradaMonitorada, false, 'vaso fechado: a entrada se liga ao gas, sem monitor');
});

test('dreno monitor nao se aplica com tanque, varios drenos ou varias fontes', () => {
    // Tanque -> bomba -> dreno: a pressao do dreno continua fixa.
    {
        const engine = createEngine();
        const tanque = new TanqueLogico('T-m', 'T-m', 0, 0);
        const bomba = new BombaLogica('B-m', 'B-m', 100, 0);
        const dreno = new DrenoLogico('D-m', 'D-m', 200, 0);
        tanque.capacidadeMaxima = 1000;
        tanque.volumeAtual = 800;
        tanque.fluidoConteudo = { ...FLUID_PRESETS.agua };
        bomba.grauAcionamento = 100;
        bomba.acionamentoEfetivo = 100;
        dreno.pressaoSaidaBar = 0;
        [tanque, bomba, dreno].forEach((component) => engine.add(component));
        const saida = new ConnectionModel({ sourceId: bomba.id, targetId: dreno.id });
        engine.addConnection(new ConnectionModel({ sourceId: tanque.id, targetId: bomba.id }));
        engine.addConnection(saida);
        runPhysicsSteps(engine, 30, 0.1);
        assert.equal(dreno.pressaoMonitorada, false, 'tanque no caminho: dreno na pressao fixa');
        assert.ok(engine.getConnectionState(saida).flowLps > 0, 'a planta opera');
        aproximadamente(engine.getConnectionState(saida).outletPressureBar, dreno.pressaoSaidaBar, 1e-9, 'chegada na pressao fixa');
    }

    // Uma fonte no teto alimentando dois drenos.
    {
        const engine = createEngine();
        const fonte = new FonteLogica('F-2d', 'F-2d', 0, 0);
        fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
        const drenoA = new DrenoLogico('D-2a', 'D-2a', 200, -50);
        const drenoB = new DrenoLogico('D-2b', 'D-2b', 200, 50);
        fonte.pressaoFonteBar = 10;
        fonte.vazaoMaxima = 1;
        [fonte, drenoA, drenoB].forEach((component) => engine.add(component));
        const ca = new ConnectionModel({ sourceId: fonte.id, targetId: drenoA.id });
        const cb = new ConnectionModel({ sourceId: fonte.id, targetId: drenoB.id });
        engine.addConnection(ca);
        engine.addConnection(cb);
        runPhysicsSteps(engine, 30, 0.1);
        assert.equal(drenoA.pressaoMonitorada, false);
        assert.equal(drenoB.pressaoMonitorada, false);
        aproximadamente(engine.getConnectionState(ca).flowLps + engine.getConnectionState(cb).flowLps, 1, 1e-6, 'a soma respeita o teto');
        assert.ok(engine.getSolverMetrics().lastError < 1e-6, 'massa fecha');
    }

    // Duas fontes no teto alimentando um dreno.
    {
        const engine = createEngine();
        const fonteA = new FonteLogica('F-2a', 'F-2a', 0, -50);
        fonteA.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
        const fonteB = new FonteLogica('F-2b', 'F-2b', 0, 50);
        fonteB.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
        const dreno = new DrenoLogico('D-2f', 'D-2f', 200, 0);
        [fonteA, fonteB].forEach((fonte) => {
            fonte.pressaoFonteBar = 10;
            fonte.vazaoMaxima = 1;
        });
        [fonteA, fonteB, dreno].forEach((component) => engine.add(component));
        const ca = new ConnectionModel({ sourceId: fonteA.id, targetId: dreno.id });
        const cb = new ConnectionModel({ sourceId: fonteB.id, targetId: dreno.id });
        engine.addConnection(ca);
        engine.addConnection(cb);
        runPhysicsSteps(engine, 30, 0.1);
        assert.equal(dreno.pressaoMonitorada, false);
        aproximadamente(engine.getConnectionState(ca).flowLps + engine.getConnectionState(cb).flowLps, 2, 1e-6, 'cada fonte no seu teto');
        assert.ok(engine.getSolverMetrics().lastError < 1e-6, 'massa fecha');
    }
});

test('dreno monitor: a partida a partir do repouso segue a inercia do cano sem pico nem oscilacao de modo', () => {
    const { engine, dreno, connections } = montarFonteLimitadaAteDreno({ comprimentoM: 1000 });
    const pressoes = [];
    let semModoEstavel = 0;
    for (let passo = 0; passo < 200; passo += 1) {
        runPhysicsSteps(engine, 1, 0.1);
        if (dreno.pressaoMonitorada) pressoes.push(dreno.pressaoEntradaAtualBar);
        if (engine.getSolverMetrics().lastDiagnostics.some((diagnostic) => diagnostic.code === 'global_status_not_settled')) semModoEstavel += 1;
    }
    assert.equal(semModoEstavel, 0, 'o modo monitor nao oscila dentro do passo');
    assert.ok(pressoes.length > 0, 'o monitor liga quando a vazao chega ao teto');
    // A inercia do cano vale nos dois modos: ao ligar, a pressao calculada inclui o transiente
    // (rho*L/A * dQ/dt), mas fica entre a pressao fixa do dreno e a da fonte e sobe ate o regime.
    pressoes.forEach((pressao) => {
        assert.ok(pressao >= dreno.pressaoSaidaBar - 1e-6 && pressao <= 10 + 1e-6, `pressao fora de [0, 10]: ${pressao}`);
    });
    aproximadamente(engine.getConnectionState(connections[0]).flowLps, 1, 1e-6, 'vazao no teto');
    aproximadamente(pressoes.at(-1), pressoes.at(-2), 1e-9, 'pressao em regime');
    assert.ok(pressoes.at(-1) > 9, `regime perto da pressao da fonte: ${pressoes.at(-1)}`);

    // Limpar o estado hidraulico (parar a simulacao, limpar a area) desfaz a marca de monitor.
    engine.resetHydraulicState();
    assert.equal(dreno.pressaoMonitorada, false, 'sem solucao hidraulica nao ha modo monitor');
});

test('dreno monitor: queda da pressao da fonte e do teto com cano longo nao oscila entre os modos', () => {
    // Regressao: com a inercia zerada no modo monitor, o empurrao inercial de uma desaceleracao ligava o
    // monitor e, sem ele, a pressao calculada caia abaixo da fixa e desligava (global_status_not_settled).
    const { engine, fonte, dreno } = montarFonteLimitadaAteDreno({ comprimentoM: 1000 });
    fonte.pressaoFonteBar = 3;
    fonte.vazaoMaxima = 6;
    runPhysicsSteps(engine, 60, 0.1);
    fonte.pressaoFonteBar = 0.05;
    fonte.vazaoMaxima = 3;
    let naoEstabilizou = 0;
    for (let passo = 0; passo < 80; passo += 1) {
        runPhysicsSteps(engine, 1, 0.1);
        const metrics = engine.getSolverMetrics();
        if (metrics.lastDiagnostics.some((diagnostic) => diagnostic.code === 'global_status_not_settled')) naoEstabilizou += 1;
        assert.ok(metrics.lastError < 1e-6, `passo ${passo}: massa fecha (${metrics.lastError})`);
    }
    assert.equal(naoEstabilizou, 0, 'os estados ativos se estabilizam em todos os passos');
    assert.equal(dreno.pressaoMonitorada, false, 'a rede passou a render menos que o teto: dreno de volta na pressao fixa');
});

test('fonte sem limite de vazao nao aplica perda oculta antes do primeiro cano', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-no-hidden-loss', 'F-no-hidden-loss', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const dreno = new DrenoLogico('D-no-hidden-loss', 'D-no-hidden-loss', 160, 0);

    fonte.pressaoFonteBar = 0.5;
    fonte.vazaoMaxima = 500;
    dreno.pressaoSaidaBar = 0;
    fonte.conectarSaida(dreno);

    const connection = new ConnectionModel({ comprimentoM: 100, sourceId: fonte.id, targetId: dreno.id });
    engine.add(fonte);
    engine.add(dreno);
    engine.addConnection(connection);

    runPhysicsSteps(engine, 120, 0.1);

    const state = engine.getConnectionState(connection);

    assert.equal(connection.perdaLocalK, 0, 'Cano deve iniciar sem K local manual');
    assert.equal(dreno.perdaEntradaK, 0, 'Dreno deve iniciar sem K de entrada manual');
    assert.ok(state.flowLps < fonte.vazaoMaxima, 'Fonte nao deve estar saturada por vazao maxima');
    assert.ok(
        Math.abs(state.pipeInletPressureBar - fonte.pressaoFonteBar) < 1e-9,
        `Primeiro Cano deve iniciar na pressao configurada da fonte: ${state.pipeInletPressureBar}`
    );
    assert.ok(
        Math.abs(state.pipeLocalLossBar) < 1e-12,
        `K local zerado nao deve gerar perda localizada no Cano: ${state.pipeLocalLossBar}`
    );
});

test('tanque atmosferico desacopla a pressao: a saida enxerga apenas a coluna de liquido', () => {
    const simular = (pressaoFonteBar) => {
        const engine = createEngine();
        const fonte = new FonteLogica('F-tank-atm', 'F-tank-atm', 0, 0);
        fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
        const tanque = new TanqueLogico('T-tank-atm', 'T-tank-atm', 160, 0);
        tanque.tipoTanque = 'atmosferico';
        const dreno = new DrenoLogico('D-tank-atm', 'D-tank-atm', 320, 0);

        fonte.pressaoFonteBar = pressaoFonteBar;
        fonte.vazaoMaxima = 80;
        tanque.volumeAtual = 500;
        tanque.capacidadeMaxima = 1000;
        tanque.alturaUtilMetros = 2;
        tanque.fluidoConteudo = { ...FLUID_PRESETS.agua };
        dreno.pressaoSaidaBar = 0;

        fonte.conectarSaida(tanque);
        tanque.conectarSaida(dreno);

        const entradaTanque = new ConnectionModel({ comprimentoM: 100, sourceId: fonte.id, targetId: tanque.id });
        const saidaTanque = new ConnectionModel({ comprimentoM: 100, sourceId: tanque.id, targetId: dreno.id });
        [fonte, tanque, dreno].forEach((component) => engine.add(component));
        [entradaTanque, saidaTanque].forEach((connection) => engine.addConnection(connection));

        runSinglePhysicsStep(engine);
        return {
            tanque,
            entradaState: engine.getConnectionState(entradaTanque),
            saidaState: engine.getConnectionState(saidaTanque)
        };
    };

    const baixa = simular(1.2);
    const alta = simular(3.0);
    const colunaBar = baixa.tanque.getPressaoHidrostaticaBar(baixa.tanque.fluidoConteudo);

    assert.ok(baixa.entradaState.flowLps > 0, 'Tanque deve receber vazao da fonte');
    assert.ok(baixa.saidaState.flowLps > 0, 'Tanque com inventario deve entregar vazao na saida');
    assert.ok(
        Math.abs(baixa.saidaState.sourcePressureBar - colunaBar) < 1e-9,
        `A saida do tanque aberto deve estar na pressao da coluna rho*g*h: saida=${baixa.saidaState.sourcePressureBar}, coluna=${colunaBar}`
    );
    assert.ok(
        Math.abs(baixa.tanque.pressaoSaidaAtualBar - colunaBar) < 1e-9,
        `Metrica de saida do tanque deve ser a pressao da coluna: ${baixa.tanque.pressaoSaidaAtualBar}`
    );
    assert.ok(alta.entradaState.flowLps > baixa.entradaState.flowLps, 'Mais pressao na fonte aumenta a vazao de entrada');
    assert.ok(
        Math.abs(alta.saidaState.flowLps - baixa.saidaState.flowLps) < 1e-9,
        `A vazao de saida depende so do nivel, nao da pressao de alimentacao: ${baixa.saidaState.flowLps} vs ${alta.saidaState.flowLps}`
    );
});

test('bomba alimentando tanque aberto nao transmite a pressao de descarga para a saida do tanque', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-pump-tank-neutral', 'F-pump-tank-neutral', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const bomba = new BombaLogica('P-pump-tank-neutral', 'P-pump-tank-neutral', 120, 0);
    const tanque = new TanqueLogico('T-pump-tank-neutral', 'T-pump-tank-neutral', 240, 0);
    tanque.tipoTanque = 'atmosferico';
    const dreno = new DrenoLogico('D-pump-tank-neutral', 'D-pump-tank-neutral', 360, 0);

    fonte.pressaoFonteBar = 1.2;
    fonte.vazaoMaxima = 80;
    bomba.vazaoNominal = 40;
    bomba.pressaoMaxima = 3;
    bomba.grauAcionamento = 100;
    bomba.acionamentoEfetivo = 100;
    tanque.volumeAtual = 500;
    tanque.capacidadeMaxima = 1000;
    tanque.alturaUtilMetros = 2;
    tanque.fluidoConteudo = { ...FLUID_PRESETS.agua };
    dreno.pressaoSaidaBar = 0;

    fonte.conectarSaida(bomba);
    bomba.conectarSaida(tanque);
    tanque.conectarSaida(dreno);

    const fonteBomba = new ConnectionModel({ comprimentoM: 100, sourceId: fonte.id, targetId: bomba.id });
    const entradaTanque = new ConnectionModel({ comprimentoM: 100, sourceId: bomba.id, targetId: tanque.id });
    const saidaTanque = new ConnectionModel({ comprimentoM: 100, sourceId: tanque.id, targetId: dreno.id });
    engine.add(fonte);
    engine.add(bomba);
    engine.add(tanque);
    engine.add(dreno);
    engine.addConnection(fonteBomba);
    engine.addConnection(entradaTanque);
    engine.addConnection(saidaTanque);

    runSinglePhysicsStep(engine);

    const entradaState = engine.getConnectionState(entradaTanque);
    const saidaState = engine.getConnectionState(saidaTanque);

    const colunaBar = tanque.getPressaoHidrostaticaBar(tanque.fluidoConteudo);
    assert.ok(entradaState.flowLps > 0, 'Bomba deve alimentar o tanque no mesmo passo');
    assert.ok(saidaState.flowLps > 0, 'Tanque com inventario deve emitir pela saida');
    assert.ok(
        bomba.pressaoDescargaAtualBar > colunaBar + 0.1,
        `A bomba descarrega acima da coluna do tanque: descarga=${bomba.pressaoDescargaAtualBar}, coluna=${colunaBar}`
    );
    assert.ok(
        Math.abs(saidaState.sourcePressureBar - colunaBar) < 1e-9,
        `A saida do tanque aberto deve ficar na pressao da coluna, sem herdar a descarga da bomba: saida=${saidaState.sourcePressureBar}, coluna=${colunaBar}`
    );
});

test('solver automatico usa modelo nodal em circuito fechado com bomba', () => {
    const engine = createEngine();
    const bomba = new BombaLogica('P-loop', 'P-loop', 0, 0);
    const valvula = new ValvulaLogica('V-loop', 'V-loop', 140, 0);

    bomba.vazaoNominal = 60;
    bomba.pressaoMaxima = 4;
    bomba.grauAcionamento = 100;
    bomba.acionamentoEfetivo = 100;
    valvula.aplicarPerfilCaracteristica('custom');
    valvula.setCoeficienteVazao(250);
    valvula.setCoeficientePerda(0);
    valvula.setTipoCaracteristica('linear');
    valvula.setAbertura(100);
    valvula.aberturaEfetiva = 100;

    bomba.conectarSaida(valvula);
    valvula.conectarSaida(bomba);

    const pumpValve = new ConnectionModel({ sourceId: bomba.id, targetId: valvula.id });
    const valvePump = new ConnectionModel({ sourceId: valvula.id, targetId: bomba.id });

    [bomba, valvula].forEach((component) => engine.add(component));
    [pumpValve, valvePump].forEach((connection) => engine.addConnection(connection));

    runAutomaticPhysicsSteps(engine, 8, 0.1);

    const pumpValveFlow = engine.getConnectionState(pumpValve).flowLps;
    const valvePumpFlow = engine.getConnectionState(valvePump).flowLps;
    const metrics = engine.getSolverMetrics();

    assert.equal(metrics.mode, 'global');
    assert.equal(metrics.networkAnalysis.hasDirectedCycle, true);
    assert.ok(
        pumpValveFlow > 0,
        `Circuito fechado primado com bomba ativa deve circular fluido: vazao=${pumpValveFlow}`
    );
    assert.ok(
        Math.abs(pumpValveFlow - valvePumpFlow) < 1e-4,
        `Circuito fechado deve conservar vazao no loop: ida=${pumpValveFlow}, retorno=${valvePumpFlow}`
    );
    assert.ok(
        bomba.pressaoDescargaAtualBar > bomba.pressaoSucaoAtualBar,
        'Bomba no circuito fechado deve elevar a pressao entre succao e descarga'
    );
});

test('bomba em circuito fechado nao atravessa valvula fechada', () => {
    const engine = createEngine();
    const bomba = new BombaLogica('P-loop-closed', 'P-loop-closed', 0, 0);
    const valvula = new ValvulaLogica('V-loop-closed', 'V-loop-closed', 140, 0);

    bomba.vazaoNominal = 60;
    bomba.pressaoMaxima = 4;
    bomba.grauAcionamento = 100;
    bomba.acionamentoEfetivo = 100;
    valvula.setAbertura(0);
    valvula.aberturaEfetiva = 0;

    bomba.conectarSaida(valvula);
    valvula.conectarSaida(bomba);

    const pumpValve = new ConnectionModel({ sourceId: bomba.id, targetId: valvula.id });
    const valvePump = new ConnectionModel({ sourceId: valvula.id, targetId: bomba.id });

    [bomba, valvula].forEach((component) => engine.add(component));
    [pumpValve, valvePump].forEach((connection) => engine.addConnection(connection));

    runAutomaticPhysicsSteps(engine, 4, 0.1);

    const metrics = engine.getSolverMetrics();

    assert.equal(metrics.mode, 'global');
    assert.equal(valvula.getAberturaNormalizadaAtual(), 0);
    assert.equal(engine.getConnectionState(pumpValve).flowLps, 0);
    assert.equal(engine.getConnectionState(valvePump).flowLps, 0);
    assert.equal(valvula.fluxoReal, 0);
    assert.equal(bomba.fluxoReal, 0);
    assert.ok(
        metrics.lastDiagnostics.some((diagnostic) => diagnostic.code === 'floating_closed_loop_blocked'),
        'Malha fechada bloqueada deve registrar diagnostico fisico explicito'
    );
});

test('malha com tanques nao escoa por bomba desligada nem valvula fechada', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-boundary-loop', 'Entrada-boundary-loop', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const tanqueA = new TanqueLogico('T-boundary-A', 'T-boundary-A', 140, 0);
    tanqueA.tipoTanque = 'atmosferico';
    const bomba = new BombaLogica('P-boundary-off', 'P-boundary-off', 280, 0);
    const tanqueB = new TanqueLogico('T-boundary-B', 'T-boundary-B', 420, 0);
    tanqueB.tipoTanque = 'atmosferico';
    const valvula = new ValvulaLogica('V-boundary-closed', 'V-boundary-closed', 560, 0);

    fonte.pressaoFonteBar = 0.5;
    fonte.vazaoMaxima = 8.8889;
    tanqueA.volumeAtual = 900;
    tanqueA.capacidadeMaxima = 1000;
    tanqueB.volumeAtual = 850;
    tanqueB.capacidadeMaxima = 1000;
    bomba.grauAcionamento = 0;
    bomba.acionamentoEfetivo = 0;
    valvula.setAbertura(0);
    valvula.aberturaEfetiva = 0;

    fonte.conectarSaida(tanqueA);
    tanqueA.conectarSaida(bomba);
    bomba.conectarSaida(tanqueB);
    tanqueB.conectarSaida(valvula);
    valvula.conectarSaida(tanqueA);

    const fonteTanque = new ConnectionModel({ sourceId: fonte.id, targetId: tanqueA.id });
    const tanqueBomba = new ConnectionModel({ sourceId: tanqueA.id, targetId: bomba.id });
    const bombaTanque = new ConnectionModel({ sourceId: bomba.id, targetId: tanqueB.id });
    const tanqueValvula = new ConnectionModel({ sourceId: tanqueB.id, targetId: valvula.id });
    const valvulaTanque = new ConnectionModel({ sourceId: valvula.id, targetId: tanqueA.id });

    [fonte, tanqueA, bomba, tanqueB, valvula].forEach((component) => engine.add(component));
    [fonteTanque, tanqueBomba, bombaTanque, tanqueValvula, valvulaTanque].forEach((connection) => engine.addConnection(connection));

    runAutomaticPhysicsSteps(engine, 6, 0.1);

    const metrics = engine.getSolverMetrics();

    assert.equal(metrics.mode, 'global');
    assert.ok(engine.getConnectionState(fonteTanque).flowLps > 0, 'A fonte ainda deve conseguir alimentar o tanque a montante');
    assert.equal(engine.getConnectionState(tanqueBomba).flowLps, 0);
    assert.equal(engine.getConnectionState(bombaTanque).flowLps, 0);
    assert.equal(engine.getConnectionState(tanqueValvula).flowLps, 0);
    assert.equal(engine.getConnectionState(valvulaTanque).flowLps, 0);
    assert.equal(bomba.fluxoReal, 0);
    assert.equal(valvula.fluxoReal, 0);
    assert.ok(
        !metrics.lastDiagnostics.some((diagnostic) => diagnostic.code === 'nodal_singular_matrix'),
        'Atuadores totalmente fechados nao devem deixar nos mortos produzirem matriz singular'
    );
});

test('malha fechada passiva sem fronteira nao cria vazao artificial', () => {
    const engine = createEngine();
    const valvulaA = new ValvulaLogica('V-passiva-A', 'V-passiva-A', 0, 0);
    const valvulaB = new ValvulaLogica('V-passiva-B', 'V-passiva-B', 140, 0);

    [valvulaA, valvulaB].forEach((valvula) => {
        valvula.aplicarPerfilCaracteristica('quick_opening');
        valvula.setAbertura(100);
        valvula.aberturaEfetiva = 100;
    });

    valvulaA.conectarSaida(valvulaB);
    valvulaB.conectarSaida(valvulaA);

    const ida = new ConnectionModel({ comprimentoM: 100, sourceId: valvulaA.id, targetId: valvulaB.id });
    const volta = new ConnectionModel({ comprimentoM: 100, sourceId: valvulaB.id, targetId: valvulaA.id });

    [valvulaA, valvulaB].forEach((component) => engine.add(component));
    [ida, volta].forEach((connection) => engine.addConnection(connection));

    runAutomaticPhysicsStep(engine, 0.1);

    const metrics = engine.getSolverMetrics();
    assert.equal(metrics.mode, 'global');
    assert.equal(engine.getConnectionState(ida).flowLps, 0);
    assert.equal(engine.getConnectionState(volta).flowLps, 0);
    assert.ok(
        metrics.lastDiagnostics.some((diagnostic) => diagnostic.code === 'floating_passive_closed_loop'),
        'Malha passiva flutuante deve produzir diagnostico explicito'
    );
});

test('diagnostico de rede avisa malhas fechadas antes do solver nodal', () => {
    const bomba = new BombaLogica('P-loop-diag', 'P-loop-diag', 0, 0);
    const valvula = new ValvulaLogica('V-loop-diag', 'V-loop-diag', 140, 0);
    const connections = [
        new ConnectionModel({ sourceId: bomba.id, targetId: valvula.id }),
        new ConnectionModel({ sourceId: valvula.id, targetId: bomba.id })
    ];

    bomba.grauAcionamento = 100;
    bomba.acionamentoEfetivo = 100;
    bomba.vazaoNominal = 60;
    bomba.pressaoMaxima = 4;
    bomba.conectarSaida(valvula);
    valvula.conectarSaida(bomba);

    const analysis = analyzeHydraulicNetwork({
        componentes: [bomba, valvula],
        conexoes: connections
    });
    const diagnostic = buildNetworkDiagnosticState(analysis);

    assert.equal(analysis.hasDirectedCycle, true);
    assert.equal(diagnostic.visible, true);
    assert.equal(diagnostic.code, 'floating_active_closed_loop');
    assert.equal(diagnostic.activePumpFloatingCount, 1);
});

test('diagnostico de rede fica silencioso em rede aberta dirigida', () => {
    const fonte = new FonteLogica('F-open-diag', 'F-open-diag', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const tanque = new TanqueLogico('T-open-diag', 'T-open-diag', 120, 0);
    const dreno = new DrenoLogico('D-open-diag', 'D-open-diag', 240, 0);
    const connections = [
        new ConnectionModel({ sourceId: fonte.id, targetId: tanque.id }),
        new ConnectionModel({ sourceId: tanque.id, targetId: dreno.id })
    ];

    fonte.conectarSaida(tanque);
    tanque.conectarSaida(dreno);

    const diagnostic = buildNetworkDiagnosticState(analyzeHydraulicNetwork({
        componentes: [fonte, tanque, dreno],
        conexoes: connections
    }));

    assert.equal(diagnostic.visible, false);
    assert.equal(diagnostic.code, 'open_network');
});

test('valvula em malha fechada com tanques nao cria fluido com altura relativa', () => {
    const engine = createEngine();
    engine.usarAlturaRelativa = true;

    const tanqueAlto = new TanqueLogico('T-03', 'T-03', 0, 300);
    const tanqueBaixo = new TanqueLogico('T-04', 'T-04', 0, 0);
    const valvula = new ValvulaLogica('V-03', 'V-03', 300, 0);

    [tanqueAlto, tanqueBaixo].forEach((tanque) => {
        tanque.capacidadeMaxima = 1000;
        tanque.alturaUtilMetros = 2.4;
        tanque.alturaBocalEntradaM = 0;
        tanque.alturaBocalSaidaM = 0;
        tanque.coeficienteSaida = 0.82;
    });
    tanqueAlto.volumeAtual = 85;
    tanqueBaixo.volumeAtual = 1000;
    valvula.aplicarPerfilCaracteristica('quick_opening');
    valvula.setAbertura(100);
    valvula.aberturaEfetiva = 100;

    [tanqueAlto, tanqueBaixo, valvula].forEach((component) => engine.add(component));

    const endpointTanque = { floorOffsetY: 160 };
    const endpointValvula = { offsetX: 0, offsetY: 0, floorOffsetY: 0 };
    const conectar = (source, target, sourceEndpoint, targetEndpoint) => {
        source.conectarSaida(target);
        const connection = new ConnectionModel({
            sourceId: source.id,
            targetId: target.id,
            sourceEndpoint,
            targetEndpoint
        });
        engine.addConnection(connection);
        return connection;
    };

    const tanqueAltoBaixo = conectar(
        tanqueAlto,
        tanqueBaixo,
        { portType: 'out', ...endpointTanque },
        { portType: 'in', ...endpointTanque }
    );
    const tanqueBaixoValvula = conectar(
        tanqueBaixo,
        valvula,
        { portType: 'out', ...endpointTanque },
        { portType: 'in', ...endpointValvula }
    );
    const valvulaTanqueAlto = conectar(
        valvula,
        tanqueAlto,
        { portType: 'out', ...endpointValvula },
        { portType: 'in', ...endpointTanque }
    );

    const volumeInicialL = tanqueAlto.volumeAtual + tanqueBaixo.volumeAtual;

    runAutomaticPhysicsSteps(engine, 20, 0.1);

    const volumeFinalL = tanqueAlto.volumeAtual + tanqueBaixo.volumeAtual;
    const vazaoEntradaValvulaLps = engine.getConnectionState(tanqueBaixoValvula).flowLps;
    const vazaoSaidaValvulaLps = engine.getConnectionState(valvulaTanqueAlto).flowLps;

    assert.equal(engine.getSolverMetrics().mode, 'global');
    assert.ok(
        Math.abs(volumeFinalL - volumeInicialL) < 1e-6,
        `Inventario total dos tanques deve ser conservado: inicial=${volumeInicialL}, final=${volumeFinalL}`
    );
    assert.ok(
        Math.abs(vazaoSaidaValvulaLps - vazaoEntradaValvulaLps) < 1e-6,
        `Valvula nao deve criar nem consumir massa: entrada=${vazaoEntradaValvulaLps}, saida=${vazaoSaidaValvulaLps}`
    );
    assert.equal(engine.getConnectionState(tanqueAltoBaixo).flowLps, 0);
});

test('malha fechada em ilha isolada nao altera sistema aberto com set point', () => {
    const configurarSistemaAberto = (engine) => {
        const tanqueSuperior = new TanqueLogico('T-01', 'T-01', 620, 0);
        const valvulaControle = new ValvulaLogica('V-01', 'V-01', 620, 180);
        const tanqueControlado = new TanqueLogico('T-02', 'T-02', 620, 360);
        const valvulaSaida = new ValvulaLogica('V-02', 'V-02', 620, 540);
        const dreno = new DrenoLogico('D-01', 'Saida-01', 780, 560);

        [tanqueSuperior, tanqueControlado].forEach((tanque) => {
            tanque.capacidadeMaxima = 1000;
            tanque.alturaUtilMetros = 2.4;
            tanque.fluidoConteudo = { ...FLUID_PRESETS.agua };
        });
        tanqueSuperior.volumeAtual = 999;
        tanqueControlado.volumeAtual = 497;
        tanqueControlado.setpoint = 50;
        [valvulaControle, valvulaSaida].forEach((valvula) => {
            valvula.aplicarPerfilCaracteristica('quick_opening');
            valvula.setAbertura(100);
            valvula.aberturaEfetiva = 100;
        });
        dreno.pressaoSaidaBar = 0;

        [tanqueSuperior, valvulaControle, tanqueControlado, valvulaSaida, dreno]
            .forEach((component) => engine.add(component));

        tanqueSuperior.conectarSaida(valvulaControle);
        valvulaControle.conectarSaida(tanqueControlado);
        tanqueControlado.conectarSaida(valvulaSaida);
        valvulaSaida.conectarSaida(dreno);

        const conexoes = [
            new ConnectionModel({ sourceId: tanqueSuperior.id, targetId: valvulaControle.id }),
            new ConnectionModel({ sourceId: valvulaControle.id, targetId: tanqueControlado.id }),
            new ConnectionModel({ sourceId: tanqueControlado.id, targetId: valvulaSaida.id }),
            new ConnectionModel({ sourceId: valvulaSaida.id, targetId: dreno.id })
        ];
        conexoes.forEach((connection) => engine.addConnection(connection));

        const resultadoSetpoint = tanqueControlado.setSetpointAtivo(true);
        assert.equal(resultadoSetpoint.ativado, true);

        return {
            tanqueSuperior,
            tanqueControlado,
            valvulaControle,
            valvulaSaida,
            conexoes
        };
    };

    const adicionarMalhaFechadaIsolada = (engine) => {
        const tanqueA = new TanqueLogico('T-03', 'T-03', 0, 0);
        const tanqueB = new TanqueLogico('T-04', 'T-04', 220, 0);

        [tanqueA, tanqueB].forEach((tanque) => {
            tanque.capacidadeMaxima = 1000;
            tanque.alturaUtilMetros = 2.4;
            tanque.fluidoConteudo = { ...FLUID_PRESETS.agua };
        });
        tanqueA.volumeAtual = 827;
        tanqueB.volumeAtual = 6;

        [tanqueA, tanqueB].forEach((component) => engine.add(component));
        tanqueA.conectarSaida(tanqueB);
        tanqueB.conectarSaida(tanqueA);

        [
            new ConnectionModel({ sourceId: tanqueA.id, targetId: tanqueB.id }),
            new ConnectionModel({ sourceId: tanqueB.id, targetId: tanqueA.id })
        ].forEach((connection) => engine.addConnection(connection));
    };

    const simular = (comMalhaFechada) => {
        const engine = createEngine();
        engine.usarAlturaRelativa = true;
        const sistemaAberto = configurarSistemaAberto(engine);
        if (comMalhaFechada) adicionarMalhaFechadaIsolada(engine);

        runControlledAutomaticPhysicsSteps(engine, 20, 0.1);

        return {
            metrics: engine.getSolverMetrics(),
            volumeSuperiorL: sistemaAberto.tanqueSuperior.volumeAtual,
            volumeControladoL: sistemaAberto.tanqueControlado.volumeAtual,
            aberturaEntrada: sistemaAberto.valvulaControle.grauAbertura,
            aberturaSaida: sistemaAberto.valvulaSaida.grauAbertura,
            vazoesLps: sistemaAberto.conexoes.map((connection) =>
                engine.getConnectionState(connection).flowLps
            )
        };
    };

    const semMalha = simular(false);
    const comMalha = simular(true);

    // O solver global resolve todas as ilhas no mesmo sistema; ilhas desconexas permanecem independentes.
    assert.equal(semMalha.metrics.mode, 'global');
    assert.equal(comMalha.metrics.mode, 'global');
    assert.ok(
        Math.abs(comMalha.volumeSuperiorL - semMalha.volumeSuperiorL) < 1e-6,
        `T-01 isolado nao deve mudar por causa da malha fechada: base=${semMalha.volumeSuperiorL}, comMalha=${comMalha.volumeSuperiorL}`
    );
    assert.ok(
        Math.abs(comMalha.volumeControladoL - semMalha.volumeControladoL) < 1e-6,
        `T-02 isolado nao deve mudar por causa da malha fechada: base=${semMalha.volumeControladoL}, comMalha=${comMalha.volumeControladoL}`
    );
    assert.ok(
        Math.abs(comMalha.aberturaEntrada - semMalha.aberturaEntrada) < 1e-9,
        'Set point da ilha aberta nao deve receber interferencia da malha fechada'
    );
    semMalha.vazoesLps.forEach((flowLps, index) => {
        assert.ok(
            Math.abs(comMalha.vazoesLps[index] - flowLps) < 1e-6,
            `Conexao ${index} da ilha aberta deve manter a mesma vazao: base=${flowLps}, comMalha=${comMalha.vazoesLps[index]}`
        );
    });
});

test('recirculacao tanque bomba tanque conserva inventario do tanque', () => {
    const engine = createEngine();
    const tanque = new TanqueLogico('T-loop', 'T-loop', 0, 0);
    const bomba = new BombaLogica('P-tank-loop', 'P-tank-loop', 180, 0);

    tanque.volumeAtual = 600;
    tanque.capacidadeMaxima = 1000;
    tanque.alturaUtilMetros = 2.4;
    tanque.alturaBocalEntradaM = 1.2;
    tanque.alturaBocalSaidaM = 0.1;
    tanque.fluidoConteudo = { ...FLUID_PRESETS.agua };
    bomba.vazaoNominal = 45;
    bomba.pressaoMaxima = 3;
    bomba.grauAcionamento = 100;
    bomba.acionamentoEfetivo = 100;

    tanque.conectarSaida(bomba);
    bomba.conectarSaida(tanque);

    const tankPump = new ConnectionModel({ sourceId: tanque.id, targetId: bomba.id });
    const pumpTank = new ConnectionModel({ sourceId: bomba.id, targetId: tanque.id });

    [tanque, bomba].forEach((component) => engine.add(component));
    [tankPump, pumpTank].forEach((connection) => engine.addConnection(connection));

    const initialVolume = tanque.volumeAtual;
    runAutomaticPhysicsSteps(engine, 12, 0.1);

    const inletFlow = engine.getConnectionState(pumpTank).flowLps;
    const outletFlow = engine.getConnectionState(tankPump).flowLps;

    assert.equal(engine.getSolverMetrics().mode, 'global');
    assert.ok(inletFlow > 0, `Recirculacao deve ter vazao de retorno ao tanque: ${inletFlow}`);
    assert.ok(Math.abs(inletFlow - outletFlow) < 1e-4, `Tanque nao deve criar nem destruir massa no loop: in=${inletFlow}, out=${outletFlow}`);
    assert.ok(Math.abs(tanque.volumeAtual - initialVolume) < 1e-3, `Volume do tanque deve permanecer estavel: ${tanque.volumeAtual}`);
});

test('solver conserva massa em cadeia longa de componentes passantes', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-01', 'Fonte-01', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const dreno = new DrenoLogico('D-01', 'Dreno-01', 600, 0);
    const valvulas = Array.from({ length: 5 }, (_, index) => {
        const valvula = new ValvulaLogica(`V-${index + 1}`, `Válvula-${index + 1}`, 80 * (index + 1), 0);
        valvula.aplicarPerfilCaracteristica('quick_opening');
        valvula.setCoeficienteVazao(60);
        valvula.setCoeficientePerda(0.1);
        valvula.setAbertura(100);
        return valvula;
    });

    fonte.pressaoFonteBar = 2.0;
    fonte.vazaoMaxima = 150;

    [fonte, ...valvulas, dreno].forEach((component) => engine.add(component));
    [fonte, ...valvulas].forEach((source, index, chain) => {
        const target = index === chain.length - 1 ? dreno : chain[index + 1];
        source.conectarSaida(target);
        engine.addConnection(new ConnectionModel({ sourceId: source.id, targetId: target.id }));
    });

    runPhysicsSteps(engine, 180);

    assert.ok(dreno.vazaoRecebidaLps > 0, 'A cadeia longa ainda deve entregar alguma vazão com válvulas abertas');
    assert.ok(
        Math.abs(fonte.fluxoReal - dreno.vazaoRecebidaLps) < 1e-6,
        'A vazão da fonte deve ser igual à vazão recebida no final da cadeia'
    );
    valvulas.forEach((valvula) => {
        assert.ok(
            Math.abs(valvula.estadoHidraulico.entradaVazaoLps - valvula.estadoHidraulico.saidaVazaoLps) < 1e-6,
            `${valvula.id} deve conservar massa entre entrada e saída`
        );
    });
});

test('solver conserva massa em rede com 30 componentes e múltiplas saídas', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-30', 'Fonte-30', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const drenos = Array.from({ length: 29 }, (_, index) =>
        new DrenoLogico(`D-${index + 1}`, `Saída-${index + 1}`, 120, index * 20)
    );

    fonte.pressaoFonteBar = 2.0;
    fonte.vazaoMaxima = 500;

    [fonte, ...drenos].forEach((component) => engine.add(component));
    drenos.forEach((dreno) => {
        fonte.conectarSaida(dreno);
        engine.addConnection(new ConnectionModel({ sourceId: fonte.id, targetId: dreno.id }));
    });

    runPhysicsSteps(engine, 180);

    const totalSaidasLps = drenos.reduce((sum, dreno) => sum + dreno.vazaoRecebidaLps, 0);
    assert.ok(totalSaidasLps > 0, 'A rede de 30 componentes deve manter escoamento');
    assert.ok(
        Math.abs(fonte.fluxoReal - totalSaidasLps) < 1e-6,
        'A vazão da fonte deve bater com a soma das múltiplas saídas'
    );
});

test('rastreamento de temperatura do fluido propaga ao longo da rede completa', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-CHAIN', 'Fonte-01', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const bomba = new BombaLogica('P-CHAIN', 'Bomba-01', 100, 0);
    const valvula = new ValvulaLogica('V-CHAIN', 'Valvula-01', 200, 0);
    const trocador = new TrocadorCalorLogico('HX-CHAIN', 'TC-01', 300, 0);
    const tanque = new TanqueLogico('T-CHAIN', 'Tanque-01', 400, 0);
    const dreno = new DrenoLogico('D-CHAIN', 'Dreno-01', 500, 0);

    fonte.pressaoFonteBar = 2.5;
    fonte.vazaoMaxima = 50;
    fonte.atualizarFluidoEntrada({
        ...FLUID_PRESETS.agua,
        temperatura: 25
    }, { presetId: 'agua' });

    bomba.grauAcionamento = 100;
    bomba.acionamentoEfetivo = 100;
    bomba.vazaoNominal = 50;
    bomba.pressaoMaxima = 4;

    valvula.aberta = true;
    valvula.grauAbertura = 100;
    valvula.aberturaEfetiva = 100;

    trocador.temperaturaServicoC = 90;
    trocador.uaWPorK = 10000;

    tanque.capacidadeMaxima = 10000;
    tanque.volumeAtual = 1000;
    tanque.fluidoConteudo = { ...FLUID_PRESETS.agua, temperatura: 25 };

    dreno.pressaoSaidaBar = 0;

    fonte.conectarSaida(bomba);
    bomba.conectarSaida(valvula);
    valvula.conectarSaida(trocador);
    trocador.conectarSaida(tanque);
    tanque.conectarSaida(dreno);

    const c1 = new ConnectionModel({ sourceId: fonte.id, targetId: bomba.id });
    const c2 = new ConnectionModel({ sourceId: bomba.id, targetId: valvula.id });
    const c3 = new ConnectionModel({ sourceId: valvula.id, targetId: trocador.id, targetEndpoint: { portId: 'in1', portType: 'in' } });
    const c4 = new ConnectionModel({ sourceId: trocador.id, targetId: tanque.id, sourceEndpoint: { portId: 'out1', portType: 'out' } });
    const c5 = new ConnectionModel({ sourceId: tanque.id, targetId: dreno.id });

    [fonte, bomba, valvula, trocador, tanque, dreno].forEach((c) => engine.add(c));
    [c1, c2, c3, c4, c5].forEach((c) => engine.addConnection(c));

    runAutomaticPhysicsSteps(engine, 50, 0.1);

    const s1 = engine.getConnectionState(c1);
    const s2 = engine.getConnectionState(c2);
    const s3 = engine.getConnectionState(c3);
    const s4 = engine.getConnectionState(c4);
    const s5 = engine.getConnectionState(c5);

    assert.ok(s1.flowLps > 0, 'Cano 1 deve escoar');
    assert.equal(s1.fluid.temperatura, 25, 'Temperatura antes do trocador deve ser da fonte (25°C)');
    // A bomba aquece o fluido em ΔP/(ρ·cp) (como o DWSIM); aqui ela opera no fim da curva (vazão = qMax),
    // com ΔP ≈ 0 e aquecimento desprezível, não exatamente zero.
    assert.ok(Math.abs(s2.fluid.temperatura - 25) < 1e-6, `Temperatura na bomba deve ser 25°C: ${s2.fluid.temperatura}`);
    assert.ok(Math.abs(s3.fluid.temperatura - 25) < 1e-6, `Temperatura na válvula deve ser 25°C: ${s3.fluid.temperatura}`);
    // Com a vazão real da bomba (alta), o NTU é baixo e o aquecimento é de poucos graus; o que importa
    // é que a temperatura de saída do trocador chegue exatamente ao cano seguinte.
    assert.ok(s4.fluid.temperatura > 25, `Fluido apos trocador deve estar aquecido: ${s4.fluid.temperatura}°C`);
    assert.ok(
        Math.abs(s4.fluid.temperatura - trocador.temperaturaSaidaC) < 1e-6,
        `Cano apos o trocador deve receber a temperatura de saida do trocador: ${s4.fluid.temperatura} vs ${trocador.temperaturaSaidaC}`
    );
    assert.ok(tanque.fluidoConteudo.temperatura > 25, `Fluido no tanque deve ter se aquecido com a mistura: ${tanque.fluidoConteudo.temperatura}°C`);
    assert.ok(s5.fluid.temperatura > 25, `Fluido saindo do tanque deve refletir a mistura aquecida: ${s5.fluid.temperatura}°C`);
});

test('trocador de calor opera com duas correntes hidraulicamente independentes e troca termica acoplada', () => {
    const engine = createEngine();
    
    // Tanque 1 com fluido quente (80°C) ligado na Corrente 2 (in2 -> out2) para Dreno 1
    const t1 = new TanqueLogico('T1', 'T-01', 0, 0);
    t1.tipoTanque = 'atmosferico';
    t1.capacidadeMaxima = 1000;
    t1.volumeAtual = 1000;
    t1.alturaUtilMetros = 2.4;
    t1.fluidoConteudo = { ...FLUID_PRESETS.agua, temperatura: 80 };

    // Tanque 2 com fluido frio (20°C) ligado na Corrente 1 (in1 -> out1) para Tanque 3 (cheio)
    const t2 = new TanqueLogico('T2', 'T-02', 100, 0);
    t2.tipoTanque = 'atmosferico';
    t2.capacidadeMaxima = 1000;
    t2.volumeAtual = 1000;
    t2.alturaUtilMetros = 2.4;
    t2.fluidoConteudo = { ...FLUID_PRESETS.agua, temperatura: 20 };

    // Tanque 3 (cheio, sem saída)
    const t3 = new TanqueLogico('T3', 'T-03', 300, 0);
    t3.tipoTanque = 'atmosferico';
    t3.capacidadeMaxima = 1000;
    t3.volumeAtual = 1000; // Cheio: capacidade livre = 0
    t3.alturaUtilMetros = 2.4;

    const tc = new TrocadorCalorLogico('TC1', 'TC-01', 200, 0);
    tc.uaWPorK = 5000;

    const d1 = new DrenoLogico('D1', 'D-01', 400, 0);
    d1.pressaoSaidaBar = 0;

    // Conexões:
    // Corrente 1: T2 -> TC(in1), TC(out1) -> T3
    const cStream1In = new ConnectionModel({ comprimentoM: 100, sourceId: t2.id, targetId: tc.id, targetEndpoint: { portId: 'in1', portType: 'in' } });
    const cStream1Out = new ConnectionModel({ comprimentoM: 100, sourceId: tc.id, targetId: t3.id, sourceEndpoint: { portId: 'out1', portType: 'out' } });

    // Corrente 2: T1 -> TC(in2), TC(out2) -> D1
    const cStream2In = new ConnectionModel({ comprimentoM: 100, sourceId: t1.id, targetId: tc.id, targetEndpoint: { portId: 'in2', portType: 'in' } });
    const cStream2Out = new ConnectionModel({ comprimentoM: 100, sourceId: tc.id, targetId: d1.id, sourceEndpoint: { portId: 'out2', portType: 'out' } });

    [t1, t2, t3, tc, d1].forEach(c => engine.add(c));
    [cStream1In, cStream1Out, cStream2In, cStream2Out].forEach(c => engine.addConnection(c));

    // Passo 1: T3 aberto e cheio transborda, então a Corrente 1 continua escoando por gravidade
    // (tanque aberto não barra a entrada). A Corrente 2 escoa livre para D1.
    runAutomaticPhysicsSteps(engine, 40, 0.1);

    const sStream1In = engine.getConnectionState(cStream1In);
    const sStream1Out = engine.getConnectionState(cStream1Out);
    const sStream2In = engine.getConnectionState(cStream2In);
    const sStream2Out = engine.getConnectionState(cStream2Out);

    assert.ok(sStream1In.flowLps > 0, 'Corrente 1 escoa por gravidade de T2 para T3');
    assert.ok(Math.abs(sStream1In.flowLps - sStream1Out.flowLps) < 1e-9, 'Corrente 1 conserva massa no trocador');
    assert.equal(t3.volumeAtual, 1000, 'T3 permanece no limite de capacidade');
    assert.ok(
        Math.abs(t3.vazaoTransbordoLps - sStream1Out.flowLps) < 1e-6,
        `O excedente que chega a T3 cheio sai pelo transbordo: transbordo=${t3.vazaoTransbordoLps}, entrada=${sStream1Out.flowLps}`
    );
    assert.ok(sStream2In.flowLps > 0, 'Corrente 2 de entrada deve escoar livremente para o dreno');
    assert.ok(Math.abs(sStream2In.flowLps - sStream2Out.flowLps) < 1e-9, 'Corrente 2 conserva massa no trocador');
    assert.ok(t1.volumeAtual < 1000, `Tanque 1 deve estar esvaziando: ${t1.volumeAtual} L`);
    assert.ok(t2.volumeAtual < 1000, `Tanque 2 deve estar esvaziando: ${t2.volumeAtual} L`);

    // Passo 2: com espaço livre em T3, a entrada passa a acumular e o transbordo cessa.
    t3.volumeAtual = 200;
    runAutomaticPhysicsSteps(engine, 40, 0.1);

    const sStream1InApos = engine.getConnectionState(cStream1In);
    assert.ok(sStream1InApos.flowLps > 0, 'Corrente 1 continua escoando');
    assert.ok(t3.volumeAtual > 200, `T3 deve acumular a entrada: ${t3.volumeAtual} L`);
    assert.equal(t3.vazaoTransbordoLps, 0, 'Sem transbordo com espaco livre');

    // Validação da troca térmica entre as duas correntes
    tc.sincronizarMetricasFisicas();
    assert.ok(tc.temperaturaSaidaC > 20, `Corrente 1 fria deve ter saido aquecida: ${tc.temperaturaSaidaC}°C`);
    assert.ok(tc.temperaturaSaida2C < 80, `Corrente 2 quente deve ter saido resfriada: ${tc.temperaturaSaida2C}°C`);
    assert.ok(tc.cargaTermicaW > 0, `Carga termica trocada deve ser positiva: ${tc.cargaTermicaW} W`);

    // Validação da consistência da temperatura nos canos a jusante
    const sStream1OutApos = engine.getConnectionState(cStream1Out);
    const sStream2OutApos = engine.getConnectionState(cStream2Out);
    assert.ok(sStream1OutApos.fluid.temperatura > 20, `Cano de saída da Corrente 1 deve receber temperatura aquecida: ${sStream1OutApos.fluid?.temperatura}°C`);
    assert.ok(sStream2OutApos.fluid.temperatura < 80, `Cano de saída da Corrente 2 deve receber temperatura resfriada: ${sStream2OutApos.fluid?.temperatura}°C`);
    assert.ok(
        Math.abs(sStream1OutApos.fluid.temperatura - tc.temperaturaSaidaC) < 1e-4,
        `Temperatura do cano 1 (${sStream1OutApos.fluid.temperatura}°C) deve ser exatamente igual a saida 1 do trocador (${tc.temperaturaSaidaC}°C)`
    );
    assert.ok(
        Math.abs(sStream2OutApos.fluid.temperatura - tc.temperaturaSaida2C) < 1e-4,
        `Temperatura do cano 2 (${sStream2OutApos.fluid.temperatura}°C) deve ser exatamente igual a saida 2 do trocador (${tc.temperaturaSaida2C}°C)`
    );
});

test('cano ideal: drenos adicionados com a simulação rodando dividem a vazão igual, como após pausar', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-par', 'F-par', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    fonte.vazaoMaxima = 32 / 3.6;
    engine.add(fonte);
    const conexoes = [];
    for (let i = 0; i < 4; i += 1) {
        const dreno = new DrenoLogico(`D-par-${i}`, `D-par-${i}`, 400, i * 80);
        engine.add(dreno);
        fonte.conectarSaida(dreno);
        const conexao = new ConnectionModel({ sourceId: fonte.id, targetId: dreno.id });
        engine.addConnection(conexao);
        conexoes.push(conexao);
        // Cada dreno entra com a simulação em curso: o histórico das vazões anteriores não pode decidir a divisão.
        for (let passo = 0; passo < 200; passo += 1) engine.tickPipeline.advance(0.05);
    }
    conexoes.forEach((conexao, i) => {
        const vazaoM3h = engine.getConnectionState(conexao).flowLps * 3.6;
        assert.ok(Math.abs(vazaoM3h - 8) < 0.01, `dreno ${i + 1}: ${vazaoM3h.toFixed(2)} m³/h em vez de 8`);
    });
});

test('cano ideal: tanque aberto com dois drenos em paralelo drena estável, sem oscilar entre ticks', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-tq2', 'F-tq2', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const tanque = new TanqueLogico('T-tq2', 'T-tq2', 160, 0);
    engine.add(fonte);
    engine.add(tanque);
    fonte.conectarSaida(tanque);
    engine.addConnection(new ConnectionModel({ sourceId: fonte.id, targetId: tanque.id }));
    const saidas = [0, 80].map((y, i) => {
        const dreno = new DrenoLogico(`D-tq2-${i}`, `D-tq2-${i}`, 400, y);
        engine.add(dreno);
        tanque.conectarSaida(dreno);
        const conexao = new ConnectionModel({ sourceId: tanque.id, targetId: dreno.id });
        engine.addConnection(conexao);
        return conexao;
    });
    for (let passo = 0; passo < 3000; passo += 1) engine.tickPipeline.advance(0.1);
    // Ticks consecutivos (pares e ímpares): uma oscilação de período 2 não pode passar despercebida.
    for (let passo = 0; passo < 6; passo += 1) {
        engine.tickPipeline.advance(0.1);
        saidas.forEach((conexao, i) => {
            const vazaoM3h = engine.getConnectionState(conexao).flowLps * 3.6;
            assert.ok(Math.abs(vazaoM3h - 16) < 0.05, `saída ${i + 1} no tick ${passo}: ${vazaoM3h.toFixed(2)} m³/h em vez de 16`);
        });
    }
});

test('cano ideal com altura relativa: drenos acima e abaixo adicionados rodando dividem só entre os que descem', () => {
    const engine = createEngine();
    engine.usarAlturaRelativa = true;
    const fonte = new FonteLogica('F-hr', 'F-hr', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    fonte.vazaoMaxima = 32 / 3.6;
    engine.add(fonte);
    const conexoes = [];
    // y cresce para baixo: -80 px sobe 1 m, +120 px desce 1,5 m (dois drenos na mesma cota abaixo da fonte).
    [-160, -80, 120, 120].forEach((y, i) => {
        const dreno = new DrenoLogico(`D-hr-${i}`, `D-hr-${i}`, 400, y);
        engine.add(dreno);
        fonte.conectarSaida(dreno);
        const conexao = new ConnectionModel({ sourceId: fonte.id, targetId: dreno.id });
        engine.addConnection(conexao);
        conexoes.push(conexao);
        for (let passo = 0; passo < 200; passo += 1) engine.tickPipeline.advance(0.05);
    });
    const vazoesM3h = conexoes.map((conexao) => engine.getConnectionState(conexao).flowLps * 3.6);
    assert.ok(vazoesM3h[0] < 0.01 && vazoesM3h[1] < 0.01, `drenos acima da fonte sem vazão: ${vazoesM3h.map((v) => v.toFixed(2)).join(' | ')}`);
    assert.ok(Math.abs(vazoesM3h[2] - 16) < 0.05 && Math.abs(vazoesM3h[3] - 16) < 0.05, `drenos de baixo 16 | 16: ${vazoesM3h.map((v) => v.toFixed(2)).join(' | ')}`);
});

test('cano ideal: segundo dreno adicionado à saída de um tanque aberto que já drena dá divisão igual', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-tq3', 'F-tq3', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const tanque = new TanqueLogico('T-tq3', 'T-tq3', 160, 0);
    engine.add(fonte);
    engine.add(tanque);
    fonte.conectarSaida(tanque);
    engine.addConnection(new ConnectionModel({ sourceId: fonte.id, targetId: tanque.id }));
    const saidas = [];
    [0, 80].forEach((y, i) => {
        const dreno = new DrenoLogico(`D-tq3-${i}`, `D-tq3-${i}`, 400, y);
        engine.add(dreno);
        tanque.conectarSaida(dreno);
        const conexao = new ConnectionModel({ sourceId: tanque.id, targetId: dreno.id });
        engine.addConnection(conexao);
        saidas.push(conexao);
        for (let passo = 0; passo < 1500; passo += 1) engine.tickPipeline.advance(0.1);
    });
    saidas.forEach((conexao, i) => {
        const vazaoM3h = engine.getConnectionState(conexao).flowLps * 3.6;
        assert.ok(Math.abs(vazaoM3h - 16) < 0.05, `saída ${i + 1}: ${vazaoM3h.toFixed(2)} m³/h em vez de 16`);
    });
});

test('cano ideal: ramos que dividem um nó livre não são igualados por um nó de pressão fixa (grafo em N)', () => {
    // F1 (10 m³/h) → D1 e D2; F2 (teto alto) → D2. Os dois canos de F1 são idênticos: 5 | 5, qualquer que seja a vazão de F2.
    [20, 100].forEach((tetoF2M3h) => {
        const engine = createEngine();
        const f1 = new FonteLogica('F1-n', 'F1-n', 0, 0);
        f1.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
        const f2 = new FonteLogica('F2-n', 'F2-n', 0, 200);
        f2.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
        f1.vazaoMaxima = 10 / 3.6;
        f2.vazaoMaxima = tetoF2M3h / 3.6;
        const d1 = new DrenoLogico('D1-n', 'D1-n', 400, 0);
        const d2 = new DrenoLogico('D2-n', 'D2-n', 400, 100);
        [f1, f2, d1, d2].forEach((c) => engine.add(c));
        const conexoes = [[f1, d1], [f1, d2], [f2, d2]].map(([origem, destino]) => {
            origem.conectarSaida(destino);
            const conexao = new ConnectionModel({ sourceId: origem.id, targetId: destino.id });
            engine.addConnection(conexao);
            return conexao;
        });
        for (let passo = 0; passo < 400; passo += 1) engine.tickPipeline.advance(0.1);
        const vazoes = conexoes.map((conexao) => engine.getConnectionState(conexao).flowLps * 3.6);
        assert.ok(Math.abs(vazoes[0] - 5) < 0.01 && Math.abs(vazoes[1] - 5) < 0.01,
            `F1 divide 5 | 5 com F2 a ${tetoF2M3h}: ${vazoes.map((v) => v.toFixed(3)).join(' | ')}`);
        assert.ok(Math.abs(vazoes[2] - tetoF2M3h) < 0.01, `F2 entrega ${tetoF2M3h}: ${vazoes[2].toFixed(3)}`);
    });
});


// Ramos planos (cano de 0 m, trocador com K = 0, bomba de ΔP fixo) em laço ou paralelo: a rede é
// indeterminada e o solver escolhe a solução de norma mínima, sem fluxo reverso nos ramos de sentido único.
function conectarRamo(engine, source, target, options = {}) {
    source.conectarSaida?.(target);
    const connection = new ConnectionModel({ sourceId: source.id, targetId: target.id, ...options });
    engine.addConnection(connection);
    return connection;
}

test('ramos planos: laço trocador K = 0 + recirculação ideal não prende vazão circulante', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-laco', 'F-laco', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const trocador = new TrocadorCalorLogico('HX-laco', 'HX-laco', 100, 0);
    const dreno = new DrenoLogico('D-laco', 'D-laco', 200, 0);
    fonte.pressaoFonteBar = 1;
    fonte.vazaoMaxima = 100;
    trocador.perdaLocalK = 0;
    dreno.pressaoSaidaBar = 0;
    [fonte, trocador, dreno].forEach((component) => engine.add(component));
    const entrada = conectarRamo(engine, fonte, trocador, { targetEndpoint: { portId: 'in1', portType: 'in' } });
    const saida = conectarRamo(engine, trocador, dreno, { sourceEndpoint: { portId: 'out1', portType: 'out' }, comprimentoM: 20, diameterM: 0.05 });
    const recirculacao = conectarRamo(engine, trocador, trocador, {
        sourceEndpoint: { portId: 'out1', portType: 'out' },
        targetEndpoint: { portId: 'in1', portType: 'in' }
    });
    // Histórico com vazão circulante (antes ela ficava presa: 9,76 L/s no laço e 19,5 L/s no trocador).
    recirculacao.transientFlowLps = 2.5;
    for (let passo = 0; passo < 100; passo += 1) engine.tickPipeline.advance(0.1);

    const vazao = (conexao) => engine.getConnectionState(conexao).flowLps;
    assert.ok(vazao(entrada) > 1, `Há escoamento: ${vazao(entrada)}`);
    assert.ok(Math.abs(vazao(recirculacao)) < 1e-6, `Sem vazão circulante: ${vazao(recirculacao)}`);
    assert.ok(Math.abs(vazao(entrada) - vazao(saida)) < 1e-6, 'Entra = sai');
    assert.ok(Math.abs(trocador.fluxoReal - vazao(entrada)) < 1e-6, `O trocador vê só o que entra: ${trocador.fluxoReal}`);
});

test('ramos planos: duas bombas de ΔP fixo em paralelo dividem igual já no primeiro passo; com canos reais não muda', () => {
    const montar = (canoReal) => {
        const engine = createEngine();
        const fonte = new FonteLogica('F-par', 'F-par', 0, 0);
        fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
        const dreno = new DrenoLogico('D-par', 'D-par', 300, 0);
        fonte.pressaoFonteBar = 0.5;
        fonte.vazaoMaxima = 32;
        dreno.pressaoSaidaBar = 0;
        const bombas = [1, 2].map((i) => {
            const bomba = new BombaLogica(`B-par-${i}`, `B-par-${i}`, 100, i * 50);
            bomba.modoCurva = 'dpFixo';
            bomba.pressaoMaxima = 2;
            bomba.grauAcionamento = 100;
            bomba.acionamentoEfetivo = 100;
            return bomba;
        });
        [fonte, dreno, ...bombas].forEach((component) => engine.add(component));
        const opcoes = canoReal ? { comprimentoM: 10, diameterM: 0.08 } : {};
        const conexoes = bombas.flatMap((bomba) => [conectarRamo(engine, fonte, bomba, opcoes), conectarRamo(engine, bomba, dreno, opcoes)]);
        // Histórico assimétrico (10 | 22 L/s) nos canos e nas bombas.
        conexoes.forEach((conexao, i) => { conexao.transientFlowLps = i < 2 ? 10 : 22; });
        engine.globalHydraulicSolver.previousComponentLinkFlows.set(`pump:${bombas[0].id}`, 10);
        engine.globalHydraulicSolver.previousComponentLinkFlows.set(`pump:${bombas[1].id}`, 22);
        engine.resolveHydraulicNetwork(0.1);
        return conexoes.map((conexao) => engine.getConnectionState(conexao).flowLps);
    };

    const ideal = montar(false);
    ideal.forEach((vazao, i) => assert.ok(Math.abs(vazao - 16) < 1e-6, `cano ideal ${i}: ${vazao} em vez de 16`));

    // Com cano de 10 m a divisão é determinada pela inércia de cada ramo: o 1º passo segue o histórico
    // (física, não indeterminação) e a projeção não pode igualá-la.
    const real = montar(true);
    assert.ok(Math.abs(real[0] - real[2]) > 5, `Transiente inercial preservado: ${real.map((v) => v.toFixed(3)).join(' | ')}`);
    assert.ok(Math.abs((real[0] + real[2]) - 32) < 1e-3, 'A soma segue no teto da fonte');
});

test('ramos planos: tanque aberto com dois drenos ideais não oscila em rodada longa', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-osc', 'F-osc', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const tanque = new TanqueLogico('T-osc', 'T-osc', 160, 0);
    engine.add(fonte);
    engine.add(tanque);
    conectarRamo(engine, fonte, tanque);
    const saidas = [0, 80].map((y, i) => {
        const dreno = new DrenoLogico(`D-osc-${i}`, `D-osc-${i}`, 400, y);
        engine.add(dreno);
        return conectarRamo(engine, tanque, dreno);
    });
    for (let passo = 0; passo < 2000; passo += 1) engine.tickPipeline.advance(0.1);
    const faixas = saidas.map(() => ({ min: Infinity, max: -Infinity }));
    for (let passo = 0; passo < 500; passo += 1) {
        engine.tickPipeline.advance(0.1);
        saidas.forEach((conexao, i) => {
            const vazao = engine.getConnectionState(conexao).flowLps;
            faixas[i].min = Math.min(faixas[i].min, vazao);
            faixas[i].max = Math.max(faixas[i].max, vazao);
        });
    }
    faixas.forEach((faixa, i) => {
        assert.ok(faixa.max - faixa.min < 1e-3, `saída ${i + 1} oscila entre ${faixa.min} e ${faixa.max} L/s`);
    });
    const finais = saidas.map((conexao) => engine.getConnectionState(conexao).flowLps);
    assert.ok(Math.abs(finais[0] - finais[1]) < 1e-3, `Divisão igual: ${finais.join(' | ')}`);
});

// Revisão do agy (2026-12-02): pontos em que o vaso passante ainda era tratado como reservatório.
test('vaso passante: nao e fronteira de pressao na analise de rede (malha fechada flutuante)', () => {
    const engine = createEngine();
    const bomba = new BombaLogica('P-loop-pass', 'P-loop-pass', 0, 0);
    const tanque = new TanqueLogico('T-loop-pass', 'T-loop-pass', 140, 0);
    tanque.tipoTanque = 'fechado';
    [bomba, tanque].forEach((component) => engine.add(component));
    const connections = [
        new ConnectionModel({ sourceId: bomba.id, targetId: tanque.id }),
        new ConnectionModel({ sourceId: tanque.id, targetId: bomba.id })
    ];
    bomba.grauAcionamento = 100;
    bomba.acionamentoEfetivo = 100;
    bomba.conectarSaida(tanque);
    tanque.conectarSaida(bomba);

    const analisar = () => buildNetworkDiagnosticState(analyzeHydraulicNetwork({
        componentes: [bomba, tanque],
        conexoes: connections
    }));
    assert.equal(analisar().code, 'floating_active_closed_loop', 'passante: a malha não tem referência de pressão');
    engine.setUsarTanqueReal(true);
    assert.notEqual(analisar().code, 'floating_active_closed_loop', 'colchão de gás: o vaso fixa a pressão');
});

test('vaso passante sem entrada nao supre a bomba: succao sem liquido em vez de cavitar', () => {
    const engine = createEngine();
    const tanque = new TanqueLogico('T-sem-entrada', 'T', 0, 0);
    const bomba = new BombaLogica('B-sem-entrada', 'B', 100, 0);
    const dreno = new DrenoLogico('D-sem-entrada', 'D', 200, 0);
    tanque.tipoTanque = 'fechado';
    tanque.volumeAtual = 500;
    bomba.grauAcionamento = 100;
    bomba.acionamentoEfetivo = 100;
    [tanque, bomba, dreno].forEach((component) => engine.add(component));
    tanque.conectarSaida(bomba);
    engine.addConnection(new ConnectionModel({ sourceId: tanque.id, targetId: bomba.id }));
    bomba.conectarSaida(dreno);
    engine.addConnection(new ConnectionModel({ sourceId: bomba.id, targetId: dreno.id }));
    runPhysicsSteps(engine, 10, 0.1);
    assert.ok(bomba.fluxoReal < 1e-6, `Nada passa: ${bomba.fluxoReal}`);
    assert.equal(bomba.sucaoSemLiquido, true, 'A bomba acusa falta de líquido');
});

test('vaso passante alimentado pela fonte supre a bomba em shutoff (descarga fechada)', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-shutoff', 'F', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const tanque = new TanqueLogico('T-shutoff', 'T', 100, 0);
    const bomba = new BombaLogica('B-shutoff', 'B', 200, 0);
    const valvula = new ValvulaLogica('V-shutoff', 'V', 300, 0);
    const dreno = new DrenoLogico('D-shutoff', 'D', 400, 0);
    fonte.pressaoFonteBar = 2;
    fonte.vazaoMaxima = 50;
    tanque.tipoTanque = 'fechado';
    bomba.grauAcionamento = 100;
    bomba.acionamentoEfetivo = 100;
    [fonte, tanque, bomba, valvula, dreno].forEach((component) => engine.add(component));
    [[fonte, tanque], [tanque, bomba], [bomba, valvula], [valvula, dreno]].forEach(([de, para]) => {
        de.conectarSaida(para);
        engine.addConnection(new ConnectionModel({ sourceId: de.id, targetId: para.id }));
    });
    valvula.setAbertura(0);
    runPhysicsSteps(engine, 10, 0.1);
    assert.equal(tanque.isPassante(), true);
    assert.ok(bomba.fluxoReal < 1e-6, `descarga fechada: ${bomba.fluxoReal}`);
    assert.equal(bomba.sucaoSemLiquido, false, 'a sucção está afogada pela fonte através do passante');
    assert.ok(bomba.cargaGeradaBar > 0, `shutoff gera carga: ${bomba.cargaGeradaBar}`);
    assert.ok(bomba.pressaoDescargaAtualBar > bomba.pressaoSucaoAtualBar + 0.5,
        `descarga ${bomba.pressaoDescargaAtualBar} × sucção ${bomba.pressaoSucaoAtualBar}`);
});

test('desligar Tanque real com a simulacao pausada devolve a valvula do controle de nivel ao manual', () => {
    const engine = createEngine();
    engine.setUsarTanqueReal(true);
    const fonte = new FonteLogica('F-pid-pausa', 'F', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const tanque = new TanqueLogico('T-pid-pausa', 'T', 100, 0);
    const valvula = new ValvulaLogica('V-pid-pausa', 'V', 200, 0);
    const dreno = new DrenoLogico('D-pid-pausa', 'D', 300, 0);
    fonte.pressaoFonteBar = 2;
    fonte.vazaoMaxima = 5;
    tanque.tipoTanque = 'fechado';
    tanque.volumeAtual = 300;
    [fonte, tanque, valvula, dreno].forEach((component) => engine.add(component));
    [[fonte, tanque], [tanque, valvula], [valvula, dreno]].forEach(([source, target]) => {
        source.conectarSaida(target);
        engine.addConnection(new ConnectionModel({ sourceId: source.id, targetId: target.id }));
    });
    tanque.setSetpointAtivo(true);
    assert.equal(tanque.setpointAtivo, true, 'o controle ativa com a válvula de saída');
    for (let i = 0; i < 20; i += 1) engine.tickPipeline.advance(0.1);
    assert.equal(valvula.estaControladaPorSetpoint(), true, 'no modo real o PID captura a válvula');

    engine.isRunning = false;
    engine.setUsarTanqueReal(false);
    assert.equal(valvula.estaControladaPorSetpoint(), false, 'passante: a válvula volta ao manual mesmo pausado');
    assert.equal(tanque.setpointAtivo, true, 'o setpoint fica guardado');
});

test('religar Tanque real com a simulacao pausada recaptura a bomba do controle de nivel na hora', () => {
    const engine = createEngine();
    engine.setUsarTanqueReal(true);
    const fonte = new FonteLogica('F-pid-bomba', 'F', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const bomba = new BombaLogica('B-pid-bomba', 'B', 100, 0);
    const tanque = new TanqueLogico('T-pid-bomba', 'T', 200, 0);
    const valvula = new ValvulaLogica('V-pid-bomba', 'V', 300, 0);
    const dreno = new DrenoLogico('D-pid-bomba', 'D', 400, 0);
    fonte.pressaoFonteBar = 2;
    fonte.vazaoMaxima = 5;
    tanque.tipoTanque = 'fechado';
    tanque.volumeAtual = 300;
    bomba.grauAcionamento = 100;
    bomba.acionamentoEfetivo = 100;
    [fonte, bomba, tanque, valvula, dreno].forEach((component) => engine.add(component));
    [[fonte, bomba], [bomba, tanque], [tanque, valvula], [valvula, dreno]].forEach(([source, target]) => {
        source.conectarSaida(target);
        engine.addConnection(new ConnectionModel({ sourceId: source.id, targetId: target.id }));
    });
    tanque.setSetpointAtivo(true);
    for (let i = 0; i < 20; i += 1) engine.tickPipeline.advance(0.1);
    assert.equal(tanque.isBombaControladaPorSetpoint(bomba), true, 'no modo real o PID mantém a bomba');

    engine.isRunning = false;
    engine.setUsarTanqueReal(false);
    assert.equal(tanque.isBombaControladaPorSetpoint(bomba), false, 'passante: a bomba volta ao manual');
    engine.setUsarTanqueReal(true);
    assert.equal(tanque.isBombaControladaPorSetpoint(bomba), true, 'de volta ao real, pausado: a bomba já fica travada');
});

test('bomba em shutoff com valvula aberta na succao nao acusa falta de liquido; com ela fechada, acusa', () => {
    [[100, false], [0, true]].forEach(([aberturaSuccao, semLiquidoEsperado]) => {
        const engine = createEngine();
        const fonte = new FonteLogica(`F-shut-${aberturaSuccao}`, 'F', 0, 0);
        fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
        const succao = new ValvulaLogica(`V1-shut-${aberturaSuccao}`, 'V1', 100, 0);
        const bomba = new BombaLogica(`B-shut-${aberturaSuccao}`, 'B', 200, 0);
        const descarga = new ValvulaLogica(`V2-shut-${aberturaSuccao}`, 'V2', 300, 0);
        const dreno = new DrenoLogico(`D-shut-${aberturaSuccao}`, 'D', 400, 0);
        fonte.pressaoFonteBar = 2;
        fonte.vazaoMaxima = 50;
        bomba.grauAcionamento = 100;
        bomba.acionamentoEfetivo = 100;
        [fonte, succao, bomba, descarga, dreno].forEach((component) => engine.add(component));
        [[fonte, succao], [succao, bomba], [bomba, descarga], [descarga, dreno]].forEach(([de, para]) => {
            de.conectarSaida(para);
            engine.addConnection(new ConnectionModel({ sourceId: de.id, targetId: para.id }));
        });
        succao.setAbertura(aberturaSuccao);
        descarga.setAbertura(0);
        runPhysicsSteps(engine, 10, 0.1);
        assert.equal(bomba.sucaoSemLiquido, semLiquidoEsperado, `válvula de sucção a ${aberturaSuccao}%`);
        if (!semLiquidoEsperado) assert.ok(bomba.cargaGeradaBar > 0, `shutoff gera carga: ${bomba.cargaGeradaBar}`);
    });
});

test('exportacao leva a coluna Tanque real', async () => {
    const { buildExportHtml } = await import('../js/presentation/export/SimulationDataExporter.js');
    const engine = createEngine();
    engine.setUsarTanqueReal(true);
    const html = buildExportHtml(engine);
    assert.match(html, /Tanque real/);
    assert.match(html, /Ligado/);
});

// Contraexemplos da revisão do agy para o conjunto ativo "prende todos de uma vez".
test('ramos planos: norma minima com Q >= 0 acha o otimo nos aneis do agy', () => {
    const solver = createEngine().globalHydraulicSolver;
    const resolver = (ramos, vazoes) => {
        const links = ramos.map(([from, to], index) => ({ from, to, index }));
        const nodeIds = [...new Set(ramos.flat())];
        const resultado = solver.solveMinimumNormWithNonNegativity(links, nodeIds, Float64Array.from(vazoes));
        assert.ok(resultado, 'o QP tem solução');
        return links.map((link) => resultado.get(link));
    };
    const perto = (obtido, esperado, label) => obtido.forEach((valor, i) => {
        assert.ok(Math.abs(valor - esperado[i]) < 1e-9, `${label} ramo ${i}: ${valor} em vez de ${esperado[i]}`);
    });

    // A → B → C → A com saldos (+10, −9, −1) e circulação presa (15, 6, 5). Prender e2 e e3 juntos isolava C.
    perto(resolver([['A', 'B'], ['B', 'C'], ['C', 'A']], [15, 6, 5]), [10, 1, 0], 'anel de 3 nós');

    // O mesmo anel com o atalho A → D → C e saldos (+10, −5, −5, 0): o ótimo (ΣQ² = 68,75) só prende e3.
    perto(
        resolver([['A', 'B'], ['B', 'C'], ['C', 'A'], ['A', 'D'], ['D', 'C']], [12, 7, 5, 3, 3]),
        [6.25, 1.25, 0, 3.75, 3.75],
        'anel com atalho'
    );
});

test('ramos planos: deteccao estrutural (valvula aberta com Q = 0 nao e plana; bomba de ΔP fixo parada e)', () => {
    const engine = createEngine();
    const solver = engine.globalHydraulicSolver;
    const valvula = new ValvulaLogica('V-plana', 'V', 0, 0);
    const bomba = new BombaLogica('B-plana', 'B', 0, 0);
    const tanque = new TanqueLogico('T-plano', 'T', 0, 0);
    tanque.tipoTanque = 'fechado';
    [valvula, bomba, tanque].forEach((component) => engine.add(component));
    bomba.grauAcionamento = 100;
    bomba.acionamentoEfetivo = 100;

    const linkValvula = solver.createValveLink(valvula, 'a', 'b');
    assert.ok(linkValvula.lossCoeff > 0, 'a válvula padrão tem perda');
    assert.equal(solver.isStructurallyFlatLink(linkValvula), false);

    const linkBomba = solver.createPumpLink(bomba, 'a', 'b');
    assert.equal(solver.isStructurallyFlatLink(linkBomba), false, 'curva parabólica não é plana');
    bomba.modoCurva = 'dpFixo';
    assert.equal(solver.isStructurallyFlatLink(solver.createPumpLink(bomba, 'a', 'b')), true, 'ΔP fixo é plano mesmo em Q = 0');

    assert.equal(solver.isStructurallyFlatLink(solver.createTankPassthroughLink(tanque, 'a', 'b')), true);
});

// 2ª revisão do agy: paralelo com nó intermediário partindo de zero, K2,2 e bomba parada com ruído negativo.
test('ramos planos: norma minima acha o otimo partindo de ramos em zero (paralelo com no intermediario, K2,2)', () => {
    const solver = createEngine().globalHydraulicSolver;
    const resolver = (ramos, vazoes) => {
        const links = ramos.map(([from, to], index) => ({ from, to, index }));
        const nodeIds = [...new Set(ramos.flat())];
        const resultado = solver.solveMinimumNormWithNonNegativity(links, nodeIds, Float64Array.from(vazoes));
        assert.ok(resultado, 'o QP tem solução');
        return links.map((link) => resultado.get(link));
    };
    const perto = (obtido, esperado, label) => obtido.forEach((valor, i) => {
        assert.ok(Math.abs(valor - esperado[i]) < 1e-9, `${label} ramo ${i}: ${valor} em vez de ${esperado[i]}`);
    });
    perto(resolver([['S', 'T'], ['S', 'X'], ['X', 'T']], [10, 0, 0]), [20 / 3, 10 / 3, 10 / 3], 'paralelo com nó intermediário');
    perto(resolver([['A', 'B'], ['D', 'C'], ['A', 'C'], ['D', 'B']], [10, 10, 0, 0]), [5, 5, 5, 5], 'K2,2');
    // Duas bombas em paralelo (cano, bomba, cano) com a 2ª parada e ruído negativo na bomba.
    perto(
        resolver([['F', 'B1i'], ['B1i', 'B1o'], ['B1o', 'D'], ['F', 'B2i'], ['B2i', 'B2o'], ['B2o', 'D']], [32, 32, 32, 0, -1e-8, 0]),
        [16, 16, 16, 16, 16, 16],
        'bombas em paralelo com 32 | 0'
    );
});

test('ramos planos: norma minima com Q >= 0 bate a forca bruta em grafos aleatorios', () => {
    const solver = createEngine().globalHydraulicSolver;
    let semente = 12345;
    const aleatorio = () => {
        semente = (semente * 1103515245 + 12345) % 2147483648;
        return semente / 2147483648;
    };
    const nos = ['A', 'B', 'C', 'D', 'E'];
    for (let caso = 0; caso < 300; caso += 1) {
        const quantidade = 4 + Math.floor(aleatorio() * 4);
        const ramos = [];
        while (ramos.length < quantidade) {
            const de = nos[Math.floor(aleatorio() * nos.length)];
            const para = nos[Math.floor(aleatorio() * nos.length)];
            if (de !== para) ramos.push([de, para]);
        }
        // Vazão de partida factível (≥ 0), metade dos ramos em zero.
        const vazoes = ramos.map(() => (aleatorio() < 0.5 ? 0 : Math.round(aleatorio() * 20)));
        const links = ramos.map(([from, to], index) => ({ from, to, index }));
        const nodeIds = [...new Set(ramos.flat())];
        const saldo = new Map(nodeIds.map((id) => [id, 0]));
        links.forEach((link) => {
            saldo.set(link.from, saldo.get(link.from) + vazoes[link.index]);
            saldo.set(link.to, saldo.get(link.to) - vazoes[link.index]);
        });

        // Força bruta: o ótimo é a melhor solução de norma mínima factível entre todas as faces (ramos em zero).
        let melhor = Infinity;
        for (let mascara = 0; mascara < (1 << links.length); mascara += 1) {
            const livres = links.filter((link) => !(mascara & (1 << link.index)));
            const r = solver.minimumNormFlows(livres, saldo);
            if (!r) continue;
            const valores = livres.map((link) => r.flows.get(link));
            if (valores.some((q) => q < -1e-9)) continue;
            melhor = Math.min(melhor, valores.reduce((s, q) => s + (q * q), 0));
        }

        const resultado = solver.solveMinimumNormWithNonNegativity(links, nodeIds, Float64Array.from(vazoes));
        assert.ok(resultado, `caso ${caso}: o QP tem solução`);
        const norma = links.reduce((s, link) => s + (resultado.get(link) ** 2), 0);
        links.forEach((link) => assert.ok(resultado.get(link) >= 0, `caso ${caso}: vazão negativa`));
        nodeIds.forEach((id) => {
            const fecha = links.reduce((s, link) => s
                + (link.from === id ? resultado.get(link) : 0) - (link.to === id ? resultado.get(link) : 0), 0);
            assert.ok(Math.abs(fecha - saldo.get(id)) < 1e-6, `caso ${caso}: saldo do nó ${id}`);
        });
        assert.ok(norma <= melhor + 1e-6, `caso ${caso}: norma ${norma} acima do ótimo ${melhor} (${JSON.stringify(ramos)} ${vazoes})`);
    }
});

// ---------------------------------------------------------------------------
// Ciclo limite no conjunto ativo (duas fontes com teto na sucção da mesma bomba)
// ---------------------------------------------------------------------------

function montarDuasFontesNaMesmaBomba({ p0 = 0, c0 = 2, p1 = 0.5, c1 = 2, vazaoNominal = 10, pressaoMaxima = 1 } = {}) {
    const engine = createEngine();
    const f0 = new FonteLogica('F0-ciclo', 'F0', 0, 0);
    f0.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const f1 = new FonteLogica('F1-ciclo', 'F1', 0, 100);
    f1.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const bomba = new BombaLogica('P-ciclo', 'P', 100, 50);
    const tanque = new TanqueLogico('T-ciclo', 'T', 200, 50);
    f0.pressaoFonteBar = p0;
    f0.vazaoMaxima = c0;
    f1.pressaoFonteBar = p1;
    f1.vazaoMaxima = c1;
    bomba.vazaoNominal = vazaoNominal;
    bomba.pressaoMaxima = pressaoMaxima;
    bomba.grauAcionamento = 100;
    bomba.acionamentoEfetivo = 100;
    tanque.tipoTanque = 'atmosferico';
    tanque.volumeAtual = 0;
    tanque.capacidadeMaxima = 1000;
    tanque.alturaUtilMetros = 2.4;
    [f0, f1, bomba, tanque].forEach((c) => engine.add(c));
    const conexoes = [[f0, bomba], [f1, bomba], [bomba, tanque]].map(([origem, destino]) => {
        origem.conectarSaida(destino);
        const conexao = new ConnectionModel({ sourceId: origem.id, targetId: destino.id });
        engine.addConnection(conexao);
        return conexao;
    });
    return { engine, f0, f1, bomba, tanque, conexoes, tetoSomadoLps: c0 + c1 };
}

test('duas fontes com teto na succao da mesma bomba: nenhum cano passa do teto somado e a massa fecha, sem aviso', () => {
    const casos = [
        // O repro original: tetos de 2 L/s e bomba de ~1 bar.
        { nome: 'tetos de 2 L/s, bomba de 1 bar', config: { p0: 0, c0: 2, p1: 0.5, c1: 2 }, dts: [0.1, 1 / 60] },
        // Teto somado (5,5) acima do fim da curva da bomba (5 L/s): o estado ativo ciclava com período 3
        // e o último passe devolvia ~500 mil L/s num cano.
        { nome: 'teto somado acima do fim da curva', config: { p0: 0, c0: 5, p1: 1, c1: 0.5, vazaoNominal: 5, pressaoMaxima: 10 }, dts: [0.1, 0.02, 0.5] }
    ];
    casos.forEach(({ nome, config, dts }) => {
        dts.forEach((dt) => {
            const { engine, conexoes, tetoSomadoLps } = montarDuasFontesNaMesmaBomba(config);
            const ocorrenciasAntes = engine.getSolverMetrics().maxIterationsHit;
            for (let tick = 0; tick < 30; tick += 1) {
                engine.tickPipeline.advance(dt);
                const metricas = engine.getSolverMetrics();
                conexoes.forEach((conexao) => {
                    const vazao = engine.getConnectionState(conexao).flowLps;
                    assert.ok(vazao <= tetoSomadoLps + 1e-6, `${nome} (dt ${dt}), tick ${tick}: cano com ${vazao} L/s > teto somado ${tetoSomadoLps}`);
                });
                assert.ok(metricas.lastError < 1e-6, `${nome} (dt ${dt}), tick ${tick}: massa fecha (${metricas.lastError})`);
                assert.ok(
                    !metricas.lastDiagnostics.some((d) => d.code === 'global_status_not_settled'),
                    `${nome} (dt ${dt}), tick ${tick}: conjunto ativo assenta`
                );
            }
            assert.equal(engine.getSolverMetrics().maxIterationsHit, ocorrenciasAntes, `${nome} (dt ${dt}): sem chamadas no limite`);
        });
    });

    // Com o teto somado acima do fim da curva, a solução física é a F1 (mais pressão) no teto e a F0
    // completando o que a bomba move no fim da curva: 0,5 + 4,5 = 5 L/s.
    const { engine, conexoes } = montarDuasFontesNaMesmaBomba(casos[1].config);
    for (let tick = 0; tick < 5; tick += 1) engine.tickPipeline.advance(0.1);
    aproximadamente(engine.getConnectionState(conexoes[0]).flowLps, 4.5, 1e-3, 'Vazao da F0');
    aproximadamente(engine.getConnectionState(conexoes[1]).flowLps, 0.5, 1e-3, 'Vazao da F1 (no teto)');
    aproximadamente(engine.getConnectionState(conexoes[2]).flowLps, 5, 1e-3, 'Vazao da bomba (fim da curva)');
});

test('conjunto ativo que cicla: resolve o estado visitado de menor violacao, avisa e conta no maxIterationsHit', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-ciclo-forcado', 'F', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const dreno = new DrenoLogico('D-ciclo-forcado', 'D', 100, 0);
    fonte.pressaoFonteBar = 0.001;
    fonte.vazaoMaxima = 2;
    dreno.pressaoSaidaBar = 0;
    [fonte, dreno].forEach((c) => engine.add(c));
    fonte.conectarSaida(dreno);
    const conexao = new ConnectionModel({ sourceId: fonte.id, targetId: dreno.id, comprimentoM: 10, diameterM: 0.05 });
    engine.addConnection(conexao);
    engine.resolveHydraulicNetwork(0);
    const vazaoNatural = engine.getConnectionState(conexao).flowLps;
    assert.ok(vazaoNatural > 0 && vazaoNatural < 2, `Vazao natural abaixo do teto: ${vazaoNatural}`);

    // Pior caso forçado: a cada passe o nó da fonte alterna entre pressão fixa (estado bom) e um teto
    // imposto de 10 L/s (5× o teto da fonte). O período é 2: a assinatura repete no terceiro passe.
    const solver = engine.globalHydraulicSolver;
    let chamadas = 0;
    solver.updateStatuses = (network, flows, pressures, nodeState) => {
        chamadas += 1;
        const no = network.nodes.get(`${fonte.id}:out`);
        const estado = nodeState.get(no.id);
        if (chamadas % 2 === 1) {
            estado.capped = true;
            estado.fixed = false;
            estado.injectionLps = 10;
        } else {
            estado.capped = false;
            estado.fixed = true;
            estado.pressureBar = no.fixedPressureBar;
            estado.injectionLps = 0;
        }
        return true;
    };
    const ocorrenciasAntes = solver.getMetrics().maxIterationsHit;
    engine.resolveHydraulicNetwork(0);

    const metricas = solver.getMetrics();
    const aviso = metricas.lastDiagnostics.find((d) => d.code === 'global_status_not_settled');
    assert.ok(aviso, 'Aviso de estados sem estabilizar');
    assert.match(aviso.message, /ciclo/);
    assert.equal(metricas.lastStatusPasses, 3, 'Detecta a repeticao sem gastar os 12 passes');
    assert.equal(metricas.maxIterationsHit, ocorrenciasAntes + 1, 'Conta no maxIterationsHit (o InvariantChecker enxerga)');
    const vazao = engine.getConnectionState(conexao).flowLps;
    assert.ok(vazao <= 2 + 1e-6, `Escolheu o estado dentro do teto, nao os 10 L/s do estado ruim: ${vazao}`);
    aproximadamente(vazao, vazaoNatural, 1e-6, 'Vazao do estado de menor violacao');
    assert.ok(metricas.lastError < 1e-6, `Massa e tetos fecham (${metricas.lastError})`);
});

test('residuo de massa inclui o teto das fontes: fonte de pressao fixa acima do teto nao passa em silencio', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-teto-res', 'F', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    // Dois drenos: com um só destino a fonte viraria um dreno monitor (o teto é aplicado no dreno).
    const drenoA = new DrenoLogico('D-teto-res-A', 'DA', 100, 0);
    const drenoB = new DrenoLogico('D-teto-res-B', 'DB', 100, 100);
    fonte.pressaoFonteBar = 1;
    fonte.vazaoMaxima = 2;
    [fonte, drenoA, drenoB].forEach((c) => engine.add(c));
    [drenoA, drenoB].forEach((dreno) => {
        fonte.conectarSaida(dreno);
        engine.addConnection(new ConnectionModel({ sourceId: fonte.id, targetId: dreno.id, comprimentoM: 1, diameterM: 0.05 }));
    });
    engine.tickPipeline.advance(0.1);

    const solver = engine.globalHydraulicSolver;
    const rede = solver.buildNetwork(0.1);
    const fluxos = new Float64Array(rede.links.length);
    const estados = new Map([...rede.nodes.values()].map((no) => [no.id, { fixed: no.fixedPressureBar !== null, pressureBar: 0, injectionLps: 0, capped: false }]));
    // Sem vazão: nada a reportar. Com 7 L/s saindo da fonte de teto 2 L/s: o excesso (5) é o resíduo.
    assert.equal(solver.calculateMassResidual(rede, fluxos, estados), 0);
    fluxos[rede.links.findIndex((l) => l.kind === 'connection')] = 7;
    aproximadamente(solver.calculateMassResidual(rede, fluxos, estados), 5, 1e-9, 'Excesso sobre o teto da fonte');
});

// ---------------------------------------------------------------------------
// Diagnósticos do solver no banner
// ---------------------------------------------------------------------------

test('banner de diagnosticos mostra os avisos do solver, com o componente envolvido, mesmo em rede aberta', () => {
    const redeAberta = analyzeHydraulicNetwork({ componentes: [], conexoes: [] });
    assert.equal(buildNetworkDiagnosticState(redeAberta, []).visible, false, 'Sem avisos e rede aberta: banner oculto');
    assert.equal(buildNetworkDiagnosticState(redeAberta).visible, false, 'O segundo argumento e opcional');

    const diagnosticos = [
        { code: 'global_not_converged', severity: 'warning', message: 'x' },
        { code: 'global_status_not_settled', severity: 'warning', message: 'x' },
        { code: 'pump_beyond_curve', severity: 'warning', componentTags: ['P-01'], message: 'x' },
        { code: 'pump_beyond_curve', severity: 'warning', componentTags: ['P-02', 'P-01'], message: 'x' },
        { code: 'global_below_vapor_pressure', severity: 'warning', componentTags: ['V-03'], message: 'x' },
        { code: 'global_floating_reference', severity: 'warning', message: 'ja coberto pela topologia' }
    ];
    const estado = buildNetworkDiagnosticState(redeAberta, diagnosticos);
    assert.equal(estado.visible, true);
    assert.equal(estado.severity, 'warning');
    assert.equal(estado.topologyVisible, false);
    assert.deepEqual(estado.solverMessages.map((m) => m.code), [
        'global_not_converged', 'global_status_not_settled', 'pump_beyond_curve', 'global_below_vapor_pressure'
    ]);
    const porCodigo = Object.fromEntries(estado.solverMessages.map((m) => [m.code, m.message]));
    assert.match(porCodigo.pump_beyond_curve, /P-01, P-02/, 'Juntam-se as bombas das ocorrencias repetidas, sem duplicar');
    assert.match(porCodigo.global_below_vapor_pressure, /V-03/);
    assert.match(porCodigo.global_not_converged, /não convergiu/);
    assert.match(porCodigo.global_status_not_settled, /não assentaram/);
    assert.deepEqual(describeSolverDiagnostics([{ code: 'codigo_desconhecido' }]), []);
});

test('banner de diagnosticos acumula topologia e avisos do solver', () => {
    const bomba = new BombaLogica('P-banner', 'P-banner', 0, 0);
    const valvula = new ValvulaLogica('V-banner', 'V-banner', 100, 0);
    const conexoes = [
        new ConnectionModel({ sourceId: bomba.id, targetId: valvula.id }),
        new ConnectionModel({ sourceId: valvula.id, targetId: bomba.id })
    ];
    bomba.grauAcionamento = 100;
    bomba.acionamentoEfetivo = 100;
    bomba.conectarSaida(valvula);
    valvula.conectarSaida(bomba);
    const analise = analyzeHydraulicNetwork({ componentes: [bomba, valvula], conexoes });
    const estado = buildNetworkDiagnosticState(analise, [{ code: 'global_not_converged' }]);
    assert.equal(estado.visible, true);
    assert.equal(estado.topologyVisible, true, 'A malha fechada continua no banner');
    assert.equal(estado.code, 'floating_active_closed_loop');
    assert.equal(estado.solverMessages.length, 1);
});

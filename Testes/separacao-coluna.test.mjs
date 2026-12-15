// Separação de coluna (DVCM) no solver global: nó interno que cairia abaixo da pressão de vapor vira uma
// cavidade de vapor (pressão fixa em Pv, volume rastreado entre passos) em vez de pressão sub-vapor.
//   V^{n+1} = V^n + dt·(ΣQ_sai − ΣQ_entra); V < 0 colapsa dentro do passo; teto = volume dos canos adjacentes.
// Cenário clássico: fonte 2 bar → cano → válvula → cano → dreno 0 bar; a válvula fecha de 100% para 10%
// e a coluna a jusante, com inércia, continua andando e abre a cavidade na saída da válvula.
import assert from 'node:assert/strict';
import test from 'node:test';

import { SistemaSimulacao } from '../js/application/engine/SimulationEngine.js';
import { ConnectionModel } from '../js/domain/models/ConnectionModel.js';
import { DrenoLogico } from '../js/domain/components/DrenoLogico.js';
import { FonteLogica } from '../js/domain/components/FonteLogica.js';
import { TanqueLogico } from '../js/domain/components/TanqueLogico.js';
import { TrocadorCalorLogico } from '../js/domain/components/TrocadorCalorLogico.js';
import { ValvulaLogica } from '../js/domain/components/ValvulaLogica.js';
import { checkInvariants } from '../js/debug/InvariantChecker.js';

const TOL_PRESSAO_BAR = 1e-9;

function approx(actual, expected, tolerance, label) {
    assert.ok(
        Math.abs(actual - expected) <= tolerance,
        `${label}: esperado ${expected} +/- ${tolerance}, obtido ${actual}`
    );
}

function createEngine() {
    const engine = new SistemaSimulacao();
    engine.isRunning = true;
    engine.usarAlturaRelativa = false;
    return engine;
}

function conectar(engine, source, target, options = {}) {
    source.conectarSaida(target);
    const connection = new ConnectionModel({ sourceId: source.id, targetId: target.id, ...options });
    engine.addConnection(connection);
    return connection;
}

function advance(engine, seconds, dt, onStep = null) {
    const steps = Math.round(seconds / dt);
    for (let i = 0; i < steps; i += 1) {
        engine.tickPipeline.advance(dt);
        if (onStep) onStep(i, (i + 1) * dt);
    }
}

function totalCavityL(engine) {
    return [...engine.globalHydraulicSolver.cavityVolumesL.values()].reduce((sum, volumeL) => sum + volumeL, 0);
}

function diagnosticCodes(engine) {
    return engine.getSolverMetrics().lastDiagnostics.map((diagnostic) => diagnostic.code);
}

function pvManometricaBar(fluido) {
    return fluido.pressaoVaporBar - fluido.pressaoAtmosfericaBar;
}

function montarLinha({ comprimentoM, dt }) {
    const engine = createEngine();
    const fonte = new FonteLogica('F-col', 'F-col', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const valvula = new ValvulaLogica('V-col', 'V-col', 100, 0);
    const dreno = new DrenoLogico('D-col', 'D-col', 200, 0);
    fonte.pressaoFonteBar = 2;
    fonte.vazaoMaxima = 1000;
    dreno.pressaoSaidaBar = 0;
    [fonte, valvula, dreno].forEach((c) => engine.add(c));
    const c1 = conectar(engine, fonte, valvula, { comprimentoM });
    const c2 = conectar(engine, valvula, dreno, { comprimentoM });
    valvula.setAbertura(100);
    const pvGauge = pvManometricaBar(fonte.fluidoEntrada);
    advance(engine, 60, dt);
    return { engine, fonte, valvula, dreno, c1, c2, pvGauge };
}

// Fecha a válvula (100% → 10%) e acompanha 20 s: pico da cavidade, instante do colapso e fechamento de massa.
function golpeDeAriete({ comprimentoM, dt, verificar = false }) {
    const { engine, valvula, c1, c2, pvGauge } = montarLinha({ comprimentoM, dt });
    valvula.setAbertura(10);

    const medidas = {
        pvGauge, c1, c2, valvula, engine,
        picoL: 0, colapsoS: null, cavidadeAberta: false, passosComCavidade: 0,
        erroMassaL: 0, pressaoMinimaBar: Infinity, violacoes: [], naoAssentou: 0
    };
    let acumuladoL = 0;
    advance(engine, 20, dt, (i, tempoS) => {
        const volumeL = totalCavityL(engine);
        acumuladoL += (c2.transientFlowLps - c1.transientFlowLps) * dt;
        medidas.erroMassaL = Math.max(medidas.erroMassaL, Math.abs(acumuladoL - volumeL));
        medidas.picoL = Math.max(medidas.picoL, volumeL);
        if (volumeL > 0) medidas.cavidadeAberta = true;
        else if (medidas.cavidadeAberta && medidas.colapsoS === null) medidas.colapsoS = tempoS;
        medidas.pressaoMinimaBar = Math.min(
            medidas.pressaoMinimaBar,
            valvula.estadoHidraulico.pressaoNoPorta.in,
            valvula.estadoHidraulico.pressaoNoPorta.out
        );
        const codes = diagnosticCodes(engine);
        if (codes.includes('global_status_not_settled') || codes.includes('global_not_converged')) medidas.naoAssentou += 1;
        if (verificar) {
            medidas.violacoes.push(...checkInvariants(engine));
            if (volumeL > 1e-6) {
                medidas.passosComCavidade += 1;
                approx(valvula.pressaoSaidaAtualBar, pvGauge, 1e-6, `Pressao de saida da valvula na cavidade (t=${tempoS.toFixed(2)})`);
                approx(valvula.fluxoReal, c1.transientFlowLps, 1e-6, `Vazao interna da valvula = cano de montante (t=${tempoS.toFixed(2)})`);
                const diagnostico = engine.getSolverMetrics().lastDiagnostics.find((d) => d.code === 'global_column_separation');
                assert.ok(diagnostico, `Diagnostico de separacao de coluna ausente (t=${tempoS.toFixed(2)})`);
                assert.ok(diagnostico.componentTags.includes(valvula.tag), 'Diagnostico cita a valvula');
                assert.equal(diagnostico.severity, 'info');
            }
        }
    });
    return medidas;
}

test('golpe de aríete em cano longo: cavidade de vapor abre na saída da válvula, colapsa e fecha a massa', () => {
    const m = golpeDeAriete({ comprimentoM: 50, dt: 0.05, verificar: true });

    assert.ok(m.passosComCavidade > 10, `A cavidade deve existir por varios passos: ${m.passosComCavidade}`);
    assert.ok(m.pressaoMinimaBar >= m.pvGauge - TOL_PRESSAO_BAR, `Pressao nunca abaixo de Pv: ${m.pressaoMinimaBar} < ${m.pvGauge}`);
    assert.ok(m.erroMassaL < 1e-9, `Volume da cavidade = integral de (Q2 - Q1): erro ${m.erroMassaL} L`);
    assert.deepEqual(m.violacoes, [], 'Invariantes limpas durante a separacao');
    assert.equal(m.naoAssentou, 0, 'Sem global_status_not_settled/global_not_converged');

    assert.ok(m.picoL > 8.0 && m.picoL < 9.2, `Pico da cavidade (medido 8,58 L): ${m.picoL}`);
    assert.ok(m.colapsoS !== null && m.colapsoS > 3.8 && m.colapsoS < 4.6, `Colapso (medido 4,20 s): ${m.colapsoS}`);
    assert.equal(m.engine.globalHydraulicSolver.cavityVolumesL.size, 0, 'Cavidade colapsada ao fim');

    const q1 = m.c1.transientFlowLps;
    const q2 = m.c2.transientFlowLps;
    approx(q1, q2, 1e-6, 'Regime final: Q1 = Q2');
    approx(q1, 2.518, 0.01, 'Vazao de regime com a valvula em 10%');
});

test('golpe de aríete: pico da cavidade e instante do colapso convergem com o passo', () => {
    const grosso = golpeDeAriete({ comprimentoM: 50, dt: 0.05 });
    const fino = golpeDeAriete({ comprimentoM: 50, dt: 0.01 });

    assert.ok(grosso.picoL > 0 && fino.picoL > 0, 'Ambos os passos abrem cavidade');
    const diferencaRelativa = Math.abs(grosso.picoL - fino.picoL) / fino.picoL;
    assert.ok(diferencaRelativa < 0.05, `Pico difere ${(diferencaRelativa * 100).toFixed(2)}% (${grosso.picoL} × ${fino.picoL})`);
    assert.ok(Math.abs(grosso.colapsoS - fino.colapsoS) < 0.15, `Colapso difere: ${grosso.colapsoS} × ${fino.colapsoS}`);
});

test('paridade DWSIM (cano de comprimento zero): nunca abre cavidade nem emite o diagnóstico', () => {
    const { engine, valvula } = montarLinha({ comprimentoM: 0, dt: 0.05 });
    valvula.setAbertura(10);
    let violou = false;
    advance(engine, 20, 0.05, () => {
        if (engine.globalHydraulicSolver.cavityVolumesL.size > 0) violou = true;
        if (diagnosticCodes(engine).includes('global_column_separation')) violou = true;
    });
    assert.equal(violou, false, 'Sem inercia nos canos nao ha cavidade');
});

test('trocador quente em vácuo não abre cavidade: segue monofásico com o aviso de pressão de vapor', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-vac', 'F-vac', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const trocador = new TrocadorCalorLogico('HX-vac', 'HX-vac', 0, 0);
    const dreno = new DrenoLogico('D-vac', 'D-vac', 0, 0);
    fonte.pressaoFonteBar = -0.5;
    fonte.vazaoMaxima = 1;
    dreno.pressaoSaidaBar = -0.6;
    trocador.temperaturaServicoC = 85;
    trocador.uaWPorK = 40000;
    trocador.setVolumeInterno(0);
    [fonte, trocador, dreno].forEach((c) => engine.add(c));
    const tubo = { comprimentoM: 1, diameterM: 0.3 };
    conectar(engine, fonte, trocador, { ...tubo, targetEndpoint: { portId: 'in1', portType: 'in' } });
    conectar(engine, trocador, dreno, { ...tubo, sourceEndpoint: { portId: 'out1', portType: 'out' } });

    let avisou = false;
    advance(engine, 5, 0.1, () => {
        assert.equal(engine.globalHydraulicSolver.cavityVolumesL.size, 0, 'Sem cavidade (sub-Pv estatica/termica)');
        if (diagnosticCodes(engine).includes('global_below_vapor_pressure')) avisou = true;
    });
    assert.ok(avisou, 'global_below_vapor_pressure presente');
    approx(trocador.vazao1Lps, 1, 0.05, 'Vazao do trocador');
});

test('cavidade isolada atrás de válvula fechada é mantida até reabrir e depois colapsa', () => {
    const dt = 0.05;
    const engine = createEngine();
    const tanque = new TanqueLogico('T-iso', 'T-iso', 0, 0);
    const valvula = new ValvulaLogica('V-iso', 'V-iso', 100, 0);
    const dreno = new DrenoLogico('D-iso', 'D-iso', 200, 0);
    tanque.volumeAtual = 800;
    [tanque, valvula, dreno].forEach((c) => engine.add(c));
    const c1 = conectar(engine, tanque, valvula, { comprimentoM: 5 });
    const c2 = conectar(engine, valvula, dreno, { comprimentoM: 100 });
    valvula.setAbertura(100);
    advance(engine, 10, dt);
    const pvGauge = pvManometricaBar(engine.fluidoOperante);

    let acumuladoL = 0;
    let erroMassaL = 0;
    const violacoes = [];
    const passo = (seconds) => advance(engine, seconds, dt, () => {
        acumuladoL += (c2.transientFlowLps - c1.transientFlowLps) * dt;
        erroMassaL = Math.max(erroMassaL, Math.abs(acumuladoL - totalCavityL(engine)));
        violacoes.push(...checkInvariants(engine));
    });

    valvula.setAbertura(3);
    passo(0.3);
    assert.ok(totalCavityL(engine) > 0, 'Fechamento brusco forma cavidade');

    valvula.setAbertura(0);
    passo(5);
    const retidoL = totalCavityL(engine);
    assert.ok(retidoL > 0.3 && retidoL < 1.2, `Cavidade mantida atras da valvula fechada (medido ~0,74 L): ${retidoL}`);
    approx(valvula.estadoHidraulico.pressaoNoPorta.out, pvGauge, 1e-6, 'Porta de saida em Pv');

    valvula.setAbertura(50);
    passo(10);
    assert.equal(totalCavityL(engine), 0, 'Reabrir colapsa a cavidade');
    assert.ok(erroMassaL < 1e-9, `Massa fecha (erro ${erroMassaL} L)`);
    assert.deepEqual(violacoes, [], 'Invariantes limpas');
});

test('golpe de aríete a jusante de vaso passante (padrão): cavidade abre no bocal, sem pressão abaixo do vácuo', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-pas', 'F-pas', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const valvula = new ValvulaLogica('V-pas', 'V-pas', 100, 0);
    const tanque = new TanqueLogico('T-pas', 'T-pas', 200, 0);
    const dreno = new DrenoLogico('D-pas', 'D-pas', 300, 0);
    fonte.pressaoFonteBar = 2;
    fonte.vazaoMaxima = 1000;
    dreno.pressaoSaidaBar = 0;
    tanque.tipoTanque = 'fechado';
    [fonte, valvula, tanque, dreno].forEach((c) => engine.add(c));
    conectar(engine, fonte, valvula, { comprimentoM: 50 });
    conectar(engine, valvula, tanque, { comprimentoM: 0 });
    conectar(engine, tanque, dreno, { comprimentoM: 50 });
    assert.equal(tanque.isPassante(), true);
    valvula.setAbertura(100);
    advance(engine, 60, 0.05);

    valvula.setAbertura(10);
    const pvGauge = pvManometricaBar(fonte.fluidoEntrada);
    let pressaoMinimaBar = Infinity;
    let picoL = 0;
    const violacoes = [];
    advance(engine, 20, 0.05, () => {
        pressaoMinimaBar = Math.min(pressaoMinimaBar, ...Object.values(tanque.estadoHidraulico.pressaoNoPorta || {}));
        picoL = Math.max(picoL, totalCavityL(engine));
        violacoes.push(...checkInvariants(engine));
    });

    assert.ok(picoL > 0.1, `a cavidade deve abrir no bocal do passante: ${picoL} L`);
    assert.ok(pressaoMinimaBar >= pvGauge - 1e-6, `pressão mínima ${pressaoMinimaBar} bar abaixo da Pv ${pvGauge}`);
    assert.deepEqual(violacoes.map((v) => `${v.regra}@${v.onde}`), []);
});

test('trocador com cavidade na porta de entrada: balanço térmico usa a vazão interna e o estado some ao colapsar', () => {
    // Sifão partindo do repouso com o trocador (K = 0) na crista: a aceleração abre a cavidade em in1, e o
    // cano de entrada traz menos do que atravessa o trocador. Só a corrente 1 está ligada (reset parcial).
    const engine = new SistemaSimulacao();
    engine.isRunning = true;
    engine.usarAlturaRelativa = true;
    const tanque = new TanqueLogico('T-hx', 'T-hx', 0, 800);
    tanque.capacidadeMaxima = 100000;
    tanque.volumeAtual = 50000;
    const trocador = new TrocadorCalorLogico('HX-cav', 'HX-cav', 200, 800 - (9 * 80));
    trocador.perdaLocalK = 0;
    trocador.temperaturaServicoC = 60;
    const dreno = new DrenoLogico('D-hx', 'D-hx', 400, 800 + (15 * 80));
    [tanque, trocador, dreno].forEach((c) => engine.add(c));
    const entrada = conectar(engine, tanque, trocador, { comprimentoM: 20, targetEndpoint: { portId: 'in1', portType: 'in' } });
    const saida = conectar(engine, trocador, dreno, { comprimentoM: 20, sourceEndpoint: { portId: 'out1', portType: 'out' } });

    engine.tickPipeline.advance(0.1);
    const cavidade = trocador.estadoHidraulico.cavidadePorPorta?.in1;
    assert.ok(cavidade?.volumeL > 0, 'cenário: cavidade aberta na porta de entrada');
    const qEntrada = engine.getConnectionState(entrada).flowLps;
    const qSaida = engine.getConnectionState(saida).flowLps;
    assert.ok(qSaida > qEntrada + 0.1, `atravessa mais do que entra: ${qEntrada} × ${qSaida}`);
    approx(trocador.vazao1Lps, qSaida, 1e-9, 'vazão da corrente 1 = vazão interna');
    approx(trocador.vazaoMassaKgS, (qSaida / 1000) * trocador.getFluidoEntradaMisturadoPorPorta('in1').densidade, 1e-9, 'vazão mássica da corrente');

    let verificados = 0;
    advance(engine, 3, 0.1, () => {
        // No passo do colapso a cavidade ainda é registrada (volume zerado dentro do passo); depois some.
        if (Object.keys(trocador.estadoHidraulico.cavidadePorPorta || {}).length > 0) return;
        verificados += 1;
        assert.deepEqual(checkInvariants(engine).filter((v) => v.regra === 'BALANCO_PASSANTE'), [], 'sem cavidade antiga no balanço');
        approx(trocador.vazao1Lps, engine.getConnectionState(entrada).flowLps, 1e-9, 'sem cavidade, a vazão é a do cano');
    });
    assert.ok(verificados > 10, `passos sem cavidade verificados: ${verificados}`);
});

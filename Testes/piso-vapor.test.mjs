// Piso de pressão de vapor em regime permanente: o líquido não aguenta tração. Num sifão com a crista
// alta demais a coluna se rompe na crista (P = P_vap), a vazão fica limitada pelo trecho de montante e,
// acima de ~10 m de água, o sifão para. A vaporização térmica (líquido aquecido acima da saturação)
// segue monofásica com aviso; o flash completo está anotado como pendência.
import assert from 'node:assert/strict';
import test from 'node:test';

import { SistemaSimulacao } from '../js/application/engine/SimulationEngine.js';
import { ConnectionModel } from '../js/domain/models/ConnectionModel.js';
import { DrenoLogico } from '../js/domain/components/DrenoLogico.js';
import { TanqueLogico } from '../js/domain/components/TanqueLogico.js';
import { ValvulaLogica } from '../js/domain/components/ValvulaLogica.js';
import { checkInvariants } from '../js/debug/InvariantChecker.js';
import { describeSolverDiagnostics } from '../js/presentation/controllers/NetworkDiagnosticsController.js';

// Tanque → 20 m de cano até a crista (válvula aberta) → 20 m de cano até um dreno `quedaM` abaixo do tanque.
// Com a descida longa (15 m), a própria perna de jusante cheia puxaria a crista abaixo de P_vap.
function sifao(cristaM, quedaM = 15) {
    const engine = new SistemaSimulacao();
    engine.isRunning = true;
    engine.usarAlturaRelativa = true;
    const tanque = new TanqueLogico('T', 'T', 0, 800);
    const valvula = new ValvulaLogica('V', 'V', 300, 800 - (cristaM * 80));
    const dreno = new DrenoLogico('D', 'D', 600, 800 + (quedaM * 80));
    [tanque, valvula, dreno].forEach((c) => engine.add(c));
    tanque.capacidadeMaxima = 100000;
    tanque.volumeAtual = 50000;
    const canos = [[tanque, valvula], [valvula, dreno]].map(([origem, destino]) => {
        origem.conectarSaida(destino);
        const cano = new ConnectionModel({ sourceId: origem.id, targetId: destino.id, comprimentoM: 20 });
        engine.addConnection(cano);
        return cano;
    });
    valvula.setAbertura(100);
    for (let i = 0; i < 200; i += 1) engine.tickPipeline.advance(0.1);
    const codigos = engine.globalHydraulicSolver.getMetrics().lastDiagnostics.map((d) => d.code);
    const vazoes = canos.map((cano) => engine.getConnectionState(cano).flowLps);
    return { engine, valvula, codigos, vazoes, canos };
}

test('sifão: pressão nunca abaixo da de vapor; a crista fica em P_vap e a vazão é limitada', () => {
    const baixo = sifao(2, 3);
    const alto = sifao(9, 3);
    assert.ok(!baixo.codigos.includes('global_vapor_floor'), `crista baixa não rompe: ${baixo.codigos}`);
    assert.ok(alto.codigos.includes('global_vapor_floor'), `crista de 9 m rompe: ${alto.codigos}`);
    assert.ok(!alto.codigos.includes('global_below_vapor_pressure'), 'sem pressão sub-vapor');
    assert.ok(alto.vazoes[0] > 1 && alto.vazoes[0] < baixo.vazoes[0], `vazão limitada: ${alto.vazoes[0]} < ${baixo.vazoes[0]}`);
    assert.ok(Math.abs(alto.vazoes[0] - alto.vazoes[1]) < 1e-6, 'mesma vazão a montante e a jusante (massa fecha)');
    // A saída da válvula (início do cano de descida) fica exatamente na pressão de vapor manométrica.
    const pv = 0.0317 - 1.01325;
    const inicioDescida = alto.engine.getConnectionState(alto.canos[1]).sourcePressureBar;
    assert.ok(Math.abs(inicioDescida - pv) < 0.002, `P no início da descida ${inicioDescida} ≈ P_vap ${pv}`);
    assert.deepEqual(checkInvariants(alto.engine), []);
});

test('sifão: acima de ~10 m de coluna de água ele para (vazão zero), sem pressão absoluta negativa', () => {
    for (const crista of [12, 15]) {
        const { vazoes, codigos, valvula } = sifao(crista);
        assert.ok(vazoes.every((q) => Math.abs(q) < 1e-6), `crista ${crista} m: ${vazoes}`);
        assert.ok(valvula.getPressaoEntradaBar() + 1.01325 >= 0.0317 - 1e-3, 'pressão absoluta >= P_vap');
        assert.ok(codigos.includes('global_vapor_floor'));
    }
    assert.match(describeSolverDiagnostics([{ code: 'global_vapor_floor', componentTags: ['V'] }])[0].message, /vapor em V/);
});

test('sifão: tanque esvazia e dreno recebe o mesmo volume com o piso ativo', () => {
    const { engine, canos } = sifao(9);
    const tanque = engine.componentes.find((c) => c.tag === 'T');
    const antes = tanque.volumeAtual;
    let recebido = 0;
    for (let i = 0; i < 50; i += 1) {
        engine.tickPipeline.advance(0.1);
        recebido += engine.getConnectionState(canos[1]).flowLps * 0.1;
    }
    assert.ok(Math.abs((antes - tanque.volumeAtual) - recebido) < 1e-6, `saiu ${antes - tanque.volumeAtual} L, chegou ${recebido} L`);
});

// --- Regressões da revisão: cascata, trocador sem perda, bomba, dreno monitor, ebulição, ilhas e perfil ---

function montar(componentes, ligacoes, { alturaRelativa = true, ticks = 120 } = {}) {
    const engine = new SistemaSimulacao();
    engine.isRunning = true;
    engine.usarAlturaRelativa = alturaRelativa;
    componentes.forEach((c) => engine.add(c));
    const canos = ligacoes.map(([origem, destino, opcoes = {}]) => {
        origem.conectarSaida(destino);
        const cano = new ConnectionModel({ sourceId: origem.id, targetId: destino.id, comprimentoM: 20, ...opcoes });
        engine.addConnection(cano);
        return cano;
    });
    let naoAssentou = 0;
    let codigos = [];
    for (let i = 0; i < ticks; i += 1) {
        engine.tickPipeline.advance(0.1);
        codigos = engine.globalHydraulicSolver.getMetrics().lastDiagnostics.map((d) => d.code);
        if (codigos.includes('global_status_not_settled')) naoAssentou += 1;
    }
    return { engine, canos, codigos, naoAssentou, vazoes: canos.map((c) => engine.getConnectionState(c).flowLps) };
}

function tanqueCheio(id = 'T', x = 0, y = 800) {
    const tanque = new TanqueLogico(id, id, x, y);
    tanque.capacidadeMaxima = 100000;
    tanque.volumeAtual = 50000;
    return tanque;
}

test('piso em cascata (duas válvulas na região sub-vapor): massa fecha e nenhuma pressão abaixo do vácuo', () => {
    const t = tanqueCheio();
    const v1 = new ValvulaLogica('V1', 'V1', 200, 800 - (9 * 80));
    const v2 = new ValvulaLogica('V2', 'V2', 400, 800 - (6 * 80));
    const d = new DrenoLogico('D', 'D', 600, 800 + (15 * 80));
    [v1, v2].forEach((v) => v.setAbertura(100));
    const r = montar([t, v1, v2, d], [[t, v1], [v1, v2], [v2, d]]);
    assert.ok(r.codigos.includes('global_vapor_floor'), `piso ligado: ${r.codigos}`);
    assert.ok(r.vazoes[0] > 1, `escoa: ${r.vazoes}`);
    assert.ok(Math.max(...r.vazoes) - Math.min(...r.vazoes) < 1e-6, `mesma vazão nos três canos: ${r.vazoes}`);
    assert.deepEqual(checkInvariants(r.engine), []);
    assert.equal(r.naoAssentou, 0);
});

test('piso a montante de bomba ou com dreno monitor não é ligado e o conjunto ativo assenta', async () => {
    const { BombaLogica } = await import('../js/domain/components/BombaLogica.js');
    const { FonteLogica } = await import('../js/domain/components/FonteLogica.js');
    const t = tanqueCheio();
    const v = new ValvulaLogica('V', 'V', 200, 800 - (9 * 80));
    const b = new BombaLogica('B', 'B', 400, 800);
    const d = new DrenoLogico('D', 'D', 600, 800);
    v.setAbertura(100);
    b.setAcionamento(100);
    const comBomba = montar([t, v, b, d], [[t, v], [v, b], [b, d]], { ticks: 40 });
    assert.equal(comBomba.naoAssentou, 0, 'sucção de bomba: sem ciclo');
    assert.ok(!comBomba.codigos.includes('global_vapor_floor'));

    const f = new FonteLogica('F', 'F', 0, 800);
    f.pressaoFonteBar = 0;
    f.vazaoMaxima = 5;
    const v2 = new ValvulaLogica('V2', 'V2', 200, 800 - (9 * 80));
    const d2 = new DrenoLogico('D2', 'D2', 600, 800 + (15 * 80));
    v2.setAbertura(100);
    const comFonte = montar([f, v2, d2], [[f, v2], [v2, d2]], { ticks: 40 });
    assert.equal(comFonte.naoAssentou, 0, 'fonte com teto e dreno: sem ciclo');
    assert.ok(comFonte.vazoes[0] <= 5 + 1e-6, `teto da fonte respeitado: ${comFonte.vazoes[0]}`);
});

test('ebulição térmica não liga o piso: trocador aquecendo acima da saturação, mesma ilha ou ilha em vácuo', async () => {
    const { FonteLogica } = await import('../js/domain/components/FonteLogica.js');
    const { TrocadorCalorLogico } = await import('../js/domain/components/TrocadorCalorLogico.js');
    const linhaQuente = (pressaoFonteBar, pressaoDrenoBar, temperaturaC, extras = []) => {
        const f = new FonteLogica('F', 'F', 0, 0);
        f.pressaoFonteBar = pressaoFonteBar;
        f.vazaoMaxima = 3;
        const hx = new TrocadorCalorLogico('HX', 'HX', 200, 0);
        hx.temperaturaServicoC = temperaturaC;
        hx.uaWPorK = 2000000;
        hx.setVolumeInterno(0);
        const v = new ValvulaLogica('V', 'V', 400, 0);
        v.setAbertura(100);
        const d = new DrenoLogico('D', 'D', 600, 0);
        d.pressaoSaidaBar = pressaoDrenoBar;
        return montar([f, hx, v, d, ...extras], [
            [f, hx, { comprimentoM: 1, targetEndpoint: { portId: 'in1', portType: 'in' } }],
            [hx, v, { comprimentoM: 1, sourceEndpoint: { portId: 'out1', portType: 'out' } }],
            [v, d, { comprimentoM: 1 }]
        ], { alturaRelativa: false, ticks: 40 });
    };
    const mesmaIlha = linhaQuente(0.6, 0, 112);
    assert.ok(!mesmaIlha.codigos.includes('global_vapor_floor'), `aquecida a 112 °C: ${mesmaIlha.codigos}`);
    const vacuoComIlhaVizinha = linhaQuente(-0.5, -0.6, 90, [tanqueCheio('T-ilha', 900, 0)]);
    assert.ok(!vacuoComIlhaVizinha.codigos.includes('global_vapor_floor'), 'tanque desconexo não conta como fronteira');
    assert.ok(vacuoComIlhaVizinha.vazoes[0] > 0.1, `ilha em vácuo segue escoando: ${vacuoComIlhaVizinha.vazoes}`);
});

test('perfil do cano em queda livre não desce abaixo da pressão de vapor', async () => {
    const { resolvePipePressureProfile } = await import('../js/presentation/monitoring/PipePressureProfile.js');
    const { engine, canos, valvula } = sifao(9);
    const state = engine.getConnectionState(canos[1]);
    const perfil = resolvePipePressureProfile({ state, source: valvula });
    assert.ok(perfil.endPressureBar >= 0.0317 - 1.01325 - 1e-3, `fim do perfil ${perfil.endPressureBar}`);
});

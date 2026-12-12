// Validação física do solver global contra soluções analíticas e contra um modelo de referência
// que reproduz as equações do modo dinâmico do DWSIM (levantadas do código-fonte DanWBR/dwsim):
//   - válvula Kv (líquido): W = Kv·√(1000·ρ·ΔP[bar])/3600  ⇒  Q = Kv·√(ΔP/SG)
//   - Tank: atmosférico, saída a 101325 Pa + ρ·9,8·nível
//   - integração: Euler explícito com passo fixo, vazões algébricas a cada passo.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { FLUID_PRESETS, SistemaSimulacao } from '../js/application/engine/SimulationEngine.js';
import { ConnectionModel } from '../js/domain/models/ConnectionModel.js';
import { BombaLogica } from '../js/domain/components/BombaLogica.js';
import { DrenoLogico } from '../js/domain/components/DrenoLogico.js';
import { FonteLogica } from '../js/domain/components/FonteLogica.js';
import { TanqueLogico } from '../js/domain/components/TanqueLogico.js';
import { TrocadorCalorLogico } from '../js/domain/components/TrocadorCalorLogico.js';
import { calculateMeanSpecificHeat, createFluidoFromProperties, updateFluidoProperties } from '../js/domain/components/Fluido.js';
import { chenFrictionFactor, churchillFrictionFactor, darcyFrictionFactor } from '../js/domain/services/PipeHydraulics.js';
import { ValvulaLogica, cvToKv } from '../js/domain/components/ValvulaLogica.js';
import { referenciaPerdaBocal } from '../js/domain/components/BocalHidraulico.js';
import { restoreFlowchartDocument } from '../js/presentation/flowchart/FlowchartPersistence.js';
import { resolvePipePressureProfile } from '../js/presentation/monitoring/PipePressureProfile.js';
import { DWSIM_TANK_MODEL, parseDwsimXml, readDwsimFile, translateDwsimToWorkspace } from '../js/presentation/import/DwsimImporter.js';

const RHO_AGUA = 997;
const TUBO_DESPREZIVEL = Object.freeze({ comprimentoM: 1, diameterM: 0.3 });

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

function criarValvula(id, cv) {
    const valvula = new ValvulaLogica(id, id, 0, 0);
    valvula.aplicarPerfilCaracteristica('custom');
    valvula.setCoeficienteVazao(cv);
    valvula.setCoeficientePerda(0);
    valvula.setTipoCaracteristica('linear');
    valvula.setAbertura(100);
    valvula.aberturaEfetiva = 100;
    return valvula;
}

function passo(engine, dt = 0.1) {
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

function simular(engine, passos, dt = 0.1) {
    for (let i = 0; i < passos; i += 1) passo(engine, dt);
}

// Vazão de líquido em L/s pela equação de Kv do DWSIM (SG = ρ/1000).
function vazaoKvDwsimLps(kv, deltaPBar, densidade = RHO_AGUA) {
    if (deltaPBar <= 0) return 0;
    return (kv * Math.sqrt((1000 * deltaPBar) / densidade)) / 3.6;
}

test('valvula em serie segue a equacao Kv do DWSIM e a pressao fecha no dreno', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-serie', 'F-serie', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const valvula = criarValvula('V-serie', 60);
    const dreno = new DrenoLogico('D-serie', 'D-serie', 0, 0);
    fonte.pressaoFonteBar = 1.0;
    fonte.vazaoMaxima = 500;
    [fonte, valvula, dreno].forEach((c) => engine.add(c));
    conectar(engine, fonte, valvula, TUBO_DESPREZIVEL);
    const saida = conectar(engine, valvula, dreno, TUBO_DESPREZIVEL);

    simular(engine, 20);

    const esperadoLps = vazaoKvDwsimLps(cvToKv(60), 1.0);
    approx(valvula.fluxoReal, esperadoLps, 0.005 * esperadoLps, 'Vazao pela valvula (equacao Kv do DWSIM)');
    approx(engine.getConnectionState(saida).outletPressureBar, 0, 1e-9, 'Chegada no dreno na contrapressao');
    approx(valvula.deltaPAtualBar, 1.0, 0.005, 'Toda a pressao disponivel cai na valvula');
});

test('ramos em paralelo veem o mesmo deltaP e dividem a vazao na proporcao dos Cv', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-par', 'F-par', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const valvulaA = criarValvula('V-par-A', 100);
    const valvulaB = criarValvula('V-par-B', 50);
    const dreno = new DrenoLogico('D-par', 'D-par', 0, 0);
    fonte.pressaoFonteBar = 0.8;
    fonte.vazaoMaxima = 500;
    [fonte, valvulaA, valvulaB, dreno].forEach((c) => engine.add(c));
    conectar(engine, fonte, valvulaA, TUBO_DESPREZIVEL);
    conectar(engine, fonte, valvulaB, TUBO_DESPREZIVEL);
    conectar(engine, valvulaA, dreno, TUBO_DESPREZIVEL);
    conectar(engine, valvulaB, dreno, TUBO_DESPREZIVEL);

    simular(engine, 20);

    // Os nós são comuns; só as pequenas perdas dos tubos (vazões diferentes) separam os deltaP das válvulas.
    approx(valvulaA.deltaPAtualBar, valvulaB.deltaPAtualBar, 1e-4, 'Mesmo deltaP nos ramos paralelos');
    approx(valvulaA.fluxoReal / valvulaB.fluxoReal, 2, 0.005, 'Q_A/Q_B = Cv_A/Cv_B');
    approx(fonte.fluxoReal, valvulaA.fluxoReal + valvulaB.fluxoReal, 1e-9, 'Conservacao de massa no no da fonte');
});

test('bomba seguida de valvula opera na intersecao das curvas da bomba e do sistema', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-bomba', 'F-bomba', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const bomba = new BombaLogica('P-bomba', 'P-bomba', 0, 0);
    const valvula = criarValvula('V-bomba', 160);
    const dreno = new DrenoLogico('D-bomba', 'D-bomba', 0, 0);
    fonte.pressaoFonteBar = 0.5;
    fonte.vazaoMaxima = 500;
    bomba.vazaoNominal = 45;
    bomba.pressaoMaxima = 5;
    bomba.grauAcionamento = 100;
    bomba.acionamentoEfetivo = 100;
    [fonte, bomba, valvula, dreno].forEach((c) => engine.add(c));
    conectar(engine, fonte, bomba, TUBO_DESPREZIVEL);
    conectar(engine, bomba, valvula, TUBO_DESPREZIVEL);
    conectar(engine, valvula, dreno, TUBO_DESPREZIVEL);

    simular(engine, 30);

    // Interseção independente: 0,5 + ΔP_bomba(Q) = ΔP_valvula(Q), resolvida por bisseção.
    const kv = cvToKv(160);
    const desbalanco = (q) => 0.5 + (5 * (1 - ((q / 45) ** 2))) - ((((3.6 * q) / kv) ** 2) * (RHO_AGUA / 999.016));
    let baixo = 0;
    let alto = 45;
    for (let i = 0; i < 60; i += 1) {
        const meio = (baixo + alto) / 2;
        if (desbalanco(meio) > 0) baixo = meio;
        else alto = meio;
    }
    approx(bomba.fluxoReal, baixo, 0.005 * baixo, 'Ponto de operacao bomba x sistema');
    assert.ok(bomba.fluxoReal > 30, `Bomba seguida de valvula aberta nao pode ficar sem vazao: ${bomba.fluxoReal}`);
    assert.equal(bomba.fatorCavitacaoAtual, 1, 'Sucao pressurizada nao cavita');
});

// Bomba aspirando de uma fonte por um cano de Ø 0,05 m (diferente do bocal fixo de 0,08 m da bomba).
function montarBombaNpsha({ realista }) {
    const engine = createEngine();
    engine.usarNpshaRealista = realista;
    const fonte = new FonteLogica('F-npsh', 'F-npsh', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const bomba = new BombaLogica('P-npsh', 'P-npsh', 0, 0);
    const valvula = criarValvula('V-npsh', 160);
    const dreno = new DrenoLogico('D-npsh', 'D-npsh', 0, 0);
    fonte.pressaoFonteBar = 0.5;
    fonte.vazaoMaxima = 500;
    bomba.vazaoNominal = 45;
    bomba.pressaoMaxima = 5;
    bomba.grauAcionamento = 100;
    bomba.acionamentoEfetivo = 100;
    [fonte, bomba, valvula, dreno].forEach((c) => engine.add(c));
    const diametroSucaoM = 0.05;
    conectar(engine, fonte, bomba, { comprimentoM: 1, diameterM: diametroSucaoM });
    conectar(engine, bomba, valvula, TUBO_DESPREZIVEL);
    conectar(engine, valvula, dreno, TUBO_DESPREZIVEL);

    simular(engine, 30);

    const g = 9.81;
    const fluido = engine.hydraulicContext.getComponentFluid(bomba) || engine.fluidoOperante;
    const velocidade = (bomba.fluxoReal / 1000) / (Math.PI * (diametroSucaoM ** 2) / 4);
    const cargaVelocidadeM = (velocidade ** 2) / (2 * g);
    const cargaEstaticaM = ((fluido.pressaoAtmosfericaBar + bomba.pressaoSucaoAtualBar - fluido.pressaoVaporBar) * 1e5)
        / (fluido.densidade * g);
    assert.ok(bomba.fluxoReal > 10, `A bomba precisa estar bombeando: ${bomba.fluxoReal}`);
    return { engine, bomba, g, cargaVelocidadeM, cargaEstaticaM };
}

test('NPSHa padrao e o do DWSIM (Pump.vb): (P_abs,succao - Pvap)/(rho g), sem a carga de velocidade', () => {
    const { bomba, cargaEstaticaM, cargaVelocidadeM } = montarBombaNpsha({ realista: false });
    assert.ok(cargaVelocidadeM > 0.01, 'O cenario precisa ter v^2/2g relevante para o teste distinguir os modos');
    assert.equal(bomba.npshCargaVelocidadeM, 0, 'Padrao: v^2/2g nao entra no NPSHa');
    approx(bomba.npshDisponivelM, cargaEstaticaM, 1e-3, 'NPSHa estatico (m)');
});

test('NPSHa realista (opcao): carga estatica absoluta + v^2/2g na velocidade do cano de succao', () => {
    const { engine, bomba, g, cargaVelocidadeM, cargaEstaticaM } = montarBombaNpsha({ realista: true });
    const fluido = engine.hydraulicContext.getComponentFluid(bomba) || engine.fluidoOperante;
    approx(bomba.npshCargaVelocidadeM, cargaVelocidadeM, 1e-6 * cargaVelocidadeM, 'v^2/2g no cano de succao (m)');
    approx(bomba.npshDisponivelM, cargaEstaticaM + cargaVelocidadeM, 1e-3, 'NPSHa realista (m)');

    // Desligada com a simulação rodando: sem vazão, sobra só a parcela estática (nada de valor velho).
    bomba.grauAcionamento = 0;
    bomba.acionamentoEfetivo = 0;
    bomba.fatorCavitacaoAtual = 0.3; // como se viesse cavitando
    simular(engine, 3);
    assert.equal(bomba.fatorCavitacaoAtual, 1, 'Bomba parada nao fica com fator de cavitacao velho');
    const cargaEstaticaParadaM = ((fluido.pressaoAtmosfericaBar + bomba.pressaoSucaoAtualBar - fluido.pressaoVaporBar) * 1e5)
        / (fluido.densidade * g);
    assert.equal(bomba.npshCargaVelocidadeM, 0, 'Bomba parada nao tem carga cinetica na succao');
    approx(bomba.npshDisponivelM, cargaEstaticaParadaM, 1e-3, 'NPSHa da bomba parada (m)');
});

test('tanque aberto atinge o nivel de regime de Torricelli', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-torr', 'F-torr', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const tanque = new TanqueLogico('T-torr', 'T-torr', 0, 0);
    tanque.tipoTanque = 'atmosferico';
    const dreno = new DrenoLogico('D-torr', 'D-torr', 0, 0);
    fonte.pressaoFonteBar = 0.5;
    fonte.vazaoMaxima = 15;
    tanque.capacidadeMaxima = 1000;
    tanque.alturaUtilMetros = 2.4;
    tanque.volumeAtual = 0;
    tanque.coeficienteSaida = 0.82;
    tanque.considerarPerdasBocais = true;
    tanque.usarGeometriaBocal = true;
    tanque.diametroConexaoM = 0.08;
    [fonte, tanque, dreno].forEach((c) => engine.add(c));
    conectar(engine, fonte, tanque, TUBO_DESPREZIVEL);
    conectar(engine, tanque, dreno, TUBO_DESPREZIVEL);

    simular(engine, 6000);

    // Orifício Ø 0,08 m abrindo num cano Ø 0,3 m (atrito desprezível), velocidade v_b no bocal:
    // ρgh = ρ/2·[(1/Cd² − 1)·v_b² + v_cano² + (v_b − v_cano)²]  (perda no bocal + energia cinética
    // que segue no cano + Borda-Carnot). Sem o cano largo, voltaria a Q = Cd·A·√(2gh).
    const areaBocal = (Math.PI * 0.08 ** 2) / 4;
    const razaoAreas = areaBocal / ((Math.PI * 0.3 ** 2) / 4);
    const kEfetivo = ((1 / (0.82 ** 2)) - 1) + (razaoAreas ** 2) + ((1 - razaoAreas) ** 2);
    const alturaEsperadaM = (kEfetivo * ((0.015 / areaBocal) ** 2)) / (2 * 9.81);
    approx(tanque.getAlturaLiquidoM(), alturaEsperadaM, 0.005 * alturaEsperadaM, 'Nivel de regime de Torricelli');
    approx(tanque.lastQout, 15, 0.01, 'Em regime a saida iguala a entrada');
});

test('inercia do fluido: tubo longo acelera conforme dQ/dt = A/(rho L) * deltaP', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-inercia', 'F-inercia', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const dreno = new DrenoLogico('D-inercia', 'D-inercia', 0, 0);
    fonte.pressaoFonteBar = 1.0;
    fonte.vazaoMaxima = 500;
    [fonte, dreno].forEach((c) => engine.add(c));
    const tubo = conectar(engine, fonte, dreno, { comprimentoM: 500, diameterM: 0.08 });

    passo(engine, 0.1);
    const primeiraVazao = engine.getConnectionState(tubo).flowLps;
    // Partindo do repouso, no primeiro passo a perda por atrito é desprezível frente à inércia:
    // Q ≈ ΔP·dt/I, com I = ρL/A (convertido para bar por L/s²).
    const inertancia = (RHO_AGUA * 500) / (tubo.areaM2 * 1e8);
    approx(primeiraVazao, (1.0 * 0.1) / inertancia, 0.05 * ((1.0 * 0.1) / inertancia), 'Aceleracao inicial pela inercia');

    const vazoes = [primeiraVazao];
    for (let i = 0; i < 1200; i += 1) {
        passo(engine, 0.1);
        vazoes.push(engine.getConnectionState(tubo).flowLps);
    }
    assert.ok(vazoes.every((q, i) => i === 0 || q >= vazoes[i - 1] - 1e-9), 'Partida monotonica, sem oscilacao numerica');

    // Regime permanente igual ao quase-estático: toda a pressão vira perda distribuída.
    const estado = engine.getConnectionState(tubo);
    approx(estado.pipePressureDropBar, 1.0, 1e-3, 'Em regime o atrito consome toda a pressao');
});

test('valvula fechada retem a pressao de montante como um manometro real', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-fechada', 'F-fechada', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const valvula = criarValvula('V-fechada', 100);
    const dreno = new DrenoLogico('D-fechada', 'D-fechada', 0, 0);
    fonte.pressaoFonteBar = 2.0;
    valvula.setAbertura(0);
    valvula.aberturaEfetiva = 0;
    [fonte, valvula, dreno].forEach((c) => engine.add(c));
    conectar(engine, fonte, valvula, TUBO_DESPREZIVEL);
    conectar(engine, valvula, dreno, TUBO_DESPREZIVEL);

    simular(engine, 5);

    assert.equal(valvula.fluxoReal, 0);
    approx(valvula.pressaoEntradaAtualBar, 2.0, 1e-9, 'Pressao estatica a montante');
    approx(valvula.pressaoSaidaAtualBar, 0, 1e-9, 'Pressao a jusante na contrapressao do dreno');
    approx(valvula.deltaPAtualBar, 2.0, 1e-9, 'Diferencial de bloqueio');
});

test('vaso fechado com colchao de gas enche ate equilibrar a pressao de alimentacao (Boyle)', () => {
    const engine = createEngine();
    engine.setUsarTanqueReal(true); // colchão de gás: toggle "Tanque real" ligado
    const fonte = new FonteLogica('F-vaso', 'F-vaso', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const vaso = new TanqueLogico('T-vaso', 'T-vaso', 0, 0);
    fonte.pressaoFonteBar = 2.0;
    fonte.vazaoMaxima = 5;
    vaso.tipoTanque = 'fechado';
    vaso.pressaoPreCargaBar = 0.5;
    vaso.capacidadeMaxima = 1000;
    vaso.volumeAtual = 0;
    [fonte, vaso].forEach((c) => engine.add(c));
    conectar(engine, fonte, vaso, TUBO_DESPREZIVEL);

    simular(engine, 3000);

    // (P_pre + P_atm)·V_total = (P_alim + P_atm)·V_gas  ⇒  V_liq = V_total·(1 − (P_pre+P_atm)/(P_alim+P_atm))
    const atm = vaso.getFluidoConteudo().pressaoAtmosfericaBar;
    const volumeEsperadoL = 1000 * (1 - ((0.5 + atm) / (2.0 + atm)));
    approx(vaso.volumeAtual, volumeEsperadoL, 0.01 * volumeEsperadoL, 'Volume de equilibrio do vaso hidropneumatico');
    assert.ok(vaso.lastQin < 0.05, `A entrada cessa no equilibrio: ${vaso.lastQin}`);
    assert.equal(vaso.vazaoTransbordoLps, 0, 'Vaso fechado nao transborda para a atmosfera');
});

// Vaso fechado alimentado acima da pressão máxima do colchão de gás (pré-carga 0,5 bar e piso de 2% de
// gás: 1,513·50 − 1,013 = 74,65 bar manométrica). Cheio de líquido, o vaso trava: só entra o que sai, sem sumir massa.
function montarVasoTravado(aberturaSaida) {
    const engine = createEngine();
    engine.setUsarTanqueReal(true); // colchão de gás: toggle "Tanque real" ligado
    const fonte = new FonteLogica(`F-trava-${aberturaSaida}`, 'F', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const vaso = new TanqueLogico(`T-trava-${aberturaSaida}`, 'T', 200, 0);
    const valvula = criarValvula(`V-trava-${aberturaSaida}`, 5);
    const dreno = new DrenoLogico(`D-trava-${aberturaSaida}`, 'D', 600, 0);
    fonte.pressaoFonteBar = 100;
    fonte.vazaoMaxima = 50;
    vaso.tipoTanque = 'fechado';
    vaso.pressaoAlivioBar = null; // sem PSV: exercita a trava hidráulica (reserva)
    vaso.capacidadeMaxima = 1000;
    vaso.volumeAtual = 500;
    vaso.pressaoPreCargaBar = 0.5;
    valvula.setAbertura(aberturaSaida);
    valvula.aberturaEfetiva = aberturaSaida;
    [fonte, vaso, valvula, dreno].forEach((c) => engine.add(c));
    const entrada = conectar(engine, fonte, vaso, TUBO_DESPREZIVEL);
    conectar(engine, vaso, valvula, TUBO_DESPREZIVEL);
    conectar(engine, valvula, dreno, TUBO_DESPREZIVEL);

    let entrouL = 0;
    let saiuL = 0;
    for (let i = 0; i < 600; i += 1) {
        engine.tickPipeline.advance(0.1);
        entrouL += vaso.lastQin * 0.1;
        saiuL += vaso.lastQout * 0.1;
    }
    return { engine, vaso, entrada, furoL: 500 + entrouL - saiuL - vaso.volumeAtual };
}

test('vaso fechado cheio trava sem perder massa: com a saida fechada, para de entrar e a entrada ve a pressao da rede', () => {
    const { engine, vaso, entrada, furoL } = montarVasoTravado(0);

    approx(furoL, 0, 1e-6, 'Balanco de massa fecha (antes, 50 L/s sumiam no corte em 100%)');
    approx(vaso.volumeAtual, 980, 1e-6, 'O liquido para onde o gas atinge o piso de 2%');
    approx(vaso.lastQin, 0, 1e-9, 'Sem saida, nao entra mais nada');
    approx(engine.getConnectionState(entrada).outletPressureBar, 100, 1e-6, 'Trava hidraulica: a entrada fica na pressao da fonte');
    // O que o tanque reporta (painel, exportação, perfil do cano) é o que o solver resolveu,
    // e não o Boyle do piso de 2% (74,65 bar com pré-carga de 0,5 bar).
    approx(vaso.pressaoEntradaAtualBar, 100, 1e-6, 'Pressao reportada no bocal de entrada travado');
    approx(vaso.pressaoSaidaAtualBar, vaso.getPressaoNoPortaBar('out'), 1e-9, 'Pressao reportada no bocal de saida travado');
});

test('vaso fechado cheio com a saida aberta fica passante: entra o que sai, sem perder massa', () => {
    const { vaso, furoL } = montarVasoTravado(100);

    approx(furoL, 0, 1e-6, 'Balanco de massa fecha');
    assert.ok(vaso.volumeAtual <= 980 + 1e-6, `Nivel nao passa do piso de gas: ${vaso.volumeAtual}`);
    assert.ok(vaso.lastQout > 1, `Ha escoamento pela saida: ${vaso.lastQout}`);
    approx(vaso.lastQin, vaso.lastQout, 1e-6, 'Entrada = saida');
});

test('vaso fechado enche ate o equilibrio de Boyle sem ultrapassa-lo (colchao implicito no passo)', () => {
    // Alimentação a 5 bar num vaso sem saída, pré-carga 0,5 bar, cano curto e largo (inércia desprezível).
    // Equilíbrio: V_gás = V·(P_pré + P_atm)/(P + P_atm). No Euler explícito, o passo de 0,1 s a 50 L/s
    // passava do ponto e, sem fluxo reverso, a pressão ficava presa acima da alimentação. A 10 L/s, a
    // ultrapassagem por inércia da água (física, cresce com a vazão) fica abaixo de 0,1%.
    const engine = createEngine();
    engine.setUsarTanqueReal(true); // colchão de gás: toggle "Tanque real" ligado
    const fonte = new FonteLogica('F-boyle-impl', 'F', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const vaso = new TanqueLogico('T-boyle-impl', 'T', 200, 0);
    fonte.pressaoFonteBar = 5;
    fonte.vazaoMaxima = 10;
    vaso.tipoTanque = 'fechado';
    vaso.capacidadeMaxima = 1000;
    vaso.volumeAtual = 500;
    vaso.pressaoPreCargaBar = 0.5;
    [fonte, vaso].forEach((c) => engine.add(c));
    conectar(engine, fonte, vaso, TUBO_DESPREZIVEL);

    for (let i = 0; i < 600; i += 1) engine.tickPipeline.advance(0.1);

    const atmBar = 1.01325;
    const volumeEquilibrioL = 1000 * (1 - ((0.5 + atmBar) / (5 + atmBar)));
    approx(vaso.getPressaoGasBar(), 5, 0.005 * 5, 'O gas para na pressao da alimentacao');
    approx(vaso.volumeAtual, volumeEquilibrioL, 0.5, 'Volume de equilibrio de Boyle');
});

test('vaso fechado nos casos dificeis do colchao: massa conservada e estados ativos convergem', () => {
    const vasoDe = (id, volumeL) => {
        const vaso = new TanqueLogico(id, id, 200, 0);
        vaso.tipoTanque = 'fechado';
        vaso.pressaoAlivioBar = null; // sem PSV: exercita a trava hidráulica (reserva)
        vaso.capacidadeMaxima = 1000;
        vaso.volumeAtual = volumeL;
        vaso.pressaoPreCargaBar = 0.5;
        return vaso;
    };
    const rodar = (engine, vasos) => {
        const inicialL = vasos.map((v) => v.volumeAtual);
        const balancoL = vasos.map(() => 0);
        let maxPasses = 0;
        for (let i = 0; i < 100; i += 1) {
            engine.tickPipeline.advance(0.1);
            vasos.forEach((v, k) => { balancoL[k] += (v.lastQin - v.lastQout) * 0.1; });
            maxPasses = Math.max(maxPasses, engine.globalHydraulicSolver.getMetrics().lastStatusPasses);
        }
        return { furosL: vasos.map((v, k) => inicialL[k] + balancoL[k] - v.volumeAtual), maxPasses };
    };

    // Duas fontes (100 e 80 bar, teto de 10 L/s cada) num vaso travado: antes apareciam 9.100 L/s.
    const duas = createEngine();
    duas.setUsarTanqueReal(true); // colchão de gás: toggle "Tanque real" ligado
    const f1 = new FonteLogica('F-duas-1', 'F', 0, 0);
    f1.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const f2 = new FonteLogica('F-duas-2', 'F', 0, 200);
    f2.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const travado = vasoDe('T-duas', 979.9);
    f1.pressaoFonteBar = 100;
    f2.pressaoFonteBar = 80;
    f1.vazaoMaxima = 10;
    f2.vazaoMaxima = 10;
    [f1, f2, travado].forEach((c) => duas.add(c));
    conectar(duas, f1, travado, TUBO_DESPREZIVEL);
    conectar(duas, f2, travado, TUBO_DESPREZIVEL);
    const r1 = rodar(duas, [travado]);
    approx(r1.furosL[0], 0, 1e-6, 'Duas fontes: balanco de massa');
    approx(travado.volumeAtual, 980, 1e-6, 'Duas fontes: vaso trava no piso de gas');
    assert.ok(r1.maxPasses < 12, `Duas fontes: estados convergem (${r1.maxPasses} passes)`);

    // Bomba (shutoff 100 bar) de um vaso para outro travado: antes, ping-pong da bomba e 980,3 L.
    const serie = createEngine();
    serie.setUsarTanqueReal(true); // colchão de gás: toggle "Tanque real" ligado
    const origem = vasoDe('T-serie-1', 500);
    const destino = vasoDe('T-serie-2', 979.9);
    const bomba = new BombaLogica('P-serie', 'P', 400, 0);
    bomba.vazaoNominal = 45;
    bomba.pressaoMaxima = 100;
    bomba.grauAcionamento = 100;
    bomba.acionamentoEfetivo = 100;
    [origem, bomba, destino].forEach((c) => serie.add(c));
    conectar(serie, origem, bomba, TUBO_DESPREZIVEL);
    conectar(serie, bomba, destino, TUBO_DESPREZIVEL);
    const r2 = rodar(serie, [origem, destino]);
    r2.furosL.forEach((furoL, k) => approx(furoL, 0, 1e-6, `Vasos em serie: balanco de massa do vaso ${k + 1}`));
    assert.ok(destino.volumeAtual <= 980 + 1e-6, `Vaso de destino nao passa do piso: ${destino.volumeAtual}`);
    assert.ok(r2.maxPasses < 12, `Vasos em serie: estados convergem (${r2.maxPasses} passes)`);

    // Origem quase vazia (0,3 L) bombeando para um vaso a meio: antes, a bomba virava curto no fluxo
    // reverso, as passadas esgotavam e o destino ganhava 7 L do nada.
    const quaseVazio = createEngine();
    quaseVazio.setUsarTanqueReal(true); // colchão de gás: toggle "Tanque real" ligado
    const poucoLiquido = vasoDe('T-pouco-1', 0.3);
    const meio = vasoDe('T-pouco-2', 600);
    const bombaPouco = new BombaLogica('P-pouco', 'P', 400, 0);
    bombaPouco.vazaoNominal = 45;
    bombaPouco.pressaoMaxima = 100;
    bombaPouco.grauAcionamento = 100;
    bombaPouco.acionamentoEfetivo = 100;
    [poucoLiquido, bombaPouco, meio].forEach((c) => quaseVazio.add(c));
    conectar(quaseVazio, poucoLiquido, bombaPouco, TUBO_DESPREZIVEL);
    conectar(quaseVazio, bombaPouco, meio, TUBO_DESPREZIVEL);
    const r4 = rodar(quaseVazio, [poucoLiquido, meio]);
    r4.furosL.forEach((furoL, k) => approx(furoL, 0, 1e-6, `Origem quase vazia: balanco de massa do vaso ${k + 1}`));
    approx(meio.volumeAtual - 600, 0.3 - poucoLiquido.volumeAtual, 1e-6, 'O destino ganha so o que a origem perdeu');
    assert.ok(r4.maxPasses < 12, `Origem quase vazia: estados convergem (${r4.maxPasses} passes)`);

    // Fonte com teto (5 L/s) igual ao espaço livre do passo (0,5 L em 0,1 s): os dois tetos fecham o
    // balanço, mas deixavam o trecho sem referência de pressão.
    const iguais = createEngine();
    iguais.setUsarTanqueReal(true); // colchão de gás: toggle "Tanque real" ligado
    const fonteIgual = new FonteLogica('F-igual', 'F', 0, 0);
    fonteIgual.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const vasoIgual = vasoDe('T-igual', 979.5);
    fonteIgual.pressaoFonteBar = 100;
    fonteIgual.vazaoMaxima = 5;
    [fonteIgual, vasoIgual].forEach((c) => iguais.add(c));
    const entradaIgual = conectar(iguais, fonteIgual, vasoIgual, TUBO_DESPREZIVEL);
    const r5 = rodar(iguais, [vasoIgual]);
    approx(r5.furosL[0], 0, 1e-6, 'Tetos iguais: balanco de massa');
    approx(vasoIgual.volumeAtual, 980, 1e-6, 'Tetos iguais: vaso trava no piso de gas');
    approx(iguais.getConnectionState(entradaIgual).outletPressureBar, 100, 1e-3, 'Tetos iguais: a entrada fica na pressao da fonte');
    assert.ok(r5.maxPasses < 12, `Tetos iguais: estados convergem (${r5.maxPasses} passes)`);

    // Vaso travado que fica isolado (válvula de entrada fecha): volta à pressão do gás, sem guardar a da trava.
    const isolado = createEngine();
    isolado.setUsarTanqueReal(true); // colchão de gás: toggle "Tanque real" ligado
    const fonteIsolado = new FonteLogica('F-isolado', 'F', 0, 0);
    fonteIsolado.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const valvulaIsolado = criarValvula('V-isolado', 100);
    const vasoIsolado = vasoDe('T-isolado', 979);
    fonteIsolado.pressaoFonteBar = 100;
    fonteIsolado.vazaoMaxima = 50;
    [fonteIsolado, valvulaIsolado, vasoIsolado].forEach((c) => isolado.add(c));
    conectar(isolado, fonteIsolado, valvulaIsolado, TUBO_DESPREZIVEL);
    const entradaIsolado = conectar(isolado, valvulaIsolado, vasoIsolado, TUBO_DESPREZIVEL);
    rodar(isolado, [vasoIsolado]);
    approx(isolado.getConnectionState(entradaIsolado).outletPressureBar, 100, 1e-3, 'Travado: bocal na pressao da fonte');
    valvulaIsolado.setAbertura(0);
    valvulaIsolado.aberturaEfetiva = 0;
    rodar(isolado, [vasoIsolado]);
    approx(isolado.getConnectionState(entradaIsolado).outletPressureBar, vasoIsolado.getPressaoGasBar(), 1e-3,
        'Isolado: o bocal volta a pressao do gas');

    // Enchimento rápido (teto de 1000 L/s) abaixo do limite do gás: a curva não pode ficar plana na borda.
    const rapido = createEngine();
    rapido.setUsarTanqueReal(true); // colchão de gás: toggle "Tanque real" ligado
    const fonte = new FonteLogica('F-rapido', 'F', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const enchendo = vasoDe('T-rapido', 900);
    fonte.pressaoFonteBar = 50;
    fonte.vazaoMaxima = 1000;
    [fonte, enchendo].forEach((c) => rapido.add(c));
    conectar(rapido, fonte, enchendo, TUBO_DESPREZIVEL);
    const r3 = rodar(rapido, [enchendo]);
    approx(r3.furosL[0], 0, 1e-6, 'Enchimento rapido: balanco de massa');
    assert.ok(r3.maxPasses < 12, `Enchimento rapido: estados convergem (${r3.maxPasses} passes)`);
});

test('vaso cheio e fonte no teto em ramos separados: os dois tetos ficam ativos, sem ping-pong de estados', () => {
    const engine = createEngine();
    engine.setUsarTanqueReal(true); // colchão de gás: toggle "Tanque real" ligado
    const fonteVaso = new FonteLogica('F-pp-1', 'F', 0, 0);
    fonteVaso.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const vaso = new TanqueLogico('T-pp', 'T', 200, 0);
    const fonteDreno = new FonteLogica('F-pp-2', 'F', 0, 200);
    fonteDreno.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const dreno = new DrenoLogico('D-pp', 'D', 200, 200);
    fonteVaso.pressaoFonteBar = 100;
    fonteVaso.vazaoMaxima = 50;
    vaso.tipoTanque = 'fechado';
    vaso.pressaoAlivioBar = null; // sem PSV: exercita a trava hidráulica (reserva)
    vaso.capacidadeMaxima = 1000;
    vaso.volumeAtual = 979;
    vaso.pressaoPreCargaBar = 0.5;
    fonteDreno.pressaoFonteBar = 5;
    fonteDreno.vazaoMaxima = 10;
    [fonteVaso, vaso, fonteDreno, dreno].forEach((c) => engine.add(c));
    conectar(engine, fonteVaso, vaso, TUBO_DESPREZIVEL);
    conectar(engine, fonteDreno, dreno, TUBO_DESPREZIVEL);

    for (let i = 0; i < 50; i += 1) engine.tickPipeline.advance(0.1);

    approx(vaso.volumeAtual, 980, 1e-6, 'Vaso trava no piso de gas');
    approx(dreno.vazaoRecebidaLps, 10, 1e-6, 'A outra fonte continua no teto de 10 L/s');
    assert.ok(engine.globalHydraulicSolver.getMetrics().lastStatusPasses < 12, 'Estados ativos convergem antes do limite de passes');
});

test('vaso travado destrava quando a alimentacao cai e a saida abre, sem perder massa', () => {
    const { engine, vaso } = montarVasoTravado(0);
    const fonte = engine.componentes.find((c) => c instanceof FonteLogica);
    const valvula = engine.componentes.find((c) => c instanceof ValvulaLogica);
    fonte.pressaoFonteBar = 40;
    valvula.setAbertura(100);
    valvula.aberturaEfetiva = 100;

    const volumeInicialL = vaso.volumeAtual;
    let balancoL = 0;
    for (let i = 0; i < 600; i += 1) {
        engine.tickPipeline.advance(0.1);
        balancoL += (vaso.lastQin - vaso.lastQout) * 0.1;
    }

    assert.ok(vaso.volumeAtual < volumeInicialL - 1, `O vaso esvazia: ${vaso.volumeAtual}`);
    approx(volumeInicialL + balancoL - vaso.volumeAtual, 0, 1e-6, 'Balanco de massa fecha ao destravar');
});

test('tanque aberto continua transbordando pelo ladrao, sem o teto de entrada do vaso fechado', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-ladrao', 'F', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const tanque = new TanqueLogico('T-ladrao', 'T', 200, 0);
    fonte.pressaoFonteBar = 2;
    fonte.vazaoMaxima = 5;
    tanque.tipoTanque = 'atmosferico';
    tanque.capacidadeMaxima = 1000;
    tanque.volumeAtual = 999;
    [fonte, tanque].forEach((c) => engine.add(c));
    conectar(engine, fonte, tanque, TUBO_DESPREZIVEL);

    for (let i = 0; i < 20; i += 1) engine.tickPipeline.advance(0.1);

    assert.equal(tanque.getVolumeMaximoLiquidoL(), null, 'Tanque aberto nao tem limite de volume do colchao');
    approx(tanque.lastQin, 5, 1e-6, 'A fonte continua entrando');
    approx(tanque.vazaoTransbordoLps, 5, 1e-6, 'O excedente sai pelo ladrao e e contabilizado');
});

test('coluna de liquido do tanque pode ser desligada: bocais e fundo passam a ver so o gas', () => {
    const vaso = new TanqueLogico('T-coluna', 'T-coluna', 0, 0);
    const fluido = vaso.getFluidoConteudo();
    vaso.capacidadeMaxima = 1000;
    vaso.volumeAtual = 600;
    const gasBar = vaso.getPressaoGasBar(fluido);
    const colunaBar = (fluido.densidade * 9.80665 * 0.6 * vaso.alturaUtilMetros) / 1e5;

    approx(vaso.getPressaoBocalSaidaBar(fluido, false) - gasBar, colunaBar, 1e-3, 'Saida com coluna = gas + rho g h');
    approx(vaso.getPressaoGasBar(fluido) + vaso.getPressaoHidrostaticaBar(fluido) - gasBar, colunaBar, 1e-3, 'Fundo com coluna');

    vaso.considerarColunaLiquido = false;
    approx(vaso.getPressaoBocalSaidaBar(fluido, false), gasBar, 1e-12, 'Saida sem coluna = gas');
    approx(vaso.getPressaoBocalEntradaBar(fluido, true), gasBar, 1e-12, 'Entrada sem coluna = gas, mesmo com altura relativa');
    approx(vaso.getPressaoHidrostaticaBar(fluido), 0, 1e-12, 'Fundo sem coluna');
});

test('tanque ideal (sem coluna nem perdas nos bocais) e passante como o vaso do DWSIM estacionario', async () => {
    const arquivo = path.resolve('Testes/plantas dwsim/entradaBombaTanqueValvulaSPsaidacompipes.dwxmz');
    const buffer = fs.readFileSync(arquivo);
    const xml = await readDwsimFile({
        arrayBuffer: async () => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
    });
    const engine = new SistemaSimulacao();
    restoreFlowchartDocument(engine, translateDwsimToWorkspace(parseDwsimXml(xml)).workspace);
    const porTag = (tag) => engine.componentes.find((c) => c.tag === tag);
    const tanque = porTag('TANK-1');
    // O importador já entrega o vaso fechado passante (padrão); o tipo é fixado aqui para o teste não
    // depender do padrão do importador.
    tanque.tipoTanque = 'fechado';
    // Sem o PID, a válvula fica nos 50% gravados, como no DWSIM estacionário.
    tanque.setSetpointAtivo(false);
    tanque.considerarColunaLiquido = false;
    tanque.considerarPerdasBocais = false;

    engine.isRunning = true;
    for (let t = 0; t < 1800 && !engine.getSteadyStateStatus()?.steady; t += 0.1) engine.tickPipeline.advance(0.1);
    assert.equal(engine.getSteadyStateStatus()?.steady, true, 'Atinge o regime permanente');

    // DWSIM: P entrada = P saída = 4,3096 bar manométrica no tanque; descarga da bomba a 4,3135 bar manométrica.
    approx(tanque.pressaoEntradaAtualBar, tanque.pressaoSaidaAtualBar, 1e-6, 'Tanque passante: P entrada = P saida');
    approx(tanque.pressaoSaidaAtualBar, 4.3096, 0.02, 'P do tanque igual a do DWSIM');
    approx(porTag('PUMP-1').pressaoDescargaAtualBar, 4.3135, 0.02, 'Descarga da bomba igual a do DWSIM');
    approx(tanque.lastQin, tanque.lastQout, 1e-3, 'Entrada = saida no regime permanente');
    approx(porTag('10').getPressaoSaidaBar(), porTag('10').pressaoFonteBar, 1e-6, 'A fonte segura a pressao gravada (sem teto de vazao)');
});

// Bernoulli com atrito feito à mão, independente do solver: Colebrook (não o Swamee-Jain do código)
// e g = 9,80665. A altura relativa converte 80 px do desenho em 1 m; y cresce para baixo.
const G_PADRAO = 9.80665;
const CANO_BERNOULLI = Object.freeze({ diameterM: 0.05, roughnessMm: 0.045, comprimentoM: 5, perdaLocalK: 0 });

function fatorAtritoColebrook(reynolds, rugosidadeRelativa) {
    let f = 0.02;
    for (let i = 0; i < 50; i += 1) {
        f = (-2 * Math.log10((rugosidadeRelativa / 3.7) + (2.51 / (reynolds * Math.sqrt(f))))) ** -2;
    }
    return f;
}

// Resolve ΔP_motriz = Σ perdas(Q) por bisseção; perdasPa(qM3s, f) devolve a soma das perdas em Pa.
function vazaoBernoulliLps(motrizPa, perdasPa, fluido, cano = CANO_BERNOULLI) {
    if (motrizPa <= 0) return 0;
    const area = (Math.PI * cano.diameterM ** 2) / 4;
    let baixo = 0;
    let alto = 1;
    assert.ok(perdasPa(alto, 0.008) > motrizPa, 'Bissecao: 1 m3/s precisa ser vazao demais');
    for (let i = 0; i < 100; i += 1) {
        const q = (baixo + alto) / 2;
        const reynolds = (fluido.densidade * (q / area) * cano.diameterM) / fluido.viscosidadeDinamicaPaS;
        const f = fatorAtritoColebrook(reynolds, (cano.roughnessMm / 1000) / cano.diameterM);
        if (perdasPa(q, f) < motrizPa) baixo = q;
        else alto = q;
    }
    return baixo * 1000;
}

function criarEngineAlturaRelativa() {
    const engine = createEngine();
    engine.usarAlturaRelativa = true;
    return engine;
}

test('Bernoulli com atrito no cano inclinado: descida, subida e cano sem vazao batem com a conta a mao', () => {
    // Fonte em (0, 0) e dreno em (240, dy): Δz = dy/80 e L = √(240² + dy²)/80.
    // Descarga livre (K = 0 no dreno): P_fonte + ρgΔz = f·(L/D)·ρv²/2.
    // No 4º caso entram K local e outro comprimento no cano (L = max(comprimento digitado, |Δz|))
    // e K no bocal do dreno, aplicado na área do bocal (Ø 0,08 m), não na do cano.
    const casos = [
        { nome: 'descida de 2 m', pressaoBar: 0.3, dyPx: 160 },
        { nome: 'subida de 2 m', pressaoBar: 0.5, dyPx: -160 },
        { nome: 'subida maior que a pressao da fonte', pressaoBar: 0.1, dyPx: -160 },
        { nome: 'descida com K local, comprimento de 10 m e K no dreno', pressaoBar: 0.3, dyPx: 160, perdaLocalK: 2, comprimentoM: 10, kDreno: 1 },
        { nome: 'K no dreno com a geometria do bocal (Ø 0,08 m)', pressaoBar: 0.3, dyPx: 160, kDreno: 1, geometriaBocal: true }
    ];

    casos.forEach(({ nome, pressaoBar, dyPx, perdaLocalK = 0, comprimentoM = CANO_BERNOULLI.comprimentoM, kDreno = 0, geometriaBocal = false }) => {
        const engine = criarEngineAlturaRelativa();
        const fonte = new FonteLogica(`F-bern-${nome}`, 'F', 0, 0);
        fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
        const dreno = new DrenoLogico(`D-bern-${nome}`, 'D', 240, dyPx);
        fonte.pressaoFonteBar = pressaoBar;
        fonte.vazaoMaxima = 500;
        dreno.perdaEntradaK = kDreno;
        dreno.diametroConexaoM = 0.08;
        dreno.usarGeometriaBocal = geometriaBocal;
        [fonte, dreno].forEach((c) => engine.add(c));
        const cano = conectar(engine, fonte, dreno, { ...CANO_BERNOULLI, perdaLocalK, comprimentoM });

        for (let i = 0; i < 600; i += 1) engine.tickPipeline.advance(0.1);

        const fluido = engine.fluidoOperante;
        const deltaZ = dyPx / 80;
        // Com altura relativa, o cano tem ao menos o desnível; o dx de 240 px é só layout.
        const comprimentoHidraulicoM = Math.max(comprimentoM, Math.abs(dyPx) / 80);
        const area = (Math.PI * CANO_BERNOULLI.diameterM ** 2) / 4;
        // Padrão (DWSIM): K do dreno na velocidade do cano. Com a geometria do bocal: K na velocidade
        // do bocal + expansão de Borda-Carnot do cano Ø 0,05 para o bocal Ø 0,08, (1 − A_cano/A_bocal)²·v_cano².
        const areaDreno = (Math.PI * 0.08 ** 2) / 4;
        const termoDreno = (q) => (geometriaBocal
            ? (kDreno * ((q / areaDreno) ** 2)) + (((1 - (area / areaDreno)) ** 2) * ((q / area) ** 2))
            : kDreno * ((q / area) ** 2));
        const esperadoLps = vazaoBernoulliLps(
            (pressaoBar * 1e5) + (fluido.densidade * G_PADRAO * deltaZ),
            (q, f) => (fluido.densidade / 2) * (
                ((perdaLocalK + (f * (comprimentoHidraulicoM / CANO_BERNOULLI.diameterM))) * ((q / area) ** 2))
                + termoDreno(q)
            ),
            fluido
        );
        const estado = engine.getConnectionState(cano);

        approx(estado.headGainM, deltaZ, 1e-9, `${nome}: desnivel lido do desenho`);
        approx(estado.lengthM, comprimentoHidraulicoM, 1e-9, `${nome}: comprimento do cano (ou o desnivel, se maior)`);
        if (esperadoLps === 0) {
            assert.equal(estado.flowLps, 0, `${nome}: a fonte nao vence a coluna e o cano fica parado`);
        } else {
            approx(estado.flowLps, esperadoLps, 0.01 * esperadoLps, `${nome}: vazao de Bernoulli com atrito`);
        }
    });
});

test('referencia das perdas no bocal: cano por padrao, bocal + transicao com a geometria ligada', () => {
    const areaDe = (d) => (Math.PI * d ** 2) / 4;
    const bocal = (diametroM, usarGeometriaBocal) => ({ usarGeometriaBocal, getAreaConexaoM2: () => areaDe(diametroM) });
    const cano = areaDe(0.05);

    // Padrão (DWSIM): o K vai inteiro para a velocidade do cano, qualquer que seja o bocal.
    assert.deepEqual(referenciaPerdaBocal(bocal(0.08, false), 1.5, cano, 'saida'), { areaM2: cano, lossCoeff: 1.5 });

    // Bocal do mesmo diâmetro do cano: sem transição, igual ao padrão.
    const igual = referenciaPerdaBocal(bocal(0.05, true), 1.5, cano, 'saida', { kEnergiaCinetica: 1 });
    approx(igual.areaM2, cano, 1e-15, 'Bocal = cano: mesma area');
    approx(igual.lossCoeff, 1.5, 1e-12, 'Bocal = cano: mesmo K');

    // Entrada do tanque (K = 1 do jato), cano Ø 0,05 → bocal Ø 0,08: expansão (1 − A_c/A_b)² em v_cano,
    // convertida para v_bocal por (A_b/A_c)².
    const r = cano / areaDe(0.08);
    const entrada = referenciaPerdaBocal(bocal(0.08, true), 1, cano, 'entrada');
    approx(entrada.lossCoeff, 1 + (((1 - r) ** 2) / (r ** 2)), 1e-12, 'Entrada: K do jato + Borda-Carnot');

    // Entrada num bocal menor (Ø 0,05 ← cano Ø 0,08): contração 0,5·(1 − A_b/A_c) já em v_bocal.
    const contracao = referenciaPerdaBocal(bocal(0.05, true), 0, areaDe(0.08), 'entrada');
    approx(contracao.lossCoeff, 0.5 * (1 - r), 1e-12, 'Entrada: contracao');

    // Saída do tanque, bocal Ø 0,05 → cano Ø 0,08: (1/Cd² − 1) + carga cinética do cano (A_b/A_c)² + Borda-Carnot.
    const kCd = 1 / (0.82 ** 2);
    const saida = referenciaPerdaBocal(bocal(0.05, true), kCd, areaDe(0.08), 'saida', { kEnergiaCinetica: 1 });
    approx(saida.lossCoeff, (kCd - 1) + (r ** 2) + ((1 - r) ** 2), 1e-12, 'Saida: energia cinetica cobrada uma vez');
});

test('Bernoulli sem vazao: valvula fechada 2 m abaixo da fonte ve P_fonte + rho g dz', () => {
    const engine = criarEngineAlturaRelativa();
    const fonte = new FonteLogica('F-bern-est', 'F', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const valvula = criarValvula('V-bern-est', 100);
    const dreno = new DrenoLogico('D-bern-est', 'D', 480, 160);
    valvula.x = 240;
    valvula.y = 160;
    valvula.setAbertura(0);
    valvula.aberturaEfetiva = 0;
    fonte.pressaoFonteBar = 0.3;
    fonte.vazaoMaxima = 500;
    [fonte, valvula, dreno].forEach((c) => engine.add(c));
    const descida = conectar(engine, fonte, valvula, CANO_BERNOULLI);
    conectar(engine, valvula, dreno, CANO_BERNOULLI);

    for (let i = 0; i < 50; i += 1) engine.tickPipeline.advance(0.1);

    const esperadoBar = 0.3 + ((engine.fluidoOperante.densidade * G_PADRAO * 2) / 1e5);
    const estado = engine.getConnectionState(descida);
    assert.equal(estado.flowLps, 0, 'Valvula fechada nao deixa passar vazao');
    approx(estado.outletPressureBar, esperadoBar, 1e-3 * esperadoBar, 'Hidrostatica: P = P_fonte + rho g dz');
});

test('Torricelli com atrito: tanque aberto com nivel fixo drenando por cano 2,1 m abaixo do bocal', () => {
    // Bocal de saída a 0,1 m do fundo e dreno 2 m abaixo do fundo: Δz do cano = 2,1 m.
    // Perdas: bocal 1/Cd² + atrito no cano; descarga livre no dreno.
    // Padrão (DWSIM): 1/Cd² na velocidade do cano. Com a geometria do bocal (Ø 0,08 m → cano Ø 0,05 m):
    // (1/Cd² − 1)·v_bocal² + v_cano² + contração 0,5·(1 − A_cano/A_bocal)·v_cano².
    // Com a coluna desligada, só o ρgΔz do cano empurra o líquido.
    [[true, false], [false, false], [true, true], [false, true]].forEach(([considerarColuna, geometriaBocal]) => {
        const engine = criarEngineAlturaRelativa();
        const tanque = new TanqueLogico(`T-torr-atr-${considerarColuna}-${geometriaBocal}`, 'T', 0, 0);
        const dreno = new DrenoLogico(`D-torr-atr-${considerarColuna}-${geometriaBocal}`, 'D', 240, 160);
        tanque.tipoTanque = 'atmosferico';
        tanque.capacidadeMaxima = 1000;
        tanque.alturaUtilMetros = 2.4;
        tanque.alturaBocalSaidaM = 0.1;
        tanque.coeficienteSaida = 0.82;
        tanque.considerarPerdasBocais = true;
        tanque.diametroConexaoM = 0.08;
        tanque.usarGeometriaBocal = geometriaBocal;
        tanque.considerarColunaLiquido = considerarColuna;
        dreno.perdaEntradaK = 0;
        [tanque, dreno].forEach((c) => engine.add(c));
        const cano = conectar(engine, tanque, dreno, CANO_BERNOULLI);

        for (let i = 0; i < 600; i += 1) {
            tanque.volumeAtual = 600;
            engine.tickPipeline.advance(0.1);
        }

        const fluido = engine.fluidoOperante;
        const nivelM = 0.6 * 2.4;
        const deltaZ = (160 + (0.1 * 80)) / 80;
        const comprimentoM = Math.max(CANO_BERNOULLI.comprimentoM, 168 / 80); // o dx de 240 px é layout
        const areaCano = (Math.PI * CANO_BERNOULLI.diameterM ** 2) / 4;
        const areaBocal = (Math.PI * 0.08 ** 2) / 4;
        const cargaM = (considerarColuna ? nivelM - 0.1 : 0) + deltaZ;
        const termoBocal = (q) => (geometriaBocal
            ? ((((1 / (0.82 ** 2)) - 1) * ((q / areaBocal) ** 2))
                + ((1 + (0.5 * (1 - (areaCano / areaBocal)))) * ((q / areaCano) ** 2)))
            : ((q / areaCano) ** 2) / (0.82 ** 2));
        const esperadoLps = vazaoBernoulliLps(
            fluido.densidade * G_PADRAO * cargaM,
            (q, f) => (fluido.densidade / 2) * (
                termoBocal(q)
                + (f * (comprimentoM / CANO_BERNOULLI.diameterM) * ((q / areaCano) ** 2))
            ),
            fluido
        );
        const rotulo = `${considerarColuna ? 'com' : 'sem'} coluna, ${geometriaBocal ? 'com' : 'sem'} geometria do bocal`;

        approx(engine.getConnectionState(cano).headGainM, deltaZ, 1e-9, `${rotulo}: desnivel bocal -> dreno`);
        approx(engine.getConnectionState(cano).flowLps, esperadoLps, 0.01 * esperadoLps, `${rotulo}: vazao de Torricelli com atrito`);
    });
});

test('tanque fechado transmite pressao do colchao de gas aos bocais e ao diagnostico de setpoint', () => {
    const engine = createEngine();
    engine.setUsarTanqueReal(true); // colchão de gás: toggle "Tanque real" ligado
    const fonte = new FonteLogica('F-vaso-sp', 'F-vaso-sp', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const vaso = new TanqueLogico('T-vaso-sp', 'T-vaso-sp', 0, 0);
    const valvulaSaida = criarValvula('V-vaso-out', 80);
    const dreno = new DrenoLogico('D-vaso-sp', 'D-vaso-sp', 0, 0);

    fonte.pressaoFonteBar = 3.0;
    fonte.vazaoMaxima = 20;
    vaso.tipoTanque = 'fechado';
    vaso.pressaoPreCargaBar = 1.0;
    vaso.capacidadeMaxima = 1000;
    vaso.volumeAtual = 500;
    vaso.setpoint = 50;
    [fonte, vaso, valvulaSaida, dreno].forEach((c) => engine.add(c));
    conectar(engine, fonte, vaso, TUBO_DESPREZIVEL);
    conectar(engine, vaso, valvulaSaida, TUBO_DESPREZIVEL);
    conectar(engine, valvulaSaida, dreno, TUBO_DESPREZIVEL);

    passo(engine, 0.1);

    const fluido = vaso.getFluidoConteudo();
    const pressaoGasEsperadaBar = ((1.0 + fluido.pressaoAtmosfericaBar) * 2) - fluido.pressaoAtmosfericaBar;
    approx(vaso.getPressaoGasBar(fluido), pressaoGasEsperadaBar, 0.05, 'Pressao do colchao de gas a 50% de nivel');
    assert.ok(
        vaso.pressaoSaidaAtualBar > pressaoGasEsperadaBar,
        `Bocal de saida soma colchao de gas e coluna hidrostatica: ${vaso.pressaoSaidaAtualBar} > ${pressaoGasEsperadaBar}`
    );

    const resumoSp = vaso.getResumoAjustePressaoSetpoint(fluido, false);
    approx(
        resumoSp.pressaoSaidaSetpointBar,
        vaso.getPressaoBocalSaidaParaNivelBar(fluido, 0.5, false),
        1e-9,
        'Resumo do setpoint no vaso fechado considera a pressao do gas na saida'
    );
    approx(
        resumoSp.pressaoBaseEntradaSetpointBar,
        vaso.getPressaoBocalEntradaParaNivelBar(fluido, 0.5, false),
        1e-9,
        'Resumo do setpoint no vaso fechado considera a contrapressao do gas na entrada'
    );
    assert.equal(vaso.vazaoTransbordoLps, 0, 'Vaso fechado nao gera vazao de transbordo atmosferico');
});

test('reproduz o modelo de referencia do DWSIM dinamico: alimentacao, valvula Kv, tanque atmosferico, valvula Kv', () => {
    const pressaoAlimentacaoBar = 1.0;
    const cvEntrada = 40;
    const cvSaida = 100;
    const capacidadeL = 2000;
    const alturaM = 2.0;
    const volumeInicialL = 200;
    const dt = 0.1;
    const amostrasS = [60, 120, 240, 360, 480, 600];

    // Modelo de referência (equações do DWSIM dinâmico).
    const areaTanqueM2 = (capacidadeL / 1000) / alturaM;
    let volumeRefM3 = volumeInicialL / 1000;
    const referencia = new Map();
    for (let passoAtual = 1; passoAtual <= 6000; passoAtual += 1) {
        const nivelM = volumeRefM3 / areaTanqueM2;
        const pressaoTanqueBar = (RHO_AGUA * 9.8 * nivelM) / 1e5;
        const entradaLps = vazaoKvDwsimLps(cvToKv(cvEntrada), pressaoAlimentacaoBar);
        const saidaLps = vazaoKvDwsimLps(cvToKv(cvSaida), pressaoTanqueBar);
        volumeRefM3 += ((entradaLps - saidaLps) / 1000) * dt;
        const tempoS = Math.round(passoAtual * dt * 10) / 10;
        if (amostrasS.includes(tempoS)) referencia.set(tempoS, { nivelM: volumeRefM3 / areaTanqueM2, saidaLps });
    }

    // Mesmo fluxograma no GAAP, com tubos e bocal de perda desprezível (o DWSIM dinâmico não modela tubos).
    const engine = createEngine();
    const fonte = new FonteLogica('F-ref', 'Feed', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const valvulaEntrada = criarValvula('V-01', cvEntrada);
    const tanque = new TanqueLogico('T-ref', 'Tank', 0, 0);
    tanque.tipoTanque = 'atmosferico';
    const valvulaSaida = criarValvula('V-02', cvSaida);
    const produto = new DrenoLogico('D-ref', 'Product', 0, 0);
    fonte.pressaoFonteBar = pressaoAlimentacaoBar;
    fonte.vazaoMaxima = 500;
    tanque.capacidadeMaxima = capacidadeL;
    tanque.alturaUtilMetros = alturaM;
    tanque.volumeAtual = volumeInicialL;
    tanque.coeficienteSaida = 1;
    tanque.diametroConexaoM = 0.3;
    [fonte, valvulaEntrada, tanque, valvulaSaida, produto].forEach((c) => engine.add(c));
    conectar(engine, fonte, valvulaEntrada, TUBO_DESPREZIVEL);
    conectar(engine, valvulaEntrada, tanque, TUBO_DESPREZIVEL);
    conectar(engine, tanque, valvulaSaida, TUBO_DESPREZIVEL);
    conectar(engine, valvulaSaida, produto, TUBO_DESPREZIVEL);

    for (let passoAtual = 1; passoAtual <= 6000; passoAtual += 1) {
        passo(engine, dt);
        const tempoS = Math.round(passoAtual * dt * 10) / 10;
        if (!amostrasS.includes(tempoS)) continue;
        const esperado = referencia.get(tempoS);
        approx(tanque.getAlturaLiquidoM(), esperado.nivelM, 0.01 * esperado.nivelM, `Nivel em t=${tempoS}s`);
        approx(tanque.lastQout, esperado.saidaLps, 0.01 * esperado.saidaLps, `Vazao de saida em t=${tempoS}s`);
    }

    // Regime analítico das duas equações de Kv: (Kv1/Kv2)²·ΔP_alim = ρ·g·h.
    const nivelRegimeM = (((cvEntrada / cvSaida) ** 2) * pressaoAlimentacaoBar * 1e5) / (RHO_AGUA * 9.8);
    simular(engine, 12000, dt);
    approx(tanque.getAlturaLiquidoM(), nivelRegimeM, 0.01 * nivelRegimeM, 'Nivel de regime');
});

function montarTrocadorUtilidade({ volumeInternoL = 2, vazaoLps = 1 } = {}) {
    const engine = createEngine();
    const fonte = new FonteLogica('F-hx', 'F-hx', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const trocador = new TrocadorCalorLogico('HX-lag', 'HX-lag', 0, 0);
    const dreno = new DrenoLogico('D-hx', 'D-hx', 0, 0);
    fonte.pressaoFonteBar = 2.0;
    fonte.vazaoMaxima = vazaoLps;
    trocador.temperaturaServicoC = 80;
    trocador.uaWPorK = 4000;
    trocador.setVolumeInterno(volumeInternoL);
    [fonte, trocador, dreno].forEach((c) => engine.add(c));
    conectar(engine, fonte, trocador, { ...TUBO_DESPREZIVEL, targetEndpoint: { portId: 'in1', portType: 'in' } });
    const saida = conectar(engine, trocador, dreno, { ...TUBO_DESPREZIVEL, sourceEndpoint: { portId: 'out1', portType: 'out' } });
    return { engine, trocador, saida };
}

test('trocador: saida responde com atraso de 1a ordem tau = V/Q e converge ao e-NTU', () => {
    const dt = 0.1;
    const { engine, trocador, saida } = montarTrocadorUtilidade({ volumeInternoL: 2, vazaoLps: 1 });

    engine.tickPipeline.advance(dt);
    approx(trocador.vazao1Lps, 1, 1e-6, 'Vazao limitada pela fonte');
    // Água com cp(T): o cp é o médio na faixa percorrida (Δh/ΔT), resolvido por ponto fixo.
    const agua25 = createFluidoFromProperties({ temperatura: 25 });
    let alvoC = 25;
    let cpMedio = agua25.calorEspecificoJkgK;
    for (let i = 0; i < 50; i += 1) {
        alvoC = 25 + ((1 - Math.exp(-trocador.uaWPorK / (trocador.vazaoMassaKgS * cpMedio))) * (80 - 25));
        cpMedio = calculateMeanSpecificHeat(agua25, 25, alvoC);
    }
    approx(trocador.temperaturaSaidaAlvoC, alvoC, 1e-6, 'Alvo de regime pelo e-NTU (iteração do cp converge a ~1e-9 relativo)');
    approx(trocador.temperaturaSaidaC, 25, 1e-9, 'Na partida sai o fluido que estava parado no trocador');

    // Integração exata do atraso: a cada passo seguinte o desvio cai por exp(-dt/tau), tau = 2 L / 1 L/s.
    const tauS = trocador.getConstanteTempoTermicaS(1);
    approx(tauS, 2, 1e-6, 'Constante de tempo = tempo de residencia');
    for (let passoAtual = 1; passoAtual <= 20; passoAtual += 1) engine.tickPipeline.advance(dt);
    const fracaoEsperada = 1 - Math.exp(-(20 * dt) / tauS);
    approx((trocador.temperaturaSaidaC - 25) / (alvoC - 25), fracaoEsperada, 1e-6, 'Resposta apos 1 tau (63,2%)');
    approx(engine.getConnectionState(saida).fluid.temperatura, trocador.temperaturaSaidaC, 1e-12, 'Cano a jusante recebe a temperatura que sai do trocador');

    for (let passoAtual = 0; passoAtual < 600; passoAtual += 1) engine.tickPipeline.advance(dt);
    approx(trocador.temperaturaSaidaC, alvoC, 1e-6, 'Regime permanente = e-NTU');
    // Q = m·Δh: com o cp médio da faixa, igual a m·c̄p·ΔT.
    approx(trocador.cargaTermicaW, trocador.vazaoMassaKgS * calculateMeanSpecificHeat(agua25, 25, trocador.temperaturaSaidaC) * (trocador.temperaturaSaidaC - 25), 1e-6 * trocador.cargaTermicaW, 'Em regime Q = m·Δh');
});

test('trocador: volume interno nulo reproduz a resposta instantanea do e-NTU', () => {
    const { engine, trocador } = montarTrocadorUtilidade({ volumeInternoL: 0, vazaoLps: 1 });
    engine.tickPipeline.advance(0.1);
    approx(trocador.temperaturaSaidaC, trocador.temperaturaSaidaAlvoC, 1e-12, 'Sem volume retido nao ha atraso');
    assert.ok(trocador.temperaturaSaidaC > 40, `Saida ja aquecida no primeiro passo: ${trocador.temperaturaSaidaC}`);
});

test('trocador: maior vazao reduz o tempo de residencia e acelera a resposta', () => {
    const lenta = montarTrocadorUtilidade({ volumeInternoL: 5, vazaoLps: 0.5 });
    const rapida = montarTrocadorUtilidade({ volumeInternoL: 5, vazaoLps: 2 });
    for (let passoAtual = 0; passoAtual < 30; passoAtual += 1) {
        lenta.engine.tickPipeline.advance(0.1);
        rapida.engine.tickPipeline.advance(0.1);
    }
    approx(lenta.trocador.getConstanteTempoTermicaS(1), 10, 1e-6, 'tau = 5 L / 0,5 L/s');
    approx(rapida.trocador.getConstanteTempoTermicaS(1), 2.5, 1e-6, 'tau = 5 L / 2 L/s');
    const fracao = ({ trocador }) => (trocador.temperaturaSaidaC - 25) / (trocador.temperaturaSaidaAlvoC - 25);
    assert.ok(fracao(rapida) > fracao(lenta), `Resposta mais rapida com mais vazao: ${fracao(rapida)} vs ${fracao(lenta)}`);
});

test('indicador de regime permanente: so declara regime apos o nivel estabilizar e volta ao transiente com perturbacao', () => {
    const dt = 0.1;
    const engine = createEngine();
    const fonte = new FonteLogica('F-ss', 'Feed', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const valvulaEntrada = criarValvula('V-ss-in', 40);
    const tanque = new TanqueLogico('T-ss', 'Tank', 0, 0);
    tanque.tipoTanque = 'atmosferico';
    const valvulaSaida = criarValvula('V-ss-out', 100);
    const produto = new DrenoLogico('D-ss', 'Product', 0, 0);
    fonte.pressaoFonteBar = 1.0;
    fonte.vazaoMaxima = 500;
    // Tanque de 0,1 m² (tau ~ 2·A·h/Q ~ 34 s): o regime chega em alguns minutos de simulação.
    tanque.capacidadeMaxima = 200;
    tanque.alturaUtilMetros = 2.0;
    tanque.volumeAtual = 20;
    tanque.coeficienteSaida = 1;
    tanque.diametroConexaoM = 0.3;
    [fonte, valvulaEntrada, tanque, valvulaSaida, produto].forEach((c) => engine.add(c));
    conectar(engine, fonte, valvulaEntrada, TUBO_DESPREZIVEL);
    conectar(engine, valvulaEntrada, tanque, TUBO_DESPREZIVEL);
    conectar(engine, tanque, valvulaSaida, TUBO_DESPREZIVEL);
    conectar(engine, valvulaSaida, produto, TUBO_DESPREZIVEL);

    let primeiroRegimeS = null;
    for (let passoAtual = 1; passoAtual <= 20000 && primeiroRegimeS === null; passoAtual += 1) {
        engine.tickPipeline.advance(dt);
        const status = engine.getSteadyStateStatus();
        if (status.steady) {
            assert.ok(Math.abs(tanque.lastQin - tanque.lastQout) <= 1e-3, 'Nao pode declarar regime com o tanque acumulando');
            primeiroRegimeS = engine.elapsedTime;
        }
    }
    assert.ok(primeiroRegimeS !== null, 'O sistema deve atingir regime permanente');
    const status = engine.getSteadyStateStatus();
    approx(primeiroRegimeS - status.steadySinceS, status.holdTimeS, dt + 1e-9, 'Regime confirmado apos a janela de observacao');
    const nivelRegimeM = (((40 / 100) ** 2) * 1e5) / (RHO_AGUA * 9.8);
    approx(tanque.getAlturaLiquidoM(), nivelRegimeM, 0.01 * nivelRegimeM, 'Nivel no momento do regime = nivel analitico');

    valvulaSaida.setAbertura(50);
    valvulaSaida.aberturaEfetiva = 50;
    engine.tickPipeline.advance(dt);
    assert.equal(engine.getSteadyStateStatus().steady, false, 'Perturbacao na valvula devolve o sistema ao transiente');
    assert.equal(engine.getSteadyStateStatus().dominantVariation.kind, 'flow', 'A maior variacao imediata e a vazao');
});

test('indicador de regime permanente acompanha o atraso termico do trocador', () => {
    const dt = 0.1;
    const { engine, trocador } = montarTrocadorUtilidade({ volumeInternoL: 20, vazaoLps: 1 });
    let regimeS = null;
    for (let passoAtual = 1; passoAtual <= 3000 && regimeS === null; passoAtual += 1) {
        engine.tickPipeline.advance(dt);
        if (engine.getSteadyStateStatus().steady) regimeS = engine.elapsedTime;
    }
    assert.ok(regimeS !== null, 'Deve atingir regime');
    // tau = 20 s: dT/dt = desvio/tau só fica abaixo de 1e-3 °C/s após ~tau·ln(dT0/(tau·1e-3)) ≈ 140 s.
    const taxaC = Math.abs(trocador.temperaturaSaidaAlvoC - trocador.temperaturaSaidaC) / 20;
    assert.ok(taxaC <= 1e-3 + 1e-9, `Taxa termica dentro da tolerancia ao declarar regime: ${taxaC} °C/s`);
    assert.ok(regimeS > 120, `Regime so depois do transiente termico: ${regimeS} s`);
});

test('bomba sobe de 0 a 32 m3/h sem zerar na presenca de ramos bloqueados e cavitacao no limite da fonte', () => {
    const engine = createEngine();
    const fonte1 = new FonteLogica('F-b1', 'F-b1', 0, 100);
    fonte1.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const bomba1 = new BombaLogica('P-b1', 'P-b1', 200, 100);
    const fonte2 = new FonteLogica('F-b2', 'F-b2', 0, 200);
    fonte2.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const bomba2 = new BombaLogica('P-b2', 'P-b2', 200, 200);
    const tanque = new TanqueLogico('T-b', 'T-b', 400, 150);
    const valvulaFechada = criarValvula('V-fechada', 60);
    valvulaFechada.setAbertura(0);
    valvulaFechada.aberturaEfetiva = 0;
    const dreno = new DrenoLogico('D-b', 'D-b', 800, 150);

    [fonte1, bomba1, fonte2, bomba2, tanque, valvulaFechada, dreno].forEach((c) => engine.add(c));
    conectar(engine, fonte1, bomba1);
    conectar(engine, bomba1, tanque);
    conectar(engine, fonte2, bomba2);
    conectar(engine, bomba2, tanque);
    conectar(engine, tanque, valvulaFechada);
    conectar(engine, valvulaFechada, dreno);
    bomba1.setAcionamento(100);
    bomba2.setAcionamento(100);

    const dt = 0.016;
    let vazaoAnteriorM3h = 0;
    let atingiu32M3h = false;

    for (let i = 1; i <= 300; i += 1) {
        engine.tickPipeline.advance(dt);
        const vazaoM3h = bomba1.fluxoReal * 3.6;
        assert.ok(Number.isFinite(vazaoM3h), `Vazao finita no passo ${i}`);
        assert.ok(
            vazaoM3h >= vazaoAnteriorM3h - 1e-3,
            `Bomba nao pode cair abruptamente no passo ${i}: ${vazaoAnteriorM3h.toFixed(2)} -> ${vazaoM3h.toFixed(2)} m3/h`
        );
        if (Math.abs(vazaoM3h - 32) <= 0.05) atingiu32M3h = true;
        if (atingiu32M3h) {
            approx(vazaoM3h, 32, 0.05, `Bomba sustenta 32 m3/h no passo ${i}`);
        }
        vazaoAnteriorM3h = vazaoM3h;
    }

    assert.ok(atingiu32M3h, 'Bomba deve atingir 32 m3/h e permanecer estavel');
});

test('bomba succionando de tanque alimentado a 32 m3/h estabiliza em 32 m3/h sem zerar com altura relativa e jitter de dt', () => {
    const engine = createEngine();
    engine.usarAlturaRelativa = true;
    const fonte = new FonteLogica('F-tq-b', 'F-tq-b', 0, 100);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const tanque = new TanqueLogico('T-tq-b', 'T-tq-b', 200, 100);
    const bomba = new BombaLogica('P-tq-b', 'P-tq-b', 400, 100);
    const dreno = new DrenoLogico('D-tq-b', 'D-tq-b', 600, 100);

    [fonte, tanque, bomba, dreno].forEach((c) => engine.add(c));
    conectar(engine, fonte, tanque);
    conectar(engine, tanque, bomba);
    conectar(engine, bomba, dreno);
    bomba.setAcionamento(100);

    let iniciouBombeamento = false;
    for (let i = 1; i <= 900; i += 1) {
        const dt = 0.016 + (0.002 * Math.sin(i));
        engine.tickPipeline.advance(dt);
        const vazaoM3h = bomba.fluxoReal * 3.6;
        if (vazaoM3h > 1) iniciouBombeamento = true;
        if (iniciouBombeamento) {
            assert.ok(
                vazaoM3h > 0.5,
                `Bomba nao pode zerar apos iniciar bombeamento (passo ${i}: ${vazaoM3h.toFixed(2)} m3/h)`
            );
        }
    }

    approx(bomba.fluxoReal * 3.6, 32, 0.05, 'Bomba estabiliza na vazao de entrada do tanque (32 m3/h)');
});

// Fonte → bomba (qMax 45 L/s, 5 bar) → válvula Cv 400 → dreno, com canos desprezíveis.
function montarBombaValvula(pressaoFonteBar) {
    const engine = createEngine();
    const fonte = new FonteLogica('F-qmax', 'F-qmax', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const bomba = new BombaLogica('P-qmax', 'P-qmax', 0, 0);
    const valvula = criarValvula('V-qmax', 400);
    const dreno = new DrenoLogico('D-qmax', 'D-qmax', 0, 0);
    fonte.pressaoFonteBar = pressaoFonteBar;
    fonte.vazaoMaxima = 1000;
    bomba.vazaoNominal = 45;
    bomba.pressaoMaxima = 5;
    bomba.grauAcionamento = 100;
    bomba.acionamentoEfetivo = 100;
    [fonte, bomba, valvula, dreno].forEach((c) => engine.add(c));
    conectar(engine, fonte, bomba, TUBO_DESPREZIVEL);
    conectar(engine, bomba, valvula, TUBO_DESPREZIVEL);
    conectar(engine, valvula, dreno, TUBO_DESPREZIVEL);
    return { engine, fonte, bomba, valvula, dreno };
}

test('bomba acima do qMax dissipa pela parabola estendida em vez de virar um cano sem perda', () => {
    const { engine, bomba } = montarBombaValvula(10);
    simular(engine, 30);

    // 10 + 5·(1 − (Q/45)²) = ΔP_valvula(Q): a fonte empurra além do fim da curva.
    const kv = cvToKv(400);
    const desbalanco = (q) => 10 + (5 * (1 - ((q / 45) ** 2))) - ((((3.6 * q) / kv) ** 2) * (RHO_AGUA / 999.016));
    let baixo = 0;
    let alto = 500;
    for (let i = 0; i < 80; i += 1) {
        const meio = (baixo + alto) / 2;
        if (desbalanco(meio) > 0) baixo = meio;
        else alto = meio;
    }
    assert.ok(baixo > 45, `A referencia tem de estar acima do qMax: ${baixo}`);
    approx(bomba.fluxoReal, baixo, 0.005 * baixo, 'Vazao com a curva estendida');
    assert.ok(bomba.cargaGeradaBar < 0, `Acima do qMax a carga e negativa: ${bomba.cargaGeradaBar}`);
    const codigos = engine.globalHydraulicSolver.getMetrics().lastDiagnostics.map((d) => d.code);
    assert.ok(codigos.includes('pump_beyond_curve'), `Aviso de fora da curva: ${codigos}`);
});

test('bomba em modo ΔP fixo (DWSIM fora do Curves): ΔP e η constantes, sem fim de curva nem aviso', () => {
    const { engine, bomba } = montarBombaValvula(10);
    bomba.modoCurva = 'dpFixo';
    bomba.pressaoMaxima = 3;
    bomba.eficienciaHidraulica = 0.7;
    simular(engine, 30);

    // 10 + 3 = ΔP_valvula(Q): bem acima dos 45 L/s da faixa do gráfico, que não limita o ΔP fixo.
    const kv = cvToKv(400);
    const qEsperado = (kv / 3.6) * Math.sqrt(13 * (999.016 / RHO_AGUA));
    assert.ok(qEsperado > 45, `A referência tem de passar da faixa do gráfico: ${qEsperado}`);
    approx(bomba.fluxoReal, qEsperado, 0.005 * qEsperado, 'Vazão com ΔP fixo');
    approx(bomba.cargaGeradaBar, 3, 1e-6, 'ΔP gerado independe da vazão');
    approx(bomba.eficienciaAtual, 0.7, 1e-12, 'η constante');
    approx(bomba.getCurvaPressaoBar(0, 1), 3, 1e-12, 'ΔP em vazão zero');
    approx(bomba.getCurvaPressaoBar(500, 1), 3, 1e-12, 'ΔP em vazão enorme');
    approx(bomba.getCurvaEficiencia(1, 1), bomba.getCurvaEficiencia(400, 1), 1e-12, 'η em qualquer vazão');
    // ΔP fixo é em pressão (Pa), não em carga: não escala com a densidade do fluido.
    approx(bomba.getCurvaPressaoBar(10, 1, 1500), 3, 1e-12, 'sem fator de densidade');
    const codigos = engine.globalHydraulicSolver.getMetrics().lastDiagnostics.map((d) => d.code);
    assert.ok(!codigos.includes('pump_beyond_curve'), `Sem aviso de fora da curva: ${codigos}`);
});

test('bomba em modo curva continua com parábola e η variável (padrão)', () => {
    const bomba = new BombaLogica('P-curva', 'P', 0, 0);
    bomba.pressaoMaxima = 5;
    bomba.vazaoNominal = 45;
    assert.equal(bomba.modoCurva, 'curva');
    assert.ok(bomba.getCurvaPressaoBar(45, 1) < 1e-9, 'fim da curva');
    assert.ok(bomba.getCurvaEficiencia(1, 1) < bomba.getCurvaEficiencia(45 * 0.72, 1), 'η máxima no BEP');
    bomba.modoCurva = 'valor-invalido';
    assert.ok(bomba.getCurvaPressaoBar(45, 1) < 1e-9, 'valor desconhecido cai na curva');
});

test('estados ativos sem estabilizar: o ultimo passe resolve a rede e devolve vazoes consistentes', () => {
    const { engine, bomba, valvula } = montarBombaValvula(0.5);
    simular(engine, 10);
    const solver = engine.globalHydraulicSolver;
    const original = solver.updateStatuses.bind(solver);
    // Força o pior caso: a cada passe a retenção da válvula alterna, e nunca estabiliza.
    solver.updateStatuses = (network, flows, pressures, nodeState) => {
        original(network, flows, pressures, nodeState);
        const link = network.links.find((l) => l.component === valvula);
        link.open = !link.open;
        flows[link.index] = link.open ? solver.initialFlowGuess(link) : 0;
        return true;
    };
    passo(engine);

    const metricas = solver.getMetrics();
    assert.ok(metricas.lastDiagnostics.some((d) => d.code === 'global_status_not_settled'), 'Aviso de estados sem estabilizar');
    // Ramo em série: bomba e válvula têm de carregar a mesma vazão (a massa fecha em cada nó).
    approx(bomba.fluxoReal, valvula.fluxoReal, 1e-6, 'Vazao da bomba = vazao da valvula');
});

test('caches do solver global: componente apagado nao deixa estado antigo e clear zera o ponto de partida', () => {
    const { engine, bomba } = montarBombaValvula(0.5);
    simular(engine, 5);
    const solver = engine.globalHydraulicSolver;
    assert.ok(solver.previousComponentLinkFlows.has(`pump:${bomba.id}`));

    engine.removeComponent(bomba);
    simular(engine, 1);
    assert.ok(!solver.previousComponentLinkFlows.has(`pump:${bomba.id}`), 'Vazao da bomba apagada sai do cache');
    assert.ok(![...solver.previousNodePressures.keys()].some((id) => id.startsWith(`${bomba.id}:`)), 'Pressoes da bomba apagada saem do cache');

    engine.clear();
    assert.equal(solver.previousComponentLinkFlows.size, 0);
    assert.equal(solver.previousNodePressures.size, 0);
});

test('pressao manometrica abaixo da atmosfera fica negativa na valvula e no perfil do cano, como no DWSIM', async () => {
    const arquivo = path.resolve('Testes/plantas dwsim/entrada cano valve cano saida.dwxmz');
    const buffer = fs.readFileSync(arquivo);
    const xml = await readDwsimFile({
        arrayBuffer: async () => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
    });
    const engine = new SistemaSimulacao();
    restoreFlowchartDocument(engine, translateDwsimToWorkspace(parseDwsimXml(xml)).workspace);
    engine.isRunning = true;
    for (let i = 0; i < 300; i += 1) engine.tickPipeline.advance(0.1);

    // DWSIM (template atual): na planta da VALVE-1_copy, fonte a -0,513 bar manométrica, tanque passante a
    // -0,5176 e saída da válvula a -0,6525 bar manométrica. (O teste usava a VALVE-1 a -0,6048, mas no
    // template editado a planta dela parte de 0 bar manométrica e a saída fica em -0,0915.)
    const valvula = engine.componentes.find((c) => c.tag === 'VALVE-1_copy');
    approx(valvula.pressaoSaidaAtualBar, -0.6525, 0.005, 'P de saida da valvula');
    approx(valvula.pressaoSaidaAtualBar, valvula.pressaoEntradaAtualBar - valvula.deltaPAtualBar, 1e-9, 'P saida = P entrada - deltaP');

    engine.conexoes.filter((conn) => conn.sourceId === valvula.id || conn.targetId === valvula.id).forEach((conn) => {
        const state = engine.getConnectionState(conn);
        const source = engine.componentes.find((c) => c.id === conn.sourceId);
        const perfil = resolvePipePressureProfile({ state, source });
        assert.ok(perfil.endPressureBar < -0.5, `Fim do cano abaixo da atmosfera: ${perfil.endPressureBar}`);
        approx(perfil.endPressureBar, state.pressureBar, 1e-6, `Perfil do cano ${source.tag} chega na pressao resolvida`);
    });
});

test('trocador em vacuo: pressoes de saida negativas e risco de ebulicao pela pressao absoluta', () => {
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
    conectar(engine, fonte, trocador, { ...TUBO_DESPREZIVEL, targetEndpoint: { portId: 'in1', portType: 'in' } });
    const saida = conectar(engine, trocador, dreno, { ...TUBO_DESPREZIVEL, sourceEndpoint: { portId: 'out1', portType: 'out' } });
    for (let i = 0; i < 50; i += 1) engine.tickPipeline.advance(0.1);

    assert.ok(trocador.vazao1Lps > 0.1, `Escoa da fonte ao dreno: ${trocador.vazao1Lps}`);
    assert.ok(trocador.pressaoSaidaAtualBar < -0.5, `Saida abaixo da atmosfera: ${trocador.pressaoSaidaAtualBar}`);
    approx(trocador.pressaoSaidaAtualBar, engine.getConnectionState(saida).sourcePressureBar, 0.005, 'Saida do trocador = inicio do cano');
    // A ~85 °C a pressão de vapor da água (~0,58 bar abs) passa da pressão absoluta na saída (~0,41 bar):
    // a 0 bar manométrica (pressão cortada) a mesma água não ferveria.
    assert.ok(trocador.temperaturaSaidaC > 80, `Agua quente na saida: ${trocador.temperaturaSaidaC}`);
    assert.equal(trocador.riscoEbulicao1, true, 'Risco de ebulicao na saida em vacuo');
});

test('cp(T) da água × IAPWS-IF97, mistura por entalpia e trocador com balanço fechado', async () => {
    const {
        calculateSensibleEnthalpyJkg, calculateSpecificHeatAtTemp, cloneFluido, mixFluidos
    } = await import('../js/domain/components/Fluido.js');

    // Referência: pacote Python `iapws` (IAPWS-IF97, líquido a 1 atm até 99 °C e logo acima da saturação depois).
    const iapwsCp = [[5, 4204.9], [25, 4181.9], [50, 4179.6], [80, 4195.5], [100, 4216.6], [150, 4310.2], [200, 4493.6], [250, 4862.3]];
    iapwsCp.forEach(([temperaturaC, cp]) => {
        const agua = createFluidoFromProperties({ temperatura: temperaturaC });
        approx(agua.calorEspecificoJkgK, cp, 0.001 * cp, `cp da água a ${temperaturaC} °C`);
    });

    // A entalpia é a primitiva do cp (diferença central).
    const agua = createFluidoFromProperties({ temperatura: 25 });
    [10, 60, 140, 230].forEach((temperaturaC) => {
        const derivada = (calculateSensibleEnthalpyJkg(agua, temperaturaC + 0.01) - calculateSensibleEnthalpyJkg(agua, temperaturaC - 0.01)) / 0.02;
        approx(derivada, calculateSpecificHeatAtTemp(agua, temperaturaC), 1e-6 * derivada, `dh/dT = cp a ${temperaturaC} °C`);
    });

    // Óleo: cp linear de Cragoe (NBS MP 97), cp ∝ 0,403 + 0,00081·t, ancorado na referência.
    const oleo = createFluidoFromProperties({ nome: 'Óleo ISO VG 32', calorEspecificoJkgK: 2000, temperatura: 25 });
    approx(cloneFluido(oleo, { temperatura: 150 }).calorEspecificoJkgK, 2000 * ((0.403 + 0.1215) / (0.403 + 0.02025)), 1e-6, 'cp do óleo a 150 °C');
    // Fluido personalizado segue com cp constante (sem referência validável).
    const outro = createFluidoFromProperties({ nome: 'Fluido X', calorEspecificoJkgK: 2000, temperatura: 25 });
    assert.equal(cloneFluido(outro, { temperatura: 150 }).calorEspecificoJkgK, 2000);

    // Mistura 1:1 em massa de 20 °C e 200 °C: ∫cp dT da IAPWS dá 111,528 °C (cp constante daria 110,0;
    // Σm·cp(T)·T, 113,2). O h da IAPWS a pressões diferentes daria 111,62, porque inclui o trabalho v·ΔP.
    const fria = createFluidoFromProperties({ temperatura: 20 });
    const quente = createFluidoFromProperties({ temperatura: 200 });
    const mistura = mixFluidos([
        { fluido: fria, volumeL: 1000 / fria.densidade },
        { fluido: quente, volumeL: 1000 / quente.densidade }
    ]);
    approx(mistura.temperatura, 111.5283, 0.01, 'T de mistura pelo balanço de entalpia');
    const entalpiaAntes = calculateSensibleEnthalpyJkg(fria, 20) + calculateSensibleEnthalpyJkg(quente, 200);
    const entalpiaDepois = calculateSensibleEnthalpyJkg(fria, mistura.temperatura) + calculateSensibleEnthalpyJkg(quente, mistura.temperatura);
    approx(entalpiaDepois, entalpiaAntes, 1e-9 * entalpiaAntes, 'a mistura conserva a entalpia');

    // Contracorrente água 25 °C × água 200 °C, 1 kg/s cada, UA = 5000 W/K. Referência integrada com o cp
    // local da IAPWS (marcha em 400 passos): saída quente 106,87 °C, fria 121,11 °C, Q = 403,52 kW.
    const trocador = new TrocadorCalorLogico('HX-cp', 'HX-cp', 0, 0);
    trocador.uaWPorK = 5000;
    trocador.efetividadeMaxima = 1;
    trocador.temDuasCorrentesConectadas = () => true;
    const vazaoLps = (fluido) => 1000 / fluido.densidade;
    const frio25 = createFluidoFromProperties({ temperatura: 25 });
    const resultado = trocador.calcularTrocaTermicaGlobal(frio25, vazaoLps(frio25), quente, vazaoLps(quente), 'contracorrente');
    approx(resultado.t2Out, 106.87, 0.2, 'saída quente × referência IAPWS');
    approx(resultado.t1Out, 121.11, 0.2, 'saída fria × referência IAPWS');
    approx(resultado.duty, 403520, 0.005 * 403520, 'carga térmica × referência IAPWS');
    const recebido = calculateSensibleEnthalpyJkg(frio25, resultado.t1Out) - calculateSensibleEnthalpyJkg(frio25, 25);
    const cedido = calculateSensibleEnthalpyJkg(quente, 200) - calculateSensibleEnthalpyJkg(quente, resultado.t2Out);
    approx(recebido, resultado.duty, 1e-6 * resultado.duty, 'Q = m·Δh na corrente fria');
    approx(cedido, resultado.duty, 1e-6 * resultado.duty, 'Q = m·Δh na corrente quente');
});

test('cp(T): bordas da faixa, cp digitado reancorado, mistura água + glicol e corrente ausente no trocador', async () => {
    const {
        calculateSensibleEnthalpyJkg, calculateSpecificHeatAtTemp, cloneFluido, mixFluidos, updateFluidoProperties
    } = await import('../js/domain/components/Fluido.js');
    const agua = createFluidoFromProperties({ temperatura: 25 });

    // Fora de 0–250 °C o cp fica no valor da borda e a entalpia segue linear (derivada contínua).
    assert.equal(calculateSpecificHeatAtTemp(agua, -15), calculateSpecificHeatAtTemp(agua, 0));
    assert.equal(calculateSpecificHeatAtTemp(agua, 300), calculateSpecificHeatAtTemp(agua, 250));
    const inclinacao = (t) => (calculateSensibleEnthalpyJkg(agua, t + 0.01) - calculateSensibleEnthalpyJkg(agua, t - 0.01)) / 0.02;
    approx(inclinacao(250), calculateSpecificHeatAtTemp(agua, 250), 1e-3 * inclinacao(250), 'sem degrau na borda de 250 °C');
    approx(inclinacao(0), calculateSpecificHeatAtTemp(agua, 0), 1e-3 * inclinacao(0), 'sem degrau na borda de 0 °C');

    // cp digitado a 80 °C vira a referência a 80 °C; a 25 °C a correlação parte dele.
    const editada = updateFluidoProperties(cloneFluido(agua, { temperatura: 80 }), { calorEspecificoJkgK: 4000 });
    assert.equal(editada.refCalorEspecificoJkgK, 4000);
    assert.equal(editada.refTemperatura, 80);
    const fria = cloneFluido(editada, { temperatura: 25 });
    approx(fria.calorEspecificoJkgK, 4000 * calculateSpecificHeatAtTemp(agua, 25) / calculateSpecificHeatAtTemp(agua, 80), 1e-9);

    // Água quente + glicol (cp linear da MEGlobal): a entalpia total se conserva.
    const quente = createFluidoFromProperties({ temperatura: 90 });
    const { FLUID_PRESETS } = await import('../js/application/config/FluidPresets.js');
    const glicol = createFluidoFromProperties({ ...FLUID_PRESETS.glicol_30, temperatura: 10 });
    const mistura = mixFluidos([{ fluido: quente, volumeL: 2 }, { fluido: glicol, volumeL: 1 }]);
    const massaQuente = 2 * quente.densidade;
    const massaGlicol = 1 * glicol.densidade;
    const antes = (massaQuente * calculateSensibleEnthalpyJkg(quente, 90)) + (massaGlicol * calculateSensibleEnthalpyJkg(glicol, 10));
    const depois = (massaQuente * calculateSensibleEnthalpyJkg(quente, mistura.temperatura))
        + (massaGlicol * calculateSensibleEnthalpyJkg(glicol, mistura.temperatura));
    approx(depois, antes, 1e-9 * Math.abs(antes), 'água + glicol conserva a entalpia');

    // Corrente 1 ausente (utilidade na corrente 2): converge numa passada, sem iterar à toa.
    const trocador = new TrocadorCalorLogico('HX-borda', 'HX-borda', 0, 0);
    trocador.uaWPorK = 3000;
    trocador.temDuasCorrentesConectadas = () => false;
    let passadas = 0;
    const calcular = trocador._calcularTrocaComCp.bind(trocador);
    trocador._calcularTrocaComCp = (...args) => { passadas += 1; return calcular(...args); };
    const resultado = trocador.calcularTrocaTermicaGlobal(null, 0, createFluidoFromProperties({ temperatura: 30 }), 1);
    assert.ok(resultado.t2Out > 30, 'a utilidade aquece a corrente 2');
    assert.ok(passadas <= 4, `corrente ausente não deve esgotar a iteração (${passadas} passadas)`);
});

test('PSV ideal do vaso fechado: segura o gás no set, alivia o excedente com massa fechando e fecha quando a rede puxa', () => {
    const engine = createEngine();
    engine.setUsarTanqueReal(true); // colchão de gás: toggle "Tanque real" ligado
    const fonte = new FonteLogica('F-psv', 'F', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const vaso = new TanqueLogico('T-psv', 'T', 200, 0);
    const valvula = criarValvula('V-psv', 5);
    const dreno = new DrenoLogico('D-psv', 'D', 600, 0);
    fonte.pressaoFonteBar = 5;
    fonte.vazaoMaxima = 10;
    vaso.tipoTanque = 'fechado';
    vaso.pressaoAlivioBar = 2;
    vaso.pressaoPreCargaBar = 0;
    vaso.capacidadeMaxima = 1000;
    vaso.volumeAtual = 500;
    valvula.setAbertura(0);
    valvula.aberturaEfetiva = 0;
    [fonte, vaso, valvula, dreno].forEach((c) => engine.add(c));
    conectar(engine, fonte, vaso, TUBO_DESPREZIVEL);
    conectar(engine, vaso, valvula, TUBO_DESPREZIVEL);
    conectar(engine, valvula, dreno, TUBO_DESPREZIVEL);

    const atm = vaso.getFluidoConteudo().pressaoAtmosfericaBar;
    const volumeSetL = 1000 * (1 - (atm / (2 + atm))); // Boyle: P_set,abs·V_gás = P_pré,abs·V_total
    approx(vaso.getVolumeAlivioL(), volumeSetL, 1e-9, 'volume em que o gás chega ao set');

    const balanco = (passos) => {
        let entrouL = 0;
        let saiuL = 0;
        let aliviadoL = 0;
        const volumeInicialL = vaso.volumeAtual;
        for (let i = 0; i < passos; i += 1) {
            engine.tickPipeline.advance(0.1);
            entrouL += vaso.lastQin * 0.1;
            saiuL += vaso.lastQout * 0.1;
            aliviadoL += vaso.vazaoAlivioLps * 0.1;
        }
        return { entrouL, saiuL, aliviadoL, deltaL: vaso.volumeAtual - volumeInicialL };
    };

    // Saída fechada: enche até V_set; daí em diante o gás fica no set e toda a entrada é aliviada.
    const fase1 = balanco(1200);
    approx(vaso.volumeAtual, volumeSetL, 1e-6, 'para no volume do set');
    approx(vaso.getPressaoGasBar(), 2, 1e-6, 'gás segurado no set da PSV');
    // A rede enxerga o set no bocal (sem altura relativa a entrada vê só o gás), e não a pressão da fonte.
    approx(vaso.estadoHidraulico.pressaoNoPorta.in, 2, 1e-4, 'pressão resolvida pela rede no bocal de entrada');
    approx(vaso.vazaoAlivioLps, fonte.vazaoMaxima, 1e-6, 'alivia toda a entrada (fonte no teto)');
    approx(fase1.entrouL, fase1.deltaL + fase1.saiuL + fase1.aliviadoL, 1e-9, 'massa fecha com o alívio contabilizado');

    // Sem a PSV o mesmo vaso subiria até a pressão da fonte (5 bar), muito acima do set.
    assert.ok(fonte.pressaoFonteBar > 2 + 1);

    // A alimentação cai abaixo do set e a saída abre: a PSV fecha e a pressão cai abaixo do set.
    fonte.pressaoFonteBar = 1;
    valvula.setAbertura(100);
    valvula.aberturaEfetiva = 100;
    const fase2 = balanco(300);
    assert.equal(vaso.vazaoAlivioLps, 0, 'PSV fecha quando a rede puxa líquido');
    assert.ok(vaso.getPressaoGasBar() < 2 - 1e-3, `pressão abaixo do set: ${vaso.getPressaoGasBar()}`);
    approx(fase2.entrouL, fase2.deltaL + fase2.saiuL + fase2.aliviadoL, 1e-9, 'massa fecha ao fechar a PSV');

    // Set abaixo da pré-carga: o set efetivo é a pré-carga, e o gás reportado bate com ele.
    const baixo = new TanqueLogico('T-psv-baixo', 'T', 0, 0);
    baixo.tipoTanque = 'fechado';
    baixo.pressaoPreCargaBar = 3;
    baixo.pressaoAlivioBar = 2;
    baixo.volumeAtual = 0;
    assert.equal(baixo.getPressaoAlivioEfetivaBar(), 3);
    assert.equal(baixo.getVolumeAlivioL(), 0);
    approx(baixo.getPressaoGasBar(), baixo.getPressaoAlivioEfetivaBar(), 1e-9, 'gás no V_set = set efetivo');
});

// Toggle "Tanque real" desligado (padrão): o vaso fechado é passante, como o tanque do DWSIM estacionário.
function montarPlantaVasoPassante({ preCargaBar = 0.5 } = {}) {
    const engine = createEngine();
    const fonte = new FonteLogica('F-pass', 'F-pass', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const vaso = new TanqueLogico('T-pass', 'T-pass', 0, 0);
    const valvula = criarValvula('V-pass', 40);
    const dreno = new DrenoLogico('D-pass', 'D-pass', 0, 0);
    fonte.pressaoFonteBar = 2.0;
    fonte.vazaoMaxima = 200;
    vaso.tipoTanque = 'fechado';
    vaso.pressaoPreCargaBar = preCargaBar;
    vaso.capacidadeMaxima = 1000;
    vaso.volumeAtual = 300;
    vaso.considerarPerdasBocais = false;
    dreno.pressaoSaidaBar = 0;
    [fonte, vaso, valvula, dreno].forEach((c) => engine.add(c));
    conectar(engine, fonte, vaso, TUBO_DESPREZIVEL);
    conectar(engine, vaso, valvula, TUBO_DESPREZIVEL);
    conectar(engine, valvula, dreno, TUBO_DESPREZIVEL);
    return { engine, fonte, vaso, valvula, dreno };
}

test('vaso fechado passante (Tanque real desligado): P saida = P entrada, volume constante e pre-carga sem efeito', () => {
    const { engine, vaso, valvula } = montarPlantaVasoPassante();
    assert.equal(engine.usarTanqueReal, false, 'O padrão segue o DWSIM');
    assert.equal(vaso.isPassante(), true);
    simular(engine, 300);

    const esperadoLps = vazaoKvDwsimLps(cvToKv(40), 2.0, vaso.getFluidoConteudo().densidade);
    approx(vaso.lastQin, esperadoLps, 0.01 * esperadoLps, 'A vazão é a da válvula com a fonte a 2 bar (o tanque não trava nada)');
    approx(vaso.lastQin, vaso.lastQout, 1e-6, 'Entra = sai');
    approx(vaso.volumeAtual, 300, 1e-9, 'Volume congelado');
    approx(vaso.pressaoEntradaAtualBar, vaso.pressaoSaidaAtualBar, 1e-6, 'P entrada = P saida');
    approx(valvula.pressaoEntradaAtualBar, vaso.pressaoSaidaAtualBar, 0.01, 'A válvula vê a pressão do vaso');

    const outra = montarPlantaVasoPassante({ preCargaBar: 5 });
    simular(outra.engine, 300);
    approx(outra.vaso.lastQin, vaso.lastQin, 1e-6, 'A pré-carga não atua no passante');

    // Ligado, volta o colchão de gás: com a pré-carga de 5 bar acima da fonte, o vaso não recebe nada
    // e só esvazia pela válvula.
    outra.engine.setUsarTanqueReal(true);
    assert.equal(outra.vaso.isPassante(), false);
    simular(outra.engine, 10);
    assert.ok(outra.vaso.lastQin < 1e-6, `Com o colchão a 5 bar a fonte de 2 bar não entra: ${outra.vaso.lastQin}`);
    assert.ok(outra.vaso.volumeAtual < 300, 'O nível passa a variar');
});

test('toggle Tanque real com a simulacao pausada: o painel mostra a pressao do modelo novo e o alivio zera no passante', () => {
    const { engine, vaso } = montarPlantaVasoPassante({ preCargaBar: 2 });
    vaso.volumeAtual = 500;
    vaso.sincronizarMetricasFisicas();
    engine.isRunning = false; // pausada

    engine.setUsarTanqueReal(true);
    const fluido = vaso.getFluidoConteudo();
    const esperadoBar = vaso.getPressaoGasBar(fluido) + vaso.getPressaoHidrostaticaBar(fluido);
    assert.ok(esperadoBar > 4, `colchão comprimido pela metade: ${esperadoBar}`);
    approx(vaso.pressaoFundoBar, esperadoBar, 1e-9, 'Tanque real ligado: fundo = gás + coluna, sem esperar um tick');

    vaso.vazaoAlivioLps = 3;
    vaso.vazaoTransbordoLps = 1;
    engine.setUsarTanqueReal(false);
    approx(vaso.pressaoFundoBar, 0, 1e-9, 'Passante sem rede resolvida: o fundo não fica com a pressão do colchão');
    assert.equal(vaso.vazaoAlivioLps, 0, 'Passante não tem PSV atuando');
    assert.equal(vaso.vazaoTransbordoLps, 0);
});

test('vaso passante nao roda o controle de nivel: a valvula fica no comando manual', () => {
    const { engine, vaso, valvula } = montarPlantaVasoPassante();
    valvula.setAbertura(60);
    valvula.aberturaEfetiva = 60;
    vaso.setpointAtivo = true;
    vaso.setpoint = 80;
    for (let i = 0; i < 200; i += 1) engine.tickPipeline.advance(0.1);
    assert.equal(vaso.isValvulaControladaPorSetpoint(valvula), false, 'O PID não captura a válvula');
    assert.equal(engine.isValvulaBloqueadaPorSetpoint(valvula), false);
    approx(valvula.aberturaEfetiva, 60, 1e-9, 'Abertura manual preservada');
    assert.equal(vaso.setpointAtivo, true, 'O setpoint fica guardado para o modo real');
});

test('toggle Tanque real: evento de configuracao e snapshot do workspace levam a flag', async () => {
    const { createWorkspaceSnapshot } = await import('../js/presentation/controllers/UndoController.js');
    const engine = createEngine();
    const eventos = [];
    engine.subscribe((dados) => eventos.push(dados));
    engine.setUsarTanqueReal(true);
    assert.equal(eventos.at(-1)?.usarTanqueReal, true);
    assert.equal(createWorkspaceSnapshot(engine).config.usarTanqueReal, true);
    engine.setUsarTanqueReal(false);
    assert.equal(createWorkspaceSnapshot(engine).config.usarTanqueReal, false);
});

test('importador: TANK-1 do template sai sem perdas nos bocais e com a pre-carga do DWSIM; passante bate a vazao', async () => {
    const arquivo = path.resolve('Testes/plantas dwsim/entrada cano valve cano saida.dwxmz');
    const buffer = fs.readFileSync(arquivo);
    const xml = await readDwsimFile({
        arrayBuffer: async () => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
    });
    const montar = (tanqueReal) => {
        const engine = new SistemaSimulacao();
        // Os números do TANK-1 são do DWSIM estacionário: o tanque entra como vaso fechado passante.
        const { workspace } = translateDwsimToWorkspace(parseDwsimXml(xml), { modeloTanque: DWSIM_TANK_MODEL.PASSANTE });
        restoreFlowchartDocument(engine, workspace);
        engine.setUsarTanqueReal(tanqueReal);
        engine.isRunning = true;
        for (let i = 0; i < 600; i += 1) engine.tickPipeline.advance(0.1);
        return engine.componentes.find((c) => c.tag === 'TANK-1');
    };

    const passante = montar(false);
    assert.equal(passante.considerarPerdasBocais, false, 'O tanque do DWSIM não tem perda nos bocais');
    // DWSIM: 16,667 L/s e −0,526 bar manométrica no tanque (P entrada = P saída).
    approx(passante.pressaoPreCargaBar, -0.526, 0.001, 'Pré-carga = pressão do DWSIM (vaso vazio)');
    approx(passante.lastQout, 16.6667, 0.01 * 16.6667, 'Vazão do DWSIM no passante');
    approx(passante.pressaoSaidaAtualBar, -0.526, 0.002, 'Pressão do DWSIM no passante');

    // Tanque real com a pré-carga importada: o colchão começa em equilíbrio e o vaso não trava.
    const real = montar(true);
    approx(real.lastQout, 16.6667, 0.01 * 16.6667, 'Vazão do DWSIM com o colchão');
});

// Passo 9h: presets com fonte verificável para todas as propriedades.
test('presets de oleo ISO VG 32 e etilenoglicol 30% batem com as fontes (Shell TDS, Cragoe/NBS MP 97, MEGlobal)', async () => {
    const { FLUID_PRESETS } = await import('../js/application/config/FluidPresets.js');
    const { calculateSpecificHeatAtTemp, cloneFluido } = await import('../js/domain/components/Fluido.js');
    const oleo = createFluidoFromProperties({ ...FLUID_PRESETS.oleo_leve });
    const nuCst = (t) => {
        const f = cloneFluido(oleo, { temperatura: t });
        return (f.viscosidadeDinamicaPaS / f.densidade) * 1e6;
    };
    // Shell Tellus S2 MX 32, ficha v4.1: ρ15 = 0,854 kg/L; ν = 340 / 32 / 5,4 cSt a 0 / 40 / 100 °C.
    approx(cloneFluido(oleo, { temperatura: 15 }).densidade, 854, 0.05, 'ρ15 da ficha');
    approx(nuCst(40), 32, 0.01, 'ν a 40 °C');
    approx(nuCst(100), 5.4, 0.005, 'ν a 100 °C');
    approx(nuCst(0), 340, 0.02 * 340, 'ν a 0 °C (Walther prevê 336)');
    // Cragoe (NBS MP 97, Tab. 20): cp = (0,403 + 0,00081 t)/√d cal/(g °C), 1 cal = 4,183 J.
    approx(calculateSpecificHeatAtTemp(oleo, 80), ((0.403 + 0.00081 * 80) / Math.sqrt(0.854)) * 4183, 0.5, 'cp a 80 °C');

    const glicol = createFluidoFromProperties({ ...FLUID_PRESETS.glicol_30 });
    // MEGlobal (2013), x = 30% em massa: Fig. 7 (μ), Fig. 17 (densidade relativa × ρ da água a 60 °F), Fig. 8 (cp).
    [[10, 2.8364, 1043.37], [37.78, 1.3219, 1031.19], [65.56, 0.7636, 1014.87], [93.33, 0.5044, 995.66]].forEach(([t, muCp, rho]) => {
        const f = cloneFluido(glicol, { temperatura: t });
        approx(f.viscosidadeDinamicaPaS * 1000, muCp, 0.002 * muCp, `μ do glicol a ${t} °C`);
        approx(f.densidade, rho, 0.05, `ρ do glicol a ${t} °C`);
    });
    approx(calculateSpecificHeatAtTemp(glicol, 60), (0.89889 + 5.1554e-4 * 60) * 4186.8, 0.5, 'cp do glicol a 60 °C');
    // Raoult sobre a água: a 1 atm abs a solução ferve perto de 103 °C (MEGlobal, Fig. 3).
    const ebulicao = cloneFluido(glicol, { temperatura: 103.4 });
    approx(ebulicao.pressaoVaporBar, 1.01325, 0.01, 'Pv = 1 atm perto de 103 °C');
});

test('oleo: editar so a densidade fora da temperatura de referencia nao desloca a viscosidade (reancoragem)', async () => {
    const { FLUID_PRESETS } = await import('../js/application/config/FluidPresets.js');
    const { cloneFluido, updateFluidoProperties } = await import('../js/domain/components/Fluido.js');
    const quente = cloneFluido(createFluidoFromProperties({ ...FLUID_PRESETS.oleo_leve }), { temperatura: 80 });
    const muAntes = quente.viscosidadeDinamicaPaS;
    const editado = updateFluidoProperties(quente, { densidade: 900 });
    assert.equal(editado.densidade, 900, 'ρ digitado vale na temperatura atual');
    approx(editado.viscosidadeDinamicaPaS, muAntes, 1e-12, 'μ não muda ao editar só ρ');
    assert.equal(editado.refTemperatura, 80);
});

// ---------------------------------------------------------------------------
// Vazão que não trava com dt pequeno, fator de atrito do DWSIM, aquecimento da bomba, viscosidade da água
// ---------------------------------------------------------------------------

async function carregarPlantaDwsim(nomeArquivo) {
    const buffer = fs.readFileSync(path.resolve('Testes/plantas dwsim', nomeArquivo));
    const xml = await readDwsimFile({
        arrayBuffer: async () => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
    });
    const engine = new SistemaSimulacao();
    restoreFlowchartDocument(engine, translateDwsimToWorkspace(parseDwsimXml(xml)).workspace);
    engine.isRunning = true;
    return engine;
}

test('vazao nao trava em zero com dt de 1/60 s: a memoria de inercia guarda a vazao sem truncar pelo EPSILON', async () => {
    // Com dt pequeno o incremento por passo (dQ ~ dP·dt/inertância) fica abaixo do EPSILON_FLOW; truncar a vazão
    // gravada em transientFlowLps a devolvia a zero a cada passo e a planta nunca partia.
    const porDt = new Map();
    for (const dt of [1 / 60, 0.05]) {
        const engine = await carregarPlantaDwsim('entradaBombaTanqueValvulaSPsaidacompipes.dwxmz');
        const trocador = engine.componentes.find((c) => c.tag === 'HX-1');
        const passos = Math.round(20 / dt);
        for (let i = 0; i < passos; i += 1) engine.tickPipeline.advance(dt);
        porDt.set(dt, { q1: trocador.vazao1Lps, q2: trocador.vazao2Lps });
    }
    const fino = porDt.get(1 / 60);
    const grosso = porDt.get(0.05);
    assert.ok(fino.q1 > 0 && fino.q2 > 0, `As duas correntes do trocador escoam com dt = 1/60 s: ${fino.q1} e ${fino.q2}`);
    assert.ok(grosso.q1 > 0 && grosso.q2 > 0, 'As duas correntes escoam com dt = 0,05 s');
    approx(fino.q1, grosso.q1, 0.02 * grosso.q1, 'Corrente 1 do trocador: dt 1/60 s x 0,05 s');
    approx(fino.q2, grosso.q2, 0.02 * grosso.q2, 'Corrente 2 do trocador: dt 1/60 s x 0,05 s');
});

// Fator de atrito do DWSIM (FlowPackageBaseClass.FrictionFactor), reescrito aqui de forma independente.
function fatorAtritoDwsim(re, eD) {
    if (re > 4000) {
        const a1 = Math.log10(((eD ** 1.1096) / 2.8257) + ((5.8506 / re) ** 0.8961));
        const b1 = -2 * Math.log10((eD / 3.7065) - ((5.0452 * a1) / re));
        return (1 / b1) ** 2;
    }
    if (re < 2100) return 64 / re;
    const a = (8 / re) ** 12;
    const b = (2.457 * Math.log(1 / (((7 / re) ** 0.9) + ((0.27 * eD))))) ** 16;
    const c = (37530 / re) ** 16;
    return 8 * ((a + (1 / ((b + c) ** 1.5))) ** (1 / 12));
}

const RUGOSIDADES_RELATIVAS = [0, 1e-4, 1e-2, 0.05];

test('fator de atrito: identico ao do DWSIM (64/Re, Churchill, Chen) fora das faixas de suavizacao', () => {
    RUGOSIDADES_RELATIVAS.forEach((eD) => {
        for (let re = 1000; re < 1e6; re *= 1.003) {
            if ((re >= 2000 && re <= 2300) || (re >= 3500 && re <= 4500)) continue;
            const esperado = fatorAtritoDwsim(re, eD);
            const obtido = darcyFrictionFactor(re, eD);
            assert.ok(
                Math.abs(obtido - esperado) <= 1e-9 * esperado,
                `Re ${re}, e/D ${eD}: esperado ${esperado}, obtido ${obtido}`
            );
        }
    });
    // As duas fórmulas turbulentas e a de transição estão expostas e coincidem com a referência.
    approx(chenFrictionFactor(1e5, 1e-4), fatorAtritoDwsim(1e5, 1e-4), 1e-12, 'Chen em Re 1e5');
    approx(churchillFrictionFactor(3000, 1e-4), fatorAtritoDwsim(3000, 1e-4), 1e-12, 'Churchill em Re 3000');
});

test('fator de atrito: continuo em toda a faixa (sem degraus nas fronteiras do DWSIM em Re 2100 e 4000)', () => {
    RUGOSIDADES_RELATIVAS.forEach((eD) => {
        let pior = 0;
        for (let re = 1000; re < 1e6; re *= 1.0005) {
            const delta = re * 1e-6;
            const f = darcyFrictionFactor(re, eD);
            const salto = Math.abs(darcyFrictionFactor(re + delta, eD) - darcyFrictionFactor(re - delta, eD)) / f;
            pior = Math.max(pior, salto);
            assert.ok(salto < 1e-3, `Descontinuidade em Re ${re}, e/D ${eD}: ${salto}`);
        }
        assert.ok(pior < 1e-3, `e/D ${eD}: pior salto relativo ${pior}`);
    });
    // O DWSIM tem degrau em 2100 e em 4000; aqui as duas fronteiras são suaves.
    RUGOSIDADES_RELATIVAS.forEach((eD) => {
        [2100, 4000].forEach((fronteira) => {
            const lado = Math.abs(darcyFrictionFactor(fronteira + 0.01, eD) - darcyFrictionFactor(fronteira - 0.01, eD));
            assert.ok(lado / darcyFrictionFactor(fronteira, eD) < 1e-5, `Fronteira ${fronteira}, e/D ${eD}`);
        });
    });
    // O teto de 0,15 continua valendo no regime transicional/turbulento.
    assert.ok(darcyFrictionFactor(5000, 0.2) <= 0.15);
});

test('fator de atrito: cano DN80 de 100 m perto de Re 2100 resolve em regime sem estourar as iteracoes do solver', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-re2100', 'F-re2100', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const dreno = new DrenoLogico('D-re2100', 'D-re2100', 0, 0);
    fonte.vazaoMaxima = 500;
    dreno.pressaoSaidaBar = 0;
    [fonte, dreno].forEach((c) => engine.add(c));
    const cano = conectar(engine, fonte, dreno, { comprimentoM: 100, diameterM: 0.08 });

    const reynoldsVistos = [];
    // ΔP laminar em Re 2100 neste cano é ~1e-4 bar: varre a pressão da fonte pela faixa de transição.
    for (let i = 0; i <= 80; i += 1) {
        fonte.pressaoFonteBar = 3e-5 * ((1e-3 / 3e-5) ** (i / 80));
        const antes = engine.getSolverMetrics().maxIterationsHit;
        engine.resolveHydraulicNetwork(0);
        const metricas = engine.getSolverMetrics();
        assert.equal(metricas.maxIterationsHit, antes, `P = ${fonte.pressaoFonteBar} bar: solver nao pode estourar iteracoes`);
        assert.ok(!metricas.lastDiagnostics.some((d) => d.code === 'global_not_converged'), 'Sem aviso de nao convergencia');
        const estado = engine.getConnectionState(cano);
        assert.ok(estado.flowLps > 0, `P = ${fonte.pressaoFonteBar} bar: tem vazao`);
        reynoldsVistos.push(estado.reynolds);
    }
    assert.ok(reynoldsVistos.some((re) => re > 1900 && re < 2300), 'A varredura cruza a faixa Re 1900-2300');
    assert.ok(reynoldsVistos.some((re) => re < 1900) && reynoldsVistos.some((re) => re > 2300), 'E sai dela dos dois lados');
});

test('bomba aquece o fluido como o DWSIM: h(T2) = h(T1) + dP/rho, com a entalpia sensivel da agua', () => {
    // DWSIM (Pump.vb, modo curvas): H2 = H1 + potência·η/vazão mássica = H1 + ΔP/ρ (só a parte hidráulica).
    [20, 60].forEach((temperaturaC) => {
        const engine = createEngine();
        const fonte = new FonteLogica(`F-aq-${temperaturaC}`, 'F', 0, 0);
        fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
        const bomba = new BombaLogica(`P-aq-${temperaturaC}`, 'P', 0, 0);
        const valvula = criarValvula(`V-aq-${temperaturaC}`, 30);
        const dreno = new DrenoLogico(`D-aq-${temperaturaC}`, 'D', 0, 0);
        fonte.pressaoFonteBar = 0.5;
        fonte.vazaoMaxima = 500;
        fonte.atualizarFluidoEntrada({ ...FLUID_PRESETS.agua, temperatura: temperaturaC }, { presetId: 'agua' });
        bomba.vazaoNominal = 45;
        bomba.pressaoMaxima = 5;
        bomba.grauAcionamento = 100;
        bomba.acionamentoEfetivo = 100;
        [fonte, bomba, valvula, dreno].forEach((c) => engine.add(c));
        const succao = conectar(engine, fonte, bomba, TUBO_DESPREZIVEL);
        const descarga = conectar(engine, bomba, valvula, TUBO_DESPREZIVEL);
        conectar(engine, valvula, dreno, TUBO_DESPREZIVEL);

        simular(engine, 30);

        const deltaPBar = bomba.pressaoDescargaAtualBar - bomba.pressaoSucaoAtualBar;
        assert.ok(bomba.fluxoReal > 5 && deltaPBar > 2, `Bomba em operacao (Q ${bomba.fluxoReal}, dP ${deltaPBar})`);
        const fluidoEntrada = engine.getConnectionState(succao).fluid;
        const fluidoSaida = engine.getConnectionState(descarga).fluid;
        approx(fluidoEntrada.temperatura, temperaturaC, 1e-9, 'A sucao chega na temperatura da fonte');

        const cp = calculateMeanSpecificHeat(fluidoEntrada, temperaturaC, temperaturaC + 0.1);
        const esperadoK = (deltaPBar * 1e5) / (fluidoEntrada.densidade * cp);
        const obtidoK = fluidoSaida.temperatura - temperaturaC;
        assert.ok(esperadoK > 0.05 && esperadoK < 0.2, `Ordem de grandeza ~0,024 K/bar: ${esperadoK} K`);
        approx(obtidoK, esperadoK, 0.01 * esperadoK, `Aquecimento da bomba a ${temperaturaC} C (K)`);
        // A válvula e o dreno a jusante seguem com o fluido já aquecido, sem aquecimento extra.
        approx(engine.getConnectionState(engine.conexoes[2]).fluid.temperatura, fluidoSaida.temperatura, 1e-9, 'Jusante mantem T');
    });
});

test('viscosidade da agua: erro <= 0,5% contra a IAPWS de 0 a 100 C e ancorada em 0,89 mPa.s a 25 C', () => {
    // mPa·s a 1 atm (100 °C: líquido saturado), valores IAPWS.
    const iapws = [[0, 1.7914], [20, 1.0016], [40, 0.6527], [60, 0.4665], [80, 0.3543], [100, 0.2818]];
    const agua25 = createFluidoFromProperties({ ...FLUID_PRESETS.agua });
    approx(agua25.viscosidadeDinamicaPaS * 1000, 0.89, 1e-9, 'Ancora a 25 C');
    iapws.forEach(([temperaturaC, muMPaS]) => {
        const agua = createFluidoFromProperties({ ...FLUID_PRESETS.agua });
        updateFluidoProperties(agua, { temperatura: temperaturaC });
        const erro = ((agua.viscosidadeDinamicaPaS * 1000) / muMPaS) - 1;
        assert.ok(Math.abs(erro) <= 0.005, `mu a ${temperaturaC} C: ${agua.viscosidadeDinamicaPaS * 1000} x ${muMPaS} (${(erro * 100).toFixed(2)}%)`);
    });
    // O óleo (Walther, ISO VG 32) tem teste próprio: "presets de oleo ISO VG 32 e etilenoglicol 30%...".
});

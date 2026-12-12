import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { FLUID_PRESETS, SistemaSimulacao } from '../js/application/engine/SimulationEngine.js';
import { BombaLogica } from '../js/domain/components/BombaLogica.js';
import { DrenoLogico } from '../js/domain/components/DrenoLogico.js';
import { cloneFluido, createFluidoFromProperties, mixFluidos, updateFluidoProperties } from '../js/domain/components/Fluido.js';
import { FonteLogica } from '../js/domain/components/FonteLogica.js';
import { TanqueLogico } from '../js/domain/components/TanqueLogico.js';
import {
    TrocadorCalorLogico,
    calcularLmtd
} from '../js/domain/components/TrocadorCalorLogico.js';
import { translateDwsimToWorkspace, arrangeDwsimLayout } from '../js/presentation/import/DwsimImporter.js';
import {
    VALVE_FLOW_COEFFICIENT_UNITS,
    VALVE_PROFILE_DEFINITIONS,
    ValvulaLogica,
    cvToKv,
    kvToCv
} from '../js/domain/components/ValvulaLogica.js';
import { pressureLossFromFlow, smoothFirstOrder } from '../js/domain/components/BaseComponente.js';
import { ConnectionModel } from '../js/domain/models/ConnectionModel.js';
import {
    darcyFrictionFactor,
    diameterFromFlowVelocity,
    diameterFromM3sVelocity,
    ensureConnectionProperties,
    getConnectionResponseTimeS,
    getCurrentDesignFlowCandidateLps,
    getPipeHydraulics,
    getSuggestedDiameterForConnection
} from '../js/domain/services/PipeHydraulics.js';
import {
    calculateConnectionResidenceTimeS,
    calculateResidenceTimeS,
    calculateTankResidenceTimeS
} from '../js/domain/services/ResidenceTime.js';
import {
    calculateLevelControl,
    calculatePidLevelControl,
    createLevelControllerState
} from '../js/domain/services/LevelController.js';
import { buildOperationPoint, buildPumpCurveDatasets } from '../js/infrastructure/charts/PumpChartAdapter.js';
import { buildHeatExchangerCurveDatasets } from '../js/infrastructure/charts/HeatExchangerChartAdapter.js';
import {
    formatUnitValue,
    getUnitOptions,
    getUnitPreferences,
    getUnitSymbol,
    setUnitPreference,
    toBaseValue,
    toDisplayValue
} from '../js/presentation/units/DisplayUnits.js';
import { buildExportHtml } from '../js/presentation/export/SimulationDataExporter.js';
import {
    DEFAULT_ATMOSPHERIC_PRESSURE_BAR,
    DEFAULT_PIPE_LENGTH_M,
    DEFAULT_SOURCE_MAX_FLOW_LPS,
    DEFAULT_SOURCE_PRESSURE_BAR,
    pressureFromHeadBar
} from '../js/domain/units/HydraulicUnits.js';

function approx(actual, expected, tolerance, label) {
    assert.ok(
        Math.abs(actual - expected) <= tolerance,
        `${label}: esperado ${expected}, obtido ${actual}`
    );
}

function createEngine() {
    const engine = new SistemaSimulacao();
    engine.usarAlturaRelativa = true;
    engine.fluidoOperante.densidade = 1000;
    return engine;
}

test('padroes iniciais usam fonte de 1 bar absoluta e cano ideal de 0 m até o usuário digitar o comprimento', () => {
    const engine = new SistemaSimulacao();
    const fonte = new FonteLogica('F-default', 'Entrada-default', 0, 0);
    const dreno = new DrenoLogico('D-default', 'Saida-default', 160, 0);
    const connection = new ConnectionModel({
        sourceId: fonte.id,
        targetId: dreno.id
    });

    engine.add(fonte);
    engine.add(dreno);
    engine.addConnection(connection);

    const geometry = engine.getConnectionGeometry(connection);

    assert.equal(DEFAULT_PIPE_LENGTH_M, 0);
    assert.equal(connection.comprimentoM, 0);
    assert.equal(connection.extraLengthM, undefined, 'a variável extra não existe mais');
    assert.equal(DEFAULT_SOURCE_PRESSURE_BAR, 1.5, 'fallback do importador DWSIM segue 1,5 barg');
    // Fonte nova: 1 bar absoluta = 1 − Patm (1,01325) em bar manométrico.
    assert.ok(Math.abs(fonte.pressaoFonteBar - (1 - 1.01325)) < 1e-12, `fonte nova: ${fonte.pressaoFonteBar} barg`);
    assert.equal(geometry.straightLengthM, 0);
    assert.equal(geometry.lengthM, 0);

    // O comprimento é só o que o usuário digita (aba Avançado do cano).
    connection.comprimentoM = 25;
    assert.equal(engine.getConnectionGeometry(connection).lengthM, 25);

    // Formato antigo (1 m esquemático + extra) continua abrindo: comprimento = 1 + extra.
    const legado = new ConnectionModel({ sourceId: fonte.id, targetId: dreno.id, extraLengthM: 99 });
    assert.equal(legado.comprimentoM, 100);
    assert.equal(legado.extraLengthM, undefined);
    // Com os dois campos, o comprimento novo manda.
    assert.equal(new ConnectionModel({ sourceId: 'a', targetId: 'b', comprimentoM: 7, extraLengthM: 99 }).comprimentoM, 7);
});

test('dimensionamento por continuidade calcula diâmetro a partir de vazão e velocidade', () => {
    const flowM3s = 0.026995881908059335;
    const velocityMps = 5.370660060990888;

    approx(
        diameterFromM3sVelocity(flowM3s, velocityMps),
        0.08,
        1e-12,
        'Diâmetro por Q em m³/s e v em m/s'
    );
    approx(
        diameterFromFlowVelocity(flowM3s * 1000, velocityMps),
        0.08,
        1e-12,
        'Diâmetro por vazão interna em L/s e v em m/s'
    );
});

test('tempo de residencia usa volume dividido pela vazao volumetrica', () => {
    assert.equal(calculateResidenceTimeS(120, 6), 20);
    assert.equal(calculateResidenceTimeS(120, 0), null);

    const connection = ensureConnectionProperties(new ConnectionModel({
        sourceId: 'F-01',
        targetId: 'D-01',
        diameterM: 0.1
    }));
    const pipeResidenceS = calculateConnectionResidenceTimeS(connection, { lengthM: 10 }, 5);
    approx(pipeResidenceS, 15.7079632679, 1e-9, 'Tempo de residencia no Cano');

    const tank = new TanqueLogico('T-res', 'T-res', 0, 0);
    tank.volumeAtual = 500;
    tank.lastQin = 12;
    tank.lastQout = 10;

    const tankResidence = calculateTankResidenceTimeS(tank);
    assert.equal(tankResidence.basis, 'outlet');
    assert.equal(tankResidence.timeS, 50);

    tank.lastQout = 0;
    const fillingResidence = calculateTankResidenceTimeS(tank);
    assert.equal(fillingResidence.basis, 'inlet');
    approx(fillingResidence.timeS, 41.6666666667, 1e-9, 'Tempo de residencia por entrada');
});

test('controlador PID de nivel calcula saida continua com estado separado do tanque', () => {
    const state = createLevelControllerState();

    const piResult = calculatePidLevelControl({
        setpoint: 0.5,
        measurement: 0.51,
        dt: 0.1,
        kp: 4,
        ki: 0.6,
        kd: 0,
        state
    });

    approx(piResult.u, -0.0406, 1e-12, 'Saida PI para erro normalizado pequeno');
    assert.equal(piResult.inRest, false);
    approx(state.integral, -0.001, 1e-12, 'Integral acumulada no estado externo');

    const restResult = calculatePidLevelControl({
        setpoint: 0.5,
        measurement: 0.5005,
        dt: 0.1,
        kp: 4,
        ki: 0.6,
        kd: 0,
        state
    });

    assert.equal(restResult.inRest, true);
    assert.equal(restResult.u, 0);
    assert.equal(state.integral, 0);

    const pidState = createLevelControllerState();
    const pidResult = calculatePidLevelControl({
        setpoint: 0.5,
        measurement: 0.45,
        dt: 0.1,
        kp: 4,
        ki: 0.6,
        kd: 0.2,
        state: pidState
    });

    approx(pidResult.u, 0.303, 1e-12, 'Termo derivativo deve participar quando Kd for maior que zero');
    approx(pidResult.derivative, 0.5, 1e-12, 'Derivada do erro fica no estado do controlador');

    const wrapperResult = calculateLevelControl({
        setpoint: 0.5,
        measurement: 0.55,
        dt: 0.1,
        kp: 4,
        ki: 0.6,
        state: createLevelControllerState()
    });

    assert.ok(wrapperResult.u < 0, 'Erro negativo deve abrir atuadores de saida');
});

test('PID sem zona morta nao entra em repouso com erro exatamente zero (integral sustenta a abertura)', () => {
    const state = createLevelControllerState();
    const config = { deadband: 0, reactivationBand: 0, outputMin: -1, outputMax: 1 };
    for (let i = 0; i < 200; i += 1) {
        calculatePidLevelControl({ setpoint: 0.5, measurement: 0.51, dt: 0.1, kp: 4, ki: 0.6, state, config });
    }
    const integralAntes = state.integral;
    assert.ok(integralAntes < 0, `A integral deve estar sustentando a saida: ${integralAntes}`);

    const resultado = calculatePidLevelControl({ setpoint: 0.5, measurement: 0.5, dt: 0.1, kp: 4, ki: 0.6, state, config });
    assert.equal(resultado.inRest, false, 'Sem zona morta nao ha repouso');
    approx(state.integral, integralAntes, 1e-12, 'Integral preservada com erro zero');
    approx(resultado.u, 0.6 * integralAntes, 1e-12, 'Saida = Ki * integral');
});

test('propriedades hidraulicas de conexao preservam zero fisico e reparam invalidos', () => {
    const semPerdas = new ConnectionModel({
        sourceId: 'F-01',
        targetId: 'D-01',
        diameterM: 0.05,
        roughnessMm: 0,
        comprimentoM: 0,
        perdaLocalK: 0
    });

    assert.equal(semPerdas.roughnessMm, 0);
    assert.equal(semPerdas.comprimentoM, 0);
    assert.equal(semPerdas.perdaLocalK, 0);
    assert.ok(semPerdas.areaM2 > 0, 'Diametro valido deve gerar area positiva');

    const corrigida = ensureConnectionProperties({
        diameterM: -0.1,
        roughnessMm: -1,
        comprimentoM: -2,
        perdaLocalK: -3,
        designVelocityMps: 0,
        designFlowLps: -4,
        transientFlowLps: Number.POSITIVE_INFINITY,
        lastResolvedFlowLps: Number.NaN
    });

    assert.ok(corrigida.diameterM > 0, 'Diametro invalido deve voltar ao padrao positivo');
    assert.ok(corrigida.roughnessMm >= 0, 'Rugosidade nao pode ficar negativa');
    assert.ok(corrigida.comprimentoM >= 0, 'Comprimento nao pode ficar negativo');
    assert.ok(corrigida.perdaLocalK >= 0, 'Perda local nao pode ficar negativa');
    assert.ok(corrigida.designVelocityMps > 0, 'Velocidade de projeto deve ficar positiva');
    assert.equal(corrigida.designFlowLps, 0);
    assert.equal(corrigida.transientFlowLps, 0);
    assert.equal(corrigida.lastResolvedFlowLps, 0);
    assert.ok(corrigida.areaM2 > 0, 'Conexao corrigida deve manter area hidraulica positiva');
});

test('perda de pressao preserva coeficiente zero e atrito laminar Darcy', () => {
    approx(
        pressureLossFromFlow(10, 0.01, 1000, 0),
        0,
        1e-12,
        'Perda de pressao com K zero'
    );
    approx(
        darcyFrictionFactor(100, 0),
        0.64,
        1e-12,
        'Fator de Darcy laminar deve seguir 64/Re sem teto artificial'
    );
    approx(
        darcyFrictionFactor(2000, 0),
        0.032,
        1e-12,
        'Fator de Darcy laminar proximo da transicao'
    );
});

test('fator de Darcy segue o DWSIM na transicao e o Colebrook no turbulento', () => {
    // Referencias da transicao: Churchill calculado pela rotina do DWSIM
    // (FlowPackageBaseClass.FrictionFactor, 2100 <= Re <= 4000).
    approx(darcyFrictionFactor(3000, 0), 0.042974656, 1e-8, 'Transicao Re 3000, tubo liso');
    approx(darcyFrictionFactor(3000, 4.57e-5 / 0.08), 0.043391324, 1e-8, 'Transicao Re 3000, aco bruto 80 mm');

    const colebrook = (re, rr) => {
        let f = 0.02;
        for (let i = 0; i < 100; i++) f = Math.pow(-2 * Math.log10((rr / 3.7) + (2.51 / (re * Math.sqrt(f)))), -2);
        return f;
    };
    // Sem piso artificial: tubo liso em Re alto fica no Colebrook (antes, 0,008 contra 0,0059).
    // 2%: no limite da faixa do Swamee-Jain (Re 1e8, liso) o desvio medido e +1,4%.
    for (const [re, rr] of [[1e8, 0], [1e7, 0], [1.4e5, 4.57e-5 / 0.08], [1e4, 1e-3]]) {
        const f = darcyFrictionFactor(re, rr);
        assert.ok(Math.abs(f / colebrook(re, rr) - 1) < 0.02, `Re ${re}, e/D ${rr}: ${f} vs Colebrook ${colebrook(re, rr)}`);
    }

    // Quase continuo nas fronteiras de regime (salto de ~0,8% em 2100, como no DWSIM).
    for (const rr of [0, 1e-3, 1e-2]) {
        const salto2100 = darcyFrictionFactor(2100, rr) / darcyFrictionFactor(2099.999, rr) - 1;
        const salto4000 = darcyFrictionFactor(4000, rr) / darcyFrictionFactor(3999.999, rr) - 1;
        assert.ok(Math.abs(salto2100) < 0.01, `Salto em Re 2100 (e/D ${rr}): ${salto2100}`);
        assert.ok(Math.abs(salto4000) < 0.01, `Salto em Re 4000 (e/D ${rr}): ${salto4000}`);
    }
});

test('calculos hidraulicos toleram fluido e geometria ausentes sem NaN', () => {
    const conexao = ensureConnectionProperties(new ConnectionModel({ sourceId: 'A', targetId: 'B' }));
    const hidraulica = getPipeHydraulics(conexao, null, conexao.areaM2, 1, undefined, undefined);
    const tempoResposta = getConnectionResponseTimeS(conexao, null, null);
    const tanque = new TanqueLogico('T-robust', 'T-robust', 0, 0);

    tanque.capacidadeMaxima = 1000;
    tanque.volumeAtual = 500;

    assert.ok(Number.isFinite(hidraulica.distributedLossCoeff), 'Coeficiente distribuido deve ficar finito sem geometria');
    assert.ok(Number.isFinite(hidraulica.reynolds), 'Reynolds deve ficar finito sem fluido explicito');
    assert.ok(Number.isFinite(tempoResposta), 'Tempo de resposta deve ficar finito sem fluido/geometria');
    assert.ok(Number.isFinite(tanque.getPressaoBocalSaidaBar()), 'Pressao do tanque deve ficar finita sem fluido explicito');
    assert.equal(pressureFromHeadBar(1, undefined), 0, 'Pressao por altura invalida deve ser zerada, nao NaN');
});

test('tanque normaliza altura util e bocais para manter hidrostatica fisica', () => {
    const tanque = new TanqueLogico('T-NORM', 'Tanque-Norm', 0, 0);
    const fluido = FLUID_PRESETS.agua;

    tanque.alturaUtilMetros = -2;
    tanque.alturaBocalEntradaM = -1;
    tanque.alturaBocalSaidaM = 99;
    tanque.normalizarAlturasBocais();

    assert.ok(tanque.alturaUtilMetros >= 0.5, 'Altura util deve permanecer positiva');
    assert.ok(tanque.alturaBocalEntradaM >= 0 && tanque.alturaBocalEntradaM <= tanque.alturaUtilMetros);
    assert.ok(tanque.alturaBocalSaidaM >= 0 && tanque.alturaBocalSaidaM <= tanque.alturaUtilMetros);
    approx(
        tanque.getPressaoHidrostaticaParaNivelBar(fluido, 1),
        pressureFromHeadBar(tanque.alturaUtilMetros, fluido.densidade),
        1e-12,
        'Pressao hidrostatica deve seguir rho*g*h'
    );
});

test('trocador de calor usa efetividade NTU e conserva sentido termico', () => {
    const trocador = new TrocadorCalorLogico('HX-NTU', 'TC-NTU', 0, 0);
    trocador.uaWPorK = 4182;
    trocador.temperaturaServicoC = 80;
    // C = 1 L/s * 1000 kg/m3 * 4182 J/kg.K = 4182 W/K, logo NTU = 1 em modo utilidade. Fluido
    // personalizado: cp constante (a água teria cp(T) e o NTU deixaria de ser exatamente 1).
    const capacidadeTermicaWPorK = 4182;
    const fluidoCpConstante = (temperatura) => ({ nome: 'Fluido de teste', temperatura, densidade: 1000, calorEspecificoJkgK: 4182 });

    const aquecimento = trocador.calcularTrocaTermicaGlobal(fluidoCpConstante(20), 1, null, 0);
    const efetividadeEsperada = 1 - Math.exp(-1);
    approx(aquecimento.ef, efetividadeEsperada, 1e-12, 'Efetividade NTU');
    approx(aquecimento.t1Out, 20 + (efetividadeEsperada * 60), 1e-9, 'Temperatura de saida aquecida');
    approx(aquecimento.duty, capacidadeTermicaWPorK * (aquecimento.t1Out - 20), 1e-6, 'Carga termica por m_dot cp dT');

    trocador.temperaturaServicoC = 20;
    const resfriamento = trocador.calcularTrocaTermicaGlobal(fluidoCpConstante(80), 1, null, 0);
    assert.ok(resfriamento.t1Out < 80, 'Servico frio deve resfriar o fluido');
    assert.ok(resfriamento.t1Out > 20, 'Utilidade fria nao pode resfriar abaixo da temperatura de servico');
    approx(resfriamento.duty, capacidadeTermicaWPorK * (80 - resfriamento.t1Out), 1e-6, 'Carga de resfriamento por m_dot cp dT');
});

test('trocador de calor clona fluido de saida sem alterar composicao hidraulica', () => {
    const trocador = new TrocadorCalorLogico('HX-01', 'TC-01', 0, 0);
    const agua = FLUID_PRESETS.agua;

    trocador.temperaturaServicoC = 80;
    trocador.uaWPorK = 4182;
    const saida = trocador.getFluidoSaidaPara(agua, 1);

    assert.notEqual(saida, agua);
    approx(saida.densidade, 983.30, 0.05, 'Densidade da água aquecida a ~59.8 °C');
    approx(saida.viscosidadeDinamicaPaS, 0.000464, 0.00001, 'Viscosidade da água aquecida a ~59.8 °C');
    assert.ok(saida.temperatura > agua.temperatura);
});

test('fonte mantem propriedades de fluido de entrada independentes do fluido operante', () => {
    const fonte = new FonteLogica('F-01', 'inlet-01', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova

    approx(fonte.vazaoMaxima, DEFAULT_SOURCE_MAX_FLOW_LPS, 1e-12, 'vazao maxima padrao da fonte');
    approx(fonte.vazaoMaxima * 3.6, 32, 1e-12, 'vazao maxima padrao da fonte em m3/h');
    assert.equal(fonte.fluidoEntrada.nome, '\u00c1gua');
    approx(fonte.fluidoEntrada.densidade, 997, 1e-12, 'densidade padrao do fluido de entrada');
    approx(fonte.fluidoEntrada.viscosidadeDinamicaPaS, 0.00089, 1e-12, 'viscosidade padrao do fluido de entrada');
    approx(fonte.fluidoEntrada.pressaoVaporBar, 0.0317, 1e-12, 'pressao de vapor padrao do fluido de entrada');

    fonte.atualizarFluidoEntrada({
        nome: 'Oleo teste',
        densidade: 850,
        temperatura: 40,
        viscosidadeDinamicaPaS: 0.02,
        pressaoVaporBar: 0.004,
        pressaoAtmosfericaBar: 1.02
    });

    assert.equal(fonte.fluidoEntrada.nome, 'Oleo teste');
    approx(fonte.fluidoEntrada.densidade, 850, 1e-12, 'densidade customizada do fluido de entrada');
    approx(fonte.fluidoEntrada.temperatura, 40, 1e-12, 'temperatura customizada do fluido de entrada');
    approx(fonte.fluidoEntrada.viscosidadeDinamicaPaS, 0.02, 1e-12, 'viscosidade customizada do fluido de entrada');
    approx(fonte.fluidoEntrada.pressaoVaporBar, 0.004, 1e-12, 'pressao de vapor customizada do fluido de entrada');
    approx(fonte.fluidoEntrada.pressaoAtmosfericaBar, 1.02, 1e-12, 'pressao atmosferica customizada do fluido de entrada');
});

test('presets de fluido usam a mesma pressao atmosferica padrao', () => {
    Object.entries(FLUID_PRESETS).forEach(([presetId, preset]) => {
        approx(
            preset.pressaoAtmosfericaBar,
            DEFAULT_ATMOSPHERIC_PRESSURE_BAR,
            1e-12,
            `pressao atmosferica padrao do preset ${presetId}`
        );
    });
});

test('mistura de fluidos pondera densidade e viscosidade por contribuicao', () => {
    const mistura = mixFluidos([
        { fluido: FLUID_PRESETS.agua, flowLps: 2 },
        { fluido: FLUID_PRESETS.oleo_leve, flowLps: 1 }
    ]);

    const densidadeEsperada = ((2 * FLUID_PRESETS.agua.densidade) + FLUID_PRESETS.oleo_leve.densidade) / 3;
    const viscosidadeEsperada = Math.exp(
        ((2 / 3) * Math.log(FLUID_PRESETS.agua.viscosidadeDinamicaPaS))
        + ((1 / 3) * Math.log(FLUID_PRESETS.oleo_leve.viscosidadeDinamicaPaS))
    );

    approx(mistura.densidade, densidadeEsperada, 1e-9, 'densidade da mistura');
    approx(mistura.viscosidadeDinamicaPaS, viscosidadeEsperada, 1e-12, 'viscosidade logaritmica da mistura');
    approx(mistura.composicao['Água'], 2 / 3, 1e-12, 'fracao de agua na mistura');
    approx(mistura.composicao[FLUID_PRESETS.oleo_leve.nome], 1 / 3, 1e-12, 'fracao de oleo na mistura');
});

test('mistura de fluidos conserva energia sensivel ao calcular temperatura', () => {
    const fluidoFrio = {
        nome: 'Fluido frio',
        densidade: 1000,
        temperatura: 20,
        viscosidadeDinamicaPaS: 0.001,
        calorEspecificoJkgK: 4000,
        pressaoVaporBar: 0.02,
        pressaoAtmosfericaBar: DEFAULT_ATMOSPHERIC_PRESSURE_BAR
    };
    const fluidoQuente = {
        nome: 'Fluido quente',
        densidade: 800,
        temperatura: 100,
        viscosidadeDinamicaPaS: 0.002,
        calorEspecificoJkgK: 2000,
        pressaoVaporBar: 0.01,
        pressaoAtmosfericaBar: DEFAULT_ATMOSPHERIC_PRESSURE_BAR
    };

    const mistura = mixFluidos([
        { fluido: fluidoFrio, volumeL: 1 },
        { fluido: fluidoQuente, volumeL: 1 }
    ]);
    const capacidadeFrio = fluidoFrio.densidade * fluidoFrio.calorEspecificoJkgK;
    const capacidadeQuente = fluidoQuente.densidade * fluidoQuente.calorEspecificoJkgK;
    const temperaturaEsperada = (
        (capacidadeFrio * fluidoFrio.temperatura)
        + (capacidadeQuente * fluidoQuente.temperatura)
    ) / (capacidadeFrio + capacidadeQuente);
    const calorEspecificoEsperado = (capacidadeFrio + capacidadeQuente) / (fluidoFrio.densidade + fluidoQuente.densidade);

    approx(mistura.temperatura, temperaturaEsperada, 1e-12, 'Temperatura por balanco de energia sensivel');
    approx(mistura.calorEspecificoJkgK, calorEspecificoEsperado, 1e-12, 'Cp massico da mistura');
});

test('mistura do tanque considera volume que saiu no mesmo passo', () => {
    const tanque = new TanqueLogico('T-MIX', 'Tanque-Mix', 0, 0);
    const agua = FLUID_PRESETS.agua;
    const oleo = FLUID_PRESETS.oleo_leve;

    tanque.fluidoConteudo = mixFluidos([{ fluido: agua, volumeL: 100 }]);
    tanque.volumeAtual = 70;
    tanque.lastQin = 50;
    tanque.lastQout = 80;
    tanque.atualizarMisturaConteudo(1, oleo, 100);

    const densidadeEsperada = ((20 * agua.densidade) + (50 * oleo.densidade)) / 70;
    approx(tanque.fluidoConteudo.densidade, densidadeEsperada, 1e-9, 'Densidade apos entrada e saida simultaneas');
    approx(tanque.fluidoConteudo.composicao[agua.nome], 20 / 70, 1e-12, 'Fracao retida de agua no tanque');
    approx(tanque.fluidoConteudo.composicao[oleo.nome], 50 / 70, 1e-12, 'Fracao retida de oleo no tanque');
});

test('propriedades da agua seguem a IAPWS de 5 a 250 C (Pvap pela IF97, rho e mu pelas correlacoes)', () => {
    // Referências calculadas com o pacote Python iapws (IAPWS-95 para rho e mu; IF97 para Psat).
    const iapws = [
        // [T °C, rho kg/m³, mu mPa·s, Psat bar]
        [5, 999.967, 1.51817, 0.008725749],
        [25, 997.048, 0.89002, 0.031697469],
        [50, 988.035, 0.54652, 0.123512704],
        [100, 958.349, 0.28158, 1.014179779],
        [150, 917.008, 0.18261, 4.761013811],
        [200, 864.658, 0.13458, 15.54671868],
        [250, 798.894, 0.10628, 39.75939071]
    ];
    iapws.forEach(([temperatura, rho, muMPaS, psatBar]) => {
        const agua = createFluidoFromProperties({ ...FLUID_PRESETS.agua });
        updateFluidoProperties(agua, { temperatura });
        // Pvap ancorado em 0,0317 bar a 25 °C (IF97: 0,031697): sobra 0,008% de deslocamento.
        approx(agua.pressaoVaporBar / psatBar, 1, 3e-4, `Pvap a ${temperatura} C`);
        approx(agua.densidade / rho, 1, 2.5e-3, `rho a ${temperatura} C`);
        approx((agua.viscosidadeDinamicaPaS * 1000) / muMPaS, 1, 1.2e-2, `mu a ${temperatura} C`);
    });
});

test('tanque conserva MASSA com entrada de outra densidade e mistura como um CSTR', () => {
    // O DWSIM acumula massa (Tank.vb); o GAAP integra volume com mistura ideal, que conserva massa.
    const tanque = new TanqueLogico('T-MASSA', 'T-MASSA', 0, 0);
    tanque.tipoTanque = 'atmosferico';
    tanque.volumeAtual = 500;
    tanque.fluidoConteudo = createFluidoFromProperties({ densidade: 1000, temperatura: 25 });
    const entrada = createFluidoFromProperties({ densidade: 800, temperatura: 25 });
    tanque.getFluidoEntradaMisturado = () => entrada;
    const massaKg = () => tanque.volumeAtual * tanque.getFluidoConteudo().densidade / 1000;

    const dt = 0.1;
    const qin = 5;
    const qout = 3;
    let massaEsperadaKg = massaKg();
    for (let i = 0; i < 1000; i += 1) {
        massaEsperadaKg += (qin * dt * 0.8) - (qout * dt * tanque.getFluidoConteudo().densidade / 1000);
        tanque.estadoHidraulico.entradaVazaoLps = qin;
        tanque.estadoHidraulico.saidaVazaoLps = qout;
        tanque.atualizarFisica(dt, tanque.getFluidoConteudo());
    }
    approx(massaKg(), massaEsperadaKg, 1e-9 * massaEsperadaKg, 'Massa no tanque (kg)');

    // CSTR: d(xV)/dt = Qin - Qout·x, com V = 500 + 2t, integrado fino (fração x do fluido de entrada).
    let x = 0;
    let volumeL = 500;
    const passos = 200000;
    const h = 100 / passos;
    for (let i = 0; i < passos; i += 1) {
        x += (h * (qin - (qout * x) - (x * (qin - qout)))) / volumeL;
        volumeL += h * (qin - qout);
    }
    approx(tanque.getFluidoConteudo().densidade, (1000 * (1 - x)) + (800 * x), 0.05, 'Densidade do conteudo (CSTR)');
});

test('fonte preserva preset custom mesmo com propriedades iguais a um preset', () => {
    const fonte = new FonteLogica('F-02', 'inlet-02', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova

    fonte.atualizarFluidoEntrada({
        nome: '\u00c1gua',
        densidade: 997,
        temperatura: 25,
        viscosidadeDinamicaPaS: 0.00089,
        pressaoVaporBar: 0.0317
    }, { presetId: 'custom' });

    assert.equal(fonte.fluidoEntradaPresetId, 'custom');
});

test('diâmetro sugerido usa vazão de projeto estável ao aplicar repetidas vezes', () => {
    const connection = new ConnectionModel({
        sourceId: 'F-01',
        targetId: 'D-01',
        designVelocityMps: 2
    });
    const initialState = {
        flowLps: 20,
        targetFlowLps: 20
    };

    const firstSuggestion = getSuggestedDiameterForConnection(connection, initialState);
    connection.diameterM = firstSuggestion;
    connection.refreshDerivedState();

    const recalculatedStateAfterApply = {
        flowLps: 12,
        targetFlowLps: 12
    };
    const secondSuggestion = getSuggestedDiameterForConnection(connection, recalculatedStateAfterApply);

    approx(connection.designFlowLps, 20, 1e-12, 'Vazão de referência preservada');
    approx(secondSuggestion, firstSuggestion, 1e-12, 'Diâmetro sugerido deve permanecer estável');

    connection.designFlowLps = getCurrentDesignFlowCandidateLps(connection, {
        flowLps: 8,
        targetFlowLps: 14
    });
    const updatedSuggestion = getSuggestedDiameterForConnection(connection, recalculatedStateAfterApply);

    approx(connection.designFlowLps, 14, 1e-12, 'Vazão de referência pode ser atualizada explicitamente pela vazão alvo atual');
    approx(updatedSuggestion, diameterFromFlowVelocity(14, 2), 1e-12, 'Diâmetro sugerido deve refletir a nova vazão de projeto');
});

// Atuador padrão (DWSIM) é instantâneo; os testes de rampa ligam o modo "atuador de bancada real".
const CONTEXTO_ATUADOR_BANCADA = () => ({ isRunning: true, usarAtuadorBancadaReal: true });

test('tempo de curso e rampa aceitam zero e respeitam a escala configurada', () => {
    const valvula = new ValvulaLogica('V-01', 'V-01', 0, 0);
    valvula.setSimulationContextProvider(CONTEXTO_ATUADOR_BANCADA);
    valvula.aberturaEfetiva = 0;
    valvula.grauAbertura = 100;
    valvula.tempoCursoSegundos = 10;
    valvula.atualizarDinamica(1);
    approx(valvula.aberturaEfetiva, 10, 1e-9, 'Tempo de curso da válvula');

    valvula.aberturaEfetiva = 20;
    valvula.grauAbertura = 70;
    valvula.tempoCursoSegundos = 10;
    valvula.atualizarDinamica(2);
    approx(valvula.aberturaEfetiva, 40, 1e-9, 'Tempo de curso em deslocamento parcial da válvula');

    valvula.grauAbertura = 0;
    valvula.atualizarDinamica(3);
    approx(valvula.aberturaEfetiva, 10, 1e-9, 'Tempo de curso no fechamento parcial da válvula');

    valvula.tempoCursoSegundos = 0;
    valvula.atualizarDinamica(0.5);
    approx(valvula.aberturaEfetiva, 0, 1e-9, 'Tempo de curso zero da válvula');

    const bomba = new BombaLogica('B-01', 'B-01', 0, 0);
    bomba.setSimulationContextProvider(CONTEXTO_ATUADOR_BANCADA);
    bomba.acionamentoEfetivo = 0;
    bomba.grauAcionamento = 100;
    bomba.tempoRampaSegundos = 4;
    bomba.atualizarDinamica(1);
    approx(bomba.acionamentoEfetivo, 25, 1e-9, 'Tempo de rampa da bomba');

    bomba.tempoRampaSegundos = 0;
    bomba.atualizarDinamica(0.2);
    approx(bomba.acionamentoEfetivo, 100, 1e-9, 'Tempo de rampa zero da bomba');
});

test('dinamica transitoria nao avanca quando o passo de tempo e zero', () => {
    approx(smoothFirstOrder(2, 10, 0, 1), 2, 1e-12, 'Suavizacao de primeira ordem deve preservar estado em dt zero');
    approx(smoothFirstOrder(2, 10, -0.1, 1), 2, 1e-12, 'Suavizacao de primeira ordem deve ignorar dt negativo');
});

test('característica da válvula altera capacidade hidráulica na mesma abertura', () => {
    const valvula = new ValvulaLogica('V-02', 'V-02', 0, 0);
    valvula.aberturaEfetiva = 50;
    valvula.cv = 10;
    valvula.perdaLocalK = 1;
    valvula.rangeabilidade = 30;

    const parametrosPorTipo = (tipo) => {
        valvula.tipoCaracteristica = tipo;
        return valvula.getParametrosHidraulicos();
    };

    const igualPorcentagem = parametrosPorTipo('equal_percentage');
    const linear = parametrosPorTipo('linear');
    const aberturaRapida = parametrosPorTipo('quick_opening');

    assert.ok(
        igualPorcentagem.characteristicFactor < linear.characteristicFactor
            && linear.characteristicFactor < aberturaRapida.characteristicFactor,
        'As características devem gerar fatores de abertura diferentes'
    );
    assert.ok(
        igualPorcentagem.effectiveCv < linear.effectiveCv
            && linear.effectiveCv < aberturaRapida.effectiveCv,
        'A característica deve alterar o Cv efetivo usado pela simulação'
    );
    assert.ok(
        igualPorcentagem.hydraulicAreaM2 < linear.hydraulicAreaM2
            && linear.hydraulicAreaM2 < aberturaRapida.hydraulicAreaM2,
        'A característica deve alterar a área hidráulica efetiva'
    );
    assert.ok(
        igualPorcentagem.localLossCoeff > linear.localLossCoeff
            && linear.localLossCoeff > aberturaRapida.localLossCoeff,
        'A característica deve alterar a perda local efetiva'
    );
});

test('valvula com abertura subvisual fecha hidraulicamente', () => {
    const valvula = new ValvulaLogica('V-fechamento', 'V-fechamento', 0, 0);

    valvula.aberturaEfetiva = 0.01;
    valvula.grauAbertura = 0.01;

    const parametros = valvula.getParametrosHidraulicos();

    assert.equal(valvula.getAberturaNormalizadaAtual(), 0);
    assert.equal(parametros.opening, 0);
    assert.equal(parametros.effectiveCv, 0);
    assert.equal(parametros.hydraulicAreaM2, 0);
    assert.ok(parametros.localLossCoeff >= 1e6, 'Válvula subvisual deve se comportar como fechamento real');

    valvula.aplicarControleNivel({ abertura: 0.01, intensidade: 0.0001, ownerId: 'T-01' });
    assert.equal(valvula.grauAbertura, 0, 'Comando de set point arredondado para 0.0% deve virar fechamento real');

    valvula.aberturaEfetiva = 0.01;
    valvula.atualizarDinamica(0.1);
    assert.equal(valvula.aberturaEfetiva, 0);
});

test('valvula aberta com K zero aplica apenas a perda física do Cv', () => {
    const valvula = new ValvulaLogica('V-zero', 'V-zero', 0, 0);
    valvula.aplicarPerfilCaracteristica('custom');
    valvula.setCoeficienteVazao(250);
    valvula.setCoeficientePerda(0);
    valvula.setTipoCaracteristica('linear');
    valvula.aberturaEfetiva = 100;

    const parametros = valvula.getParametrosHidraulicos();

    // Convenção do DWSIM: Kv = Cv/1,16 e SG = ρ/1000 (Valve.vb).
    approx(parametros.localLossCoeff, 1.409972586742511, 1e-12, 'Perda local deve vir apenas do Cv efetivo');
    assert.ok(parametros.localLossCoeff > 1, 'Cv 250 deve representar uma restrição física finita');

    valvula.setCoeficienteVazao(800);
    const parametrosCvAlto = valvula.getParametrosHidraulicos();
    assert.ok(parametrosCvAlto.localLossCoeff < parametros.localLossCoeff, 'Cv maior deve reduzir a perda da válvula');
});

test('perda de estrangulamento da valvula e opcional e separada do Cv', () => {
    const valvula = new ValvulaLogica('V-throttle', 'V-throttle', 0, 0);
    valvula.aplicarPerfilCaracteristica('custom');
    valvula.setCoeficienteVazao(280);
    valvula.setCoeficientePerda(0);
    valvula.setTipoCaracteristica('quick_opening');
    valvula.aberturaEfetiva = 50;

    const semEstrangulamento = valvula.getParametrosHidraulicos();
    assert.equal(valvula.considerarPerdaEstrangulamento, false);
    approx(semEstrangulamento.appliedThrottlingLoss, 0, 1e-12, 'Estrangulamento desligado nao soma K');
    approx(
        semEstrangulamento.localLossCoeff,
        semEstrangulamento.lossFromCv,
        1e-12,
        'Modo padrao usa Cv efetivo sem K extra de estrangulamento'
    );

    assert.equal(valvula.setConsiderarPerdaEstrangulamento(true), true);
    const comEstrangulamento = valvula.getParametrosHidraulicos();
    approx(
        comEstrangulamento.appliedThrottlingLoss,
        comEstrangulamento.throttlingLoss,
        1e-12,
        'Toggle ligado aplica o K de estrangulamento calculado'
    );
    approx(
        comEstrangulamento.localLossCoeff,
        comEstrangulamento.lossFromCv + comEstrangulamento.throttlingLoss,
        1e-12,
        'K total soma Cv e estrangulamento quando habilitado'
    );
    assert.ok(
        comEstrangulamento.localLossCoeff > semEstrangulamento.localLossCoeff,
        'Estrangulamento habilitado aumenta a restricao'
    );
});

test('coeficiente da valvula alterna entre Cv e Kv sem mudar a fisica', () => {
    const valvula = new ValvulaLogica('V-unidade', 'V-unidade', 0, 0);
    valvula.aplicarPerfilCaracteristica('custom');
    valvula.setCoeficientePerda(0);
    valvula.setTipoCaracteristica('linear');
    valvula.aberturaEfetiva = 100;

    assert.equal(valvula.getUnidadeCoeficienteVazao(), VALVE_FLOW_COEFFICIENT_UNITS.CV);
    assert.equal(valvula.setCoeficienteVazao(280), true);
    approx(valvula.cv, 280, 1e-12, 'Cv canonico inicial');
    approx(valvula.getCoeficienteVazaoNaUnidade('kv'), cvToKv(280), 1e-12, 'Valor equivalente em Kv');

    const perdaAntes = valvula.getParametrosHidraulicos().localLossCoeff;
    assert.equal(valvula.setUnidadeCoeficienteVazao('kv'), true);

    approx(valvula.cv, 280, 1e-12, 'Trocar unidade nao altera Cv canonico');
    approx(valvula.getCoeficienteVazaoNaUnidade(), cvToKv(280), 1e-12, 'Display em Kv');
    approx(valvula.getParametrosHidraulicos().localLossCoeff, perdaAntes, 1e-12, 'Trocar unidade nao muda perda');

    assert.equal(valvula.setCoeficienteVazao(280, { unidade: 'kv' }), true);
    approx(valvula.cv, kvToCv(280), 1e-12, 'Entrada em Kv vira Cv canonico');
    approx(valvula.getCoeficienteVazaoNaUnidade(), 280, 1e-12, 'Display preserva valor digitado em Kv');

    assert.equal(valvula.setCoeficienteVazaoCv(280), true);
    approx(valvula.cv, 280, 1e-12, 'API explicita em Cv independe da unidade exibida');
    approx(valvula.getCoeficienteVazaoNaUnidade(), cvToKv(280), 1e-12, 'Display volta ao equivalente em Kv');
});

test('diagnostico de dimensionamento da valvula sugere liberar passagem quando ha gargalo', () => {
    const valvula = new ValvulaLogica('V-sizing', 'V-sizing', 0, 0);
    const valvulaIsolada = new ValvulaLogica('V-sizing-other', 'V-sizing-other', 0, 0);
    [valvula, valvulaIsolada].forEach((item) => {
        item.aplicarPerfilCaracteristica('custom');
        item.setCoeficienteVazao(18);
        item.setCoeficientePerda(12);
        item.setTipoCaracteristica('linear');
        item.setAbertura(100);
        item.aberturaEfetiva = 100;
        item.fluxoReal = 18;
        item.pressaoEntradaAtualBar = 1.2;
        item.pressaoSaidaAtualBar = 0.2;
        item.deltaPAtualBar = 1.0;
    });

    const diagnostico = valvula.getDiagnosticoDimensionamento();

    assert.equal(diagnostico.status, 'undersized');
    assert.equal(diagnostico.ativo, true);
    assert.ok(diagnostico.cvSugerido > valvula.cv, 'Cv sugerido deve aumentar a capacidade da valvula');
    assert.ok(diagnostico.perdaLocalKSugerida < valvula.perdaLocalK, 'K sugerido deve reduzir perda localizada');

    const resultado = valvula.aplicarAjusteDimensionamento();
    assert.equal(resultado.aplicado, true);
    assert.equal(valvula.perfilCaracteristica, 'custom');
    assert.ok(valvula.cv > 18, 'Ajuste deve aumentar Cv');
    assert.ok(valvula.perdaLocalK < 12, 'Ajuste deve reduzir K');
    approx(valvulaIsolada.cv, 18, 1e-12, 'Cv de outra valvula nao deve mudar');
    approx(valvulaIsolada.perdaLocalK, 12, 1e-12, 'K de outra valvula nao deve mudar');
});

test('diagnostico da valvula nao confunde perda fisica do Cv com K manual', () => {
    const valvula = new ValvulaLogica('V-sizing-ok', 'V-sizing-ok', 0, 0);

    valvula.aplicarPerfilCaracteristica('equal_percentage');
    valvula.setCoeficientePerda(0);
    valvula.setAbertura(100);
    valvula.aberturaEfetiva = 100;
    valvula.fluxoReal = 31.1 / 3.6;
    valvula.pressaoEntradaAtualBar = 0.45;
    valvula.pressaoSaidaAtualBar = 0.3996;
    valvula.deltaPAtualBar = 0.0504;

    const diagnostico = valvula.getDiagnosticoDimensionamento();

    assert.equal(diagnostico.status, 'ok');
    assert.equal(diagnostico.ativo, false);
    assert.equal(diagnostico.perdaLocalKAtual, 0);
    assert.ok(diagnostico.perdaLocalTotalK > diagnostico.perdaLocalAjustavelK);
});

test('diagnostico da valvula usa a pressao ABSOLUTA de entrada na razao dP/P1 (IEC 60534-2-1)', () => {
    const diagnosticar = (entradaBarg, saidaBarg) => {
        const valvula = new ValvulaLogica('V-sizing-abs', 'V-sizing-abs', 0, 0);
        valvula.aplicarPerfilCaracteristica('linear');
        valvula.setCoeficientePerda(0);
        valvula.setAbertura(90);
        valvula.aberturaEfetiva = 90;
        valvula.fluxoReal = 5;
        valvula.pressaoEntradaAtualBar = entradaBarg;
        valvula.pressaoSaidaAtualBar = saidaBarg;
        valvula.deltaPAtualBar = entradaBarg - saidaBarg;
        return valvula.getDiagnosticoDimensionamento();
    };
    const patm = 1.01325;

    // Linha de baixa pressao: 0,1 bar de queda sobre 1,11 bar absolutos (antes: 0,1/0,1 = 100%).
    const baixa = diagnosticar(0.1, 0);
    approx(baixa.fracaoQuedaPressao, 0.1 / (0.1 + patm), 1e-12, 'Fracao com entrada a 0,1 bar manométrica');
    assert.equal(baixa.status, 'attention');

    // Vacuo: entrada a -0,5 bar manométrica (0,513 bar abs); antes a entrada era cortada em 0.
    const vacuo = diagnosticar(-0.5, -0.8);
    approx(vacuo.fracaoQuedaPressao, 0.3 / (patm - 0.5), 1e-12, 'Fracao com entrada em vacuo');
    approx(vacuo.quedaPressaoAlvoBar, Math.max(0.03, (patm - 0.5) * 0.18), 1e-12, 'Queda alvo sobre a pressao absoluta');
});

test('diagnostico da valvula fica silencioso quando a abertura alta vem do set point', () => {
    const valvula = new ValvulaLogica('V-sizing-sp', 'V-sizing-sp', 0, 0);

    valvula.aplicarPerfilCaracteristica('custom');
    valvula.setCoeficienteVazao(18);
    valvula.setCoeficientePerda(12);
    valvula.aplicarControleNivel({ abertura: 100, ownerId: 'T-01' });
    valvula.aberturaEfetiva = 100;
    valvula.fluxoReal = 18;
    valvula.pressaoEntradaAtualBar = 1.2;
    valvula.pressaoSaidaAtualBar = 0.2;
    valvula.deltaPAtualBar = 1.0;

    const diagnostico = valvula.getDiagnosticoDimensionamento();
    const ajuste = valvula.aplicarAjusteDimensionamento();

    assert.equal(diagnostico.status, 'controlled');
    assert.equal(diagnostico.statusFisico, 'undersized');
    assert.equal(diagnostico.ativo, false);
    assert.equal(diagnostico.suprimidoPorSetpoint, true);
    assert.equal(ajuste.aplicado, false);
});

test('perfis da válvula aplicam propriedades e modo personalizado libera edição fina', () => {
    const valvula = new ValvulaLogica('V-03', 'V-03', 0, 0);
    valvula.setSimulationContextProvider(CONTEXTO_ATUADOR_BANCADA);
    const perfilRapido = VALVE_PROFILE_DEFINITIONS.quick_opening;

    assert.equal(valvula.aplicarPerfilCaracteristica('quick_opening'), true);
    assert.equal(valvula.perfilCaracteristica, 'quick_opening');
    assert.equal(valvula.tipoCaracteristica, perfilRapido.tipoCaracteristica);
    approx(valvula.cv, perfilRapido.cv, 1e-12, 'Cv do perfil de abertura rápida');
    approx(valvula.perdaLocalK, perfilRapido.perdaLocalK, 1e-12, 'K do perfil de abertura rápida');
    assert.equal(
        valvula.considerarPerdaEstrangulamento,
        perfilRapido.considerarPerdaEstrangulamento,
        'Modo de estrangulamento do perfil de abertura rapida'
    );
    assert.equal(valvula.rangeabilidade, perfilRapido.rangeabilidade);
    assert.equal(valvula.tempoCursoSegundos, perfilRapido.tempoCursoSegundos);

    valvula.aberturaEfetiva = 0;
    valvula.grauAbertura = 100;
    valvula.atualizarDinamica(1);
    approx(
        valvula.aberturaEfetiva,
        100 / perfilRapido.tempoCursoSegundos,
        1e-9,
        'Perfil de abertura rápida deve influenciar o tempo de curso'
    );

    assert.equal(valvula.aplicarPerfilCaracteristica('custom'), true);
    assert.equal(valvula.perfilCaracteristica, 'custom');
    assert.equal(valvula.setCoeficienteVazao(12), true);
    assert.equal(valvula.setCoeficientePerda(0.6), true);
    assert.equal(valvula.setTipoCaracteristica('linear'), true);
    assert.equal(valvula.setRangeabilidade(80), true);
    assert.equal(valvula.setTempoCurso(2), true);

    assert.equal(valvula.perfilCaracteristica, 'custom');
    approx(valvula.cv, 12, 1e-12, 'Cv personalizado');
    approx(valvula.perdaLocalK, 0.6, 1e-12, 'K personalizado');
    assert.equal(valvula.tipoCaracteristica, 'linear');
    assert.equal(valvula.rangeabilidade, 80);
    assert.equal(valvula.tempoCursoSegundos, 2);
});

test('controle de nível modula abertura sem redesenhar Cv ou K da válvula', () => {
    const valvula = new ValvulaLogica('V-04', 'V-04', 0, 0);

    valvula.aplicarPerfilCaracteristica('custom');
    valvula.setCoeficienteVazao(7);
    valvula.setCoeficientePerda(1.3);
    valvula.setConsiderarPerdaEstrangulamento(true);
    valvula.setTipoCaracteristica('equal_percentage');
    valvula.setRangeabilidade(120);
    valvula.setTempoCurso(1.5);

    valvula.aplicarControleNivel({
        abertura: 20,
        intensidade: 0.2,
        ownerId: 'T-01'
    });
    assert.equal(valvula.perfilCaracteristica, 'custom');
    approx(valvula.cv, 7, 1e-12, 'Cv de projeto deve permanecer local e fixo durante o PA');
    approx(valvula.perdaLocalK, 1.3, 1e-12, 'K de projeto deve permanecer local e fixo durante o PA');
    assert.equal(valvula.considerarPerdaEstrangulamento, true, 'Modo de estrangulamento permanece local durante o PA');
    assert.equal(valvula.tipoCaracteristica, 'equal_percentage');
    assert.equal(valvula.rangeabilidade, 120);
    assert.equal(valvula.tempoCursoSegundos, 1.5);
    assert.equal(valvula.grauAbertura, 20);

    valvula.aplicarControleNivel({
        abertura: 50,
        intensidade: 0.5,
        ownerId: 'T-01'
    });
    assert.equal(valvula.perfilCaracteristica, 'custom');
    approx(valvula.cv, 7, 1e-12, 'Aumento de demanda deve atuar pela abertura, nao por Cv global');
    approx(valvula.perdaLocalK, 1.3, 1e-12, 'Aumento de demanda nao deve reduzir K automaticamente');
    assert.equal(valvula.considerarPerdaEstrangulamento, true, 'Aumento de demanda nao altera modo de estrangulamento');
    assert.equal(valvula.grauAbertura, 50);

    valvula.aplicarControleNivel({
        abertura: 90,
        intensidade: 0.9,
        ownerId: 'T-01'
    });
    assert.equal(valvula.perfilCaracteristica, 'custom');
    assert.equal(valvula.tipoCaracteristica, 'equal_percentage');
    assert.equal(valvula.tempoCursoSegundos, 1.5);
    approx(valvula.cv, 7, 1e-12, 'Alta demanda tambem nao deve reforcar Cv automaticamente');
    approx(valvula.perdaLocalK, 1.3, 1e-12, 'Alta demanda tambem nao deve reduzir K automaticamente');
    assert.equal(valvula.considerarPerdaEstrangulamento, true, 'Alta demanda nao altera modo de estrangulamento');
    assert.equal(valvula.grauAbertura, 90);

    valvula.liberarControleNivel('T-01');

    assert.equal(valvula.perfilCaracteristica, 'custom');
    approx(valvula.cv, 7, 1e-12, 'Cv restaurado após liberar controle de nível');
    approx(valvula.perdaLocalK, 1.3, 1e-12, 'K restaurado após liberar controle de nível');
    assert.equal(valvula.considerarPerdaEstrangulamento, true, 'Modo de estrangulamento restaurado apos liberar controle de nivel');
    assert.equal(valvula.tipoCaracteristica, 'equal_percentage');
    assert.equal(valvula.rangeabilidade, 120);
    assert.equal(valvula.tempoCursoSegundos, 1.5);
});

test('perfil da valvula pode mudar durante controle de nivel e permanece apos liberar PA', () => {
    const valvula = new ValvulaLogica('V-profile-sp', 'V-profile-sp', 0, 0);

    valvula.aplicarPerfilCaracteristica('linear');
    valvula.setAbertura(35);
    valvula.aplicarControleNivel({ abertura: 80, ownerId: 'T-01' });

    assert.equal(valvula.estaControladaPorSetpoint(), true);
    assert.equal(valvula.grauAbertura, 80);
    assert.equal(valvula.aplicarPerfilCaracteristica('quick_opening'), true);
    assert.equal(valvula.perfilCaracteristica, 'quick_opening');
    assert.equal(valvula.tipoCaracteristica, 'quick_opening');
    approx(valvula.cv, VALVE_PROFILE_DEFINITIONS.quick_opening.cv, 1e-12, 'Perfil escolhido durante PA altera Cv de projeto');

    valvula.liberarControleNivel('T-01');

    assert.equal(valvula.estaControladaPorSetpoint(), false);
    assert.equal(valvula.grauAbertura, 35, 'Liberar PA restaura a abertura manual');
    assert.equal(valvula.perfilCaracteristica, 'quick_opening', 'Perfil escolhido pelo usuario durante PA deve persistir');
    assert.equal(valvula.tipoCaracteristica, 'quick_opening');
    approx(valvula.cv, VALVE_PROFILE_DEFINITIONS.quick_opening.cv, 1e-12);
});

test('controle de nível atua nas válvulas e mantem bomba operacional em 100%', () => {
    const engine = createEngine();
    engine.isRunning = true;

    const fonte = new FonteLogica('F-SP', 'Entrada-SP', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const bomba = new BombaLogica('B-SP', 'Bomba-SP', 80, 0);
    const tanque = new TanqueLogico('T-SP', 'Tanque-SP', 160, 0);
    const valvula = new ValvulaLogica('V-SP', 'Valvula-SP', 240, 0);

    fonte.conectarSaida(bomba);
    bomba.conectarSaida(tanque);
    tanque.conectarSaida(valvula);
    [fonte, bomba, tanque, valvula].forEach((component) => engine.add(component));

    bomba.grauAcionamento = 35;
    bomba.acionamentoEfetivo = 35;
    tanque.capacidadeMaxima = 1000;
    tanque.volumeAtual = 800;
    tanque.setpoint = 50;

    const resultado = tanque.setSetpointAtivo(true);
    assert.equal(resultado.ativado, true);
    assert.equal(engine.isBombaBloqueadaPorSetpoint(bomba), true);
    assert.equal(tanque.isBombaControladaPorSetpoint(bomba), true);
    assert.equal(bomba.grauAcionamento, 35, 'Ativar set point não deve sobrescrever o comando manual armazenado');
    assert.equal(bomba.getAcionamentoAlvo(), 100, 'Bomba associada ao set point deve operar com alvo fixo de 100%');

    tanque._rodarControlador(0.1);
    bomba.atualizarDinamica(0.8);

    assert.equal(valvula.estaControladaPorSetpoint(), true, 'A válvula deve ficar sob controle do set point');
    assert.ok(valvula.grauAbertura > 0, 'O PI deve modular a válvula de saída para reduzir nível alto');
    assert.equal(bomba.grauAcionamento, 35, 'Rodar o PI não deve alterar parametros da bomba');
    assert.ok(bomba.acionamentoEfetivo > 35, 'A dinâmica da bomba deve caminhar para 100% enquanto o set point está ativo');

    assert.equal(bomba.setAcionamento(20), false);
    assert.equal(bomba.grauAcionamento, 35, 'A bomba não deve aceitar comando manual enquanto está fixa em 100% pelo set point');
    assert.equal(bomba.getAcionamentoAlvo(), 100);

    tanque.setSetpointAtivo(false);
    assert.equal(engine.isBombaBloqueadaPorSetpoint(bomba), false);
    assert.equal(valvula.estaControladaPorSetpoint(), false, 'A valvula deve sair do bloqueio do set point');
    assert.equal(valvula.grauAbertura, 0, 'Ao desligar o set point, a valvula volta para a abertura manual fechada');
    assert.equal(valvula.aberturaEfetiva, 0, 'Ao desligar o set point, a abertura efetiva manual tambem e restaurada');
    assert.equal(bomba.getAcionamentoAlvo(), 35, 'Ao desligar o set point, o alvo volta ao comando manual preservado');
    assert.equal(bomba.setAcionamento(20), true);
    assert.equal(bomba.grauAcionamento, 20, 'Ao desligar o set point, a bomba volta a aceitar comando manual');
});

test('fator de cavitação da bomba permanece finito com NPSHa inválido', () => {
    const bomba = new BombaLogica('B-NPSH', 'B-NPSH', 0, 0);

    approx(bomba.calcularFatorCavitacao(3, 2.5), 1, 1e-12, 'NPSHa suficiente não limita a bomba');
    approx(bomba.calcularFatorCavitacao(-1, 2.5), 0, 1e-12, 'NPSHa negativo deve zerar sem NaN');
    approx(bomba.calcularFatorCavitacao(Number.NaN, 2.5), 0, 1e-12, 'NPSHa inválido deve zerar sem NaN');
    // Piso igual ao da curva de NPSHr (0,02 m): margem positiva não cavita.
    approx(bomba.calcularFatorCavitacao(0.04, 0.03), 1, 1e-12, 'NPSHa acima de NPSHr pequeno não cavita');
});

test('eficiencia reportada pela bomba e a da curva do grafico, sem passar do eta maximo', () => {
    const bomba = new BombaLogica('B-eta', 'B-eta', 0, 0);
    bomba.acionamentoEfetivo = 100;
    for (const etaMax of [0.78, 0.30, 0.20, 0.15]) {
        bomba.eficienciaHidraulica = etaMax;
        for (const acionamento of [100, 3, 0]) {
            bomba.acionamentoEfetivo = acionamento;
            for (const q of [0, 10, 32.4, 45, 90]) {
                const eta = bomba.getEficienciaInstantanea(q);
                approx(eta, bomba.getCurvaEficiencia(q, acionamento / 100), 1e-12,
                    `eta(${q} L/s, ${acionamento}%) com eta max ${etaMax}`);
                assert.ok(eta <= etaMax + 1e-12, `eta ${eta} acima do maximo ${etaMax} em ${q} L/s, ${acionamento}%`);
            }
        }
    }
});

test('carga instantanea da bomba segue a mesma curva usada pelo solver', () => {
    const bomba = new BombaLogica('B-curve', 'B-curve', 0, 0);

    bomba.vazaoNominal = 40;
    bomba.pressaoMaxima = 4;
    bomba.acionamentoEfetivo = 100;
    bomba.fluxoReal = bomba.vazaoNominal;
    bomba.npshDisponivelM = 20;
    bomba.fatorCavitacaoAtual = 1;
    bomba.recalcularMetricasDerivadasCurva();

    approx(
        bomba.cargaGeradaBar,
        bomba.getCurvaPressaoBar(bomba.fluxoReal, bomba.getDriveAtual()),
        1e-12,
        'A bomba nao deve manter carga escondida quando a curva de pressao ja chegou a zero'
    );
});

test('curva da bomba reflete alteração de NPSHr sem esconder a mudança pela escala', () => {
    const bomba = new BombaLogica('B-02', 'B-02', 0, 0);

    bomba.npshRequeridoM = 2.5;
    bomba.recalcularMetricasDerivadasCurva();
    const curvaBase = buildPumpCurveDatasets(bomba);

    bomba.npshRequeridoM = 5;
    bomba.recalcularMetricasDerivadasCurva();
    const curvaAjustada = buildPumpCurveDatasets(bomba);

    assert.equal(bomba.npshRequeridoAtualM, 5);
    assert.ok(curvaAjustada.npshPoints.at(-1).y > curvaBase.npshPoints.at(-1).y);
    assert.equal(curvaBase.npshAxisMax, curvaAjustada.npshAxisMax);
});

test('ponto de operacao acima da vazao nominal fica dentro do grafico e sinalizado', () => {
    const bomba = new BombaLogica('P-01', 'P-01', 0, 0);
    bomba.vazaoNominal = 45;
    bomba.pressaoMaxima = 5;
    bomba.npshRequeridoM = 2.5;
    bomba.npshDisponivelM = 6;
    bomba.grauAcionamento = 100;
    bomba.acionamentoEfetivo = 100;
    bomba.fluxoReal = 169.7 / 3.6; // 169,7 m3/h, acima da nominal de 162 m3/h
    bomba.recalcularMetricasDerivadasCurva();

    const datasets = buildPumpCurveDatasets(bomba);
    approx(datasets.flowAxisMax, toDisplayValue('flow', 45), 1e-9, 'Eixo X deve ficar na vazao nominal, nao esticar ate a vazao atual');

    const carga = buildOperationPoint(bomba, datasets, 'yHead');
    assert.ok(carga.realY < 0, 'Acima da nominal a carga da curva e negativa (dissipacao)');
    assert.equal(carga.y, 0, 'Carga negativa deve ser exibida no piso do eixo, nao sumir abaixo dele');
    assert.equal(carga.x, datasets.flowAxisMax, 'Vazao acima da nominal deve ser exibida na borda do eixo X');
    assert.equal(carga.clamped, true, 'Ponto clampado deve ser sinalizado');

    const npsh = buildOperationPoint(bomba, datasets, 'yNpsh');
    assert.equal(npsh.x, datasets.flowAxisMax, 'NPSHr no modo NPSH tambem fica na borda do eixo X');
    approx(npsh.y, datasets.npshPoints.at(-1).y, 1e-9, 'NPSHr exibido deve coincidir com o fim da curva de NPSHr');
    assert.ok(npsh.realX > datasets.flowAxisMax, 'Valor real da vazao preservado para o tooltip');
});

test('ponto de operacao dentro da curva nao e sinalizado nem deslocado', () => {
    const bomba = new BombaLogica('P-02', 'P-02', 0, 0);
    bomba.vazaoNominal = 45;
    bomba.pressaoMaxima = 5;
    bomba.grauAcionamento = 100;
    bomba.acionamentoEfetivo = 100;
    bomba.npshDisponivelM = 6;
    bomba.fluxoReal = 30;
    bomba.recalcularMetricasDerivadasCurva();

    const datasets = buildPumpCurveDatasets(bomba);
    const op = buildOperationPoint(bomba, datasets, 'yHead');
    assert.equal(op.clamped, false);
    approx(op.x, toDisplayValue('flow', 30), 1e-9, 'Vazao dentro da curva deve ser plotada sem ajuste');
    approx(op.y, datasets.currentHead, 1e-9, 'Carga positiva deve ser plotada no valor real');
    assert.ok(op.y > 0);
});

test('bomba parada plota o ponto de operacao em (0, 0) no modo carga', () => {
    const bomba = new BombaLogica('P-03', 'P-03', 0, 0);
    bomba.vazaoNominal = 45;
    bomba.pressaoMaxima = 5;
    bomba.grauAcionamento = 0;
    bomba.acionamentoEfetivo = 0;
    bomba.fluxoReal = 0;
    bomba.recalcularMetricasDerivadasCurva();

    const datasets = buildPumpCurveDatasets(bomba);
    const op = buildOperationPoint(bomba, datasets, 'yHead');
    assert.deepEqual([op.x, op.y], [0, 0]);
    assert.equal(op.clamped, false);
});

test('diagnóstico de saturação dimensiona bomba sem ajustar fonte de entrada', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-01', 'Entrada-01', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const bomba = new BombaLogica('B-01', 'Bomba-01', 80, 0);
    const tanque = new TanqueLogico('T-01', 'Tanque-01', 160, 0);
    tanque.tipoTanque = 'atmosferico';
    const valvula = new ValvulaLogica('V-01', 'Valvula-01', 240, 0);

    fonte.conectarSaida(bomba);
    bomba.conectarSaida(tanque);
    tanque.conectarSaida(valvula);
    [fonte, bomba, tanque, valvula].forEach((component) => engine.add(component));

    tanque.capacidadeMaxima = 1000;
    tanque.volumeAtual = 800;
    tanque.alturaUtilMetros = 2.4;
    tanque.alturaBocalEntradaM = 1.0;
    tanque.alturaBocalSaidaM = 0.2;
    tanque.setpoint = 50;
    tanque.lastQin = 20;
    tanque.lastQout = 10;
    tanque.setpointAtivo = true;
    tanque._ultimoEstadoControle = { u: -1, erro: -0.3 };
    fonte.pressaoFonteBar = 1.5;
    bomba.vazaoNominal = 45;
    bomba.pressaoMaxima = 5;

    const densidade = engine.fluidoOperante.densidade;
    const pressaoSaidaAtualAtiva = pressureFromHeadBar(1.92 - 0.2, densidade);
    const pressaoSaidaSetpointAtiva = pressureFromHeadBar(1.2 - 0.2, densidade);
    const vazaoSetpointAtiva = 10 * Math.sqrt(pressaoSaidaSetpointAtiva / pressaoSaidaAtualAtiva);

    const resumoAtivo = tanque.getResumoAjustePressaoSetpoint(engine.fluidoOperante, true);
    approx(resumoAtivo.vazaoSaidaLimiteSetpointLps, vazaoSetpointAtiva, 1e-9, 'Vazão limite no set point com altura relativa');
    assert.equal(resumoAtivo.autoAjustavel, true);
    assert.deepEqual(resumoAtivo.ajustesFonte, []);
    assert.equal(resumoAtivo.ajustesBomba.length, 1);
    approx(
        resumoAtivo.ajustesBomba[0].vazaoNominalRecomendadaLps,
        vazaoSetpointAtiva * 0.98,
        1e-9,
        'Bomba deve ser dimensionada abaixo da capacidade de saída no set point'
    );
    tanque._atualizarAlertaSaturacao(engine.fluidoOperante, 0.1);
    assert.equal(tanque.alertaSaturacao, null, 'Alerta nao deve aparecer em um transiente curto de saturacao');
    for (let i = 0; i < 14; i += 1) {
        tanque._atualizarAlertaSaturacao(engine.fluidoOperante, 0.1);
    }
    assert.equal(tanque.alertaSaturacao?.ativo, true, 'Alerta deve usar a capacidade de saída estimada no nível do set point');

    tanque.lastQin = 10;
    tanque.lastQout = 12;
    tanque._atualizarAlertaSaturacao(engine.fluidoOperante);
    assert.equal(tanque.alertaSaturacao, null, 'Alerta não deve aparecer durante drenagem transitória em direção ao set point');
    tanque.lastQin = 20;
    tanque.lastQout = 10;

    const pressaoSaidaAtualSemAltura = pressureFromHeadBar(1.92, densidade);
    const pressaoSaidaSetpointSemAltura = pressureFromHeadBar(1.2, densidade);
    const vazaoSetpointSemAltura = 10 * Math.sqrt(pressaoSaidaSetpointSemAltura / pressaoSaidaAtualSemAltura);

    const resumoSemAltura = tanque.getResumoAjustePressaoSetpoint(engine.fluidoOperante, false);
    approx(resumoSemAltura.pressaoBaseEntradaSetpointBar, 0, 1e-9, 'Contrapressão de entrada sem altura relativa');
    approx(resumoSemAltura.vazaoSaidaLimiteSetpointLps, vazaoSetpointSemAltura, 1e-9, 'Vazão limite no set point sem altura relativa');
    assert.equal(resumoSemAltura.autoAjustavel, true);
    approx(
        resumoSemAltura.ajustesBomba[0].vazaoNominalRecomendadaLps,
        vazaoSetpointSemAltura * 0.98,
        1e-9,
        'Dimensionamento também deve existir sem altura relativa'
    );

    engine.usarAlturaRelativa = false;
    const resultado = tanque.aplicarAjustePressaoSetpoint();

    assert.equal(resultado.aplicado, true);
    assert.equal(resultado.quantidadeBombas, 1);
    approx(bomba.vazaoNominal, vazaoSetpointSemAltura * 0.98, 1e-9, 'Vazão nominal da bomba deve receber o dimensionamento');
    approx(bomba.pressaoMaxima, 5, 1e-12, 'Pressão máxima já suficiente deve ser preservada');
    approx(fonte.pressaoFonteBar, 1.5, 1e-12, 'Pressão da fonte deve permanecer manual');
});

test('diagnóstico de saturação em tanque aberto sem coluna de líquido não zera a vazão de saída', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-01', 'Entrada-01', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const tanque = new TanqueLogico('T-01', 'Tanque-01', 160, 0);
    tanque.tipoTanque = 'atmosferico';
    tanque.considerarColunaLiquido = false;
    const valvula = new ValvulaLogica('V-01', 'Valvula-01', 240, 0);

    fonte.conectarSaida(tanque);
    tanque.conectarSaida(valvula);
    [fonte, tanque, valvula].forEach((component) => engine.add(component));

    tanque.capacidadeMaxima = 1000;
    tanque.volumeAtual = 800;
    tanque.setpoint = 50;
    tanque.lastQin = 20;
    tanque.lastQout = 10;
    tanque.setpointAtivo = true;
    tanque._ultimoEstadoControle = { u: -1, erro: -0.3 };
    fonte.pressaoFonteBar = 1.5;
    fonte.vazaoMaxima = 25;

    // Sem coluna, a pressão do tanque não depende do nível: a saída no setpoint segue em 10 L/s.
    const resumo = tanque.getResumoAjustePressaoSetpoint(engine.fluidoOperante, true);
    assert.equal(resumo.ajustesFonte.length, 1);
    approx(resumo.ajustesFonte[0].vazaoMaximaRecomendadaLps, 10 * 0.98, 1e-9, 'Teto da fonte vai à capacidade de saída com folga, não é zerado');
});

test('diagnóstico de saturação ajusta a vazão máxima da fonte quando não há bomba', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-01', 'Entrada-01', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const tanque = new TanqueLogico('T-01', 'Tanque-01', 160, 0);
    tanque.tipoTanque = 'atmosferico';
    const valvula = new ValvulaLogica('V-01', 'Valvula-01', 240, 0);

    fonte.conectarSaida(tanque);
    tanque.conectarSaida(valvula);
    [fonte, tanque, valvula].forEach((component) => engine.add(component));

    tanque.capacidadeMaxima = 1000;
    tanque.volumeAtual = 800;
    tanque.alturaUtilMetros = 2.4;
    tanque.alturaBocalEntradaM = 1.0;
    tanque.alturaBocalSaidaM = 0.2;
    tanque.setpoint = 50;
    tanque.lastQin = 20;
    tanque.lastQout = 10;
    tanque.setpointAtivo = true;
    tanque._ultimoEstadoControle = { u: -1, erro: -0.3 };
    fonte.pressaoFonteBar = 1.5;
    fonte.vazaoMaxima = 25;

    const densidade = engine.fluidoOperante.densidade;
    const pressaoSaidaAtual = pressureFromHeadBar(1.92 - 0.2, densidade);
    const pressaoSaidaSetpoint = pressureFromHeadBar(1.2 - 0.2, densidade);
    const vazaoSetpoint = 10 * Math.sqrt(pressaoSaidaSetpoint / pressaoSaidaAtual);
    // A entrada atual (20 L/s) é toda da fonte: o teto novo é a vazão de saída no set point com folga de 2%.
    const vazaoMaximaEsperada = vazaoSetpoint * 0.98;

    const resumo = tanque.getResumoAjustePressaoSetpoint(engine.fluidoOperante, true);
    assert.equal(resumo.autoAjustavel, true);
    assert.equal(resumo.ajustesBomba.length, 0);
    assert.equal(resumo.ajustesFonte.length, 1);
    approx(
        resumo.ajustesFonte[0].vazaoMaximaRecomendadaLps,
        vazaoMaximaEsperada,
        1e-9,
        'Teto de vazão recomendado da fonte é a capacidade de saída no set point com folga'
    );
    assert.ok(
        resumo.ajustesFonte[0].vazaoMaximaRecomendadaLps < fonte.vazaoMaxima,
        'Ajuste de fonte deve reduzir o teto de vazão quando a entrada excede a saída no set point'
    );

    tanque._atualizarAlertaSaturacao(engine.fluidoOperante);
    assert.equal(tanque.alertaSaturacao?.ajustesFonte.length, 1);

    const resultado = tanque.aplicarAjustePressaoSetpoint();

    assert.equal(resultado.aplicado, true);
    assert.equal(resultado.tipoAjuste, 'vazao_fonte');
    assert.equal(resultado.quantidadeFontes, 1);
    approx(
        fonte.vazaoMaxima,
        resultado.resumo.ajustesFonte[0].vazaoMaximaRecomendadaLps,
        1e-12,
        'Teto de vazão da fonte deve receber o ajuste recomendado'
    );
    approx(fonte.pressaoFonteBar, 1.5, 1e-12, 'A pressão da fonte não é mexida pelo ajuste');
});

test('controle de nivel fecha entrada e saida dentro da banda do set point', () => {
    const engine = createEngine();
    engine.isRunning = true;
    // O teste verifica comando x abertura efetiva (rampa); no atuador padrão do DWSIM os dois coincidem.
    engine.usarAtuadorBancadaReal = true;

    const fonte = new FonteLogica('F-DB', 'Entrada-DB', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const valvulaEntrada = new ValvulaLogica('VE-DB', 'Valvula-Entrada-DB', 80, 0);
    const tanque = new TanqueLogico('T-DB', 'Tanque-DB', 160, 0);
    const valvulaSaida = new ValvulaLogica('VS-DB', 'Valvula-Saida-DB', 240, 0);
    const dreno = new DrenoLogico('D-DB', 'Saida-DB', 320, 0);

    valvulaEntrada.setAbertura(100);
    valvulaEntrada.aberturaEfetiva = 100;
    valvulaSaida.setAbertura(100);
    valvulaSaida.aberturaEfetiva = 100;

    fonte.conectarSaida(valvulaEntrada);
    valvulaEntrada.conectarSaida(tanque);
    tanque.conectarSaida(valvulaSaida);
    valvulaSaida.conectarSaida(dreno);

    [fonte, valvulaEntrada, tanque, valvulaSaida, dreno].forEach((component) => engine.add(component));
    const conexoes = [
        new ConnectionModel({ sourceId: fonte.id, targetId: valvulaEntrada.id }),
        new ConnectionModel({ sourceId: valvulaEntrada.id, targetId: tanque.id }),
        new ConnectionModel({ sourceId: tanque.id, targetId: valvulaSaida.id }),
        new ConnectionModel({ sourceId: valvulaSaida.id, targetId: dreno.id })
    ];
    conexoes.forEach((connection) => engine.addConnection(connection));

    tanque.capacidadeMaxima = 1000;
    tanque.volumeAtual = 500;
    tanque.setpoint = 50;

    const resultado = tanque.setSetpointAtivo(true);
    assert.equal(resultado.ativado, true);

    tanque._rodarControlador(0.1);
    assert.equal(valvulaEntrada.grauAbertura, 0, 'No set point, a entrada deve receber comando fechado');
    assert.equal(valvulaSaida.grauAbertura, 0, 'No set point, a saida deve receber comando fechado');
    assert.equal(valvulaEntrada.aberturaEfetiva, 0, 'No set point, a entrada deve fechar hidraulicamente');
    assert.equal(valvulaSaida.aberturaEfetiva, 0, 'No set point, a saida deve fechar hidraulicamente');
    conexoes.forEach((connection) => {
        connection.transientFlowLps = 10;
        connection.lastResolvedFlowLps = 10;
    });
    engine.resolveHydraulicNetwork(0.1);
    tanque.atualizarFisica(0.1, engine.fluidoOperante);
    assert.equal(tanque.lastQin, 0, 'Fluxo residual de entrada deve zerar com valvula fechada');
    assert.equal(tanque.lastQout, 0, 'Fluxo residual de saida deve zerar com valvula fechada');

    tanque.volumeAtual = 503;
    tanque._rodarControlador(0.1);
    assert.equal(valvulaEntrada.grauAbertura, 0);
    assert.equal(valvulaSaida.grauAbertura, 0);

    tanque.volumeAtual = 510;
    tanque._rodarControlador(0.1);
    assert.equal(valvulaEntrada.grauAbertura, 0);
    assert.ok(valvulaSaida.grauAbertura > 0, 'Nivel alto deve abrir somente a valvula de saida');
    assert.ok(valvulaSaida.grauAbertura < 100, 'Erro pequeno deve modular a saída sem saturar em 100%');
    approx(valvulaSaida.grauAbertura, 4.06, 1e-12, 'Abertura deve seguir o PI reescalado');

    tanque.volumeAtual = 550;
    tanque._rodarControlador(0.1);
    assert.equal(valvulaEntrada.grauAbertura, 0);
    assert.ok(valvulaSaida.grauAbertura > valvulaSaida.aberturaEfetiva, 'Nível mais alto deve comandar maior abertura de saída');
    assert.ok(valvulaSaida.grauAbertura > 20 && valvulaSaida.grauAbertura < 25, 'Erro moderado deve gerar abertura parcial');
});

test('exportacao de dados inclui temperatura do fluido nas conexoes', () => {
    const engine = createEngine();
    const fonte = new FonteLogica('F-EXP', 'Fonte-01', 0, 0);
    fonte.pressaoFonteBar = 1.5; // fixa a pressão: o teste não depende do padrão da fonte nova
    const dreno = new DrenoLogico('D-EXP', 'Dreno-01', 100, 0);
    fonte.atualizarFluidoEntrada({
        ...FLUID_PRESETS.agua,
        temperatura: 37.5
    }, { presetId: 'agua' });

    fonte.conectarSaida(dreno);
    const conn = new ConnectionModel({ sourceId: fonte.id, targetId: dreno.id });
    engine.add(fonte);
    engine.add(dreno);
    engine.addConnection(conn);

    engine.resolveHydraulicNetwork(0.1);

    const html = buildExportHtml(engine);
    assert.ok(html.includes('Temperatura do fluido (°C)'), 'Cabeçalho da coluna de temperatura deve existir');
    assert.ok(html.includes('37.5'), 'Valor da temperatura do fluido deve ser exportado');
});

test('exportacao de dados inclui colunas de ambas as correntes do trocador de calor', () => {
    const engine = createEngine();
    const trocador = new TrocadorCalorLogico('HX-EXP', 'TC-01', 0, 0);
    trocador.temperaturaEntradaC = 25.5;
    trocador.temperaturaSaidaC = 38.2;
    trocador.temperaturaEntrada2C = 80.0;
    trocador.temperaturaSaida2C = 67.3;
    trocador.vazao1Lps = 12.5;
    trocador.vazao2Lps = 8.4;
    trocador.fluxoReal = 20.9;
    trocador.cargaTermicaW = 4500;

    engine.add(trocador);

    const html = buildExportHtml(engine);
    assert.ok(html.includes('Temperatura de entrada 2 do trocador'), 'Coluna de temperatura entrada 2 deve existir');
    assert.ok(html.includes('Temperatura de saída 2 do trocador'), 'Coluna de temperatura saída 2 deve existir');
    assert.ok(html.includes('Vazão na Corrente 1'), 'Coluna de vazão na corrente 1 deve existir');
    assert.ok(html.includes('Vazão na Corrente 2'), 'Coluna de vazão na corrente 2 deve existir');
    assert.ok(html.includes('38.2'), 'Temperatura de saída 1 deve ser exportada');
    assert.ok(html.includes('67.3'), 'Temperatura de saída 2 deve ser exportada');
});

test('unidade Kelvin converte corretamente e integra com preferências de exibição', () => {
    const options = getUnitOptions('temperature');
    const kelvinOption = options.find((opt) => opt.id === 'k');
    assert.ok(kelvinOption, 'Opção de Kelvin deve estar disponível nas unidades');
    assert.equal(kelvinOption.label, 'K');
    assert.equal(kelvinOption.symbol, 'K');

    // Estado original
    const prevPref = getUnitPreferences().temperature;

    try {
        setUnitPreference('temperature', 'k');
        assert.equal(getUnitSymbol('temperature'), 'K');

        // Conversões de base (Celsius) para exibição (Kelvin)
        approx(toDisplayValue('temperature', 25), 298.15, 0.001, '25 °C em Kelvin');
        approx(toDisplayValue('temperature', 0), 273.15, 0.001, '0 °C em Kelvin');
        approx(toDisplayValue('temperature', -273.15), 0, 0.001, 'Zero absoluto em Kelvin');
        approx(toDisplayValue('temperature', 100), 373.15, 0.001, '100 °C em Kelvin');

        // Conversões de exibição (Kelvin) para base (Celsius)
        approx(toBaseValue('temperature', 298.15), 25, 0.001, '298.15 K em Celsius');
        approx(toBaseValue('temperature', 0), -273.15, 0.001, '0 K em Celsius');

        // Formatação
        const formatted = formatUnitValue('temperature', 25);
        assert.ok(formatted.includes('298'), 'Formatação deve conter valor convertido');
    } finally {
        setUnitPreference('temperature', prevPref);
    }
});

test('trocador de calor gera curvas de temperatura para monitoramento nos modos utilidade e duas correntes', () => {
    const trocador = new TrocadorCalorLogico('tc-test', 'TC-01', 0, 0);
    trocador.temperaturaEntradaC = 20;
    trocador.temperaturaSaidaC = 60;
    trocador.temperaturaServicoC = 90;
    trocador.uaWPorK = 3000;
    trocador.vazao1Lps = 2.0;

    // Modo 1: Utilidade térmica (corrente única)
    const datasetsUtilidade = buildHeatExchangerCurveDatasets(trocador);
    assert.equal(datasetsUtilidade.duasCorrentes, false);
    assert.equal(datasetsUtilidade.stream1Points.length, 41);
    assert.equal(datasetsUtilidade.stream2Points.length, 41);
    assert.equal(datasetsUtilidade.operationPoints.length, 4);

    // Entrada em x = 0%, saída em x = 100%
    approx(datasetsUtilidade.stream1Points[0].x, 0, 0.001, 'Posição inicial da corrente 1');
    approx(datasetsUtilidade.stream1Points[0].y, 20, 0.001, 'Temperatura inicial da corrente 1');
    approx(datasetsUtilidade.stream1Points[40].x, 100, 0.001, 'Posição final da corrente 1');
    approx(datasetsUtilidade.stream1Points[40].y, 60, 0.001, 'Temperatura final da corrente 1');

    // Corrente de utilidade constante
    datasetsUtilidade.stream2Points.forEach((pt) => {
        approx(pt.y, 90, 0.001, 'Temperatura da utilidade constante');
    });

    // Modo 2: Duas correntes em contracorrente
    trocador.temDuasCorrentesConectadas = () => true;
    trocador.getModoEscoamento = () => 'contracorrente';
    trocador.temperaturaEntrada2C = 85;
    trocador.temperaturaSaida2C = 45;
    trocador.vazao2Lps = 2.0;

    const datasetsContra = buildHeatExchangerCurveDatasets(trocador);
    assert.equal(datasetsContra.duasCorrentes, true);
    assert.equal(datasetsContra.modo, 'contracorrente');
    assert.equal(datasetsContra.stream1Points.length, 41);
    assert.equal(datasetsContra.stream2Points.length, 41);

    // Corrente 1 escoa de x=0 para x=100
    approx(datasetsContra.stream1Points[0].y, 20, 0.001, 'Contracorrente T1 in');
    approx(datasetsContra.stream1Points[40].y, 60, 0.001, 'Contracorrente T1 out');

    // Corrente 2 entra em x=100 e sai em x=0
    approx(datasetsContra.stream2Points[40].y, 85, 0.001, 'Contracorrente T2 in (x=100%)');
    approx(datasetsContra.stream2Points[0].y, 45, 0.001, 'Contracorrente T2 out (x=0%)');

    // Modo 3: Com preferência em Kelvin
    try {
        setUnitPreference('temperature', 'k');
        const datasetsKelvin = buildHeatExchangerCurveDatasets(trocador);
        assert.equal(datasetsKelvin.tempUnit, 'K');
        approx(datasetsKelvin.stream1Points[0].y, 293.15, 0.01, '20 °C em Kelvin no gráfico');
        approx(datasetsKelvin.stream1Points[40].y, 333.15, 0.01, '60 °C em Kelvin no gráfico');
        approx(datasetsKelvin.stream2Points[40].y, 358.15, 0.01, '85 °C em Kelvin no gráfico');
    } finally {
        setUnitPreference('temperature', 'c');
    }
});

test('trocador de calor respeita a segunda lei da termodinamica e previne extrapolacoes', () => {
    const trocador = new TrocadorCalorLogico('TC-2ndLaw', 'TC-2ndLaw', 0, 0);
    trocador.setUA(100000); // UA extremamente alto para forçar o limite térmico máximo
    trocador.setEfetividadeMaxima(99.9);

    const fQuente = createFluidoFromProperties({ nome: 'Quente', temperatura: 90, densidade: 997, calorEspecificoJkgK: 4184 });
    const fFrio = createFluidoFromProperties({ nome: 'Frio', temperatura: 20, densidade: 997, calorEspecificoJkgK: 4184 });

    // Caso 1: Escoamento em paralelo (cocorrente)
    // Na cocorrente, as duas correntes convergem para a temperatura de equilíbrio, mas NUNCA se cruzam
    const resParalelo = trocador.calcularTrocaTermicaGlobal(fQuente, 2.0, fFrio, 2.0, 'paralelo');
    assert.ok(resParalelo.t1Out >= 20 && resParalelo.t1Out <= 90, 'T1 out deve estar dentro de [20, 90]');
    assert.ok(resParalelo.t2Out >= 20 && resParalelo.t2Out <= 90, 'T2 out deve estar dentro de [20, 90]');
    assert.ok(resParalelo.t1Out >= resParalelo.t2Out, `Na cocorrente T1out (${resParalelo.t1Out}) nao pode ser menor que T2out (${resParalelo.t2Out})`);
    approx(resParalelo.t1Out, 55, 1.0, 'Para capacidades iguais com efetividade maxima, cocorrente atinge ~55 C');

    // Caso 2: Escoamento em contracorrente
    // Na contracorrente, T1 pode cruzar T2out, mas NUNCA pode ficar abaixo de T2in (20 C) nem T2out acima de T1in (90 C)
    const resContra = trocador.calcularTrocaTermicaGlobal(fQuente, 2.0, fFrio, 2.0, 'contracorrente');
    assert.ok(resContra.t1Out >= 20, `T1 out (${resContra.t1Out}) nao pode violar a 2a Lei caindo abaixo de T2 in (20 C)`);
    assert.ok(resContra.t2Out <= 90, `T2 out (${resContra.t2Out}) nao pode violar a 2a Lei subindo acima de T1 in (90 C)`);
    assert.ok(resContra.t1Out < resParalelo.t1Out, 'Contracorrente deve ser termicamente mais eficiente que paralelo');
});

test('correlacoes de temperatura do fluido preservam limites fisicos de liquido e evitam singularidade', () => {
    // Teste de temperatura extrema negativa (evitando singularidade histórica em -68.12 C)
    const fluidoCriogenico = createFluidoFromProperties({
        nome: 'Água Fria',
        temperatura: -75
    });
    assert.ok(Number.isFinite(fluidoCriogenico.densidade), 'Densidade deve ser finita');
    assert.ok(fluidoCriogenico.densidade >= 100, `Densidade de líquido não pode ser de gás (< 100): ${fluidoCriogenico.densidade}`);

    // Teste de temperatura alta
    const fluidoQuente = createFluidoFromProperties({
        nome: 'Água Alta Temp',
        temperatura: 250
    });
    assert.ok(Number.isFinite(fluidoQuente.densidade) && fluidoQuente.densidade >= 100, 'Densidade em alta temperatura deve ser finita e líquida');
    assert.ok(fluidoQuente.pressaoVaporBar > 1.0, 'Pressao de vapor a 250 C deve ser bem superior a 1 bar');
    assert.ok(fluidoQuente.viscosidadeDinamicaPaS < 0.00089, 'Viscosidade da água a 250 C deve ser menor que a 25 C');
});

test('valvula fechada isola a pressao e mede o diferencial de bloqueio real', () => {
    const valvula = new ValvulaLogica('V-block', 'V-block', 0, 0);
    valvula.registrarEntrada(10, 5.0);
    valvula.setAbertura(0);
    valvula.aberturaEfetiva = 0;

    valvula.sincronizarMetricasFisicas();

    assert.equal(valvula.pressaoSaidaAtualBar, 0, 'Válvula fechada sem jusante pressurizado deve fornecer 0 bar na saída');
    assert.equal(valvula.deltaPAtualBar, 5.0, 'Válvula fechada deve sustentar toda a pressão a montante como deltaP de bloqueio');

    // Agora abre a válvula: deve permitir transmissão de pressão
    valvula.setAbertura(100);
    valvula.aberturaEfetiva = 100;
    valvula.estadoHidraulico.saidaVazaoLps = 10.0;
    valvula.sincronizarMetricasFisicas();

    assert.ok(valvula.pressaoSaidaAtualBar > 0, 'Válvula aberta deve transmitir pressão para a saída');
    assert.ok(valvula.deltaPAtualBar < 5.0, 'Perda de carga em válvula aberta de alto Cv deve ser pequena');
});

test('bomba calcula potencia hidraulica e potencia de eixo coerentes com o ponto operacional', () => {
    const bomba = new BombaLogica('P-power', 'P-power', 0, 0);
    bomba.vazaoNominal = 50;
    bomba.pressaoMaxima = 6.0;
    bomba.eficienciaHidraulica = 0.80;

    // A 20 L/s e 4.0 bar: Potencia hidraulica = (4.0 bar * 20 L/s) / 10 = 8.0 kW
    const phid = bomba.getPotenciaHidraulicaKw(20, 4.0);
    approx(phid, 8.0, 1e-9, 'Potência hidráulica = DeltaP * Q');

    // Potência de eixo (BHP) = 8.0 kW / 0.80 = 10.0 kW
    const peixo = bomba.getPotenciaEixoKw(20, 4.0, 0.80);
    approx(peixo, 10.0, 1e-9, 'Potência de eixo = Potência hidráulica / Eficiência');
});

test('importador DWSIM preserva conexoes com multiplas correntes no trocador de calor', () => {
    const graphicObjects = new Map([
        ['HX-01', {
            name: 'HX-01',
            objectType: 'HeatExchanger',
            x: 200,
            y: 200,
            tag: 'TC-DWSIM',
            inputs: [
                { sourceName: 'StrIn1', connIndex: 0 },
                { sourceName: 'StrIn2', connIndex: 1 }
            ],
            outputs: [
                { targetName: 'StrOut1', connIndex: 0 },
                { targetName: 'StrOut2', connIndex: 1 }
            ]
        }],
        ['StrIn1', { name: 'StrIn1', objectType: 'MaterialStream', inputs: [], outputs: [{ targetName: 'HX-01', connIndex: 0 }] }],
        ['StrIn2', { name: 'StrIn2', objectType: 'MaterialStream', inputs: [], outputs: [{ targetName: 'HX-01', connIndex: 1 }] }],
        ['StrOut1', { name: 'StrOut1', objectType: 'MaterialStream', inputs: [{ sourceName: 'HX-01', connIndex: 0 }], outputs: [] }],
        ['StrOut2', { name: 'StrOut2', objectType: 'MaterialStream', inputs: [{ sourceName: 'HX-01', connIndex: 1 }], outputs: [] }]
    ]);

    const simObjects = new Map();
    const { workspace } = translateDwsimToWorkspace({ graphicObjects, simObjects });

    assert.equal(workspace.connections.length, 4, 'Devem ser geradas 4 conexões para as 2 correntes');

    const hxComponent = workspace.components.find(c => c.snapshot?.type === 'heat_exchanger');
    assert.ok(hxComponent, 'Trocador de calor deve ter sido criado no workspace');

    const inConns = workspace.connections.filter(c => c.targetId === hxComponent.id);
    const outConns = workspace.connections.filter(c => c.sourceId === hxComponent.id);

    const inPortIds = inConns.map(c => c.targetEndpoint.portId).sort();
    const outPortIds = outConns.map(c => c.sourceEndpoint.portId).sort();

    assert.deepEqual(inPortIds, ['in1', 'in2'], 'Correntes de entrada no trocador devem ser mapeadas para in1 e in2');
    assert.deepEqual(outPortIds, ['out1', 'out2'], 'Correntes de saída do trocador devem ser mapeadas para out1 e out2');
});

test('trocador de calor calcula LMTD, Qmax e gera perfil termico com exatidao', () => {
    // 1. Validar cálculo do LMTD com os dados de referência:
    // T1in = 25 °C, T1out = 51.5008 °C
    // T2in = 80 °C, T2out = 51.9556 °C
    // Escoamento paralelo (cocorrente)
    const lmtdDWSIM = calcularLmtd({
        t1In: 25.0,
        t1Out: 51.5008,
        t2In: 80.0,
        t2Out: 51.9556,
        modo: 'paralelo'
    });
    // No DWSIM: LMTD = 11.3754 °C
    approx(lmtdDWSIM.lmtd, 11.3754, 0.01, 'LMTD deve bater com o DWSIM (11.375 °C)');
    approx(lmtdDWSIM.minDt, 0.4548, 0.01, 'Pinch point minDt');

    // 2. Validar dimensionamento com Área e U
    const trocador = new TrocadorCalorLogico('tc-dwsim', 'TC-DWSIM', 0, 0);
    trocador.setArea(1.0);
    trocador.setU(2500);
    assert.equal(trocador.uaWPorK, 2500, 'UA = A * U deve ser 2500');
    assert.equal(trocador.uWPorM2K, 2500, 'U = UA / A');

    trocador.setArea(2.0);
    assert.equal(trocador.uaWPorK, 5000, 'Ao dobrar a área mantendo U, UA dobra');

    trocador.setUA(2500);
    approx(trocador.uWPorM2K, 1250, 0.01, 'Ao ajustar UA com A=2, U vira 1250');

    // Reset para 1 m² e 2500 W/m²K
    trocador.setArea(1.0);
    trocador.setU(2500);
    trocador.temperaturaEntradaC = 25;
    trocador.temperaturaSaidaC = 51.5;
    trocador.temperaturaEntrada2C = 80;
    trocador.temperaturaSaida2C = 51.95;
    trocador.cargaTermicaW = 28438;
    trocador.cargaTermicaMaximaW = 55132;
    trocador.temDuasCorrentesConectadas = () => true;
    trocador.getModoEscoamento = () => 'paralelo';

    // 3. Validar geração do Perfil Térmico (T x Q)
    const datasetsThermal = buildHeatExchangerCurveDatasets(trocador, { mode: 'thermal' });
    assert.equal(datasetsThermal.isThermalMode, true);
    assert.equal(datasetsThermal.chartMode, 'thermal');
    assert.ok(datasetsThermal.xAxisTitle.includes('kW'), 'Eixo X deve indicar kW');
    assert.equal(datasetsThermal.operatingLinePoints.length, 2, 'Linha vertical de Operating Point');
    approx(datasetsThermal.operatingLinePoints[0].x, 28.438, 0.01, 'Linha vertical do Operating Point em 28.438 kW');

    // As curvas T x Q partem de Q=0 em T_in
    approx(datasetsThermal.stream1Points[0].x, 0, 0.001, 'Curva fria Q=0');
    approx(datasetsThermal.stream1Points[0].y, 25, 0.001, 'Curva fria T=25 em Q=0');
    approx(datasetsThermal.stream2Points[0].x, 0, 0.001, 'Curva quente Q=0');
    approx(datasetsThermal.stream2Points[0].y, 80, 0.001, 'Curva quente T=80 em Q=0');
});

test('importador DWSIM traduz trocador de calor em contracorrente e cocorrente com parametros termicos (Area, U, UA, Kelvin)', () => {
    function createMockSimElement(tags = {}) {
        return {
            querySelector(selector) {
                const tag = selector.replace(':scope > ', '').trim();
                if (tags[tag] !== undefined) {
                    return { textContent: String(tags[tag]) };
                }
                return null;
            },
            querySelectorAll() {
                return [];
            }
        };
    }

    // 1. Cenário Contracorrente com propriedades DWSIM
    const graphicObjectsCounter = new Map([
        ['HX-CC', {
            name: 'HX-CC',
            objectType: 'HeatExchanger',
            x: 100,
            y: 100,
            tag: 'TC-101',
            inputs: [
                { sourceName: 'StrIn1', connIndex: 0, targetConnIndex: 0 },
                { sourceName: 'StrIn2', connIndex: 1, targetConnIndex: 1 }
            ],
            outputs: [
                { targetName: 'StrOut1', connIndex: 0, sourceConnIndex: 0 },
                { targetName: 'StrOut2', connIndex: 1, sourceConnIndex: 1 }
            ]
        }],
        ['StrIn1', { name: 'StrIn1', objectType: 'MaterialStream', inputs: [], outputs: [{ targetName: 'HX-CC', connIndex: 0, targetConnIndex: 0 }] }],
        ['StrIn2', { name: 'StrIn2', objectType: 'MaterialStream', inputs: [], outputs: [{ targetName: 'HX-CC', connIndex: 1, targetConnIndex: 1 }] }],
        ['StrOut1', { name: 'StrOut1', objectType: 'MaterialStream', inputs: [{ sourceName: 'HX-CC', connIndex: 0 }], outputs: [] }],
        ['StrOut2', { name: 'StrOut2', objectType: 'MaterialStream', inputs: [{ sourceName: 'HX-CC', connIndex: 1 }], outputs: [] }]
    ]);

    const simObjectsCounter = new Map([
        ['HX-CC', {
            name: 'HX-CC',
            type: 'HeatExchanger',
            element: createMockSimElement({
                Area: '12.5',
                OverallHTC: '350',
                UA: '4375',
                FlowDirection: 'CounterCurrent',
                OutletTemperature: '363.15', // 90 °C
                MinorLoss: '0.4',
                MaximumEffectiveness: '92'
            })
        }]
    ]);

    const { workspace: wsCounter } = translateDwsimToWorkspace({
        graphicObjects: graphicObjectsCounter,
        simObjects: simObjectsCounter
    });

    const hxCounter = wsCounter.components.find(c => c.snapshot?.tag === 'TC-101');
    assert.ok(hxCounter, 'Trocador TC-101 deve ser importado');
    assert.equal(hxCounter.snapshot.type, 'heat_exchanger');
    assert.equal(hxCounter.snapshot.properties.areaM2, 12.5, 'Área importada = 12.5 m²');
    assert.equal(hxCounter.snapshot.properties.uaWPorK, 4375, 'UA importado = 4375 W/K');
    assert.equal(hxCounter.snapshot.properties.temperaturaServicoC, 90, '363.15 K convertido para 90 °C');
    assert.equal(hxCounter.snapshot.properties.perdaLocalK, 0.4, 'Perda local K = 0.4');
    assert.equal(hxCounter.snapshot.properties.efetividadeMaxima, 0.92, 'Efetividade máxima = 0.92');

    // Em contracorrente, Corrente 1 entra em in1 e sai em out1;
    // Corrente 2 entra em out2 e sai em in2 (fluxo inverso).
    const in1Conn = wsCounter.connections.find(c => c.targetId === hxCounter.id && c.targetEndpoint.portId === 'in1');
    const in2Conn = wsCounter.connections.find(c => c.targetId === hxCounter.id && c.targetEndpoint.portId === 'out2');
    const out1Conn = wsCounter.connections.find(c => c.sourceId === hxCounter.id && c.sourceEndpoint.portId === 'out1');
    const out2Conn = wsCounter.connections.find(c => c.sourceId === hxCounter.id && c.sourceEndpoint.portId === 'in2');

    assert.ok(in1Conn, 'Corrente 1 entra em in1');
    assert.ok(in2Conn, 'Corrente 2 entra em out2 no arranjo contracorrente');
    assert.ok(out1Conn, 'Corrente 1 sai em out1');
    assert.ok(out2Conn, 'Corrente 2 sai em in2 no arranjo contracorrente');

    // 2. Cenário Cocorrente (Paralelo)
    const graphicObjectsParallel = new Map([
        ['HX-PAR', {
            name: 'HX-PAR',
            objectType: 'HeatExchanger',
            x: 100,
            y: 100,
            tag: 'TC-102',
            inputs: [
                { sourceName: 'StrIn1', connIndex: 0, targetConnIndex: 0 },
                { sourceName: 'StrIn2', connIndex: 1, targetConnIndex: 1 }
            ],
            outputs: [
                { targetName: 'StrOut1', connIndex: 0, sourceConnIndex: 0 },
                { targetName: 'StrOut2', connIndex: 1, sourceConnIndex: 1 }
            ]
        }],
        ['StrIn1', { name: 'StrIn1', objectType: 'MaterialStream', inputs: [], outputs: [{ targetName: 'HX-PAR', connIndex: 0, targetConnIndex: 0 }] }],
        ['StrIn2', { name: 'StrIn2', objectType: 'MaterialStream', inputs: [], outputs: [{ targetName: 'HX-PAR', connIndex: 1, targetConnIndex: 1 }] }],
        ['StrOut1', { name: 'StrOut1', objectType: 'MaterialStream', inputs: [{ sourceName: 'HX-PAR', connIndex: 0 }], outputs: [] }],
        ['StrOut2', { name: 'StrOut2', objectType: 'MaterialStream', inputs: [{ sourceName: 'HX-PAR', connIndex: 1 }], outputs: [] }]
    ]);

    const simObjectsParallel = new Map([
        ['HX-PAR', {
            name: 'HX-PAR',
            type: 'HeatExchanger',
            element: createMockSimElement({
                Area: '8.0',
                OverallHTC: '500',
                FlowDirection: 'CoCurrent',
                OutletTemperature: '323.15' // 50 °C
            })
        }]
    ]);

    const { workspace: wsParallel } = translateDwsimToWorkspace({
        graphicObjects: graphicObjectsParallel,
        simObjects: simObjectsParallel
    });

    const hxPar = wsParallel.components.find(c => c.snapshot?.tag === 'TC-102');
    assert.ok(hxPar);
    assert.equal(hxPar.snapshot.properties.areaM2, 8.0);
    assert.equal(hxPar.snapshot.properties.uaWPorK, 4000, 'UA calculado de U*A = 500*8 = 4000');
    assert.equal(hxPar.snapshot.properties.temperaturaServicoC, 50);

    const in2Par = wsParallel.connections.find(c => c.targetId === hxPar.id && c.targetEndpoint.portId === 'in2');
    const out2Par = wsParallel.connections.find(c => c.sourceId === hxPar.id && c.sourceEndpoint.portId === 'out2');
    assert.ok(in2Par, 'No modo cocorrente, Corrente 2 entra em in2');
    assert.ok(out2Par, 'No modo cocorrente, Corrente 2 sai em out2');
});

test('importador DWSIM traduz aquecedores e resfriadores (Heater, Cooler, AirCooler) com conversao de Kelvin e tags corretas', () => {
    function createMockSimElement(tags = {}) {
        return {
            querySelector(selector) {
                const tag = selector.replace(':scope > ', '').trim();
                if (tags[tag] !== undefined) {
                    return { textContent: String(tags[tag]) };
                }
                return null;
            },
            querySelectorAll() {
                return [];
            }
        };
    }

    const graphicObjects = new Map([
        ['COOL-01', {
            name: 'COOL-01',
            objectType: 'Cooler',
            x: 100,
            y: 100,
            inputs: [{ sourceName: 'FeedStr', connIndex: 0 }],
            outputs: [{ targetName: 'ColdProduct', connIndex: 0 }]
        }],
        ['HEAT-01', {
            name: 'HEAT-01',
            objectType: 'Heater',
            x: 350,
            y: 100,
            inputs: [{ sourceName: 'ColdProduct', connIndex: 0 }],
            outputs: [{ targetName: 'HotProduct', connIndex: 0 }]
        }],
        ['AIR-01', {
            name: 'AIR-01',
            objectType: 'AirCooler',
            x: 600,
            y: 100,
            inputs: [{ sourceName: 'HotProduct', connIndex: 0 }],
            outputs: [{ targetName: 'FinalProduct', connIndex: 0 }]
        }],
        ['FeedStr', {
            name: 'FeedStr',
            objectType: 'MaterialStream',
            inputs: [],
            outputs: [{ targetName: 'COOL-01', connIndex: 0 }]
        }],
        ['ColdProduct', {
            name: 'ColdProduct',
            objectType: 'MaterialStream',
            inputs: [{ sourceName: 'COOL-01', connIndex: 0 }],
            outputs: [{ targetName: 'HEAT-01', connIndex: 0 }]
        }],
        ['HotProduct', {
            name: 'HotProduct',
            objectType: 'MaterialStream',
            inputs: [{ sourceName: 'HEAT-01', connIndex: 0 }],
            outputs: [{ targetName: 'AIR-01', connIndex: 0 }]
        }],
        ['FinalProduct', {
            name: 'FinalProduct',
            objectType: 'MaterialStream',
            inputs: [{ sourceName: 'AIR-01', connIndex: 0 }],
            outputs: []
        }]
    ]);

    const simObjects = new Map([
        ['COOL-01', {
            name: 'COOL-01',
            type: 'Cooler',
            element: createMockSimElement({
                OutletTemperature: '288.15' // 15 °C
            })
        }],
        ['HEAT-01', {
            name: 'HEAT-01',
            type: 'Heater',
            element: createMockSimElement({
                OutletTemperature: '353.15' // 80 °C
            })
        }],
        ['AIR-01', {
            name: 'AIR-01',
            type: 'AirCooler',
            element: createMockSimElement({
                OutletTemperature: '298.15' // 25 °C
            })
        }],
        ['FeedStr', {
            name: 'FeedStr',
            type: 'MaterialStream',
            element: createMockSimElement({
                Temperature: '333.15', // 60 °C
                Pressure: '300000', // absoluta
                Flow: '0.005' // 5 L/s
            })
        }]
    ]);

    const { workspace } = translateDwsimToWorkspace({ graphicObjects, simObjects });

    // 1. Validar FeedStr (Source) com temperatura do fluido propagada
    const sourceComp = workspace.components.find(c => c.snapshot?.type === 'source');
    assert.ok(sourceComp, 'FeedStr vira source');
    // O DWSIM grava a pressão da corrente em Pa absolutos: 300 kPa abs = 3 − 1,01325 bar manométrica.
    approx(sourceComp.snapshot.properties.pressaoFonteBar, 3.0 - 1.01325, 1e-5, 'Pressão 300 kPa abs em bar manométrica');
    assert.equal(sourceComp.snapshot.properties.vazaoMaxima, 5.0, 'Vazão 5 L/s');
    assert.equal(sourceComp.snapshot.properties.fluidoEntrada.temperatura, 60, '333.15 K vira 60 °C no fluido da fonte');

    // 2. Validar Cooler -> heat_exchanger com tag RF e 15 °C
    const coolerComp = workspace.components.find(c => c.snapshot?.tag === 'RF' && c.snapshot?.properties.temperaturaServicoC === 15);
    assert.ok(coolerComp, 'Cooler vira heat_exchanger com tag RF');
    assert.equal(coolerComp.snapshot.type, 'heat_exchanger');
    assert.equal(coolerComp.snapshot.properties.temperaturaServicoC, 15);
    assert.equal(coolerComp.snapshot.properties.uaWPorK, 5000);

    // 3. Validar Heater -> heat_exchanger com tag AQ e 80 °C
    const heaterComp = workspace.components.find(c => c.snapshot?.tag === 'AQ' && c.snapshot?.properties.temperaturaServicoC === 80);
    assert.ok(heaterComp, 'Heater vira heat_exchanger com tag AQ');
    assert.equal(heaterComp.snapshot.type, 'heat_exchanger');
    assert.equal(heaterComp.snapshot.properties.temperaturaServicoC, 80);

    // 4. Validar AirCooler -> heat_exchanger com tag RF e 25 °C
    const airCoolerComp = workspace.components.find(c => c.snapshot?.tag === 'RF' && c.snapshot?.properties.temperaturaServicoC === 25);
    assert.ok(airCoolerComp, 'AirCooler vira heat_exchanger com tag RF');
    assert.equal(airCoolerComp.snapshot.type, 'heat_exchanger');
    assert.equal(airCoolerComp.snapshot.properties.temperaturaServicoC, 25);
});

test('importador DWSIM normaliza setpoint em porcentagem para controladores diretos e propriedades dinamicas de tanque', () => {
    function createMockSimElement(tags = {}, dynamicProps = {}) {
        const dynEl = {
            querySelectorAll(selector) {
                if (selector.includes('Item')) {
                    return Object.entries(dynamicProps).map(([name, data]) => ({
                        querySelector(sub) {
                            if (sub.includes('Name')) return { textContent: name };
                            if (sub.includes('Data')) return { textContent: String(data) };
                            return null;
                        }
                    }));
                }
                return [];
            }
        };

        return {
            querySelector(selector) {
                const tag = selector.replace(':scope > ', '').trim();
                if (tag === 'DynamicProperties') return dynEl;
                if (tags[tag] !== undefined) {
                    return { textContent: String(tags[tag]) };
                }
                return null;
            },
            querySelectorAll() {
                return [];
            }
        };
    }

    // Caso 1: Tanque com propriedade dinâmica 'Level Setpoint' direta
    const graphicObjects = new Map([
        ['TK-DIRECT', {
            name: 'TK-DIRECT',
            objectType: 'Tank',
            x: 100,
            y: 100,
            tag: 'TK-01',
            inputs: [],
            outputs: []
        }],
        ['TK-PID-DIR', {
            name: 'TK-PID-DIR',
            objectType: 'Tank',
            x: 300,
            y: 100,
            tag: 'TK-02',
            inputs: [],
            outputs: []
        }]
    ]);

    const simObjects = new Map([
        ['TK-DIRECT', {
            name: 'TK-DIRECT',
            type: 'Tank',
            element: createMockSimElement(
                { Volume: '5', TankHeight: '4.0' },
                { 'Level Setpoint': '2.0' } // 2 m em tanque de 4 m = 50%
            )
        }],
        ['TK-PID-DIR', {
            name: 'TK-PID-DIR',
            type: 'Tank',
            element: createMockSimElement({ Volume: '2', TankHeight: '3.0' })
        }],
        ['PID-DIRECT-01', {
            name: 'PID-DIRECT-01',
            type: 'PIDController',
            element: {
                querySelector(selector) {
                    if (selector.includes('ControlledObjectData')) {
                        return {
                            getAttribute(attr) {
                                if (attr === 'ID') return 'TK-PID-DIR';
                                return null;
                            }
                        };
                    }
                    const tag = selector.replace(':scope > ', '').trim();
                    const map = { SetPoint: '2.25', Kp: '150', Ki: '12', Kd: '1.5', Active: 'true' };
                    if (map[tag] !== undefined) return { textContent: map[tag] };
                    return null;
                },
                querySelectorAll() { return []; }
            }
        }]
    ]);

    const { workspace } = translateDwsimToWorkspace({ graphicObjects, simObjects });

    const tk1 = workspace.components.find(c => c.snapshot?.tag === 'TK-01');
    assert.ok(tk1);
    assert.equal(tk1.snapshot.properties.setpointAtivo, true, 'Tanque com Level Setpoint dinâmico ativa setpoint');
    assert.equal(tk1.snapshot.properties.setpoint, 50, '2 m em altura de 4 m normaliza para 50%');

    const tk2 = workspace.components.find(c => c.snapshot?.tag === 'TK-02');
    assert.ok(tk2);
    assert.equal(tk2.snapshot.properties.setpointAtivo, true, 'Tanque com PIDController direto ativa setpoint');
    assert.equal(tk2.snapshot.properties.setpoint, 75, '2.25 m em altura de 3 m normaliza para 75%');
    assert.equal(tk2.snapshot.properties.kp, 150);
    assert.equal(tk2.snapshot.properties.ki, 12);
    assert.equal(tk2.snapshot.properties.kd, 1.5);
});


test('importador DWSIM organiza layout dos componentes com espacamento confortavel, sem colisoes e alinhado a grade', () => {
    // 1. Testa layout em circuito com ramificações
    const comps = [
        { id: '1', snapshot: { type: 'pump', tag: 'P-1', x: 0, y: 0 } },
        { id: '2', snapshot: { type: 'valve', tag: 'V-1', x: 50, y: 0 } },
        { id: '3', snapshot: { type: 'valve', tag: 'V-2', x: 50, y: 50 } },
        { id: '4', snapshot: { type: 'tank', tag: 'T-1', x: 100, y: 20 } }
    ];
    const conns = [
        { sourceId: '1', targetId: '2' },
        { sourceId: '1', targetId: '3' },
        { sourceId: '2', targetId: '4' },
        { sourceId: '3', targetId: '4' }
    ];

    arrangeDwsimLayout(comps, conns);

    // Todas as posições devem ser múltiplos da grade de 40
    comps.forEach(c => {
        assert.equal(c.snapshot.x % 40, 0, `X de ${c.snapshot.tag} deve estar na grade de 40`);
        assert.equal(c.snapshot.y % 40, 0, `Y de ${c.snapshot.tag} deve estar na grade de 40`);
    });

    // V-1 e V-2 devem estar na mesma coluna X e separadas em Y
    const v1 = comps.find(c => c.id === '2');
    const v2 = comps.find(c => c.id === '3');
    assert.equal(v1.snapshot.x, v2.snapshot.x, 'V-1 e V-2 na mesma coluna');
    assert.ok(Math.abs(v1.snapshot.y - v2.snapshot.y) >= 60, 'V-1 e V-2 devem ter separação vertical >= 60px');

    // 2. Testa loop de reciclo sem travar nem gerar coordenadas infinitas
    const loopComps = [
        { id: 'a', snapshot: { type: 'pump', tag: 'P-A', x: 10, y: 10 } },
        { id: 'b', snapshot: { type: 'tank', tag: 'T-B', x: 20, y: 10 } },
        { id: 'c', snapshot: { type: 'valve', tag: 'V-C', x: 30, y: 10 } }
    ];
    const loopConns = [
        { sourceId: 'a', targetId: 'b' },
        { sourceId: 'b', targetId: 'c' },
        { sourceId: 'c', targetId: 'a' }
    ];

    arrangeDwsimLayout(loopComps, loopConns);

    loopComps.forEach(c => {
        assert.ok(Number.isFinite(c.snapshot.x), `${c.snapshot.tag} X deve ser finito`);
        assert.ok(Number.isFinite(c.snapshot.y), `${c.snapshot.tag} Y deve ser finito`);
        assert.ok(c.snapshot.x >= 120, `${c.snapshot.tag} X deve respeitar margem`);
        assert.ok(c.snapshot.y >= 120, `${c.snapshot.tag} Y deve respeitar margem`);
    });
});

test('refinamentos fisicos: curvas da bomba em rotacao parcial, preservacao de referencia em misturas e propriedades de corrente DWSIM', () => {
    // 1. Curva da bomba no grafico reflete a rotacao efetiva pelas Leis de Afinidade
    const bomba = new BombaLogica('B-AFF', 'B-AFF', 0, 0);
    bomba.vazaoNominal = 40;
    bomba.pressaoMaxima = 4.0;
    bomba.acionamentoEfetivo = 50; // 50% de rotacao -> Q escala por 0.5, Head shutoff escala por 0.25 (1.0 bar)
    bomba.recalcularMetricasDerivadasCurva();

    const datasetsMeiaRotacao = buildPumpCurveDatasets(bomba);
    approx(datasetsMeiaRotacao.headPoints[0].y, toDisplayValue('pressureDiff', 1.0), 1e-6, 'Shutoff head no grafico a 50% deve ser 0.25 * 4.0 = 1.0 bar');
    approx(datasetsMeiaRotacao.headPoints.at(-1).x, toDisplayValue('flow', 20.0), 1e-6, 'Vazao maxima da curva a 50% deve ser 0.5 * 40 = 20 L/s');

    // 2. Misturas sucessivas preservam refTemperatura e refDensidade sem deriva termica
    const aguaFria = cloneFluido(FLUID_PRESETS.agua, { temperatura: 20 });
    const aguaQuente = cloneFluido(FLUID_PRESETS.agua, { temperatura: 80 });
    const mistura = mixFluidos([
        { fluido: aguaFria, volumeL: 50 },
        { fluido: aguaQuente, volumeL: 50 }
    ]);
    approx(mistura.refTemperatura, 25, 1e-6, 'Temperatura de referencia de 25 C deve ser preservada apos mistura');
    approx(mistura.refDensidade, 997, 1e-6, 'Densidade de referencia a 25 C deve ser preservada apos mistura');

    // 3. Tanque inicialmente vazio atualiza fluidoConteudo em regime passante
    const tanquePassante = new TanqueLogico('T-PASS', 'T-PASS', 0, 0);
    tanquePassante.volumeAtual = 0;
    tanquePassante.lastQin = 10;
    tanquePassante.lastQout = 10;
    tanquePassante.atualizarMisturaConteudo(0.1, aguaQuente, 0);
    approx(tanquePassante.fluidoConteudo.temperatura, 80, 1e-6, 'Tanque passante com volume zero deve assumir temperatura do fluido de entrada');

    // 4. Importador DWSIM extrai propriedades termofisicas (Density, Viscosity, SpecificHeat) de MaterialStream
    const graphicObjects = new Map([
        ['FeedOil', {
            name: 'FeedOil',
            objectType: 'MaterialStream',
            inputs: [],
            outputs: [{ targetName: 'V-01', connIndex: 0 }]
        }],
        ['V-01', {
            name: 'V-01',
            objectType: 'Valve',
            inputs: [{ sourceName: 'FeedOil', connIndex: 0 }],
            outputs: []
        }]
    ]);
    const simObjects = new Map([
        ['FeedOil', {
            name: 'FeedOil',
            type: 'MaterialStream',
            element: {
                querySelector(selector) {
                    const tag = selector.replace(':scope > ', '').trim();
                    const map = {
                        Temperature: '313.15', // 40 C
                        GaugePressure: '250000', // 2.5 bar manométrica
                        Flow: '0.010', // 10 L/s
                        Density: '860',
                        Viscosity: '0.035',
                        SpecificHeat: '2.0' // 2.0 kJ/(kg.K) -> 2000 J/(kg.K)
                    };
                    return map[tag] !== undefined ? { textContent: map[tag] } : null;
                },
                querySelectorAll() { return []; }
            }
        }]
    ]);
    const { workspace } = translateDwsimToWorkspace({ graphicObjects, simObjects });
    const src = workspace.components.find(c => c.snapshot?.type === 'source');
    assert.ok(src);
    approx(src.snapshot.properties.pressaoFonteBar, 2.5, 1e-6, 'GaugePressure de 250 kPa deve resultar em 2.5 bar');
    approx(src.snapshot.properties.fluidoEntrada.temperatura, 40, 1e-6);
    approx(src.snapshot.properties.fluidoEntrada.densidade, 860, 1e-6);
    approx(src.snapshot.properties.fluidoEntrada.viscosidadeDinamicaPaS, 0.035, 1e-6);
    approx(src.snapshot.properties.fluidoEntrada.calorEspecificoJkgK, 2000, 1e-6);
});

test('K da válvula é cobrado na área do cano: a perda do K independe da abertura', () => {
    const valvula = new ValvulaLogica('V-K', 'V-K', 0, 0);
    valvula.aplicarPerfilCaracteristica('custom');
    valvula.setTipoCaracteristica('linear');
    valvula.setCoeficienteVazao(800);
    valvula.setCoeficientePerda(5);
    const rho = 998;
    const vazaoLps = 4;
    const areaCano = valvula.getAreaConexaoM2();

    [0.2, 0.5, 1].forEach((abertura) => {
        const parametros = valvula.getParametrosHidraulicos(abertura);
        const kNaAreaEstrangulada = parametros.localLossCoeff - parametros.lossFromCv - parametros.appliedThrottlingLoss;
        const perdaDoK = pressureLossFromFlow(vazaoLps, parametros.hydraulicAreaM2, rho, kNaAreaEstrangulada);
        const perdaEsperada = pressureLossFromFlow(vazaoLps, areaCano, rho, 5);
        approx(perdaDoK, perdaEsperada, perdaEsperada * 1e-9, `Perda do K = 5·ρv²/2 no cano a ${abertura * 100}% de abertura`);
    });
    // Aberta por completo a área estrangulada é a do cano: K inalterado.
    const aberta = valvula.getParametrosHidraulicos(1);
    approx(aberta.localLossCoeff - aberta.lossFromCv, 5, 1e-9, 'K inalterado com a válvula 100% aberta');
});

test('trocador: fator F da LMTD reduz o calor trocado e F = 1 não muda nada', () => {
    const fluido = { nome: 'Fluido de teste', temperatura: 20, densidade: 1000, calorEspecificoJkgK: 4182 };
    const criar = () => {
        const trocador = new TrocadorCalorLogico('HX-F', 'HX-F', 0, 0);
        trocador.uaWPorK = 4182;
        trocador.temperaturaServicoC = 80;
        return trocador;
    };

    const padrao = criar();
    assert.equal(padrao.fatorF, 1, 'F nasce em 1');
    const base = padrao.calcularTrocaTermicaGlobal(fluido, 1, null, 0);
    approx(base.ef, 1 - Math.exp(-1), 1e-12, 'F = 1 mantém a efetividade NTU de antes');
    approx(base.ft, 1, 1e-12, 'FT exibido = 1');

    const reduzido = criar();
    reduzido.setFatorF(0.6);
    const comF = reduzido.calcularTrocaTermicaGlobal(fluido, 1, null, 0);
    approx(comF.ef, 1 - Math.exp(-0.6), 1e-12, 'ε-NTU usa UA·F');
    assert.ok(comF.duty < base.duty, 'F < 1 reduz o calor trocado');
    approx(comF.ft, 0.6, 1e-12, 'FT exibido propaga o F');
    approx(comF.duty, reduzido.uaWPorK * 0.6 * comF.lmtd, 1e-6, 'Q = UA·F·LMTD');

    reduzido.setFatorF(5);
    approx(reduzido.fatorF, 1, 1e-12, 'F é limitado a 1');
    reduzido.fatorF = 0;
    approx(reduzido.getFatorF(), 1, 1e-12, 'F inválido gravado em arquivo volta a 1');
});

test('trocador: K por corrente alimenta getParametrosHidraulicos(streamId)', () => {
    const trocador = new TrocadorCalorLogico('HX-K', 'HX-K', 0, 0);
    trocador.perdaLocalK = 3;
    assert.equal(trocador.perdaLocal2K, 0, 'K da corrente 2 nasce no mesmo padrão de antes');
    trocador.setPerdaLocal2(7);
    approx(trocador.getParametrosHidraulicos().localLossCoeff, 3, 1e-12, 'corrente 1 usa perdaLocalK');
    approx(trocador.getParametrosHidraulicos(1).localLossCoeff, 3, 1e-12);
    approx(trocador.getParametrosHidraulicos(2).localLossCoeff, 7, 1e-12, 'corrente 2 usa perdaLocal2K');
});

test('modelo físico: toggles têm textos em português e inglês', () => {
    // setLanguage dispara os painéis já registrados (exigem DOM); confere direto no dicionário, um bloco por idioma.
    const fonte = fs.readFileSync(new URL('../js/presentation/i18n/LanguageManager.js', import.meta.url), 'utf8');
    ['physicalModel', 'npshaRealistic', 'npshaRealisticTitle', 'benchActuator', 'benchActuatorTitle'].forEach((chave) => {
        assert.equal(fonte.split(`            ${chave}: '`).length - 1, 2, `chave toolbar.${chave} existe em pt e en`);
    });
});

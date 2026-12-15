// Fidelidade do importador DWSIM: cada teste cobre um bug do plano de validação (passo 3).
// Os casos com template usam os .dwxmz de `Testes/plantas dwsim/`, resolvidos no DWSIM 9.0.5;
// os demais montam um XML mínimo com a mesma estrutura que o DWSIM grava.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

import {
    DWSIM_TANK_MODEL,
    parseDwsimXml,
    readDwsimFile,
    translateDwsimToWorkspace
} from '../js/presentation/import/DwsimImporter.js';
import { BombaLogica } from '../js/domain/components/BombaLogica.js';
import { ValvulaLogica } from '../js/domain/components/ValvulaLogica.js';
import { buildPumpDwsimJsonData } from '../js/presentation/export/PumpDwsimJsonExporter.js';

const TEMPLATE_BOMBA_TANQUE = path.resolve('Testes/plantas dwsim/entradaBombaTanqueValvulaSPsaidacompipes.dwxmz');

function approx(actual, expected, tolerance, label) {
    assert.ok(
        Math.abs(actual - expected) <= tolerance,
        `${label}: esperado ${expected} +/- ${tolerance}, obtido ${actual}`
    );
}

async function importarTemplate(arquivo, opcoes) {
    const buffer = fs.readFileSync(arquivo);
    const xml = await readDwsimFile({
        arrayBuffer: async () => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
    });
    return translateDwsimToWorkspace(parseDwsimXml(xml), opcoes);
}

function importarXml(xml, opcoes) {
    return translateDwsimToWorkspace(parseDwsimXml(xml), opcoes);
}

function componentePorTag(workspace, tag) {
    const component = workspace.components.find((c) => c.snapshot.tag === tag);
    assert.ok(component, `componente ${tag} deve existir`);
    return component.snapshot.properties;
}

// ----- Montagem de XML mínimo no formato do DWSIM -----

function conectores(lista, tipo) {
    return lista.map(([alvo, indice = 0]) => (tipo === 'in'
        ? `<Connector IsAttached="true" ConnType="ConIn" AttachedFromObjID="${alvo}" AttachedFromConnIndex="${indice}" />`
        : `<Connector IsAttached="true" ConnType="ConOut" AttachedToObjID="${alvo}" AttachedToConnIndex="${indice}" />`)).join('');
}

function grafico(nome, objectType, { entradas = [], saidas = [] } = {}) {
    return `<GraphicObject><Type>Graphic</Type><ObjectType>${objectType}</ObjectType><Name>${nome}</Name><Tag>${nome}</Tag>`
        + `<X>0</X><Y>0</Y><InputConnectors>${conectores(entradas, 'in')}</InputConnectors>`
        + `<OutputConnectors>${conectores(saidas, 'out')}</OutputConnectors></GraphicObject>`;
}

function simulacao(nome, tipo, corpo) {
    return `<SimulationObject><Type>${tipo}</Type><ComponentName>${nome}</ComponentName>${corpo}</SimulationObject>`;
}

// Corrente com a fase 0 como o DWSIM grava: o <Compound> vem antes do <Properties> e traz
// <VolumetricFlow> com o dobro da vazão da corrente (VolumetricFraction = 2 no XML real).
function corrente(nome, { pressaoPa = 101325, vazaoM3s = 0.005 } = {}) {
    return simulacao(nome, 'DWSIM.Thermodynamics.Streams.MaterialStream',
        '<Phases><Phase><ID>0</ID><Compounds><Compound><Name>Water</Name>'
        + `<VolumetricFlow>${2 * vazaoM3s}</VolumetricFlow></Compound></Compounds>`
        + '<Properties>DWSIM.Thermodynamics.BaseClasses.PhaseProperties</Properties>'
        + `<Properties><pressure>${pressaoPa}</pressure><temperature>298.15</temperature>`
        + `<volumetric_flow>${vazaoM3s}</volumetric_flow><density>996.3</density>`
        + `<massflow>${vazaoM3s * 996.3}</massflow><viscosity>0.0009</viscosity></Properties>`
        + '</Phase></Phases>');
}

function secao(campos) {
    return `<Section ID="1">${Object.entries(campos).map(([tag, valor]) => `<${tag}>${valor}</${tag}>`).join('')}</Section>`;
}

function cano(nome, secoes) {
    return simulacao(nome, 'DWSIM.UnitOperations.UnitOperations.Pipe', `<Sections>OK${secoes.join('')}</Sections>`);
}

function documento(graficos, simulacoes) {
    return `<?xml version="1.0" encoding="utf-8"?><DWSIM_Simulation_Data>`
        + `<SimulationObjects>${simulacoes.join('')}</SimulationObjects>`
        + `<GraphicObjects>${graficos.join('')}</GraphicObjects></DWSIM_Simulation_Data>`;
}

// Fonte -> válvula -> dreno, sem canos, para testar só os parâmetros da válvula.
function plantaValvula(corpoValvula) {
    return documento([
        grafico('F', 'MaterialStream', { saidas: [['V']] }),
        grafico('V', 'Valve', { entradas: [['F']], saidas: [['D']] }),
        grafico('D', 'MaterialStream', { entradas: [['V']] })
    ], [
        corrente('F'),
        simulacao('V', 'DWSIM.UnitOperations.UnitOperations.Valve', corpoValvula),
        corrente('D')
    ]);
}

// ----- Testes -----

test('bug 1: bomba importada chega comandada a 100%, como no fluxograma do DWSIM', async () => {
    const { workspace } = await importarTemplate(TEMPLATE_BOMBA_TANQUE);
    const bomba = componentePorTag(workspace, 'PUMP-1');
    assert.equal(bomba.grauAcionamento, 100);
    assert.equal(bomba.acionamentoEfetivo, 0, 'o efetivo sobe pela rampa ao iniciar a simulação');
});

test('tanque importado é atmosférico, sem perdas de bocal e com saída no fundo, como o Tank.vb dinâmico do DWSIM', async () => {
    // Tank.vb: P_saída = 101325 + ρ·9,8·nível. Antes o tanque vinha fechado (pré-carga de 0,5 barg) e
    // bloqueava a vazão (TANK-1: 0 L/s contra 16,7 L/s no DWSIM). O padrão agora é o passante; o
    // atmosférico é a opção do importador.
    const { workspace } = await importarTemplate(TEMPLATE_BOMBA_TANQUE, { modeloTanque: DWSIM_TANK_MODEL.ATMOSFERICO });
    const tanque = componentePorTag(workspace, 'TANK-1');
    assert.equal(tanque.tipoTanque, 'atmosferico');
    assert.equal(tanque.considerarPerdasBocais, false, 'o DWSIM não tem perda de bocal');
    assert.equal(tanque.alturaBocalSaidaM, 0, 'a coluna de líquido inteira vale na saída');
    assert.equal('coeficienteSaida' in tanque, false, 'o coeficiente de saída fica no padrão do componente');
});

test('toggle do importador: o padrão é o passante (vaso fechado com a pré-carga da corrente); atmosférico é a opção', async () => {
    const buffer = fs.readFileSync(TEMPLATE_BOMBA_TANQUE);
    const xml = await readDwsimFile({
        arrayBuffer: async () => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
    });
    const parsed = parseDwsimXml(xml);
    const padrao = componentePorTag(translateDwsimToWorkspace(parsed).workspace, 'TANK-1');
    const atmosferico = componentePorTag(translateDwsimToWorkspace(parsed, { modeloTanque: DWSIM_TANK_MODEL.ATMOSFERICO }).workspace, 'TANK-1');
    const passante = componentePorTag(translateDwsimToWorkspace(parsed, { modeloTanque: DWSIM_TANK_MODEL.PASSANTE }).workspace, 'TANK-1');
    assert.deepEqual(padrao, passante, 'sem a opção, o importador usa o passante');
    assert.equal(atmosferico.tipoTanque, 'atmosferico');
    assert.equal(passante.tipoTanque, 'fechado');
    assert.equal(passante.coeficienteSaida, 0.82);
    assert.ok(Number.isFinite(passante.pressaoPreCargaBar), 'a pré-carga vem da pressão da corrente do DWSIM');
    assert.equal('pressaoPreCargaBar' in atmosferico, false, 'o atmosférico não leva pré-carga');
    assert.equal(passante.considerarPerdasBocais, false);
    assert.equal(passante.pressaoAlivioBar, null);
    assert.equal(passante.capacidadeMaxima, atmosferico.capacidadeMaxima, 'a geometria é a mesma nos dois modos');
});

function tanqueDinamico(corpo) {
    return `<Volume>1</Volume>${corpo}`;
}

function propriedadeDinamica(nome, valor) {
    return `<Property><Name>${nome}</Name><PropertyType>System.Double</PropertyType><Data>${valor}</Data></Property>`;
}

// Fonte -> tanque -> válvula -> dreno, com PID opcional (corpo do PID e do medidor em XML).
// O PID só atua no tanque de nível variável: os testes de PID usam a importação atmosférica.
function plantaTanque({ tanque = '', valvula = '<Kv>100</Kv><OpeningPct>50</OpeningPct>', pid = '', extras = [], modeloTanque = DWSIM_TANK_MODEL.ATMOSFERICO } = {}) {
    return importarXml(documento([
        grafico('F', 'MaterialStream', { saidas: [['T']] }),
        grafico('T', 'Tank', { entradas: [['F']], saidas: [['V']] }),
        grafico('V', 'Valve', { entradas: [['T']], saidas: [['D']] }),
        grafico('D', 'MaterialStream', { entradas: [['V']] })
    ], [
        corrente('F'),
        simulacao('T', 'DWSIM.UnitOperations.UnitOperations.Tank', tanqueDinamico(tanque)),
        simulacao('V', 'DWSIM.UnitOperations.UnitOperations.Valve', valvula),
        corrente('D'),
        ...(pid ? [simulacao('PID1', 'DWSIM.UnitOperations.SpecialOps.PIDController', pid)] : []),
        ...extras
    ]), { modeloTanque });
}

function corpoPid({
    sp = 1, kp = '<Kp>2</Kp>', ki = '<Ki>0.3</Ki>', reverso = true, min = 0, max = 100, offset = 0,
    manipulado = 'V', controladoId = 'T', unidade = 'm', propriedade = 'PROP_TK_2', manual = false
} = {}) {
    return `${kp}${ki}<Kd>0</Kd><Active>true</Active><ManualOverride>${manual}</ManualOverride>`
        + `<ReverseActing>${reverso}</ReverseActing><OutputMin>${min}</OutputMin><OutputMax>${max}</OutputMax>`
        + `<Offset>${offset}</Offset><SetPoint>${sp}</SetPoint>`
        + `<ManipulatedObjectData ID="${manipulado}" Name="${manipulado}" Property="PROP_VA_5" ObjectType="" PropertyUnitsType="none" PropertyUnits="" />`
        + `<ControlledObjectData ID="${controladoId}" Name="${controladoId}" Property="${propriedade}" ObjectType="" PropertyUnitsType="none" PropertyUnits="${unidade}" />`;
}

test('tanque: altura padrão é 2 m (Tank.vb) e o padrão usado fica registrado; <Property> dinâmico é lido', () => {
    const semAltura = plantaTanque();
    assert.equal(componentePorTag(semAltura.workspace, 'T').alturaUtilMetros, 2);
    assert.ok(semAltura.stats.defaults.some((d) => d.componente === 'T' && d.propriedade === 'altura útil' && d.valor === '2 m'));

    // O DWSIM 9 grava as propriedades dinâmicas como <Property>; só <Item> não achava "Height".
    const comAltura = plantaTanque({ tanque: `<DynamicProperties>${propriedadeDinamica('Height', 3)}${propriedadeDinamica('Liquid Level', 1.5)}</DynamicProperties>` });
    const tanque = componentePorTag(comAltura.workspace, 'T');
    assert.equal(tanque.alturaUtilMetros, 3);
    approx(tanque.volumeAtual, 500, 1e-9, 'nível inicial 1,5 m de 3 m = 500 L');
    assert.ok(!comAltura.stats.defaults.some((d) => d.propriedade === 'altura útil'));
});

test('válvula: característica segue o enum do Valve.vb (linear, igual porcentagem, rápida, definida pelo usuário, tabela)', () => {
    const caracteristica = (tipo, expressao = '') => {
        const { workspace, stats } = importarXml(plantaValvula('<Kv>100</Kv><OpeningPct>40</OpeningPct><FlowCoefficient>Kv</FlowCoefficient>'
            + '<EnableOpeningKvRelationship>true</EnableOpeningKvRelationship>'
            + `<DefinedOpeningKvRelationShipType>${tipo}</DefinedOpeningKvRelationShipType>`
            + (expressao ? `<PercentOpeningVersusPercentKvExpression>${expressao}</PercentOpeningVersusPercentKvExpression>` : '')));
        return { tipo: componentePorTag(workspace, 'V').tipoCaracteristica, avisos: stats.warnings.filter((w) => w.startsWith('V:')) };
    };
    assert.equal(caracteristica('EqualPercentage').tipo, 'equal_percentage');
    assert.equal(caracteristica('QuickOpening').tipo, 'quick_opening');
    assert.equal(caracteristica('Linear').tipo, 'linear');
    for (const expressao of ['1.0*OP', 'OP', '1*OP', ' 1.0 * OP ', 'op']) {
        const resultado = caracteristica('UserDefined', expressao);
        assert.equal(resultado.tipo, 'linear', `expressão "${expressao}"`);
        assert.equal(resultado.avisos.length, 0, `expressão linear "${expressao}" não gera aviso`);
    }
    const outraExpressao = caracteristica('UserDefined', '(OP/100)^2*100');
    assert.equal(outraExpressao.tipo, 'linear');
    assert.match(outraExpressao.avisos[0], /\(OP\/100\)\^2\*100.*não é linear/);
    // DataTable sem pontos (as listas X/Y ficam em valvula-tabela.test.mjs): linear com aviso.
    const tabela = caracteristica('DataTable');
    assert.equal(tabela.tipo, 'linear');
    assert.match(tabela.avisos[0], /tabela.*sem pontos válidos/);
    // Sem a tag, o padrão do Valve.vb é UserDefined "1.0*OP": linear e sem aviso.
    const semTag = importarXml(plantaValvula('<Kv>100</Kv><OpeningPct>40</OpeningPct><EnableOpeningKvRelationship>true</EnableOpeningKvRelationship>'));
    assert.equal(componentePorTag(semTag.workspace, 'V').tipoCaracteristica, 'linear');
    assert.equal(semTag.stats.warnings.length, 0);
});

test('válvula: <Actuator Delay> vira atrasoAtuadorS (ausente = 0)', () => {
    const comAtraso = importarXml(plantaValvula(`<Kv>100</Kv><OpeningPct>40</OpeningPct><DynamicProperties>${propriedadeDinamica('Actuator Delay', 2.5)}</DynamicProperties>`));
    assert.equal(componentePorTag(comAtraso.workspace, 'V').atrasoAtuadorS, 2.5);
    const semAtraso = importarXml(plantaValvula('<Kv>100</Kv><OpeningPct>40</OpeningPct>'));
    assert.equal(componentePorTag(semAtraso.workspace, 'V').atrasoAtuadorS, 0);
});

test('padrões silenciosos viram stats.defaults: Cv da válvula, fonte, dreno e trocador', () => {
    const { stats } = importarXml(documento([
        grafico('F', 'MaterialStream', { saidas: [['V']] }),
        grafico('V', 'Valve', { entradas: [['F']], saidas: [['HX']] }),
        grafico('HX', 'HeatExchanger', { entradas: [['V']], saidas: [['D']] }),
        grafico('D', 'MaterialStream', { entradas: [['HX']] })
    ], [
        simulacao('F', 'DWSIM.Thermodynamics.Streams.MaterialStream', '<Phases />'),
        simulacao('V', 'DWSIM.UnitOperations.UnitOperations.Valve', '<OpeningPct>40</OpeningPct>'),
        simulacao('HX', 'DWSIM.UnitOperations.UnitOperations.HeatExchanger', ''),
        simulacao('D', 'DWSIM.Thermodynamics.Streams.MaterialStream', '<Phases />')
    ]));
    const padrao = (componente, propriedade) => stats.defaults.find((d) => d.componente === componente && d.propriedade === propriedade);
    assert.equal(padrao('V', 'Cv')?.valor, '160');
    assert.ok(padrao('F', 'pressão da fonte'));
    assert.ok(padrao('F', 'vazão máxima da fonte'));
    assert.ok(padrao('D', 'pressão do dreno'));
    assert.equal(padrao('HX', 'área de troca')?.valor, '1 m²');
    assert.equal(padrao('HX', 'UA')?.valor, '2500 W/K');
    // Com os dados no arquivo, nenhum padrão é registrado.
    const completo = plantaValvula('<Kv>100</Kv><OpeningPct>40</OpeningPct>');
    assert.equal(importarXml(completo).stats.defaults.length, 0);
});

test('bomba: eficiência e NPSHr ausentes caem nos padrões 78% e 2,5 m e ficam registrados', () => {
    const { workspace, stats } = importarXml(documento([
        grafico('B', 'Pump')
    ], [
        simulacao('B', 'DWSIM.UnitOperations.UnitOperations.Pump', '<CalcMode>Delta_P</CalcMode><PressureIncrease>100000</PressureIncrease>')
    ]));
    approx(componentePorTag(workspace, 'B').eficienciaHidraulica, 0.78, 1e-12, 'eficiência padrão');
    approx(componentePorTag(workspace, 'B').npshRequeridoM, 2.5, 1e-12, 'NPSHr padrão');
    assert.ok(stats.defaults.some((d) => d.componente === 'B' && d.propriedade === 'eficiência hidráulica'));
    assert.ok(stats.defaults.some((d) => d.componente === 'B' && d.propriedade === 'NPSH requerido'));
});

test('temperatura do XML do DWSIM é sempre kelvin, inclusive abaixo de 150', () => {
    const trocador = (temperatura) => componentePorTag(importarXml(documento([
        grafico('F', 'MaterialStream', { saidas: [['HX']] }),
        grafico('HX', 'HeatExchanger', { entradas: [['F']], saidas: [['D']] }),
        grafico('D', 'MaterialStream', { entradas: [['HX']] })
    ], [
        corrente('F'),
        simulacao('HX', 'DWSIM.UnitOperations.UnitOperations.HeatExchanger', `<OutletTemperature>${temperatura}</OutletTemperature><Area>2</Area><OverallCoefficient>1000</OverallCoefficient>`),
        corrente('D')
    ])).workspace, 'HX').temperaturaServicoC;
    approx(trocador(325.15), 52, 1e-9, '325,15 K');
    approx(trocador(120), 120 - 273.15, 1e-9, '120 K não é 120 °C');
});

test('trocador: <CorrectionFactorLMTD> vira fatorF e o K dos lados não convertido gera aviso', () => {
    const trocador = (corpo) => importarXml(documento([
        grafico('F', 'MaterialStream', { saidas: [['HX']] }),
        grafico('HX', 'HeatExchanger', { entradas: [['F']], saidas: [['D']] }),
        grafico('D', 'MaterialStream', { entradas: [['HX']] })
    ], [
        corrente('F'),
        simulacao('HX', 'DWSIM.UnitOperations.UnitOperations.HeatExchanger', `<Area>2</Area><OverallCoefficient>1000</OverallCoefficient>${corpo}`),
        corrente('D')
    ]));
    const comFator = trocador('<CorrectionFactorLMTD>0.85</CorrectionFactorLMTD>');
    approx(componentePorTag(comFator.workspace, 'HX').fatorF, 0.85, 1e-12, 'fatorF do arquivo');
    assert.equal(componentePorTag(trocador('').workspace, 'HX').fatorF, 1, 'sem a tag, F = 1');
    assert.ok(comFator.stats.warnings.some((w) => w.startsWith('HX:') && /K .*não veio do DWSIM/.test(w)));
});

test('equipamento sem equivalente no GAAP: tipo registrado em skipped e aviso de topologia simplificada ao atravessá-lo', () => {
    const { workspace, stats } = importarXml(documento([
        grafico('F', 'MaterialStream', { saidas: [['M']] }),
        grafico('M', 'Mixer', { entradas: [['F']], saidas: [['V']] }),
        grafico('V', 'Valve', { entradas: [['M']], saidas: [['D']] }),
        grafico('D', 'MaterialStream', { entradas: [['V']] }),
        grafico('E', 'EnergyStream'),
        grafico('L', 'LevelGauge')
    ], [
        corrente('F'),
        simulacao('V', 'DWSIM.UnitOperations.UnitOperations.Valve', '<Kv>100</Kv><OpeningPct>50</OpeningPct>'),
        corrente('D')
    ]));
    assert.equal(stats.skipped, 1, 'só o Mixer conta; corrente de energia e medidor de nível têm tratamento próprio');
    assert.deepEqual([...stats.skippedTypes], ['Mixer']);
    const aviso = stats.warnings.find((w) => w.startsWith('M (Mixer)'));
    assert.ok(aviso, 'aviso nomeia o equipamento');
    assert.match(aviso, /topologia foi simplificada/);
    // O caminho atravessa o Mixer: a fonte fica ligada à válvula, como se ele fosse um cano.
    assert.equal(workspace.connections.length, 2);
});

test('PID: setpoint é convertido pela unidade da propriedade controlada (m -> altura útil, m³ -> capacidade, % direto)', () => {
    const altura = { tanque: `<DynamicProperties>${propriedadeDinamica('Height', 2)}</DynamicProperties>` };
    const setpoint = (opcoes) => {
        const planta = plantaTanque({ ...altura, pid: corpoPid(opcoes) });
        return { tanque: componentePorTag(planta.workspace, 'T'), avisos: planta.stats.warnings };
    };
    // Setpoint de 1 m numa altura útil de 2 m: 50%. A heurística antiga (sp <= 2,4 -> sp/2,4) daria 41,7%.
    assert.equal(setpoint({ sp: 1, unidade: 'm' }).tanque.setpoint, 50);
    // Tanque de 1 m³ e setpoint de 0,25 m³: 25% da capacidade.
    assert.equal(setpoint({ sp: 0.25, unidade: 'm3' }).tanque.setpoint, 25);
    assert.equal(setpoint({ sp: 0.25, unidade: 'm³' }).tanque.setpoint, 25);
    assert.equal(setpoint({ sp: 70, unidade: '%' }).tanque.setpoint, 70);
    assert.equal(setpoint({ sp: 0.4, unidade: 'fraction' }).tanque.setpoint, 40);
    assert.equal(setpoint({ sp: 150, unidade: 'cm' }).tanque.setpoint, 75);

    const semUnidade = setpoint({ sp: 1, unidade: '' });
    assert.equal(semUnidade.tanque.setpoint, 50, 'sem unidade reconhecível, vale a heurística (1 / 2 m)');
    assert.ok(semUnidade.avisos.some((w) => /unidade.*não foi reconhecida/.test(w)));
    const fora = setpoint({ sp: 5, unidade: 'm' });
    assert.equal(fora.tanque.setpoint, 99, 'acima da altura: limitado a 99%');
    assert.ok(fora.avisos.some((w) => /fora de 1 a 99%/.test(w)));
});

test('PID: com medidor de nível, a unidade é a da propriedade monitorada (Liquid Level em m), não o PropertyUnits do PID', async () => {
    // Template: SP 1,2 e PropertyUnits "m3", mas o medidor LG-1 mede Liquid Level (altura 2,4 m): 50%.
    const { workspace } = await importarTemplate(TEMPLATE_BOMBA_TANQUE);
    const tanque = componentePorTag(workspace, 'TANK-1');
    assert.equal(tanque.setpointAtivo, true);
    assert.equal(tanque.setpoint, 50);
    assert.equal(tanque.alturaUtilMetros, 2.4, 'Height dinâmico lido do <Property>');
});

test('PID: avisos de objeto manipulado, sentido de ação, limites, offset, ganhos padrão e atuadores', () => {
    const avisos = (opcoes, planta = {}) => plantaTanque({ pid: corpoPid(opcoes), ...planta }).stats.warnings.filter((w) => w.startsWith('T:'));

    // Configuração coerente (válvula de saída, ReverseActing = true, limites 0-100): sem aviso.
    assert.deepEqual(avisos({}), []);
    const passante = avisos({}, { modeloTanque: DWSIM_TANK_MODEL.PASSANTE });
    assert.ok(passante.some((w) => /vaso passante.*Tanque real/.test(w)), 'passante avisa que o controle de nível importado não atua');

    const naoValvula = avisos({ manipulado: 'OUTRA' });
    assert.ok(naoValvula.some((w) => /objeto manipulado.*"OUTRA".*não é uma válvula de entrada\/saída deste tanque/.test(w)));
    assert.ok(avisos({ reverso: false }).some((w) => /ReverseActing=false com válvula de saída/.test(w)));
    assert.ok(avisos({ min: 10, max: 80 }).some((w) => /limites de saída do PID \(10 a 80\)/.test(w)));
    assert.ok(avisos({ offset: 5 }).some((w) => /Offset do PID \(5\)/.test(w)));
    assert.ok(avisos({ manual: true }).some((w) => /modo manual/.test(w)));
    assert.ok(avisos({ kp: '', ki: '' }).some((w) => /Kp ausente.*kp = 4/.test(w)));
    assert.ok(avisos({ kp: '', ki: '' }).some((w) => /Ki ausente.*ki = 0.6/.test(w)));

    // Ganhos do arquivo são usados e não geram aviso (mesmo que coincidam com os padrões do GAAP).
    const { workspace, stats } = plantaTanque({ pid: corpoPid({ kp: '<Kp>4</Kp>', ki: '<Ki>0.6</Ki>' }) });
    assert.equal(componentePorTag(workspace, 'T').kp, 4);
    assert.equal(stats.warnings.length, 0);

    // Duas válvulas nas pernas do tanque: o GAAP atua nas duas, o PID do DWSIM só numa.
    const duasValvulas = importarXml(documento([
        grafico('F', 'MaterialStream', { saidas: [['VE']] }),
        grafico('VE', 'Valve', { entradas: [['F']], saidas: [['T']] }),
        grafico('T', 'Tank', { entradas: [['VE']], saidas: [['V']] }),
        grafico('V', 'Valve', { entradas: [['T']], saidas: [['D']] }),
        grafico('D', 'MaterialStream', { entradas: [['V']] })
    ], [
        corrente('F'),
        simulacao('VE', 'DWSIM.UnitOperations.UnitOperations.Valve', '<Kv>100</Kv><OpeningPct>50</OpeningPct>'),
        simulacao('T', 'DWSIM.UnitOperations.UnitOperations.Tank', tanqueDinamico('')),
        simulacao('V', 'DWSIM.UnitOperations.UnitOperations.Valve', '<Kv>100</Kv><OpeningPct>50</OpeningPct>'),
        corrente('D'),
        simulacao('PID1', 'DWSIM.UnitOperations.SpecialOps.PIDController', corpoPid({}))
    ]));
    assert.ok(duasValvulas.stats.warnings.some((w) => /atua em mais de um atuador \(VE, V\).*manipula só "V"/.test(w)));
});

test('bomba: curva tabelada que o ajuste parabólico não reproduz gera aviso de erro RMS; a parabólica não', () => {
    const pontos = [0, 0.01, 0.02, 0.03, 0.04];
    const planta = (head) => importarXml(documento([
        grafico('F', 'MaterialStream', { saidas: [['B']] }),
        grafico('B', 'Pump', { entradas: [['F']], saidas: [['D']] }),
        grafico('D', 'MaterialStream', { entradas: [['B']] })
    ], [
        corrente('F'),
        simulacao('B', 'DWSIM.UnitOperations.UnitOperations.Pump',
            '<CalcMode>Curves</CalcMode><PumpCurveSet><CurveHead>'
            + `<X>${pontos.map((q) => `<Item>${q}</Item>`).join('')}</X><Y>${head.map((y) => `<Item>${y}</Item>`).join('')}</Y>`
            + '<Enabled>true</Enabled><yunit>m</yunit><xunit>m3/s</xunit></CurveHead></PumpCurveSet>'),
        corrente('D')
    ]));
    const parabola = planta(pontos.map((q) => 40 * (1 - (q / 0.04) ** 2)));
    assert.equal(parabola.stats.warnings.filter((w) => w.startsWith('B:')).length, 0);
    // Curva plana e queda brusca no fim (típica de fabricante): longe de H0·(1 − (Q/Qmax)²).
    const plana = planta([40, 39, 38, 36, 0]);
    const aviso = plana.stats.warnings.find((w) => w.startsWith('B:'));
    assert.ok(aviso, 'aviso de curva tabelada');
    assert.match(aviso, /curva de carga tabelada desvia do modelo parabólico.*erro RMS de \d+\.\d%/);
});

test('bomba em modo Curves: parâmetros vêm do ajuste das curvas, não do ponto de operação', async () => {
    // As curvas do template foram exportadas pelo GAAP a partir de 5 bar de shutoff, 45 L/s
    // de vazão máxima e NPSHr de 2,5 m. O ponto de operação do DWSIM é 4,83 bar a 8,89 L/s.
    const { workspace } = await importarTemplate(TEMPLATE_BOMBA_TANQUE);
    const bomba = componentePorTag(workspace, 'PUMP-1');
    approx(bomba.pressaoMaxima, 5.0, 1e-4, 'shutoff (bar)');
    approx(bomba.vazaoNominal, 45, 1e-3, 'vazão máxima (L/s)');
    approx(bomba.npshRequeridoM, 2.5, 1e-4, 'NPSHr na vazão máxima (m)');
    approx(bomba.eficienciaHidraulica, 0.78, 1e-3, 'eficiência no BEP');
    approx(bomba.fracaoMelhorEficiencia, 0.72, 0.01, 'vazão do BEP / vazão máxima');
});

test('bug 2: vazão da fonte vem da fase 0, não do <Compound> que o DWSIM grava dobrado', async () => {
    const { workspace } = await importarTemplate(TEMPLATE_BOMBA_TANQUE);
    approx(componentePorTag(workspace, '10').vazaoMaxima, 8.8889, 1e-3, 'fonte 10 (L/s)');
    approx(componentePorTag(workspace, '11').vazaoMaxima, 0.25833, 1e-4, 'fonte 11 (L/s)');

    const sintetico = importarXml(documento([
        grafico('F', 'MaterialStream', { saidas: [['D']] }),
        grafico('D', 'MaterialStream', { entradas: [['F']] })
    ], [corrente('F', { vazaoM3s: 0.004 }), corrente('D')]));
    approx(componentePorTag(sintetico.workspace, 'F').vazaoMaxima, 4, 1e-9, 'XML mínimo (L/s)');
});

test('bug 3: pressão das correntes é absoluta no DWSIM e vira manométrica no GAAP, inclusive abaixo da atmosfera', async () => {
    const { workspace } = await importarTemplate(TEMPLATE_BOMBA_TANQUE);
    approx(componentePorTag(workspace, '10').pressaoFonteBar, 0.5 - 1.01325, 1e-6, 'fonte a 50 kPa abs');
    approx(componentePorTag(workspace, '11').pressaoFonteBar, 1.5 - 1.01325, 1e-4, 'fonte a 150 kPa abs');
    approx(componentePorTag(workspace, '6').pressaoSaidaBar, 4.1884, 1e-4, 'dreno acima da atmosfera');

    const sintetico = importarXml(documento([
        grafico('F', 'MaterialStream', { saidas: [['D']] }),
        grafico('D', 'MaterialStream', { entradas: [['F']] })
    ], [corrente('F', { pressaoPa: 101325 }), corrente('D', { pressaoPa: 38000 })]));
    approx(componentePorTag(sintetico.workspace, 'F').pressaoFonteBar, 0, 1e-9, 'fonte a 1 atm = 0 bar manométrica');
    approx(componentePorTag(sintetico.workspace, 'D').pressaoSaidaBar, 0.38 - 1.01325, 1e-9, 'dreno sob vácuo');
});

test('bug 4: Kv e Cv seguem <FlowCoefficient> como no Valve.vb do DWSIM', async () => {
    // Template: <Kv>220</Kv> com <FlowCoefficient>Cv</FlowCoefficient> -> o número já é Cv.
    const { workspace } = await importarTemplate(TEMPLATE_BOMBA_TANQUE);
    const valvula = componentePorTag(workspace, 'VALVE-1');
    assert.equal(valvula.cv, 220);
    assert.equal(valvula.tipoCaracteristica, 'linear');
    assert.equal(valvula.grauAbertura, 50);

    const emKv = importarXml(plantaValvula('<Kv>190.3</Kv><OpeningPct>40</OpeningPct>'
        + '<FlowCoefficient>Kv</FlowCoefficient><DefinedOpeningKvRelationShipType>EqualPercentage</DefinedOpeningKvRelationShipType>'
        + '<CharacteristicParameter>50</CharacteristicParameter><EnableOpeningKvRelationship>true</EnableOpeningKvRelationship>'));
    const v1 = componentePorTag(emKv.workspace, 'V');
    approx(v1.cv, 190.3 * 1.16, 1e-9, 'Kv convertido para Cv com o fator do Valve.vb (Cv = 1,16·Kv)');
    assert.equal(v1.unidadeCoeficienteVazao, 'kv', 'arquivo em Kv: o painel mostra Kv');
    assert.equal(valvula.unidadeCoeficienteVazao, 'cv', 'arquivo em Cv: o painel mostra Cv');
    const restaurada = Object.assign(new ValvulaLogica('V', 'V', 0, 0), { cv: v1.cv, unidadeCoeficienteVazao: v1.unidadeCoeficienteVazao });
    // O componente converte Cv -> Kv com 0,865 (não com 1/1,16 do DWSIM): o painel difere 0,34% do Kv do arquivo.
    approx(restaurada.getCoeficienteVazaoNaUnidade(), 190.3, 190.3 * 0.004, 'o painel mostra o Kv do arquivo (±0,4%)');
    assert.equal(v1.tipoCaracteristica, 'equal_percentage');
    assert.equal(v1.rangeabilidade, 50, 'rangeabilidade = CharacteristicParameter do DWSIM');

    const enumNumerico = importarXml(plantaValvula('<Kv>100</Kv><OpeningPct>40</OpeningPct><FlowCoefficient>1</FlowCoefficient>'));
    assert.equal(componentePorTag(enumNumerico.workspace, 'V').cv, 100, 'FlowCoefficient = 1 é Cv');
    assert.equal(componentePorTag(enumNumerico.workspace, 'V').unidadeCoeficienteVazao, 'cv');
    const semUnidade = componentePorTag(importarXml(plantaValvula('<Kv>100</Kv><OpeningPct>40</OpeningPct>')).workspace, 'V');
    assert.equal(semUnidade.unidadeCoeficienteVazao, 'kv', 'sem <FlowCoefficient>, o número é tratado como Kv');
    // Valve.vb: EnableOpeningKvRelationship = False e CharacteristicParameter = 50 quando a tag falta.
    assert.equal(semUnidade.grauAbertura, 100, 'sem <EnableOpeningKvRelationship>, o DWSIM usa o coeficiente cheio');
    const semParametro = componentePorTag(importarXml(plantaValvula('<Kv>100</Kv><OpeningPct>40</OpeningPct>'
        + '<DefinedOpeningKvRelationShipType>EqualPercentage</DefinedOpeningKvRelationShipType>'
        + '<EnableOpeningKvRelationship>true</EnableOpeningKvRelationship>')).workspace, 'V');
    assert.equal(semParametro.grauAbertura, 40);
    assert.equal(semParametro.rangeabilidade, 50, 'sem <CharacteristicParameter>, a rangeabilidade do DWSIM é 50');

    // `aberta` segue o limiar de vedação do domínio (0,05%), e não 0,5%.
    const comRelacao = (abertura) => componentePorTag(importarXml(plantaValvula(`<Kv>100</Kv><OpeningPct>${abertura}</OpeningPct>`
        + '<FlowCoefficient>Kv</FlowCoefficient><EnableOpeningKvRelationship>true</EnableOpeningKvRelationship>')).workspace, 'V');
    const quaseFechada = comRelacao(0.3);
    assert.equal(quaseFechada.grauAbertura, 0.3);
    assert.equal(quaseFechada.aberta, true, 'a 0,3% a válvula já deixa passar vazão');
    const vedada = comRelacao(0.03);
    assert.equal(vedada.grauAbertura, 0, 'abaixo de 0,05% a abertura é zerada, como em setAbertura');
    assert.equal(vedada.aberta, false);

    const semRelacao = importarXml(plantaValvula('<Kv>100</Kv><OpeningPct>40</OpeningPct><FlowCoefficient>Cv</FlowCoefficient>'
        + '<DefinedOpeningKvRelationShipType>EqualPercentage</DefinedOpeningKvRelationShipType>'
        + '<EnableOpeningKvRelationship>false</EnableOpeningKvRelationship>'));
    const v2 = componentePorTag(semRelacao.workspace, 'V');
    assert.equal(v2.grauAbertura, 100, 'sem relação abertura/Kv o DWSIM usa o coeficiente cheio');
    assert.equal(v2.tipoCaracteristica, 'linear');
});

test('bug 5: efetividade máxima do trocador não copia a eficiência térmica resolvida pelo DWSIM', async () => {
    // Template em CalcBothTemp_UA: <ThermalEfficiency>51,58</ThermalEfficiency> é resultado.
    const { workspace } = await importarTemplate(TEMPLATE_BOMBA_TANQUE);
    assert.equal(componentePorTag(workspace, 'HX-1').efetividadeMaxima, 1);

    const especificada = importarXml(documento([
        grafico('F', 'MaterialStream', { saidas: [['HX']] }),
        grafico('HX', 'HeatExchanger', { entradas: [['F']], saidas: [['D']] }),
        grafico('D', 'MaterialStream', { entradas: [['HX']] })
    ], [
        corrente('F'),
        simulacao('HX', 'DWSIM.UnitOperations.UnitOperations.HeatExchanger',
            '<CalculationMode>ThermalEfficiency</CalculationMode><ThermalEfficiency>60</ThermalEfficiency>'
            + '<OverallCoefficient>1000</OverallCoefficient><Area>2</Area>'),
        corrente('D')
    ]));
    approx(componentePorTag(especificada.workspace, 'HX').efetividadeMaxima, 0.6, 1e-9, 'modo ThermalEfficiency');
});

test('canos: trechos em série somam, Quantidade multiplica, rugosidade sai do material e o trecho esquemático é descontado', () => {
    const { workspace, stats } = importarXml(documento([
        grafico('F', 'MaterialStream', { saidas: [['P1']] }),
        grafico('P1', 'Pipe', { entradas: [['F']], saidas: [['S1']] }),
        grafico('S1', 'MaterialStream', { entradas: [['P1']], saidas: [['P2']] }),
        grafico('P2', 'Pipe', { entradas: [['S1']], saidas: [['V']] }),
        grafico('V', 'Valve', { entradas: [['P2']], saidas: [['D']] }),
        grafico('D', 'MaterialStream', { entradas: [['V']] })
    ], [
        corrente('F'),
        cano('P1', [
            secao({ TipoSegmento: 'Tubulaosimples', Quantidade: 3, Material: 'Aço Bruto', Comprimento: 1, DI: 3.149608, PipeWallRugosity: 0 }),
            secao({ TipoSegmento: 'Curva Normal 45° [1]', Quantidade: 2, Material: 'Aço Bruto', Comprimento: 0.1, DI: 3.149608 }),
            secao({ TipoSegmento: 'Delta P fixo [27]', Quantidade: 1, Material: 'Aço Bruto', Comprimento: 0.1, DI: 0.2 })
        ]),
        corrente('S1'),
        cano('P2', [
            secao({ TipoSegmento: 'Tubulaosimples', Quantidade: 1, Material: 'UserDefined', Comprimento: 2, DI: 3.149608, PipeWallRugosity: 0.0001 })
        ]),
        simulacao('V', 'DWSIM.UnitOperations.UnitOperations.Valve', '<Kv>100</Kv><OpeningPct>50</OpeningPct>'),
        corrente('D')
    ]));

    const idFonte = workspace.components.find((c) => c.snapshot.tag === 'F').id;
    const idValvula = workspace.components.find((c) => c.snapshot.tag === 'V').id;
    const idDreno = workspace.components.find((c) => c.snapshot.tag === 'D').id;
    const fonteValvula = workspace.connections.find((c) => c.sourceId === idFonte && c.targetId === idValvula);
    const valvulaDreno = workspace.connections.find((c) => c.sourceId === idValvula && c.targetId === idDreno);

    // 3 m (P1) + 2 curvas 45° com L/D = 16 (Pipe.vb, Kfit [1]) + 2 m (P2): é o comprimento do cano no GAAP.
    const curvaM = 2 * 16 * 3.149608 * 0.0254;
    approx(fonteValvula.comprimentoM, 3 + curvaM + 2, 1e-9, 'comprimento (m)');
    approx(fonteValvula.diameterM, 0.08, 1e-6, 'diâmetro (m)');
    approx(fonteValvula.roughnessMm, ((3 + curvaM) * 0.0457 + 2 * 0.1) / (5 + curvaM), 1e-9, 'rugosidade média ponderada (mm)');
    assert.equal(fonteValvula.perdaLocalK, 0, 'acessório L/D não vira K');
    assert.equal(stats.skipped, 1, 'só o ΔP fixo [27] fica sem tradução');
    assert.ok(stats.skippedTypes.has('PipeFitting'), 'acessório não traduzido fica registrado');

    // Ligação direta por corrente: no DWSIM não há perda; no GAAP o cano ideal tem 0 m.
    assert.equal(valvulaDreno.comprimentoM, 0);
});

test('canos: acessórios K do DWSIM viram perda local na velocidade do cano, com Quantidade', () => {
    const planta = (secoes) => importarXml(documento([
        grafico('F', 'MaterialStream', { saidas: [['P1']] }),
        grafico('P1', 'Pipe', { entradas: [['F']], saidas: [['D']] }),
        grafico('D', 'MaterialStream', { entradas: [['P1']] })
    ], [corrente('F'), cano('P1', secoes), corrente('D')]));
    const conexao = ({ workspace }) => workspace.connections[0];

    // Cano de 4" com entrada normal (K 0,78, Kfit [18]) e 2 saídas normais (K 1, [26]) no mesmo 4",
    // mais uma redução 2:1 (K 5,67, [23]) de 2": na velocidade do cano de 4" ela pesa (4/2)⁴ = 16×.
    const comK = planta([
        secao({ TipoSegmento: 'Tubulaosimples', Quantidade: 1, Material: 'Steel', Comprimento: 10, DI: 4 }),
        secao({ TipoSegmento: 'Entrada Normal [18]', Quantidade: 1, Material: 'Steel', Comprimento: 0.1, DI: 4 }),
        secao({ TipoSegmento: 'Saida Normal [26]', Quantidade: 2, Material: 'Steel', Comprimento: 0.1, DI: 4 }),
        secao({ TipoSegmento: 'Reducao Normal 2:1 [23]', Quantidade: 1, Material: 'Steel', Comprimento: 0.1, DI: 2 })
    ]);
    approx(conexao(comK).perdaLocalK, 0.78 + (2 * 1) + (5.67 * 16), 1e-9, 'Σ K na velocidade do cano');
    approx(conexao(comK).comprimentoM, 10, 1e-9, 'acessório K não soma comprimento');
    assert.equal(comK.stats.skipped, 0);

    // Só acessórios K, sem tubo reto: o cano fica com o diâmetro do acessório e o K dele.
    const soK = planta([secao({ TipoSegmento: 'Saida Borda [25]', Quantidade: 1, Material: 'Steel', Comprimento: 0.1, DI: 2 })]);
    approx(conexao(soK).perdaLocalK, 1, 1e-9);
    approx(conexao(soK).diameterM, 2 * 0.0254, 1e-9);

    // Válvula globo de 2" (L/D 340 → 17,3 m) num cano de 4" com 1 m de tubo reto: o diâmetro
    // continua o do tubo reto, e a válvula entra como comprimento equivalente em 4" (× (4/2)⁵).
    const globo = planta([
        secao({ TipoSegmento: 'Tubulaosimples', Quantidade: 1, Material: 'Steel', Comprimento: 1, DI: 4 }),
        secao({ TipoSegmento: 'Valvula Globo [7]', Quantidade: 1, Material: 'Steel', Comprimento: 0.1, DI: 2 })
    ]);
    approx(conexao(globo).diameterM, 4 * 0.0254, 1e-9, 'referência no tubo reto, não no acessório');
    approx(conexao(globo).comprimentoM, 1 + (340 * 2 * 0.0254 * 32), 1e-9);

    // Índice desconhecido não é inventado.
    const desconhecido = planta([
        secao({ TipoSegmento: 'Tubulaosimples', Quantidade: 1, Material: 'Steel', Comprimento: 5, DI: 4 }),
        secao({ TipoSegmento: 'Acessorio novo [99]', Quantidade: 1, Material: 'Steel', Comprimento: 0.1, DI: 4 })
    ]);
    assert.equal(desconhecido.stats.skipped, 1);
    assert.equal(conexao(desconhecido).perdaLocalK, 0);
});

test('canos: elevação do DWSIM não é importada, mas fica registrada para o aviso da importação', async () => {
    const { setLanguage, t } = await import('../js/presentation/i18n/LanguageManager.js');
    const planta = (secoes) => importarXml(documento([
        grafico('F', 'MaterialStream', { saidas: [['P1']] }),
        grafico('P1', 'Pipe', { entradas: [['F']], saidas: [['D']] }),
        grafico('D', 'MaterialStream', { entradas: [['P1']] })
    ], [corrente('F'), cano('P1', secoes), corrente('D')]));

    // Elevação × Quantidade só no tubo reto; o DWSIM zera a do acessório (Pipe.vb).
    const { stats, workspace } = planta([
        secao({ TipoSegmento: 'Tubulaosimples', Quantidade: 2, Material: 'Steel', Comprimento: 5, DI: 4, Elevacao: 1.5 }),
        secao({ TipoSegmento: 'Joelho em 90° [22]', Quantidade: 1, Material: 'Steel', Comprimento: 0.1, DI: 4, Elevacao: 9 })
    ]);
    assert.equal(stats.ignoredElevations.length, 1);
    assert.deepEqual(stats.ignoredElevations[0].pipeTags, ['P1']);
    approx(stats.ignoredElevations[0].elevationM, 3, 1e-12);
    assert.equal(workspace.config.usarAlturaRelativa, false, 'a importação segue sem altura relativa');

    setLanguage('pt');
    const aviso = t('toolbar.importDwsimElevationIgnored', { pipes: 'P1', elevationM: 3, headBar: 0.294 });
    // A suíte roda num processo só: um teste anterior deixa o PropertyPanelController inscrito na troca
    // de idioma, com o DOM falso já removido. setLanguage troca o idioma antes de avisar os inscritos,
    // então o erro desse inscrito é tolerado e o idioma volta a PT no finally.
    const trocarIdioma = (idioma) => { try { setLanguage(idioma); } catch { /* inscrito vazado de outro teste */ } };
    try {
        trocarIdioma('en');
        assert.match(t('toolbar.importDwsimElevationIgnored', { pipes: 'P1', elevationM: -2, headBar: 0.196 }),
            /Pipe P1.*drops 2\.00 m.*0\.196 bar.*lower/);
        assert.match(t('toolbar.importDwsimElevationHint'), /Relative Height/);
        assert.doesNotThrow(() => t('toolbar.importDwsimElevationIgnored'), 'parâmetros ausentes não quebram o alerta');
    } finally {
        trocarIdioma('pt');
    }
    assert.match(aviso, /P1.*sobe 3\.00 m.*0\.294 bar.*mais alta/);

    const plano = planta([secao({ TipoSegmento: 'Tubulaosimples', Quantidade: 1, Material: 'Steel', Comprimento: 5, DI: 4, Elevacao: 0 })]);
    assert.equal(plano.stats.ignoredElevations.length, 0, 'sem desnível, sem aviso');
});

test('canos em série com diâmetros diferentes viram comprimento equivalente no diâmetro do trecho mais longo', () => {
    const { workspace } = importarXml(documento([
        grafico('F', 'MaterialStream', { saidas: [['P1']] }),
        grafico('P1', 'Pipe', { entradas: [['F']], saidas: [['D']] }),
        grafico('D', 'MaterialStream', { entradas: [['P1']] })
    ], [
        corrente('F'),
        cano('P1', [
            secao({ TipoSegmento: 'Tubulaosimples', Quantidade: 1, Material: 'Steel', Comprimento: 10, DI: 4 }),
            secao({ TipoSegmento: 'Tubulaosimples', Quantidade: 1, Material: 'Steel', Comprimento: 1, DI: 2 })
        ]),
        corrente('D')
    ]));
    const conexao = workspace.connections[0];
    approx(conexao.diameterM, 4 * 0.0254, 1e-9, 'diâmetro de referência');
    // 1 m em 2" equivale a 1·(4/2)^5 = 32 m em 4": 10 + 32 = 42 m.
    approx(conexao.comprimentoM, 42, 1e-9, 'comprimento equivalente (m)');
});

test('canos: rugosidade média pesa pelo comprimento equivalente e aceita nome de material com espaço', () => {
    const { workspace } = importarXml(documento([
        grafico('F', 'MaterialStream', { saidas: [['P1']] }),
        grafico('P1', 'Pipe', { entradas: [['F']], saidas: [['D']] }),
        grafico('D', 'MaterialStream', { entradas: [['P1']] })
    ], [
        corrente('F'),
        cano('P1', [
            secao({ TipoSegmento: 'Tubulaosimples', Quantidade: 1, Material: 'PVC', Comprimento: 10, DI: 4 }),
            secao({ TipoSegmento: 'Tubulaosimples', Quantidade: 1, Material: 'Cast Iron', Comprimento: 1, DI: 2, PipeWallRugosity: 0.009 })
        ]),
        corrente('D')
    ]));
    // PVC 1,5e-6 m em 10 m equivalentes; ferro fundido 2,59e-4 m em 32 m equivalentes.
    approx(workspace.connections[0].roughnessMm, ((10 * 0.0015) + (32 * 0.259)) / 42, 1e-9, 'rugosidade (mm)');
});

test('bomba: pontos H = 0 depois da vazão máxima não puxam o ajuste da curva', () => {
    const pontos = [0, 0.01, 0.02, 0.03, 0.04, 0.05, 0.06];
    const head = pontos.map((q) => Math.max(0, 40 * (1 - (q / 0.04) ** 2)));
    const curva = (tag, ys, unidade) => `<${tag}><X>${pontos.map((q) => `<Item>${q}</Item>`).join('')}</X>`
        + `<Y>${ys.map((y) => `<Item>${y}</Item>`).join('')}</Y><Enabled>true</Enabled>`
        + `<yunit>${unidade}</yunit><xunit>m3/s</xunit></${tag}>`;
    const { workspace } = importarXml(documento([
        grafico('F', 'MaterialStream', { saidas: [['B']] }),
        grafico('B', 'Pump', { entradas: [['F']], saidas: [['D']] }),
        grafico('D', 'MaterialStream', { entradas: [['B']] })
    ], [
        corrente('F'),
        simulacao('B', 'DWSIM.UnitOperations.UnitOperations.Pump',
            `<PumpCurveSet>${curva('CurveHead', head, 'm')}</PumpCurveSet><CalcMode>Curves</CalcMode>`),
        corrente('D')
    ]));
    const bomba = componentePorTag(workspace, 'B');
    approx(bomba.vazaoNominal, 40, 1e-6, 'vazão máxima (L/s)');
    approx(bomba.pressaoMaxima, 40 * 997 * 9.81 * 1e-5, 1e-9, 'shutoff (bar)');
});

test('bomba sem curva de NPSHr: o <NPSH> do DWSIM é o disponível e não vira NPSHr', () => {
    const planta = (corpoBomba) => importarXml(documento([
        grafico('F', 'MaterialStream', { saidas: [['B']] }),
        grafico('B', 'Pump', { entradas: [['F']], saidas: [['D']] }),
        grafico('D', 'MaterialStream', { entradas: [['B']] })
    ], [
        corrente('F'),
        simulacao('B', 'DWSIM.UnitOperations.UnitOperations.Pump', corpoBomba),
        corrente('D')
    ]));
    // Pump.vb: NPSH = (Pi − Pbub)/(ρ·9,81); sem curva habilitada, CurveNPSHr = 0.
    const semCurva = componentePorTag(planta('<CalcMode>Delta_P</CalcMode><NPSH>10.3</NPSH><CurveNPSHr>0</CurveNPSHr>').workspace, 'B');
    approx(semCurva.npshRequeridoM, 2.5, 1e-9, 'NPSHr padrão quando o DWSIM não tem NPSHr');
    const comCurva = componentePorTag(planta('<CalcMode>Delta_P</CalcMode><NPSH>10.3</NPSH><CurveNPSHr>3.2</CurveNPSHr>').workspace, 'B');
    approx(comCurva.npshRequeridoM, 3.2, 1e-9, 'NPSHr do CurveNPSHr');
});

test('bomba fora do modo Curves: ΔP e η fixos, vazão da corrente e nada de vazão máxima de 0,1 L/s', () => {
    const planta = (corpoBomba) => importarXml(documento([
        grafico('F', 'MaterialStream', { saidas: [['B']] }),
        grafico('B', 'Pump', { entradas: [['F']], saidas: [['D']] }),
        grafico('D', 'MaterialStream', { entradas: [['B']] })
    ], [
        corrente('F', { vazaoM3s: 0.004 }),
        simulacao('B', 'DWSIM.UnitOperations.UnitOperations.Pump', corpoBomba),
        corrente('D')
    ]));
    // Pump.vb: CurveFlow só é preenchido no ramo Curves, então fica em 0 nos outros modos.
    for (const modo of ['Delta_P', 'OutletPressure', 'Power']) {
        const bomba = componentePorTag(planta(`<CalcMode>${modo}</CalcMode><PressureIncrease>300000</PressureIncrease><DeltaP>300000</DeltaP><Efficiency>70</Efficiency><CurveFlow>0</CurveFlow>`).workspace, 'B');
        assert.equal(bomba.modoCurva, 'dpFixo', modo);
        approx(bomba.pressaoMaxima, 3, 1e-9, `${modo}: ΔP fixo (bar)`);
        approx(bomba.eficienciaHidraulica, 0.7, 1e-9, `${modo}: η digitado`);
        approx(bomba.vazaoNominal, 8, 1e-9, `${modo}: faixa do gráfico = 2× a vazão da corrente (L/s)`);
    }
    const semCorrente = importarXml(documento([
        grafico('B', 'Pump')
    ], [
        simulacao('B', 'DWSIM.UnitOperations.UnitOperations.Pump', '<CalcMode>Delta_P</CalcMode><PressureIncrease>100000</PressureIncrease><Efficiency>60</Efficiency>')
    ]));
    assert.ok(componentePorTag(semCorrente.workspace, 'B').vazaoNominal >= 1, 'sem corrente ligada ainda há faixa útil');
});

test('bomba em modo Curves continua com curva (modoCurva padrão)', async () => {
    const { workspace } = await importarTemplate(TEMPLATE_BOMBA_TANQUE);
    assert.equal(componentePorTag(workspace, 'PUMP-1').modoCurva, 'curva');
});

// Interpolante racional de 1ª ordem (Berrut, Floater-Hormann com d = 0): reproduz a carga, a
// eficiência e a potência que o DWSIM grava para as bombas em modo Curves.
function interpolarComoDwsim(xs, ys, x) {
    let numerador = 0;
    let denominador = 0;
    for (let k = 0; k < xs.length; k += 1) {
        if (x === xs[k]) return ys[k];
        const termo = (k % 2 === 0 ? 1 : -1) / (x - xs[k]);
        numerador += termo * ys[k];
        denominador += termo;
    }
    return numerador / denominador;
}

test('curva exportada para o DWSIM tem pontos suficientes para a interpolacao dele seguir a parabola do GAAP', () => {
    const bomba = new BombaLogica('P-exp', 'P-exp', 0, 0);
    bomba.vazaoNominal = 45;
    bomba.pressaoMaxima = 5;
    const dados = buildPumpDwsimJsonData(null, bomba);
    const { X, Y } = dados.CurveHead;
    const cargaShutoffM = Y[0];

    // Até metade da vazão máxima (faixa usual de operação), a cada 0,1 L/s.
    let erroMaximo = 0;
    for (let vazaoLps = 0.1; vazaoLps <= 22.5; vazaoLps += 0.1) {
        const vazaoM3s = vazaoLps / 1000;
        const exata = cargaShutoffM * (1 - ((vazaoLps / 45) ** 2));
        erroMaximo = Math.max(erroMaximo, Math.abs(interpolarComoDwsim(X, Y, vazaoM3s) - exata) / exata);
    }
    assert.ok(erroMaximo < 1e-3, `Erro da carga interpolada pelo DWSIM: ${(erroMaximo * 100).toFixed(3)}%`);
});

test('controller: o relatório da importação lista tipos ignorados, avisos e padrões, com limite de linhas', async () => {
    const { formatImportReport } = await import('../js/presentation/controllers/DwsimImportController.js');
    const stats = {
        skippedTypes: new Set(['Mixer']),
        warnings: Array.from({ length: 10 }, (_, i) => `T: aviso ${i}`),
        defaults: [{ componente: 'V', propriedade: 'Cv', valor: '160' }]
    };
    const texto = formatImportReport(stats, 'pt');
    assert.match(texto, /Tipos DWSIM sem equivalente: Mixer/);
    assert.match(texto, /Avisos da importação:/);
    assert.match(texto, /aviso 0/);
    assert.doesNotMatch(texto, /aviso 9/, 'só as primeiras linhas vão para o alerta');
    assert.match(texto, /e mais 2/);
    assert.match(texto, /V: Cv = 160/);
    assert.equal(formatImportReport({ skippedTypes: new Set(), warnings: [], defaults: [] }, 'pt'), '');
});

// DOM mínimo para o popup "Importar DWSIM": só o que o controller usa.
function criarDomDoPopup() {
    const docListeners = {};
    const doc = { activeElement: null };
    const criar = (id, { dataset = {}, filhos = {} } = {}) => {
        const listeners = {};
        const classes = new Set();
        return {
            id, dataset, attributes: {}, textContent: '', title: '', children: [], clicks: 0, filhos,
            classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
            addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
            dispatch(type, event) { return (listeners[type] || []).map((fn) => fn(event)); },
            setAttribute(name, value) {
                // Imita o navegador: aria-hidden com o foco dentro do popup é bloqueado.
                if (name === 'aria-hidden' && value === 'true' && this.children.includes(doc.activeElement)) {
                    throw new Error('aria-hidden com o foco dentro do popup');
                }
                this.attributes[name] = value;
            },
            focus() { doc.activeElement = this; },
            click() { this.clicks += 1; this.dispatch('click', { target: this }); },
            querySelector(selector) { return this.filhos[selector] || null; },
            querySelectorAll(selector) {
                if (selector === '[data-tank-model]') return this.children.filter((c) => 'tankModel' in c.dataset);
                if (selector === '[data-dwsim-import-close]') return this.children.filter((c) => 'dwsimImportClose' in c.dataset);
                return [];
            }
        };
    };
    const opcao = (id, tankModel) => criar(id, { dataset: { tankModel }, filhos: { b: criar(`${id}-b`), span: criar(`${id}-span`) } });
    const fechar = (id) => criar(id, { dataset: { dwsimImportClose: '' } });
    const elementos = {
        'btn-import-dwsim': criar('btn-import-dwsim', { filhos: { span: criar('btn-import-dwsim-span') } }),
        'input-import-dwsim': criar('input-import-dwsim'),
        'dwsim-import-modal': criar('dwsim-import-modal'),
        'dwsim-import-title': criar('dwsim-import-title'),
        'dwsim-import-intro': criar('dwsim-import-intro'),
        'btn-dwsim-import-close': fechar('btn-dwsim-import-close'),
        'btn-dwsim-import-passante': opcao('btn-dwsim-import-passante', 'passante'),
        'btn-dwsim-import-atmosferico': opcao('btn-dwsim-import-atmosferico', 'atmosferico'),
        'btn-dwsim-import-cancel': fechar('btn-dwsim-import-cancel'),
        backdrop: fechar('backdrop')
    };
    elementos['dwsim-import-modal'].children.push(
        elementos.backdrop, elementos['btn-dwsim-import-close'], elementos['btn-dwsim-import-passante'],
        elementos['btn-dwsim-import-atmosferico'], elementos['btn-dwsim-import-cancel']
    );
    Object.assign(doc, {
        getElementById: (id) => elementos[id] || null,
        addEventListener: (type, fn) => { (docListeners[type] ||= []).push(fn); },
        removeEventListener: (type, fn) => { docListeners[type] = (docListeners[type] || []).filter((f) => f !== fn); },
        keydown: (key) => (docListeners.keydown || []).forEach((fn) => fn({ key }))
    });
    return { doc, elementos };
}

// Monta o controller sobre o DOM falso, com um importador falso que só registra a chamada.
async function comPopup(fn) {
    const { setupDwsimImportController } = await import('../js/presentation/controllers/DwsimImportController.js');
    const { doc, elementos } = criarDomDoPopup();
    const chamadas = [];
    const importDocument = async (_engine, file, options) => {
        chamadas.push({ file, options });
        return { restored: false, workspace: { components: [] }, stats: {} };
    };
    const documentoAnterior = globalThis.document;
    const alertAnterior = globalThis.alert;
    globalThis.document = doc;
    globalThis.alert = () => {};
    try {
        const teardown = setupDwsimImportController({ engine: {}, importDocument });
        await fn({ doc, elementos, chamadas });
        teardown();
    } finally {
        globalThis.document = documentoAnterior;
        globalThis.alert = alertAnterior;
    }
}

async function escolherEImportar(elementos, idOpcao) {
    elementos['btn-import-dwsim'].click();
    elementos[idOpcao].click();
    const event = { target: { files: [{ name: 'planta.dwxmz' }], value: 'planta.dwxmz' } };
    await Promise.all(elementos['input-import-dwsim'].dispatch('change', event));
}

test('controller: a opção do popup vira o modelo do tanque; o padrão é passante', async () => {
    const { resolveDwsimTankModel } = await import('../js/presentation/controllers/DwsimImportController.js');
    assert.equal(resolveDwsimTankModel('atmosferico'), DWSIM_TANK_MODEL.ATMOSFERICO);
    assert.equal(resolveDwsimTankModel('passante'), DWSIM_TANK_MODEL.PASSANTE);
    assert.equal(resolveDwsimTankModel(undefined), DWSIM_TANK_MODEL.PASSANTE);
});

test('controller: "Importar DWSIM" abre o popup antes do arquivo; Esc, ✖, Cancelar e fundo fecham sem importar', async () => {
    await comPopup(async ({ doc, elementos, chamadas }) => {
        const modal = elementos['dwsim-import-modal'];
        const input = elementos['input-import-dwsim'];
        const abrir = () => {
            elementos['btn-import-dwsim'].click();
            assert.ok(modal.classList.contains('is-open'), 'o clique abre o popup');
            assert.equal(modal.attributes['aria-hidden'], 'false');
            assert.equal(doc.activeElement, elementos['btn-dwsim-import-passante'], 'o foco vai para a opção recomendada');
        };
        const conferirFechado = (como) => {
            assert.ok(!modal.classList.contains('is-open'), `${como} fecha o popup`);
            assert.equal(modal.attributes['aria-hidden'], 'true');
            assert.equal(doc.activeElement, elementos['btn-import-dwsim'], `${como} devolve o foco ao botão`);
            assert.equal(input.clicks, 0, `${como} não abre o seletor de arquivo`);
        };

        abrir();
        doc.keydown('Escape');
        conferirFechado('Esc');
        for (const id of ['btn-dwsim-import-close', 'btn-dwsim-import-cancel', 'backdrop']) {
            abrir();
            elementos[id].click();
            conferirFechado(id);
        }
        assert.equal(chamadas.length, 0);
    });
});

test('controller: a opção escolhida no popup abre o arquivo e chega ao importador', async () => {
    await comPopup(async ({ doc, elementos, chamadas }) => {
        await escolherEImportar(elementos, 'btn-dwsim-import-atmosferico');
        assert.equal(elementos['input-import-dwsim'].clicks, 1, 'a escolha abre o seletor de arquivo no mesmo clique');
        assert.ok(!elementos['dwsim-import-modal'].classList.contains('is-open'), 'a escolha fecha o popup');
        assert.equal(doc.activeElement, elementos['btn-import-dwsim'], 'o foco sai do popup');
        await escolherEImportar(elementos, 'btn-dwsim-import-passante');
        assert.deepEqual(chamadas.map((c) => c.options.modeloTanque), [DWSIM_TANK_MODEL.ATMOSFERICO, DWSIM_TANK_MODEL.PASSANTE]);
        assert.equal(chamadas[0].file.name, 'planta.dwxmz');
    });
});

test('controller: os textos do popup existem em PT e EN', async () => {
    const { setLanguage, getLanguage } = await import('../js/presentation/i18n/LanguageManager.js');
    const trocarIdioma = (idioma) => {
        try { setLanguage(idioma); } catch { /* listener de outro teste sem DOM */ }
    };
    const textos = (elementos) => [
        elementos['dwsim-import-title'].textContent,
        elementos['dwsim-import-intro'].textContent,
        elementos['btn-dwsim-import-cancel'].textContent,
        elementos['btn-dwsim-import-close'].title,
        ...['btn-dwsim-import-passante', 'btn-dwsim-import-atmosferico'].flatMap((id) => [
            elementos[id].filhos.b.textContent, elementos[id].filhos.span.textContent
        ])
    ];
    const anterior = getLanguage();
    const lidos = {};
    try {
        for (const idioma of ['pt', 'en']) {
            trocarIdioma(idioma);
            await comPopup(async ({ elementos }) => { lidos[idioma] = textos(elementos); });
        }
    } finally {
        trocarIdioma(anterior);
    }
    for (const idioma of ['pt', 'en']) {
        lidos[idioma].forEach((texto, i) => assert.ok(texto.length > 0, `texto ${i} vazio em ${idioma}`));
    }
    assert.equal(lidos.pt[0], 'Como importar os tanques?');
    assert.equal(lidos.en[0], 'How should the tanks be imported?');
});

// ZIP gravado em streaming (bit 3): o local header traz CRC e tamanhos zerados e o tamanho real só vem
// no data descriptor depois dos dados e no diretório central. Um .txt antes do XML e um comentário no
// fim do arquivo obrigam o leitor a usar o diretório central.
function zipEmStreaming(arquivos, comentario = '') {
    const locais = [];
    const centrais = [];
    let offset = 0;
    arquivos.forEach(({ nome, conteudo }) => {
        const nomeBytes = Buffer.from(nome, 'utf8');
        const dados = zlib.deflateRawSync(Buffer.from(conteudo, 'utf8'));
        const tamanho = Buffer.byteLength(conteudo, 'utf8');
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0x0008, 6); // bit 3: tamanhos no data descriptor
        local.writeUInt16LE(8, 8);
        local.writeUInt16LE(nomeBytes.length, 26);
        const descritor = Buffer.alloc(16);
        descritor.writeUInt32LE(0x08074b50, 0);
        descritor.writeUInt32LE(zlib.crc32 ? zlib.crc32(Buffer.from(conteudo, 'utf8')) : 0, 4);
        descritor.writeUInt32LE(dados.length, 8);
        descritor.writeUInt32LE(tamanho, 12);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0x0008, 8);
        central.writeUInt16LE(8, 10);
        descritor.copy(central, 16, 4, 16); // CRC, tamanho comprimido e original
        central.writeUInt16LE(nomeBytes.length, 28);
        central.writeUInt32LE(offset, 42);
        const bloco = Buffer.concat([local, nomeBytes, dados, descritor]);
        locais.push(bloco);
        centrais.push(Buffer.concat([central, nomeBytes]));
        offset += bloco.length;
    });
    const diretorio = Buffer.concat(centrais);
    const comentarioBytes = Buffer.from(comentario, 'utf8');
    const fim = Buffer.alloc(22);
    fim.writeUInt32LE(0x06054b50, 0);
    fim.writeUInt16LE(arquivos.length, 8);
    fim.writeUInt16LE(arquivos.length, 10);
    fim.writeUInt32LE(diretorio.length, 12);
    fim.writeUInt32LE(offset, 16);
    fim.writeUInt16LE(comentarioBytes.length, 20);
    return Buffer.concat([...locais, diretorio, fim, comentarioBytes]);
}

test('leitor ZIP: .dwxmz gravado em streaming (data descriptor) é lido pelo diretório central', async () => {
    const xmlEsperado = '<?xml version="1.0"?><DWSIM_Simulation_Data><Teste>ok</Teste></DWSIM_Simulation_Data>';
    const zip = zipEmStreaming([
        { nome: 'leia-me.txt', conteudo: 'arquivo antes do XML' },
        { nome: 'simulacao.xml', conteudo: xmlEsperado }
    ], 'comentario no fim do zip');
    const xml = await readDwsimFile({
        arrayBuffer: async () => zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength)
    });
    assert.equal(xml, xmlEsperado);
});

function comoArquivo(buffer) {
    return { arrayBuffer: async () => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) };
}

test('leitor ZIP: assinatura do fim do diretório dentro do comentário não engana a busca', async () => {
    const xmlEsperado = '<?xml version="1.0"?><DWSIM_Simulation_Data/>';
    const zip = zipEmStreaming([
        { nome: 'leia-me.txt', conteudo: 'antes' },
        { nome: 'simulacao.xml', conteudo: xmlEsperado }
    ], `abcPK\x05\x06${'x'.repeat(20)}`);
    assert.equal(await readDwsimFile(comoArquivo(zip)), xmlEsperado);
});

test('leitor ZIP: arquivo truncado e ZIP64 dão erro com mensagem, sem RangeError', async () => {
    const zip = zipEmStreaming([{ nome: 'simulacao.xml', conteudo: '<a/>' }]);
    // Corta no meio do primeiro nome: sem diretório central, sobra um local header com nome truncado.
    await assert.rejects(readDwsimFile(comoArquivo(zip.subarray(0, 33))), /Nenhum arquivo XML/);

    const zip64 = Buffer.from(zip);
    const inicioCentral = zip64.readUInt32LE(zip64.length - 6);
    zip64.writeUInt32LE(0xffffffff, inicioCentral + 20); // tamanho comprimido no extra field ZIP64
    await assert.rejects(readDwsimFile(comoArquivo(zip64)), /ZIP64/);
});

// DataTable: listas <OpeningKvRelDataTableX>/<…Y> de <Item>, como o XMLSerializer do DWSIM grava.
function valvulaComTabelaDwsim(listaX, listaY) {
    const itens = (valores) => valores.map((v) => `<Item>${v}</Item>`).join('');
    const { workspace, stats } = importarXml(plantaValvula('<Kv>100</Kv><OpeningPct>40</OpeningPct><FlowCoefficient>Kv</FlowCoefficient>'
        + '<EnableOpeningKvRelationship>true</EnableOpeningKvRelationship>'
        + '<DefinedOpeningKvRelationShipType>DataTable</DefinedOpeningKvRelationShipType>'
        + `<OpeningKvRelDataTableX>${itens(listaX)}</OpeningKvRelDataTableX>`
        + `<OpeningKvRelDataTableY>${itens(listaY)}</OpeningKvRelDataTableY>`));
    return { propriedades: componentePorTag(workspace, 'V'), avisos: stats.warnings.filter((w) => w.startsWith('V:')) };
}

test('válvula DataTable: lê as listas X/Y do Valve.vb e avisa que o DWSIM ignora a coluna Kv', () => {
    const { propriedades, avisos } = valvulaComTabelaDwsim([0, 50, 100], [0, 12, 100]);
    assert.equal(propriedades.tipoCaracteristica, 'table');
    assert.deepEqual(propriedades.tabelaCaracteristica, [
        { aberturaPct: 0, coeficientePct: 0 },
        { aberturaPct: 50, coeficientePct: 12 },
        { aberturaPct: 100, coeficientePct: 100 }
    ]);
    assert.ok(avisos.some((a) => /DWSIM a ignora.*bug no Valve\.vb/.test(a)), `aviso do bug: ${avisos}`);

    const valvula = new ValvulaLogica('V', 'V', 0, 0);
    valvula.tipoCaracteristica = propriedades.tipoCaracteristica;
    valvula.tabelaCaracteristica = propriedades.tabelaCaracteristica;
    approx(valvula.getCharacteristicFactor(propriedades.grauAbertura / 100), 0.12 * 0.8, 1e-12, 'abertura de 40%: 4/5 do caminho até 12%');
});

test('válvula DataTable: tabela vazia ou inválida cai na linear com aviso', () => {
    for (const [x, y, caso] of [[[], [], 'vazia'], [[0, 50], [0], 'listas de tamanhos diferentes'], [[0, 50, 50], [0, 10, 20], 'abertura repetida']]) {
        const { propriedades, avisos } = valvulaComTabelaDwsim(x, y);
        assert.equal(propriedades.tipoCaracteristica, 'linear', caso);
        assert.equal(propriedades.tabelaCaracteristica, undefined, caso);
        assert.ok(avisos.some((a) => /sem pontos válidos/.test(a)), `${caso}: ${avisos}`);
    }
});

test('bomba: potência no shutoff vem da curva de potência do DWSIM (ida e volta pelo exportador)', () => {
    const original = new BombaLogica('P-sh', 'P-sh', 0, 0);
    original.potenciaShutoffFracao = 0.35;
    const dados = buildPumpDwsimJsonData(null, original);
    const curva = (tag, c) => `<${tag}><X>${c.X.map((q) => `<Item>${q}</Item>`).join('')}</X>`
        + `<Y>${c.Y.map((y) => `<Item>${y}</Item>`).join('')}</Y><Enabled>true</Enabled>`
        + `<yunit>${c.yunit}</yunit><xunit>${c.xunit}</xunit></${tag}>`;
    const planta = (curvas) => importarXml(documento([
        grafico('F', 'MaterialStream', { saidas: [['B']] }),
        grafico('B', 'Pump', { entradas: [['F']], saidas: [['D']] }),
        grafico('D', 'MaterialStream', { entradas: [['B']] })
    ], [
        corrente('F'),
        simulacao('B', 'DWSIM.UnitOperations.UnitOperations.Pump', `<PumpCurveSet>${curvas}</PumpCurveSet><CalcMode>Curves</CalcMode>`),
        corrente('D')
    ]));
    const comPotencia = componentePorTag(planta(curva('CurveHead', dados.CurveHead) + curva('CurveEfficiency', dados.CurveEfficiency)
        + curva('CurvePower', dados.CurvePower)).workspace, 'B');
    approx(comPotencia.potenciaShutoffFracao, 0.35, 2e-3, 'fração lida da curva de potência');
    const semPotencia = componentePorTag(planta(curva('CurveHead', dados.CurveHead)).workspace, 'B');
    assert.equal(semPotencia.potenciaShutoffFracao, 0.45, 'sem curva de potência grava o padrão (não é arquivo antigo)');
    const dpFixo = componentePorTag(importarXml(documento([
        grafico('F', 'MaterialStream', { saidas: [['B']] }),
        grafico('B', 'Pump', { entradas: [['F']], saidas: [['D']] }),
        grafico('D', 'MaterialStream', { entradas: [['B']] })
    ], [
        corrente('F', { vazaoM3s: 0.004 }),
        simulacao('B', 'DWSIM.UnitOperations.UnitOperations.Pump', '<CalcMode>Delta_P</CalcMode><PressureIncrease>300000</PressureIncrease><Efficiency>70</Efficiency>'),
        corrente('D')
    ])).workspace, 'B');
    assert.equal(dpFixo.modoCurva, 'dpFixo');
    assert.equal(dpFixo.potenciaShutoffFracao, 0.45, 'modo fora de Curves também grava a fração (troca para curva fica com o padrão)');
});

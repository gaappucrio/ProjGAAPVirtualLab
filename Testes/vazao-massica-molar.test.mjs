// Vazão máxima da fonte especificada em massa ou em mols (opção B: o valor digitado fica fixo e o teto
// em L/s é recalculado com a densidade e a massa molar atuais do fluido de entrada).
import assert from 'node:assert/strict';
import test from 'node:test';

import { FLUID_PRESETS } from '../js/application/config/FluidPresets.js';
import { cloneFluido, createFluidoFromProperties, getFluidMolarMassGMol, mixFluidos } from '../js/domain/components/Fluido.js';
import { FonteLogica, MODOS_VAZAO_FONTE } from '../js/domain/components/FonteLogica.js';
import {
    applyComponentClipboardSnapshot,
    createComponentClipboardSnapshot
} from '../js/presentation/controllers/ClipboardController.js';
import { sourceFlowFieldState } from '../js/presentation/properties/component/BoundaryComponentPropertiesPresenter.js';
import * as du from '../js/presentation/units/DisplayUnits.js';

const perto = (atual, esperado, tolerancia = 1e-9, mensagem = '') =>
    assert.ok(Math.abs(atual - esperado) <= tolerancia, `${mensagem} ${atual} ≠ ${esperado}`);

function presetDados(id) {
    const { corVisual, ...dados } = FLUID_PRESETS[id];
    return { ...dados, corVisual };
}

function novaFonte() {
    return new FonteLogica('F-1', 'Fonte-1', 0, 0);
}

test('massa molar: água padrão, presets, fluido sem nome conhecido, clone e mistura', () => {
    perto(getFluidMolarMassGMol(createFluidoFromProperties()), 18.015, 1e-12, 'água padrão');
    assert.equal(getFluidMolarMassGMol(createFluidoFromProperties({ nome: 'Salmoura', densidade: 1100 })), null,
        'fluido personalizado sem M não herda a da água');
    assert.equal(FLUID_PRESETS.oleo_leve.massaMolarGMol, null, 'óleo mineral não tem M definida');
    perto(FLUID_PRESETS.glicol_30.massaMolarGMol, 22.888, 1e-3, 'glicol 30% em massa');

    const glicol = createFluidoFromProperties(presetDados('glicol_30'));
    perto(getFluidMolarMassGMol(cloneFluido(glicol)), FLUID_PRESETS.glicol_30.massaMolarGMol, 1e-12, 'clone preserva M');
    perto(getFluidMolarMassGMol(cloneFluido(glicol, { temperatura: 60 })), FLUID_PRESETS.glicol_30.massaMolarGMol, 1e-12,
        'M não depende da temperatura');

    // Mistura 1:1 em volume: M = Σm / Σ(m/M), com m = V·ρ.
    const agua = createFluidoFromProperties(presetDados('agua'));
    const mistura = mixFluidos([{ fluido: agua, volumeL: 1 }, { fluido: glicol, volumeL: 1 }]);
    const mA = agua.densidade;
    const mG = glicol.densidade;
    perto(getFluidMolarMassGMol(mistura), (mA + mG) / (mA / 18.015 + mG / FLUID_PRESETS.glicol_30.massaMolarGMol), 1e-9,
        'mistura');

    const oleo = createFluidoFromProperties(presetDados('oleo_leve'));
    assert.equal(getFluidMolarMassGMol(mixFluidos([{ fluido: agua, volumeL: 1 }, { fluido: oleo, volumeL: 1 }])), null,
        'um componente sem M deixa a mistura sem M');
});

test('fonte mássica: kg/s fixo e L/s recalculado quando a densidade muda (opção B)', () => {
    const fonte = novaFonte();
    assert.equal(fonte.getModoVazaoMaxima(), MODOS_VAZAO_FONTE.VOLUMETRICA, 'fonte nova é volumétrica');

    assert.equal(fonte.definirModoVazaoMaxima(MODOS_VAZAO_FONTE.MASSICA), true);
    perto(fonte.vazaoMaximaEspecificada, fonte.vazaoMaxima * fonte.fluidoEntrada.densidade / 1000, 1e-12,
        'trocar o modo mantém o teto em L/s');

    fonte.definirVazaoMaximaNoModo(10);
    const rho25 = fonte.fluidoEntrada.densidade;
    perto(fonte.vazaoMaxima, 10 * 1000 / rho25, 1e-12, '10 kg/s de água a 25 °C');

    fonte.atualizarFluidoEntrada({ temperatura: 80 });
    const rho80 = fonte.fluidoEntrada.densidade;
    assert.ok(rho80 < rho25, 'água a 80 °C é menos densa');
    perto(fonte.vazaoMaximaEspecificada, 10, 1e-12, 'a massa especificada não muda');
    perto(fonte.vazaoMaxima, 10 * 1000 / rho80, 1e-12, 'o teto volumétrico acompanha a densidade');
    perto(fonte.getVazaoMaximaNoModo(MODOS_VAZAO_FONTE.MASSICA), 10, 1e-12);
});

test('fonte molar: mol/s × M ÷ ρ, e cai para mássica preservando kg/s quando o fluido perde a massa molar', () => {
    const fonte = novaFonte();
    assert.equal(fonte.definirModoVazaoMaxima(MODOS_VAZAO_FONTE.MOLAR), true);
    fonte.definirVazaoMaximaNoModo(500);
    const rho = fonte.fluidoEntrada.densidade;
    perto(fonte.vazaoMaxima, 500 * 18.015 / 1000 * 1000 / rho, 1e-12, '500 mol/s de água');
    perto(fonte.getVazaoMaximaNoModo(MODOS_VAZAO_FONTE.MASSICA), 9.0075, 1e-12, 'equivalente mássico');

    // Óleo: sem M, a especificação vira 9,0075 kg/s, e o L/s passa a usar a densidade do óleo.
    fonte.atualizarFluidoEntrada(presetDados('oleo_leve'), { presetId: 'oleo_leve' });
    assert.equal(fonte.getModoVazaoMaxima(), MODOS_VAZAO_FONTE.MASSICA);
    perto(fonte.vazaoMaximaEspecificada, 9.0075, 1e-12);
    perto(fonte.vazaoMaxima, 9.0075 * 1000 / fonte.fluidoEntrada.densidade, 1e-12);
    assert.equal(fonte.podeUsarModoVazao(MODOS_VAZAO_FONTE.MOLAR), false);
    assert.equal(fonte.definirModoVazaoMaxima(MODOS_VAZAO_FONTE.MOLAR), false, 'molar recusado sem M');
    assert.equal(fonte.getVazaoMaximaNoModo(MODOS_VAZAO_FONTE.MOLAR), null);
});

test('fonte: teto em L/s vindo de fora acompanha a especificação; fluido trocado direto é sincronizado', () => {
    const fonte = novaFonte();
    fonte.definirModoVazaoMaxima(MODOS_VAZAO_FONTE.MASSICA);
    fonte.definirVazaoMaximaLps(5);
    perto(fonte.vazaoMaximaEspecificada, 5 * fonte.fluidoEntrada.densidade / 1000, 1e-12,
        'ajuste automático do tanque não é desfeito no passo seguinte');

    // Colar/importar troca o objeto do fluido sem passar por atualizarFluidoEntrada: o solver sincroniza.
    const especificada = fonte.vazaoMaximaEspecificada;
    fonte.fluidoEntrada = createFluidoFromProperties(presetDados('glicol_30'));
    fonte.sincronizarVazaoMaximaEspecificada();
    perto(fonte.vazaoMaxima, especificada * 1000 / fonte.fluidoEntrada.densidade, 1e-12);
});

test('fonte: snapshot (arquivo, desfazer, colar) guarda modo e valor; arquivo antigo abre volumétrico', () => {
    const fonte = novaFonte();
    fonte.definirModoVazaoMaxima(MODOS_VAZAO_FONTE.MOLAR);
    fonte.definirVazaoMaximaNoModo(300);
    const snapshot = JSON.parse(JSON.stringify(createComponentClipboardSnapshot(fonte)));

    const copia = applyComponentClipboardSnapshot(snapshot, novaFonte());
    assert.equal(copia.getModoVazaoMaxima(), MODOS_VAZAO_FONTE.MOLAR);
    perto(copia.vazaoMaximaEspecificada, 300, 1e-12);
    perto(getFluidMolarMassGMol(copia.fluidoEntrada), 18.015, 1e-12, 'M vai junto com o fluido');

    const antigo = JSON.parse(JSON.stringify(snapshot));
    delete antigo.properties.modoVazaoMaxima;
    delete antigo.properties.vazaoMaximaEspecificada;
    antigo.properties.vazaoMaxima = 7;
    const restaurada = applyComponentClipboardSnapshot(antigo, novaFonte());
    assert.equal(restaurada.getModoVazaoMaxima(), MODOS_VAZAO_FONTE.VOLUMETRICA);
    restaurada.sincronizarVazaoMaximaEspecificada();
    perto(restaurada.vazaoMaxima, 7, 1e-12, 'arquivo antigo mantém a vazão volumétrica');
});

test('unidades de vazão mássica e molar', () => {
    const anteriores = du.getUnitPreferences();
    try {
        du.setUnitPreference('massFlow', 'kgh');
        perto(du.toDisplayValue('massFlow', 1), 3600, 1e-12, '1 kg/s = 3600 kg/h');
        du.setUnitPreference('massFlow', 'th');
        perto(du.toDisplayValue('massFlow', 1), 3.6, 1e-12, '1 kg/s = 3,6 t/h');
        du.setUnitPreference('molarFlow', 'kmolh');
        perto(du.toDisplayValue('molarFlow', 1), 3.6, 1e-12, '1 mol/s = 3,6 kmol/h');
        du.setUnitPreference('molarFlow', 'kmols');
        perto(du.toBaseValue('molarFlow', 0.5), 500, 1e-12, '0,5 kmol/s = 500 mol/s');
    } finally {
        du.setUnitPreference('massFlow', anteriores.massFlow);
        du.setUnitPreference('molarFlow', anteriores.molarFlow);
    }
});

test('painel da fonte: campo no modo escolhido e equivalentes nas outras grandezas', () => {
    const anteriores = du.getUnitPreferences();
    try {
        du.setUnitPreference('massFlow', 'kgs');
        du.setUnitPreference('molarFlow', 'mols');
        du.setUnitPreference('flow', 'lps');
        const fonte = novaFonte();
        fonte.definirModoVazaoMaxima(MODOS_VAZAO_FONTE.MASSICA);
        fonte.definirVazaoMaximaNoModo(10);

        const estado = sourceFlowFieldState(fonte);
        assert.equal(estado.modo, MODOS_VAZAO_FONTE.MASSICA);
        assert.match(estado.rotulo, /\(kg\/s\)$/);
        perto(Number(estado.valor), 10, 1e-9);
        assert.equal(estado.molarDisponivel, true);
        assert.deepEqual(estado.equivalentes.map((item) => item.modo), [MODOS_VAZAO_FONTE.VOLUMETRICA, MODOS_VAZAO_FONTE.MOLAR]);
        perto(Number(estado.equivalentes[0].texto), 10 * 1000 / fonte.fluidoEntrada.densidade, 1e-2, 'L/s');
        perto(Number(estado.equivalentes[1].texto), 10 * 1000 / 18.015, 1e-2, 'mol/s');

        fonte.atualizarFluidoEntrada(presetDados('oleo_leve'), { presetId: 'oleo_leve' });
        const semMolar = sourceFlowFieldState(fonte);
        assert.equal(semMolar.molarDisponivel, false);
        assert.ok(semMolar.equivalentes.some((item) => item.modo === MODOS_VAZAO_FONTE.MOLAR && !/\d/.test(item.texto)),
            'equivalente molar sem número quando não há M');
    } finally {
        ['massFlow', 'molarFlow', 'flow'].forEach((categoria) => du.setUnitPreference(categoria, anteriores[categoria]));
    }
});

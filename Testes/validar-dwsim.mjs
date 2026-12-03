// Placar de regime permanente GAAP × DWSIM.
//
// Importa cada template .dwxmz de `Testes/plantas dwsim/` pelo mesmo caminho do navegador
// (readDwsimFile → parseDwsimXml → translateDwsimToWorkspace → restoreFlowchartDocument),
// simula até o indicador de regime permanente e compara cada equipamento com os resultados
// que o próprio DWSIM gravou no XML. Não faz parte do `npm test`: o placar mede o quanto o
// GAAP ainda se afasta do DWSIM e deve virar teste quando tudo estiver dentro da tolerância.
//
// O placar separa três grupos para não ser circular:
//   - resultado: grandeza que o solver do GAAP calcula (pressões, ΔP, NPSH, calor, temperaturas e
//     vazões que não são impostas pela fonte);
//   - imposta: vazão que no DWSIM é fixada pela vazão da corrente de entrada (o teto copiado para a fonte
//     do GAAP). Conferi-la só diz se o GAAP consegue escoar a vazão imposta; fica fora do placar de resultados;
//   - entrada: parâmetro que o importador copia do DWSIM (vazão máxima, pressão da fonte, pressão do dreno).
// Cada planta roda com dt = 0,1 s e com dt = 1/60 s; resultados que diferem entre os dois passos são ❌.
//
// Uso: npm run validar:dwsim [-- arquivo.dwxmz ...]

import fs from 'node:fs';
import path from 'node:path';

import { SistemaSimulacao } from '../js/application/engine/SimulationEngine.js';
import { BombaLogica } from '../js/domain/components/BombaLogica.js';
import { TanqueLogico } from '../js/domain/components/TanqueLogico.js';
import { ValvulaLogica } from '../js/domain/components/ValvulaLogica.js';
import { restoreFlowchartDocument } from '../js/presentation/flowchart/FlowchartPersistence.js';
import {
    parseDwsimXml,
    readDwsimFile,
    translateDwsimToWorkspace
} from '../js/presentation/import/DwsimImporter.js';

const PLANTAS_DIR = path.resolve('Testes/plantas dwsim');
const PRESSAO_ATMOSFERICA_PA = 101325;
const PA_TO_BAR = 1e-5;
const DT_S = 0.1;
// Passo de um frame a 60 Hz: o resultado do regime permanente não pode depender do dt.
const DT_ALTERNATIVO_S = 1 / 60;
const TEMPO_MAXIMO_S = 1800;

// Tolerâncias: relativa (2%) com piso absoluto por unidade, para grandezas próximas de zero.
// Temperatura (°C) tem zero de escala arbitrário: só diferença absoluta. Pressão manométrica
// (bar manométrica) também, então os 2% incidem sobre a pressão ABSOLUTA, que tem zero físico.
const TOLERANCIA_RELATIVA = 0.02;
const PRESSAO_ATMOSFERICA_BAR = PRESSAO_ATMOSFERICA_PA * 1e-5;
// Abaixo disto a vazão é tratada como nula ao decidir se uma pressão do GAAP é comparável.
const VAZAO_NULA_LPS = 0.01;
// Densidade abaixo da qual a corrente do DWSIM é gás/vapor (líquidos usuais ficam acima de 500 kg/m³).
const DENSIDADE_MINIMA_LIQUIDO_KG_M3 = 100;
// Erro de interpolação da carga no DWSIM acima do qual vale a pena quantificar o efeito sobre a vazão
// (com curva plana, 0,05% de carga já move a vazão perto de 1%). Só vira ❓ se a conta explicar a diferença.
const LIMIAR_ERRO_INTERPOLACAO = 5e-4;
const TOLERANCIA_ABSOLUTA = {
    'L/s': 0.01,
    bar: 0.005,
    barg: 0.01, // chave interna da pressão manométrica; exibida como [bar]
    m: 0.05,
    kW: 0.05,
    '°C': 0.5
};

// ------------------------------------------------------------------
// Leitura dos resultados gravados pelo DWSIM
// ------------------------------------------------------------------

function filho(element, tag) {
    return element?.children?.find((child) => child.tagName === tag) || null;
}

function numeroFilho(element, tag) {
    const texto = String(filho(element, tag)?.textContent ?? '').trim();
    const value = texto ? Number(texto) : NaN;
    return Number.isFinite(value) ? value : null;
}

// Conversões que preservam a ausência do dado (null * k ou null - k viraria um número falso).
function escalar(valor, fator) {
    return valor === null ? null : valor * fator;
}

function kelvinParaCelsius(valor) {
    return valor === null ? null : valor - 273.15;
}

// Fase 0 da corrente (mistura): pressão absoluta (Pa), temperatura (K), vazão mássica e densidade.
function estadoCorrente(simObjects, streamName) {
    const element = simObjects.get(streamName)?.element;
    const fase = filho(filho(element, 'Phases'), 'Phase');
    // A fase traz mais de um bloco <Properties>; os resultados ficam no que contém a pressão.
    const props = fase?.children?.find((child) => child.tagName === 'Properties' && numeroFilho(child, 'pressure') !== null) || null;
    if (!props) return null;
    const massflow = numeroFilho(props, 'massflow');
    const density = numeroFilho(props, 'density');
    const pressurePa = numeroFilho(props, 'pressure');
    const temperatureK = numeroFilho(props, 'temperature');
    return {
        vazaoLps: massflow !== null && density > 0 ? (massflow / density) * 1000 : null,
        pressaoBarg: pressurePa !== null ? (pressurePa - PRESSAO_ATMOSFERICA_PA) * PA_TO_BAR : null,
        temperaturaC: kelvinParaCelsius(temperatureK),
        densidadeKgM3: density
    };
}

// ------------------------------------------------------------------
// Erro de interpolação da curva da bomba no próprio DWSIM
// ------------------------------------------------------------------
// O DWSIM avalia a curva tabelada com um interpolante racional de 1ª ordem (os valores gravados
// batem com o Floater-Hormann de d = 0, o de Berrut), que ondula entre os pontos: com os 33 pontos
// do exportador antigo do GAAP, a carga sai ~0,6% acima da curva e, numa curva plana, a vazão
// muda ~7%. O placar compara essa avaliação com uma interpolação suave (d = 3) dos mesmos pontos.

function interpolarFloaterHormann(xs, ys, d, x) {
    const n = xs.length;
    let numerador = 0;
    let denominador = 0;
    for (let k = 0; k < n; k += 1) {
        if (x === xs[k]) return ys[k];
        let soma = 0;
        for (let i = Math.max(0, k - d); i <= Math.min(k, n - 1 - d); i += 1) {
            let produto = 1;
            for (let j = i; j <= i + d; j += 1) {
                if (j !== k) produto /= Math.abs(xs[k] - xs[j]);
            }
            soma += produto;
        }
        const termo = ((k - d) % 2 === 0 ? 1 : -1) * soma / (x - xs[k]);
        numerador += termo * ys[k];
        denominador += termo;
    }
    return numerador / denominador;
}

function itensCurva(curva, tag) {
    return (filho(curva, tag)?.children || []).map((item) => Number(String(item.textContent).trim()));
}

// Erro relativo da carga avaliada pelo DWSIM na vazão de operação, ou null sem curva utilizável.
function erroInterpolacaoBomba(sim) {
    const curva = filho(filho(sim, 'PumpCurveSet'), 'CurveHead');
    if (String(filho(curva, 'Enabled')?.textContent).trim() !== 'true') return null;
    if (String(filho(curva, 'xunit')?.textContent).trim() !== 'm3/s') return null;
    const xs = itensCurva(curva, 'X');
    const ys = itensCurva(curva, 'Y');
    const vazaoM3s = numeroFilho(sim, 'CurveFlow');
    if (xs.length < 5 || xs.length !== ys.length || !(vazaoM3s > 0)) return null;
    const ordem = xs.map((_, indice) => indice).sort((a, b) => xs[a] - xs[b]);
    const x = ordem.map((indice) => xs[indice]);
    const y = ordem.map((indice) => ys[indice]);
    const suave = interpolarFloaterHormann(x, y, 3, vazaoM3s);
    return suave > 0 ? (interpolarFloaterHormann(x, y, 0, vazaoM3s) - suave) / suave : null;
}

// Refaz o ponto de operação da bomba com a curva suave (d = 3) no lugar da avaliação ondulada do DWSIM.
// O sistema (tubos, válvulas, contornos) é o mesmo nos dois programas: seu trecho local é a reta que passa
// pelo ponto do DWSIM (vazão, carga que o próprio DWSIM avaliou) e pelo do GAAP (vazão, carga do GAAP).
// A interseção dessa reta com a curva suave é a vazão que o DWSIM teria sem o erro de interpolação.
// Devolve null se faltam dados ou se não há interseção.
function explicacaoCurvaBomba(sim, deltaPGaapBar, vazaoGaapLps) {
    const curva = filho(filho(sim, 'PumpCurveSet'), 'CurveHead');
    if (String(filho(curva, 'Enabled')?.textContent).trim() !== 'true') return null;
    if (String(filho(curva, 'xunit')?.textContent).trim() !== 'm3/s') return null;
    const xs = itensCurva(curva, 'X');
    const ys = itensCurva(curva, 'Y');
    const vazaoDwsimM3s = numeroFilho(sim, 'CurveFlow');
    const deltaPDwsimPa = numeroFilho(sim, 'PressureIncrease');
    if (xs.length < 5 || xs.length !== ys.length || !(vazaoDwsimM3s > 0) || !(deltaPDwsimPa > 0)) return null;
    const ordem = xs.map((_, indice) => indice).sort((a, b) => xs[a] - xs[b]);
    const x = ordem.map((indice) => xs[indice]);
    const y = ordem.map((indice) => ys[indice]);

    // O DWSIM grava ΔP = ρ·g·H(Q) com a H avaliada pelo interpolante ondulado: isso dá o ρ·g efetivo.
    const cargaDwsimM = interpolarFloaterHormann(x, y, 0, vazaoDwsimM3s);
    const rhoGPaPorM = deltaPDwsimPa / cargaDwsimM;
    const vazaoGaapM3s = vazaoGaapLps / 1000;
    const cargaGaapM = (deltaPGaapBar / PA_TO_BAR) / rhoGPaPorM;
    if (!(rhoGPaPorM > 0) || !(vazaoGaapM3s > 0) || Math.abs(vazaoGaapM3s - vazaoDwsimM3s) < 1e-9) return null;

    const inclinacaoSistema = (cargaGaapM - cargaDwsimM) / (vazaoGaapM3s - vazaoDwsimM3s);
    const sistema = (q) => cargaDwsimM + inclinacaoSistema * (q - vazaoDwsimM3s);
    const diferenca = (q) => interpolarFloaterHormann(x, y, 3, q) - sistema(q);

    const minimo = Math.max(x[0] * 1.0001 + 1e-12, 0.5 * Math.min(vazaoGaapM3s, vazaoDwsimM3s));
    const maximo = Math.min(x[x.length - 1] * 0.9999, 1.5 * Math.max(vazaoGaapM3s, vazaoDwsimM3s));
    if (!(maximo > minimo)) return null;
    // Varre o intervalo atrás de mudanças de sinal e refina por bisseção a raiz mais próxima da vazão do GAAP.
    const passos = 400;
    let melhor = null;
    for (let i = 0; i < passos; i += 1) {
        let a = minimo + ((maximo - minimo) * i) / passos;
        let b = minimo + ((maximo - minimo) * (i + 1)) / passos;
        let fa = diferenca(a);
        const fb = diferenca(b);
        if (!Number.isFinite(fa) || !Number.isFinite(fb) || fa * fb > 0) continue;
        for (let k = 0; k < 60; k += 1) {
            const meio = (a + b) / 2;
            const fm = diferenca(meio);
            if (fa * fm <= 0) b = meio; else { a = meio; fa = fm; }
        }
        const raiz = (a + b) / 2;
        if (melhor === null || Math.abs(raiz - vazaoGaapM3s) < Math.abs(melhor - vazaoGaapM3s)) melhor = raiz;
    }
    if (melhor === null) return null;
    return {
        vazaoEstrelaM3s: melhor,
        deltaPEstrelaPa: sistema(melhor) * rhoGPaPorM
    };
}

// Ilhas do fluxograma: nomes de objetos ligados por conectores (correntes, canos, equipamentos).
function ilhasDwsim(graphicObjects) {
    const pai = new Map();
    const raiz = (nome) => {
        if (!pai.has(nome)) pai.set(nome, nome);
        while (pai.get(nome) !== nome) nome = pai.get(nome);
        return nome;
    };
    const unir = (a, b) => {
        if (a && b) pai.set(raiz(a), raiz(b));
    };
    graphicObjects.forEach((gObj) => {
        raiz(gObj.name);
        gObj.inputs.forEach((input) => unir(gObj.name, input.sourceName));
        gObj.outputs.forEach((output) => unir(gObj.name, output.targetName));
    });
    return raiz;
}

function tipoEquipamento(gObj) {
    const norm = String(gObj.objectType || '').toLowerCase();
    if (norm === 'pump') return 'pump';
    if (norm === 'valve') return 'valve';
    if (norm === 'tank') return 'tank';
    if (norm === 'heatexchanger') return 'heat_exchanger';
    if (norm === 'materialstream') {
        const temEntrada = gObj.inputs.length > 0;
        const temSaida = gObj.outputs.length > 0;
        if (temEntrada && !temSaida) return 'sink';
        if (!temEntrada && temSaida) return 'source';
    }
    return null;
}

// Para cada equipamento do DWSIM, as grandezas de referência que o GAAP também calcula.
function referenciasDwsim(parsed) {
    const { graphicObjects, simObjects } = parsed;
    const referencias = [];

    graphicObjects.forEach((gObj) => {
        const tipo = tipoEquipamento(gObj);
        if (!tipo) return;
        const sim = simObjects.get(gObj.name)?.element;
        const entrada = (indice = 0) => estadoCorrente(simObjects, gObj.inputs[indice]?.sourceName);
        const saida = (indice = 0) => estadoCorrente(simObjects, gObj.outputs[indice]?.targetName);
        const valores = {};
        let erroInterpolacao = null;

        if (tipo === 'pump') {
            valores.vazaoLps = entrada()?.vazaoLps;
            valores.deltaPBar = escalar(numeroFilho(sim, 'PressureIncrease'), PA_TO_BAR);
            valores.npshDisponivelM = numeroFilho(sim, 'NPSH');
            valores.pressaoSaidaBarg = saida()?.pressaoBarg;
            erroInterpolacao = erroInterpolacaoBomba(sim);
        } else if (tipo === 'valve') {
            valores.vazaoLps = entrada()?.vazaoLps;
            valores.deltaPBar = escalar(numeroFilho(sim, 'DeltaP'), PA_TO_BAR);
            valores.pressaoSaidaBarg = saida()?.pressaoBarg;
        } else if (tipo === 'tank') {
            // No modo estacionário do DWSIM o tanque não acumula nem transborda.
            valores.vazaoLps = entrada()?.vazaoLps;
            valores.vazaoSaidaLps = saida()?.vazaoLps;
            valores.vazaoTransbordoLps = 0;
            valores.pressaoEntradaBarg = entrada()?.pressaoBarg;
            valores.pressaoSaidaBarg = saida()?.pressaoBarg;
        } else if (tipo === 'heat_exchanger') {
            // O importador liga o conector de entrada 0 do DWSIM à Corrente 1 do GAAP e o 1 à Corrente 2.
            valores.vazaoCorrente1Lps = entrada(0)?.vazaoLps;
            valores.vazaoCorrente2Lps = entrada(1)?.vazaoLps;
            valores.cargaTermicaKw = numeroFilho(sim, 'HeatDuty');
            valores.temperaturaSaidaQuenteC = kelvinParaCelsius(numeroFilho(sim, 'HotSideOutletTemperature'));
            valores.temperaturaSaidaFriaC = kelvinParaCelsius(numeroFilho(sim, 'ColdSideOutletTemperature'));
        } else if (tipo === 'source') {
            const propria = estadoCorrente(simObjects, gObj.name);
            valores.vazaoLps = propria?.vazaoLps;
            valores.vazaoMaximaFonteLps = propria?.vazaoLps;
            valores.pressaoFonteBarg = propria?.pressaoBarg;
        } else {
            const propria = estadoCorrente(simObjects, gObj.name);
            valores.vazaoLps = propria?.vazaoLps;
            valores.pressaoDrenoBarg = propria?.pressaoBarg;
        }

        // O GAAP só modela líquido. Uma corrente que o DWSIM resolveu como vapor (densidade de gás)
        // não é referência válida, mesmo que a vazão volumétrica coincida.
        const correntes = tipo === 'source' || tipo === 'sink'
            ? [gObj.name]
            : [...gObj.inputs.map((input) => input.sourceName), ...gObj.outputs.map((output) => output.targetName)];
        const faseVapor = correntes.some((nome) => {
            const densidade = estadoCorrente(simObjects, nome)?.densidadeKgM3;
            return densidade !== null && densidade !== undefined && densidade < DENSIDADE_MINIMA_LIQUIDO_KG_M3;
        });

        referencias.push({ nome: gObj.name, tag: gObj.tag, tipo, valores, faseVapor, erroInterpolacao, sim });
    });

    return referencias;
}

// ------------------------------------------------------------------
// Grandezas equivalentes no GAAP
// ------------------------------------------------------------------

function valoresGaap(tipo, comp) {
    if (tipo === 'pump') {
        return {
            vazaoLps: comp.fluxoReal,
            deltaPBar: comp.cargaGeradaBar,
            // O GAAP segue o Hydraulic Institute (soma v²/2g na sucção); o DWSIM (Pump.vb) usa só a
            // parcela estática (Pi − Pvap)/(ρg). Compara-se a mesma parcela.
            npshDisponivelM: comp.npshDisponivelM - (comp.npshCargaVelocidadeM || 0),
            pressaoSaidaBarg: comp.pressaoDescargaAtualBar
        };
    }
    if (tipo === 'valve') {
        return {
            vazaoLps: comp.fluxoReal,
            deltaPBar: comp.deltaPAtualBar,
            pressaoSaidaBarg: comp.pressaoSaidaAtualBar
        };
    }
    if (tipo === 'tank') {
        return {
            vazaoLps: comp.lastQin,
            vazaoSaidaLps: comp.lastQout,
            vazaoTransbordoLps: comp.vazaoTransbordoLps,
            pressaoEntradaBarg: comp.pressaoEntradaAtualBar,
            pressaoSaidaBarg: comp.pressaoSaidaAtualBar
        };
    }
    if (tipo === 'heat_exchanger') {
        // O DWSIM identifica os lados por temperatura; no GAAP, o lado quente é o de maior entrada.
        // Só é confiável com as duas correntes escoando (ver motivoIncomparavel).
        const lado1Quente = comp.temperaturaEntradaC >= comp.temperaturaEntrada2C;
        return {
            vazaoCorrente1Lps: comp.vazao1Lps,
            vazaoCorrente2Lps: comp.vazao2Lps,
            cargaTermicaKw: comp.cargaTermicaW / 1000,
            temperaturaSaidaQuenteC: lado1Quente ? comp.temperaturaSaidaC : comp.temperaturaSaida2C,
            temperaturaSaidaFriaC: lado1Quente ? comp.temperaturaSaida2C : comp.temperaturaSaidaC
        };
    }
    if (tipo === 'source') {
        return {
            vazaoLps: comp.fluxoReal,
            vazaoMaximaFonteLps: comp.vazaoMaxima,
            pressaoFonteBarg: comp.pressaoFonteBar
        };
    }
    return { vazaoLps: comp.vazaoRecebidaLps, pressaoDrenoBarg: comp.pressaoSaidaBar };
}

// [nome, unidade, dado]. "entrada" = parâmetro que o importador traduz do DWSIM para o GAAP;
// "resultado" = grandeza que o solver do GAAP calcula. No modo estacionário o DWSIM especifica
// vazão e pressão da carga e calcula as pressões a jusante; o GAAP é dirigido por pressão, então
// recebe a pressão final do DWSIM como contorno do dreno e precisa reproduzir a vazão.
// Uma vazão "resultado" cujo valor no DWSIM é o teto de uma fonte da mesma ilha vira "imposta"
// (ver classificarDado): é o número que o importador copiou, não um resultado do solver.
const GRANDEZAS = {
    vazaoLps: ['Vazão', 'L/s', 'resultado'],
    vazaoSaidaLps: ['Vazão de saída', 'L/s', 'resultado'],
    vazaoTransbordoLps: ['Transbordo', 'L/s', 'resultado'],
    vazaoCorrente1Lps: ['Vazão corrente 1', 'L/s', 'resultado'],
    vazaoCorrente2Lps: ['Vazão corrente 2', 'L/s', 'resultado'],
    deltaPBar: ['ΔP', 'bar', 'resultado'],
    npshDisponivelM: ['NPSHa sem v²/2g', 'm', 'resultado'],
    pressaoEntradaBarg: ['P entrada (man.)', 'barg', 'resultado'],
    pressaoSaidaBarg: ['P saída (man.)', 'barg', 'resultado'],
    cargaTermicaKw: ['Calor Trocado', 'kW', 'resultado'],
    temperaturaSaidaQuenteC: ['T saída quente', '°C', 'resultado'],
    temperaturaSaidaFriaC: ['T saída fria', '°C', 'resultado'],
    vazaoMaximaFonteLps: ['Vazão máxima da fonte', 'L/s', 'entrada'],
    pressaoFonteBarg: ['P fonte (man.)', 'barg', 'entrada'],
    pressaoDrenoBarg: ['P dreno (man.)', 'barg', 'entrada']
};

const CHAVES_VAZAO = new Set(['vazaoLps', 'vazaoSaidaLps', 'vazaoCorrente1Lps', 'vazaoCorrente2Lps']);

// Vazão cujo valor no DWSIM coincide com o teto (vazão especificada) de alguma fonte da ilha é imposta
// pelo contorno, e não resultado do cálculo.
function classificarDado(chave, dadoPadrao, referencia, tetosDaIlha) {
    if (dadoPadrao !== 'resultado' || !CHAVES_VAZAO.has(chave) || !Number.isFinite(referencia)) return dadoPadrao;
    const imposta = tetosDaIlha.some((teto) => Math.abs(referencia - teto) <= Math.max(VAZAO_NULA_LPS, 0.01 * teto));
    return imposta ? 'imposta' : dadoPadrao;
}

// ------------------------------------------------------------------
// Execução
// ------------------------------------------------------------------

async function lerTemplate(arquivo) {
    const buffer = fs.readFileSync(arquivo);
    const xml = await readDwsimFile({
        arrayBuffer: async () => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
    });
    return parseDwsimXml(xml);
}

function simularAteRegime(engine, dtS) {
    engine.isRunning = true;
    let passos = 0;
    // O tempo vem do número de passos (e não de uma soma acumulada) para não derivar com dt = 1/60.
    while (passos * dtS < TEMPO_MAXIMO_S) {
        engine.tickPipeline.advance(dtS);
        passos += 1;
        if (engine.getSteadyStateStatus()?.steady) return { tempoS: passos * dtS, regime: true };
    }
    return { tempoS: passos * dtS, regime: false };
}

// Traduz o template (de novo a cada execução, para não compartilhar objetos entre os motores) e simula.
function executar(parsed, dtS) {
    const { workspace, stats } = translateDwsimToWorkspace(parsed);
    const engine = new SistemaSimulacao();
    restoreFlowchartDocument(engine, workspace);
    return { engine, stats, dtS, ...simularAteRegime(engine, dtS) };
}

// Emojis de status ocupam 2 colunas no terminal; o resto do placar é texto de largura 1.
const EMOJIS_LARGOS = new Set(['✅', '❌', '❓']);
function larguraTexto(texto) {
    return [...String(texto)].reduce((total, ch) => total + (EMOJIS_LARGOS.has(ch) ? 2 : 1), 0);
}

// Tabela compacta (sem a coluna de índice e as aspas do console.table), para caber no terminal.
function imprimirTabela(linhas) {
    if (linhas.length === 0) return;
    const colunas = Object.keys(linhas[0]);
    const larguras = colunas.map((col) => Math.max(larguraTexto(col), ...linhas.map((l) => larguraTexto(l[col]))));
    const celula = (texto, i) => String(texto) + ' '.repeat(larguras[i] - larguraTexto(texto));
    const borda = (esq, meio, dir) => esq + larguras.map((w) => '─'.repeat(w + 2)).join(meio) + dir;
    const linha = (valores) => '│ ' + valores.map(celula).join(' │ ') + ' │';
    console.log(borda('┌', '┬', '┐'));
    console.log(linha(colunas));
    console.log(borda('├', '┼', '┤'));
    linhas.forEach((l) => console.log(linha(colunas.map((col) => l[col]))));
    console.log(borda('└', '┴', '┘'));
}

// Linhas que não podem ser julgadas: a grandeza do GAAP existe, mas não representa o mesmo
// estado que o DWSIM. Sem vazão, a pressão de um equipamento só copia o contorno vizinho; sem
// as duas correntes, o lado quente do trocador não é identificável.
function motivoIncomparavel(chave, gaap, valores, faseVapor) {
    if (faseVapor) return 'vapor no DWSIM';
    const ehPressao = chave === 'pressaoEntradaBarg' || chave === 'pressaoSaidaBarg';
    if (ehPressao && gaap.vazaoLps <= VAZAO_NULA_LPS && valores.vazaoLps > VAZAO_NULA_LPS) {
        return 'sem vazão no GAAP';
    }
    const ehTemperaturaTrocador = chave === 'temperaturaSaidaQuenteC' || chave === 'temperaturaSaidaFriaC';
    if (ehTemperaturaTrocador
        && !(gaap.vazaoCorrente1Lps > VAZAO_NULA_LPS && gaap.vazaoCorrente2Lps > VAZAO_NULA_LPS)) {
        return 'corrente sem vazão no GAAP';
    }
    return null;
}

function avaliar(gaap, dwsim, unidade) {
    if (!Number.isFinite(gaap) || !Number.isFinite(dwsim)) return { erro: '—', ok: false };
    const diferenca = gaap - dwsim;
    const absoluta = TOLERANCIA_ABSOLUTA[unidade] ?? 0;
    if (unidade === '°C') {
        return { erro: `${diferenca >= 0 ? '+' : ''}${diferenca.toFixed(2)} °C`, ok: Math.abs(diferenca) <= absoluta };
    }
    if (unidade === 'barg') {
        const pressaoAbsolutaBar = Math.abs(dwsim + PRESSAO_ATMOSFERICA_BAR);
        return {
            erro: `${diferenca >= 0 ? '+' : ''}${diferenca.toFixed(4)} bar`,
            ok: Math.abs(diferenca) <= Math.max(absoluta, TOLERANCIA_RELATIVA * pressaoAbsolutaBar)
        };
    }
    const ok = Math.abs(diferenca) <= Math.max(absoluta, TOLERANCIA_RELATIVA * Math.abs(dwsim));
    if (Math.abs(dwsim) <= 1e-12) {
        return { erro: `${diferenca >= 0 ? '+' : ''}${diferenca.toFixed(4)} ${unidade}`, ok };
    }
    const relativa = diferenca / Math.abs(dwsim);
    return { erro: `${relativa >= 0 ? '+' : ''}${(relativa * 100).toFixed(1)}%`, ok };
}

function formatar(valor) {
    return Number.isFinite(valor) ? valor.toFixed(4) : '—';
}

// O placar mede a importação como ela é; esta lista só deixa explícito com que configuração
// o GAAP rodou (por exemplo, o PID do DWSIM vira controle de nível ativo no GAAP, enquanto o
// modo estacionário do DWSIM mantém a abertura gravada da válvula).
function imprimirConfiguracao(engine) {
    console.log(`Altura relativa: ${engine.usarAlturaRelativa ? 'sim' : 'não'}`);
    engine.componentes.forEach((comp) => {
        if (comp instanceof TanqueLogico) {
            const controle = comp.setpointAtivo ? `controle de nível ATIVO (SP ${comp.setpoint}%)` : 'sem controle de nível';
            console.log(`  ${comp.tag}: tanque ${comp.tipoTanque}, ${controle}, volume final ${comp.volumeAtual.toFixed(1)}/${comp.capacidadeMaxima} L`);
        } else if (comp instanceof BombaLogica) {
            console.log(`  ${comp.tag}: bomba ${comp.isOn ? 'ligada' : 'desligada'}, acionamento efetivo ${(comp.getDriveAtual() * 100).toFixed(0)}%`);
        } else if (comp instanceof ValvulaLogica) {
            console.log(`  ${comp.tag}: válvula, abertura comandada ${comp.grauAbertura}%, efetiva ${Number(comp.aberturaEfetiva).toFixed(1)}%`);
        }
    });
}

function formatarDt(dtS) {
    return dtS >= 0.05 ? `${dtS} s` : '1/60 s';
}

// Avisos do importador (propriedades que não vieram do DWSIM ou que o GAAP não reproduz fielmente).
function imprimirRelatorioImportacao(stats) {
    const tipos = [...(stats.skippedTypes || [])];
    if (tipos.length > 0) console.log(`⚠ Tipos DWSIM sem equivalente (ignorados): ${tipos.join(', ')}`);
    (stats.warnings || []).forEach((aviso) => console.log(`⚠ importador: ${aviso}`));
    (stats.defaults || []).forEach((item) => console.log(`ℹ importador: ${item.componente}: ${item.propriedade} ausente no arquivo, padrão ${item.valor}`));
}

async function validarTemplate(arquivo) {
    const parsed = await lerTemplate(arquivo);
    const principal = executar(parsed, DT_S);
    const alternativa = executar(parsed, DT_ALTERNATIVO_S);
    const { engine } = principal;

    console.log(`\n=== ${path.basename(arquivo)} ===`);
    [principal, alternativa].forEach((execucao) => {
        console.log(execucao.regime
            ? `Regime permanente em t = ${execucao.tempoS.toFixed(1)} s (dt = ${formatarDt(execucao.dtS)})`
            : `⚠ Sem regime permanente até t = ${TEMPO_MAXIMO_S} s (dt = ${formatarDt(execucao.dtS)}); valores do último passo`);
    });
    imprimirConfiguracao(engine);
    imprimirRelatorioImportacao(principal.stats);

    const linhas = [];
    const comparados = new Set();
    const referencias = referenciasDwsim(parsed);
    const ilhaDe = ilhasDwsim(parsed.graphicObjects);

    // Vazões especificadas (tetos das fontes) de cada ilha: o que o DWSIM impõe, não calcula.
    const tetosPorIlha = new Map();
    referencias.forEach(({ nome, tipo, valores }) => {
        if (tipo !== 'source' || !Number.isFinite(valores.vazaoMaximaFonteLps)) return;
        const ilha = ilhaDe(nome);
        tetosPorIlha.set(ilha, [...(tetosPorIlha.get(ilha) || []), valores.vazaoMaximaFonteLps]);
    });

    // A ondulação do interpolante do DWSIM só explica uma divergência se, refazendo o ponto de operação
    // com a curva suave, a vazão do GAAP aparece (explicacaoCurvaBomba). Sem essa conta, continua ❌.
    const explicacaoPorIlha = new Map();
    referencias.forEach(({ nome, tag, tipo, valores, erroInterpolacao, sim }) => {
        // A forma negada também descarta null e NaN (curva com vazões repetidas).
        if (tipo !== 'pump' || !(Math.abs(erroInterpolacao) > LIMIAR_ERRO_INTERPOLACAO)) return;
        const bomba = engine.componentes.filter((comp) => comp.tag === tag);
        if (bomba.length !== 1 || avaliar(bomba[0].fluxoReal, valores.vazaoLps, 'L/s').ok) return;
        const sinal = erroInterpolacao > 0 ? '+' : '';
        const cabecalho = `⚠ ${tag}: o DWSIM avalia a carga ${sinal}${(erroInterpolacao * 100).toFixed(2)}% fora da curva suave e a vazão diverge`;
        const explicacao = explicacaoCurvaBomba(sim, bomba[0].cargaGeradaBar, bomba[0].fluxoReal);
        if (!explicacao) {
            console.log(`${cabecalho}; não foi possível quantificar o efeito, então as divergências ficam ❌.`);
            return;
        }
        const qGaapLps = bomba[0].fluxoReal;
        const qEstrelaLps = explicacao.vazaoEstrelaM3s * 1000;
        const qDwsimLps = valores.vazaoLps;
        const explica = Math.abs(qEstrelaLps - qGaapLps) <= Math.max(TOLERANCIA_ABSOLUTA['L/s'], TOLERANCIA_RELATIVA * qDwsimLps);
        console.log(`${cabecalho}: com a curva suave a vazão do ponto de operação seria ${qEstrelaLps.toFixed(3)} L/s (DWSIM ${qDwsimLps.toFixed(3)}, GAAP ${qGaapLps.toFixed(3)}); `
            + (explica ? 'isso explica a diferença, então vazões e ΔP divergentes dessa ilha ficam ❓.' : 'isso NÃO explica a diferença, que continua ❌.'));
        if (explica) {
            explicacaoPorIlha.set(ilhaDe(nome), {
                tag,
                deslocamentoLps: qEstrelaLps - qDwsimLps,
                deltaPEstrelaBar: explicacao.deltaPEstrelaPa * PA_TO_BAR
            });
        }
    });

    let divergenciasDt = 0;
    let totalDt = 0;
    referencias.forEach(({ nome: nomeObjeto, tag, tipo, valores, faseVapor }) => {
        const candidatos = engine.componentes.filter((comp) => comp.tag === tag);
        if (candidatos.length !== 1) {
            linhas.push({ Equipamento: `${tag} (${tipo})`, Dado: '—', Grandeza: `(${candidatos.length} componentes com esta tag no GAAP)`, GAAP: '—', DWSIM: '—', Erro: '—', dt: '—', OK: '❓' });
            return;
        }
        comparados.add(candidatos[0]);
        const gaap = valoresGaap(tipo, candidatos[0]);
        const candidatosAlt = alternativa.engine.componentes.filter((comp) => comp.tag === tag);
        const gaapAlt = candidatosAlt.length === 1 ? valoresGaap(tipo, candidatosAlt[0]) : null;
        const ilha = ilhaDe(nomeObjeto);
        Object.entries(valores).forEach(([chave, referencia]) => {
            const [nome, unidade, dadoPadrao] = GRANDEZAS[chave];
            const dado = classificarDado(chave, dadoPadrao, referencia, tetosPorIlha.get(ilha) || []);
            let motivo = motivoIncomparavel(chave, gaap, valores, faseVapor);
            let { erro, ok } = motivo ? { erro: motivo, ok: false } : avaliar(gaap[chave], referencia, unidade);
            const explicacao = explicacaoPorIlha.get(ilha);
            const ehVazao = CHAVES_VAZAO.has(chave);
            const ehDeltaPBomba = chave === 'deltaPBar' && tipo === 'pump';
            if (!motivo && !ok && explicacao && (ehVazao || ehDeltaPBomba)) {
                const referenciaSuave = ehVazao ? referencia + explicacao.deslocamentoLps : explicacao.deltaPEstrelaBar;
                if (avaliar(gaap[chave], referenciaSuave, unidade).ok) {
                    // Rótulo curto: a explicação completa vai no aviso acima, para não alargar a coluna Erro da tabela.
                    motivo = `curva de ${explicacao.tag}, ver aviso`;
                    erro = `${erro} (${motivo})`;
                }
            }

            // Consistência entre passos de tempo: só as grandezas calculadas (as entradas são cópias).
            let dtCelula = '—';
            if (dado !== 'entrada' && gaapAlt && Number.isFinite(gaap[chave])) {
                const diferenca = avaliar(gaapAlt[chave], gaap[chave], unidade);
                totalDt += 1;
                if (diferenca.ok) {
                    dtCelula = '✅';
                } else {
                    divergenciasDt += 1;
                    dtCelula = `❌ ${formatar(gaapAlt[chave])}`;
                }
            }

            linhas.push({
                Equipamento: `${tag} (${tipo})`,
                Dado: dado,
                Grandeza: `${nome} [${unidade === 'barg' ? 'bar' : unidade}]`,
                GAAP: formatar(gaap[chave]),
                DWSIM: formatar(referencia),
                Erro: erro,
                dt: dtCelula,
                OK: motivo ? '❓' : (ok ? '✅' : '❌')
            });
        });
    });

    imprimirTabela(linhas);
    const naoComparados = engine.componentes.filter((comp) => !comparados.has(comp));
    if (naoComparados.length > 0) {
        console.log(`⚠ Componentes do GAAP fora do placar: ${naoComparados.map((comp) => comp.tag).join(', ')}`);
    }
    const grupo = (dado) => linhas.filter((linha) => linha.Dado === dado);
    const contar = (lista) => lista.filter((linha) => linha.OK === '✅').length;
    const indefinidos = (lista) => lista.filter((linha) => linha.OK === '❓').length;
    const sufixo = (lista) => (indefinidos(lista) ? ` (${indefinidos(lista)} ❓ não comparáveis)` : '');
    const resultados = grupo('resultado');
    const impostas = grupo('imposta');
    const entradas = grupo('entrada');
    console.log(`Resultados independentes dentro da tolerância: ${contar(resultados)}/${resultados.length}${sufixo(resultados)}`);
    console.log(`Vazões impostas pela fonte (viabilidade, fora do placar de resultados): ${contar(impostas)}/${impostas.length}${sufixo(impostas)}`);
    console.log(`Dados de entrada copiados pelo importador: ${contar(entradas)}/${entradas.length}`);
    console.log(`Consistência entre dt = ${formatarDt(DT_S)} e dt = ${formatarDt(DT_ALTERNATIVO_S)}: ${totalDt - divergenciasDt}/${totalDt}${divergenciasDt ? ` (${divergenciasDt} ❌ divergem)` : ''}`);
    return {
        resultados: contar(resultados),
        totalResultados: resultados.length,
        impostas: contar(impostas),
        totalImpostas: impostas.length,
        entradas: contar(entradas),
        totalEntradas: entradas.length,
        dtOk: totalDt - divergenciasDt,
        totalDt
    };
}

const argumentos = process.argv.slice(2);
const arquivos = argumentos.length > 0
    ? argumentos.map((arquivo) => path.resolve(arquivo))
    : fs.readdirSync(PLANTAS_DIR)
        .filter((nome) => nome.toLowerCase().endsWith('.dwxmz'))
        .map((nome) => path.join(PLANTAS_DIR, nome));

console.log(`Tolerância: ${TOLERANCIA_RELATIVA * 100}% (pisos absolutos: ${JSON.stringify(TOLERANCIA_ABSOLUTA).replace('"barg"', '"bar manométrica"')})`);
const placar = { resultados: 0, totalResultados: 0, impostas: 0, totalImpostas: 0, entradas: 0, totalEntradas: 0, dtOk: 0, totalDt: 0 };
for (const arquivo of arquivos) {
    const resultado = await validarTemplate(arquivo);
    Object.keys(placar).forEach((chave) => {
        placar[chave] += resultado[chave];
    });
}
console.log(`\nPlacar geral: resultados independentes ${placar.resultados}/${placar.totalResultados}, `
    + `vazões impostas pela fonte ${placar.impostas}/${placar.totalImpostas} (fora do placar), `
    + `entradas copiadas ${placar.entradas}/${placar.totalEntradas}, `
    + `consistência de dt ${placar.dtOk}/${placar.totalDt}`);

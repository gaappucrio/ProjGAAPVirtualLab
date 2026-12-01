// Placar de regime permanente GAAP × DWSIM.
//
// Importa cada template .dwxmz de `Testes/plantas dwsim/` pelo mesmo caminho do navegador
// (readDwsimFile → parseDwsimXml → translateDwsimToWorkspace → restoreFlowchartDocument),
// simula até o indicador de regime permanente e compara cada equipamento com os resultados
// que o próprio DWSIM gravou no XML. Não faz parte do `npm test`: o placar mede o quanto o
// GAAP ainda se afasta do DWSIM e deve virar teste quando tudo estiver dentro da tolerância.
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
// Erro de interpolação da carga no DWSIM acima do qual a ilha da bomba tem vazões não comparáveis
// (com curva plana, 0,05% de carga já move a vazão perto de 1%).
const LIMIAR_ERRO_INTERPOLACAO = 5e-4;
// Grandezas que o erro de carga desloca: as vazões da ilha, o ΔP da bomba e o NPSH (que depende
// da vazão). As pressões continuam julgadas, pois as fronteiras são as mesmas do DWSIM.
const GRANDEZAS_AFETADAS_PELA_CURVA = new Set(['vazaoLps', 'vazaoSaidaLps', 'deltaPBar', 'npshDisponivelM']);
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

        referencias.push({ nome: gObj.name, tag: gObj.tag, tipo, valores, faseVapor, erroInterpolacao });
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

function simularAteRegime(engine) {
    engine.isRunning = true;
    let tempoS = 0;
    while (tempoS < TEMPO_MAXIMO_S) {
        engine.tickPipeline.advance(DT_S);
        tempoS += DT_S;
        if (engine.getSteadyStateStatus()?.steady) return { tempoS, regime: true };
    }
    return { tempoS, regime: false };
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

async function validarTemplate(arquivo) {
    const parsed = await lerTemplate(arquivo);
    const { workspace } = translateDwsimToWorkspace(parsed);
    const engine = new SistemaSimulacao();
    restoreFlowchartDocument(engine, workspace);
    const { tempoS, regime } = simularAteRegime(engine);

    console.log(`\n=== ${path.basename(arquivo)} ===`);
    console.log(regime
        ? `Regime permanente em t = ${tempoS.toFixed(1)} s`
        : `⚠ Sem regime permanente até t = ${TEMPO_MAXIMO_S} s; valores do último passo`);
    imprimirConfiguracao(engine);

    const linhas = [];
    const comparados = new Set();
    const referencias = referenciasDwsim(parsed);
    const ilhaDe = ilhasDwsim(parsed.graphicObjects);
    const curvaImprecisaPorIlha = new Map();
    // Só a ilha cuja vazão diverge é marcada: se a vazão da bomba bate (fonte no teto, por exemplo),
    // o erro da curva não explica as outras diferenças e elas continuam ❌.
    referencias.forEach(({ nome, tag, tipo, valores, erroInterpolacao }) => {
        // A forma negada também descarta null e NaN (curva com vazões repetidas).
        if (tipo !== 'pump' || !(Math.abs(erroInterpolacao) > LIMIAR_ERRO_INTERPOLACAO)) return;
        const bomba = engine.componentes.filter((comp) => comp.tag === tag);
        if (bomba.length !== 1 || avaliar(bomba[0].fluxoReal, valores.vazaoLps, 'L/s').ok) return;
        const sinal = erroInterpolacao > 0 ? '+' : '';
        // Rótulo curto: a explicação completa vai no aviso abaixo, para não alargar a coluna Erro da tabela.
        curvaImprecisaPorIlha.set(ilhaDe(nome), `curva de ${tag}, ver aviso`);
        console.log(`⚠ ${tag}: o DWSIM avalia a carga ${sinal}${(erroInterpolacao * 100).toFixed(2)}% fora da curva suave e a vazão diverge; vazões, ΔP e NPSH divergentes dessa ilha ficam ❓.`);
    });
    referencias.forEach(({ nome: nomeObjeto, tag, tipo, valores, faseVapor }) => {
        const candidatos = engine.componentes.filter((comp) => comp.tag === tag);
        if (candidatos.length !== 1) {
            linhas.push({ Equipamento: `${tag} (${tipo})`, Dado: '—', Grandeza: `(${candidatos.length} componentes com esta tag no GAAP)`, GAAP: '—', DWSIM: '—', Erro: '—', OK: '❓' });
            return;
        }
        comparados.add(candidatos[0]);
        const gaap = valoresGaap(tipo, candidatos[0]);
        Object.entries(valores).forEach(([chave, referencia]) => {
            const [nome, unidade, dado] = GRANDEZAS[chave];
            let motivo = motivoIncomparavel(chave, gaap, valores, faseVapor);
            let { erro, ok } = motivo ? { erro: motivo, ok: false } : avaliar(gaap[chave], referencia, unidade);
            const motivoCurva = curvaImprecisaPorIlha.get(ilhaDe(nomeObjeto));
            const afetadaPelaCurva = GRANDEZAS_AFETADAS_PELA_CURVA.has(chave) && (chave !== 'deltaPBar' || tipo === 'pump');
            if (!motivo && !ok && motivoCurva && afetadaPelaCurva) {
                motivo = motivoCurva;
                erro = `${erro} (${motivoCurva})`;
            }
            linhas.push({
                Equipamento: `${tag} (${tipo})`,
                Dado: dado,
                Grandeza: `${nome} [${unidade === 'barg' ? 'bar' : unidade}]`,
                GAAP: formatar(gaap[chave]),
                DWSIM: formatar(referencia),
                Erro: erro,
                OK: motivo ? '❓' : (ok ? '✅' : '❌')
            });
        });
    });

    imprimirTabela(linhas);
    const naoComparados = engine.componentes.filter((comp) => !comparados.has(comp));
    if (naoComparados.length > 0) {
        console.log(`⚠ Componentes do GAAP fora do placar: ${naoComparados.map((comp) => comp.tag).join(', ')}`);
    }
    const resultados = linhas.filter((linha) => linha.Dado === 'resultado');
    const entradas = linhas.filter((linha) => linha.Dado === 'entrada');
    const contar = (lista) => lista.filter((linha) => linha.OK === '✅').length;
    const indefinidos = resultados.filter((linha) => linha.OK === '❓').length;
    console.log(`Resultados dentro da tolerância: ${contar(resultados)}/${resultados.length}${indefinidos ? ` (${indefinidos} ❓ não comparáveis)` : ''}`);
    console.log(`Dados de entrada traduzidos corretamente: ${contar(entradas)}/${entradas.length}`);
    return {
        resultados: contar(resultados),
        totalResultados: resultados.length,
        entradas: contar(entradas),
        totalEntradas: entradas.length
    };
}

const argumentos = process.argv.slice(2);
const arquivos = argumentos.length > 0
    ? argumentos.map((arquivo) => path.resolve(arquivo))
    : fs.readdirSync(PLANTAS_DIR)
        .filter((nome) => nome.toLowerCase().endsWith('.dwxmz'))
        .map((nome) => path.join(PLANTAS_DIR, nome));

console.log(`Tolerância: ${TOLERANCIA_RELATIVA * 100}% (pisos absolutos: ${JSON.stringify(TOLERANCIA_ABSOLUTA).replace('"barg"', '"bar manométrica"')})`);
const placar = { resultados: 0, totalResultados: 0, entradas: 0, totalEntradas: 0 };
for (const arquivo of arquivos) {
    const resultado = await validarTemplate(arquivo);
    Object.keys(placar).forEach((chave) => {
        placar[chave] += resultado[chave];
    });
}
console.log(`\nPlacar geral: resultados ${placar.resultados}/${placar.totalResultados}, entradas ${placar.entradas}/${placar.totalEntradas}`);

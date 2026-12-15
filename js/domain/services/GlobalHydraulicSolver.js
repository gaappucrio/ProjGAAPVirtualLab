// Solver hidráulico global: resolve pressões nodais e vazões de todos os ramos simultaneamente
// a cada passo de tempo (algoritmo de gradiente global de Todini-Pilati, o mesmo do EPANET).
//
// Paradigma alinhado ao modo dinâmico do DWSIM: vazão quase estática em cada passo, com
// equipamentos de acúmulo (tanques) atuando como fronteiras de pressão e integrados no tempo.
// Diferente do DWSIM, o sistema é resolvido de forma simultânea (sem atraso de um passo),
// os tubos têm perda de carga distribuída e a inércia do fluido nos tubos é integrada de forma
// implícita: ΔP = Φ(Q) + (ρL/A)·dQ/dt.
//
// Convenções: pressões manométricas em bar, vazões em L/s, ramos unidirecionais (um ramo cuja
// força motriz se inverte fecha, como uma válvula de retenção; o DWSIM dinâmico também não
// modela fluxo reverso).
//
// Separação de coluna (DVCM): nó interno que cairia abaixo da pressão de vapor vira uma cavidade de
// vapor (pressão fixa em Pv, volume rastreado entre passos) em vez de pressão sub-vapor monofásica.

import { BombaLogica } from '../components/BombaLogica.js';
import { DrenoLogico } from '../components/DrenoLogico.js';
import { FonteLogica } from '../components/FonteLogica.js';
import { TanqueLogico } from '../components/TanqueLogico.js';
import { TrocadorCalorLogico } from '../components/TrocadorCalorLogico.js';
import { ValvulaLogica } from '../components/ValvulaLogica.js';
import { referenciaPerdaBocal } from '../components/BocalHidraulico.js';
import {
    calculateSensibleEnthalpyJkg,
    calculateSpecificHeatAtTemp,
    calculateVaporPressureAtTemp,
    cloneFluido,
    mixFluidos
} from '../components/Fluido.js';
import {
    BAR_TO_PA,
    DEFAULT_ATMOSPHERIC_PRESSURE_BAR,
    DEFAULT_ENTRY_LOSS,
    DEFAULT_FLUID_DENSITY_KG_M3,
    EPSILON_FLOW,
    GRAVITY,
    lpsToM3s,
    pressureFromHeadBar
} from '../units/HydraulicUnits.js';

const MAX_NEWTON_ITERATIONS = 60;
const MAX_STATUS_PASSES = 12;
const FLOW_TOLERANCE_LPS = 1e-7;
const RELATIVE_FLOW_TOLERANCE = 1e-7;
const MIN_LINK_DERIVATIVE_BAR_PER_LPS = 1e-6;
const STATUS_FLOW_TOLERANCE_LPS = 1e-6;
const STATUS_PRESSURE_TOLERANCE_BAR = 1e-7;
const INITIAL_GUESS_VELOCITY_MPS = 1;
const CAVITATION_TOLERANCE = 1e-3;
// A carga cinética só entra no NPSHa com folga estática sobre a pressão de vapor; a entrada é gradual nesta
// faixa (bar). Um degrau em staticMargin = 0 fazia o NPSHa saltar de 0 ao v²/2g inteiro por ruído numérico
// quando a sucção fica no piso da pressão de vapor, e o aviso da bomba alternava a cada passo.
const NPSH_VELOCITY_HEAD_RAMP_BAR = 0.004;
const CAVITATION_LOCAL_BRACKET = 0.05;
// Coeficiente de perda na entrada de um tanque: a energia cinética do jato é dissipada no reservatório.
const TANK_INLET_EXIT_LOSS_K = 1;
const TANK_OUTLET_CUSHION_L = EPSILON_FLOW * 10;
// Vaso fechado: resistência desprezível dos ramos internos bocal ↔ gás (só para manter o sistema
// nodal regular).
const TANK_INTERNAL_RESISTANCE_BAR_PER_LPS = 1e-6;
// Resistência da retenção da bomba ao fluxo reverso durante o Newton (bar por L/s).
const PUMP_REVERSE_RESISTANCE_BAR_PER_LPS = 1e3;
// Folga relativa sobre o fim da curva da bomba antes de avisar (a mesma do DWSIM: 0,01% da faixa).
const PUMP_CURVE_RANGE_TOLERANCE = 1e-4;
// Inclinação mínima da curva do colchão fora da faixa de volume (bar/L), para ela nunca ficar plana.
const MIN_TANK_GAS_SLOPE_BAR_PER_L = 1e-3;
const CAVITY_MAX_PIPE_VOLUME_FRACTION = 1;
const CAVITY_MIN_VOLUME_L = 1e-9;
// Ramos que podem escoar parcialmente cheios a jusante do piso de vapor (bomba e ramos internos do tanque não).
const VAPOR_FLOOR_LINK_KINDS = new Set(['connection', 'valve', 'hx']);
// Fluido da fronteira "igual" ao do nó (sem aquecimento no caminho) para efeito do piso de vapor.
const VAPOR_FLOOR_VAPOR_TOLERANCE_BAR = 1e-4;
// Projeção de norma mínima nos ramos planos (cano de 0 m, trocador com K = 0, bomba de ΔP fixo).
const FLAT_PROJECTION_MIN_CHANGE_LPS = 1e-9;
const FLAT_PROJECTION_NOISE_LPS = 1e-8;

function isStream2Port(portId) {
    return portId === 'in2' || portId === 'out2' || portId === '2';
}

function finiteNumber(value, fallback = 0) {
    const numericValue = Number(value);
    return Number.isFinite(numericValue) ? numericValue : fallback;
}

function positiveNumber(value, fallback) {
    const numericValue = Number(value);
    return Number.isFinite(numericValue) && numericValue > 0 ? numericValue : fallback;
}

function kineticPressureBar(flowLps, areaM2, density) {
    if (!(areaM2 > 0)) return 0;
    const velocityMps = lpsToM3s(flowLps) / areaM2;
    return (density * velocityMps * velocityMps) / 2 / BAR_TO_PA;
}

function inputNodeId(component) {
    return `${component.id}:in`;
}

function outputNodeId(component) {
    return `${component.id}:out`;
}

// Fatoração de Cholesky para o sistema simétrico positivo definido do gradiente global.
// Retorna null se a matriz não for positiva definida (o chamador recorre à eliminação de Gauss).
function solveCholesky(matrix, rhs, size) {
    const lower = new Float64Array(size * size);
    for (let row = 0; row < size; row += 1) {
        for (let column = 0; column <= row; column += 1) {
            let sum = matrix[(row * size) + column];
            for (let k = 0; k < column; k += 1) {
                sum -= lower[(row * size) + k] * lower[(column * size) + k];
            }
            if (row === column) {
                if (!(sum > 0)) return null;
                lower[(row * size) + row] = Math.sqrt(sum);
            } else {
                lower[(row * size) + column] = sum / lower[(column * size) + column];
            }
        }
    }

    const intermediate = new Float64Array(size);
    for (let row = 0; row < size; row += 1) {
        let sum = rhs[row];
        for (let k = 0; k < row; k += 1) sum -= lower[(row * size) + k] * intermediate[k];
        intermediate[row] = sum / lower[(row * size) + row];
    }

    const solution = new Float64Array(size);
    for (let row = size - 1; row >= 0; row -= 1) {
        let sum = intermediate[row];
        for (let k = row + 1; k < size; k += 1) sum -= lower[(k * size) + row] * solution[k];
        solution[row] = sum / lower[(row * size) + row];
    }
    return solution;
}

function solveGaussian(matrix, rhs, size) {
    const augmented = Array.from({ length: size }, (_, row) => {
        const values = new Float64Array(size + 1);
        for (let column = 0; column < size; column += 1) values[column] = matrix[(row * size) + column];
        values[size] = rhs[row];
        return values;
    });

    for (let pivot = 0; pivot < size; pivot += 1) {
        let best = pivot;
        for (let row = pivot + 1; row < size; row += 1) {
            if (Math.abs(augmented[row][pivot]) > Math.abs(augmented[best][pivot])) best = row;
        }
        if (Math.abs(augmented[best][pivot]) < 1e-14) return null;
        if (best !== pivot) [augmented[pivot], augmented[best]] = [augmented[best], augmented[pivot]];

        for (let row = pivot + 1; row < size; row += 1) {
            const factor = augmented[row][pivot] / augmented[pivot][pivot];
            if (factor === 0) continue;
            for (let column = pivot; column <= size; column += 1) {
                augmented[row][column] -= factor * augmented[pivot][column];
            }
        }
    }

    const solution = new Float64Array(size);
    for (let row = size - 1; row >= 0; row -= 1) {
        let sum = augmented[row][size];
        for (let column = row + 1; column < size; column += 1) sum -= augmented[row][column] * solution[column];
        solution[row] = sum / augmented[row][row];
    }
    return solution;
}

export class GlobalHydraulicSolver {
    constructor(hydraulicContext, hydraulicModel) {
        this.context = hydraulicContext;
        this.hydraulicModel = hydraulicModel;
        this.previousComponentLinkFlows = new Map();
        this.previousNodePressures = new Map();
        this.cavityVolumesL = new Map();
        this.metrics = {
            mode: 'global',
            lastIterations: 0,
            lastStatusPasses: 0,
            lastError: 0,
            maxIterationsHit: 0,
            convergedCount: 0,
            totalSolverCalls: 0,
            lastDiagnostics: []
        };
    }

    getMetrics() {
        return { ...this.metrics, lastDiagnostics: [...this.metrics.lastDiagnostics] };
    }

    resolve(dt, analysis = null) {
        this.metrics.totalSolverCalls += 1;
        this.metrics.lastDiagnostics = [...(analysis?.diagnostics || [])];

        const network = this.buildNetwork(dt);
        const solution = this.solveNetwork(network);
        this.projectFlatBranchesToMinimumNorm(network, solution);

        this.writeConnectionStates(network, solution, dt);
        this.propagateConnectionFluids(network, solution);
        this.hydraulicModel.rebuildComponentHydraulicStateFromConnections();
        this.storeNodePressuresOnComponents(network, solution);
        this.updateCavityVolumes(network, solution);
        this.applyPumpMetrics(network, solution);
        this.reportVaporPressureViolations(network, solution);
        this.reportBlockedFloatingLoops(network, analysis);

        // Os mapas são refeitos a cada passo (a rede é sempre a planta inteira): componentes apagados
        // não deixam vazões nem pressões antigas para trás.
        this.previousComponentLinkFlows = new Map();
        this.previousNodePressures = new Map();
        network.links.forEach((link) => {
            if (link.kind !== 'connection' && !link.tankInternal) this.previousComponentLinkFlows.set(link.id, Math.max(0, solution.flows[link.index]));
        });
        network.nodes.forEach((node) => {
            this.previousNodePressures.set(node.id, solution.pressures.get(node.id));
        });
    }

    // Esquece o ponto de partida do passo anterior (planta limpa, troca de solver, altura relativa).
    reset() {
        this.previousComponentLinkFlows.clear();
        this.previousNodePressures.clear();
        this.cavityVolumesL.clear();
    }

    // ------------------------------------------------------------------
    // Montagem da rede
    // ------------------------------------------------------------------

    buildNetwork(dt) {
        const nodes = new Map();
        const links = [];
        const componentById = new Map(this.context.componentes.map((component) => [component.id, component]));
        const usarAlturaRelativa = this.context.usarAlturaRelativa;
        // Fonte com vazão máxima mássica/molar: o teto em L/s acompanha a densidade atual do fluido
        // antes de qualquer leitura de `vazaoMaxima` neste passo.
        this.context.componentes.forEach((component) => {
            if (component instanceof FonteLogica) component.sincronizarVazaoMaximaEspecificada();
        });

        const addNode = (id, component, port) => {
            if (!nodes.has(id)) {
                nodes.set(id, {
                    id,
                    component,
                    port,
                    fixedPressureBar: null,
                    boundaryKind: null,
                    flowCapLps: null
                });
            }
            return nodes.get(id);
        };

        const addLink = (link) => {
            link.index = links.length;
            links.push(link);
            return link;
        };

        this.context.componentes.forEach((component) => {
            if (component instanceof TrocadorCalorLogico) {
                [1, 2].forEach((streamId) => {
                    const inletPort = this.resolveHeatExchangerInletPort(component, streamId);
                    const outletPort = inletPort === `in${streamId}` ? `out${streamId}` : `in${streamId}`;
                    const inletNode = addNode(`${component.id}:${inletPort}`, component, inletPort);
                    const outletNode = addNode(`${component.id}:${outletPort}`, component, outletPort);
                    addLink(this.createHeatExchangerLink(component, streamId, inletNode.id, outletNode.id));
                });
                return;
            }

            const inputNode = addNode(inputNodeId(component), component, 'in');
            const outputNode = addNode(outputNodeId(component), component, 'out');

            if (component instanceof FonteLogica) {
                outputNode.fixedPressureBar = finiteNumber(component.pressaoFonteBar, 0);
                outputNode.boundaryKind = 'source';
                outputNode.flowCapLps = Math.max(0, finiteNumber(component.vazaoMaxima, 0));
            } else if (component instanceof DrenoLogico) {
                inputNode.fixedPressureBar = finiteNumber(component.pressaoSaidaBar, 0);
                inputNode.boundaryKind = 'sink';
            } else if (component instanceof TanqueLogico && component.isPassante?.(this.context.usarTanqueReal)) {
                // Vaso fechado passante (padrão do DWSIM): sem fronteira de pressão nem colchão. Os bocais
                // são nós livres ligados por um ramo interno sem queda (P2 = P1, como no DWSIM estacionário
                // com ΔP = 0); o que entra sai. Sem boundaryKind de tanque, o grupo fonte → tanque → dreno
                // continua qualificado para o dreno monitor.
                addLink(this.createTankPassthroughLink(component, inputNode.id, outputNode.id));
            } else if (component instanceof TanqueLogico) {
                const fluid = component.getFluidoConteudo?.() || this.context.fluidoOperante;
                const inletPressureBar = component.getPressaoBocalEntradaBar(fluid, usarAlturaRelativa);
                const outletPressureBar = component.getPressaoBocalSaidaBar(fluid, usarAlturaRelativa);
                inputNode.boundaryKind = 'tank-inlet';
                outputNode.boundaryKind = 'tank-outlet';
                if (component.tipoTanque === 'fechado' && dt > 0) {
                    this.addClosedTankCushion(component, fluid, inputNode, outputNode, {
                        addNode, addLink, dt, usarAlturaRelativa, inletPressureBar, outletPressureBar
                    });
                    return;
                }
                inputNode.fixedPressureBar = inletPressureBar;
                outputNode.fixedPressureBar = outletPressureBar;
                const availableVolumeL = component.getVolumeDisponivelSaidaL?.(usarAlturaRelativa)
                    ?? Math.max(0, component.volumeAtual);
                outputNode.availableVolumeL = availableVolumeL;
                outputNode.flowCapLps = dt > 0
                    ? availableVolumeL / dt
                    : Number.POSITIVE_INFINITY;
            } else if (component instanceof ValvulaLogica) {
                addLink(this.createValveLink(component, inputNode.id, outputNode.id));
            } else if (component instanceof BombaLogica) {
                addLink(this.createPumpLink(component, inputNode.id, outputNode.id));
            }
        });

        this.context.conexoes.forEach((connection) => {
            const source = componentById.get(connection.sourceId);
            const target = componentById.get(connection.targetId);
            if (!source || !target) return;
            addLink(this.createConnectionLink(connection, source, target, dt));
        });

        this.assignPumpSuctionAreas(links);
        this.assignMonitorSinks(nodes, links);
        this.markParallelIdealBranches(links);
        this.assignCavityNodes(nodes, links);
        this.reconcilePreviousFlows(links, nodes);

        return { nodes, links, componentById, dt };
    }

    // Dreno monitor (como o DWSIM): num grupo com uma fonte e um único destino (dreno ou entrada de
    // tanque aberto) e nenhuma outra fronteira de pressão, quando o teto de vazão da fonte está ativo a
    // fonte mantém a pressão e o destino passa a retirar a vazão máxima com pressão livre (resultado).
    // Cada ramo do caminho devolve a queda por atrito, perdas locais, cota e a carga da bomba na vazão
    // imposta. Aqui só se marcam os grupos qualificados; outras topologias (vaso fechado, saída de
    // tanque no grupo, vários destinos ou fontes) seguem com a pressão fixa e o teto soltando a fonte.
    assignMonitorSinks(nodes, links) {
        const parent = new Map();
        const find = (id) => {
            let root = id;
            while (parent.get(root) !== root) root = parent.get(root);
            return root;
        };
        nodes.forEach((node) => parent.set(node.id, node.id));
        links.forEach((link) => {
            if (!parent.has(link.from) || !parent.has(link.to)) return;
            parent.set(find(link.from), find(link.to));
        });

        const groups = new Map();
        nodes.forEach((node) => {
            const root = find(node.id);
            if (!groups.has(root)) groups.set(root, { sources: [], sinks: [], otherBoundaries: 0 });
            const group = groups.get(root);
            if (node.boundaryKind === 'source') group.sources.push(node);
            else if (node.boundaryKind === 'sink') group.sinks.push(node);
            // Entrada de tanque aberto: o jato cai no tanque, como num dreno; a coluna de líquido é a
            // pressão fixa. O vaso fechado fica de fora: a entrada dele se liga ao gás do vaso.
            else if (node.boundaryKind === 'tank-inlet' && node.fixedPressureBar !== null
                && node.component?.tipoTanque !== 'fechado') group.sinks.push(node);
            else if (node.fixedPressureBar !== null || String(node.boundaryKind).startsWith('tank')) group.otherBoundaries += 1;
        });

        groups.forEach((group) => {
            if (group.sources.length !== 1 || group.sinks.length !== 1 || group.otherBoundaries !== 0) return;
            const [source] = group.sources;
            const [sink] = group.sinks;
            if (!(source.flowCapLps > EPSILON_FLOW) || !Number.isFinite(source.flowCapLps)) return;
            sink.monitorSourceNodeId = source.id;
            sink.monitorFlowLps = source.flowCapLps;
            source.monitoredBySinkId = sink.id;
        });
    }

    // A indeterminação da divisão só existe com ramos ideais em paralelo (mesmo nó de origem ou de destino):
    // o valor de um ramo sem perdas é plano em Q e o Newton soma a mesma correção a todos, então cada ramo
    // conserva o desvio da vazão de partida. Marca os ramos abertos nessa situação; ver equalizeIdealBranchGuesses.
    markParallelIdealBranches(links) {
        const countBy = (key) => {
            const counts = new Map();
            links.forEach((link) => {
                if (link.kind !== 'connection' || !link.idealBranch || !link.open) return;
                counts.set(link[key], (counts.get(link[key]) || 0) + 1);
            });
            return counts;
        };
        const byFrom = countBy('from');
        const byTo = countBy('to');
        links.forEach((link) => {
            if (link.kind !== 'connection' || !link.idealBranch) return;
            link.idealBranch = link.open && (byFrom.get(link.from) > 1 || byTo.get(link.to) > 1);
        });
    }

    // A divisão entre ramos ideais em paralelo não pode herdar o histórico (drenos adicionados com a
    // simulação rodando davam 7,4 | 13,6 | 2,5 | 8,6 L/s em vez de 8 × 4): a vazão de partida desses ramos
    // vira a média do grupo, e a solução simétrica fica igual a que se obtém após pausar. Só muda o ponto de
    // partida do Newton, sem somar resistência (um termo linear mínimo deslocava a pressão do colchão do tanque
    // e fazia a saída de tanque aberto oscilar entre 0,85 e 31,15 m³/h por ramo).
    equalizeIdealBranchGuesses(links, flows, nodeState) {
        ['from', 'to'].forEach((key) => {
            const groups = new Map();
            links.forEach((link) => {
                if (!link.idealBranch || !link.open) return;
                // Só um nó livre acopla os ramos (soma de vazões); num nó de pressão fixa cada ramo é independente,
                // e igualar ali desfazia a divisão de outro grupo (fonte → 2 drenos mais outra fonte → um deles).
                if (nodeState.get(link[key])?.fixed !== false) return;
                if (!groups.has(link[key])) groups.set(link[key], []);
                groups.get(link[key]).push(link);
            });
            groups.forEach((group) => {
                if (group.length < 2) return;
                const mean = group.reduce((sum, link) => sum + flows[link.index], 0) / group.length;
                group.forEach((link) => {
                    flows[link.index] = mean;
                });
            });
        });
    }

    // Ramos planos formando laço ou paralelo (recirculação ideal num trocador com K = 0, bombas de ΔP fixo
    // em paralelo) deixam a rede indeterminada: qualquer vazão circulante nesse laço satisfaz as equações e
    // o Newton conserva a que vier do histórico. Entre essas soluções, escolhe-se a de norma mínima
    // (menor Σ Q² nos ramos planos), mantendo o saldo de cada nó e sem vazão negativa (todos os ramos são de
    // sentido único). É um QP convexo resolvido por conjunto ativo primal: parte da solução do Newton
    // (factível), anda até o ótimo sem restrição (Laplaciano unitário, Q = φ_de − φ_para) e prende só o ramo
    // que bloqueia o passo; no ótimo do subproblema, solta o ramo preso de multiplicador negativo.
    // As pressões não mudam (os ramos são planos). Um componente em que algum ramo mudaria de valor ou uma
    // bomba mudaria de fator de cavitação fica como o Newton deixou.
    projectFlatBranchesToMinimumNorm(network, solution) {
        const { flows, pressures } = solution;
        const flatLinks = network.links.filter((link) => link.from !== link.to && this.isStructurallyFlatLink(link));
        if (flatLinks.length < 2) return 0;

        const groups = this.groupLinksByComponent(flatLinks);
        let changedLinks = 0;
        groups.forEach((links) => {
            const nodeIds = [...new Set(links.flatMap((link) => [link.from, link.to]))];
            // Árvore (ramos = nós − 1): não há laço, a solução já é única.
            if (links.length < nodeIds.length) return;
            const projected = this.solveMinimumNormWithNonNegativity(links, nodeIds, flows);
            if (!projected) return;

            const admissible = links.every((link) => {
                const nextFlowLps = projected.get(link);
                // O valor do ramo na vazão projetada tem de fechar com a queda de pressão resolvida. A bomba parada
                // pode sair do Newton com ruído negativo (lado reverso, 1e3 bar por L/s): folga de 1e-8 L/s.
                const dropBar = (pressures.get(link.from) ?? 0) - (pressures.get(link.to) ?? 0);
                const slackBar = STATUS_PRESSURE_TOLERANCE_BAR
                    + (link.kind === 'pump' ? PUMP_REVERSE_RESISTANCE_BAR_PER_LPS * FLAT_PROJECTION_NOISE_LPS : 0);
                if (Math.abs(this.evaluateLink(link, nextFlowLps) - dropBar) > slackBar) return false;
                if (link.kind !== 'pump' || Math.abs(nextFlowLps - flows[link.index]) <= FLAT_PROJECTION_MIN_CHANGE_LPS) return true;
                // A carga cinética na sucção muda com a vazão: o fator de cavitação resolvido tem de continuar valendo.
                const suction = this.evaluatePumpSuction(link, nextFlowLps, pressures.get(link.from) ?? 0);
                return Math.abs(suction.cavitationFactor - link.cavitationFactor) <= CAVITATION_TOLERANCE;
            });
            if (!admissible) return;

            links.forEach((link) => {
                const nextFlowLps = projected.get(link);
                if (Math.abs(nextFlowLps - flows[link.index]) <= FLAT_PROJECTION_MIN_CHANGE_LPS) return;
                flows[link.index] = nextFlowLps;
                changedLinks += 1;
            });
        });
        return changedLinks;
    }

    // Plano pela estrutura do modelo (e não pela derivada local, que em Q = 0 confunde uma válvula aberta
    // com um ramo sem perda e não enxerga a bomba de ΔP fixo parada na borda do fluxo reverso).
    isStructurallyFlatLink(link) {
        if (!link.open || link.vaporFloorFlowImposed) return false;
        if (link.kind === 'tank-passthrough') return true;
        if (link.kind === 'connection') {
            return link.inertanceBarPerLpsPerS === 0
                && link.sourceLossCoeff === 0
                && link.targetLossCoeff === 0
                && !(finiteNumber(link.connection?.perdaLocalK, 0) > 0)
                && this.connectionLossBar(link, 1) === 0;
        }
        if (link.kind === 'hx' || link.kind === 'valve') return link.lossCoeff === 0;
        if (link.kind === 'pump') return link.component.usaDeltaPFixo?.() === true;
        return false;
    }

    groupLinksByComponent(links) {
        const parent = new Map();
        const find = (id) => {
            let root = id;
            while (parent.get(root) !== root) root = parent.get(root);
            parent.set(id, root);
            return root;
        };
        links.forEach((link) => {
            [link.from, link.to].forEach((id) => {
                if (!parent.has(id)) parent.set(id, id);
            });
            parent.set(find(link.from), find(link.to));
        });
        const groups = new Map();
        links.forEach((link) => {
            const root = find(link.from);
            if (!groups.has(root)) groups.set(root, []);
            groups.get(root).push(link);
        });
        return [...groups.values()];
    }

    // min ½ΣQ² com B·Q = saldo do Newton e Q ≥ 0, por conjunto ativo primal. O ponto de partida é a vazão do
    // Newton com o ruído negativo (dentro da tolerância de status) zerado, e o saldo é calculado já com ele,
    // para que o ponto seja exatamente factível. O conjunto ativo começa vazio: prender de saída os ramos em
    // zero partia o subgrafo (paralelo com nó intermediário) e o ótimo nunca era alcançado. Devolve Map ou null.
    solveMinimumNormWithNonNegativity(links, nodeIds, flows) {
        const tolerance = STATUS_FLOW_TOLERANCE_LPS;
        const balance = new Map(nodeIds.map((id) => [id, 0]));
        const current = new Map();
        for (const link of links) {
            const flowLps = flows[link.index];
            if (!(flowLps >= -tolerance)) return null;
            const safeFlowLps = Math.max(0, flowLps);
            current.set(link, safeFlowLps);
            balance.set(link.from, balance.get(link.from) + safeFlowLps);
            balance.set(link.to, balance.get(link.to) - safeFlowLps);
        }

        const working = new Set();
        const maxIterations = 4 * links.length + 4;
        for (let iteration = 0; iteration < maxIterations; iteration += 1) {
            const free = links.filter((link) => !working.has(link));
            const result = this.minimumNormFlows(free, balance);
            if (!result) return null;
            const { flows: target, potentials, componentOf } = result;

            // Passo até o alvo, parando no primeiro ramo livre que zeraria.
            let step = 1;
            let blocking = null;
            free.forEach((link) => {
                const from = current.get(link);
                const to = target.get(link);
                if (to >= -1e-12) return;
                const ratio = from <= 0 ? 0 : from / (from - to);
                if (ratio < step) {
                    step = ratio;
                    blocking = link;
                }
            });
            free.forEach((link) => {
                const next = current.get(link) + (step * (target.get(link) - current.get(link)));
                current.set(link, Math.max(0, next));
            });
            if (blocking) {
                current.set(blocking, 0);
                working.add(blocking);
                continue;
            }

            // Ótimo do subproblema. Um ramo preso com multiplicador μ = φ_para − φ_de < 0 reduziria a norma se
            // carregasse vazão; dentro de um componente o φ é único e solta-se o pior.
            let release = null;
            let worstMultiplier = -tolerance;
            working.forEach((link) => {
                if (componentOf.get(link.from) !== componentOf.get(link.to)) return;
                const multiplier = potentials.get(link.to) - potentials.get(link.from);
                if (multiplier < worstMultiplier) {
                    worstMultiplier = multiplier;
                    release = link;
                }
            });
            if (release) {
                working.delete(release);
                continue;
            }

            // Entre componentes o nível de φ é livre (α por componente). Os ramos presos que cruzam componentes
            // pedem α_de − α_para ≤ φ_para − φ_de: sistema de diferenças, viável se não houver ciclo negativo
            // (Bellman-Ford). Com ciclo negativo, os ramos do ciclo ficam em série entre componentes e
            // carregar vazão por todos reduz a norma: soltam-se juntos.
            const cycle = this.findNegativeCrossComponentCycle(working, potentials, componentOf, tolerance);
            if (cycle) {
                cycle.forEach((link) => working.delete(link));
                continue;
            }

            links.forEach((link) => {
                if (Math.abs(current.get(link)) < 1e-12) current.set(link, 0);
            });
            return current;
        }
        return null;
    }

    // Ciclo de peso negativo no grafo dos componentes com uma aresta C(para) → C(de) de peso φ_para − φ_de
    // por ramo preso que cruza componentes. Devolve os ramos do ciclo, ou null.
    findNegativeCrossComponentCycle(working, potentials, componentOf, tolerance) {
        const edges = [];
        working.forEach((link) => {
            const fromComponent = componentOf.get(link.from);
            const toComponent = componentOf.get(link.to);
            if (fromComponent === toComponent) return;
            edges.push({ link, u: toComponent, v: fromComponent, weight: potentials.get(link.to) - potentials.get(link.from) });
        });
        if (edges.length === 0) return null;
        const vertices = [...new Set(edges.flatMap((edge) => [edge.u, edge.v]))];
        const distance = new Map(vertices.map((vertex) => [vertex, 0]));
        const predecessor = new Map();
        let relaxed = null;
        for (let pass = 0; pass < vertices.length; pass += 1) {
            relaxed = null;
            edges.forEach((edge) => {
                const candidate = distance.get(edge.u) + edge.weight;
                if (candidate < distance.get(edge.v) - tolerance) {
                    distance.set(edge.v, candidate);
                    predecessor.set(edge.v, edge);
                    relaxed = edge.v;
                }
            });
            if (relaxed === null) return null;
        }
        // Ainda relaxou na |V|-ésima passada: há ciclo negativo. Anda |V| vezes para cair dentro dele.
        let vertex = relaxed;
        for (let i = 0; i < vertices.length; i += 1) vertex = predecessor.get(vertex).u;
        const cycle = [];
        let cursor = vertex;
        do {
            const edge = predecessor.get(cursor);
            cycle.push(edge.link);
            cursor = edge.u;
        } while (cursor !== vertex && cycle.length <= edges.length);
        return cycle;
    }

    // Vazões de norma mínima nos ramos dados que reproduzem o saldo de cada nó: Q = φ_de − φ_para, com
    // L·φ = saldo em cada componente conexo (Laplaciano de peso unitário, um nó de referência com φ = 0).
    // null se o saldo não fecha (um nó ficou sem ramo, ou um componente não soma zero).
    minimumNormFlows(links, balance) {
        const tolerance = STATUS_FLOW_TOLERANCE_LPS;
        const parent = new Map();
        const find = (id) => {
            let root = id;
            while (parent.get(root) !== root) root = parent.get(root);
            parent.set(id, root);
            return root;
        };
        balance.forEach((_, id) => parent.set(id, id));
        links.forEach((link) => parent.set(find(link.from), find(link.to)));

        const components = new Map();
        const componentOf = new Map();
        balance.forEach((value, id) => {
            const root = find(id);
            componentOf.set(id, root);
            if (!components.has(root)) components.set(root, []);
            components.get(root).push(id);
        });

        const potentials = new Map();
        for (const nodeIds of components.values()) {
            const total = nodeIds.reduce((sum, id) => sum + balance.get(id), 0);
            if (Math.abs(total) > tolerance) return null;
            const size = nodeIds.length - 1;
            const indexById = new Map(nodeIds.map((id, index) => [id, index]));
            nodeIds.forEach((id) => potentials.set(id, 0));
            if (size === 0) continue;
            const matrix = new Float64Array(size * size);
            const rhs = new Float64Array(size);
            nodeIds.forEach((id, index) => {
                if (index < size) rhs[index] = balance.get(id);
            });
            links.forEach((link) => {
                const from = indexById.get(link.from);
                const to = indexById.get(link.to);
                if (from === undefined) return;
                if (from < size) {
                    matrix[(from * size) + from] += 1;
                    if (to < size) matrix[(from * size) + to] -= 1;
                }
                if (to < size) {
                    matrix[(to * size) + to] += 1;
                    if (from < size) matrix[(to * size) + from] -= 1;
                }
            });
            const solution = solveCholesky(matrix, rhs, size) || solveGaussian(matrix, rhs, size);
            if (!solution || !solution.every(Number.isFinite)) return null;
            nodeIds.forEach((id, index) => {
                if (index < size) potentials.set(id, solution[index]);
            });
        }

        return {
            flows: new Map(links.map((link) => [link, potentials.get(link.from) - potentials.get(link.to)])),
            potentials,
            componentOf
        };
    }

    // Existe caminho de ramos abertos (no sentido do fluxo) da fonte até o dreno?
    hasOpenPath(network, fromNodeId, toNodeId) {
        const visited = new Set([fromNodeId]);
        const queue = [fromNodeId];
        while (queue.length > 0) {
            const nodeId = queue.pop();
            if (nodeId === toNodeId) return true;
            network.links.forEach((link) => {
                if (!link.open || link.from !== nodeId || visited.has(link.to)) return;
                visited.add(link.to);
                queue.push(link.to);
            });
        }
        return false;
    }

    // Liga/desliga o dreno monitor de cada dreno qualificado.
    // Liga quando o teto da fonte fica ativo: a rede, com o dreno na pressão fixa, puxaria mais que a
    // vazão máxima. Em vez de soltar a pressão da fonte (e zerar a pressão de todos os pontos com o
    // dreno em 0), a fonte mantém sua pressão, a vazão vale o teto e a pressão do dreno é resultado.
    // Desliga quando essa pressão calculada cai abaixo da fixa (a rede passa a render menos que o teto)
    // ou quando não há caminho aberto da fonte ao dreno (a retirada imposta perderia massa).
    // A inércia dos canos vale nos dois modos: ligar e desligar têm de ver a mesma física. Zerá-la no
    // modo monitor fazia a decisão oscilar (o empurrão inercial de uma desaceleração liga o monitor e,
    // sem ele, a pressão calculada cai abaixo da fixa e desliga), estourando os passes de estado.
    // Retorna true se algum modo mudou.
    updateMonitorSinks(network, flows, nodeState) {
        let changed = false;
        network.nodes.forEach((node) => {
            if (node.monitorSourceNodeId == null) return;
            const state = nodeState.get(node.id);
            const connected = this.hasOpenPath(network, node.monitorSourceNodeId, node.id);
            if (!state.monitoring) {
                if (!connected) return;
                const outflowLps = network.links
                    .filter((link) => link.open && link.from === node.monitorSourceNodeId)
                    .reduce((sum, link) => sum + Math.max(0, flows[link.index]), 0);
                if (!(outflowLps > node.monitorFlowLps + STATUS_FLOW_TOLERANCE_LPS)) return;
                state.monitoring = true;
                state.fixed = false;
                state.injectionLps = -node.monitorFlowLps;
                changed = true;
            } else if (!connected || state.pressureBar < node.fixedPressureBar - STATUS_PRESSURE_TOLERANCE_BAR) {
                state.monitoring = false;
                state.fixed = true;
                state.pressureBar = node.fixedPressureBar;
                state.injectionLps = 0;
                changed = true;
            }
        });
        return changed;
    }

    // Vaso fechado: em vez de pressões fixas no início do passo, os bocais se ligam a um nó de gás cuja
    // pressão é a de Boyle no FIM do passo, P_gás(V₀ + Q_líquido·Δt) (Euler implícito). Assim o colchão
    // endurece dentro do próprio passo e a vazão para no equilíbrio, sem ultrapassá-lo. Os limites de
    // inventário (gás no piso, líquido no bocal de saída) são tetos de vazão desse ramo (updateStatuses).
    addClosedTankCushion(tank, fluid, inputNode, outputNode, options) {
        const { addNode, addLink, dt, usarAlturaRelativa, inletPressureBar, outletPressureBar } = options;
        const gasPressureBar = tank.getPressaoGasBar(fluid);
        const gasNode = addNode(`${tank.id}:gas`, tank, 'gas');
        // PSV ideal: acima do set o nó de gás vira pressão fixa (updateStatuses); o que ele absorve é o alívio.
        gasNode.reliefPressureBar = tank.getPressaoAlivioEfetivaBar?.() ?? null;
        const referenceNode = addNode(`${tank.id}:gas-ref`, tank, 'gas-ref');
        referenceNode.fixedPressureBar = gasPressureBar;

        const baseLink = (id, from, to) => ({
            id: `${id}:${tank.id}`,
            component: tank,
            from,
            to,
            fluid,
            tankInternal: true,
            bidirectional: true,
            previousFlowLps: 0,
            forcedClosed: false,
            open: true
        });
        // P_bocal − P_gás = coluna de líquido no bocal (entrada: bocal → gás; saída: gás → bocal).
        const inletLink = addLink({ ...baseLink('tank-in', inputNode.id, gasNode.id), kind: 'tank-offset', offsetBar: inletPressureBar - gasPressureBar });
        addLink({
            ...baseLink('tank-out', gasNode.id, outputNode.id),
            kind: 'tank-offset',
            offsetBar: gasPressureBar - outletPressureBar,
            // Teto de saída (como no tanque aberto): o disponível acima do bocal mais o que entra.
            inletLink,
            availableVolumeL: tank.getVolumeDisponivelSaidaL?.(usarAlturaRelativa) ?? Math.max(0, tank.volumeAtual)
        });

        const volumeL = Math.max(0, finiteNumber(tank.volumeAtual, 0));
        const maxVolumeL = tank.getVolumeMaximoLiquidoL?.() ?? tank.capacidadeMaxima;
        const minVolumeL = tank.getVolumeMinimoSaidaL?.(usarAlturaRelativa) ?? 0;
        // Limites relativos ao volume atual: o vaso não é forçado a sair de onde já está.
        const highVolumeL = Math.max(maxVolumeL, volumeL);
        addLink({
            ...baseLink('tank-gas', gasNode.id, referenceNode.id),
            kind: 'tank-gas',
            dt,
            volumeL,
            highVolumeL,
            maxVolumeL,
            lowVolumeL: Math.min(minVolumeL, volumeL),
            maxNetInflowLps: (highVolumeL - volumeL) / dt,
            basePressureBar: gasPressureBar
        });
    }

    // Subida P_gás(fim do passo) − P_gás(início) para a vazão líquida que entra no vaso. Fora da faixa
    // de volume, a curva segue pela tangente da borda (sempre crescente): um patamar plano faria o Newton
    // saltar entre os dois lados da borda sem convergir. O limite em si é o teto de vazão do ramo.
    tankGasPressureRiseBar(link, netInflowLps) {
        const tank = link.component;
        const capacityL = Math.max(EPSILON_FLOW, finiteNumber(tank.capacidadeMaxima, 0));
        const gasAt = (volumeL) => tank.getPressaoGasParaNivelBar(link.fluid, volumeL / capacityL);
        const endVolumeL = link.volumeL + (netInflowLps * link.dt);
        const edgeVolumeL = Math.min(link.highVolumeL, Math.max(link.lowVolumeL, endVolumeL));
        const edgePressureBar = gasAt(edgeVolumeL);
        if (edgeVolumeL === endVolumeL) return edgePressureBar - link.basePressureBar;

        // A tangente é medida dentro da faixa física: acima de maxVolumeL a curva já está no piso do gás.
        const stepL = Math.max(1e-3, capacityL * 1e-6);
        const slopeVolumeL = Math.min(edgeVolumeL, link.maxVolumeL);
        const insideVolumeL = endVolumeL > edgeVolumeL ? slopeVolumeL - stepL : slopeVolumeL + stepL;
        const slopeBarPerL = Math.max(
            MIN_TANK_GAS_SLOPE_BAR_PER_L,
            Math.abs(gasAt(slopeVolumeL) - gasAt(insideVolumeL)) / stepL
        );
        return edgePressureBar + (slopeBarPerL * (endVolumeL - edgeVolumeL)) - link.basePressureBar;
    }

    // Garante que as vazões anteriores (usadas no termo de inércia dQ/dt) respeitem a continuidade
    // através de equipamentos passantes sem volume acumulado, evitando picos artificiais de golpe de
    // aríete quando um snapshot legado ou uma edição de topologia traz vazões em série incompatíveis.
    reconcilePreviousFlows(links, nodes = new Map()) {
        const hasCavity = (nodeId) => (nodes.get(nodeId)?.cavityVolumeL || 0) > 0;
        const internalLinks = links.filter((link) => link.kind !== 'connection' && !link.tankInternal);
        if (internalLinks.length === 0) return;

        const scalePreviousFlows = (group, targetSum) => {
            const currentSum = group.reduce((sum, link) => sum + link.previousFlowLps, 0);
            if (currentSum <= targetSum + EPSILON_FLOW) return false;
            const scale = currentSum > EPSILON_FLOW ? targetSum / currentSum : 0;
            group.forEach((link) => {
                link.previousFlowLps *= scale;
            });
            return true;
        };

        for (let pass = 0; pass < internalLinks.length; pass += 1) {
            let changed = false;
            internalLinks.forEach((internalLink) => {
                const incoming = links.filter((link) => link.kind === 'connection' && link.open && link.to === internalLink.from);
                const outgoing = links.filter((link) => link.kind === 'connection' && link.open && link.from === internalLink.to);
                if (incoming.length === 0 && outgoing.length === 0) return;

                if (!internalLink.open) {
                    if (scalePreviousFlows(incoming, 0)) changed = true;
                    if (scalePreviousFlows(outgoing, 0)) changed = true;
                    return;
                }

                if (incoming.length === 0 || outgoing.length === 0) return;
                if (hasCavity(internalLink.from) || hasCavity(internalLink.to)) return;
                const sumIn = incoming.reduce((sum, link) => sum + link.previousFlowLps, 0);
                const sumOut = outgoing.reduce((sum, link) => sum + link.previousFlowLps, 0);
                const consistentFlow = Math.min(sumIn, sumOut);
                if (scalePreviousFlows(incoming, consistentFlow)) changed = true;
                if (scalePreviousFlows(outgoing, consistentFlow)) changed = true;
            });
            if (!changed) break;
        }
    }

    assignCavityNodes(nodes, links) {
        const capacityL = new Map();
        const vaporGauge = new Map();
        links.forEach((link) => {
            if (link.tankInternal) return;
            const atm = finiteNumber(link.fluid?.pressaoAtmosfericaBar, DEFAULT_ATMOSPHERIC_PRESSURE_BAR);
            const vapor = Math.max(0, finiteNumber(link.fluid?.pressaoVaporBar, 0)) - atm;
            [link.from, link.to].forEach((nodeId) => {
                vaporGauge.set(nodeId, Math.max(vaporGauge.get(nodeId) ?? -Infinity, vapor));
                if (link.kind === 'connection' && link.inertanceBarPerLpsPerS > 0) {
                    const lengthM = Math.max(0, finiteNumber(link.geometry?.lengthM, 0));
                    capacityL.set(nodeId, (capacityL.get(nodeId) || 0) + (link.pipeAreaM2 * lengthM * 1000 * CAVITY_MAX_PIPE_VOLUME_FRACTION));
                }
            });
        });
        nodes.forEach((node) => {
            // Tanque com nível (aberto ou colchão de gás) tem fronteira própria. O vaso passante (padrão)
            // não: os bocais são nós livres e, sem cavidade, um golpe de aríete a jusante dele descia
            // abaixo do vácuo absoluto (−17 bar num fechamento 100% → 10% com 50 m de cano).
            const tankWithLevel = node.component instanceof TanqueLogico
                && !node.component.isPassante?.(this.context.usarTanqueReal);
            const eligible = node.fixedPressureBar === null && node.boundaryKind === null
                && !tankWithLevel && (capacityL.get(node.id) || 0) > 0;
            node.cavityCapacityL = eligible ? capacityL.get(node.id) : 0;
            node.vaporGaugeBar = vaporGauge.get(node.id) ?? -DEFAULT_ATMOSPHERIC_PRESSURE_BAR;
            node.cavityVolumeL = eligible ? Math.min(node.cavityCapacityL, this.cavityVolumesL.get(node.id) || 0) : 0;
        });
    }

    isInertiaDrivenSeparation(network, node, flows, pressureBar) {
        let pullBar = 0;
        network.links.forEach((link) => {
            if (link.kind !== 'connection' || !link.open || !(link.inertiaCoeff > 0)) return;
            const accelerationBar = link.inertiaCoeff * (flows[link.index] - link.previousFlowLps);
            if (link.from === node.id) pullBar += Math.max(0, -accelerationBar);
            if (link.to === node.id) pullBar += Math.max(0, accelerationBar);
        });
        return pressureBar + pullBar >= node.vaporGaugeBar;
    }

    updateColumnSeparation(network, flows, pressures, nodeState) {
        const dt = network.dt;
        if (!(dt > 0)) return false;
        let changed = false;
        network.nodes.forEach((node) => {
            if (!(node.cavityCapacityL > 0)) return;
            const state = nodeState.get(node.id);
            if (state.cavity) {
                const growthLps = -this.nodeImbalanceLps(network, node.id, flows, state);
                const endVolumeL = node.cavityVolumeL + (growthLps * dt);
                if (endVolumeL < -STATUS_FLOW_TOLERANCE_LPS * dt) {
                    state.cavity = false;
                    state.fixed = false;
                    state.injectionLps = -node.cavityVolumeL / dt;
                    changed = true;
                } else if (endVolumeL > node.cavityCapacityL + (STATUS_FLOW_TOLERANCE_LPS * dt)) {
                    state.cavity = false;
                    state.fixed = false;
                    state.cavitySaturated = true;
                    state.injectionLps = (node.cavityCapacityL - node.cavityVolumeL) / dt;
                    changed = true;
                }
                return;
            }
            if (state.cavitySaturated) return;
            const pressureBar = pressures.get(node.id) ?? state.pressureBar;
            if (!(pressureBar < node.vaporGaugeBar - STATUS_PRESSURE_TOLERANCE_BAR)) return;
            if (!(node.cavityVolumeL > 0) && !this.isInertiaDrivenSeparation(network, node, flows, pressureBar)) return;
            state.cavity = true;
            state.fixed = true;
            state.pressureBar = node.vaporGaugeBar;
            state.injectionLps = 0;
            changed = true;
        });
        return changed;
    }

    updateCavityVolumes(network, solution) {
        const { flows, nodeState } = solution;
        const next = new Map();
        const tags = [];
        let totalL = 0;
        network.nodes.forEach((node) => {
            if (!(node.cavityCapacityL > 0)) return;
            const state = nodeState.get(node.id);
            if (!state.cavity && !(node.cavityVolumeL > 0)) return;
            let netInflowLps = 0;
            network.links.forEach((link) => {
                if (!link.open) return;
                if (link.to === node.id) netInflowLps += flows[link.index];
                if (link.from === node.id) netInflowLps -= flows[link.index];
            });
            const growthLps = -netInflowLps;
            const volumeL = Math.min(node.cavityCapacityL, Math.max(0, node.cavityVolumeL + (growthLps * network.dt)));
            const estado = node.component?.estadoHidraulico;
            if (estado) {
                if (!estado.cavidadePorPorta) estado.cavidadePorPorta = {};
                estado.cavidadePorPorta[node.port] = { volumeL, crescimentoLps: growthLps };
                network.links.forEach((link) => {
                    if (link.component !== node.component || link.kind === 'connection' || link.tankInternal) return;
                    const internalFlowLps = link.open ? Math.max(0, flows[link.index]) : 0;
                    if (link.kind === 'hx') {
                        if (!estado.vazaoInternaPorCorrente) estado.vazaoInternaPorCorrente = {};
                        estado.vazaoInternaPorCorrente[link.streamId] = internalFlowLps;
                    } else {
                        estado.vazaoInternaLps = internalFlowLps;
                    }
                });
            }
            if (!(volumeL > CAVITY_MIN_VOLUME_L)) return;
            next.set(node.id, volumeL);
            totalL += volumeL;
            const tag = node.component?.tag;
            if (tag && !tags.includes(tag)) tags.push(tag);
        });
        this.cavityVolumesL = next;
        if (tags.length > 0) {
            this.metrics.lastDiagnostics.push({
                code: 'global_column_separation',
                severity: 'info',
                componentTags: tags,
                cavityVolumeL: totalL,
                message: 'Separacao de coluna em ' + tags.join(', ') + ': cavidade de vapor de ' + totalL.toFixed(3) + ' L.'
            });
        }
    }

    // O sentido hidráulico de cada corrente do trocador vem das portas efetivamente ligadas: a porta que
    // recebe uma conexão de entrada é a admissão (em contracorrente, a Corrente 2 entra por out2).
    resolveHeatExchangerInletPort(exchanger, streamId) {
        const inPort = `in${streamId}`;
        const outPort = `out${streamId}`;
        const belongsToStream = (portId) => (streamId === 2 ? isStream2Port(portId) : !isStream2Port(portId));
        const incoming = this.context.getInputConnections(exchanger)
            .map((connection) => connection.targetEndpoint?.portId)
            .filter(belongsToStream);
        if (incoming.includes(outPort)) return outPort;
        if (incoming.includes(inPort)) return inPort;

        const outgoing = this.context.getOutputConnections(exchanger)
            .map((connection) => connection.sourceEndpoint?.portId)
            .filter(belongsToStream);
        if (outgoing.includes(inPort)) return outPort;
        return inPort;
    }

    resolveConnectionSourceNodeId(source, connection) {
        if (source instanceof TrocadorCalorLogico) {
            const portId = connection.sourceEndpoint?.portId;
            if (isStream2Port(portId)) return `${source.id}:${portId === 'in2' ? 'in2' : 'out2'}`;
            return `${source.id}:${portId === 'in1' ? 'in1' : 'out1'}`;
        }
        return outputNodeId(source);
    }

    resolveConnectionTargetNodeId(target, connection) {
        if (target instanceof TrocadorCalorLogico) {
            const portId = connection.targetEndpoint?.portId;
            if (isStream2Port(portId)) return `${target.id}:${portId === 'out2' ? 'out2' : 'in2'}`;
            return `${target.id}:${portId === 'out1' ? 'out1' : 'in1'}`;
        }
        return inputNodeId(target);
    }

    resolveConnectionFluid(connection, source) {
        const state = this.context.getConnectionState(connection);
        if (state?.fluid) return state.fluid;
        if (source instanceof FonteLogica) return source.fluidoEntrada || this.context.fluidoOperante;
        if (source instanceof TanqueLogico) return source.getFluidoSaidaAtual?.(this.context.fluidoOperante) || this.context.fluidoOperante;
        return this.context.getConnectionFluid(connection) || this.context.fluidoOperante;
    }

    createConnectionLink(connection, source, target, dt) {
        this.hydraulicModel.ensureConnectionProperties(connection);
        const geometry = this.context.getConnectionGeometry(connection);
        const fluid = this.resolveConnectionFluid(connection, source);
        const density = positiveNumber(fluid?.densidade, DEFAULT_FLUID_DENSITY_KG_M3);
        const pipeAreaM2 = positiveNumber(connection.areaM2, 1e-6);
        const lengthM = Math.max(0, finiteNumber(geometry?.lengthM, 0));

        // Bocais de tanque e dreno: K na velocidade do cano (DWSIM) ou do bocal (aba Avançado).
        let sourceLoss = { areaM2: pipeAreaM2, lossCoeff: 0 };
        if (source instanceof FonteLogica) sourceLoss.lossCoeff = Math.max(0, DEFAULT_ENTRY_LOSS);
        if (source instanceof TanqueLogico) {
            const cd = Math.max(0.15, finiteNumber(source.coeficienteSaida, 1));
            const kBocal = source.considerarPerdasBocais !== false ? 1 / (cd * cd) : 0;
            // 1/Cd² = 1 (energia cinética que segue no cano) + perda no bocal.
            sourceLoss = referenciaPerdaBocal(source, kBocal, pipeAreaM2, 'saida', { kEnergiaCinetica: kBocal > 0 ? 1 : 0 });
        }

        let targetLoss = { areaM2: pipeAreaM2, lossCoeff: 0 };
        if (target instanceof DrenoLogico) {
            targetLoss = referenciaPerdaBocal(target, finiteNumber(target.perdaEntradaK, 0), pipeAreaM2, 'entrada');
        }
        if (target instanceof TanqueLogico) {
            const kBocal = target.considerarPerdasBocais !== false ? TANK_INLET_EXIT_LOSS_K : 0;
            targetLoss = referenciaPerdaBocal(target, kBocal, pipeAreaM2, 'entrada');
        }

        const inertanceBarPerLpsPerS = (density * lengthM) / (pipeAreaM2 * 1e8);
        const idealBranch = lengthM === 0
            && sourceLoss.lossCoeff === 0
            && targetLoss.lossCoeff === 0
            && !(finiteNumber(connection.perdaLocalK, 0) > 0);
        const forcedClosed = (source instanceof TanqueLogico
            && source.temLiquidoDisponivelSaida?.(this.context.usarAlturaRelativa) === false)
            || (source instanceof FonteLogica && !(finiteNumber(source.vazaoMaxima, 0) > EPSILON_FLOW));

        return {
            id: `connection:${connection.id}`,
            kind: 'connection',
            connection,
            source,
            target,
            from: this.resolveConnectionSourceNodeId(source, connection),
            to: this.resolveConnectionTargetNodeId(target, connection),
            geometry,
            fluid,
            density,
            pipeAreaM2,
            sourceAreaM2: positiveNumber(sourceLoss.areaM2, pipeAreaM2),
            targetAreaM2: positiveNumber(targetLoss.areaM2, pipeAreaM2),
            sourceLossCoeff: sourceLoss.lossCoeff,
            targetLossCoeff: targetLoss.lossCoeff,
            staticHeadBar: pressureFromHeadBar(finiteNumber(geometry?.headGainM, 0), density),
            inertanceBarPerLpsPerS,
            inertiaCoeff: dt > 0 ? inertanceBarPerLpsPerS / dt : 0,
            idealBranch,
            previousFlowLps: Math.max(0, finiteNumber(connection.transientFlowLps, 0)),
            forcedClosed,
            open: !forcedClosed
        };
    }

    createTankPassthroughLink(tank, from, to) {
        return {
            id: `tank-passthrough:${tank.id}`,
            kind: 'tank-passthrough',
            component: tank,
            from,
            to,
            // Para o aviso de pressão de vapor (Pvap e Patm do fluido que passa).
            fluid: tank.getFluidoSaidaAtual?.(this.context.fluidoOperante) || this.context.fluidoOperante,
            previousFlowLps: Math.max(0, finiteNumber(this.previousComponentLinkFlows.get(`tank-passthrough:${tank.id}`), 0)),
            forcedClosed: false,
            open: true
        };
    }

    createValveLink(valve, from, to) {
        const parametros = valve.getParametrosHidraulicos();
        const fluid = this.context.getComponentFluid(valve) || this.context.fluidoOperante;
        const forcedClosed = parametros.opening <= 0;
        return {
            id: `valve:${valve.id}`,
            kind: 'valve',
            component: valve,
            from,
            to,
            fluid,
            density: positiveNumber(fluid?.densidade, DEFAULT_FLUID_DENSITY_KG_M3),
            areaM2: positiveNumber(parametros.hydraulicAreaM2, 1e-6),
            lossCoeff: Math.max(0, finiteNumber(parametros.localLossCoeff, 0)),
            previousFlowLps: this.previousComponentLinkFlows.get(`valve:${valve.id}`) || 0,
            forcedClosed,
            open: !forcedClosed
        };
    }

    createHeatExchangerLink(exchanger, streamId, from, to) {
        const parametros = exchanger.getParametrosHidraulicos(streamId);
        const fluid = exchanger.getFluidoEntradaMisturadoPorPorta?.(streamId === 2 ? 'in2' : 'in1', null)
            || this.context.getComponentFluid(exchanger)
            || this.context.fluidoOperante;
        const id = `hx:${exchanger.id}:${streamId}`;
        return {
            id,
            kind: 'hx',
            component: exchanger,
            streamId,
            from,
            to,
            fluid,
            density: positiveNumber(fluid?.densidade, DEFAULT_FLUID_DENSITY_KG_M3),
            areaM2: positiveNumber(parametros.hydraulicAreaM2, 1e-6),
            lossCoeff: Math.max(0, finiteNumber(parametros.localLossCoeff, 0)),
            previousFlowLps: this.previousComponentLinkFlows.get(id) || 0,
            forcedClosed: false,
            open: true
        };
    }

    createPumpLink(pump, from, to) {
        const fluid = this.context.getComponentFluid(pump) || this.context.fluidoOperante;
        const drive = pump.getDriveAtual();
        const forcedClosed = !(drive > EPSILON_FLOW);
        return {
            id: `pump:${pump.id}`,
            kind: 'pump',
            component: pump,
            from,
            to,
            fluid,
            density: positiveNumber(fluid?.densidade, DEFAULT_FLUID_DENSITY_KG_M3),
            drive,
            areaM2: positiveNumber(pump.getAreaConexaoM2?.(), 1e-6),
            // Fator de cavitação é tratado como incógnita própria (ver solveCavitation), partindo do passo anterior.
            initialCavitationFactor: Math.min(1, Math.max(0, finiteNumber(pump.fatorCavitacaoAtual, 1))),
            cavitationFactor: Math.min(1, Math.max(0, finiteNumber(pump.fatorCavitacaoAtual, 1))),
            previousFlowLps: this.previousComponentLinkFlows.get(`pump:${pump.id}`) || 0,
            forcedClosed,
            open: !forcedClosed
        };
    }

    // ------------------------------------------------------------------
    // Equações dos ramos: P_from − P_to = Φ(Q)
    // ------------------------------------------------------------------

    connectionLossBar(link, flowLps) {
        const q = Math.abs(flowLps);
        if (!(q > 1e-12)) return 0;
        const hydraulics = this.context.getPipeHydraulics(
            link.connection,
            link.geometry,
            link.pipeAreaM2,
            q,
            link.fluid
        );
        const pipeCoeff = Math.max(0, finiteNumber(link.connection.perdaLocalK, 0)) + hydraulics.distributedLossCoeff;
        return (link.sourceLossCoeff * kineticPressureBar(q, link.sourceAreaM2, link.density))
            + (pipeCoeff * kineticPressureBar(q, link.pipeAreaM2, link.density))
            + (link.targetLossCoeff * kineticPressureBar(q, link.targetAreaM2, link.density));
    }

    // O v²/2g do NPSHa usa a velocidade do cano de sucção, que chega ao flange da bomba. Com mais de
    // um cano chegando, vale o de maior área (menor carga cinética: lado conservador); sem cano, o bocal.
    // Cano bloqueado (tanque vazio, fonte sem vazão) não alimenta a bomba e não entra.
    assignPumpSuctionAreas(links) {
        links.forEach((pumpLink) => {
            if (pumpLink.kind !== 'pump') return;
            const areas = links
                .filter((link) => link.kind === 'connection' && link.to === pumpLink.from && !link.forcedClosed)
                .map((link) => link.pipeAreaM2);
            pumpLink.suctionAreaM2 = areas.length > 0 ? Math.max(...areas) : pumpLink.areaM2;
        });
    }

    // NPSH disponível na sucção e o fator de cavitação que ele impõe à curva da bomba.
    // Padrão (como o DWSIM, Pump.vb): NPSHa = (P_abs,sucção − Pvap)/(ρ·g), só estático.
    // Com "NPSHa realista" (context.usarNpshaRealista) vale a definição do Hydraulic Institute: carga
    // total absoluta no bocal de sucção (estática + v²/2g) menos a carga da pressão de vapor.
    evaluatePumpSuction(link, flowLps, suctionPressureBar) {
        const pump = link.component;
        const q = Math.max(0, flowLps);
        const atmosphericBar = finiteNumber(link.fluid?.pressaoAtmosfericaBar, DEFAULT_ATMOSPHERIC_PRESSURE_BAR);
        const vaporBar = Math.max(0, finiteNumber(link.fluid?.pressaoVaporBar, 0));
        const velocityMps = lpsToM3s(q) / (link.suctionAreaM2 ?? link.areaM2);
        // A pressão estática não pode cair abaixo da pressão de vapor: abaixo dela o líquido vaporiza
        // na própria linha de sucção (separação de coluna) e não sobra NPSH algum, mesmo com carga cinética.
        const staticMarginBar = atmosphericBar + suctionPressureBar - vaporBar;
        const velocityHeadWeight = this.context.usarNpshaRealista === true
            ? Math.min(1, Math.max(0, staticMarginBar / NPSH_VELOCITY_HEAD_RAMP_BAR))
            : 0;
        const velocityHeadM = velocityHeadWeight * ((velocityMps * velocityMps) / (2 * GRAVITY));
        const npshAvailableM = staticMarginBar > 0
            ? ((staticMarginBar * BAR_TO_PA) / (link.density * GRAVITY)) + velocityHeadM
            : 0;
        const npshRequiredM = pump.getCurvaNpshRequeridoM(q, link.drive);
        return {
            npshAvailableM,
            velocityHeadM,
            npshRequiredM,
            cavitationFactor: pump.calcularFatorCavitacao(npshAvailableM, npshRequiredM)
        };
    }

    // Sem nenhum ramo aberto chegando à sucção, a bomba não tem líquido para bombear.
    pumpHasOpenSupply(network, pumpLink) {
        return network.links.some((link) => link.to === pumpLink.from
            && (link.open || (link.appliedCapLps != null && link.appliedCapLps > EPSILON_FLOW)));
    }

    pumpBoostBar(link, flowLps, cavitationFactor = link.cavitationFactor) {
        return link.component.getCargaEfetivaBar(Math.max(0, flowLps), link.drive, link.density, cavitationFactor);
    }

    evaluateLink(link, flowLps) {
        if (link.kind === 'connection') {
            return (Math.sign(flowLps) * this.connectionLossBar(link, flowLps))
                - link.staticHeadBar
                + (link.inertiaCoeff * (flowLps - link.previousFlowLps));
        }
        if (link.kind === 'pump') {
            // Abaixo de zero a curva é plana (derivada nula) e o Newton trataria a bomba como um curto;
            // a retenção da bomba resiste ao fluxo reverso (o ramo ainda fecha por status se Q < 0).
            if (flowLps < 0) return -this.pumpBoostBar(link, 0) + (PUMP_REVERSE_RESISTANCE_BAR_PER_LPS * flowLps);
            return -this.pumpBoostBar(link, flowLps);
        }
        if (link.kind === 'tank-offset') return link.offsetBar + (TANK_INTERNAL_RESISTANCE_BAR_PER_LPS * flowLps);
        // Passante sem queda (P2 = P1): o valor é nulo; o piso da derivada no Newton dá a condutância.
        if (link.kind === 'tank-passthrough') return 0;
        if (link.kind === 'tank-gas') return this.tankGasPressureRiseBar(link, flowLps);
        return Math.sign(flowLps) * link.lossCoeff * kineticPressureBar(Math.abs(flowLps), link.areaM2, link.density);
    }

    evaluateLinkWithDerivative(link, flowLps) {
        const value = this.evaluateLink(link, flowLps);
        const step = Math.max(1e-6, Math.abs(flowLps) * 1e-4);
        const derivative = (this.evaluateLink(link, flowLps + step)
            - this.evaluateLink(link, flowLps - step)) / (2 * step);
        return { value, derivative: Math.max(MIN_LINK_DERIVATIVE_BAR_PER_LPS, derivative) };
    }

    initialFlowGuess(link) {
        if (link.tankInternal) return 0;
        if (link.previousFlowLps > EPSILON_FLOW) return link.previousFlowLps;
        // Ramo interno do vaso passante: sem área própria; o Newton acerta a vazão pela continuidade.
        if (link.kind === 'tank-passthrough') return EPSILON_FLOW;
        if (link.kind === 'pump') {
            return Math.max(EPSILON_FLOW, 0.5 * link.component.vazaoNominal * link.drive);
        }
        const areaM2 = link.kind === 'connection' ? link.pipeAreaM2 : link.areaM2;
        return Math.max(EPSILON_FLOW, areaM2 * INITIAL_GUESS_VELOCITY_MPS * 1000);
    }

    // ------------------------------------------------------------------
    // Solução: gradiente global com estados ativos (retenção, tetos de vazão)
    // ------------------------------------------------------------------

    solveNetwork(network) {
        const flows = new Float64Array(network.links.length);
        network.links.forEach((link) => {
            flows[link.index] = link.open ? this.initialFlowGuess(link) : 0;
        });

        const nodeState = new Map();
        network.nodes.forEach((node) => {
            const pinned = node.cavityVolumeL > 0;
            nodeState.set(node.id, {
                fixed: node.fixedPressureBar !== null || pinned,
                pressureBar: pinned ? node.vaporGaugeBar : (node.fixedPressureBar ?? finiteNumber(this.previousNodePressures.get(node.id), 0)),
                injectionLps: 0,
                capped: false,
                cavity: pinned,
                cavitySaturated: false,
                vaporFloor: false
            });
        });
        // Vaso fechado já no limite (gás no piso): sem espaço, o colchão começa travado. Partir dele
        // aberto deixa o Newton, linearizado em canos quase parados, achar fluxo reverso e alternar a
        // bomba entre aberta e fechada. O teto solta se a rede puxar líquido do vaso.
        network.links.forEach((link) => {
            if (link.kind !== 'tank-gas' || link.maxNetInflowLps > STATUS_FLOW_TOLERANCE_LPS) return;
            link.appliedCapLps = link.maxNetInflowLps;
            link.open = false;
            flows[link.index] = 0;
            nodeState.get(link.from).injectionLps -= link.appliedCapLps;
            nodeState.get(link.to).injectionLps += link.appliedCapLps;
        });

        let pressures = new Map();
        let totalIterations = 0;
        let converged = false;
        let settled = false;
        let statusNotSettled = false;
        let passes = 0;

        const solvePass = () => {
            // Também a cada passe: um ramo que reabre (updateStatuses) volta com o chute padrão, e sem igualar
            // de novo o desvio dele em relação aos irmãos ideais seria conservado.
            this.equalizeIdealBranchGuesses(network.links, flows, nodeState);
            network.links.forEach((link) => {
                if (link.kind === 'pump') link.cavitationFactor = link.initialCavitationFactor;
            });
            const references = this.assignReferenceNodes(network, nodeState);
            let result = this.runNewton(network, flows, nodeState);
            totalIterations += result.iterations;
            result = this.resolvePumpCavitation(network, flows, nodeState, result);
            totalIterations += result.extraIterations || 0;
            pressures = result.pressures;
            converged = result.converged;
            references.forEach((nodeId) => {
                nodeState.get(nodeId).fixed = false;
            });
            passes += 1;
        };

        // Estados ativos já resolvidos (assinatura, cópia do estado e violação). Se o conjunto ativo repete
        // uma assinatura, a sequência é um ciclo e nunca assentará; se estoura os passes, idem. Nos dois
        // casos o último estado do ciclo pode ser absurdo (vazões fora do teto, massa aberta), então
        // resolve-se de novo o estado visitado de menor violação em vez do último.
        const visited = [];
        const seenSignatures = new Set();
        let cycleDetected = false;
        while (passes < MAX_STATUS_PASSES) {
            const signature = this.activeSetSignature(network, nodeState);
            if (seenSignatures.has(signature)) {
                cycleDetected = true;
                break;
            }
            seenSignatures.add(signature);
            const snapshot = this.snapshotActiveSet(network, nodeState);
            solvePass();
            visited.push({ snapshot, violation: this.activeSetViolation(network, flows, nodeState) });
            if (!this.updateStatuses(network, flows, pressures, nodeState)) {
                settled = true;
                break;
            }
        }
        if (!settled) {
            // O updateStatuses deixou vazões de partida (zero nos ramos fechados, chute nos abertos);
            // um último passe resolve a rede com o estado escolhido para devolver vazões e pressões
            // consistentes entre si (massa fechando em cada nó).
            const best = visited.reduce((winner, entry) => (
                !winner || this.compareViolations(entry.violation, winner.violation) < 0 ? entry : winner
            ), null);
            if (best) this.restoreActiveSet(network, nodeState, best.snapshot);
            solvePass();
            statusNotSettled = true;
            this.metrics.lastDiagnostics.push({
                code: 'global_status_not_settled',
                severity: 'warning',
                message: cycleDetected
                    ? 'Os estados ativos (retenções, tetos de vazão) entraram em ciclo; a rede foi resolvida com o estado de menor violação entre os visitados.'
                    : 'Os estados ativos (retenções, tetos de vazão) não se estabilizaram no limite de passes; a rede foi resolvida com o estado de menor violação entre os visitados.'
            });
        }

        this.metrics.lastIterations = totalIterations;
        this.metrics.lastStatusPasses = passes;
        this.metrics.lastError = this.calculateMassResidual(network, flows, nodeState);
        // maxIterationsHit é o contador que o InvariantChecker lê: tanto a falta de convergência do Newton
        // quanto o conjunto ativo que não assenta contam como uma chamada no limite (uma vez por chamada).
        if (statusNotSettled || !converged) this.metrics.maxIterationsHit += 1;
        if (converged) {
            this.metrics.convergedCount += 1;
        } else {
            this.metrics.lastDiagnostics.push({
                code: 'global_not_converged',
                severity: 'warning',
                message: 'O solver global atingiu o limite de iterações antes da tolerância final; a última estimativa foi mantida.'
            });
        }

        this.restoreVaporFloorFlows(network, flows, nodeState);
        return { flows, pressures, nodeState };
    }

    // Assinatura do conjunto ativo: estado (fixo, no teto, monitor, alívio) e injeção de cada nó e
    // abertura/teto aplicado de cada ramo. Dois passes com a mesma assinatura resolvem a mesma rede.
    activeSetSignature(network, nodeState) {
        const parts = [];
        network.nodes.forEach((node) => {
            const state = nodeState.get(node.id);
            parts.push(`${node.id}|${state.fixed ? 1 : 0}${state.capped ? 1 : 0}${state.monitoring ? 1 : 0}${state.relieving ? 1 : 0}${state.cavity ? 1 : 0}${state.cavitySaturated ? 1 : 0}${state.vaporFloor ? 1 : 0}|${state.injectionLps.toFixed(6)}`);
        });
        network.links.forEach((link) => {
            parts.push(`${link.index}|${link.open ? 1 : 0}|${link.appliedCapLps == null ? '-' : link.appliedCapLps.toFixed(6)}|${link.vaporFloorNodeId ?? '-'}`);
        });
        return parts.join(';');
    }

    snapshotActiveSet(network, nodeState) {
        return {
            nodes: new Map([...nodeState.entries()].map(([nodeId, state]) => [nodeId, { ...state }])),
            links: network.links.map((link) => ({ open: link.open, appliedCapLps: link.appliedCapLps, vaporFloorNodeId: link.vaporFloorNodeId }))
        };
    }

    restoreActiveSet(network, nodeState, snapshot) {
        snapshot.nodes.forEach((saved, nodeId) => Object.assign(nodeState.get(nodeId), saved));
        network.links.forEach((link, index) => {
            link.open = snapshot.links[index].open;
            link.appliedCapLps = snapshot.links[index].appliedCapLps;
            link.vaporFloorNodeId = snapshot.links[index].vaporFloorNodeId;
        });
    }

    // Violação de um estado já resolvido: { massLps, consistency }. massLps é o resíduo de massa (que inclui
    // o teto das fontes); consistency (bar ou L/s) desempata estados sem violação de massa: fronteira no
    // teto com pressão acima da nominal, ramo aberto com vazão reversa e ramo fechado que a pressão abriria.
    activeSetViolation(network, flows, nodeState) {
        let consistency = 0;
        nodeState.forEach((state, nodeId) => {
            const node = network.nodes.get(nodeId);
            if (state.capped && node.fixedPressureBar !== null) {
                consistency = Math.max(consistency, state.pressureBar - node.fixedPressureBar);
            }
        });
        network.links.forEach((link) => {
            if (link.forcedClosed || link.appliedCapLps != null) return;
            if (link.open) {
                if (!link.bidirectional) consistency = Math.max(consistency, -flows[link.index]);
                return;
            }
            let drivingBar = (nodeState.get(link.from)?.pressureBar ?? 0) - (nodeState.get(link.to)?.pressureBar ?? 0);
            if (link.kind === 'connection') drivingBar += link.staticHeadBar;
            if (link.kind === 'pump') drivingBar += this.pumpBoostBar(link, 0, 1);
            consistency = Math.max(consistency, drivingBar);
        });
        return { massLps: this.calculateMassResidual(network, flows, nodeState), consistency };
    }

    compareViolations(a, b) {
        if (Math.abs(a.massLps - b.massLps) > STATUS_FLOW_TOLERANCE_LPS) return a.massLps - b.massLps;
        return a.consistency - b.consistency;
    }

    // A carga da bomba depende do NPSH disponível, que depende da pressão de sucção resolvida pela rede.
    // Para cada bomba, o fator de cavitação c é a raiz de g(c) = f(c) − c, em que f(c) é o fator
    // implicado pela sucção quando a rede é resolvida com c. Como g é monótona (g(0) ≥ 0, g(1) ≤ 0),
    // um método de intervalo (regula falsi Illinois) converge sempre — ponto fixo simples oscilaria entre 0 e 1.
    resolvePumpCavitation(network, flows, nodeState, initialResult) {
        let result = initialResult;
        let extraIterations = 0;
        const pumps = network.links.filter((link) => link.kind === 'pump' && link.open);
        const targetFactor = (link, pressures) => (this.pumpHasOpenSupply(network, link)
            ? this.evaluatePumpSuction(link, flows[link.index], pressures.get(link.from) ?? 0).cavitationFactor
            : 0);

        // g(c) = f(c) − c avaliada resolvendo a rede com o fator c.
        const residualAt = (link, factor) => {
            link.cavitationFactor = factor;
            result = this.runNewton(network, flows, nodeState);
            extraIterations += result.iterations;
            return targetFactor(link, result.pressures) - factor;
        };

        for (let sweep = 0; sweep < 3; sweep += 1) {
            let adjusted = false;
            pumps.forEach((link) => {
                const startFactor = link.cavitationFactor;
                const startResidual = targetFactor(link, result.pressures) - startFactor;
                if (Math.abs(startResidual) <= CAVITATION_TOLERANCE) return;
                adjusted = true;

                // Intervalo inicial estreito em torno do passo anterior (a cavitação varia pouco entre passos);
                // se não isolar a raiz, usa [0, 1], onde g(0) ≥ 0 e g(1) ≤ 0 sempre.
                let low = startResidual > 0 ? startFactor : Math.max(0, startFactor - CAVITATION_LOCAL_BRACKET);
                let high = startResidual > 0 ? Math.min(1, startFactor + CAVITATION_LOCAL_BRACKET) : startFactor;
                let lowResidual = startResidual > 0 ? startResidual : residualAt(link, low);
                let highResidual = startResidual > 0 ? residualAt(link, high) : startResidual;
                if (lowResidual < 0) {
                    low = 0;
                    lowResidual = residualAt(link, 0);
                }
                if (highResidual > 0) {
                    high = 1;
                    highResidual = residualAt(link, 1);
                }

                // Regula falsi (Illinois): mantém o intervalo como a bisseção, mas converge bem mais rápido.
                let side = 0;
                let factor = (low + high) / 2;
                for (let step = 0; step < 30; step += 1) {
                    const span = lowResidual - highResidual;
                    factor = span > 0 ? low + ((lowResidual * (high - low)) / span) : (low + high) / 2;
                    const residual = residualAt(link, factor);
                    if (Math.abs(residual) <= CAVITATION_TOLERANCE || (high - low) <= CAVITATION_TOLERANCE) break;
                    if (residual > 0) {
                        low = factor;
                        lowResidual = residual;
                        if (side === 1) highResidual /= 2;
                        side = 1;
                    } else {
                        high = factor;
                        highResidual = residual;
                        if (side === -1) lowResidual /= 2;
                        side = -1;
                    }
                }
                if (link.cavitationFactor !== factor) residualAt(link, factor);
            });
            if (!adjusted) break;
        }

        return { ...result, extraIterations };
    }

    // Componentes conexos sem nenhuma pressão imposta (malhas fechadas isoladas) recebem uma
    // referência manométrica para que o sistema linear seja bem posto.
    assignReferenceNodes(network, nodeState) {
        const parent = new Map();
        const find = (id) => {
            let root = id;
            while (parent.get(root) !== root) root = parent.get(root);
            let current = id;
            while (parent.get(current) !== root) {
                const next = parent.get(current);
                parent.set(current, root);
                current = next;
            }
            return root;
        };
        network.nodes.forEach((node) => parent.set(node.id, node.id));
        network.links.forEach((link) => {
            if (!link.open || !parent.has(link.from) || !parent.has(link.to)) return;
            const rootA = find(link.from);
            const rootB = find(link.to);
            if (rootA !== rootB) parent.set(rootA, rootB);
        });

        const groups = new Map();
        network.nodes.forEach((node) => {
            const root = find(node.id);
            if (!groups.has(root)) groups.set(root, []);
            groups.get(root).push(node.id);
        });

        const references = [];
        groups.forEach((nodeIds) => {
            if (nodeIds.some((nodeId) => nodeState.get(nodeId).fixed)) return;
            const referenceId = nodeIds[0];
            const state = nodeState.get(referenceId);
            state.fixed = true;
            state.pressureBar = finiteNumber(this.previousNodePressures.get(referenceId), 0);
            references.push(referenceId);

            const hasOpenPump = network.links.some((link) =>
                link.open && link.kind === 'pump' && nodeIds.includes(link.from));
            if (hasOpenPump && !this.metrics.lastDiagnostics.some((d) => d.code === 'global_floating_reference')) {
                this.metrics.lastDiagnostics.push({
                    code: 'global_floating_reference',
                    severity: 'warning',
                    message: 'Malha fechada sem fonte, dreno ou tanque: as pressões são relativas a uma referência manométrica arbitrária.'
                });
            }
        });
        return references;
    }

    runNewton(network, flows, nodeState) {
        const unknownIds = [];
        const indexById = new Map();
        nodeState.forEach((state, nodeId) => {
            if (state.fixed) return;
            indexById.set(nodeId, unknownIds.length);
            unknownIds.push(nodeId);
        });
        const size = unknownIds.length;

        const pressures = new Map();
        nodeState.forEach((state, nodeId) => pressures.set(nodeId, state.pressureBar));

        let converged = false;
        let iterations = 0;
        const values = new Float64Array(network.links.length);
        const conductances = new Float64Array(network.links.length);

        for (; iterations < MAX_NEWTON_ITERATIONS; iterations += 1) {
            network.links.forEach((link) => {
                if (!link.open) return;
                const { value, derivative } = this.evaluateLinkWithDerivative(link, flows[link.index]);
                values[link.index] = value;
                conductances[link.index] = 1 / derivative;
            });

            if (size > 0) {
                const matrix = new Float64Array(size * size);
                const rhs = new Float64Array(size);
                network.links.forEach((link) => {
                    if (!link.open) return;
                    const conductance = conductances[link.index];
                    const base = flows[link.index] - (conductance * values[link.index]);
                    const fromIndex = indexById.get(link.from);
                    const toIndex = indexById.get(link.to);

                    if (fromIndex !== undefined) {
                        matrix[(fromIndex * size) + fromIndex] += conductance;
                        rhs[fromIndex] -= base;
                        if (toIndex !== undefined) matrix[(fromIndex * size) + toIndex] -= conductance;
                        else rhs[fromIndex] += conductance * pressures.get(link.to);
                    }
                    if (toIndex !== undefined) {
                        matrix[(toIndex * size) + toIndex] += conductance;
                        rhs[toIndex] += base;
                        if (fromIndex !== undefined) matrix[(toIndex * size) + fromIndex] -= conductance;
                        else rhs[toIndex] += conductance * pressures.get(link.from);
                    }
                });
                unknownIds.forEach((nodeId, index) => {
                    rhs[index] += nodeState.get(nodeId).injectionLps;
                    // Nó sem nenhum ramo aberto: fixa a pressão anterior para manter o sistema regular.
                    if (matrix[(index * size) + index] === 0) {
                        matrix[(index * size) + index] = 1;
                        rhs[index] = pressures.get(nodeId);
                    }
                });

                const solution = solveCholesky(matrix, rhs, size) || solveGaussian(matrix, rhs, size);
                if (!solution || !solution.every(Number.isFinite)) {
                    this.metrics.lastDiagnostics.push({
                        code: 'global_singular_matrix',
                        severity: 'warning',
                        message: 'O solver global encontrou uma matriz singular; a última estimativa foi mantida.'
                    });
                    break;
                }
                unknownIds.forEach((nodeId, index) => pressures.set(nodeId, solution[index]));
            }

            let maxChange = 0;
            let maxFlow = 0;
            network.links.forEach((link) => {
                if (!link.open) {
                    flows[link.index] = 0;
                    return;
                }
                const conductance = conductances[link.index];
                const base = flows[link.index] - (conductance * values[link.index]);
                const rawNextFlow = base + (conductance * (pressures.get(link.from) - pressures.get(link.to)));
                if (!Number.isFinite(rawNextFlow)) return;
                const nextFlow = Math.abs(rawNextFlow) < 1e-12 ? 0 : rawNextFlow;
                maxChange = Math.max(maxChange, Math.abs(nextFlow - flows[link.index]));
                maxFlow = Math.max(maxFlow, Math.abs(nextFlow));
                flows[link.index] = nextFlow;
            });

            if (maxChange <= FLOW_TOLERANCE_LPS + (RELATIVE_FLOW_TOLERANCE * maxFlow)) {
                converged = true;
                iterations += 1;
                break;
            }
        }

        unknownIds.forEach((nodeId) => {
            nodeState.get(nodeId).pressureBar = pressures.get(nodeId);
        });
        return { pressures, converged, iterations };
    }

    getEffectiveNodeFlowCapLps(network, node, flows) {
        if (node.flowCapLps === null) return null;
        if (node.boundaryKind !== 'tank-outlet' || !(network.dt > 0) || !Number.isFinite(node.flowCapLps)) {
            return node.flowCapLps;
        }
        const inletId = inputNodeId(node.component);
        const inflowLps = network.links
            .filter((link) => link.open && link.to === inletId)
            .reduce((sum, link) => sum + Math.max(0, flows[link.index]), 0);
        if (!(inflowLps > EPSILON_FLOW)) return node.flowCapLps;
        const availableAboveCushionL = Math.max(0, (node.availableVolumeL ?? 0) - TANK_OUTLET_CUSHION_L);
        return (availableAboveCushionL / network.dt) + inflowLps;
    }

    // Atualiza estados ativos; retorna true se algum estado mudou e a rede precisa ser resolvida de novo.
    updateStatuses(network, flows, pressures, nodeState) {
        let changed = false;
        // Ramos reabertos agora levam só um chute de vazão (initialFlowGuess), não uma solução: o teto da
        // fonte não pode ser avaliado com ele. Fazê-lo travava a fonte por um chute alto, e o conjunto ativo
        // passava a ciclar (fixo → reaberto → no teto → solto) sem nunca resolver a rede com o ramo aberto.
        const reopenedLinks = new Set();

        network.links.forEach((link) => {
            if (link.forcedClosed || link.appliedCapLps != null) return;
            const flow = flows[link.index];
            if (link.open) {
                if (!link.bidirectional && flow < -STATUS_FLOW_TOLERANCE_LPS) {
                    link.open = false;
                    flows[link.index] = 0;
                    changed = true;
                }
                return;
            }

            const fromPressure = pressures.get(link.from) ?? 0;
            const toPressure = pressures.get(link.to) ?? 0;
            let drivingBar = fromPressure - toPressure;
            if (link.kind === 'connection') drivingBar += link.staticHeadBar;
            if (link.kind === 'pump') drivingBar += this.pumpBoostBar(link, 0, 1);
            if (drivingBar > STATUS_PRESSURE_TOLERANCE_BAR) {
                link.open = true;
                flows[link.index] = this.initialFlowGuess(link);
                reopenedLinks.add(link);
                changed = true;
            }
        });

        if (this.updateMonitorSinks(network, flows, nodeState)) changed = true;

        network.nodes.forEach((node) => {
            // Fonte de um grupo com dreno monitor: o teto é aplicado no dreno (updateMonitorSinks), e a
            // fonte nunca solta a pressão.
            if (node.monitoredBySinkId != null) return;
            if (network.links.some((link) => reopenedLinks.has(link) && link.from === node.id)) return;
            const effectiveCapLps = this.getEffectiveNodeFlowCapLps(network, node, flows);
            if (effectiveCapLps === null) return;
            const state = nodeState.get(node.id);
            const outflow = network.links
                .filter((link) => link.open && link.from === node.id)
                .reduce((sum, link) => sum + Math.max(0, flows[link.index]), 0);

            if (!state.capped && outflow > effectiveCapLps + STATUS_FLOW_TOLERANCE_LPS) {
                // A fronteira não sustenta a pressão nominal com essa vazão: passa a impor a vazão máxima.
                state.capped = true;
                state.fixed = false;
                state.injectionLps = effectiveCapLps;
                changed = true;
            } else if (state.capped && state.pressureBar > node.fixedPressureBar + STATUS_PRESSURE_TOLERANCE_BAR) {
                state.capped = false;
                state.fixed = true;
                state.pressureBar = node.fixedPressureBar;
                state.injectionLps = 0;
                changed = true;
            } else if (state.capped && Math.abs(state.injectionLps - effectiveCapLps) > STATUS_FLOW_TOLERANCE_LPS) {
                state.injectionLps = effectiveCapLps;
                changed = true;
            }
        });

        if (this.updateTankCushionCaps(network, flows, pressures, nodeState)) changed = true;
        if (this.updateReliefValves(network, flows, pressures, nodeState)) changed = true;
        if (this.updateColumnSeparation(network, flows, pressures, nodeState)) changed = true;
        if (this.updateVaporFloors(network, flows, pressures, nodeState)) changed = true;
        if (this.releaseConflictingCaps(network, flows, nodeState)) changed = true;
        return changed;
    }

    // Piso de pressão de vapor (regime permanente): o líquido não aguenta tração, então um nó interno que
    // a solução monofásica levaria abaixo de P_vap por razão estática (sifão acima de ~10 m, sucção alta,
    // fluido quente) fica preso em P_vap, e a coluna se rompe ali. O lado de montante entrega o que
    // consegue até P_vap; os ramos de jusante escoam parcialmente cheios com essa mesma vazão (vazão
    // imposta, injeções iguais e opostas nas pontas, sem criar massa) e a queda que sobra é a do trecho
    // em queda livre. A separação puxada por inércia continua com a cavidade (updateColumnSeparation).
    // Solta quando o cano cheio, com P_vap na entrada, não daria conta da vazão (a pressão voltaria acima).
    updateVaporFloors(network, flows, pressures, nodeState) {
        let changed = false;
        const applyInjection = (link, flowLps) => {
            nodeState.get(link.from).injectionLps -= flowLps;
            nodeState.get(link.to).injectionLps += flowLps;
        };
        const boundariesByGroup = this.vaporFloorBoundaryGroups(network);
        network.nodes.forEach((node) => {
            if (!this.isVaporFloorEligible(node)) return;
            const state = nodeState.get(node.id);
            if (state.cavity || state.cavitySaturated || state.relieving || state.capped) return;
            const cappedLinks = network.links.filter((link) => link.vaporFloorNodeId === node.id && link.appliedCapLps != null);

            if (state.vaporFloor) {
                const link = cappedLinks[0];
                const release = !link || (node.vaporGaugeBar - (pressures.get(link.to) ?? 0))
                    < this.evaluateLink(link, link.appliedCapLps) - STATUS_PRESSURE_TOLERANCE_BAR;
                if (release) {
                    this.releaseVaporFloor(network, node.id, flows, nodeState);
                    changed = true;
                    return;
                }
                // Sai pelo ramo de jusante o que chega ao nó: ramos abertos e também ramos de vazão imposta
                // de montante (outro piso em cascata, teto de vaso), que entram como injeção no nó.
                const inflowLps = Math.max(0, this.nodeImbalanceLps(network, node.id, flows, state) + link.appliedCapLps);
                if (Math.abs(inflowLps - link.appliedCapLps) <= STATUS_FLOW_TOLERANCE_LPS) return;
                applyInjection(link, inflowLps - link.appliedCapLps);
                link.appliedCapLps = inflowLps;
                changed = true;
                return;
            }

            if (state.fixed) return;
            const pressureBar = pressures.get(node.id) ?? state.pressureBar;
            if (!(pressureBar < node.vaporGaugeBar - STATUS_PRESSURE_TOLERANCE_BAR)) return;
            // Ruptura mecânica, não ebulição: alguma fronteira do mesmo grupo conectado, com o mesmo líquido
            // (P_vap igual ou maior, ou seja, sem aquecimento no caminho), tem pressão acima da P_vap do nó.
            // Senão o líquido chega ao nó acima da saturação (aquecido num trocador, fonte em vácuo): é flash
            // com escoamento bifásico, que segue monofásico com o aviso (pendência do flash completo).
            const mechanical = (boundariesByGroup.get(node.id) || []).some((boundary) =>
                boundary.pressureBar > node.vaporGaugeBar + STATUS_PRESSURE_TOLERANCE_BAR
                && boundary.vaporGaugeBar >= node.vaporGaugeBar - VAPOR_FLOOR_VAPOR_TOLERANCE_BAR);
            if (!mechanical) return;
            const outflowLinks = network.links.filter((link) => link.open && link.from === node.id && flows[link.index] > 0);
            // Um único ramo passivo de saída: numa bifurcação a divisão entre trechos em queda livre não tem
            // lei simples, e na sucção da bomba quem limita é o fator de cavitação.
            if (outflowLinks.length !== 1 || !VAPOR_FLOOR_LINK_KINDS.has(outflowLinks[0].kind)) return;
            if (network.links.some((link) => link.open && link.to === node.id && link.kind === 'pump')) return;
            // A jusante precisa de uma pressão fixa que receba a vazão imposta (dreno monitor ou vaso
            // travado não recebem: o teto seria solto e o conjunto ativo ciclaria) e não pode haver bomba.
            const downstream = this.inspectVaporFloorDownstream(network, outflowLinks[0].to, nodeState);
            if (downstream.pump || !downstream.fixedBoundary) return;
            outflowLinks.forEach((link) => {
                const capLps = flows[link.index];
                link.appliedCapLps = capLps;
                link.vaporFloorNodeId = node.id;
                link.open = false;
                flows[link.index] = 0;
                applyInjection(link, capLps);
            });
            state.vaporFloor = true;
            state.fixed = true;
            state.pressureBar = node.vaporGaugeBar;
            changed = true;
        });
        return changed;
    }

    releaseVaporFloor(network, nodeId, flows, nodeState) {
        network.links.forEach((link) => {
            if (link.vaporFloorNodeId !== nodeId) return;
            if (link.appliedCapLps != null) {
                nodeState.get(link.from).injectionLps += link.appliedCapLps;
                nodeState.get(link.to).injectionLps -= link.appliedCapLps;
                flows[link.index] = link.appliedCapLps;
                link.appliedCapLps = null;
                link.open = true;
            }
            link.vaporFloorNodeId = null;
        });
        const state = nodeState.get(nodeId);
        if (state) {
            state.vaporFloor = false;
            state.fixed = false;
        }
    }

    // Para cada nó, as fronteiras de pressão do mesmo grupo conectado (pela topologia, aberta ou não),
    // com a pressão e a P_vap do fluido nelas.
    vaporFloorBoundaryGroups(network) {
        const neighbors = new Map();
        const connect = (a, b) => {
            if (!neighbors.has(a)) neighbors.set(a, []);
            neighbors.get(a).push(b);
        };
        network.links.forEach((link) => {
            connect(link.from, link.to);
            connect(link.to, link.from);
        });
        const result = new Map();
        const visited = new Set();
        network.nodes.forEach((start) => {
            if (visited.has(start.id)) return;
            const group = [];
            const queue = [start.id];
            visited.add(start.id);
            while (queue.length > 0) {
                const nodeId = queue.pop();
                group.push(nodeId);
                (neighbors.get(nodeId) || []).forEach((nextId) => {
                    if (visited.has(nextId)) return;
                    visited.add(nextId);
                    queue.push(nextId);
                });
            }
            const boundaries = group
                .map((nodeId) => network.nodes.get(nodeId))
                .filter((node) => node && node.fixedPressureBar !== null)
                .map((node) => ({ pressureBar: node.fixedPressureBar, vaporGaugeBar: node.vaporGaugeBar }));
            group.forEach((nodeId) => result.set(nodeId, boundaries));
        });
        return result;
    }

    // Segue os ramos no sentido do escoamento a partir de startNodeId até nós de pressão fixa no estado
    // atual: { pump: há bomba no caminho, fixedBoundary: chega a alguma pressão fixa }.
    inspectVaporFloorDownstream(network, startNodeId, nodeState) {
        const visited = new Set([startNodeId]);
        const queue = [startNodeId];
        let fixedBoundary = false;
        while (queue.length > 0) {
            const nodeId = queue.pop();
            if (nodeState.get(nodeId)?.fixed) {
                fixedBoundary = true;
                continue;
            }
            for (const link of network.links) {
                if (link.from !== nodeId || link.forcedClosed) continue;
                if (link.kind === 'pump') return { pump: true, fixedBoundary };
                if (visited.has(link.to)) continue;
                visited.add(link.to);
                queue.push(link.to);
            }
        }
        return { pump: false, fixedBoundary };
    }

    // Nó interno da rede (sem pressão própria e sem nível de tanque), o mesmo critério da cavidade, mas
    // sem exigir cano com inércia: a separação estática não depende do comprimento do cano.
    isVaporFloorEligible(node) {
        const tankWithLevel = node.component instanceof TanqueLogico
            && !node.component.isPassante?.(this.context.usarTanqueReal);
        return node.fixedPressureBar === null && node.boundaryKind === null && !tankWithLevel
            && Number.isFinite(node.vaporGaugeBar);
    }

    // Depois de resolvida a rede, os ramos de jusante do piso de vapor mostram a vazão imposta.
    restoreVaporFloorFlows(network, flows, nodeState) {
        const tags = [];
        network.links.forEach((link) => {
            if (link.vaporFloorNodeId == null || link.appliedCapLps == null) return;
            if (!nodeState.get(link.vaporFloorNodeId)?.vaporFloor) return;
            flows[link.index] = link.appliedCapLps;
            link.open = true;
            link.vaporFloorFlowImposed = true;
            const tag = network.nodes.get(link.vaporFloorNodeId)?.component?.tag;
            if (tag && !tags.includes(tag)) tags.push(tag);
        });
        if (tags.length > 0) {
            this.metrics.lastDiagnostics.push({
                code: 'global_vapor_floor',
                severity: 'warning',
                componentTags: tags,
                message: `Pressão chegou à de vapor em ${tags.join(', ')}: a coluna se rompe ali e a vazão fica limitada pelo trecho de montante.`
            });
        }
    }

    // Vazão que um nó deixa de equilibrar (entra − sai + injeção). Num nó de pressão fixa é o que a
    // fronteira absorve; no gás de um vaso fechado com PSV aberta, é a vazão de alívio.
    nodeImbalanceLps(network, nodeId, flows, state) {
        let imbalance = state.injectionLps;
        network.links.forEach((link) => {
            if (!link.open) return;
            if (link.to === nodeId) imbalance += flows[link.index];
            if (link.from === nodeId) imbalance -= flows[link.index];
        });
        return imbalance;
    }

    // PSV ideal do vaso fechado (estado ativo, como o teto da fonte): quando o gás passaria do set, o nó
    // fica preso no set e o excedente sai como alívio; fecha quando o alívio ficaria negativo (a rede
    // passaria a tirar líquido do vaso, e a pressão cai abaixo do set).
    updateReliefValves(network, flows, pressures, nodeState) {
        let changed = false;
        network.nodes.forEach((node) => {
            if (node.reliefPressureBar === null || node.reliefPressureBar === undefined) return;
            const state = nodeState.get(node.id);
            if (!state.relieving) {
                if ((pressures.get(node.id) ?? state.pressureBar) > node.reliefPressureBar + STATUS_PRESSURE_TOLERANCE_BAR) {
                    state.relieving = true;
                    state.fixed = true;
                    state.pressureBar = node.reliefPressureBar;
                    changed = true;
                }
                return;
            }
            if (this.nodeImbalanceLps(network, node.id, flows, state) < -STATUS_FLOW_TOLERANCE_LPS) {
                state.relieving = false;
                state.fixed = false;
                changed = true;
            }
        });
        return changed;
    }

    // Num grupo de nós ligados sem nenhuma pressão fixa, as vazões impostas pelos tetos (fonte injetando
    // 50 L/s, vaso travado absorvendo 0) precisam fechar o balanço, senão não há solução. Se sobra entrada
    // imposta, soltam-se os tetos que impõem entrada no grupo (fontes, saída de um vaso a montante); se
    // sobra saída, os que impõem saída. Os soltos são reavaliados no passe seguinte. Grupos com alguma
    // pressão fixa não são mexidos, o que evita ping-pong entre ramos independentes.
    releaseConflictingCaps(network, flows, nodeState) {
        const hasCaps = network.links.some((link) => link.appliedCapLps != null)
            || [...nodeState.values()].some((state) => state.capped);
        if (!hasCaps) return false;
        const neighbors = new Map();
        const connect = (a, b) => {
            if (!neighbors.has(a)) neighbors.set(a, []);
            neighbors.get(a).push(b);
        };
        network.links.forEach((link) => {
            if (!link.open) return;
            connect(link.from, link.to);
            connect(link.to, link.from);
        });
        const visited = new Set();
        let changed = false;

        network.nodes.forEach((startNode) => {
            if (visited.has(startNode.id)) return;
            const group = new Set();
            const queue = [startNode.id];
            visited.add(startNode.id);
            while (queue.length > 0) {
                const nodeId = queue.pop();
                group.add(nodeId);
                (neighbors.get(nodeId) || []).forEach((nextId) => {
                    if (visited.has(nextId)) return;
                    visited.add(nextId);
                    queue.push(nextId);
                });
            }
            if ([...group].some((nodeId) => nodeState.get(nodeId).fixed)) return;

            // Tetos de nó só impõem entrada no grupo (fontes, saída de tanque aberto). Ramo no teto
            // impõe entrada no grupo da ponta "to" e saída no da ponta "from" (só se a outra ponta é de fora).
            const cappedNodeIds = [...group].filter((nodeId) => nodeState.get(nodeId).capped);
            const cappedLinks = network.links.filter((link) => link.appliedCapLps != null);
            const inflowLinks = cappedLinks.filter((link) =>
                group.has(link.to) && !group.has(link.from) && link.appliedCapLps > 0);
            const outflowLinks = cappedLinks.filter((link) =>
                group.has(link.from) && !group.has(link.to) && link.appliedCapLps > 0);
            const releaseNodes = (nodeIds) => nodeIds.forEach((nodeId) => {
                const state = nodeState.get(nodeId);
                state.capped = false;
                state.fixed = true;
                state.pressureBar = network.nodes.get(nodeId).fixedPressureBar;
                state.injectionLps = 0;
                changed = true;
            });
            const releaseLinks = (links) => links.forEach((link) => {
                if (link.vaporFloorNodeId != null) {
                    if (link.appliedCapLps != null) this.releaseVaporFloor(network, link.vaporFloorNodeId, flows, nodeState);
                    changed = true;
                    return;
                }
                nodeState.get(link.from).injectionLps += link.appliedCapLps;
                nodeState.get(link.to).injectionLps -= link.appliedCapLps;
                flows[link.index] = link.appliedCapLps;
                link.appliedCapLps = null;
                link.open = true;
                changed = true;
            });

            const imbalanceLps = [...group].reduce((sum, nodeId) => sum + nodeState.get(nodeId).injectionLps, 0);
            if (imbalanceLps > STATUS_FLOW_TOLERANCE_LPS) {
                releaseNodes(cappedNodeIds);
                releaseLinks(inflowLinks);
            } else if (imbalanceLps < -STATUS_FLOW_TOLERANCE_LPS) {
                releaseLinks(outflowLinks);
            } else if (cappedNodeIds.length > 0 || inflowLinks.length > 0) {
                // O balanço fecha, mas os tetos deixam o grupo sem referência de pressão (dois tetos
                // iguais, por exemplo): solta-se quem impõe entrada.
                releaseNodes(cappedNodeIds);
                releaseLinks(inflowLinks);
            } else {
                // Vaso travado que ficou isolado: sem quem empurre, o colchão volta à pressão do gás,
                // em vez de guardar a pressão da trava do passo anterior.
                releaseLinks(cappedLinks.filter((link) => link.kind === 'tank-gas' && group.has(link.from)));
            }
        });
        return changed;
    }

    // Teto de vazão dos ramos internos do vaso fechado: no colchão (gás no piso: só entra o que sai,
    // trava hidráulica) e no bocal de saída (líquido no bocal: sai no máximo o disponível mais o que
    // entra). Ramo no teto vira vazão imposta (injeções iguais e opostas nas pontas, sem criar nem perder
    // massa) e a pressão sai livre da rede. Solta quando a queda da rede ficaria abaixo da do teto.
    getTankLinkFlowCapLps(link, flows, dt) {
        if (link.kind === 'tank-gas') return link.maxNetInflowLps;
        if (link.kind !== 'tank-offset' || !link.inletLink) return null;
        const availableAboveCushionL = Math.max(0, link.availableVolumeL - TANK_OUTLET_CUSHION_L);
        return (availableAboveCushionL / dt) + Math.max(0, flows[link.inletLink.index]);
    }

    updateTankCushionCaps(network, flows, pressures, nodeState) {
        let changed = false;
        const applyInjection = (link, flowLps) => {
            nodeState.get(link.from).injectionLps -= flowLps;
            nodeState.get(link.to).injectionLps += flowLps;
        };
        network.links.forEach((link) => {
            if (!link.tankInternal || !(network.dt > 0)) return;
            const capLps = this.getTankLinkFlowCapLps(link, flows, network.dt);
            if (capLps === null) return;
            if (link.appliedCapLps == null) {
                if (!(flows[link.index] > capLps + STATUS_FLOW_TOLERANCE_LPS)) return;
                link.appliedCapLps = capLps;
                link.open = false;
                flows[link.index] = 0;
                applyInjection(link, capLps);
                changed = true;
                return;
            }
            const dropBar = (pressures.get(link.from) ?? 0) - (pressures.get(link.to) ?? 0);
            if (dropBar < this.evaluateLink(link, link.appliedCapLps) - STATUS_PRESSURE_TOLERANCE_BAR) {
                applyInjection(link, -link.appliedCapLps);
                flows[link.index] = link.appliedCapLps;
                link.appliedCapLps = null;
                link.open = true;
                changed = true;
            } else if (Math.abs(link.appliedCapLps - capLps) > STATUS_FLOW_TOLERANCE_LPS) {
                applyInjection(link, capLps - link.appliedCapLps);
                link.appliedCapLps = capLps;
                changed = true;
            }
        });
        return changed;
    }

    calculateMassResidual(network, flows, nodeState) {
        const balance = new Map();
        network.links.forEach((link) => {
            if (!link.open) return;
            const flow = flows[link.index];
            balance.set(link.from, (balance.get(link.from) || 0) - flow);
            balance.set(link.to, (balance.get(link.to) || 0) + flow);
        });
        let maxResidual = 0;
        nodeState.forEach((state, nodeId) => {
            if (state.fixed) return;
            maxResidual = Math.max(maxResidual, Math.abs((balance.get(nodeId) || 0) + state.injectionLps));
        });
        // Nós de pressão fixa absorvem o desbalanço e ficam fora do laço acima; para as fontes o que importa
        // é a vazão de saída não passar do teto (um estado ativo errado a deixava em 250 mil L/s sem aviso).
        network.nodes.forEach((node) => {
            if (node.boundaryKind !== 'source' || node.monitoredBySinkId != null || node.flowCapLps === null) return;
            const capLps = this.getEffectiveNodeFlowCapLps(network, node, flows);
            if (!Number.isFinite(capLps)) return;
            const outflowLps = network.links
                .filter((link) => link.open && link.from === node.id)
                .reduce((sum, link) => sum + Math.max(0, flows[link.index]), 0);
            maxResidual = Math.max(maxResidual, outflowLps - capLps);
        });
        return maxResidual;
    }

    // ------------------------------------------------------------------
    // Escrita dos resultados no contrato de estado consumido pela interface
    // ------------------------------------------------------------------

    getTargetBoundaryPressureBar(link, solution) {
        const { pressures, nodeState } = solution;
        if (link.target instanceof DrenoLogico && !nodeState.get(link.to)?.monitoring) {
            return finiteNumber(link.target.pressaoSaidaBar, 0);
        }
        return pressures.get(link.to) ?? 0;
    }

    writeConnectionStates(network, solution, dt) {
        const { flows, pressures } = solution;
        network.links.forEach((link) => {
            if (link.kind !== 'connection') return;
            const connection = link.connection;
            const state = this.context.getConnectionState(connection);
            const flowLps = link.open ? Math.max(0, flows[link.index]) : 0;
            const activeFlowLps = flowLps > EPSILON_FLOW ? flowLps : 0;
            const fromPressureBar = pressures.get(link.from) ?? 0;
            const toPressureBar = pressures.get(link.to) ?? 0;
            const hydraulics = this.context.getPipeHydraulics(
                connection,
                link.geometry,
                link.pipeAreaM2,
                activeFlowLps,
                link.fluid
            );
            const sourceLossBar = link.sourceLossCoeff * kineticPressureBar(activeFlowLps, link.sourceAreaM2, link.density);
            const targetLossBar = link.targetLossCoeff * kineticPressureBar(activeFlowLps, link.targetAreaM2, link.density);
            const distributedLossBar = hydraulics.distributedLossCoeff * kineticPressureBar(activeFlowLps, link.pipeAreaM2, link.density);
            const localLossBar = Math.max(0, finiteNumber(connection.perdaLocalK, 0))
                * kineticPressureBar(activeFlowLps, link.pipeAreaM2, link.density);
            const pipeInletPressureBar = fromPressureBar - sourceLossBar;
            const pipeOutletPressureBar = toPressureBar + targetLossBar;
            // Inclui a parcela inercial (aceleração do fluido); em regime permanente é só atrito e perdas locais.
            // Trecho a jusante do piso de vapor escoa parcialmente cheio, em queda livre na P_vap: a sobra de
            // carga não é perda por atrito (o perfil do cano não pode descer abaixo da P_vap).
            const pipePressureDropBar = activeFlowLps > 0 && !link.vaporFloorFlowImposed
                ? pipeInletPressureBar + link.staticHeadBar - pipeOutletPressureBar
                : 0;
            const lossSlope = activeFlowLps > 0
                ? (this.connectionLossBar(link, activeFlowLps * 1.001) - this.connectionLossBar(link, activeFlowLps * 0.999))
                    / (activeFlowLps * 0.002)
                : 0;

            // A memória de inércia (lida como previousFlowLps no passo seguinte) guarda a vazão SEM truncar
            // pelo EPSILON: com dt pequeno o incremento por passo fica abaixo dele e a vazão nunca partiria.
            connection.transientFlowLps = flowLps;
            connection.lastResolvedFlowLps = flowLps;
            connection._activeTick = activeFlowLps > 0;

            state.flowLps = activeFlowLps;
            state.targetFlowLps = activeFlowLps;
            state.pressureBar = activeFlowLps > 0 ? pipeOutletPressureBar : toPressureBar;
            state.outletPressureBar = toPressureBar;
            state.sourcePressureBar = fromPressureBar;
            state.backPressureBar = this.getTargetBoundaryPressureBar(link, solution);
            state.velocityMps = hydraulics.velocityMps;
            state.deltaPBar = activeFlowLps > 0 ? sourceLossBar + pipePressureDropBar : 0;
            state.pipeInletPressureBar = activeFlowLps > 0 ? pipeInletPressureBar : fromPressureBar;
            state.pipePressureDropBar = pipePressureDropBar;
            state.pipeOutletPressureBar = activeFlowLps > 0 ? pipeOutletPressureBar : toPressureBar;
            state.pipeDistributedLossBar = distributedLossBar;
            state.pipeLocalLossBar = localLossBar;
            state.totalLossBar = activeFlowLps > 0 ? sourceLossBar + pipePressureDropBar + targetLossBar : 0;
            state.targetLossBar = targetLossBar;
            state.lengthM = link.geometry.lengthM;
            state.straightLengthM = link.geometry.straightLengthM;
            state.headGainM = link.geometry.headGainM;
            // Constante de tempo física do trecho: inertância / (dΔP/dQ) no ponto de operação.
            state.responseTimeS = lossSlope > 0 ? link.inertanceBarPerLpsPerS / lossSlope : 0;
            state.reynolds = hydraulics.reynolds;
            state.frictionFactor = hydraulics.frictionFactor;
            state.relativeRoughness = hydraulics.relativeRoughness;
            state.regime = hydraulics.regime;
            state.fluid = state.fluid || link.fluid;
            state.fluidName = state.fluid?.nome || '';
        });
    }

    // Aquecimento da bomba como no DWSIM (Pump.vb, modo curvas: H2 = Hi + potência·eficiência/vazão mássica):
    // só a parte hidráulica vira entalpia, Δh = ΔP/ρ. A temperatura de saída T2 resolve h(T2) = h(T1) + ΔP/ρ
    // com a entalpia sensível do fluido (cp varia com T). Sem vazão ou sem ganho de pressão, nada muda.
    pumpOutletFluid(pumpLink, inletFluid, solution) {
        if (!inletFluid || !pumpLink?.open) return inletFluid;
        const flowLps = solution.flows[pumpLink.index];
        const deltaPBar = (solution.pressures.get(pumpLink.to) ?? 0) - (solution.pressures.get(pumpLink.from) ?? 0);
        if (!(flowLps > EPSILON_FLOW) || !(deltaPBar > 0)) return inletFluid;
        const density = positiveNumber(inletFluid.densidade, pumpLink.density);
        const deltaHJkg = (deltaPBar * BAR_TO_PA) / density;
        const inletTemperatureC = finiteNumber(inletFluid.temperatura, 25);
        const inletEnthalpyJkg = calculateSensibleEnthalpyJkg(inletFluid, inletTemperatureC);

        // Newton em h(T) = h1 + Δh (dh/dT = cp); converge em poucas iterações (ΔT é de décimos de kelvin).
        let outletTemperatureC = inletTemperatureC + (deltaHJkg / calculateSpecificHeatAtTemp(inletFluid, inletTemperatureC));
        for (let i = 0; i < 20; i += 1) {
            const residualJkg = calculateSensibleEnthalpyJkg(inletFluid, outletTemperatureC) - inletEnthalpyJkg - deltaHJkg;
            const correctionC = residualJkg / calculateSpecificHeatAtTemp(inletFluid, outletTemperatureC);
            outletTemperatureC -= correctionC;
            if (!Number.isFinite(correctionC) || Math.abs(correctionC) < 1e-9) break;
        }
        if (!Number.isFinite(outletTemperatureC)) return inletFluid;
        return cloneFluido(inletFluid, { temperatura: outletTemperatureC });
    }

    // Propaga fluido e temperatura em ordem topológica pelos ramos com escoamento, já com as vazões
    // resolvidas neste passo (mistura nos nós, conteúdo dos tanques, saída do trocador de calor, aquecimento
    // da bomba).
    propagateConnectionFluids(network, solution) {
        const connectionLinks = network.links.filter((link) => link.kind === 'connection');
        const flowingLinks = connectionLinks.filter((link) => this.context.getConnectionState(link.connection).flowLps > 0);
        const incomingByComponent = new Map();
        const outgoingByComponent = new Map();
        flowingLinks.forEach((link) => {
            if (!incomingByComponent.has(link.target.id)) incomingByComponent.set(link.target.id, []);
            if (!outgoingByComponent.has(link.source.id)) outgoingByComponent.set(link.source.id, []);
            incomingByComponent.get(link.target.id).push(link);
            outgoingByComponent.get(link.source.id).push(link);
        });

        const resolved = new Set();
        const pendingInputs = new Map();
        this.context.componentes.forEach((component) => {
            pendingInputs.set(component.id, (incomingByComponent.get(component.id) || []).length);
        });

        const mixIncoming = (component, filter = () => true) => {
            const contributions = (incomingByComponent.get(component.id) || [])
                .filter(filter)
                .map((link) => {
                    const state = this.context.getConnectionState(link.connection);
                    return { fluido: state.fluid || link.fluid, flowLps: state.flowLps };
                });
            if (contributions.length === 0) return null;
            return mixFluidos(contributions, contributions[0].fluido);
        };

        const assignOutlets = (component) => {
            const outgoing = outgoingByComponent.get(component.id) || [];
            if (outgoing.length === 0) return;

            let fluidForLink;
            if (component instanceof FonteLogica) {
                const fluid = component.fluidoEntrada || this.context.fluidoOperante;
                fluidForLink = () => fluid;
            } else if (component instanceof TanqueLogico && component.isPassante?.(this.context.usarTanqueReal)) {
                // Passante: sai a mistura do que entra neste passo (sem a defasagem do conteúdo).
                const fluid = mixIncoming(component)
                    || component.getFluidoSaidaAtual?.(this.context.fluidoOperante)
                    || this.context.fluidoOperante;
                fluidForLink = () => fluid;
            } else if (component instanceof TanqueLogico) {
                const fluid = component.getFluidoSaidaAtual?.(this.context.fluidoOperante) || this.context.fluidoOperante;
                fluidForLink = () => fluid;
            } else if (component instanceof TrocadorCalorLogico) {
                const isStream2Link = (link) => isStream2Port(link.connection.targetEndpoint?.portId);
                const inlet1 = mixIncoming(component, (link) => !isStream2Link(link))
                    || component.getFluidoEntradaMisturadoPorPorta?.('in1', null);
                const inlet2 = mixIncoming(component, isStream2Link)
                    || component.getFluidoEntradaMisturadoPorPorta?.('in2', null);
                const flow1 = (incomingByComponent.get(component.id) || [])
                    .filter((link) => !isStream2Link(link))
                    .reduce((sum, link) => sum + this.context.getConnectionState(link.connection).flowLps, 0);
                const flow2 = (incomingByComponent.get(component.id) || [])
                    .filter(isStream2Link)
                    .reduce((sum, link) => sum + this.context.getConnectionState(link.connection).flowLps, 0);
                const result = component.calcularTrocaTermicaGlobal(inlet1, flow1, inlet2, flow2);
                const outletTemperature = (streamId, targetC, inlet) => (
                    component.getTemperaturaSaidaEfetivaC?.(streamId, targetC, inlet?.temperatura) ?? targetC
                );
                const outlet1 = inlet1 ? cloneFluido(inlet1, { temperatura: outletTemperature(1, result.t1Out, inlet1) }) : null;
                const outlet2 = inlet2 ? cloneFluido(inlet2, { temperatura: outletTemperature(2, result.t2Out, inlet2) }) : null;
                fluidForLink = (link) => (isStream2Port(link.connection.sourceEndpoint?.portId) ? outlet2 : outlet1);
            } else if (component instanceof BombaLogica) {
                const inlet = mixIncoming(component)
                    || this.context.getComponentFluid(component)
                    || this.context.fluidoOperante;
                const pumpLink = network.links.find((link) => link.kind === 'pump' && link.component === component);
                const fluid = this.pumpOutletFluid(pumpLink, inlet, solution);
                fluidForLink = () => fluid;
            } else {
                const fluid = mixIncoming(component)
                    || this.context.getComponentFluid(component)
                    || this.context.fluidoOperante;
                fluidForLink = () => fluid;
            }

            outgoing.forEach((link) => {
                const state = this.context.getConnectionState(link.connection);
                const fluid = fluidForLink(link) || state.fluid || link.fluid;
                state.fluid = fluid;
                state.fluidName = fluid?.nome || '';
            });
        };

        const queue = this.context.componentes.filter((component) => pendingInputs.get(component.id) === 0);
        const processComponent = (component) => {
            if (resolved.has(component.id)) return;
            resolved.add(component.id);
            assignOutlets(component);
            (outgoingByComponent.get(component.id) || []).forEach((link) => {
                const remaining = (pendingInputs.get(link.target.id) || 0) - 1;
                pendingInputs.set(link.target.id, remaining);
                if (remaining === 0) queue.push(link.target);
            });
        };

        while (queue.length > 0) processComponent(queue.shift());
        // Componentes em ciclos usam o fluido do passo anterior nas entradas ainda não resolvidas.
        this.context.componentes.forEach((component) => processComponent(component));
    }

    storeNodePressuresOnComponents(network, solution) {
        network.nodes.forEach((node) => {
            const component = node.component;
            if (!component?.estadoHidraulico) return;
            const pressureBar = solution.pressures.get(node.id);
            if (!Number.isFinite(pressureBar)) return;
            const estado = component.estadoHidraulico;
            if (!estado.pressaoNoPorta) estado.pressaoNoPorta = {};
            estado.pressaoNoPorta[node.port] = pressureBar;
            if (node.boundaryKind === 'sink') component.pressaoMonitorada = solution.nodeState.get(node.id)?.monitoring === true;
            if (node.boundaryKind === 'tank-inlet') component.entradaMonitorada = solution.nodeState.get(node.id)?.monitoring === true;
        });

        network.links.forEach((link) => {
            if (link.kind !== 'hx') return;
            const estado = link.component.estadoHidraulico;
            if (!estado.pressaoNoEntradaPorCorrente) estado.pressaoNoEntradaPorCorrente = {};
            estado.pressaoNoEntradaPorCorrente[link.streamId] = solution.pressures.get(link.from);
        });
    }

    // Aquecimento do líquido pelas perdas da bomba (só diagnóstico; a temperatura do escoamento não muda):
    // ΔT = (P_eixo − P_hid) / (ṁ·cp). Com o líquido a T + ΔT, a pressão de vapor sobe e o NPSHa cai;
    // se o NPSHa frio basta e o aquecido não, a bomba está abaixo da vazão mínima térmica.
    // ΔT no shutoff é null (não finito: vazão zero), e a condição 'shutoff' só vale se a bomba consome
    // potência sem vazão (P0 > 0; com fração 0 ou ΔP fixo, como no DWSIM, P_eixo(0) = 0).
    evaluatePumpHeating(link, flowLps, suctionPressureBar, npshAvailableM, npshRequiredM, velocityHeadM = 0) {
        const pump = link.component;
        const drive = finiteNumber(link.drive, 0);
        const ok = { deltaTC: 0, npshHeatedM: npshAvailableM, condition: 'ok' };
        if (drive <= 0.01 || pump.sucaoSemLiquido) return ok;
        if (flowLps <= EPSILON_FLOW) {
            return pump.getPerdaBaixaVazaoKw(0, drive, link.density) > 0
                ? { deltaTC: null, npshHeatedM: 0, condition: 'shutoff' }
                : ok;
        }
        const fluid = link.fluid;
        const temperatureC = finiteNumber(fluid?.temperatura, 25);
        // Mesma carga efetiva do painel (reduzida pela cavitação), para ΔT bater com P_eixo − P_hid exibidos.
        const boostBar = pump.getCargaEfetivaBar(flowLps, drive, link.density, finiteNumber(link.cavitationFactor, 1));
        const lossesKw = Math.max(0, pump.getPotenciaEixoNoPontoKw(flowLps, boostBar, drive, link.density)
            - pump.getPotenciaHidraulicaKw(flowLps, boostBar));
        const cpJkgK = fluid ? calculateSpecificHeatAtTemp(fluid, temperatureC) : 4182;
        const massKgS = lpsToM3s(flowLps) * link.density;
        const deltaTC = (lossesKw * 1000) / Math.max(1e-9, massKgS * cpJkgK);
        if (!fluid) return { deltaTC, npshHeatedM: npshAvailableM, condition: 'ok' };
        const atmosphericBar = finiteNumber(fluid.pressaoAtmosfericaBar, DEFAULT_ATMOSPHERIC_PRESSURE_BAR);
        const heatedVaporBar = Math.max(0, finiteNumber(calculateVaporPressureAtTemp(fluid, temperatureC + deltaTC), 0));
        const marginBar = atmosphericBar + suctionPressureBar - heatedVaporBar;
        // Mesma convenção do NPSHa frio: a carga cinética só entra no modo realista (velocityHeadM = 0 no padrão).
        const npshHeatedM = marginBar > 0 ? ((marginBar * BAR_TO_PA) / (link.density * GRAVITY)) + velocityHeadM : 0;
        const condition = npshAvailableM >= npshRequiredM && npshHeatedM < npshRequiredM ? 'aquecimento' : 'ok';
        return { deltaTC, npshHeatedM, condition };
    }

    applyPumpMetrics(network, solution) {
        const beyondCurve = [];
        const shutoff = [];
        const lowFlowHeating = [];
        network.links.forEach((link) => {
            if (link.kind !== 'pump') return;
            const pump = link.component;
            const flowLps = link.open ? Math.max(0, solution.flows[link.index]) : 0;
            const suctionPressureBar = solution.pressures.get(link.from) ?? 0;
            pump.densidadeOperacaoKgM3 = link.density;
            if (link.forcedClosed) {
                // Bomba parada: sem vazão, o NPSHa é só a parcela estática da instalação.
                const parada = this.evaluatePumpSuction(link, 0, suctionPressureBar);
                pump.npshDisponivelM = this.pumpHasOpenSupply(network, link) ? parada.npshAvailableM : 0;
                pump.npshCargaVelocidadeM = 0;
                pump.fatorCavitacaoAtual = 1;
                pump.elevacaoTemperaturaPerdasC = 0;
                pump.npshDisponivelAquecidoM = pump.npshDisponivelM;
                pump.condicaoTermica = 'ok';
                return;
            }
            const suction = this.evaluatePumpSuction(link, flowLps, suctionPressureBar);
            const hasSupply = this.pumpHasOpenSupply(network, link);
            pump.npshDisponivelM = hasSupply ? suction.npshAvailableM : 0;
            pump.npshCargaVelocidadeM = hasSupply ? suction.velocityHeadM : 0;
            pump.npshRequeridoAtualM = suction.npshRequiredM;
            if (!hasSupply) pump.fatorCavitacaoAtual = 0;
            else pump.fatorCavitacaoAtual = link.open ? link.cavitationFactor : suction.cavitationFactor;
            pump.eficienciaAtual = pump.getEficienciaInstantanea(flowLps);
            const heating = hasSupply
                ? this.evaluatePumpHeating(link, flowLps, suctionPressureBar, pump.npshDisponivelM, suction.npshRequiredM, suction.velocityHeadM)
                : { deltaTC: 0, npshHeatedM: 0, condition: 'ok' };
            pump.elevacaoTemperaturaPerdasC = heating.deltaTC;
            pump.npshDisponivelAquecidoM = heating.npshHeatedM;
            pump.condicaoTermica = heating.condition;
            if (heating.condition === 'shutoff') shutoff.push(pump.tag || pump.id);
            if (heating.condition === 'aquecimento') lowFlowHeating.push(pump.tag || pump.id);
            if (flowLps > EPSILON_FLOW) pump.limparSucaoSemLiquido?.();
            if (pump.temLimiteDeVazaoNaCurva?.() !== false && flowLps > pump.getVazaoMaximaCurvaLps(link.drive) * (1 + PUMP_CURVE_RANGE_TOLERANCE)) beyondCurve.push(pump.tag || pump.id);
        });
        // O DWSIM interrompe o cálculo quando a vazão sai da faixa da curva; aqui a curva é estendida
        // (a bomba passa a dissipar) e o motivo é sinalizado.
        if (beyondCurve.length > 0) {
            this.metrics.lastDiagnostics.push({
                code: 'pump_beyond_curve',
                severity: 'warning',
                componentTags: beyondCurve,
                message: `Vazão acima do fim da curva em ${beyondCurve.join(', ')}: a bomba não soma carga, ela dissipa como uma resistência.`
            });
        }
        if (shutoff.length > 0) {
            this.metrics.lastDiagnostics.push({
                code: 'pump_shutoff',
                severity: 'warning',
                componentTags: shutoff,
                message: `Bomba ligada sem vazão em ${shutoff.join(', ')}: toda a potência no eixo aquece o líquido parado na carcaça.`
            });
        }
        if (lowFlowHeating.length > 0) {
            this.metrics.lastDiagnostics.push({
                code: 'pump_low_flow_heating',
                severity: 'warning',
                componentTags: lowFlowHeating,
                message: `Vazão abaixo da mínima térmica em ${lowFlowHeating.join(', ')}: o líquido aquecido pelas perdas já não teria NPSH.`
            });
        }
    }

    reportBlockedFloatingLoops(network, analysis) {
        (analysis?.floatingCyclicIslands || []).forEach((island) => {
            if (!island.hasActivePump) return;
            const componentIds = new Set(island.componentIds);
            const blocked = network.links.some((link) =>
                link.forcedClosed && link.kind !== 'connection' && componentIds.has(link.component?.id));
            if (!blocked) return;
            this.metrics.lastDiagnostics.push({
                code: 'floating_closed_loop_blocked',
                severity: 'info',
                componentIds: [...island.componentIds],
                message: 'Malha fechada bloqueada por válvula ou bomba parada: a vazão física é zero.'
            });
        });
    }

    // Pressão absoluta abaixo da pressão de vapor indica separação de coluna/cavitação: o modelo
    // monofásico deixa de valer naquele ponto, então o motivo é sinalizado em vez de omitido.
    reportVaporPressureViolations(network, solution) {
        const offending = [];
        network.links.forEach((link) => {
            if (!link.open || link.kind === 'pump') return;
            const pressureBar = solution.pressures.get(link.from);
            const atmosphericBar = finiteNumber(link.fluid?.pressaoAtmosfericaBar, DEFAULT_ATMOSPHERIC_PRESSURE_BAR);
            const vaporBar = Math.max(0, finiteNumber(link.fluid?.pressaoVaporBar, 0));
            if (Number.isFinite(pressureBar) && pressureBar + atmosphericBar < vaporBar - STATUS_PRESSURE_TOLERANCE_BAR) {
                const tag = link.source?.tag || link.component?.tag;
                if (tag && !offending.includes(tag)) offending.push(tag);
            }
        });
        if (offending.length > 0) {
            this.metrics.lastDiagnostics.push({
                code: 'global_below_vapor_pressure',
                severity: 'warning',
                componentTags: offending,
                message: `Pressão absoluta abaixo da pressão de vapor em ${offending.join(', ')}: haveria cavitação ou separação de coluna.`
            });
        }
    }
}

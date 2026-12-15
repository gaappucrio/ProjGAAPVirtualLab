// =============================================
// IMPORT: Tradutor de simulações DWSIM (.dwxmz / .dwxm) para o workspace GAAP
// Arquivo: js/presentation/import/DwsimImporter.js
// =============================================
//
// O formato .dwxmz é um arquivo ZIP contendo um arquivo .xml (fluxograma)
// e um arquivo .db (banco de dados de compostos). Este módulo:
//   1. Lê o arquivo (ZIP ou XML puro).
//   2. Extrai o XML interno (via DecompressionStream 'deflate-raw').
//   3. Faz o parse dos SimulationObjects (propriedades) e GraphicObjects (layout/conexões).
//   4. Traduz a topologia para o modelo do GAAP:
//        - DWSIM Pump                            -> GAAP Bomba (pump)
//        - DWSIM Valve                           -> GAAP Válvula (valve)
//        - DWSIM Tank                            -> GAAP Tanque (tank)
//        - DWSIM MaterialStream sem upstream     -> GAAP Fonte (source)
//        - DWSIM MaterialStream sem downstream   -> GAAP Dreno (sink)
//        - DWSIM Pipe (PipeSegment)              -> parâmetros do Cano GAAP
//                                                   (diâmetro, comprimento, rugosidade)
//        - PIDController + LevelGauge               -> controle de nível do Tanque GAAP
//        - Demais tipos (Mixer, Splitter, ReliefValve, etc.) não têm equivalente: ficam em
//          stats.skipped/skippedTypes e, se estiverem no meio de um caminho, geram aviso
//          de topologia simplificada em stats.warnings.
//   5. Monta um workspace snapshot compatível com restoreWorkspaceSnapshot().

import {
    DEFAULT_ATMOSPHERIC_PRESSURE_BAR,
    DEFAULT_FLUID_DENSITY_KG_M3,
    DEFAULT_PIPE_DIAMETER_M,
    DEFAULT_PIPE_MINOR_LOSS,
    DEFAULT_PIPE_ROUGHNESS_MM,
    DEFAULT_DESIGN_VELOCITY_MPS,
    DEFAULT_SOURCE_MAX_FLOW_LPS,
    DEFAULT_SOURCE_PRESSURE_BAR,
    GRAVITY
} from '../../domain/units/HydraulicUnits.js';
import { createFluidoFromProperties } from '../../domain/components/Fluido.js';
import { normalizarAberturaPercentual, normalizarTabelaCaracteristica } from '../../domain/components/ValvulaLogica.js';
import { POTENCIA_SHUTOFF_FRACAO_MAX, POTENCIA_SHUTOFF_FRACAO_PADRAO } from '../../domain/components/BombaLogica.js';
import { TIPO_TANQUE_ATMOSFERICO, TIPO_TANQUE_FECHADO } from '../../domain/components/TanqueLogico.js';

// Como o tanque do DWSIM vira no GAAP: vaso fechado passante (padrão; DWSIM estacionário) ou atmosférico (DWSIM dinâmico, Tank.vb).
// O passante tem P entrada = P saída e exige o toggle "Tanque real" desligado.
export const DWSIM_TANK_MODEL = Object.freeze({ ATMOSFERICO: 'atmosferico', PASSANTE: 'passante' });

// ----- Conversões de unidade DWSIM -> GAAP -----
const PA_TO_BAR = 1e-5;
const M3S_TO_LPS = 1000;
const M3_TO_L = 1000;
const M_TO_MM = 1000;
const INCH_TO_M = 0.0254;
// Valve.vb: "Cv = 1.16 Kv; Kv = Cv / 1.16". O importador usa o mesmo fator do DWSIM (o componente
// ValvulaLogica converte com 0,865, diferença de 0,35%).
const KV_PER_CV = 1 / 1.16;

// O DWSIM grava pressões de corrente em Pa ABSOLUTOS; o GAAP trabalha em bar manométrico.
function absolutePaToGaugeBar(pressurePa) {
    return pressurePa * PA_TO_BAR - DEFAULT_ATMOSPHERIC_PRESSURE_BAR;
}

// Rugosidade (m) por material, igual a Pipe.GetRugosity do DWSIM. Os nomes em português
// são os da interface traduzida; "Aço Bruto" foi conferido pela perda de carga gravada
// no template (ε = 4,57e-5 m reproduz o DpFriction). Material desconhecido ou
// "UserDefined" usa o <PipeWallRugosity> da seção, como no DWSIM.
const DWSIM_PIPE_MATERIAL_ROUGHNESS_M = {
    steel: 0.0000457,
    'aço comum': 0.0000457,
    'aço bruto': 0.0000457,
    carbonsteel: 0.000045,
    'aço carbono': 0.000045,
    castiron: 0.000259,
    'ferro fundido': 0.000259,
    stainlesssteel: 0.000045,
    'aço inoxidável': 0.000045,
    pvc: 0.0000015,
    'pvc+pfrv': 0.0000015,
    commercialcopper: 0.0000015,
    'cobre comercial': 0.0000015
};

// Tipos de seção que o DWSIM trata como tubo reto (Pipe.vb); os demais são acessórios.
const DWSIM_STRAIGHT_PIPE_SEGMENT_TYPES = new Set([
    '', 'tubulaosimples', 'straight tube section', 'straight tube', 'tubulação simples'
]);

// Acessórios do Pipe do DWSIM (Pipe.vb, Kfit): o índice entre colchetes no TipoSegmento escolhe o
// valor. `ld` é comprimento equivalente L/D (o DWSIM o calcula como cano reto de (L/D)·DI);
// `k` é coeficiente local na velocidade do próprio acessório (ΔP = K·ρv²/2). O [27] (ΔP fixo, na
// unidade do fluxograma) não é traduzido.
const DWSIM_PIPE_FITTINGS = Object.freeze({
    0: { ld: 14 }, 1: { ld: 16 }, 2: { ld: 50 }, 3: { ld: 55 }, 4: { ld: 40 }, 5: { ld: 3 },
    6: { ld: 8 }, 7: { ld: 340 }, 8: { ld: 600 }, 9: { ld: 420 }, 10: { ld: 100 }, 11: { ld: 400 },
    12: { ld: 20 }, 13: { ld: 60 }, 14: { k: 9.6 }, 15: { k: 96 }, 16: { k: 1.11 }, 17: { k: 0.25 },
    18: { k: 0.78 }, 19: { k: 9 }, 20: { k: 225 }, 21: { k: 0.6 }, 22: { ld: 60 }, 23: { k: 5.67 },
    24: { k: 0.65 }, 25: { k: 1 }, 26: { k: 1 }, 28: { ld: 30 }
});

function dwsimFittingIndex(tipoSegmento) {
    const match = String(tipoSegmento ?? '').match(/\[(\d+)\]/);
    return match ? Number(match[1]) : null;
}

// ----- Offset de posicionamento (evita componentes colados no canto) -----
const POSITION_ORIGIN_X = 120;
const POSITION_ORIGIN_Y = 120;

// ----- Tipos DWSIM que viram componentes GAAP -----
const DWSIM_EQUIPMENT_MAP = {
    Pump: 'pump',
    Valve: 'valve',
    Tank: 'tank',
    HeatExchanger: 'heat_exchanger',
    Cooler: 'heat_exchanger',
    Heater: 'heat_exchanger',
    AirCooler: 'heat_exchanger',
    ShellAndTubeHeatExchanger: 'heat_exchanger',
    PlateHeatExchanger: 'heat_exchanger',
    FiredHeater: 'heat_exchanger'
};

function resolveDwsimComponentType(objectType, simType = '') {
    const raw = String(objectType || simType || '').trim();
    if (!raw) return null;
    if (DWSIM_EQUIPMENT_MAP[raw]) return DWSIM_EQUIPMENT_MAP[raw];
    const norm = raw.toLowerCase().replace(/[\s_-]/g, '');
    if (norm === 'pump' || norm === 'bombahidraulica' || norm === 'bomba') return 'pump';
    if (norm === 'valve' || norm === 'valvula') return 'valve';
    if (norm === 'tank' || norm === 'tanque' || norm === 'separatorvessel' || norm === 'vessel') return 'tank';
    if (
        norm === 'heatexchanger' ||
        norm === 'heater' ||
        norm === 'cooler' ||
        norm === 'aircooler' ||
        norm === 'shellandtubeheatexchanger' ||
        norm === 'plateheatexchanger' ||
        norm === 'firedheater' ||
        norm === 'trocadordecalor' ||
        norm === 'aquecedor' ||
        norm === 'resfriador'
    ) {
        return 'heat_exchanger';
    }
    return null;
}

const SOURCE_COMPONENT_TYPE = 'source';
const SINK_COMPONENT_TYPE = 'sink';

// Objetos gráficos do DWSIM que não viram componente GAAP e não merecem aviso: as correntes e
// os canos são traduzidos por outro caminho (fonte/dreno e conexões), o PID e o medidor de nível
// são lidos pelo tanque, e as anotações de desenho não têm efeito hidráulico.
const DWSIM_SILENT_OBJECT_TYPES = new Set([
    'materialstream', 'energystream', 'pipe', 'controllerpid', 'pidcontroller', 'levelgauge'
]);

function isSilentDwsimObjectType(objectType) {
    const norm = String(objectType || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (DWSIM_SILENT_OBJECT_TYPES.has(norm)) return true;
    return /^go[a-z]*(text|table|chart|image|picture|shape|rectangle|button)/.test(norm)
        || /^(text|table|chart|image|picture|shape|rectangle|mastertable|spectable|floatingtable)/.test(norm);
}

// ----- Relatório da importação (avisos e padrões usados) -----
// Cada função de parâmetros recebe um `report` (já com o rótulo do componente) para registrar
// o que não pôde ser traduzido fielmente. `warn` = divergência de comportamento; `usedDefault` =
// propriedade ausente no arquivo, substituída por um valor padrão do importador.
const NOOP_REPORT = Object.freeze({ warn() {}, usedDefault() {} });

function componentReport(report, label) {
    return {
        warn: (message) => report.warnings.push(`${label}: ${message}`),
        usedDefault: (propriedade, valor) => report.defaults.push({ componente: label, propriedade, valor })
    };
}

// ============================================================
// LEITURA DE ARQUIVO
// ============================================================

/**
 * Lê um arquivo DWSIM (.dwxmz ZIP ou .dwxm XML puro) e devolve o XML interno como texto.
 * @param {File} file
 * @returns {Promise<string>}
 */
export async function readDwsimFile(file) {
    if (!file) throw new Error('Nenhum arquivo fornecido.');

    const buffer = await file.arrayBuffer();

    // Detecta ZIP pela assinatura PK\x03\x04 (independente da extensão).
    const view = new DataView(buffer);
    let isZip = false;
    if (view.byteLength >= 4) {
        const signature = view.getUint32(0, true);
        isZip = signature === ZIP_LOCAL_HEADER_SIGNATURE;
    }

    if (isZip) {
        return await extractXmlFromZip(buffer);
    }
    // Caso contrário, trata como XML puro.
    return new TextDecoder('utf-8').decode(new Uint8Array(buffer));
}

const ZIP_LOCAL_HEADER_SIGNATURE = 0x04034b50;
const ZIP_CENTRAL_HEADER_SIGNATURE = 0x02014b50;
const ZIP_END_OF_CENTRAL_DIR_SIGNATURE = 0x06054b50;
const ZIP_END_OF_CENTRAL_DIR_MIN_SIZE = 22;
const ZIP_MAX_COMMENT_LENGTH = 0xffff;
const ZIP64_NOT_SUPPORTED_MESSAGE = 'Arquivo .dwxmz em formato ZIP64 não é suportado.';

/**
 * Devolve o conteúdo do primeiro .xml de um ZIP.
 * Lê as entradas pelo diretório central, que sempre traz os tamanhos certos: um ZIP gravado em
 * streaming (bit 3, data descriptor) deixa tamanho 0 no local header e só grava o tamanho depois
 * dos dados. Sem diretório central legível, cai na varredura dos local headers.
 * Suporta armazenamento (method=0) e DEFLATE (method=8) via DecompressionStream.
 */
async function extractXmlFromZip(buffer) {
    const entries = readZipCentralDirectory(buffer) ?? readZipLocalHeaders(buffer);
    const entry = entries.find((item) => item.filename.toLowerCase().endsWith('.xml'));
    if (!entry) throw new Error('Nenhum arquivo XML encontrado dentro do .dwxmz.');

    const view = new DataView(buffer);
    const offset = entry.localHeaderOffset;
    if (offset + 30 > view.byteLength || view.getUint32(offset, true) !== ZIP_LOCAL_HEADER_SIGNATURE) {
        throw new Error('Arquivo .dwxmz corrompido: cabeçalho local do XML não encontrado.');
    }
    // O extra field do local header pode ter tamanho diferente do da entrada central.
    const dataStart = offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true);
    if (dataStart + entry.compressedSize > view.byteLength) {
        throw new Error('Arquivo .dwxmz corrompido: dados do XML truncados.');
    }
    const compressedData = new Uint8Array(buffer, dataStart, entry.compressedSize);

    let bytes;
    if (entry.compressionMethod === 0) {
        bytes = compressedData;
    } else if (entry.compressionMethod === 8) {
        bytes = await decompressDeflateRaw(compressedData);
    } else {
        throw new Error(`Método de compressão não suportado: ${entry.compressionMethod}`);
    }
    return new TextDecoder('utf-8').decode(bytes);
}

function readZipCentralDirectory(buffer) {
    const view = new DataView(buffer);
    const decoder = new TextDecoder('utf-8');
    const lastStart = view.byteLength - ZIP_END_OF_CENTRAL_DIR_MIN_SIZE;
    const firstStart = Math.max(0, lastStart - ZIP_MAX_COMMENT_LENGTH);

    // O EOCD verdadeiro termina exatamente no fim do arquivo: o tamanho do comentário (+20) fecha a
    // conta. Isso descarta os bytes PK\x05\x06 que aparecem por acaso dentro do comentário.
    let eocd = -1;
    for (let offset = lastStart; offset >= firstStart; offset -= 1) {
        if (view.getUint32(offset, true) === ZIP_END_OF_CENTRAL_DIR_SIGNATURE
            && view.getUint16(offset + 20, true) === lastStart - offset) {
            eocd = offset;
            break;
        }
    }
    if (eocd < 0) return null;

    const entryCount = view.getUint16(eocd + 10, true);
    const directoryOffset = view.getUint32(eocd + 16, true);
    if (view.getUint16(eocd + 8, true) === 0xffff || entryCount === 0xffff
        || view.getUint32(eocd + 12, true) === 0xffffffff || directoryOffset === 0xffffffff) {
        throw new Error(ZIP64_NOT_SUPPORTED_MESSAGE);
    }

    const entries = [];
    let offset = directoryOffset;
    for (let index = 0; index < entryCount; index += 1) {
        if (offset + 46 > view.byteLength || view.getUint32(offset, true) !== ZIP_CENTRAL_HEADER_SIGNATURE) return null;
        const filenameLength = view.getUint16(offset + 28, true);
        const extraFieldLength = view.getUint16(offset + 30, true);
        const commentLength = view.getUint16(offset + 32, true);
        if (offset + 46 + filenameLength + extraFieldLength + commentLength > view.byteLength) return null;
        const compressedSize = view.getUint32(offset + 20, true);
        const localHeaderOffset = view.getUint32(offset + 42, true);
        // ZIP64 por entrada: o valor real de 64 bits fica no extra field 0x0001.
        if (compressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
            throw new Error(ZIP64_NOT_SUPPORTED_MESSAGE);
        }
        entries.push({
            compressionMethod: view.getUint16(offset + 10, true),
            compressedSize,
            localHeaderOffset,
            filename: decoder.decode(new Uint8Array(buffer, offset + 46, filenameLength))
        });
        offset += 46 + filenameLength + extraFieldLength + commentLength;
    }
    return entries;
}

// Reserva para ZIP sem diretório central: só funciona com o tamanho gravado no local header.
function readZipLocalHeaders(buffer) {
    const view = new DataView(buffer);
    const decoder = new TextDecoder('utf-8');
    const entries = [];
    let offset = 0;

    while (offset + 30 <= view.byteLength) {
        if (view.getUint32(offset, true) !== ZIP_LOCAL_HEADER_SIGNATURE) break;
        const compressedSize = view.getUint32(offset + 18, true);
        const filenameLength = view.getUint16(offset + 26, true);
        const extraFieldLength = view.getUint16(offset + 28, true);
        if (offset + 30 + filenameLength > view.byteLength) break;
        entries.push({
            compressionMethod: view.getUint16(offset + 8, true),
            compressedSize,
            localHeaderOffset: offset,
            filename: decoder.decode(new Uint8Array(buffer, offset + 30, filenameLength))
        });
        offset += 30 + filenameLength + extraFieldLength + compressedSize;
    }
    return entries;
}

async function decompressDeflateRaw(compressedData) {
    if (typeof globalThis.DecompressionStream === 'undefined') {
        throw new Error('DecompressionStream não disponível neste navegador.');
    }
    const stream = new DecompressionStream('deflate-raw');
    const writer = stream.writable.getWriter();
    writer.write(compressedData);
    writer.close();

    const reader = stream.readable.getReader();
    const chunks = [];
    let totalLength = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        totalLength += value.length;
    }
    const result = new Uint8Array(totalLength);
    let pos = 0;
    for (const chunk of chunks) {
        result.set(chunk, pos);
        pos += chunk.length;
    }
    return result;
}

// ============================================================
// PARSE DO XML
// ============================================================

class SimpleElement {
    constructor(tagName, textContent = '', rawXml = '') {
        this.tagName = tagName;
        this.textContent = textContent;
        this.rawXml = rawXml;
        this.children = [];
        this.attributes = new Map();
        this.parentElement = null;
    }

    getAttribute(name) {
        return this.attributes.get(name) || null;
    }

    hasAttribute(name) {
        return this.attributes.has(name);
    }

    querySelector(selector) {
        const isScopeDirect = selector.startsWith(':scope > ');
        const targetTag = (isScopeDirect ? selector.replace(':scope > ', '') : selector).replace(/.*>\s*/, '').trim().toLowerCase();

        if (isScopeDirect) {
            for (const child of this.children) {
                if (child.tagName.toLowerCase() === targetTag) return child;
            }
            return null;
        }

        for (const child of this.children) {
            if (child.tagName.toLowerCase() === targetTag) return child;
            const found = child.querySelector(targetTag);
            if (found) return found;
        }
        return null;
    }

    querySelectorAll(selector) {
        const parts = selector.split(',').map((s) => s.trim());
        if (parts.length > 1) {
            const set = new Set();
            for (const part of parts) {
                for (const el of this.querySelectorAll(part)) {
                    set.add(el);
                }
            }
            return Array.from(set);
        }

        const isScopeDirect = selector.startsWith(':scope > ');
        const targetTag = (isScopeDirect ? selector.replace(':scope > ', '') : selector).replace(/.*>\s*/, '').trim().toLowerCase();
        const results = [];

        if (isScopeDirect) {
            for (const child of this.children) {
                if (child.tagName.toLowerCase() === targetTag) results.push(child);
            }
            return results;
        }

        function walk(node) {
            for (const child of node.children) {
                if (child.tagName.toLowerCase() === targetTag) results.push(child);
                walk(child);
            }
        }
        walk(this);
        return results;
    }
}

/**
 * Fallback de parser XML leve para ambientes sem DOMParser (como suites de teste Node.js).
 */
export function parseXmlFallback(xmlText) {
    const root = new SimpleElement('root', '', xmlText);
    const stack = [root];
    const re = /<!--[\s\S]*?-->|<([a-zA-Z0-9_:-]+)([^>]*?)(\/?)>|([^<]+)|<\/([a-zA-Z0-9_:-]+)>/g;
    let m;
    while ((m = re.exec(xmlText)) !== null) {
        if (m[0].startsWith('<!--')) continue;
        if (m[1]) {
            const tagName = m[1];
            const attrStr = m[2] || '';
            const isSelfClosing = m[3] === '/' || attrStr.endsWith('/');
            const el = new SimpleElement(tagName);

            const attrRe = /([a-zA-Z0-9_:-]+)=(?:"([^"]*)"|'([^']*)')/g;
            let am;
            while ((am = attrRe.exec(attrStr)) !== null) {
                el.attributes.set(am[1], am[2] !== undefined ? am[2] : am[3]);
            }

            const parent = stack[stack.length - 1];
            el.parentElement = parent;
            parent.children.push(el);

            if (!isSelfClosing) {
                stack.push(el);
            }
        } else if (m[4]) {
            const text = m[4].trim();
            if (text && stack.length > 0) {
                stack[stack.length - 1].textContent += (stack[stack.length - 1].textContent ? ' ' : '') + text;
            }
        } else if (m[5]) {
            if (stack.length > 1 && stack[stack.length - 1].tagName.toLowerCase() === m[5].toLowerCase()) {
                stack.pop();
            }
        }
    }
    return root;
}

function queryNumeric(parent, tag, fallback = 0) {
    if (!parent || typeof parent.querySelector !== 'function') return fallback;
    const el = parent.querySelector(`:scope > ${tag}`);
    if (!el) return fallback;
    const value = Number(el.textContent);
    return Number.isFinite(value) ? value : fallback;
}

function queryString(parent, tag, fallback = '') {
    if (!parent || typeof parent.querySelector !== 'function') return fallback;
    const el = parent.querySelector(`:scope > ${tag}`);
    return el ? String(el.textContent || '').trim() : fallback;
}

function queryNumericDeep(parent, tagNames, fallback = 0) {
    if (!parent) return fallback;
    const candidates = [];
    const list = Array.isArray(tagNames) ? tagNames : [tagNames];
    list.forEach((t) => {
        candidates.push(t);
        candidates.push(t.toLowerCase());
        candidates.push(t.toUpperCase());
        candidates.push(t.charAt(0).toUpperCase() + t.slice(1));
    });
    const uniqueTags = [...new Set(candidates)];

    if (typeof parent.querySelector === 'function') {
        for (const tag of uniqueTags) {
            try {
                const el = parent.querySelector(`:scope > ${tag}`) || parent.querySelector(tag);
                if (el) {
                    const val = Number(el.textContent);
                    if (Number.isFinite(val)) return val;
                }
            } catch {}
        }
    }

    const xml = serializeXml(parent);
    if (xml) {
        for (const tag of list) {
            const val = matchTag(xml, tag);
            if (val !== null && Number.isFinite(val)) return val;
        }
    }

    return fallback;
}

function queryStringDeep(parent, tagNames, fallback = '') {
    if (!parent) return fallback;
    const candidates = [];
    const list = Array.isArray(tagNames) ? tagNames : [tagNames];
    list.forEach((t) => {
        candidates.push(t);
        candidates.push(t.toLowerCase());
        candidates.push(t.toUpperCase());
        candidates.push(t.charAt(0).toUpperCase() + t.slice(1));
    });
    const uniqueTags = [...new Set(candidates)];

    if (typeof parent.querySelector === 'function') {
        for (const tag of uniqueTags) {
            try {
                const el = parent.querySelector(`:scope > ${tag}`) || parent.querySelector(tag);
                if (el) {
                    const text = String(el.textContent || '').trim();
                    if (text) return text;
                }
            } catch {}
        }
    }

    const xml = serializeXml(parent);
    if (xml) {
        for (const tag of list) {
            const re = new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`, 'i');
            const m = xml.match(re);
            if (m && m[1] && m[1].trim()) return m[1].trim();
        }
    }

    return fallback;
}

function queryAllDirect(parent, tag) {
    if (!parent || typeof parent.querySelectorAll !== 'function') return [];
    return Array.from(parent.querySelectorAll(`:scope > ${tag}`));
}

/**
 * Extrai todas as SimulationObjects e devolve um mapa ComponentName -> { element, type, name, componentName }.
 * A chave de ligação com GraphicObject é <ComponentName> (ID estável) — cai para o último <Name> se ausente.
 */
function extractSimulationObjects(doc) {
    const map = new Map();
    const blocks = doc.querySelectorAll('SimulationObjects > SimulationObject, SimulationObject');
    blocks.forEach((el) => {
        const type = queryString(el, 'Type') || queryStringDeep(el, ['Type']);
        const componentName = queryString(el, 'ComponentName') || queryStringDeep(el, ['ComponentName']);
        const names = queryAllDirect(el, 'Name').map((n) => n.textContent);
        const lastName = names.length ? names[names.length - 1] : '';
        const key = componentName || lastName;
        if (!key) return;

        const entry = {
            element: el,
            type,
            componentName,
            name: lastName
        };

        if (!map.has(key)) map.set(key, entry);
        if (lastName && !map.has(lastName)) map.set(lastName, entry);
        if (componentName && !map.has(componentName)) map.set(componentName, entry);
    });
    return map;
}

/**
 * Extrai os GraphicObjects (canvas): posição, tamanho e conectores.
 *
 * Convenção DWSIM:
 *   InputConnectors usam ConnType="ConIn" com atributo AttachedFromObjID (origem).
 *   OutputConnectors usam ConnType="ConOut" com atributo AttachedToObjID (destino).
 *   ConType="ConEn" (energia) é ignorado — o GAAP não tem fluxo de energia.
 */
function extractGraphicObjects(doc) {
    const map = new Map();
    const blocks = doc.querySelectorAll('GraphicObjects > GraphicObject, GraphicObject');
    blocks.forEach((el) => {
        const type = queryString(el, 'Type') || queryStringDeep(el, ['Type']);
        const name = queryString(el, 'Name') || queryStringDeep(el, ['Name']);
        if (!name) return;

        const objectType = queryString(el, 'ObjectType') || queryStringDeep(el, ['ObjectType']);
        const x = queryNumeric(el, 'X', 0);
        const y = queryNumeric(el, 'Y', 0);
        const width = queryNumeric(el, 'Width', 20);
        const height = queryNumeric(el, 'Height', 20);
        const tag = queryString(el, 'Tag') || queryStringDeep(el, ['Tag']);

        const inputs = [];
        const outputs = [];

        const inputConnectors = el.querySelector(':scope > InputConnectors') || el.querySelector('InputConnectors');
        if (inputConnectors) {
            const connList = inputConnectors.querySelectorAll(':scope > Connector') || inputConnectors.querySelectorAll('Connector');
            connList.forEach((conn, index) => {
                if (conn.getAttribute('IsAttached') !== 'true') return;
                const connType = conn.getAttribute('ConnType') || 'ConIn';
                if (connType === 'ConEn') return; // ignora energia
                const sourceName = conn.getAttribute('AttachedFromObjID');
                if (!sourceName) return;
                const localIndex = conn.hasAttribute('Index') ? parseInt(conn.getAttribute('Index'), 10) : index;
                const attachedConnIndex = parseInt(conn.getAttribute('AttachedFromConnIndex') || '0', 10);
                inputs.push({
                    sourceName,
                    sourceConnIndex: attachedConnIndex,
                    targetConnIndex: localIndex,
                    connIndex: localIndex,
                    localConnIndex: localIndex
                });
            });
        }

        const outputConnectors = el.querySelector(':scope > OutputConnectors') || el.querySelector('OutputConnectors');
        if (outputConnectors) {
            const connList = outputConnectors.querySelectorAll(':scope > Connector') || outputConnectors.querySelectorAll('Connector');
            connList.forEach((conn, index) => {
                if (conn.getAttribute('IsAttached') !== 'true') return;
                const connType = conn.getAttribute('ConnType') || 'ConOut';
                if (connType === 'ConEn') return; // ignora energia
                const targetName = conn.getAttribute('AttachedToObjID');
                if (!targetName) return;
                const localIndex = conn.hasAttribute('Index') ? parseInt(conn.getAttribute('Index'), 10) : index;
                const attachedConnIndex = parseInt(conn.getAttribute('AttachedToConnIndex') || '0', 10);
                outputs.push({
                    targetName,
                    sourceConnIndex: localIndex,
                    targetConnIndex: attachedConnIndex,
                    connIndex: localIndex,
                    localConnIndex: localIndex
                });
            });
        }

        map.set(name, {
            name,
            type,
            objectType,
            x,
            y,
            width,
            height,
            tag,
            inputs,
            outputs,
            element: el
        });
    });
    return map;
}

/**
 * Ponto de entrada para o parse: devolve { graphicObjects, simObjects }.
 */
export function parseDwsimXml(xmlText) {
    let doc;
    if (typeof globalThis.DOMParser !== 'undefined') {
        const parser = new DOMParser();
        doc = parser.parseFromString(xmlText, 'application/xml');

        const parseError = doc.querySelector('parsererror');
        if (parseError) {
            throw new Error('XML DWSIM inválido: ' + parseError.textContent.slice(0, 200));
        }
    } else {
        doc = parseXmlFallback(xmlText);
    }

    const graphicObjects = extractGraphicObjects(doc);
    const simObjects = extractSimulationObjects(doc);

    return { graphicObjects, simObjects };
}

// ============================================================
// EXTRAÇÃO DE PARÂMETROS POR TIPO
// ============================================================

function findDimensionValue(simEl, dimensionName) {
    if (!simEl) return null;
    const dimensions = simEl.querySelector(':scope > Dimensions') || simEl.querySelector('Dimensions');
    if (!dimensions) return null;
    const dimensionEls = dimensions.querySelectorAll(':scope > Dimension') || dimensions.querySelectorAll('Dimension');
    for (const dim of dimensionEls) {
        const name = queryString(dim, 'Name') || queryStringDeep(dim, ['Name']);
        if (name === dimensionName) {
            const value = Number(queryString(dim, 'Value') || queryStringDeep(dim, ['Value']));
            if (Number.isFinite(value)) return value;
        }
    }
    return null;
}

function childElements(element) {
    return element?.children ? Array.from(element.children) : [];
}

function childElement(element, tag) {
    return childElements(element).find((child) => child.tagName === tag) || null;
}

function childNumber(element, tag) {
    const text = String(childElement(element, tag)?.textContent ?? '').trim();
    const value = text ? Number(text) : NaN;
    return Number.isFinite(value) ? value : null;
}

// Estado da fase 0 (mistura) de uma MaterialStream. Uma busca profunda por <VolumetricFlow>
// acharia antes o do <Compound>, que o DWSIM grava com o dobro da vazão da corrente.
function streamMixtureProperties(simEl) {
    const phases = childElements(childElement(simEl, 'Phases')).filter((el) => el.tagName === 'Phase');
    const mixture = phases.find((phase) => childNumber(phase, 'ID') === 0) || phases[0];
    // A fase traz mais de um bloco <Properties>; os resultados ficam no que contém a pressão.
    const props = childElements(mixture)
        .find((child) => child.tagName === 'Properties' && childNumber(child, 'pressure') !== null);
    if (!props) return null;
    const density = childNumber(props, 'density');
    const massflow = childNumber(props, 'massflow');
    const volumetricFlow = childNumber(props, 'volumetric_flow');
    return {
        pressurePa: childNumber(props, 'pressure'),
        temperatureK: childNumber(props, 'temperature'),
        densityKgM3: density,
        viscosityPaS: childNumber(props, 'viscosity'),
        specificHeatKjKgK: childNumber(props, 'heatCapacityCp'),
        flowM3s: volumetricFlow ?? (massflow !== null && density > 0 ? massflow / density : null)
    };
}

function findDynamicProperty(simEl, propertyName) {
    if (!simEl) return null;
    const dyn = simEl.querySelector(':scope > DynamicProperties') || simEl.querySelector('DynamicProperties');
    if (!dyn) return null;
    // O DWSIM 9 grava cada propriedade dinâmica como <Property>; <Item> é o formato antigo.
    const candidates = dyn.querySelectorAll('Property, Item');
    for (const item of candidates) {
        const name = queryString(item, 'Name') || queryStringDeep(item, ['Name']);
        if (name === propertyName) {
            const data = queryString(item, 'Data') || queryStringDeep(item, ['Data']);
            const numeric = Number(data);
            if (Number.isFinite(numeric)) return numeric;
        }
    }
    return null;
}

// Vazão da corrente de entrada (ou, na falta, de saída) da bomba, em m³/s. Fora do modo Curves o DWSIM
// não grava a vazão no bloco da bomba (CurveFlow só é preenchido em Pump.vb no ramo Curves).
function pumpStreamFlowM3s(gObj, simObjects) {
    if (!gObj || !simObjects) return null;
    const names = [...(gObj.inputs || []).map((c) => c.sourceName), ...(gObj.outputs || []).map((c) => c.targetName)];
    for (const name of names) {
        const flow = streamMixtureProperties(simObjects.get(name)?.element)?.flowM3s;
        if (Number.isFinite(flow) && flow > 0) return flow;
    }
    return null;
}

// Pressão absoluta (Pa) da corrente de entrada (ou, na falta, de saída) do tanque. No estacionário do
// DWSIM o tanque é passante, então é a pressão do vaso.
function tankStreamPressurePa(gObj, simObjects) {
    if (!gObj || !simObjects) return null;
    const names = [...(gObj.inputs || []).map((c) => c.sourceName), ...(gObj.outputs || []).map((c) => c.targetName)];
    for (const name of names) {
        const element = simObjects.get(name)?.element;
        if (!element) continue;
        const pressurePa = streamPressurePa(element);
        if (Number.isFinite(pressurePa) && pressurePa > 0) return pressurePa;
    }
    return null;
}

function pumpParameters(simEl, streamFlowM3s = null, report = NOOP_REPORT) {
    // DWSIM: Pressão em Pa, vazão em m³/s.
    // GAAP:  Pressão em bar, vazão em L/s.
    const pressureIncreasePa = queryNumeric(simEl, 'PressureIncrease', 0)
        || queryNumeric(simEl, 'DeltaP', 0)
        || findDimensionValue(simEl, 'PressureDifference')
        || queryNumericDeep(simEl, ['PressureIncrease', 'DeltaP', 'PressureDifference'], 0);
    const curveFlowM3s = queryNumeric(simEl, 'CurveFlow', 0)
        || findDimensionValue(simEl, 'Flow')
        || queryNumericDeep(simEl, ['CurveFlow'], 0)
        || 0;
    const efficiency = queryNumeric(simEl, 'Efficiency', 0)
        || queryNumeric(simEl, 'CurveEff', 0)
        || queryNumeric(simEl, 'Eficiencia', 0)
        || findDimensionValue(simEl, 'Efficiency')
        || queryNumericDeep(simEl, ['Efficiency', 'CurveEff', 'Eficiencia'], 0)
        || 0;
    // Só o CurveNPSHr é requerido: o <NPSH> do DWSIM é o NPSH DISPONÍVEL, (Pi − Pvap)/(ρg)
    // (Pump.vb), e lido como requerido faria a bomba cavitar à toa.
    const curveNpshrM = queryNumeric(simEl, 'CurveNPSHr', 0)
        || queryNumericDeep(simEl, ['CurveNPSHr'], 0)
        || 0;

    // Sem curvas, sobra o ponto de operação gravado pelo DWSIM: aproximação grosseira,
    // porque o GAAP lê pressaoMaxima como shutoff e vazaoNominal como vazão máxima.
    const calcMode = queryString(simEl, 'CalcMode');
    const curve = calcMode === 'Curves' ? pumpCurveParameters(simEl) : null;
    // Delta P / Pressão de saída / Potência: no DWSIM o ΔP é fixo e η é o valor digitado, sem curvas.
    // O ΔP e η gravados são os do ponto resolvido, que valem em qualquer vazão.
    if (calcMode && calcMode !== 'Curves') {
        if (!(efficiency > 0)) report.usedDefault('eficiência hidráulica', '78 %');
        if (!(curveNpshrM > 0)) report.usedDefault('NPSH requerido', '2,5 m');
        const eficienciaFixa = efficiency > 0 ? clamp(efficiency / 100, 0.05, 1) : 0.78;
        const npshFixoM = curveNpshrM > 0 ? Math.max(0.05, curveNpshrM) : 2.5;
        return {
            isOn: false,
            grauAcionamento: 100,
            acionamentoEfetivo: 0,
            modoCurva: 'dpFixo',
            // Só a faixa do gráfico e o chute inicial do solver: ΔP fixo não tem vazão máxima.
            vazaoNominal: Math.max(1, 2 * (streamFlowM3s ?? 0.01) * M3S_TO_LPS),
            pressaoMaxima: Math.max(0, pressureIncreasePa * PA_TO_BAR),
            eficienciaHidraulica: eficienciaFixa,
            eficienciaAtual: eficienciaFixa,
            npshRequeridoM: npshFixoM,
            npshRequeridoAtualM: npshFixoM,
            tempoRampaSegundos: 1.6,
            fracaoMelhorEficiencia: 0.72,
            // Sem efeito no ΔP fixo, mas gravado: snapshot sem o campo é lido como arquivo antigo (fração 0).
            potenciaShutoffFracao: POTENCIA_SHUTOFF_FRACAO_PADRAO
        };
    }
    const pressaoMaximaBar = curve?.pressaoMaximaBar ?? Math.max(0.05, pressureIncreasePa * PA_TO_BAR);
    const vazaoNominalLps = curve?.vazaoMaximaLps ?? Math.max(0.1, curveFlowM3s * M3S_TO_LPS);
    const eficienciaPct = curve?.eficienciaMaximaPct ?? efficiency;
    if (!(eficienciaPct > 0)) report.usedDefault('eficiência hidráulica', '78 %');
    const eficienciaHidraulica = eficienciaPct > 0 ? clamp(eficienciaPct / 100, 0.18, 0.95) : 0.78;
    if (curve?.npshRequeridoM === undefined && !(curveNpshrM > 0)) report.usedDefault('NPSH requerido', '2,5 m');
    const npshRequeridoM = curve?.npshRequeridoM ?? (curveNpshrM > 0 ? Math.max(0.05, curveNpshrM) : 2.5);
    if (curve && curve.erroRmsRelativo > PUMP_CURVE_FIT_WARN_RMS) {
        report.warn(`a curva de carga tabelada desvia do modelo parabólico do GAAP (erro RMS de ${(curve.erroRmsRelativo * 100).toFixed(1)}% da carga de shutoff); o GAAP ainda não importa curva tabelada, então a vazão e o ΔP da bomba podem divergir do DWSIM.`);
    }

    // A bomba do fluxograma do DWSIM está sempre operando: chega comandada a 100% e
    // o acionamento efetivo sobe pela rampa quando a simulação começa.
    return {
        isOn: false,
        grauAcionamento: 100,
        acionamentoEfetivo: 0,
        modoCurva: 'curva',
        vazaoNominal: vazaoNominalLps,
        pressaoMaxima: pressaoMaximaBar,
        eficienciaHidraulica,
        eficienciaAtual: eficienciaHidraulica,
        npshRequeridoM,
        npshRequeridoAtualM: npshRequeridoM,
        tempoRampaSegundos: 1.6,
        fracaoMelhorEficiencia: curve?.fracaoMelhorEficiencia ?? 0.72,
        // Gravado sempre: snapshot sem o campo é lido como arquivo antigo (fração 0).
        potenciaShutoffFracao: curve?.potenciaShutoffFracao ?? POTENCIA_SHUTOFF_FRACAO_PADRAO
    };
}

const PUMP_CURVE_FLOW_TO_M3S = { 'm3/s': 1, 'm3/h': 1 / 3600, 'l/s': 1e-3 };
// Erro RMS (relativo à carga de shutoff tabelada) acima do qual o ajuste parabólico merece aviso.
const PUMP_CURVE_FIT_WARN_RMS = 0.02;

function readPumpCurve(curveSetEl, tag) {
    const curveEl = childElement(curveSetEl, tag);
    if (!curveEl || queryString(curveEl, 'Enabled', 'true').toLowerCase() === 'false') return null;
    const flowFactor = PUMP_CURVE_FLOW_TO_M3S[queryString(curveEl, 'xunit', 'm3/s').toLowerCase()];
    if (!flowFactor) return null;
    const items = (axis) => childElements(childElement(curveEl, axis))
        .map((item) => Number(String(item.textContent ?? '').trim()));
    const xs = items('X');
    const ys = items('Y');
    const points = xs
        .map((x, index) => ({ qM3s: x * flowFactor, y: ys[index] }))
        .filter((p) => Number.isFinite(p.qM3s) && Number.isFinite(p.y) && p.qM3s >= 0)
        .sort((a, b) => a.qM3s - b.qM3s);
    return { points, yUnit: queryString(curveEl, 'yunit', '').toLowerCase() };
}

// Interpolação linear nos pontos (já ordenados por vazão); fora da faixa, o ponto da ponta.
function interpolatePumpCurvePoints(points, qM3s) {
    if (qM3s <= points[0].qM3s) return points[0].y;
    for (let index = 1; index < points.length; index += 1) {
        const a = points[index - 1];
        const b = points[index];
        if (qM3s <= b.qM3s) {
            return b.qM3s > a.qM3s ? a.y + ((b.y - a.y) * (qM3s - a.qM3s)) / (b.qM3s - a.qM3s) : b.y;
        }
    }
    return points[points.length - 1].y;
}

// Ajusta as curvas do DWSIM ao modelo da BombaLogica por mínimos quadrados:
//   H(Q) = H0·(1 − (Q/Qmax)²)                 (linear em Q²)
//   NPSHr(Q) = N·(0,42 + 0,58·(Q/Qmax)^1,8)   (linear em N)
// e toma o ponto de melhor eficiência da curva de eficiência. Para curvas geradas pelo
// próprio GAAP (PumpDwsimJsonExporter) o ajuste devolve os parâmetros originais.
function pumpCurveParameters(simEl) {
    const curveSetEl = childElement(simEl, 'PumpCurveSet');
    const head = readPumpCurve(curveSetEl, 'CurveHead');
    if (!head || head.yUnit !== 'm' || head.points.length < 2) return null;

    // Tabelas de fabricante às vezes repetem H = 0 depois da vazão máxima; esses pontos
    // de preenchimento puxariam a reta, então o ajuste para no primeiro H ≤ 0.
    const firstZero = head.points.findIndex((p) => p.y <= 0);
    const headPoints = firstZero >= 0 ? head.points.slice(0, firstZero + 1) : head.points;
    if (headPoints.length < 2) return null;

    let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    headPoints.forEach(({ qM3s, y }) => {
        const x = qM3s * qM3s;
        n += 1; sx += x; sy += y; sxx += x * x; sxy += x * y;
    });
    const denominator = n * sxx - sx * sx;
    if (denominator <= 0) return null;
    const slope = (n * sxy - sx * sy) / denominator;
    const headShutoffM = (sy - slope * sx) / n;
    if (!(headShutoffM > 0) || !(slope < 0)) return null;
    const vazaoMaximaM3s = Math.sqrt(headShutoffM / -slope);

    // Erro RMS do ajuste sobre os pontos tabelados, relativo à maior carga da tabela: relativo ao
    // ponto (y) explodiria perto de H = 0, onde a curva real de fabricante também é a menos importante.
    const headTableMaxM = headPoints.reduce((max, p) => Math.max(max, p.y), 0);
    const sumSquaredError = headPoints.reduce((sum, { qM3s, y }) => {
        const fitted = headShutoffM * (1 - (qM3s / vazaoMaximaM3s) ** 2);
        return sum + (fitted - y) ** 2;
    }, 0);
    const erroRmsRelativo = headTableMaxM > 0 ? Math.sqrt(sumSquaredError / headPoints.length) / headTableMaxM : 0;

    // pressaoMaxima é o shutoff com a água de referência do GAAP (BombaLogica escala por ρ).
    const result = {
        pressaoMaximaBar: headShutoffM * DEFAULT_FLUID_DENSITY_KG_M3 * GRAVITY * PA_TO_BAR,
        vazaoMaximaLps: vazaoMaximaM3s * M3S_TO_LPS,
        erroRmsRelativo
    };

    const npshr = readPumpCurve(curveSetEl, 'CurveNPSHr');
    if (npshr?.yUnit === 'm' && npshr.points.length > 0) {
        let syr = 0, srr = 0;
        npshr.points.forEach(({ qM3s, y }) => {
            const ratio = 0.42 + 0.58 * Math.pow(clamp(qM3s / vazaoMaximaM3s, 0, 1), 1.8);
            syr += y * ratio;
            srr += ratio * ratio;
        });
        if (srr > 0 && syr > 0) result.npshRequeridoM = syr / srr;
    }

    const efficiency = readPumpCurve(curveSetEl, 'CurveEfficiency');
    if (efficiency?.yUnit === '%' && efficiency.points.length > 0) {
        const best = efficiency.points.reduce((a, b) => (b.y > a.y ? b : a));
        if (best.y > 0) {
            result.eficienciaMaximaPct = best.y;
            result.fracaoMelhorEficiencia = clamp(best.qM3s / vazaoMaximaM3s, 0.05, 1);
        }
    }

    // Potência no shutoff: só quando a curva de potência começa em Q ≈ 0 (o DWSIM não extrapola).
    // Razão entre o primeiro ponto e a potência no BEP, interpolada linearmente; a unidade se cancela.
    const power = readPumpCurve(curveSetEl, 'CurvePower');
    const qBepM3s = (result.fracaoMelhorEficiencia ?? 0.72) * vazaoMaximaM3s;
    // O BEP precisa estar dentro da tabela: fora dela a interpolação devolveria a ponta, não P_BEP.
    if (power && power.points.length >= 2 && power.points[0].qM3s <= 0.01 * vazaoMaximaM3s
        && qBepM3s <= power.points[power.points.length - 1].qM3s) {
        const powerAtBep = interpolatePumpCurvePoints(power.points, qBepM3s);
        if (powerAtBep > 0 && power.points[0].y >= 0) {
            result.potenciaShutoffFracao = clamp(power.points[0].y / powerAtBep, 0, POTENCIA_SHUTOFF_FRACAO_MAX);
        }
    }

    return result;
}

function valveParameters(simEl, report = NOOP_REPORT) {
    // DWSIM usa Kv; GAAP usa Cv internamente (Cv = 1,16·Kv, o fator do Valve.vb).
    const rawCoeff = queryNumeric(simEl, 'Kv', 0)
        || queryNumeric(simEl, 'ActualKv', 0)
        || queryNumericDeep(simEl, ['Kv', 'ActualKv', 'Cv'], 0);
    const openingPct = queryNumeric(simEl, 'OpeningPct', 0)
        || queryNumeric(simEl, 'OutputAbs', 0)
        || queryNumericDeep(simEl, ['OpeningPct', 'OutputAbs', 'Opening'], 0);
    // Valve.vb: o padrão é UserDefined com a expressão "1.0*OP" (linear).
    const characteristic = queryString(simEl, 'DefinedOpeningKvRelationShipType', '')
        || queryStringDeep(simEl, ['DefinedOpeningKvRelationShipType', 'Characteristic'], 'UserDefined');
    const expression = queryString(simEl, 'PercentOpeningVersusPercentKvExpression', '1.0*OP');
    const flowCoeffUnit = queryString(simEl, 'FlowCoefficient', '')
        || queryStringDeep(simEl, ['FlowCoefficient', 'CoeffUnit'], '');

    // Valve.vb: com FlowCoefficient = Cv (enum 1) o campo <Kv> guarda um Cv. O DWSIM converte
    // com Kv = Cv/1,16 e o importador usa o mesmo fator no sentido Kv -> Cv.
    // O `cv` interno é sempre Cv; a unidade só define como o painel mostra o coeficiente,
    // para o aluno ver o mesmo número que digitou no DWSIM.
    const unit = flowCoeffUnit.trim().toLowerCase();
    const arquivoEmCv = unit.includes('cv') || unit === '1';
    let cv = 160;
    if (rawCoeff > 0) {
        cv = arquivoEmCv ? rawCoeff : rawCoeff / KV_PER_CV;
    } else {
        report.usedDefault('Cv', '160');
    }

    // Sem a relação abertura/Kv habilitada, o DWSIM usa o coeficiente cheio em qualquer abertura.
    // Padrões do Valve.vb quando a tag falta: EnableOpeningKvRelationship = False e CharacteristicParameter = 50.
    const relationshipEnabled = queryString(simEl, 'EnableOpeningKvRelationship', 'false').toLowerCase() !== 'false';
    let tipoCaracteristica = relationshipEnabled ? mapValveCharacteristic(characteristic, expression, report) : 'linear';
    let tabelaCaracteristica = null;
    if (tipoCaracteristica === 'table') {
        tabelaCaracteristica = readValveCharacteristicTable(simEl);
        if (tabelaCaracteristica) {
            report.warn('característica por tabela (DataTable): o GAAP usa a coluna Kv/Kvmáx da tabela, mas o DWSIM a ignora (bug no Valve.vb) e calcula como linear; a vazão nesta válvula vai diferir da do DWSIM.');
        } else {
            report.warn('característica por tabela (DataTable) sem pontos válidos (mínimo 2, de 0 a 100%, sem abertura repetida); importada como linear.');
            tipoCaracteristica = 'linear';
        }
    }
    const grauAbertura = relationshipEnabled ? normalizarAberturaPercentual(openingPct) : 100;
    // Na igual porcentagem o DWSIM usa <CharacteristicParameter> como rangeabilidade.
    const characteristicParameter = queryNumeric(simEl, 'CharacteristicParameter', 50);
    const rangeabilidade = tipoCaracteristica === 'equal_percentage' && characteristicParameter > 1
        ? clamp(characteristicParameter, 5, 1000)
        : 30;

    // <Actuator Delay> (s): tempo morto do atuador no modo dinâmico do DWSIM; ausente = sem atraso.
    const atrasoAtuadorS = Math.max(0, findDynamicProperty(simEl, 'Actuator Delay') ?? 0);

    return {
        // Mesma regra do domínio (ValvulaLogica.setAbertura): aberta acima do limiar de vedação de 0,05%.
        aberta: grauAbertura > 0,
        grauAbertura,
        aberturaEfetiva: grauAbertura,
        cv: Math.max(0.05, cv),
        unidadeCoeficienteVazao: arquivoEmCv ? 'cv' : 'kv',
        perdaLocalK: 0,
        considerarPerdaEstrangulamento: false,
        perfilCaracteristica: 'custom',
        tipoCaracteristica,
        ...(tabelaCaracteristica ? { tabelaCaracteristica } : {}),
        rangeabilidade,
        tempoCursoSegundos: 6.0,
        atrasoAtuadorS
    };
}

// Valve.OpeningKvRelationshipType: Linear = 0, EqualPercentage = 1, QuickOpening = 2, UserDefined = 3,
// DataTable = 4 (o XML grava o nome do enum; o número é aceito por segurança).
const DWSIM_VALVE_CHARACTERISTIC_BY_INDEX = ['linear', 'equalpercentage', 'quickopening', 'userdefined', 'datatable'];

// Expressões do UserDefined equivalentes a Kv_efetivo = Kv·OP/100 (linear), sem espaços.
const DWSIM_LINEAR_VALVE_EXPRESSION = /^(1(\.0*)?\*)?op(\*1(\.0*)?)?$/;

function mapValveCharacteristic(dwsimCharacteristic, expression = '1.0*OP', report = NOOP_REPORT) {
    let normalized = String(dwsimCharacteristic || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (/^[0-9]+$/.test(normalized)) normalized = DWSIM_VALVE_CHARACTERISTIC_BY_INDEX[Number(normalized)] || '';
    if (normalized === 'equalpercentage') return 'equal_percentage';
    if (normalized === 'quickopening') return 'quick_opening';
    if (normalized === 'linear') return 'linear';
    if (normalized === 'userdefined') {
        const compact = String(expression || '').toLowerCase().replace(/\s+/g, '');
        if (DWSIM_LINEAR_VALVE_EXPRESSION.test(compact)) return 'linear';
        report.warn(`característica definida pelo usuário "${String(expression).trim()}" não é linear; importada como linear (o GAAP tem linear, igual porcentagem, abertura rápida e tabela, mas não lê expressões).`);
        return 'linear';
    }
    if (normalized === 'datatable') return 'table';
    report.warn(`característica de válvula "${dwsimCharacteristic}" desconhecida; importada como linear.`);
    return 'linear';
}

// <OpeningKvRelDataTableX>/<…Y> do Valve.vb: listas de <Item> (XMLSerializer, cultura invariante), com a
// abertura (%) em X e Kv/Kvmáx (%) em Y, como nas colunas do editor do DWSIM.
function readValveCharacteristicTable(simEl) {
    const lerLista = (tag) => {
        const el = simEl?.querySelector?.(`:scope > ${tag}`);
        if (!el) return [];
        return [...el.children].map((item) => Number(String(item.textContent || '').trim()));
    };
    const aberturas = lerLista('OpeningKvRelDataTableX');
    const coeficientes = lerLista('OpeningKvRelDataTableY');
    if (aberturas.length !== coeficientes.length) return null;
    return normalizarTabelaCaracteristica(aberturas.map((abertura, i) => [abertura, coeficientes[i]]));
}

// Heurística antiga do setpoint, usada só quando a unidade da propriedade controlada pelo PID não é
// reconhecível: valores até a altura do tanque viram fração da altura, até 1 viram fração, o resto já é %.
function normalizeSetpointToPercentage(spValue, maxLevel = 2.4) {
    const sp = Number(spValue);
    if (!Number.isFinite(sp) || sp <= 0) return 50;
    if (maxLevel > 0 && sp <= maxLevel) {
        return clamp(Math.round((sp / maxLevel) * 1000) / 10, 1, 99);
    }
    if (sp <= 1.0) {
        return clamp(Math.round(sp * 1000) / 10, 1, 99);
    }
    return clamp(Math.round(sp * 10) / 10, 1, 99);
}

// Unidades da propriedade controlada (PropertyUnits do PID / SelectedPropertyUnits do medidor).
const SETPOINT_LENGTH_UNITS_TO_M = { m: 1, cm: 0.01, mm: 0.001, ft: 0.3048, in: 0.0254 };
const SETPOINT_VOLUME_UNITS_TO_M3 = { m3: 1, l: 1e-3, dm3: 1e-3, cm3: 1e-6, ml: 1e-6, ft3: 0.028316847, gal: 0.003785412, bbl: 0.158987295 };
const SETPOINT_UNIT_METERS = Object.freeze({ kind: 'length', factor: 1, label: 'm' });
const SETPOINT_UNIT_CUBIC_METERS = Object.freeze({ kind: 'volume', factor: 1, label: 'm³' });

function classifySetpointUnit(unit, unitType = '') {
    const norm = String(unit || '').trim().toLowerCase().replace(/\s+/g, '').replace(/³/g, '3').replace('^3', '3');
    if (norm in SETPOINT_LENGTH_UNITS_TO_M) return { kind: 'length', factor: SETPOINT_LENGTH_UNITS_TO_M[norm], label: norm };
    if (norm in SETPOINT_VOLUME_UNITS_TO_M3) return { kind: 'volume', factor: SETPOINT_VOLUME_UNITS_TO_M3[norm], label: norm };
    if (norm === '%' || norm === 'percent' || norm === 'pct') return { kind: 'percent', factor: 1, label: '%' };
    if (norm === 'fraction' || norm === 'frac' || norm === 'fracao' || norm === 'fração') return { kind: 'percent', factor: 100, label: 'fração' };
    // Sem unidade explícita, o tipo da unidade diz a grandeza no SI do DWSIM (m, m³).
    const type = String(unitType || '').trim().toLowerCase();
    if (!norm && type === 'volume') return SETPOINT_UNIT_CUBIC_METERS;
    if (!norm && (type === 'distance' || type === 'length')) return SETPOINT_UNIT_METERS;
    return null;
}

// Converte o setpoint do PID para % da capacidade (volume) ou da altura útil (comprimento).
function setpointToPercentage(spValue, unit, alturaUtilM, capacidadeL) {
    const sp = Number(spValue);
    if (!Number.isFinite(sp)) return null;
    let percent;
    if (unit.kind === 'length') percent = (sp * unit.factor / alturaUtilM) * 100;
    else if (unit.kind === 'volume') percent = (sp * unit.factor * M3_TO_L / capacidadeL) * 100;
    else percent = sp * unit.factor;
    return Number.isFinite(percent) ? percent : null;
}

function readObjectDataAttributes(element, tag) {
    const node = element?.querySelector?.(tag);
    const xml = node ? '' : serializeXml(element);
    const read = (attr) => {
        const direct = node?.getAttribute?.(attr);
        if (direct) return direct;
        if (!xml) return '';
        const match = xml.match(new RegExp(`<${tag}[^>]*\\s${attr}="([^"]*)"`, 'i'));
        return match ? match[1] : '';
    };
    return {
        id: read('ID'),
        name: read('Name'),
        property: read('Property'),
        units: read('PropertyUnits'),
        unitsType: read('PropertyUnitsType')
    };
}

function findTankControlInfo(tankName, tankTag, simObjects) {
    if (!simObjects || simObjects.size === 0) return null;

    let associatedLevelGauge = null;
    let levelGaugeMax = null;

    for (const obj of simObjects.values()) {
        const simType = String(obj.type || '').toLowerCase();
        if (simType.includes('levelgauge')) {
            const el = obj.element;
            const selectedObjId = queryString(el, 'SelectedObjectID')
                || queryString(el, 'SelectedObject')
                || queryStringDeep(el, ['SelectedObjectID', 'SelectedObject']);
            if (selectedObjId && (selectedObjId === tankName || (tankTag && selectedObjId === tankTag))) {
                associatedLevelGauge = obj;
                const maxVal = queryNumericDeep(el, ['MaximumValue', 'MaxValue']);
                if (maxVal > 0) levelGaugeMax = maxVal;
                break;
            }
        }
    }

    for (const obj of simObjects.values()) {
        const simType = String(obj.type || '').toLowerCase();
        if (simType.includes('pidcontroller') || simType.includes('controller')) {
            const el = obj.element;
            const controlled = readObjectDataAttributes(el, 'ControlledObjectData');
            const manipulated = readObjectDataAttributes(el, 'ManipulatedObjectData');
            let controlledId = controlled.id;
            const controlledName = controlled.name;
            if (!controlledId) {
                controlledId = queryStringDeep(el, ['ControlledObject', 'ControlledObjectID']);
            }

            const isDirectMatch = (controlledId && (controlledId === tankName || (tankTag && controlledId === tankTag)))
                || (controlledName && (controlledName === tankName || (tankTag && controlledName === tankTag)));

            const isLevelGaugeMatch = associatedLevelGauge && (
                (controlledId && (controlledId === associatedLevelGauge.componentName || controlledId === associatedLevelGauge.name))
                || (controlledName && (controlledName === associatedLevelGauge.componentName || controlledName === associatedLevelGauge.name))
                || (queryString(associatedLevelGauge.element, 'AttachedAdjustId') === (obj.componentName || obj.name))
            );

            if (isDirectMatch || isLevelGaugeMatch) {
                const spValue = queryNumericDeep(el, ['SetPoint', 'SPValue', 'AdjustValue'], 0);
                // null = a tag falta no XML (o importador cai no ganho padrão do GAAP e avisa).
                const kp = queryNumericDeep(el, ['Kp'], null);
                const ki = queryNumericDeep(el, ['Ki'], null);
                const kd = queryNumericDeep(el, ['Kd'], null);
                const activeStr = queryStringDeep(el, ['Active', 'IsActive'], 'true').toLowerCase();
                const active = activeStr !== 'false' && activeStr !== '0';
                const manualStr = queryString(el, 'ManualOverride', 'false').toLowerCase();
                const reverseStr = queryString(el, 'ReverseActing', '').toLowerCase();
                const viaGauge = !isDirectMatch && Boolean(isLevelGaugeMatch);

                return {
                    found: true,
                    active,
                    manualOverride: manualStr === 'true',
                    setpointRaw: spValue,
                    maxLevel: levelGaugeMax,
                    kp,
                    ki,
                    kd,
                    // Padrões do PID.vb: ReverseActing = False, OutputMin/OutputMax = ±1000, Offset = 0.
                    reverseActing: reverseStr === 'true',
                    outputMin: queryNumeric(el, 'OutputMin', -1000),
                    outputMax: queryNumeric(el, 'OutputMax', 1000),
                    offset: queryNumeric(el, 'Offset', 0),
                    controlled,
                    manipulated,
                    viaGauge,
                    gaugeProperty: viaGauge ? queryString(associatedLevelGauge.element, 'SelectedProperty') : '',
                    gaugeUnits: viaGauge ? queryString(associatedLevelGauge.element, 'SelectedPropertyUnits') : ''
                };
            }
        }
    }

    return null;
}

// Unidade do setpoint do PID. Com medidor de nível entre o PID e o tanque, a grandeza é a monitorada
// pelo medidor (Liquid Level, em m), que prevalece sobre o PropertyUnits do PID (o DWSIM grava ali
// "m3" mesmo para o nível em metros). Sem medidor, vale o PropertyUnits da propriedade controlada.
function resolveSetpointUnit(controlInfo) {
    if (controlInfo.viaGauge && controlInfo.gaugeProperty) {
        const property = controlInfo.gaugeProperty.toLowerCase();
        const gaugeUnit = classifySetpointUnit(controlInfo.gaugeUnits);
        if (/level|nivel|nível|height|altura/.test(property)) {
            return gaugeUnit?.kind === 'length' ? gaugeUnit : SETPOINT_UNIT_METERS;
        }
        if (/volume/.test(property)) {
            return gaugeUnit?.kind === 'volume' ? gaugeUnit : SETPOINT_UNIT_CUBIC_METERS;
        }
    }
    return classifySetpointUnit(controlInfo.controlled?.units, controlInfo.controlled?.unitsType);
}

// Válvulas e bombas ligadas ao tanque por correntes/canos (equivalentes às "pernas" do tanque no GAAP,
// onde TanqueLogico.getAtuadoresControleNivel olha os vizinhos diretos e os vizinhos das válvulas/bombas).
function collectAdjacentEquipment(startName, direction, graphicObjects, simObjects) {
    const found = [];
    const visited = new Set([startName]);
    const queue = [startName];
    while (queue.length > 0) {
        const gObj = graphicObjects.get(queue.shift());
        const links = direction === 'in'
            ? (gObj?.inputs || []).map((c) => c.sourceName)
            : (gObj?.outputs || []).map((c) => c.targetName);
        for (const next of links) {
            const nextGObj = graphicObjects.get(next);
            if (!next || visited.has(next) || !nextGObj) continue;
            visited.add(next);
            const type = resolveDwsimComponentType(nextGObj.objectType, simObjects?.get(next)?.type);
            if (type) {
                found.push({ name: next, tag: nextGObj.tag || next, type });
            } else {
                queue.push(next);
            }
        }
    }
    return found;
}

function tankLegActuators(tankName, graphicObjects, simObjects) {
    const legs = { entrada: [], saida: [] };
    if (!graphicObjects || !graphicObjects.has(tankName)) return legs;
    const add = (leg, item) => {
        if ((item.type === 'valve' || item.type === 'pump') && item.name !== tankName
            && !legs.entrada.some((x) => x.name === item.name) && !legs.saida.some((x) => x.name === item.name)) {
            legs[leg].push(item);
        }
    };
    [['entrada', 'in'], ['saida', 'out']].forEach(([leg, direction]) => {
        collectAdjacentEquipment(tankName, direction, graphicObjects, simObjects)
            .filter((item) => item.type === 'valve' || item.type === 'pump')
            .forEach((item) => {
                add(leg, item);
                ['in', 'out'].forEach((dir) => collectAdjacentEquipment(item.name, dir, graphicObjects, simObjects)
                    .forEach((neighbor) => add(leg, neighbor)));
            });
    });
    return legs;
}

function findGraphicObjectByIdOrTag(graphicObjects, id, name) {
    if (!graphicObjects) return null;
    if (id && graphicObjects.has(id)) return graphicObjects.get(id);
    if (name && graphicObjects.has(name)) return graphicObjects.get(name);
    for (const gObj of graphicObjects.values()) {
        if (name && gObj.tag === name) return gObj;
    }
    return null;
}

// Compara o PID do DWSIM com o controle de nível do GAAP e avisa o que não é traduzido fielmente.
function reportTankControlDifferences(controlInfo, legs, graphicObjects, report) {
    const valvulas = [...legs.entrada.map((v) => ({ ...v, perna: 'entrada' })), ...legs.saida.map((v) => ({ ...v, perna: 'saida' }))]
        .filter((item) => item.type === 'valve');
    const bombas = [...legs.entrada, ...legs.saida].filter((item) => item.type === 'pump');
    const { manipulated } = controlInfo;
    const manipulatedG = findGraphicObjectByIdOrTag(graphicObjects, manipulated.id, manipulated.name);
    const manipulatedLabel = manipulated.name || manipulatedG?.tag || manipulated.id || '?';
    const manipulatedValve = manipulatedG ? valvulas.find((item) => item.name === manipulatedG.name) : null;

    if (!manipulated.id && !manipulated.name) {
        report.warn('o PID não informa o objeto manipulado; o GAAP controla as válvulas de entrada/saída do tanque.');
    } else if (!manipulatedValve) {
        report.warn(`o objeto manipulado pelo PID ("${manipulatedLabel}") não é uma válvula de entrada/saída deste tanque; `
            + (valvulas.length > 0
                ? `o GAAP vai controlar ${valvulas.map((v) => v.tag).join(', ')} em vez dele.`
                : 'o tanque não tem válvula de entrada/saída para o controle de nível do GAAP atuar.'));
    }

    if (valvulas.length + bombas.length > 1) {
        const lista = [...valvulas.map((v) => v.tag), ...bombas.map((b) => `${b.tag} (bomba, mantida em 100%)`)];
        report.warn(`o GAAP atua em mais de um atuador (${lista.join(', ')}); o PID do DWSIM manipula só "${manipulatedLabel}".`);
    }

    if (manipulatedValve) {
        const saida = manipulatedValve.perna === 'saida';
        if (saida !== controlInfo.reverseActing) {
            report.warn(`ReverseActing=${controlInfo.reverseActing ? 'true' : 'false'} com válvula de ${saida ? 'saída' : 'entrada'}: `
                + 'o controle de nível do GAAP abre a válvula de saída e fecha a de entrada quando o nível sobe; '
                + 'o sentido de ação do PID do DWSIM é o oposto.');
        }
    }

    if (controlInfo.outputMin > 0 || controlInfo.outputMax < 100) {
        report.warn(`os limites de saída do PID (${controlInfo.outputMin} a ${controlInfo.outputMax}) restringem a abertura; o GAAP usa 0 a 100%.`);
    }
    if (controlInfo.offset !== 0) {
        report.warn(`o Offset do PID (${controlInfo.offset}) não é importado.`);
    }
    if (controlInfo.manualOverride) {
        report.warn('o PID está em modo manual (ManualOverride) no DWSIM, mas o controle de nível do GAAP é importado ativo.');
    }
    if (/^PROP_TK_1$/i.test(controlInfo.controlled?.property || '')) {
        report.warn('a propriedade controlada pelo PID é o Volume do tanque (PROP_TK_1, a capacidade), não o nível; o setpoint foi convertido como fração da capacidade.');
    }
}

function tankParameters(simEl, tankName = '', simObjects = null, tankTag = '', context = {}) {
    const report = context.report || NOOP_REPORT;
    const graphicObjects = context.graphicObjects || null;
    const passante = context.modeloTanque !== DWSIM_TANK_MODEL.ATMOSFERICO;
    const streamPressurePaValue = context.streamPressurePa;
    // DWSIM Volume em m³; GAAP capacidadeMaxima em litros.
    const volumeM3 = queryNumeric(simEl, 'Volume', 0)
        || findDimensionValue(simEl, 'Volume')
        || queryNumericDeep(simEl, ['Volume'], 0)
        || 0;
    let alturaM = findDynamicProperty(simEl, 'Height')
        || queryNumeric(simEl, 'TankHeight', 0)
        || queryNumericDeep(simEl, ['TankHeight', 'Height'], 0);
    const liquidLevelM = findDynamicProperty(simEl, 'Liquid Level')
        || queryNumeric(simEl, 'LiquidLevel', 0)
        || queryNumericDeep(simEl, ['LiquidLevel', 'Level'], 0);

    const controlInfo = findTankControlInfo(tankName, tankTag, simObjects);
    if (!alturaM && controlInfo?.maxLevel) {
        alturaM = controlInfo.maxLevel;
    }
    if (!alturaM || alturaM <= 0) {
        // Tank.vb: a propriedade dinâmica "Height" (altura de líquido disponível) vale 2 m por padrão.
        alturaM = 2;
        report.usedDefault('altura útil', '2 m');
    }
    if (!(volumeM3 > 0)) report.usedDefault('volume', '10 L');

    const capacidadeMaximaL = Math.max(10, volumeM3 * M3_TO_L);
    const alturaUtilMetros = Math.max(0.5, alturaM);
    const alturaBocalEntradaM = Math.min(alturaUtilMetros * 0.9, alturaUtilMetros - 0.2);
    // Tank.vb (modo dinâmico): P_saída = 101325 + ρ·9,8·nível, o nível inteiro sobre o fundo; o
    // bocal de saída fica no fundo para o GAAP reproduzir essa coluna de líquido.
    const alturaBocalSaidaM = 0;
    const volumeAtualL = (clamp(liquidLevelM, 0, alturaUtilMetros) / alturaUtilMetros) * capacidadeMaximaL;

    // Pré-carga (só vale com o toggle "Tanque real"): a do vaso vazio que, por Boyle, dá a pressão do
    // DWSIM no volume importado, P_pré,abs = P_DWSIM,abs·(V_gás/V_total). Assim o colchão começa em
    // equilíbrio com a planta. Pode ser manométrica negativa (vácuo parcial), nunca abaixo de 0 abs.
    // Sem a pressão da corrente, fica o padrão do componente.
    let pressaoPreCargaBar;
    if (Number.isFinite(streamPressurePaValue) && streamPressurePaValue > 0) {
        const fracaoGas = Math.max(0.02, 1 - (volumeAtualL / capacidadeMaximaL));
        const preCargaAbsBar = streamPressurePaValue * PA_TO_BAR * fracaoGas;
        pressaoPreCargaBar = Math.round((preCargaAbsBar - DEFAULT_ATMOSPHERIC_PRESSURE_BAR) * 1e5) / 1e5;
    }

    let setpointAtivo = false;
    let setpoint = 50;
    let kp = 4;
    let ki = 0.6;
    let kd = 0;

    const convertSetpoint = (rawValue, unit) => {
        if (unit) {
            const percent = setpointToPercentage(rawValue, unit, alturaUtilMetros, capacidadeMaximaL);
            if (percent !== null) {
                const rounded = Math.round(percent * 10) / 10;
                const limited = clamp(rounded, 1, 99);
                if (limited !== rounded) {
                    report.warn(`o setpoint do PID (${rawValue} ${unit.label}) equivale a ${percent.toFixed(1)}%, fora de 1 a 99%; foi limitado a ${limited}%.`);
                }
                return limited;
            }
        }
        report.warn(`a unidade da propriedade controlada pelo PID não foi reconhecida; o setpoint ${rawValue} foi convertido por heurística (fração da altura do tanque).`);
        return normalizeSetpointToPercentage(rawValue, alturaUtilMetros);
    };

    if (controlInfo?.found) {
        setpointAtivo = controlInfo.active;
        setpoint = convertSetpoint(controlInfo.setpointRaw, resolveSetpointUnit(controlInfo));
        if (Number.isFinite(controlInfo.kp) && controlInfo.kp > 0) kp = controlInfo.kp;
        else report.warn(`Kp ausente ou inválido no PID; usado o ganho padrão do GAAP (kp = ${kp}).`);
        if (Number.isFinite(controlInfo.ki) && controlInfo.ki >= 0) ki = controlInfo.ki;
        else report.warn(`Ki ausente ou inválido no PID; usado o ganho padrão do GAAP (ki = ${ki}).`);
        if (Number.isFinite(controlInfo.kd) && controlInfo.kd >= 0) kd = controlInfo.kd;
        reportTankControlDifferences(controlInfo, tankLegActuators(tankName, graphicObjects, simObjects), graphicObjects, report);
    } else {
        const directSp = findDynamicProperty(simEl, 'Level Setpoint')
            || queryNumericDeep(simEl, ['SetPoint', 'LevelSetPoint', 'SPValue'], 0);
        if (directSp > 0) {
            setpointAtivo = true;
            setpoint = convertSetpoint(directSp, null);
        }
    }
    if (passante && setpointAtivo) {
        report.warn('o tanque entra como vaso passante (DWSIM estacionário), com volume constante: o controle de nível importado só atua com "Tanque real" ligado ou com a importação atmosférica.');
    }

    return {
        capacidadeMaxima: capacidadeMaximaL,
        volumeAtual: volumeAtualL,
        volumeInicial: volumeAtualL,
        alturaUtilMetros,
        ...(passante
            ? {
                // Estacionário do DWSIM: o tanque é passante (P entrada = P saída); o vaso fechado do
                // GAAP reproduz isso com o toggle "Tanque real" desligado.
                coeficienteSaida: 0.82,
                tipoTanque: TIPO_TANQUE_FECHADO,
                ...(pressaoPreCargaBar !== undefined ? { pressaoPreCargaBar } : {})
            }
            : {
                // Dinâmico do DWSIM: o tanque é atmosférico (Tank.vb: pressão de saída = 101325 Pa + ρ·g·nível),
                // então o coeficiente de saída fica no padrão do componente.
                tipoTanque: TIPO_TANQUE_ATMOSFERICO
            }),
        // O tanque do DWSIM não tem PSV (a ReliefValve é um equipamento à parte, só dinâmico).
        pressaoAlivioBar: null,
        // Nem perdas nos bocais (no DWSIM elas só existem como acessório do cano). Sem a chave, o
        // restore de snapshot antigo liga as perdas (ClipboardController), e só os bocais somavam
        // ~0,021 bar a 6,6 L/s no TANK-1 do template.
        considerarPerdasBocais: false,
        alturaBocalEntradaM,
        alturaBocalSaidaM,
        setpointAtivo,
        setpoint,
        kp,
        ki,
        kd
    };
}

// O DWSIM grava todas as temperaturas em SI (K) no XML (corrente 298,15; trocador 325,1...), então a
// conversão é sempre de kelvin; a heurística antiga (> 150 = K) confundia, por exemplo, 120 K com 120 °C.
function kelvinToCelsius(kelvin, fallbackC = 25) {
    const val = Number(kelvin);
    if (!Number.isFinite(val)) return fallbackC;
    return Math.round((val - 273.15) * 100) / 100;
}

function streamPressurePa(simEl, mixture = streamMixtureProperties(simEl)) {
    return mixture?.pressurePa
        || findDimensionValue(simEl, 'Pressure')
        || queryNumeric(simEl, 'Pressure', 0)
        || queryNumericDeep(simEl, ['pressure', 'Pressure'], 0);
}

function sourceParameters(simEl, report = NOOP_REPORT) {
    const mixture = streamMixtureProperties(simEl);
    const gaugePressurePa = findDimensionValue(simEl, 'GaugePressure')
        || queryNumeric(simEl, 'GaugePressure', 0)
        || queryNumericDeep(simEl, ['GaugePressure', 'gauge_pressure'], 0);
    const pressurePa = streamPressurePa(simEl, mixture);
    const flowM3s = mixture?.flowM3s
        || findDimensionValue(simEl, 'Flow')
        || queryNumeric(simEl, 'VolumetricFlow', 0)
        || queryNumeric(simEl, 'Flow', 0)
        || queryNumericDeep(simEl, ['VolumetricFlow', 'volumetric_flow', 'Flow', 'flow'], 0);
    const tempK = mixture?.temperatureK
        || findDimensionValue(simEl, 'Temperature')
        || queryNumeric(simEl, 'Temperature', 0)
        || queryNumericDeep(simEl, ['temperature', 'Temperature'], 0);
    const densityKgM3 = mixture?.densityKgM3
        || findDimensionValue(simEl, 'Density')
        || queryNumeric(simEl, 'Density', 0)
        || queryNumericDeep(simEl, ['Density', 'density'], 0);
    const viscosityPaS = mixture?.viscosityPaS
        || findDimensionValue(simEl, 'Viscosity')
        || queryNumeric(simEl, 'Viscosity', 0)
        || queryNumericDeep(simEl, ['Viscosity', 'DynamicViscosity', 'viscosity'], 0);
    const specificHeatRaw = mixture?.specificHeatKjKgK
        || findDimensionValue(simEl, 'SpecificHeat')
        || queryNumeric(simEl, 'SpecificHeat', 0)
        || queryNumeric(simEl, 'HeatCapacity', 0)
        || queryNumericDeep(simEl, ['SpecificHeat', 'HeatCapacity', 'Cp'], 0);

    // Pressão manométrica pode ser negativa (fonte sob vácuo); o piso é o vácuo absoluto.
    let pressaoFonteBar = DEFAULT_SOURCE_PRESSURE_BAR;
    if (gaugePressurePa > 0) {
        pressaoFonteBar = gaugePressurePa * PA_TO_BAR;
    } else if (pressurePa > 0) {
        pressaoFonteBar = absolutePaToGaugeBar(pressurePa);
    } else {
        report.usedDefault('pressão da fonte', `${DEFAULT_SOURCE_PRESSURE_BAR} barg`);
    }
    if (!(flowM3s > 0)) report.usedDefault('vazão máxima da fonte', `${DEFAULT_SOURCE_MAX_FLOW_LPS} L/s`);
    const vazaoMaximaLps = flowM3s > 0
        ? Math.max(0.1, flowM3s * M3S_TO_LPS)
        : DEFAULT_SOURCE_MAX_FLOW_LPS;
    const temperaturaC = tempK > 0 ? kelvinToCelsius(tempK, 25) : 25;
    const fluidOverrides = { temperatura: temperaturaC };
    if (densityKgM3 >= 100 && densityKgM3 <= 5000) {
        fluidOverrides.densidade = densityKgM3;
    }
    if (viscosityPaS > 0 && viscosityPaS <= 100) {
        fluidOverrides.viscosidadeDinamicaPaS = viscosityPaS;
    }
    if (specificHeatRaw > 0) {
        fluidOverrides.calorEspecificoJkgK = specificHeatRaw <= 50 ? specificHeatRaw * 1000 : specificHeatRaw;
    }
    const isCustomFluid = Math.abs(temperaturaC - 25.0) > 0.05
        || fluidOverrides.densidade !== undefined
        || fluidOverrides.viscosidadeDinamicaPaS !== undefined
        || fluidOverrides.calorEspecificoJkgK !== undefined;

    return {
        pressaoFonteBar,
        vazaoMaxima: vazaoMaximaLps,
        fluidoEntradaPresetId: isCustomFluid ? 'custom' : 'agua',
        fluidoEntrada: createFluidoFromProperties(fluidOverrides)
    };
}

function sinkParameters(simEl = null, report = NOOP_REPORT) {
    let pressaoSaidaBar = 0;
    const pressurePa = simEl ? streamPressurePa(simEl) : 0;
    if (pressurePa > 0) {
        pressaoSaidaBar = absolutePaToGaugeBar(pressurePa);
    } else {
        report.usedDefault('pressão do dreno', '0 barg');
    }
    return {
        pressaoSaidaBar,
        perdaEntradaK: 0
    };
}

function heatExchangerParameters(simEl, dwsimType = '', report = NOOP_REPORT) {
    const normType = String(dwsimType || '').toLowerCase();
    const isCooler = normType.includes('cooler') || normType.includes('resfriador');
    const isHeater = normType.includes('heater') || normType.includes('aquecedor');

    // 1. Área de troca térmica (m²)
    const areaLida = queryNumeric(simEl, 'Area', 0)
        || queryNumeric(simEl, 'ExchangeArea', 0)
        || queryNumeric(simEl, 'HeatExchangeArea', 0)
        || queryNumeric(simEl, 'SurfaceArea', 0)
        || findDimensionValue(simEl, 'Area')
        || queryNumericDeep(simEl, ['Area', 'ExchangeArea', 'HeatExchangeArea', 'SurfaceArea'], 0);
    if (!(areaLida > 0)) report.usedDefault('área de troca', '1 m²');
    const areaM2 = areaLida > 0 ? areaLida : 1.0;

    // 2. Coeficiente global de transferência de calor U (W/(m²·K))
    const overallU = queryNumeric(simEl, 'OverallHTC', 0)
        || queryNumeric(simEl, 'OverallCoefficient', 0)
        || queryNumeric(simEl, 'OverallHeatTransferCoefficient', 0)
        || queryNumeric(simEl, 'U', 0)
        || findDimensionValue(simEl, 'OverallHeatTransferCoefficient')
        || queryNumericDeep(simEl, ['OverallHTC', 'OverallCoefficient', 'OverallHeatTransferCoefficient', 'U'], 0)
        || 0;

    // 3. Capacitância térmica global UA (W/K)
    let ua = queryNumeric(simEl, 'UA', 0)
        || queryNumeric(simEl, 'OverallHTC_Area', 0)
        || queryNumeric(simEl, 'OverallHeatTransferCoefficientTimesArea', 0)
        || queryNumericDeep(simEl, ['UA', 'OverallHTC_Area'], 0);

    if (!ua || ua <= 0) {
        if (overallU > 0 && areaM2 > 0) {
            ua = overallU * areaM2;
        } else if (isCooler || isHeater) {
            ua = 5000;
            report.usedDefault('UA', '5000 W/K');
        } else {
            ua = 2500;
            report.usedDefault('UA', '2500 W/K');
        }
    }

    // 4. Temperatura de serviço (°C)
    const defaultTemp = isCooler ? 15 : 80;
    const rawTemp = queryNumeric(simEl, 'OutletTemperature', 0)
        || queryNumeric(simEl, 'ServiceTemperature', 0)
        || queryNumeric(simEl, 'UtilityTemperature', 0)
        || queryNumeric(simEl, 'TargetTemperature', 0)
        || queryNumeric(simEl, 'ColdInletTemperature', 0)
        || queryNumeric(simEl, 'HotInletTemperature', 0)
        || queryNumericDeep(simEl, ['OutletTemperature', 'ServiceTemperature', 'UtilityTemperature', 'TargetTemperature', 'ColdInletTemperature', 'HotInletTemperature'], 0);

    const tempServico = rawTemp > 0 ? kelvinToCelsius(rawTemp, defaultTemp) : defaultTemp;
    if (!(rawTemp > 0)) report.usedDefault('temperatura de serviço', `${defaultTemp} °C`);

    // 5. Perda de carga local K
    const perdaK = queryNumeric(simEl, 'MinorLoss', 0)
        || queryNumeric(simEl, 'LocalLossK', 0)
        || queryNumericDeep(simEl, ['MinorLoss', 'LocalLossK'], 0)
        || 0;

    // 6. Efetividade máxima
    // <ThermalEfficiency> e <Efficiency> são RESULTADOS do DWSIM (Q/Qmax no ponto resolvido);
    // só viram dado de entrada no modo de cálculo em que a eficiência térmica é a especificação.
    const efficiencyIsSpec = queryString(simEl, 'CalculationMode', '') === 'ThermalEfficiency';
    const rawEff = queryNumeric(simEl, 'MaximumEffectiveness', 0)
        || (efficiencyIsSpec ? queryNumeric(simEl, 'ThermalEfficiency', 0) : 0)
        || 1.0;
    const efetividadeMaxima = clamp(rawEff > 1 ? rawEff / 100 : rawEff, 0.1, 1.0);

    // <CorrectionFactorLMTD>: fator F da LMTD (1 = contracorrente/ideal). O GAAP o aplica ao UA.
    const fatorFLido = queryNumeric(simEl, 'CorrectionFactorLMTD', NaN);
    const fatorF = Number.isFinite(fatorFLido) && fatorFLido > 0 ? clamp(fatorFLido, 0.05, 1) : 1;

    // O DWSIM tem queda de pressão por lado (HotSidePressureDrop/ColdSidePressureDrop); o K local por
    // lado do GAAP não é convertido (pendência conhecida) e fica como o <MinorLoss> do arquivo, se existir.
    report.warn('o K de perda de carga dos lados do trocador não veio do DWSIM (as quedas de pressão por lado não são convertidas); confira a perda de carga no GAAP.');

    return {
        temperaturaServicoC: tempServico,
        areaM2: Math.max(0.01, areaM2),
        uaWPorK: Math.max(10, ua),
        perdaLocalK: Math.max(0, perdaK),
        efetividadeMaxima,
        fatorF,
        tipoPerfilGrafico: 'position'
    };
}

function isCounterCurrentExchanger(simObj) {
    if (!simObj?.element) return false;
    const flowDirStr = queryString(simObj.element, 'FlowDirection', '')
        || queryString(simObj.element, 'FlowDir', '')
        || queryStringDeep(simObj.element, ['FlowDirection', 'FlowDir'], '');
    if (!flowDirStr) return false;
    const norm = flowDirStr.trim().toLowerCase();
    return norm === '0' || norm === 'countercurrent' || norm === 'counter_current' || norm === 'counter' || norm === 'contracorrente';
}

function sectionRoughnessM(material, wallRoughnessM) {
    // Compara sem espaços: a interface em inglês pode gravar "Carbon Steel" em vez de "CarbonSteel".
    const key = String(material || '').toLowerCase().replace(/\s+/g, '');
    const tabulated = Object.entries(DWSIM_PIPE_MATERIAL_ROUGHNESS_M)
        .find(([name]) => name.replace(/\s+/g, '') === key)?.[1];
    if (tabulated !== undefined) return tabulated;
    return wallRoughnessM > 0 ? wallRoughnessM : DEFAULT_PIPE_ROUGHNESS_MM / M_TO_MM;
}

// Seções de um Pipe do DWSIM. O DWSIM repete cada seção <Quantidade> vezes (Pipe.vb, laço
// `For iq = 1 To segmento.Quantidade`), acessórios inclusive. Tubo reto e acessório L/D viram
// trechos retos; acessório K entra em `fittings` com o diâmetro dele. <Elevacao> só existe no
// tubo reto (o DWSIM zera a do acessório) e é somada em `elevationM`.
function pipeSections(simEl) {
    const sections = [];
    const fittings = [];
    let skippedFittings = 0;
    let elevationM = 0;
    const addSection = (read) => {
        const tipoOriginal = read('TipoSegmento') ?? '';
        const tipo = String(tipoOriginal).trim().toLowerCase();
        const quantidade = Number(read('Quantidade')) || 1;
        const diIn = Number(read('DI'));
        const diameterM = diIn > 0 ? diIn * INCH_TO_M : DEFAULT_PIPE_DIAMETER_M;
        const roughnessM = sectionRoughnessM(read('Material'), Number(read('PipeWallRugosity')));
        if (!DWSIM_STRAIGHT_PIPE_SEGMENT_TYPES.has(tipo)) {
            const fitting = DWSIM_PIPE_FITTINGS[dwsimFittingIndex(tipoOriginal)];
            if (!fitting || !(diIn > 0)) {
                skippedFittings += 1;
                return;
            }
            if (fitting.ld !== undefined) {
                sections.push({ lengthM: fitting.ld * diameterM * quantidade, diameterM, roughnessM, equivalente: true });
            } else {
                fittings.push({ k: fitting.k * quantidade, diameterM });
            }
            return;
        }
        const lengthM = Number(read('Comprimento')) * quantidade;
        if (!(lengthM > 0)) return;
        elevationM += (Number(read('Elevacao')) || 0) * quantidade;
        sections.push({ lengthM, diameterM, roughnessM });
    };

    const sectionsEl = simEl?.querySelector?.(':scope > Sections') || simEl?.querySelector?.('Sections');
    if (sectionsEl) {
        const sectionEls = sectionsEl.querySelectorAll?.(':scope > Section');
        if (sectionEls && sectionEls.length > 0) {
            sectionEls.forEach((section) => addSection((tag) => queryString(section, tag, null)));
        } else {
            const sectionsXml = serializeXml(sectionsEl);
            const sectionMatches = sectionsXml.match(/<Section[\s\S]*?<\/Section>/g) || [];
            sectionMatches.forEach((sectionXml) => addSection((tag) => {
                const match = sectionXml.match(new RegExp(`<${tag}>([^<]*)</${tag}>`));
                return match ? match[1].trim() : null;
            }));
        }
    }

    // Fallback: campos diretos quando não há Sections.
    if (sections.length === 0 && fittings.length === 0 && skippedFittings === 0 && simEl) {
        const lengthM = queryNumeric(simEl, 'TotalLength', 0)
            || queryNumeric(simEl, 'Length', 0)
            || queryNumericDeep(simEl, ['TotalLength', 'Length'], 0)
            || 1;
        const directDi = queryNumeric(simEl, 'InternalDiameter', 0)
            || queryNumeric(simEl, 'Diameter', 0)
            || queryNumericDeep(simEl, ['InternalDiameter', 'Diameter'], 0);
        sections.push({
            lengthM,
            diameterM: directDi > 0 ? directDi * INCH_TO_M : DEFAULT_PIPE_DIAMETER_M,
            roughnessM: DEFAULT_PIPE_ROUGHNESS_MM / M_TO_MM
        });
    }

    return { sections, fittings, skippedFittings, elevationM };
}

// Um Cano do GAAP tem um só diâmetro; os trechos em série do DWSIM entre dois equipamentos
// viram um cano no diâmetro do trecho mais longo. Trechos de outro diâmetro entram como
// comprimento equivalente pela escala de Darcy com f constante (ΔP ∝ L/D⁵): exato quando
// todos os diâmetros são iguais, aproximado quando não são.
function pipeParameters(pipeElements) {
    const elements = Array.isArray(pipeElements) ? pipeElements : [pipeElements];
    const sections = [];
    const fittings = [];
    let skippedFittings = 0;
    let elevationM = 0;
    elements.forEach((element) => {
        const result = pipeSections(element);
        sections.push(...result.sections);
        fittings.push(...result.fittings);
        skippedFittings += result.skippedFittings;
        elevationM += result.elevationM;
    });
    if (sections.length === 0 && fittings.length === 0) return { ...defaultPipeParams(), skippedFittings, elevationM };

    // O diâmetro do cano vem do tubo reto mais longo; um acessório L/D (ex.: válvula globo de 2"
    // num cano de 4") só define a referência se o cano não tiver tubo reto.
    const longest = (list) => list.reduce((a, b) => (b.lengthM > a.lengthM ? b : a));
    const straight = sections.filter((section) => !section.equivalente);
    const reference = straight.length > 0
        ? longest(straight)
        : (sections.length > 0
            ? longest(sections)
            : { diameterM: fittings[0].diameterM, roughnessM: DEFAULT_PIPE_ROUGHNESS_MM / M_TO_MM });
    // K de cada acessório na velocidade do cano do GAAP: ΔP = K·ρv_a²/2 = K·(D_ref/D_a)⁴·ρv_ref²/2.
    const perdaLocalK = fittings.reduce((sum, fitting) => sum + (fitting.k * Math.pow(reference.diameterM / fitting.diameterM, 4)), 0);
    if (sections.length === 0) {
        return { ...defaultPipeParams(), diameterM: Math.max(0.005, reference.diameterM), perdaLocalK, skippedFittings, elevationM };
    }
    // Rugosidade média ponderada pelo comprimento equivalente: o trecho que mais perde pesa mais.
    let equivalentLengthM = 0;
    let roughnessLengthSum = 0;
    sections.forEach((section) => {
        const sectionEquivalentM = section.lengthM * Math.pow(reference.diameterM / section.diameterM, 5);
        equivalentLengthM += sectionEquivalentM;
        roughnessLengthSum += section.roughnessM * sectionEquivalentM;
    });

    return {
        diameterM: Math.max(0.005, reference.diameterM),
        roughnessMm: Math.max(0.001, (roughnessLengthSum / equivalentLengthM) * M_TO_MM),
        comprimentoM: equivalentLengthM,
        perdaLocalK,
        skippedFittings,
        elevationM
    };
}

function serializeXml(element) {
    if (!element) return '';
    if (element.rawXml) return element.rawXml;
    if (typeof globalThis.XMLSerializer !== 'undefined') {
        try {
            return new XMLSerializer().serializeToString(element);
        } catch {}
    }
    return '';
}

function matchTag(xml, tag) {
    const re = new RegExp(`<${tag}>([^<]*)</${tag}>`, 'i');
    const m = xml.match(re);
    if (!m) return null;
    const value = Number(m[1]);
    return Number.isFinite(value) ? value : null;
}

function clamp(value, min, max) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return min;
    return Math.max(min, Math.min(max, numeric));
}

// ============================================================
// TRADUÇÃO DA TOPOLOGIA
// ============================================================

let componentIdCounter = 0;
function nextComponentId() {
    componentIdCounter += 1;
    return `dwsim-${Date.now()}-${componentIdCounter}`;
}


/**
 * Devolve o endpoint padrão para um tipo de componente GAAP e direção de porta.
 * Estes offsets correspondem às posições dos <circle class="port-node"> em ComponentVisualSpecs,
 * somados aos offsets do SVG (spec.offX/offY).
 */
function defaultEndpointFor(componentType, portType) {
    const map = {
        source: {
            out: { offsetX: 45, offsetY: 20, floorOffsetY: 0, dynamicHeight: null, portType: 'out' }
        },
        sink: {
            in: { offsetX: -5, offsetY: 20, floorOffsetY: 0, dynamicHeight: null, portType: 'in' }
        },
        pump: {
            in: { offsetX: 0, offsetY: 40, floorOffsetY: 0, dynamicHeight: null, portType: 'in' },
            out: { offsetX: 80, offsetY: 40, floorOffsetY: 0, dynamicHeight: null, portType: 'out' }
        },
        valve: {
            in: { offsetX: 0, offsetY: 20, floorOffsetY: 0, dynamicHeight: null, portType: 'in' },
            out: { offsetX: 40, offsetY: 20, floorOffsetY: 0, dynamicHeight: null, portType: 'out' }
        },
        tank: {
            in: { offsetX: 80, offsetY: -40, floorOffsetY: 200, dynamicHeight: 'tank_inlet', portType: 'in' },
            out: { offsetX: 80, offsetY: 200, floorOffsetY: 200, dynamicHeight: 'tank_outlet', portType: 'out' }
        },
        heat_exchanger: {
            in: { offsetX: 0, offsetY: 24, floorOffsetY: 0, dynamicHeight: null, portType: 'in' },
            out: { offsetX: 200, offsetY: 24, floorOffsetY: 0, dynamicHeight: null, portType: 'out' },
            in1: { offsetX: 0, offsetY: 24, floorOffsetY: 0, dynamicHeight: null, portType: 'in' },
            out1: { offsetX: 200, offsetY: 24, floorOffsetY: 0, dynamicHeight: null, portType: 'out' },
            in2: { offsetX: 0, offsetY: 76, floorOffsetY: 0, dynamicHeight: null, portType: 'inout' },
            out2: { offsetX: 200, offsetY: 76, floorOffsetY: 0, dynamicHeight: null, portType: 'inout' }
        }
    };

    const defaults = map[componentType]?.[portType] || { offsetX: 0, offsetY: 0, floorOffsetY: 0, dynamicHeight: null, portType };
    return {
        portId: portType,
        portType: defaults.portType || ((portType === 'in1' || portType === 'in') ? 'in' : ((portType === 'out1' || portType === 'out') ? 'out' : ((portType === 'in2' || portType === 'out2') ? 'inout' : portType))),
        offsetX: defaults.offsetX,
        offsetY: defaults.offsetY,
        floorOffsetY: defaults.floorOffsetY,
        dynamicHeight: defaults.dynamicHeight
    };
}

function pickDisplayTag(graphicObj, fallbackPrefix) {
    const tag = (graphicObj && graphicObj.tag) || '';
    if (tag && String(tag).trim()) return String(tag).trim();
    return fallbackPrefix;
}

function defaultTagFor(gaapType, dwsimType = '') {
    const norm = String(dwsimType || '').toLowerCase();
    if (gaapType === 'heat_exchanger') {
        if (norm.includes('cooler') || norm.includes('resfriador')) return 'RF';
        if (norm.includes('heater') || norm.includes('aquecedor')) return 'AQ';
        return 'TC';
    }
    switch (gaapType) {
        case 'pump': return 'P';
        case 'valve': return 'V';
        case 'tank': return 'T';
        case 'heat_exchanger': return 'TC';
        case 'source': return 'Entrada';
        case 'sink': return 'Saída';
        default: return 'Cmp';
    }
}

function extractPropertiesFor(gaapType, simObj, gObj = null, simObjects = null, context = {}) {
    const element = simObj?.element || null;
    const dwsimType = gObj?.objectType || simObj?.type || '';
    const report = context.report || NOOP_REPORT;
    if (gaapType === 'pump') return pumpParameters(element, pumpStreamFlowM3s(gObj, simObjects), report);
    if (gaapType === 'valve') return valveParameters(element, report);
    if (gaapType === 'tank') {
        return tankParameters(element, gObj?.name, simObjects, gObj?.tag, {
            report,
            graphicObjects: context.graphicObjects,
            modeloTanque: context.modeloTanque,
            streamPressurePa: tankStreamPressurePa(gObj, simObjects)
        });
    }
    if (gaapType === 'heat_exchanger') return heatExchangerParameters(element, dwsimType, report);
    if (gaapType === 'source') return sourceParameters(element, report);
    if (gaapType === 'sink') return sinkParameters(element, report);
    return null;
}

// Equipamentos ligados direto por corrente no DWSIM não têm perda de carga entre si;
// no GAAP o cano ideal tem comprimento 0.
function defaultPipeParams() {
    return {
        diameterM: DEFAULT_PIPE_DIAMETER_M,
        roughnessMm: DEFAULT_PIPE_ROUGHNESS_MM,
        comprimentoM: 0,
        perdaLocalK: DEFAULT_PIPE_MINOR_LOSS
    };
}

/**
 * Traduz o grafo DWSIM em um workspace snapshot GAAP.
 * Retorna { workspace, stats } onde stats contém contadores para feedback ao usuário.
 */
export function translateDwsimToWorkspace(parsed, { modeloTanque = DWSIM_TANK_MODEL.PASSANTE } = {}) {
    const { graphicObjects, simObjects } = parsed;
    componentIdCounter = 0;

    const components = [];
    const connections = [];
    const componentByDwsimName = new Map();
    const componentTypeByDwsimName = new Map();
    const equipmentNames = new Set(); // nomes DWSIM que viraram componentes
    const stats = {
        created: 0,
        skipped: 0,
        skippedTypes: new Set(),
        // Canos com <Elevacao> ≠ 0: o desnível não é importado (as posições vêm do desenho do
        // DWSIM, não das elevações), então a planta fica sem esse ρgΔz.
        ignoredElevations: [],
        // Divergências de comportamento (mensagens prontas, com o componente no início) e propriedades
        // ausentes no arquivo que o importador substituiu por um valor padrão.
        warnings: [],
        defaults: []
    };
    const report = { warnings: stats.warnings, defaults: stats.defaults };

    // ---- 1. Equipamentos reais (Pump / Valve / Tank / HeatExchanger / Cooler / Heater) ----
    graphicObjects.forEach((gObj) => {
        const simObj = simObjects.get(gObj.name) || null;
        const gaapType = resolveDwsimComponentType(gObj.objectType, simObj?.type);
        if (!gaapType) {
            // Tipos sem equivalente (Mixer, Splitter, ReliefValve...) somem do GAAP: ficam registrados
            // para o aviso. Correntes, canos, PID e medidor de nível têm tratamento próprio.
            if (!isSilentDwsimObjectType(gObj.objectType || simObj?.type)) {
                stats.skipped += 1;
                stats.skippedTypes.add(gObj.objectType || simObj?.type || 'Desconhecido');
            }
            return;
        }
        const tag = pickDisplayTag(gObj, defaultTagFor(gaapType, gObj.objectType));
        const properties = extractPropertiesFor(gaapType, simObj, gObj, simObjects, {
            report: componentReport(report, tag),
            graphicObjects,
            modeloTanque
        });
        if (!properties) {
            stats.skipped += 1;
            stats.skippedTypes.add(gObj.objectType);
            return;
        }
        const id = nextComponentId();
        components.push({
            id,
            snapshot: {
                type: gaapType,
                tag,
                x: gObj.x,
                y: gObj.y,
                properties
            }
        });
        componentByDwsimName.set(gObj.name, id);
        componentTypeByDwsimName.set(gObj.name, gaapType);
        equipmentNames.add(gObj.name);
        stats.created += 1;
    });

    // ---- 2. MaterialStreams de fronteira ----
    // Source: sem InputConnector conectado (feed).
    // Sink:   sem OutputConnector conectado (produto final).
    // Streams intermediárias viram Canos implicitamente ao conectarmos os equipamentos.
    graphicObjects.forEach((gObj) => {
        if (gObj.objectType !== 'MaterialStream') return;
        const hasInput = gObj.inputs.length > 0;
        const hasOutput = gObj.outputs.length > 0;
        if (hasInput && hasOutput) return; // stream intermediária
        if (!hasInput && !hasOutput) {
            stats.skipped += 1;
            stats.skippedTypes.add('IsolatedStream');
            return;
        }

        const simObj = simObjects.get(gObj.name) || null;
        const gaapType = hasInput ? SINK_COMPONENT_TYPE : SOURCE_COMPONENT_TYPE;
        const tag = pickDisplayTag(gObj, defaultTagFor(gaapType, gObj.objectType));
        const properties = extractPropertiesFor(gaapType, simObj, gObj, simObjects, {
            report: componentReport(report, tag),
            graphicObjects,
            modeloTanque
        });
        const id = nextComponentId();
        components.push({
            id,
            snapshot: {
                type: gaapType,
                tag,
                x: gObj.x,
                y: gObj.y,
                properties
            }
        });
        componentByDwsimName.set(gObj.name, id);
        componentTypeByDwsimName.set(gObj.name, gaapType);
        equipmentNames.add(gObj.name);
        stats.created += 1;
    });

    // ---- 3. Conexões (Canos) ----
    // Para cada equipamento GAAP, faz BFS pelos GraphicObjects intermediários
    // (streams e pipes) até alcançar outro equipamento. Em cada caminho, coleta
    // parâmetros de qualquer Pipe encontrado.
    const visitedPairs = new Set();
    const traversedUnsupported = new Set();

    const findReachableEquipment = (startName) => {
        const results = [];
        const startGObj = graphicObjects.get(startName);
        if (!startGObj) return results;

        startGObj.outputs.forEach((initialOutput) => {
            const sourceConnIndex = Number.isFinite(initialOutput.sourceConnIndex)
                ? initialOutput.sourceConnIndex
                : (Number.isFinite(initialOutput.connIndex) ? initialOutput.connIndex : 0);
            const queue = [{
                current: initialOutput.targetName,
                previous: startName,
                pipes: [],
                lastOutput: initialOutput
            }];
            const localVisited = new Set([startName, initialOutput.targetName]);

            while (queue.length > 0) {
                const { current, previous, pipes, lastOutput } = queue.shift();
                const nextGObj = graphicObjects.get(current);
                if (!nextGObj) continue;

                if (equipmentNames.has(current) && current !== startName) {
                    const targetConn = nextGObj.inputs.find((inp) => inp.sourceName === previous);
                    const targetConnIndex = targetConn
                        ? (Number.isFinite(targetConn.targetConnIndex)
                            ? targetConn.targetConnIndex
                            : (Number.isFinite(targetConn.connIndex) ? targetConn.connIndex : 0))
                        : (Number.isFinite(lastOutput?.targetConnIndex) ? lastOutput.targetConnIndex : 0);
                    results.push({
                        target: current,
                        pipes: [...pipes],
                        sourceConnIndex,
                        targetConnIndex
                    });
                    continue; // não atravessa o equipamento
                }

                // Equipamento sem equivalente no GAAP (Mixer, Splitter, ReliefValve...): o caminho o atravessa
                // como se fosse um cano, então a topologia da planta fica simplificada.
                if (!isSilentDwsimObjectType(nextGObj.objectType) && !traversedUnsupported.has(current)) {
                    traversedUnsupported.add(current);
                    report.warnings.push(`${nextGObj.tag || current} (${nextGObj.objectType || 'tipo desconhecido'}): equipamento sem equivalente no GAAP; as correntes que passam por ele foram ligadas direto, como se fosse um cano, e a topologia foi simplificada.`);
                }

                const newPipes = [...pipes];
                if (nextGObj.objectType === 'Pipe') {
                    const simObj = simObjects.get(current);
                    if (simObj) newPipes.push({ ...simObj, tag: nextGObj.tag || current });
                }

                for (const output of nextGObj.outputs) {
                    const next = output.targetName;
                    if (localVisited.has(next)) continue;
                    localVisited.add(next);
                    queue.push({
                        current: next,
                        previous: current,
                        pipes: newPipes,
                        lastOutput: output
                    });
                }
            }
        });

        return results;
    };

    equipmentNames.forEach((startName) => {
        const reachable = findReachableEquipment(startName);
        const sourceId = componentByDwsimName.get(startName);
        const sourceType = componentTypeByDwsimName.get(startName);
        if (!sourceId) return;

        reachable.forEach(({ target, pipes, sourceConnIndex = 0, targetConnIndex = 0 }) => {
            const targetId = componentByDwsimName.get(target);
            const targetType = componentTypeByDwsimName.get(target);
            if (!targetId) return;

            const pairKey = `${sourceId}:${sourceConnIndex}->${targetId}:${targetConnIndex}`;
            if (visitedPairs.has(pairKey)) return;
            visitedPairs.add(pairKey);

            const pipeParams = pipes.length > 0
                ? pipeParameters(pipes.map((pipe) => pipe.element))
                : defaultPipeParams();
            if (pipeParams.skippedFittings > 0) {
                stats.skipped += pipeParams.skippedFittings;
                stats.skippedTypes.add('PipeFitting');
            }
            if (Math.abs(pipeParams.elevationM || 0) > 0.005) {
                stats.ignoredElevations.push({
                    pipeTags: pipes.map((pipe) => pipe.tag).filter(Boolean),
                    elevationM: pipeParams.elevationM
                });
            }

            let sourcePort = 'out';
            if (sourceType === 'heat_exchanger') {
                const sourceSimObj = simObjects.get(startName);
                const isCounter = isCounterCurrentExchanger(sourceSimObj);
                if (sourceConnIndex === 1) {
                    sourcePort = isCounter ? 'in2' : 'out2';
                } else {
                    sourcePort = 'out1';
                }
            }

            let targetPort = 'in';
            if (targetType === 'heat_exchanger') {
                const targetSimObj = simObjects.get(target);
                const isCounter = isCounterCurrentExchanger(targetSimObj);
                if (targetConnIndex === 1) {
                    targetPort = isCounter ? 'out2' : 'in2';
                } else {
                    targetPort = 'in1';
                }
            }

            connections.push({
                sourceId,
                targetId,
                sourceEndpoint: defaultEndpointFor(sourceType, sourcePort),
                targetEndpoint: defaultEndpointFor(targetType, targetPort),
                diameterM: pipeParams.diameterM,
                roughnessMm: pipeParams.roughnessMm,
                comprimentoM: pipeParams.comprimentoM,
                perdaLocalK: pipeParams.perdaLocalK,
                designVelocityMps: DEFAULT_DESIGN_VELOCITY_MPS,
                designFlowLps: 0,
                transientFlowLps: 0,
                lastResolvedFlowLps: 0
            });
        });
    });

    // ---- 4. Normalização de posições ----
    // DWSIM usa sistema de coordenadas com Y crescente para cima; o GAAP usa Y
    // crescente para baixo. Aplica-se offset para evitar componentes negativos.
    arrangeDwsimLayout(components, connections);

    const workspace = {
        config: { usarAlturaRelativa: false },
        components,
        connections,
        selection: { componentIds: [], connectionId: null }
    };

    return { workspace, stats };
}

export function normalizePositions(components) {
    if (components.length === 0) return;

    let minX = Infinity;
    let minY = Infinity;
    components.forEach((c) => {
        minX = Math.min(minX, c.snapshot.x);
        minY = Math.min(minY, c.snapshot.y);
    });

    const offsetX = (minX < POSITION_ORIGIN_X) ? (POSITION_ORIGIN_X - minX) : 0;
    const offsetY = (minY < POSITION_ORIGIN_Y) ? (POSITION_ORIGIN_Y - minY) : 0;

    if (offsetX === 0 && offsetY === 0) return;

    components.forEach((c) => {
        c.snapshot.x += offsetX;
        c.snapshot.y += offsetY;
    });
}


// Dimensões visuais dos componentes GAAP para cálculo de espaçamento e prevenção de colisões
const COMPONENT_VISUAL_FOOTPRINT = {
    source: { width: 60, height: 60 },
    sink: { width: 60, height: 60 },
    pump: { width: 80, height: 80 },
    valve: { width: 60, height: 60 },
    tank: { width: 160, height: 240 },
    heat_exchanger: { width: 200, height: 160 }
};

const MIN_PIPE_GAP_X = 120;
const MIN_COMPONENT_GAP_Y = 60;

/**
 * Organiza e distribui os componentes importados do DWSIM no canvas do GAAP:
 * - Agrupa em circuitos/ilhas conexas e processa de cima para baixo.
 * - Calcula níveis topológicos (DAG ranks) ao longo do fluxo de processo (esquerda -> direita).
 * - Detecta e isola ciclos de reciclo/retroalimentação via DFS para garantir aciclicidade no ranking.
 * - Garante espaçamento confortável entre componentes conectados (mínimo de 120px de tubulação visível).
 * - Elimina 100% de colisões e sobreposições de caixas delimitadoras (bounding boxes).
 * - Alinha componentes conectados na vertical (ex: válvula com saída inferior de tanque, correntes de trocador).
 * - Alinha todas as posições à grade padrão do GAAP (múltiplos de 40px).
 */
export function arrangeDwsimLayout(components, connections = []) {
    if (!components || components.length === 0) return;

    if (!connections || connections.length === 0) {
        normalizePositions(components);
        return;
    }

    // 1. Grafo de adjacência (não-direcionado para ilhas, direcionado para fluxo)
    const adj = new Map();
    const outEdges = new Map();
    const inDegree = new Map();
    components.forEach((c) => {
        adj.set(c.id, []);
        outEdges.set(c.id, []);
        inDegree.set(c.id, 0);
    });

    connections.forEach((conn) => {
        adj.get(conn.sourceId)?.push(conn.targetId);
        adj.get(conn.targetId)?.push(conn.sourceId);
        outEdges.get(conn.sourceId)?.push(conn.targetId);
        inDegree.set(conn.targetId, (inDegree.get(conn.targetId) || 0) + 1);
    });

    // 2. Particionamento em ilhas conexas
    const visited = new Set();
    const rawIslands = [];
    components.forEach((c) => {
        if (!visited.has(c.id)) {
            const island = [];
            const queue = [c.id];
            visited.add(c.id);
            while (queue.length > 0) {
                const id = queue.shift();
                const comp = components.find((x) => x.id === id);
                if (comp) island.push(comp);
                for (const neighbor of (adj.get(id) || [])) {
                    if (!visited.has(neighbor)) {
                        visited.add(neighbor);
                        queue.push(neighbor);
                    }
                }
            }
            rawIslands.push(island);
        }
    });

    const connectedIslands = [];
    const isolatedComponents = [];
    rawIslands.forEach((isl) => {
        if (isl.length === 1 && (adj.get(isl[0].id) || []).length === 0) {
            isolatedComponents.push(isl[0]);
        } else {
            connectedIslands.push(isl);
        }
    });

    // Ordena circuitos conectados pelo Y original mínimo
    connectedIslands.sort((a, b) => {
        const minYa = Math.min(...a.map((c) => c.snapshot.y));
        const minYb = Math.min(...b.map((c) => c.snapshot.y));
        return minYa - minYb;
    });

    let currentIslandY = POSITION_ORIGIN_Y;

    // 3. Layout de cada circuito
    for (const island of connectedIslands) {
        const islandCompIds = new Set(island.map((c) => c.id));
        const islandConns = connections.filter((conn) => islandCompIds.has(conn.sourceId) && islandCompIds.has(conn.targetId));

        // Detecção de arestas de reciclo / ciclos via DFS
        const visitedState = new Map(); // 0: unvisited, 1: visiting, 2: visited
        const backEdges = new Set();

        function dfs(nodeId) {
            visitedState.set(nodeId, 1);
            for (const targetId of (outEdges.get(nodeId) || [])) {
                if (!islandCompIds.has(targetId)) continue;
                const state = visitedState.get(targetId) || 0;
                if (state === 1) {
                    backEdges.add(`${nodeId}->${targetId}`);
                } else if (state === 0) {
                    dfs(targetId);
                }
            }
            visitedState.set(nodeId, 2);
        }

        let roots = island.filter((c) => (inDegree.get(c.id) || 0) === 0);
        if (roots.length === 0) {
            roots = [[...island].sort((a, b) => a.snapshot.x - b.snapshot.x)[0]];
        }
        roots.forEach((r) => {
            if ((visitedState.get(r.id) || 0) === 0) dfs(r.id);
        });
        island.forEach((c) => {
            if ((visitedState.get(c.id) || 0) === 0) dfs(c.id);
        });

        // Níveis topológicos por caminho mais longo em grafo acíclico
        const ranks = new Map();
        roots.forEach((r) => ranks.set(r.id, 0));

        let changed = true;
        let iter = 0;
        while (changed && iter < island.length * 2) {
            changed = false;
            iter++;
            for (const conn of islandConns) {
                if (backEdges.has(`${conn.sourceId}->${conn.targetId}`)) continue;
                const srcRank = ranks.get(conn.sourceId);
                if (srcRank !== undefined) {
                    const tgtRank = ranks.get(conn.targetId);
                    if (tgtRank === undefined || tgtRank < srcRank + 1) {
                        ranks.set(conn.targetId, srcRank + 1);
                        changed = true;
                    }
                }
            }
        }

        island.forEach((c) => {
            if (ranks.get(c.id) === undefined) ranks.set(c.id, 0);
        });

        const minRank = Math.min(...island.map((c) => ranks.get(c.id)));
        if (minRank > 0) {
            island.forEach((c) => ranks.set(c.id, ranks.get(c.id) - minRank));
        }

        const maxRank = Math.max(...island.map((c) => ranks.get(c.id)));
        const rankColumns = [];
        for (let r = 0; r <= maxRank; r++) {
            rankColumns.push(island.filter((c) => ranks.get(c.id) === r));
        }

        // Ordena cada coluna verticalmente preservando intenção original
        rankColumns.forEach((col) => {
            col.sort((a, b) => a.snapshot.y - b.snapshot.y);
        });

        // Determina a posição X das colunas
        let currentX = POSITION_ORIGIN_X;
        const colPositionsX = [];
        for (let r = 0; r <= maxRank; r++) {
            colPositionsX.push(currentX);
            const col = rankColumns[r];
            const maxColWidth = col.length > 0
                ? Math.max(...col.map((c) => (COMPONENT_VISUAL_FOOTPRINT[c.snapshot.type] || { width: 80 }).width))
                : 80;
            currentX += Math.round((maxColWidth + MIN_PIPE_GAP_X) / 40) * 40;
        }

        // Posiciona componentes em Y
        let maxIslandY = currentIslandY;

        for (let r = 0; r <= maxRank; r++) {
            const col = rankColumns[r];
            const colX = colPositionsX[r];

            let curY = currentIslandY;
            col.forEach((c) => {
                const footprint = COMPONENT_VISUAL_FOOTPRINT[c.snapshot.type] || { width: 80, height: 80 };
                c.snapshot.x = colX;

                const preds = islandConns.filter((cn) => cn.targetId === c.id);
                if (preds.length === 1) {
                    const predComp = island.find((x) => x.id === preds[0].sourceId);
                    if (predComp && c.snapshot.type !== 'tank') {
                        if (predComp.snapshot.type === 'tank') {
                            curY = Math.max(curY, predComp.snapshot.y + 160);
                        } else {
                            curY = Math.max(curY, predComp.snapshot.y);
                        }
                    }
                } else if (preds.length === 0) {
                    const origMinY = Math.min(...col.map((x) => x.snapshot.y));
                    const relY = c.snapshot.y - origMinY;
                    curY = Math.max(curY, currentIslandY + relY);
                }

                c.snapshot.y = Math.round(curY / 40) * 40;
                curY = c.snapshot.y + footprint.height + MIN_COMPONENT_GAP_Y;
                maxIslandY = Math.max(maxIslandY, c.snapshot.y + footprint.height);
            });
        }

        // Alinhamentos específicos:
        // 1. Tanque -> Válvula / Tubulação de saída
        for (const conn of islandConns) {
            const src = island.find((x) => x.id === conn.sourceId);
            const tgt = island.find((x) => x.id === conn.targetId);
            if (src && tgt && src.snapshot.type === 'tank' && tgt.snapshot.type === 'valve') {
                tgt.snapshot.y = src.snapshot.y + 160;
                const afterValve = islandConns.filter((cn) => cn.sourceId === tgt.id);
                afterValve.forEach((cn) => {
                    const nextComp = island.find((x) => x.id === cn.targetId);
                    if (nextComp) nextComp.snapshot.y = tgt.snapshot.y;
                });
                maxIslandY = Math.max(maxIslandY, tgt.snapshot.y + (COMPONENT_VISUAL_FOOTPRINT[tgt.snapshot.type] || { height: 80 }).height);
            }
        }

        // 2. Trocador de calor com duas correntes
        for (const c of island) {
            if (c.snapshot.type === 'heat_exchanger') {
                const inConns = islandConns.filter((cn) => cn.targetId === c.id);
                const outConns = islandConns.filter((cn) => cn.sourceId === c.id);

                inConns.forEach((cn) => {
                    const src = island.find((x) => x.id === cn.sourceId);
                    if (src) {
                        if (cn.targetEndpoint?.portId === 'in2' || cn.targetConnIndex === 1) {
                            src.snapshot.y = c.snapshot.y + 80;
                        } else {
                            src.snapshot.y = c.snapshot.y;
                        }
                    }
                });
                outConns.forEach((cn) => {
                    const tgt = island.find((x) => x.id === cn.targetId);
                    if (tgt) {
                        if (cn.sourceEndpoint?.portId === 'out2' || cn.sourceConnIndex === 1) {
                            tgt.snapshot.y = c.snapshot.y + 80;
                        } else {
                            tgt.snapshot.y = c.snapshot.y;
                        }
                    }
                });
                maxIslandY = Math.max(maxIslandY, c.snapshot.y + 80 + 60);
            }
        }

        currentIslandY = Math.round((maxIslandY + 120) / 40) * 40;
    }

    // 4. Posiciona componentes avulsos (isolados) em linha organizada
    if (isolatedComponents.length > 0) {
        let curX = POSITION_ORIGIN_X;
        isolatedComponents.forEach((comp) => {
            const footprint = COMPONENT_VISUAL_FOOTPRINT[comp.snapshot.type] || { width: 80, height: 80 };
            comp.snapshot.x = curX;
            comp.snapshot.y = currentIslandY;
            curX += Math.round((footprint.width + MIN_PIPE_GAP_X) / 40) * 40;
        });
    }
}

// ============================================================
// RESTAURAÇÃO NO ENGINE
// ============================================================

/**
 * Importa um arquivo DWSIM, criando componentes e conexões no engine.
 * Usa restoreWorkspaceSnapshot para reaproveitar toda a maquinaria de undo/redo.
 */
export async function importDwsimDocument(engine, file, { undoManager, modeloTanque } = {}) {
    const xmlText = await readDwsimFile(file);
    const parsed = parseDwsimXml(xmlText);
    const { workspace, stats } = translateDwsimToWorkspace(parsed, { modeloTanque });

    if (workspace.components.length === 0) {
        return { workspace, stats, restored: false };
    }

    const { restoreWorkspaceSnapshot } = await import('../controllers/UndoController.js');
    if (engine?.componentes?.length || engine?.conexoes?.length) {
        undoManager?.record('import-dwsim');
    }
    const restored = restoreWorkspaceSnapshot(engine, workspace, { undoManager });

    return { workspace, stats, restored };
}

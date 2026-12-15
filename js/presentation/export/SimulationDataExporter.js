import { BombaLogica } from '../../domain/components/BombaLogica.js';
import { DrenoLogico } from '../../domain/components/DrenoLogico.js';
import { FonteLogica } from '../../domain/components/FonteLogica.js';
import { TanqueLogico } from '../../domain/components/TanqueLogico.js';
import { TrocadorCalorLogico } from '../../domain/components/TrocadorCalorLogico.js';
import { ValvulaLogica } from '../../domain/components/ValvulaLogica.js';
import { getFluidVisualStyle } from '../../infrastructure/rendering/FluidVisualStyle.js';
import {
    calculateConnectionResidenceTimeS,
    calculateTankResidenceTimeS
} from '../../domain/services/ResidenceTime.js';
import { FLUID_PRESETS } from '../../application/config/FluidPresets.js';
import { getFluidNameVariants, isEnglishLanguage, translateFluidName, translateLiteral } from '../i18n/LanguageManager.js';
import { resolvePipePressureProfile } from '../monitoring/PipePressureProfile.js';
import { resolveSinkPressureProfile } from '../monitoring/SinkPressureProfile.js';
import { formatUnitValue, getUnitPreferences, getUnitSymbol } from '../units/DisplayUnits.js';

const EXPORT_METADATA_COLUMNS = [
    'Data da exportação',
    'Altura relativa',
    'Tanque real',
    'Tempo simulado (s)',
    'Regime permanente',
    'Regime permanente desde (s)'
];

// Tipo de cada coluna de pressão em bar, declarado explicitamente (sem inferir pelo nome da coluna):
// 'gauge' = manométrica (segue a unidade de pressão escolhida), 'absolute' = absoluta já na base
// (vapor e atmosférica: só o fator da unidade, rótulo absoluto sem sufixo) e 'difference' = ΔP/carga (só o fator).
export const PRESSURE_COLUMN_KINDS = Object.freeze({
    'Pressão de entrada atual (bar)': 'gauge',
    'Pressão de saída atual (bar)': 'gauge',
    'Pressão de alimentação (bar)': 'gauge',
    'Pressão de vapor (bar)': 'absolute',
    'Pressão atmosférica (bar)': 'absolute',
    'Pressão de descarga (bar)': 'gauge',
    'Pressão final da rede (bar)': 'gauge',
    'Queda na entrada da saída (bar)': 'difference',
    'Pressão máxima da bomba (bar)': 'difference',
    'Carga gerada (bar)': 'difference',
    'Pressão de sucção (bar)': 'gauge',
    'Pressão de descarga da bomba (bar)': 'gauge',
    'Queda de pressão na válvula (bar)': 'difference',
    'Queda de pressão no trocador (bar)': 'difference',
    'Queda de pressão na Corrente 2 (bar)': 'difference',
    'Pré-carga do gás (bar)': 'gauge',
    'Pressão de alívio da PSV (bar)': 'gauge',
    'Pressão no fundo do tanque (bar)': 'gauge',
    'Delta P no Cano (bar)': 'difference',
    'Perda total (bar)': 'difference',
    'Pressão na origem (bar)': 'gauge',
    'Pressão de chegada (bar)': 'gauge',
    'Contrapressão (bar)': 'gauge'
});

const PRESSURE_KIND_CATEGORY = Object.freeze({
    gauge: 'pressure',
    absolute: 'pressureBaseAbs',
    difference: 'pressureDiff'
});

export const COMPONENT_COLUMNS = [
    'Nome do componente',
    'Tipo do componente',
    'ID',
    'Posição X',
    'Posição Y',
    'Entradas conectadas',
    'Saídas conectadas',
    'Diâmetro de conexão (m)',
    'Pressão de entrada atual (bar)',
    'Pressão de saída atual (bar)',
    'Vazão de entrada atual (L/s)',
    'Vazão de saída atual (L/s)',
    'Pressão de alimentação (bar)',
    'Vazão máxima da fonte (L/s)',
    'Vazão máxima especificada em',
    'Vazão máxima da fonte (kg/s)',
    'Vazão máxima da fonte (mol/s)',
    'Massa molar do fluido (g/mol)',
    'Vazão entregue pela fonte (L/s)',
    'Preset do fluido',
    'Nome do fluido',
    'Densidade do fluido (kg/m³)',
    'Temperatura do fluido (°C)',
    'Viscosidade dinâmica (Pa.s)',
    'Calor específico (J/kg.K)',
    'Pressão de vapor (bar)',
    'Pressão atmosférica (bar)',
    'Cor visual do fluido',
    'Pressão de descarga (bar)',
    'Pressão final da rede (bar)',
    'Queda na entrada da saída (bar)',
    'Perda de entrada K',
    'Geometria do bocal ativa',
    'Vazão recebida (L/s)',
    'Bomba ligada',
    'Tipo de curva da bomba',
    'Acionamento desejado (%)',
    'Acionamento efetivo (%)',
    'Vazão nominal da bomba (L/s)',
    'Pressão máxima da bomba (bar)',
    'Eficiência hidráulica nominal',
    'Eficiência atual',
    'NPSHr referência (m)',
    'NPSH requerido (m)',
    'NPSH disponível (m)',
    'Margem NPSH (m)',
    'Fator de cavitação',
    'Tempo de rampa (s)',
    'Carga gerada (bar)',
    'Pressão de sucção (bar)',
    'Pressão de descarga da bomba (bar)',
    'Potência hidráulica da bomba (kW)',
    'Potência no eixo da bomba (kW)',
    'Potência no shutoff / potência no BEP',
    'Delta T pelas perdas da bomba (°C)',
    'Condição térmica da bomba',
    'Válvula aberta',
    'Abertura desejada (%)',
    'Abertura efetiva (%)',
    'Coeficiente Cv',
    'Unidade do coeficiente da válvula',
    'Coeficiente exibido da válvula',
    'Coeficiente Kv',
    'Coeficiente de perda K',
    'Perda de estrangulamento ativa',
    'K físico do Cv efetivo',
    'K de estrangulamento aplicado',
    'K total efetivo da válvula',
    'Perfil da válvula',
    'Característica da válvula',
    'Tabela da característica (%)',
    'Rangeabilidade',
    'Tempo de curso (s)',
    'Queda de pressão na válvula (bar)',
    'Temperatura de serviço do trocador (°C)',
    'UA do trocador (W/K)',
    'Perda local do trocador K',
    'Efetividade máxima do trocador',
    'Volume interno por corrente do trocador (L)',
    'Efetividade atual do trocador',
    'Temperatura de entrada do trocador (°C)',
    'Temperatura de saída do trocador (°C)',
    'Temperatura de entrada 2 do trocador (°C)',
    'Temperatura de saída 2 do trocador (°C)',
    'Delta T do trocador (°C)',
    'Delta T 2 do trocador (°C)',
    'Carga térmica do trocador (W)',
    'Vazão no trocador (L/s)',
    'Vazão na Corrente 1 (L/s)',
    'Vazão na Corrente 2 (L/s)',
    'Queda de pressão no trocador (bar)',
    'Queda de pressão na Corrente 2 (bar)',
    'Capacidade máxima do tanque (L)',
    'Volume atual do tanque (L)',
    'Nível do tanque (%)',
    'Altura útil do tanque (m)',
    'Altura líquida atual (m)',
    'Elevação do bocal de entrada (m)',
    'Elevação do bocal de saída (m)',
    'Coeficiente de descarga do tanque',
    'Perdas nos bocais do tanque ativas',
    'Coluna de líquido do tanque ativa',
    'Tipo de tanque',
    'Pré-carga do gás (bar)',
    'Vazão de transbordo do tanque (L/s)',
    'Pressão de alívio da PSV (bar)',
    'Vazão de alívio do tanque (L/s)',
    'Pressão no fundo do tanque (bar)',
    'Vazão de entrada do tanque (L/s)',
    'Vazão de saída do tanque (L/s)',
    'Tempo de residência do tanque (s)',
    'Fluido no tanque',
    'Densidade do fluido no tanque (kg/m³)',
    'Temperatura do fluido no tanque (°C)',
    'Viscosidade do fluido no tanque (Pa.s)',
    'Cor visual do fluido no tanque',
    'Set point ativo',
    'Set point (%)',
    'Ganho proporcional Kp',
    'Ganho integral Ki',
    'Ganho derivativo Kd',
    'Alerta de saturação ativo'
];

export const CONNECTION_COLUMNS = [
    'Nome do Cano',
    'Componente de origem',
    'Tipo de origem',
    'Componente de destino',
    'Tipo de destino',
    'ID da conexão',
    'ID de origem',
    'ID de destino',
    'Diâmetro interno (m)',
    'Rugosidade absoluta (mm)',
    'Comprimento extra (m)',
    'Perda local K',
    'Velocidade desejada (m/s)',
    'Vazão de referência (L/s)',
    'Vazão atual (L/s)',
    'Vazão alvo (L/s)',
    'Velocidade atual (m/s)',
    'Delta P no Cano (bar)',
    'Perda total (bar)',
    'Pressão na origem (bar)',
    'Pressão de chegada (bar)',
    'Contrapressão (bar)',
    'Comprimento hidráulico total (m)',
    'Comprimento reto/esquemático (m)',
    'Desnível hidráulico (m)',
    'Tempo de residência no Cano (s)',
    'Tempo de resposta (s)',
    'Reynolds',
    'Fator de atrito Darcy',
    'Rugosidade relativa',
    'Regime',
    'Fluido no Cano',
    'Densidade do fluido (kg/m³)',
    'Temperatura do fluido (°C)',
    'Viscosidade do fluido (Pa.s)',
    'Cor visual do fluido'
];

const EXPORT_LABELS_EN = {
    'Exportação de Dados - GAAP Virtual Lab': 'Data Export - GAAP Virtual Lab',
    'Resumo da exportação': 'Export summary',
    Componentes: 'Components',
    Conexões: 'Connections',
    'Data da exportação': 'Export date',
    'Altura relativa': 'Relative height',
    'Tanque real': 'Real tank',
    'Nome do componente': 'Component name',
    'Tipo do componente': 'Component type',
    'Posição X': 'X position',
    'Posição Y': 'Y position',
    'Entradas conectadas': 'Connected inputs',
    'Saídas conectadas': 'Connected outputs',
    'Diâmetro de conexão': 'Connection diameter',
    'Pressão de entrada atual': 'Current inlet pressure',
    'Pressão de saída atual': 'Current outlet pressure',
    'Vazão de entrada atual': 'Current inlet flow',
    'Vazão de saída atual': 'Current outlet flow',
    'Pressão de alimentação': 'Feed pressure',
    'Vazão máxima da fonte': 'Maximum source flow',
    'Vazão máxima especificada em': 'Maximum flow specified as',
    'Massa molar do fluido': 'Fluid molar mass',
    Volumétrica: 'Volumetric',
    Mássica: 'Mass',
    'Vazão entregue pela fonte': 'Flow delivered by source',
    'Preset do fluido': 'Fluid preset',
    'Nome do fluido': 'Fluid name',
    'Densidade do fluido': 'Fluid density',
    'Temperatura do fluido': 'Fluid temperature',
    'Viscosidade dinâmica': 'Dynamic viscosity',
    'Calor específico': 'Specific heat',
    'Pressão de vapor': 'Vapor pressure',
    'Pressão atmosférica': 'Atmospheric pressure',
    'Cor visual do fluido': 'Fluid visual color',
    'Pressão de descarga': 'Discharge pressure',
    'Pressão final da rede': 'Final network pressure',
    'Queda na entrada da saída': 'Outlet inlet pressure drop',
    'Perda de entrada K': 'Inlet loss K',
    'Geometria do bocal ativa': 'Nozzle geometry active',
    'Vazão recebida': 'Received flow',
    'Bomba ligada': 'Pump on',
    'Tipo de curva da bomba': 'Pump curve type',
    'Acionamento desejado': 'Target drive',
    'Acionamento efetivo': 'Effective drive',
    'Vazão nominal da bomba': 'Pump nominal flow',
    'Pressão máxima da bomba': 'Pump maximum pressure',
    'Eficiência hidráulica nominal': 'Nominal hydraulic efficiency',
    'Eficiência atual': 'Current efficiency',
    'NPSHr referência': '',
    'NPSH requerido': 'Required NPSH',
    'NPSH disponível': 'Avaiable NPSH',
    'Margem NPSH': 'NPSH margin',
    'Fator de cavitação': 'Cavitation factor',
    'Tempo de rampa': 'Ramp time',
    'Carga gerada': 'Generated head',
    'Potência hidráulica da bomba': 'Pump hydraulic power',
    'Potência no eixo da bomba': 'Pump shaft power',
    'Potência no shutoff / potência no BEP': 'Shutoff power / BEP power',
    'Delta T pelas perdas da bomba': 'Delta T from pump losses',
    'Condição térmica da bomba': 'Pump thermal condition',
    'Pressão de sucção': 'Suction pressure',
    'Pressão de descarga da bomba': 'Pump discharge pressure',
    'Válvula aberta': 'Valve open',
    'Abertura desejada': 'Target opening',
    'Abertura efetiva': 'Effective opening',
    'Coeficiente Cv': 'Cv coefficient',
    'Unidade do coeficiente da válvula': 'Valve coefficient unit',
    'Coeficiente exibido da válvula': 'Displayed valve coefficient',
    'Coeficiente Kv': 'Kv coefficient',
    'Coeficiente de perda K': 'K loss coefficient',
    'Perda de estrangulamento ativa': 'Throttling loss active',
    'K físico do Cv efetivo': 'Physical K from effective Cv',
    'K de estrangulamento aplicado': 'Applied throttling K',
    'K total efetivo da válvula': 'Total effective valve K',
    'Perfil da válvula': 'Valve profile',
    'Característica da válvula': 'Valve characteristic',
    'Tabela da característica': 'Characteristic table',
    Rangeabilidade: 'Rangeability',
    'Tempo de curso': 'Stroke time',
    'Queda de pressão na válvula': 'Valve pressure drop',
    'Temperatura de serviço do trocador': 'Heat exchanger service temperature',
    'UA do trocador': 'Heat exchanger UA',
    'Perda local do trocador K': 'Heat exchanger local loss K',
    'Efetividade máxima do trocador': 'Heat exchanger maximum effectiveness',
    'Volume interno por corrente do trocador': 'Heat exchanger holdup volume per stream',
    'Pré-carga do gás': 'Gas pre-charge',
    'Vazão de transbordo do tanque': 'Tank overflow flow',
    'Pressão de alívio da PSV': 'PSV relief pressure',
    'Vazão de alívio do tanque': 'Tank relief flow',
    'Tempo simulado': 'Simulated time',
    'Regime permanente': 'Steady state',
    'Regime permanente desde': 'Steady state since',
    'Efetividade atual do trocador': 'Heat exchanger current effectiveness',
    'Temperatura de entrada do trocador': 'Heat exchanger inlet temperature',
    'Temperatura de saída do trocador': 'Heat exchanger outlet temperature',
    'Temperatura de entrada 2 do trocador': 'Heat exchanger stream 2 inlet temperature',
    'Temperatura de saída 2 do trocador': 'Heat exchanger stream 2 outlet temperature',
    'Delta T do trocador': 'Heat exchanger delta T',
    'Delta T 2 do trocador': 'Heat exchanger stream 2 delta T',
    'Carga térmica do trocador': 'Heat exchanger thermal duty',
    'Vazão no trocador': 'Heat exchanger total flow',
    'Vazão na Corrente 1': 'Heat exchanger stream 1 flow',
    'Vazão na Corrente 2': 'Heat exchanger stream 2 flow',
    'Queda de pressão no trocador': 'Heat exchanger pressure drop',
    'Queda de pressão na Corrente 2': 'Heat exchanger stream 2 pressure drop',
    'Capacidade máxima do tanque': 'Tank maximum capacity',
    'Volume atual do tanque': 'Tank current volume',
    'Nível do tanque': 'Tank level',
    'Altura útil do tanque': 'Tank useful height',
    'Altura líquida atual': 'Current liquid height',
    'Elevação do bocal de entrada': 'Inlet nozzle elevation',
    'Elevação do bocal de saída': 'Outlet nozzle elevation',
    'Coeficiente de descarga do tanque': 'Tank discharge coefficient',
    'Perdas nos bocais do tanque ativas': 'Tank nozzle losses active',
    'Coluna de líquido do tanque ativa': 'Tank liquid column active',
    'Pressão no fundo do tanque': 'Tank bottom pressure',
    'Vazão de entrada do tanque': 'Tank inlet flow',
    'Vazão de saída do tanque': 'Tank outlet flow',
    'Tempo de residência do tanque': 'Tank residence time',
    'Fluido no tanque': 'Fluid in tank',
    'Densidade do fluido no tanque': 'Tank fluid density',
    'Temperatura do fluido no tanque': 'Tank fluid temperature',
    'Viscosidade do fluido no tanque': 'Tank fluid viscosity',
    'Cor visual do fluido no tanque': 'Tank fluid visual color',
    'Set point ativo': 'Set point active',
    'Set point': 'Set point',
    'Ganho proporcional Kp': 'Proportional gain Kp',
    'Ganho integral Ki': 'Integral gain Ki',
    'Ganho derivativo Kd': 'Derivative gain Kd',
    'Alerta de saturação ativo': 'Saturation alert active',
    'Nome do Cano': 'Line name',
    'Componente de origem': 'Source component',
    'Tipo de origem': 'Source type',
    'Componente de destino': 'Target component',
    'Tipo de destino': 'Target type',
    'ID da conexão': 'Connection ID',
    'ID de origem': 'Source ID',
    'ID de destino': 'Target ID',
    'Diâmetro interno': 'Internal diameter',
    'Rugosidade absoluta': 'Absolute roughness',
    'Comprimento extra': 'Extra length',
    'Perda local K': 'Local loss K',
    'Velocidade desejada': 'Target velocity',
    'Vazão de referência': 'Reference flow',
    'Vazão atual': 'Current flow',
    'Vazão alvo': 'Target flow',
    'Velocidade atual': 'Current velocity',
    'Delta P no Cano': 'Line delta P',
    'Perda total': 'Total loss',
    'Pressão na origem': 'Source pressure',
    'Pressão de chegada': 'Arrival pressure',
    Contrapressão: 'Backpressure',
    'Comprimento hidráulico total': 'Total hydraulic length',
    'Comprimento reto/esquemático': 'Straight/schematic length',
    'Desnível hidráulico': 'Hydraulic elevation difference',
    'Tempo de residência no Cano': 'Line residence time',
    'Tempo de resposta': 'Response time',
    'Fator de atrito Darcy': 'Darcy friction factor',
    'Rugosidade relativa': 'Relative roughness',
    Regime: 'Regime',
    'Fluido no Cano': 'Fluid in line',
    'Viscosidade do fluido': 'Fluid viscosity'
};

const PUMP_THERMAL_CONDITION_LABELS = Object.freeze({
    ok: 'Normal',
    shutoff: 'Shutoff (ligada sem vazão)',
    aquecimento: 'Abaixo da vazão mínima térmica'
});

const EXPORT_VALUE_TRANSLATIONS_EN = {
    'Shutoff (ligada sem vazão)': 'Shutoff (running with no flow)',
    'Abaixo da vazão mínima térmica': 'Below thermal minimum flow',
    Normal: 'Normal',
    Sim: 'Yes',
    Não: 'No',
    Ligada: 'Enabled',
    Desligada: 'Disabled',
    Ligado: 'Enabled',
    Desligado: 'Disabled',
    Entrada: 'Inlet',
    Saída: 'Outlet',
    Bomba: 'Pump',
    Válvula: 'Valve',
    'Trocador de calor': 'Heat exchanger',
    Tanque: 'Tank',
    Componente: 'Component',
    agua: 'Water',
    oleo_leve: 'ISO VG 32 oil',
    glicol_30: 'Ethylene glycol 30%',
    custom: 'Custom',
    equal_percentage: 'Equal percentage',
    linear: 'Linear',
    quick_opening: 'Quick opening',
    table: 'Table',
    'ΔP fixo': 'Fixed ΔP',
    Curva: 'Curve'
};

const LOCALIZED_VALUE_COLUMNS = new Set([
    'Vazão máxima especificada em',
    'Preset do fluido',
    'Altura relativa',
    'Tanque real',
    'Regime permanente',
    'Tipo de tanque',
    'Tipo do componente',
    'Tipo de origem',
    'Tipo de destino',
    'Preset do fluido',
    'Bomba ligada',
    'Tipo de curva da bomba',
    'Condição térmica da bomba',
    'Válvula aberta',
    'Set point ativo',
    'Alerta de saturação ativo',
    'Perfil da válvula',
    'Característica da válvula',
    'Regime'
]);

const FLUID_NAME_COLUMNS = new Set([
    'Nome do fluido',
    'Fluido no tanque',
    'Fluido no Cano'
]);

function numberValue(value, digits = null) {
    const numericValue = Number(value);
    if (!Number.isFinite(numericValue)) return '';
    return digits === null ? numericValue : numericValue.toFixed(digits);
}

function decimalPlaces(value) {
    const text = String(value ?? '');
    const [, decimals = ''] = text.split('.');
    return decimals.length || null;
}

function translateExportLabel(label) {
    if (!isEnglishLanguage()) return label;
    return EXPORT_LABELS_EN[label] || translateLiteral(label);
}

function translateExportValue(value) {
    if (!isEnglishLanguage()) return value;
    return EXPORT_VALUE_TRANSLATIONS_EN[value] || translateLiteral(value);
}

function translateGeneratedLineName(value) {
    if (!isEnglishLanguage()) return value;
    const match = String(value ?? '').match(/^Cano\s+(\d+)$/);
    return match ? `Line ${match[1]}` : value;
}

function splitTrailingUnit(label) {
    const match = String(label).match(/^(.+?)\s+\(([^)]+)\)$/);
    if (!match) return null;
    return {
        base: match[1],
        unit: match[2]
    };
}

export function getUnitRule(column) {
    if (column.includes('(L/s)')) return { category: 'flow', sourceToBase: (value) => value };
    if (column.includes('(bar)')) {
        // Coluna de pressão sem tipo declarado em PRESSURE_COLUMN_KINDS cai em manométrica (um teste garante
        // que toda coluna em bar das tabelas está declarada).
        const kind = PRESSURE_COLUMN_KINDS[column] || 'gauge';
        return { category: PRESSURE_KIND_CATEGORY[kind], sourceToBase: (value) => value };
    }
    if (column.includes('(mm)')) return { category: 'length', sourceToBase: (value) => value / 1000 };
    if (column.includes('(m)')) return { category: 'length', sourceToBase: (value) => value };
    if (column.includes('(L)')) return { category: 'volume', sourceToBase: (value) => value };
    if (column.includes('(°C)')) {
        return {
            category: 'temperature',
            sourceToBase: (value) => value,
            isDelta: column.includes('Delta T')
        };
    }

    return null;
}

function displayColumnName(column) {
    const unitParts = splitTrailingUnit(column);
    const rule = getUnitRule(column);
    if (unitParts) {
        const unitSymbol = rule ? getUnitSymbol(rule.category) : unitParts.unit;
        return `${translateExportLabel(unitParts.base)} (${unitSymbol})`;
    }

    return translateExportLabel(column);
}

function formatTemperatureDelta(value, digits) {
    const numericValue = Number(value);
    if (!Number.isFinite(numericValue)) return '';

    const convertedValue = getUnitPreferences().temperature === 'f'
        ? numericValue * (9 / 5)
        : numericValue;

    return convertedValue.toFixed(digits ?? 2);
}

function displayCellValue(column, value) {
    const rule = getUnitRule(column);
    if (value === '') return value;

    if (column === 'Nome do Cano') return translateGeneratedLineName(value);
    if (FLUID_NAME_COLUMNS.has(column)) return translateFluidName(value);
    if (LOCALIZED_VALUE_COLUMNS.has(column)) return translateExportValue(value);

    if (!rule) return value;

    const numericValue = Number(value);
    if (!Number.isFinite(numericValue)) return value;

    const digits = decimalPlaces(value);
    if (rule.isDelta) return formatTemperatureDelta(numericValue, digits);
    return formatUnitValue(rule.category, rule.sourceToBase(numericValue), digits);
}

function displayUnitRows(rows) {
    return rows.map((row) => Object.fromEntries(
        Object.entries(row).map(([column, value]) => [
            displayColumnName(column),
            displayCellValue(column, value)
        ])
    ));
}

function displayUnitColumns(columns) {
    return columns.map((column) => displayColumnName(column));
}

function booleanValue(value) {
    return value ? 'Sim' : 'Não';
}

function heightModeValue(value) {
    return value ? 'Ligada' : 'Desligada';
}

function buildExportMetadataRows(engine, timestamp) {
    const steadyState = engine?.getSteadyStateStatus?.();
    return [{
        'Data da exportação': timestamp.toLocaleString('pt-BR'),
        'Altura relativa': heightModeValue(engine?.usarAlturaRelativa === true),
        // Toggle "Tanque real (colchão de gás)"; desligado, o vaso fechado é passante (DWSIM).
        'Tanque real': engine?.usarTanqueReal === true ? 'Ligado' : 'Desligado',
        'Tempo simulado (s)': numberValue(engine?.elapsedTime || 0, 3),
        'Regime permanente': booleanValue(steadyState?.steady === true),
        'Regime permanente desde (s)': steadyState?.steady === true ? numberValue(steadyState.steadySinceS, 3) : ''
    }];
}

function listTags(components = []) {
    return components.map((component) => component?.tag || component?.id).filter(Boolean).join(', ');
}

function getComponentType(component) {
    if (component instanceof FonteLogica) return 'Entrada';
    if (component instanceof DrenoLogico) return 'Saída';
    if (component instanceof BombaLogica) return 'Bomba';
    if (component instanceof ValvulaLogica) return 'Válvula';
    if (component instanceof TrocadorCalorLogico) return 'Trocador de calor';
    if (component instanceof TanqueLogico) return 'Tanque';
    return 'Componente';
}

function assignFluidColumns(row, prefix, fluid) {
    if (!fluid) return;

    row[`${prefix}Nome do fluido`] = fluid.nome || '';
    row[`${prefix}Densidade do fluido (kg/m³)`] = numberValue(fluid.densidade, 3);
    row[`${prefix}Temperatura do fluido (°C)`] = numberValue(fluid.temperatura, 3);
    row[`${prefix}Viscosidade dinâmica (Pa.s)`] = numberValue(fluid.viscosidadeDinamicaPaS, 6);
    row[`${prefix}Calor específico (J/kg.K)`] = numberValue(fluid.calorEspecificoJkgK, 3);
    row[`${prefix}Pressão de vapor (bar)`] = numberValue(fluid.pressaoVaporBar, 5);
    row[`${prefix}Pressão atmosférica (bar)`] = numberValue(fluid.pressaoAtmosfericaBar, 5);
    row[`${prefix}Cor visual do fluido`] = getFluidVisualStyle(fluid).stroke;
}

function buildBaseComponentRow(component) {
    return {
        'Nome do componente': component.tag || '',
        'Tipo do componente': getComponentType(component),
        ID: component.id || '',
        'Posição X': numberValue(component.x, 2),
        'Posição Y': numberValue(component.y, 2),
        'Entradas conectadas': listTags(component.inputs),
        'Saídas conectadas': listTags(component.outputs),
        'Diâmetro de conexão (m)': numberValue(component.diametroConexaoM, 5),
        'Pressão de entrada atual (bar)': numberValue(component.pressaoEntradaAtualBar, 5),
        'Pressão de saída atual (bar)': numberValue(component.pressaoSaidaAtualBar, 5),
        'Vazão de entrada atual (L/s)': numberValue(component.estadoHidraulico?.entradaVazaoLps, 5),
        'Vazão de saída atual (L/s)': numberValue(component.estadoHidraulico?.saidaVazaoLps, 5)
    };
}

// Nome do preset (não o id interno), com a mesma regra do painel: id salvo de um preset cujo fluido
// não tem mais o nome dele (arquivo antigo) conta como personalizado.
function describeFluidPreset(component) {
    const presetId = component.fluidoEntradaPresetId;
    if (!presetId) return '';
    const preset = FLUID_PRESETS[presetId];
    const fluidName = String(component.fluidoEntrada?.nome || '').trim();
    if (preset && getFluidNameVariants(preset.nome).some((name) => String(name || '').trim() === fluidName)) {
        return preset.nome;
    }
    return 'Personalizado';
}

const SOURCE_FLOW_MODE_EXPORT_LABELS = Object.freeze({
    volumetrica: 'Volumétrica',
    massica: 'Mássica',
    molar: 'Molar'
});

function buildComponentRow(component, engine = null) {
    const row = buildBaseComponentRow(component);

    if (component instanceof FonteLogica) {
        row['Pressão de alimentação (bar)'] = numberValue(component.pressaoFonteBar, 5);
        row['Vazão máxima da fonte (L/s)'] = numberValue(component.vazaoMaxima, 5);
        row['Vazão máxima especificada em'] = SOURCE_FLOW_MODE_EXPORT_LABELS[component.getModoVazaoMaxima()] ?? '';
        // null (sem massa molar) vira célula vazia, não 0.
        row['Vazão máxima da fonte (kg/s)'] = numberValue(component.getVazaoMaximaNoModo('massica') ?? NaN, 5);
        row['Vazão máxima da fonte (mol/s)'] = numberValue(component.getVazaoMaximaNoModo('molar') ?? NaN, 5);
        row['Massa molar do fluido (g/mol)'] = numberValue(component.fluidoEntrada?.massaMolarGMol ?? NaN, 5);
        row['Vazão entregue pela fonte (L/s)'] = numberValue(component.fluxoReal, 5);
        row['Preset do fluido'] = describeFluidPreset(component);
        assignFluidColumns(row, '', component.fluidoEntrada);
    }

    if (component instanceof DrenoLogico) {
        const pressureProfile = resolveSinkPressureProfile({ engine, sink: component });
        row['Pressão de descarga (bar)'] = numberValue(component.pressaoSaidaBar, 5);
        row['Pressão final da rede (bar)'] = numberValue(pressureProfile.finalNetworkPressureBar, 5);
        row['Queda na entrada da saída (bar)'] = numberValue(pressureProfile.entryPressureDropBar, 5);
        row['Perda de entrada K'] = numberValue(component.perdaEntradaK, 5);
        row['Geometria do bocal ativa'] = booleanValue(component.usarGeometriaBocal === true);
        row['Vazão recebida (L/s)'] = numberValue(component.vazaoRecebidaLps, 5);
    }

    if (component instanceof BombaLogica) {
        row['Bomba ligada'] = booleanValue(component.isOn);
        row['Tipo de curva da bomba'] = component.usaDeltaPFixo?.() ? 'ΔP fixo' : 'Curva';
        row['Acionamento desejado (%)'] = numberValue(component.grauAcionamento, 3);
        row['Acionamento efetivo (%)'] = numberValue(component.acionamentoEfetivo, 3);
        row['Vazão nominal da bomba (L/s)'] = numberValue(component.vazaoNominal, 5);
        row['Pressão máxima da bomba (bar)'] = numberValue(component.pressaoMaxima, 5);
        row['Eficiência hidráulica nominal'] = numberValue(component.eficienciaHidraulica, 5);
        row['Eficiência atual'] = numberValue(component.eficienciaAtual, 5);
        row['NPSHr referência (m)'] = numberValue(component.npshRequeridoM, 5);
        row['NPSH requerido (m)'] = numberValue(component.npshRequeridoAtualM, 5);
        row['NPSH disponível (m)'] = numberValue(component.npshDisponivelM, 5);
        row['Margem NPSH (m)'] = numberValue(component.margemNpshM, 5);
        row['Fator de cavitação'] = numberValue(component.fatorCavitacaoAtual, 5);
        row['Tempo de rampa (s)'] = numberValue(component.tempoRampaSegundos, 5);
        row['Carga gerada (bar)'] = numberValue(component.cargaGeradaBar, 5);
        row['Pressão de sucção (bar)'] = numberValue(component.pressaoSucaoAtualBar, 5);
        row['Pressão de descarga da bomba (bar)'] = numberValue(component.pressaoDescargaAtualBar, 5);
        row['Potência hidráulica da bomba (kW)'] = numberValue(component.getPotenciaHidraulicaKw?.(), 5);
        row['Potência no eixo da bomba (kW)'] = numberValue(component.getPotenciaEixoKw?.(), 5);
        row['Potência no shutoff / potência no BEP'] = component.usaDeltaPFixo?.() ? '' : numberValue(component.potenciaShutoffFracao, 5);
        // No shutoff o ΔT não é finito (vazão zero): a coluna fica vazia e a condição explica.
        row['Delta T pelas perdas da bomba (°C)'] = component.getCondicaoTermica?.() === 'shutoff'
            ? ''
            : numberValue(component.elevacaoTemperaturaPerdasC, 5);
        row['Condição térmica da bomba'] = PUMP_THERMAL_CONDITION_LABELS[component.getCondicaoTermica?.() ?? 'ok'] ?? 'Normal';
    }

    if (component instanceof ValvulaLogica) {
        const parametrosValvula = component.getParametrosHidraulicos?.();
        row['Válvula aberta'] = booleanValue(component.aberta);
        row['Abertura desejada (%)'] = numberValue(component.grauAbertura, 3);
        row['Abertura efetiva (%)'] = numberValue(component.aberturaEfetiva, 3);
        row['Coeficiente Cv'] = numberValue(component.cv, 5);
        row['Unidade do coeficiente da válvula'] = component.getUnidadeCoeficienteVazao?.()?.toUpperCase?.() || 'CV';
        row['Coeficiente exibido da válvula'] = numberValue(component.getCoeficienteVazaoNaUnidade?.(), 5);
        row['Coeficiente Kv'] = numberValue(component.getCoeficienteVazaoNaUnidade?.('kv'), 5);
        row['Coeficiente de perda K'] = numberValue(component.perdaLocalK, 5);
        row['Perda de estrangulamento ativa'] = booleanValue(component.considerarPerdaEstrangulamento === true);
        row['K físico do Cv efetivo'] = numberValue(parametrosValvula?.lossFromCv, 5);
        row['K de estrangulamento aplicado'] = numberValue(parametrosValvula?.appliedThrottlingLoss, 5);
        row['K total efetivo da válvula'] = numberValue(parametrosValvula?.localLossCoeff, 5);
        row['Perfil da válvula'] = component.perfilCaracteristica || '';
        row['Característica da válvula'] = component.tipoCaracteristica || '';
        // Só a característica por tabela usa os pontos ("abertura: Kv/Kvmáx", em %); nas outras a coluna fica vazia.
        row['Tabela da característica (%)'] = component.tipoCaracteristica === 'table'
            ? (component.getTabelaCaracteristica?.() || [])
                .map((ponto) => `${ponto.aberturaPct}: ${ponto.coeficientePct}`)
                .join('; ')
            : '';
        row.Rangeabilidade = numberValue(component.rangeabilidade, 5);
        row['Tempo de curso (s)'] = numberValue(component.tempoCursoSegundos, 5);
        row['Queda de pressão na válvula (bar)'] = numberValue(component.deltaPAtualBar, 5);
    }

    if (component instanceof TrocadorCalorLogico) {
        row['Temperatura de serviço do trocador (°C)'] = numberValue(component.temperaturaServicoC, 3);
        row['UA do trocador (W/K)'] = numberValue(component.uaWPorK, 3);
        row['Perda local do trocador K'] = numberValue(component.perdaLocalK, 5);
        row['Efetividade máxima do trocador'] = numberValue(component.efetividadeMaxima, 5);
        row['Volume interno por corrente do trocador (L)'] = numberValue(component.volumeInternoL, 5);
        row['Efetividade atual do trocador'] = numberValue(component.efetividadeAtual, 5);
        row['Temperatura de entrada do trocador (°C)'] = numberValue(component.temperaturaEntradaC, 3);
        row['Temperatura de saída do trocador (°C)'] = numberValue(component.temperaturaSaidaC, 3);
        row['Temperatura de entrada 2 do trocador (°C)'] = numberValue(component.temperaturaEntrada2C ?? component.temperaturaServicoC, 3);
        row['Temperatura de saída 2 do trocador (°C)'] = numberValue(component.temperaturaSaida2C ?? component.temperaturaServicoC, 3);
        row['Delta T do trocador (°C)'] = numberValue(component.deltaTemperaturaC, 3);
        row['Delta T 2 do trocador (°C)'] = numberValue(component.deltaTemperatura2C, 3);
        row['Carga térmica do trocador (W)'] = numberValue(component.cargaTermicaW, 3);
        row['Vazão no trocador (L/s)'] = numberValue(component.fluxoReal, 5);
        row['Vazão na Corrente 1 (L/s)'] = numberValue(component.vazao1Lps ?? component.fluxoReal, 5);
        row['Vazão na Corrente 2 (L/s)'] = numberValue(component.vazao2Lps ?? 0, 5);
        row['Queda de pressão no trocador (bar)'] = numberValue(component.deltaPAtualBar, 5);
        row['Queda de pressão na Corrente 2 (bar)'] = numberValue(component.deltaP2AtualBar ?? 0, 5);
    }

    if (component instanceof TanqueLogico) {
        const fluid = component.getFluidoConteudo?.() || component.fluidoConteudo;
        row['Capacidade máxima do tanque (L)'] = numberValue(component.capacidadeMaxima, 5);
        row['Volume atual do tanque (L)'] = numberValue(component.volumeAtual, 5);
        row['Nível do tanque (%)'] = numberValue(component.getNivelNormalizado?.() * 100, 3);
        row['Altura útil do tanque (m)'] = numberValue(component.alturaUtilMetros, 5);
        row['Altura líquida atual (m)'] = numberValue(component.getAlturaLiquidoM?.(), 5);
        row['Elevação do bocal de entrada (m)'] = numberValue(component.alturaBocalEntradaM, 5);
        row['Elevação do bocal de saída (m)'] = numberValue(component.alturaBocalSaidaM, 5);
        row['Coeficiente de descarga do tanque'] = numberValue(component.coeficienteSaida, 5);
        row['Perdas nos bocais do tanque ativas'] = booleanValue(component.considerarPerdasBocais !== false);
        row['Geometria do bocal ativa'] = booleanValue(component.usarGeometriaBocal === true);
        row['Coluna de líquido do tanque ativa'] = booleanValue(component.considerarColunaLiquido !== false);
        row['Tipo de tanque'] = component.tipoTanque === 'fechado' ? 'Fechado (colchão de gás)' : 'Aberto (atmosférico)';
        row['Pré-carga do gás (bar)'] = numberValue(component.tipoTanque === 'fechado' ? component.pressaoPreCargaBar : 0, 5);
        row['Vazão de transbordo do tanque (L/s)'] = numberValue(component.vazaoTransbordoLps || 0, 5);
        const setPsv = component.getPressaoAlivioEfetivaBar?.() ?? null;
        row['Pressão de alívio da PSV (bar)'] = setPsv === null ? '' : numberValue(setPsv, 5);
        row['Vazão de alívio do tanque (L/s)'] = numberValue(component.vazaoAlivioLps || 0, 5);
        row['Pressão no fundo do tanque (bar)'] = numberValue(component.pressaoFundoBar, 5);
        row['Vazão de entrada do tanque (L/s)'] = numberValue(component.lastQin, 5);
        row['Vazão de saída do tanque (L/s)'] = numberValue(component.lastQout, 5);
        row['Tempo de residência do tanque (s)'] = numberValue(calculateTankResidenceTimeS(component).timeS, 5);
        row['Fluido no tanque'] = fluid?.nome || '';
        row['Densidade do fluido no tanque (kg/m³)'] = numberValue(fluid?.densidade, 3);
        row['Temperatura do fluido no tanque (°C)'] = numberValue(fluid?.temperatura, 3);
        row['Viscosidade do fluido no tanque (Pa.s)'] = numberValue(fluid?.viscosidadeDinamicaPaS, 6);
        row['Cor visual do fluido no tanque'] = fluid ? getFluidVisualStyle(fluid).stroke : '';
        row['Set point ativo'] = booleanValue(component.setpointAtivo);
        row['Set point (%)'] = numberValue(component.setpoint, 3);
        row['Ganho proporcional Kp'] = numberValue(component.kp, 5);
        row['Ganho integral Ki'] = numberValue(component.ki, 5);
        row['Ganho derivativo Kd'] = numberValue(component.kd, 5);
        row['Alerta de saturação ativo'] = booleanValue(component.alertaSaturacao?.ativo);
    }

    return row;
}

function buildConnectionRow(engine, connection, index) {
    const source = engine.getComponentById(connection.sourceId);
    const target = engine.getComponentById(connection.targetId);
    const state = engine.getConnectionState(connection);
    const geometry = engine.getConnectionGeometry(connection);
    const fluid = state?.fluid || engine.hydraulicContext?.getConnectionFluid?.(connection);
    const pressureProfile = resolvePipePressureProfile({ state, source });

    return {
        'Nome do Cano': `Cano ${index + 1}`,
        'Componente de origem': source?.tag || connection.sourceId || '',
        'Tipo de origem': source ? getComponentType(source) : '',
        'Componente de destino': target?.tag || connection.targetId || '',
        'Tipo de destino': target ? getComponentType(target) : '',
        'ID da conexão': connection.id || '',
        'ID de origem': connection.sourceId || '',
        'ID de destino': connection.targetId || '',
        'Diâmetro interno (m)': numberValue(connection.diameterM, 5),
        'Rugosidade absoluta (mm)': numberValue(connection.roughnessMm, 5),
        'Comprimento do cano (m)': numberValue(connection.comprimentoM, 5),
        'Perda local K': numberValue(connection.perdaLocalK, 5),
        'Velocidade desejada (m/s)': numberValue(connection.designVelocityMps, 5),
        'Vazão de referência (L/s)': numberValue(connection.designFlowLps, 5),
        'Vazão atual (L/s)': numberValue(state?.flowLps, 5),
        'Vazão alvo (L/s)': numberValue(state?.targetFlowLps, 5),
        'Velocidade atual (m/s)': numberValue(state?.velocityMps, 5),
        'Delta P no Cano (bar)': numberValue(pressureProfile.pressureDropBar, 5),
        'Perda total (bar)': numberValue(state?.totalLossBar, 5),
        'Pressão na origem (bar)': numberValue(pressureProfile.sourcePressureBar, 5),
        'Pressão de chegada (bar)': numberValue(pressureProfile.endPressureBar, 5),
        'Contrapressão (bar)': numberValue(state?.backPressureBar, 5),
        'Comprimento hidráulico total (m)': numberValue(geometry?.lengthM ?? state?.lengthM, 5),
        'Comprimento reto/esquemático (m)': numberValue(geometry?.straightLengthM ?? state?.straightLengthM, 5),
        'Desnível hidráulico (m)': numberValue(geometry?.headGainM ?? state?.headGainM, 5),
        'Tempo de residência no Cano (s)': numberValue(calculateConnectionResidenceTimeS(
            connection,
            { ...geometry, lengthM: state?.lengthM || geometry?.lengthM },
            state?.flowLps
        ), 5),
        'Tempo de resposta (s)': numberValue(state?.responseTimeS, 5),
        Reynolds: numberValue(state?.reynolds, 2),
        'Fator de atrito Darcy': numberValue(state?.frictionFactor, 6),
        'Rugosidade relativa': numberValue(state?.relativeRoughness, 8),
        Regime: state?.regime || '',
        'Fluido no Cano': fluid?.nome || '',
        'Densidade do fluido (kg/m³)': numberValue(fluid?.densidade, 3),
        'Temperatura do fluido (°C)': numberValue(fluid?.temperatura, 3),
        'Viscosidade do fluido (Pa.s)': numberValue(fluid?.viscosidadeDinamicaPaS, 6),
        'Cor visual do fluido': fluid ? getFluidVisualStyle(fluid).stroke : ''
    };
}

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function renderTable(title, columns, rows) {
    const header = columns.map((column) => `<th>${escapeHtml(column)}</th>`).join('');
    const body = rows.length > 0
        ? rows.map((row) => `<tr>${columns.map((column) => `<td>${escapeHtml(row[column])}</td>`).join('')}</tr>`).join('')
        : `<tr>${columns.map(() => '<td></td>').join('')}</tr>`;

    return `
        <h2>${escapeHtml(title)}</h2>
        <table>
            <thead><tr>${header}</tr></thead>
            <tbody>${body}</tbody>
        </table>
    `;
}

export function buildExportHtml(engine) {
    const timestamp = new Date();
    const metadataRows = displayUnitRows(buildExportMetadataRows(engine, timestamp));
    const componentRows = displayUnitRows(engine.componentes.map((component) => buildComponentRow(component, engine)));
    const connectionRows = displayUnitRows(engine.conexoes.map((connection, index) => buildConnectionRow(engine, connection, index)));
    const metadataColumns = displayUnitColumns(EXPORT_METADATA_COLUMNS);
    const componentColumns = displayUnitColumns(COMPONENT_COLUMNS);
    const connectionColumns = displayUnitColumns(CONNECTION_COLUMNS);

    return `<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <style>
        body { font-family: Arial, sans-serif; color: #1f2d3a; }
        h1 { font-size: 18px; }
        h2 { font-size: 15px; margin-top: 22px; }
        table { border-collapse: collapse; margin-bottom: 20px; }
        th, td { border: 1px solid #b8c7d3; padding: 5px 8px; font-size: 11px; vertical-align: top; }
        th { background: #eaf2f8; font-weight: 700; }
    </style>
</head>
<body>
    <h1>${translateExportLabel('Exportação de Dados - GAAP Virtual Lab')}</h1>
    ${renderTable(translateExportLabel('Resumo da exportação'), metadataColumns, metadataRows)}
    ${renderTable(translateExportLabel('Componentes'), componentColumns, componentRows)}
    ${renderTable(translateExportLabel('Conexões'), connectionColumns, connectionRows)}
</body>
</html>`;
}

function buildFilename() {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    return `gaap-virtual-lab-dados-${stamp}.xls`;
}

export function exportSimulationData(engine) {
    if (!engine || typeof document === 'undefined') return false;

    const html = buildExportHtml(engine);
    const blob = new Blob([html], { type: 'application/vnd.ms-excel;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = buildFilename();
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    return true;
}

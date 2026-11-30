import { clamp, ComponenteFisico, rampToTarget } from './BaseComponente.js';
import { ComponentEventPayloads } from '../events/ComponentEventPayloads.js';
import { DEFAULT_FLUID_DENSITY_KG_M3, EPSILON_FLOW } from '../units/HydraulicUnits.js';

export class BombaLogica extends ComponenteFisico {
    constructor(id, tag, x, y) {
        super(id, tag, x, y);
        this.isOn = false;
        this.vazaoNominal = 45.0;
        this.grauAcionamento = 0;
        this.acionamentoEfetivo = 0;
        this.pressaoMaxima = 5.0;
        this.eficienciaHidraulica = 0.78;
        this.eficienciaAtual = this.eficienciaHidraulica;
        this.npshRequeridoM = 2.5;
        this.npshRequeridoAtualM = this.npshRequeridoM;
        this.npshDisponivelM = 0;
        this.npshCargaVelocidadeM = 0;
        this.margemNpshM = 0;
        this.fatorCavitacaoAtual = 1;
        this.tempoRampaSegundos = 1.6;
        this.fracaoMelhorEficiencia = 0.72;
        // 'curva': parábola H(Q) + curva de η (padrão). 'dpFixo': ΔP e η constantes, como o DWSIM fora do modo Curves
        // (Delta P, Pressão de saída, Potência); `pressaoMaxima` passa a ser o ΔP fixo e `vazaoNominal` só a faixa do gráfico.
        this.modoCurva = 'curva';
        this.fluxoReal = 0;
        this.pressaoSucaoAtualBar = 0;
        this.pressaoDescargaAtualBar = 0;
        this.cargaGeradaBar = 0;
        this.sucaoSemLiquido = false;
        this.densidadeOperacaoKgM3 = DEFAULT_FLUID_DENSITY_KG_M3;
    }

    calcularFatorCavitacao(npshDisponivelM, npshRequeridoM = this.npshRequeridoAtualM ?? this.npshRequeridoM) {
        // Mesmo piso da curva de NPSHr: com piso maior, a bomba cavitaria com margem positiva.
        const npshRequeridoSeguroM = Math.max(0.02, npshRequeridoM);
        const npshDisponivelSeguroM = Number.isFinite(Number(npshDisponivelM))
            ? Math.max(0, Number(npshDisponivelM))
            : 0;
        if (npshDisponivelSeguroM <= EPSILON_FLOW) return 0;
        if (npshDisponivelSeguroM >= npshRequeridoSeguroM) return 1;
        return clamp(Math.pow(npshDisponivelSeguroM / npshRequeridoSeguroM, 1.7), 0, 1);
    }

    toggle() {
        this.setAcionamento(this.grauAcionamento > 0 ? 0 : 100);
    }

    getDriveAtual() {
        return clamp(this.acionamentoEfetivo / 100.0, 0, 1);
    }

    estaBloqueadaPorSetpoint() {
        return this.getSimulationContext().queries.isBombaBloqueadaPorSetpoint(this) === true;
    }

    getAcionamentoAlvo() {
        return this.estaBloqueadaPorSetpoint() ? 100 : this.grauAcionamento;
    }

    // pressaoMaxima é o ΔP de shutoff com água de referência; a bomba centrífuga entrega
    // a mesma altura manométrica para qualquer fluido, então ΔP = ρ·g·H escala com a densidade.
    getFatorDensidadeCurva(densidadeKgM3 = this.densidadeOperacaoKgM3) {
        const densidade = Number(densidadeKgM3);
        return Number.isFinite(densidade) && densidade > 0 ? densidade / DEFAULT_FLUID_DENSITY_KG_M3 : 1;
    }

    usaDeltaPFixo() {
        return this.modoCurva === 'dpFixo';
    }

    // No ΔP fixo não há fim de curva: a bomba entrega o mesmo ΔP em qualquer vazão.
    temLimiteDeVazaoNaCurva() {
        return !this.usaDeltaPFixo();
    }

    getVazaoMaximaCurvaLps(drive = 1) {
        return Math.max(EPSILON_FLOW, this.vazaoNominal * Math.max(clamp(drive, 0, 1), 0.05));
    }

    getCurvaPressaoBar(flowLps, drive = 1, densidadeKgM3 = this.densidadeOperacaoKgM3) {
        const vazaoNaCurva = this.usaDeltaPFixo() ? flowLps : Math.min(flowLps, this.getVazaoMaximaCurvaLps(drive));
        return Math.max(0, this.getCurvaPressaoEstendidaBar(vazaoNaCurva, drive, densidadeKgM3));
    }

    // Acima do qMax a parábola continua negativa: além do fim da curva a bomba não soma carga, ela
    // dissipa, como uma resistência (o EPANET também estende a curva; o DWSIM interrompe o cálculo).
    getCurvaPressaoEstendidaBar(flowLps, drive = 1, densidadeKgM3 = this.densidadeOperacaoKgM3) {
        const driveClamped = clamp(drive, 0, 1);
        // ΔP fixo do DWSIM é em pressão (Pa), não em carga: não escala com a densidade.
        if (this.usaDeltaPFixo()) return this.pressaoMaxima * driveClamped * driveClamped;
        const qMax = this.getVazaoMaximaCurvaLps(driveClamped);
        const curveFrac = 1 - Math.pow(Math.max(0, flowLps) / qMax, 2);
        return this.pressaoMaxima * this.getFatorDensidadeCurva(densidadeKgM3)
            * driveClamped * driveClamped * curveFrac;
    }

    // Carga que a bomba impõe ao escoamento: a cavitação só reduz a parte positiva da curva.
    getCargaEfetivaBar(flowLps, drive = 1, densidadeKgM3 = this.densidadeOperacaoKgM3, fatorCavitacao = 1) {
        const carga = this.getCurvaPressaoEstendidaBar(flowLps, drive, densidadeKgM3);
        return carga > 0 ? carga * fatorCavitacao : carga;
    }

    // Mesma curva do gráfico e do exportador, no acionamento atual.
    getEficienciaInstantanea(flowLps = this.fluxoReal) {
        return this.getCurvaEficiencia(flowLps, this.getDriveAtual());
    }

    getCurvaEficiencia(flowLps, drive = 1) {
        if (this.usaDeltaPFixo()) return this.eficienciaHidraulica;
        const driveClamped = clamp(drive, 0, 1);
        const qMax = Math.max(EPSILON_FLOW, this.vazaoNominal * Math.max(driveClamped, 0.05));
        const qBep = Math.max(EPSILON_FLOW, qMax * this.fracaoMelhorEficiencia);
        const deviation = (flowLps - qBep) / qBep;
        const efficiencyShape = 1 - (0.32 * deviation * deviation);
        // O piso nunca passa do máximo: bomba de baixa eficiência não reporta η acima do próprio η máx.
        const pisoEficiencia = Math.min(0.18, this.eficienciaHidraulica);
        return clamp(this.eficienciaHidraulica * efficiencyShape, pisoEficiencia, this.eficienciaHidraulica);
    }

    getCurvaNpshRequeridoM(flowLps, drive = 1) {
        const driveClamped = clamp(drive, 0, 1);
        const qMax = Math.max(EPSILON_FLOW, this.vazaoNominal * Math.max(driveClamped, 0.05));
        const normalizedFlow = clamp(flowLps / qMax, 0, 1);
        const ratio = this.usaDeltaPFixo() ? 1 : 0.42 + (0.58 * Math.pow(normalizedFlow, 1.8));
        const speedFactor = Math.max(0.05, driveClamped * driveClamped);
        return Math.max(0.02, this.npshRequeridoM * speedFactor * ratio);
    }

    getMargemNpshAtualM() {
        return this.margemNpshM;
    }

    getCondicaoSucaoAtual() {
        if (this.getDriveAtual() <= 0.01 && Math.abs(this.fluxoReal) <= EPSILON_FLOW) {
            return 'Sem bombeamento';
        }
        if (this.sucaoSemLiquido) return 'Sem líquido suficiente';
        if (this.margemNpshM < 0 && this.fatorCavitacaoAtual < 1) return 'Cavitando';
        if (this.margemNpshM < 0) return 'Risco de cavitação';
        if (this.margemNpshM < 0.5) return 'No limite';
        return 'Com folga';
    }

    marcarSucaoSemLiquido() {
        this.sucaoSemLiquido = true;
        this.npshDisponivelM = 0;
        this.npshCargaVelocidadeM = 0;
        this.fatorCavitacaoAtual = 0;
    }

    limparSucaoSemLiquido() {
        this.sucaoSemLiquido = false;
    }

    recalcularMetricasDerivadasCurva() {
        const drive = this.getDriveAtual();
        const qMax = this.vazaoNominal * drive;
        const semBombeamento = drive <= 0.01 && Math.abs(this.fluxoReal) <= EPSILON_FLOW;

        this.eficienciaAtual = this.getEficienciaInstantanea(this.fluxoReal);
        this.npshRequeridoAtualM = semBombeamento
            ? this.npshRequeridoM
            : this.getCurvaNpshRequeridoM(this.fluxoReal, drive);
        if (this.sucaoSemLiquido && drive > 0.01) {
            this.eficienciaAtual = 0;
            this.npshDisponivelM = 0;
            this.npshCargaVelocidadeM = 0;
            this.margemNpshM = -this.npshRequeridoAtualM;
            this.fatorCavitacaoAtual = 0;
            this.cargaGeradaBar = 0;
            this.pressaoDescargaAtualBar = this.pressaoSucaoAtualBar;
            this.pressaoSaidaAtualBar = this.pressaoDescargaAtualBar;
            return;
        }
        this.margemNpshM = this.npshDisponivelM - this.npshRequeridoAtualM;
        this.cargaGeradaBar = drive > 0
            ? this.getCargaEfetivaBar(this.fluxoReal, drive, this.densidadeOperacaoKgM3, this.fatorCavitacaoAtual)
            : 0;
        this.pressaoDescargaAtualBar = this.pressaoSucaoAtualBar + this.cargaGeradaBar;
        this.pressaoSaidaAtualBar = this.pressaoDescargaAtualBar;
    }

    setAcionamento(valor) {
        const context = this.getSimulationContext();
        const comandoSolicitado = clamp(Number(valor) || 0, 0, 100);
        const bloqueadaPorSetpoint = this.estaBloqueadaPorSetpoint();

        if (bloqueadaPorSetpoint) {
            this.notify(ComponentEventPayloads.state({
                isOn: this.isOn,
                grau: this.getAcionamentoAlvo(),
                grauManual: this.grauAcionamento,
                grauEfetivo: this.acionamentoEfetivo,
                bloqueadaPorSetpoint: true
            }));
            return false;
        }

        this.grauAcionamento = comandoSolicitado;
        if (!context.isRunning) this.acionamentoEfetivo = 0;
        // Padrão (DWSIM): a rotação segue o comando na hora; a rampa só existe no modo bancada real.
        else if (context.usarAtuadorBancadaReal !== true) this.acionamentoEfetivo = this.grauAcionamento;
        this.isOn = context.isRunning && this.acionamentoEfetivo > 0.5;
        this.notify(ComponentEventPayloads.state({
            isOn: this.isOn,
            grau: this.grauAcionamento,
            grauManual: this.grauAcionamento,
            grauEfetivo: this.acionamentoEfetivo,
            bloqueadaPorSetpoint: false
        }));
        return true;
    }

    atualizarDinamica(dt) {
        const previousDrive = this.acionamentoEfetivo;
        const acionamentoAlvo = this.getAcionamentoAlvo();
        const bloqueadaPorSetpoint = this.estaBloqueadaPorSetpoint();
        this.acionamentoEfetivo = this.getSimulationContext().usarAtuadorBancadaReal === true
            ? rampToTarget(previousDrive, acionamentoAlvo, dt, this.tempoRampaSegundos)
            : acionamentoAlvo;
        this.isOn = this.acionamentoEfetivo > 0.5;

        if (Math.abs(this.acionamentoEfetivo - previousDrive) > 0.05) {
            this.notify(ComponentEventPayloads.state({
                isOn: this.isOn,
                grau: acionamentoAlvo,
                grauManual: this.grauAcionamento,
                grauEfetivo: this.acionamentoEfetivo,
                bloqueadaPorSetpoint
            }));
        }
    }

    // Chamado quando o modelo de atuador muda: ao sair da rampa, a rotação vai direto ao comando atual.
    sincronizarAtuadorComComando() {
        const context = this.getSimulationContext();
        if (!context.isRunning || context.usarAtuadorBancadaReal === true) return;

        this.acionamentoEfetivo = this.getAcionamentoAlvo();
        this.isOn = this.acionamentoEfetivo > 0.5;
        this.notify(ComponentEventPayloads.state({
            isOn: this.isOn,
            grau: this.getAcionamentoAlvo(),
            grauManual: this.grauAcionamento,
            grauEfetivo: this.acionamentoEfetivo,
            bloqueadaPorSetpoint: this.estaBloqueadaPorSetpoint()
        }));
    }

    onSimulationStop() {
        this.acionamentoEfetivo = 0;
        this.isOn = false;
        this.fluxoReal = 0;
        this.pressaoSucaoAtualBar = 0;
        this.pressaoDescargaAtualBar = 0;
        this.cargaGeradaBar = 0;
        this.sucaoSemLiquido = false;
        this.npshRequeridoAtualM = this.npshRequeridoM;
        this.npshDisponivelM = 0;
        this.npshCargaVelocidadeM = 0;
        this.margemNpshM = 0;
        this.fatorCavitacaoAtual = 1;
        this.notify(ComponentEventPayloads.state({
            isOn: false,
            grau: this.getAcionamentoAlvo(),
            grauManual: this.grauAcionamento,
            grauEfetivo: 0,
            bloqueadaPorSetpoint: this.estaBloqueadaPorSetpoint()
        }));
    }

    sincronizarMetricasFisicas() {
        super.sincronizarMetricasFisicas();
        this.fluxoReal = this.estadoHidraulico.vazaoInternaLps ?? this.estadoHidraulico.saidaVazaoLps;
        this.pressaoSucaoAtualBar = this.getPressaoEntradaBar();
        if (this.estadoHidraulico.entradaVazaoLps > EPSILON_FLOW) {
            this.limparSucaoSemLiquido();
        }
        this.recalcularMetricasDerivadasCurva();
    }

    getPotenciaHidraulicaKw(flowLps = this.fluxoReal, boostBar = this.cargaGeradaBar) {
        const safeFlowLps = Math.max(0, Number(flowLps) || 0);
        const safeBoostBar = Math.max(0, Number(boostBar) || 0);
        return (safeBoostBar * safeFlowLps) / 10.0;
    }

    getPotenciaEixoKw(flowLps = this.fluxoReal, boostBar = this.cargaGeradaBar, efficiency = this.eficienciaAtual) {
        const hydraulicKw = this.getPotenciaHidraulicaKw(flowLps, boostBar);
        const safeEff = clamp(Number(efficiency) || this.eficienciaHidraulica, 0.05, 1.0);
        return hydraulicKw / safeEff;
    }
}

export class SimulationConfigStore {
    constructor() {
        this.velocidade = 1.0;
        this.usarAlturaRelativa = false;
        // Modelo físico: o padrão segue o DWSIM; ligados, aproximam o ensaio de bancada.
        this.usarNpshaRealista = false;
        this.usarAtuadorBancadaReal = false;
    }
}

export class SimulationConfigStore {
    constructor() {
        this.velocidade = 1.0;
        this.usarAlturaRelativa = false;
        // Modelo físico: o padrão segue o DWSIM (vaso fechado passante); ligado, o vaso fechado usa o
        // colchão de gás com pré-carga e PSV, como numa bancada real.
        this.usarTanqueReal = false;
    }
}

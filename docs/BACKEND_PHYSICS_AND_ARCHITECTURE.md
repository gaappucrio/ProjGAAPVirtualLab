# Arquitetura Física e Computacional do Backend — GAAP Virtual Lab

Este documento descreve detalhadamente os princípios de engenharia química (hidrodinâmica e termodinâmica) e as estruturas de engenharia de software que governam o backend (camadas de **Domínio** e **Aplicação**) do GAAP Virtual Lab. O objetivo é fornecer uma referência técnica sólida e clara para futuros engenheiros que venham a manter ou expandir o código.

---

## 1. Visão Geral da Arquitetura do Backend

O simulador é projetado seguindo princípios de **Domain-Driven Design (DDD)** e **SOLID**, garantindo que as regras físicas e a orquestração do sistema estejam completamente isoladas de tecnologias de interface (DOM, SVG, Chart.js, etc.).

```text
  [ Camada de Apresentação / UI ] (controllers, presenters, i18n, DisplayUnits)
               │
               ▼
   [ Camada de Aplicação ] (SimulationEngine, SimulationTickPipeline, Stores, ConnectionService)
               │
               ▼
   [ Camada de Domínio ] (BaseComponente, Componentes Lógicos, Solver Hidráulico, PipeHydraulics)
```

### 1.1 Camada de Domínio (`js/domain/`)
Contém os modelos lógicos puros e equações matemáticas que descrevem o comportamento físico do sistema. **Diretriz de arquitetura:** Esta camada não possui imports ou referências a elementos de tela (DOM), estilos ou bibliotecas de terceiros como Chart.js.
*   `components/`: Representações puras de equipamentos (Fontes, Bombas, Válvulas, Tanques, Trocadores, Drenos).
*   `services/`: Algoritmos de rede, como o solver hidráulico, diagnósticos de dimensionamento, cálculo de atrito de tubulações e o controlador PID.
*   `units/`: Constantes físicas globais e conversores internos de unidades.
*   `models/`: O modelo lógico de conexão (`ConnectionModel`).

### 1.2 Camada de Aplicação (`js/application/`)
Coordena o fluxo de execução, gerencia o estado global (Stores de seleção, conexões, topologia e configuração) e orquestra o ciclo da simulação.
*   `engine/SimulationEngine.js`: Ponto central de execução física e controle de ticks.
*   `engine/SimulationTickPipeline.js`: Gerencia a sequência lógica executada a cada frame do navegador.
*   `stores/`: Mantém estados de seleção, topologia de rede (`TopologyGraph`) e relaxamento transiente.

---

## 2. O Loop de Simulação (Tick Pipeline)

A simulação é conduzida sob demanda do navegador por meio de `requestAnimationFrame` em um pipeline dinâmico estruturado em `SimulationTickPipeline.js`. O passo de tempo interativo $dt$ é calculado dinamicamente com base no tempo real decorrido entre os frames, limitado a um teto numérico de segurança:

$$dt = \text{clamp}\left(\frac{t_{\text{atual}} - t_{\text{anterior}}}{1000} \cdot \text{velocidade}, \; 0, \; 0.1\right) \quad \text{[segundos]}$$

A limitação a $0.1\text{ s}$ impede divergências ou "explosões" numéricas caso o navegador sofra uma queda repentina de desempenho ou se a aba seja pausada temporariamente pelo sistema operacional.

O pipeline de execução do tick ocorre na seguinte ordem seqüencial:

```mermaid
graph TD
    A["calculateDeltaTime(timestamp)"] --> B["advance(dt)"]
    subgraph ADV["advance(dt)"]
        B1["updateHighLevelControls(dt)"] --> B2["updateComponentDynamics(dt)"]
        B2 --> B3["solveHydraulicNetwork(dt)"]
        B3 --> B4["syncPhysicalMetrics(dt)"]
        B4 --> B5["steadyStateMonitor.update"]
    end
    B --> ADV
    ADV --> V["engine.updatePipesVisual()"]
    V --> P["notify(panelUpdate)"]
```

1.  **`calculateDeltaTime(timestamp)`**: Calcula e limita o $dt$ do frame corrente (só em `run`; `advance(dt)` recebe o $dt$ pronto).
2.  **`updateHighLevelControls(dt)`**: Executa o controlador de nível (PID) dos tanques antes da resolução física da rede. A saída do controle modula a abertura das válvulas, influenciando diretamente a hidráulica a ser resolvida.
3.  **`updateComponentDynamics(dt)`**: Aplica dinâmicas físicas transientes de equipamentos, tais como o avanço da rampa de rotação de bombas, o tempo de curso de posicionamento de válvulas e o atraso térmico de 1ª ordem das saídas do trocador de calor ($\tau = V/Q$, seção 4.5).
4.  **`solveHydraulicNetwork(dt)`**: Invoca `engine.resolveHydraulicNetwork`, que chama o solver hidráulico global (seção 5) para resolver simultaneamente pressões e vazões de toda a rede, com a inércia do fluido nos tubos, e propagar as propriedades dos fluidos.
5.  **`syncPhysicalMetrics(dt)`**: Sincroniza estados internos finais de conservação de massa e integra variáveis dinâmicas acumuladas (ex: inventário volumétrico do tanque, tempo de residência).
6.  **`steadyStateMonitor.update`**: avalia se a planta atingiu regime permanente (seção 5.6).
7.  **`updatePipesVisual()`** (só em `run`): atualiza o visual dos canos e notifica os atuadores mantidos por setpoint.
8.  **`notify(panelUpdate)`** (só em `run`): dispara o evento que atualiza painéis de propriedades e séries temporais de monitoramento.

Os passos 2–6 formam `SimulationTickPipeline.advance(dt)`, um passo físico completo independente do relógio do navegador (usado pelos testes; o modo debug usa `run`, que chama `advance`).

---

## 3. Equações Hidráulicas e Modelos Físicos

O GAAP Virtual Lab opera sob uma modelagem física unidimensional e pseudo-estacionária para redes hidráulicas de fluidos incompressíveis, aplicando as leis de conservação de massa e energia.

As unidades internas padronizadas do motor hidráulico são:
*   **Vazão ($Q$):** Litros por segundo ($\text{L/s}$)
*   **Pressão ($P$):** bar ($\text{1 bar} = 10^5\text{ Pa}$)
*   **Comprimento ($L$) e Diâmetro ($D$):** Metros ($\text{m}$)
*   **Volume ($V$):** Litros ($\text{L}$)
*   **Temperatura ($T$):** Graus Celsius ($^\circ\text{C}$). As preferências de exibição (`DisplayUnits.js`) permitem converter valores para Fahrenheit ($^\circ\text{F} = \frac{9}{5} T_{^\circ\text{C}} + 32$) ou Kelvin ($T_{\text{K}} = T_{^\circ\text{C}} + 273{,}15$).

---

### 3.1 Equação de Continuidade e Velocidade de Escoamento
A vazão volumétrica $Q$ convertida para metros cúbicos por segundo ($\text{m}^3\text{/s}$) é relacionada com a área transversal da tubulação $A$ e a velocidade média de escoamento $v$ por:

$$Q = v \cdot A$$

$$A = \frac{\pi \cdot D^2}{4}$$

$$v = \frac{Q_{\text{m}^3\text{/s}}}{A}$$

A partir dessa relação, o sistema pode dimensionar e sugerir o diâmetro da tubulação $D_{\text{sugerido}}$ para uma velocidade de projeto recomendada $v_{\text{projeto}}$ (padrão $2.0\text{ m/s}$):

$$D_{\text{sugerido}} = \sqrt{\frac{4 \cdot Q_{\text{m}^3\text{/s}}}{\pi \cdot v_{\text{projeto}}}}$$

---

### 3.2 Escoamento de Fluidos e Número de Reynolds
O número de Reynolds ($Re$) classifica o comportamento hidrodinâmico do fluido na tubulação:

$$Re = \frac{\rho \cdot v \cdot D}{\mu}$$

Onde:
*   $\rho$ é a densidade do fluido ($\text{kg/m}^3$).
*   $\mu$ é a viscosidade dinâmica do fluido ($\text{Pa}\cdot\text{s}$ ou $\text{kg/(m}\cdot\text{s)}$).
*   $D$ é o diâmetro interno do tubo ($\text{m}$).

**Classificação do Regime no Simulador:**
*   $Re < 2100$: **Laminar** (escoamento ordenado por forças viscosas).
*   $2100 \le Re < 4000$: **Regime de Transição** (correlação de Churchill, como no DWSIM).
*   $Re \ge 4000$: **Turbulento** (escoamento dominado por forças inerciais e vórtices).

---

### 3.3 Fator de Atrito de Darcy
O cálculo do fator de atrito ($f$) é implementado em `PipeHydraulics.js` e varia de acordo com o regime de escoamento:

#### Regime Laminar ($Re < 2100$)
É utilizada a equação clássica derivada da lei de Poiseuille:

$$f = \frac{64}{Re}$$

#### Regime Turbulento ($Re \ge 4000$)
É calculada a aproximação explícita de **Swamee-Jain** para a equação implícita de Colebrook-White:

$$f = \frac{0.25}{\left[ \log_{10} \left( \frac{\varepsilon}{3.7 \cdot D} + \frac{5.74}{Re^{0.9}} \right) \right]^2}$$

Onde $\varepsilon$ é a rugosidade absoluta da tubulação ($\text{m}$).

#### Regime de Transição ($2100 \le Re < 4000$)
É usada a correlação de **Churchill (1977)**, com os mesmos limites do DWSIM (`FlowPackageBaseClass.FrictionFactor`):

$$f = 8\left[\left(\frac{8}{Re}\right)^{12} + \frac{1}{(A+B)^{1.5}}\right]^{1/12},\quad A = \left[2.457\,\ln\frac{1}{(7/Re)^{0.9} + 0.27\,\varepsilon/D}\right]^{16},\quad B = \left(\frac{37530}{Re}\right)^{16}$$

Em $Re = 4000$ ela difere menos de 0,1% do Swamee-Jain, e em $Re = 2100$ o salto em relação a $64/Re$ é de cerca de 0,8%.

Na transição e no turbulento, o fator de atrito tem apenas um teto de segurança, $f \le 0{,}15$. Não há piso: o antigo piso de 0,008 deixava $f$ 35% acima do Colebrook em tubo liso com $Re = 10^8$.

---

### 3.4 Rugosidade Relativa e Geometria da Linha
A rugosidade relativa é a razão adimensional entre as irregularidades microscópicas da parede da tubulação e o diâmetro interno do duto:

$$\text{Rugosidade Relativa} = \frac{\varepsilon}{D} = \frac{\varepsilon_{\text{mm}} / 1000}{D_{\text{m}}}$$

Onde:
*   $\varepsilon$ é a rugosidade absoluta da parede interna da tubulação ($\text{m}$, informada em $\text{mm}$ nas propriedades da conexão, padrão $0{,}045\text{ mm}$ para aço comercial).
*   $D$ é o diâmetro interno da tubulação ($\text{m}$, padrão $0{,}05\text{ m} = 50\text{ mm}$).
*   $A = \frac{\pi \cdot D^2}{4}$ é a área de seção transversal interna de escoamento ($\text{m}^2$).
*   $L$ é o comprimento do cano ($\text{m}$), digitado pelo usuário na aba Avançado (`comprimentoM`). O padrão é $0\text{ m}$: cano ideal, sem perda de carga por comprimento, como uma corrente do DWSIM.

---

### 3.5 Perdas de Carga Hidráulica (Darcy-Weisbach e Bernoulli)
A queda de pressão total $\Delta P$ em uma tubulação é a soma da perda de carga distribuída (atrito viscoso ao longo das paredes) e perdas de carga locais (acessórios, curvas, reduções):

$$\Delta P_{\text{tubulação}} = \Delta P_{\text{distribuída}} + \Delta P_{\text{local}}$$

#### Perda Distribuída (Darcy-Weisbach)
Representada como um coeficiente de perda equivalente adimensional:

$$K_{\text{distribuído}} = f \cdot \frac{L_{\text{total}}}{D}$$

Onde $L$ é o `comprimentoM` digitado (padrão $0\text{ m}$). Sem altura relativa, $L$ é exatamente o digitado. Com altura relativa e $L > 0$, $L = \max(L_{\text{digitado}}, |\Delta z|)$, com $\Delta z = \Delta y / 80$ (80 px = 1 m), garantindo $L \ge |\Delta z|$; com $L = 0$ o desnível continua valendo só como carga estática. A posição horizontal ($x$) é puramente esquemática em qualquer modo, como a posição no fluxograma do DWSIM (`ConnectionGeometryCalculator.calculateConnectionGeometry`). Arquivos antigos com `extraLengthM` abrem com $L = 1 + L_{\text{extra}}$.

#### Perda Localizada
Calculada a partir do coeficiente local adimensional de perda da conexão $K_{\text{local}}$ (configurado nas propriedades avançadas do cano):

$$\Delta P = \frac{1}{2} \cdot \rho \cdot K_{\text{adimensional}} \cdot v^2$$

#### Coeficientes $K$ e Número de Reynolds
Os coeficientes de perda localizada ($K_{\text{local}}$ do Cano, $K$ equivalente do $C_v$ da válvula, $1/C_d^2$ do bocal do tanque, $K$ de entrada do dreno) são tratados como constantes de escoamento turbulento, que é a condição em que são medidos. A influência da viscosidade e do Reynolds entra pelo fator de atrito de Darcy do trecho. Uma penalização empírica anterior ($K \cdot (1 + 120/\sqrt{Re} \cdots)$) foi removida em 2026-10-08: não correspondia a nenhuma correlação padrão (Hooper 2-K, Darby 3-K ou fator $F_R$ da ISA-75.01), inflava $K$ em 15–40 % mesmo em regime turbulento, fazia a queda real da válvula divergir da queda calculada pelo $C_v$ e só existia no solver push-based.

#### Relação Vazão vs Queda de Pressão (Bernoulli Simplificado)
Para estimar a vazão transitória a partir de um $\Delta P$ disponível ou vice-versa, o solver utiliza:

$$v = \sqrt{\frac{2 \cdot \Delta P_{\text{Pa}}}{\rho \cdot K_{\text{total}}}}$$

$$\Delta P_{\text{bar}} = \frac{\frac{1}{2} \cdot \rho \cdot K_{\text{total}} \cdot v^2}{10^5}$$

---

## 4. Equipamentos e Componentes do Processo

Cada equipamento na pasta `components/` implementa comportamentos de fronteira ou alterações na energia do fluido.

### 4.1 Bomba Centrífuga (`BombaLogica.js`)
Modelada a partir de sua curva de carga quadrática e o grau de acionamento efetivo da rotação ($\omega_{\text{ef}} \in [0, 1]$):

#### Curva de Carga (Head)
A pressão fornecida pela bomba a uma vazão $Q$ é calculada por:

$$H(Q) = H_{\text{máx}} \cdot \omega_{\text{ef}}^2 \cdot \left(1 - \left(\frac{Q}{Q_{\text{nominal}} \cdot \omega_{\text{ef}}}\right)^2\right) \quad \text{[bar]}$$

A bomba parada ($\omega_{\text{ef}} = 0$) atua como uma barreira hidráulica ideal, impedindo passagens passivas de vazão.

`pressaoMaxima` ($H_{\text{máx}}$ acima, em bar) é o ganho de shutoff com água de referência ($\rho_{\text{ref}} = 997\text{ kg/m}^3$). A bomba entrega a mesma altura manométrica para qualquer líquido, então o ganho efetivo escala com a densidade do fluido bombeado: $\Delta P = H(Q) \cdot \rho / \rho_{\text{ref}}$ (equivalente a $\Delta P = \rho g H$). Para água a 25 °C o valor é idêntico ao da curva; óleo ou água quente recebem proporcionalmente menos pressão. A curva $H \times Q$ já é a carga líquida: nenhum solver desconta perda interna adicional proporcional a $1/\eta$.

#### Eficiência Hidráulica
Calculada por uma curva parabólica em torno do ponto de melhor eficiência (BEP - *Best Efficiency Point*, configurado por padrão em $72\%$ da vazão nominal para a rotação atual):

$$\eta(Q) = \eta_{\text{nominal}} \cdot \left( 1 - 0.32 \cdot \left(\frac{Q - Q_{\text{BEP}}}{Q_{\text{BEP}}}\right)^2 \right)$$

limitada a $[\min(0.18, \eta_{\text{nominal}}), \; \eta_{\text{nominal}}]$. `getEficienciaInstantanea` (ponto de operação) e `getCurvaEficiencia` (gráfico, exportador) usam a mesma curva.

#### Potência Hidráulica e Potência de Eixo
A energia líquida transmitida ao fluido na descarga da bomba é calculada por:

$$P_{\text{hidráulica}} = \frac{\Delta P_{\text{bar}} \cdot Q_{\text{L/s}}}{10} \quad \text{[kW]} \qquad \left(\equiv Q_{\text{m}^3\text{/s}} \cdot \Delta P_{\text{Pa}} \cdot 10^{-3}\right)$$

A potência mecânica no eixo (Brake Horsepower / BHP) requerida pelo acionador elétrico ou motor é:

$$P_{\text{eixo}} = \frac{P_{\text{hidráulica}}}{\eta(Q)} \quad \text{[kW]}$$

Essas relações são implementadas diretamente no modelo de domínio (`BombaLogica.js`) pelos métodos canônicos `getPotenciaHidraulicaKw(flowLps, boostBar)` e `getPotenciaEixoKw(flowLps, boostBar, efficiency)`, alimentando gráficos de monitoramento, balanços energéticos e exportação de dados para DWSIM.

#### NPSH (Net Positive Suction Head) e Cavitação
O NPSH disponível no flange de sucção ($NPSH_{\text{a}}$) é avaliado considerando a carga de pressão manométrica absoluta, a pressão de vapor do fluido na temperatura local e a carga cinética:

$$NPSH_{\text{a}} = \frac{P_{\text{sucção, abs}} - P_{\text{vapor}}}{\rho \cdot g} + \frac{v_{\text{sucção}}^2}{2 \cdot g} \quad \text{[metros]}$$

É a definição do Hydraulic Institute (carga total no bocal de sucção). $v_{\text{sucção}}$ é a velocidade no cano que chega à sucção (`assignPumpSuctionAreas`: com mais de um cano, o de maior área; sem cano, o bocal da bomba). A parcela $v^2/2g$ fica exposta em `npshCargaVelocidadeM`. O DWSIM (`Pump.vb`) grava só a parcela estática; por isso o placar `validar:dwsim` compara $NPSH_{\text{a}} - v^2/2g$.

No solver global, se a pressão estática absoluta na sucção cai abaixo de $P_{\text{vapor}}$, a coluna líquida se separa e $NPSH_{\text{a}} = 0$ (a carga cinética não é somada): é o limite físico de uma bomba alimentada por uma fonte com vazão insuficiente. O fator de cavitação $c$ é resolvido junto com a rede como raiz de $g(c) = f_{\text{cav}}(c) - c$ (regula falsi com intervalo inicial em torno do passo anterior), evitando a oscilação de um ponto fixo.

O solver global (`GlobalHydraulicSolver.js`) aplica verificações defensivas: se a pressão atmosférica ou a pressão de vapor do fluido do ramo não estiverem disponíveis, usa $P_{\text{atm}} = 1.01325\text{ bar}$ (`DEFAULT_ATMOSPHERIC_PRESSURE_BAR`) e $P_{\text{vap}} = 0$, evitando a propagação de `NaN` em transientes.

O NPSH requerido ($NPSH_{\text{r}}$) cresce com a vazão de sucção e com o acionamento efetivo ($\omega_{\text{ef}} \in [0, 1]$):

$$NPSH_{\text{r}}(Q) = NPSH_{\text{r, base}} \cdot \max\left(0.05, \; \omega_{\text{ef}}^{2}\right) \cdot \left( 0.42 + 0.58 \cdot \left(\frac{Q}{Q_{\text{nominal}} \cdot \omega_{\text{ef}}}\right)^{1.8} \right) \quad \text{[metros]}$$

com $Q / (Q_{\text{nominal}} \cdot \omega_{\text{ef}})$ limitado a $[0, 1]$ e $NPSH_{\text{r}} \geq 0.02\text{ m}$ (`BombaLogica.getCurvaNpshRequeridoM`). $NPSH_{\text{r, base}}$ (`npshRequeridoM`) é o valor na vazão máxima da curva, e não no BEP; no BEP padrão vale cerca de $0{,}74 \cdot NPSH_{\text{r, base}}$. Na importação do DWSIM, ele vem do ajuste da curva NPSHr ou do `CurveNPSHr`; o `<NPSH>` do DWSIM é o NPSH **disponível** e não é usado como requerido.

Se $NPSH_{\text{a}} < NPSH_{\text{r}}$, inicia-se a degradação de desempenho por **fator de cavitação** ($f_{\text{cav}}$), que atua reduzindo multiplicativamente a curva de pressão produzida:

$$f_{\text{cav}} = \text{clamp}\left( \left(\frac{NPSH_{\text{a}}}{\max(0.02, \; NPSH_{\text{r}})}\right)^{1.7}, \; 0, \; 1 \right)$$

$$H(Q)_{\text{efetivo}} = H(Q) \cdot f_{\text{cav}} \quad \text{(só na parte positiva da curva, } H > 0\text{)}$$

O piso de 0,02 m é o mesmo da curva de $NPSH_{\text{r}}$, de modo que margem positiva nunca cavita. Com a bomba parada (ramo bloqueado), o $NPSH_{\text{a}}$ reportado é só a parcela estática.

---

### 4.2 Válvulas de Controle e Bloqueio (`ValvulaLogica.js`)
As válvulas operam estrangulando o escoamento, convertendo a abertura em restrição de área e perda de carga local equivalente.

#### Abertura Dinâmica
O acionador físico responde ao sinal de comando com um atraso de rampa de primeira ordem definido por `tempoCursoSegundos`.

#### Coeficientes Cv e Kv
O simulador utiliza a equivalência de vazão industrial regulada pela norma IEC 60534:

$$Kv = 0.8649786 \cdot Cv$$

$$Q_{\text{gpm}} = Cv \cdot \sqrt{\frac{\Delta P_{\text{psi}}}{SG}} \quad \implies \quad Q_{\text{m}^3\text{/h}} = Kv \cdot \sqrt{\Delta P_{\text{bar}} \cdot \frac{\rho_{\text{água}}}{\rho}}$$

A partir do $Cv$ efetivo na abertura atual, a válvula é convertida internamente para um coeficiente de perda de carga localizado adimensional ($K_{\text{válvula}}$) com base no diâmetro do flange da válvula $d_{\text{válvula}}$:

$$K_{\text{válvula}} = \frac{2 \, A^2 \cdot 10^5}{\rho_{\text{ref}} \cdot \left(K_v / 3600\right)^2} \approx 2{,}14 \cdot 10^{-3} \, \frac{d_{\text{mm}}^4}{C_v^2}$$

Onde $A = \pi d^2/4$ é a área do flange (m²), $K_v$ está em m³/h e $\rho_{\text{ref}} = 999{,}016$ kg/m³ é a densidade da água a 60 °F (base do $C_v$). Ela fica a 0,008% da água a 15 °C, que é a referência $\rho_0$ da IEC 60534-2-1, eq. (1), verificada na amostra oficial da norma. O DWSIM usa 999,1 kg/m³ no estacionário (`Valve.vb`, `P2Liquid`) e 1000 no dinâmico (diferença de 0,1% no $\Delta P$). O escoamento engasgado (choked flow) não é modelado no GAAP; o DWSIM estacionário interrompe o cálculo quando a vazão passa da capacidade engasgada. Como a área se cancela, o $\Delta P$ do $C_v$ não depende do bocal da válvula. $K_{\text{válvula}}$ é adimensional e **não** depende da densidade do fluido: a gravidade específica entra em $\Delta P = K \rho v^2 / 2$, reproduzindo $\Delta P = SG \cdot (Q/K_v)^2$. Com abertura de $100\%$ e $Cv$ elevado, $K_{\text{válvula}}$ se aproxima de zero. Abertura efetiva igual a $0.0\%$ zera o $Cv$ e impõe $K_{\text{válvula}} = 10^6$ (bloqueio hidráulico ideal).

#### Características Inerentes da Válvula
A fração de vazão máxima ($f(x)$) em função da abertura fracionária ($x \in [0, 1]$) depende do perfil selecionado:

| Perfil | Equação Hidráulica $f(x)$ | Aplicação Típica em Processos |
|---|---|---|
| **Linear** | $f(x) = x$ | Controle de nível simples e malhas rápidas |
| **Equal Percentage** (Igual Perc.) | $f(x) = R^{(x - 1)}$ | Controle de pressão, vazão e trocadores de calor |
| **Abertura Rápida** | $f(x) = \sqrt{x}$ | Válvulas de alívio de segurança e bloqueio (on/off) |

Onde $R$ é a rangeabilidade inerente da válvula (padrão 30 no perfil igual-%; o DWSIM usa 50). O código calcula a igual-% como $\frac{1}{R} + (1-\frac{1}{R})\frac{R^x-1}{R-1}$, algebricamente idêntico a $R^{x-1}$. O $Cv$ efetivo é:

$$Cv_{\text{efetivo}} = Cv_{\text{máximo}} \cdot f(x)$$

#### Isolamento de Pressão e Bloqueio de Jusante
Quando a abertura efetiva da válvula é nula ($x \le 0$ / `aberturaEfetiva <= 0`), a válvula atua como barreira de estanqueidade física completa:
- O obturador fecha mecanicamente a passagem de fluido, interrompendo a transmissão da pressão de montante para o circuito a jusante.
- A pressão física de saída passa a ser desacoplada e assume o nível de pressão da rede a jusante ($P_{\text{saída}} = P_{\text{jusante}}$), enquanto a pressão de montante $P_{\text{in}}$ é plenamente contida.
- O diferencial de pressão registrado pela válvula reflete o $\Delta P$ de bloqueio real estático ($\Delta P = P_{\text{in}} - P_{\text{jusante}}$).

Isso elimina o comportamento irreal onde uma válvula fechada sem vazão transmitia erroneamente toda a pressão de montante para tubulações e equipamentos subsequentes despressurizados.

---

### 4.3 Tanques de Armazenamento e Balanço de Massa (`TanqueLogico.js`)
O tanque armazena inventário volumétrico e calcula a carga hidrostática estática.

#### Pressão Hidrostática no Fundo
A pressão exercida na saída do bocal de fundo é:

$$P_{\text{hidrostática}} = \frac{\rho \cdot g \cdot h_{\text{líquido}}}{10^5} \quad \text{[bar]}$$

Onde $h_{\text{líquido}} = \left(\frac{V_{\text{atual}}}{V_{\text{máx}}}\right) \cdot H_{\text{útil}}$ representa a altura de líquido instantânea.

A descarga pelo bocal usa o coeficiente de descarga $C_d$ na forma $K_{\text{bocal}} = 1/C_d^2$ (Torricelli: $v = C_d\sqrt{2gh}$). Esse termo já inclui a energia cinética do jato, por isso nenhum $K = 1$ adicional é somado na saída do tanque. As perdas nos bocais vêm desligadas (`considerarPerdasBocais = false`, como no DWSIM) e, quando ligadas, usam a velocidade do cano; a geometria própria do bocal (`usarGeometriaBocal`, com perda de transição) é opcional. Ver "Referência das perdas nos bocais" em `Equacoes_e_Fisica_GAAP.md`.

#### Tanque Aberto (Atmosférico) e Vaso Fechado (`tipoTanque`)
O tanque é um nó de pressão imposta no solver global — ele **desacopla** a pressão de montante da de jusante, como um reservatório real:

| Bocal | Tanque aberto (`'atmosferico'`) | Vaso fechado (`'fechado'`) |
|---|---|---|
| Saída (fundo) | $P = \rho g \max(0, h - z_{\text{saída}})$ | $P = P_{\text{gás}} + \rho g \max(0, h - z_{\text{saída}})$ |
| Entrada | $P = \rho g \max(0, h - z_{\text{entrada}})$ | $P = P_{\text{gás}} + \rho g \max(0, h - z_{\text{entrada}})$ |

Os $z$ só valem com altura relativa ligada; sem ela, a saída vê $\rho g h$ inteiro e a entrada vê só $P_{\text{gás}}$ (descarga acima do nível).

A coluna "Vaso fechado" vale com o toggle global **"Tanque real (colchão de gás)"** ligado (`usarTanqueReal`, aba Avançado do painel geral). Desligado (padrão, como o DWSIM estacionário), o vaso fechado é **passante** (`TanqueLogico.isPassante()`): não é fronteira de pressão; os bocais são nós livres ligados pelo ramo `tank-passthrough` de valor nulo ($P_{\text{saída}} = P_{\text{entrada}}$), o volume fica congelado e a pré-carga, a PSV e o controle de nível não atuam.

O colchão de gás do vaso fechado segue Boyle isotérmico a partir da pré-carga com o vaso vazio (`pressaoPreCargaBar`):

$$P_{\text{gás,abs}} = (P_{\text{pré}} + P_{\text{atm}}) \cdot \frac{V_{\text{total}}}{\max(0{,}02 \, V_{\text{total}}, \; V_{\text{total}} - V_{\text{líquido}})}$$

com volume de gás mínimo de $2\% \, V_{\text{total}}$ (`VOLUME_GAS_MINIMO_FRACAO = 0.02`) para representar o *headspace* residual físico e limitar numericamente a sobrepressão em vaso cheio. Com `considerarPerdasBocais` ligado, a entrada do tanque recebe a perda de saída do jato ($K = 1$).
- **Em tanque aberto (`'atmosferico'`):** com o tanque cheio ($V > V_{\max}$), o excedente escoa pelo ladrão atmosférico como **transbordo** (`vazaoTransbordoLps`), fechando o balanço de massa sem criar pressão fictícia.
- **Em vaso fechado (`'fechado'`):** como o vaso é estanque, **não há transbordo atmosférico** (`vazaoTransbordoLps = 0`). A pressão do colchão de gás $P_{\text{gás}}$ é incluída nas pressões dos bocais (`getPressaoBocalEntradaBar`, `getPressaoBocalSaidaBar`, `getPressaoBocalEntradaParaNivelBar`, `getPressaoBocalSaidaParaNivelBar`), na contrapressão de ramos (`GlobalHydraulicSolver.getTargetBoundaryPressureBar`), no diagnóstico de saturação de setpoint (`getResumoAjustePressaoSetpoint`) e na assinatura de alertas (`TankSaturationAlertPresenter`), elevando a contrapressão até equilibrar a alimentação quando o vaso se aproxima da capacidade máxima.

#### Balanço Dinâmico de Inventário
A cada tick, o volume é integrado numericamente:

$$\frac{dV}{dt} = \sum Q_{\text{entradas}} - \sum Q_{\text{saídas}}$$

$$V_{\text{novo}} = \text{clamp}(V_{\text{anterior}} + (Q_{\text{in}} - Q_{\text{out}}) \cdot dt, \; 0, \; V_{\text{máx}})$$

Em tanques abertos (`tipoTanque !== 'fechado'`), o que excede $V_{\text{máx}}$ é contabilizado como $Q_{\text{transbordo}} = (V_{\text{balanço}} - V_{\text{máx}})/dt$; em tanques fechados, $Q_{\text{transbordo}} = 0$. Com a PSV ideal (`pressaoAlivioBar`, `getVolumeAlivioL`), o volume para em $V_{\text{set}} = V_{\text{total}}(1 - P_{\text{pré,abs}}/P_{\text{set,abs}})$ e o excedente vira $Q_{\text{alívio}} = (V_{\text{balanço}} - V_{\text{set}})/dt$ (`vazaoAlivioLps`). No solver global, o nó de gás tem `reliefPressureBar`; `updateReliefValves` o prende no set quando a pressão passaria dele, e o solta quando o desequilíbrio do nó (`nodeImbalanceLps`, que é o próprio alívio) ficaria negativo. Tanque novo nasce aberto, com PSV de 10 bar manométrica (que só age se o tipo virar fechado); o importador DWSIM grava fechado e sem PSV; arquivos sem o campo abrem sem PSV. A vazão de saída é limitada pelo inventário disponível no passo ($Q_{\text{out}} \le V_{\text{disponível}}/dt$, o volume acima do bocal de saída quando há altura relativa).

O inventário é volumétrico, mas a massa é conservada: o conteúdo é um CSTR com densidade de mistura ideal (`atualizarMisturaConteudo`: a saída do passo leva o conteúdo anterior e a entrada fica retida, que é o Euler do CSTR). O teste `tanque conserva MASSA...` verifica isso com entrada de outra densidade. O DWSIM dinâmico acumula massa diretamente (`Tank.vb`).

#### Tempo de Residência
O tempo de residência hidráulico médio ($\tau$) é calculado pela relação de volume útil e vazão volumétrica de saída estacionária:

$$\tau = \frac{V_{\text{atual}}}{Q_{\text{saída}}}$$

Caso a vazão de saída seja nula, o cálculo adota a vazão de entrada como base de renovação.

---

### 4.4 Mistura de Fluidos e Transientes Térmicos (`Fluido.js`)
Quando múltiplos fluidos se unem em nós de convergência (bifurcações reversas) ou dentro do tanque, o backend realiza balanços conservativos para atualizar as propriedades físicas médias resultantes.

#### Mistura de Densidades (Média Volumétrica)
A densidade média da mistura $\rho_{\text{mix}}$ assume volume ideal de mistura:

$$\rho_{\text{mix}} = \frac{\sum (Q_i \cdot \rho_i)}{\sum Q_i}$$

#### Mistura de Viscosidades (Modelo Logarítmico de Arrhenius)
A viscosidade dinâmica não segue uma mistura aritmética simples, visto que pequenas frações de fluidos de alta viscosidade afetam drasticamente a mistura. Aplica-se a média ponderada de Arrhenius:

$$\ln(\mu_{\text{mix}}) = \sum \left( \frac{Q_i}{\sum Q} \cdot \ln(\mu_i) \right) \quad \implies \quad \mu_{\text{mix}} = e^{\sum x_i \cdot \ln(\mu_i)}$$

#### Mistura de Temperaturas (Balanço de Energia Entálpico)
Assumindo calor sensível ideal sem reação química nem calor de mistura, a temperatura de mistura resolve o balanço de entalpia:

$$\sum_i \dot m_i\, h_i(T_{\text{mix}}) = \sum_i \dot m_i\, h_i(T_i), \qquad \dot m_i = Q_i \rho_i, \qquad h_i(T) = \int_0^T c_{p,i}\, dT$$

`mixFluidos` resolve por Newton (derivada $\sum \dot m_i c_{p,i}(T) > 0$), partindo de $\sum \dot m_i c_{p,i} T_i / \sum \dot m_i c_{p,i}$, que já é a raiz quando os $c_p$ são constantes. O $c_p$ da mistura é $\sum \dot m_i c_{p,i}(T_{\text{mix}}) / \sum \dot m_i$, e o de referência (`refCalorEspecificoJkgK`) é a média mássica das referências. Além das propriedades na temperatura resultante $T_{\text{mix}}$, `mixFluidos` também preserva e interpola as propriedades de referência de calibração (`refTemperatura`, `refDensidade`, `refViscosidadeDinamicaPaS`, `refPressaoVaporBar`), garantindo que aquecimentos ou resfriamentos posteriores (ex.: passagem por um trocador de calor a jusante de um nó de mistura ou tanque) recalculem $\rho(T)$, $\mu(T)$ e $P_{\text{vap}}(T)$ sem perder a âncora de $25^\circ\text{C}$.

#### Termodinâmica de Fluidos Puros e Regularização de Singularidades
Para além das misturas, as propriedades térmicas e de transporte dos componentes puros são regidas por modelos analíticos sensíveis à temperatura:
1. **Densidade da Água (Polinômio Racional):**
   $$f_{\text{dens}}(T) = \max\left(0.1, \; 1 - \frac{(T - 3.98)^2 \cdot (T + 286.9)}{508929.2 \cdot (T + 68.12)}\right)$$
   Para prevenir a singularidade matemática em $T = -68.12^\circ\text{C}$ (onde o denominador se anula gerando divisão por zero e divergência para $\pm\infty$), a temperatura de entrada é delimitada entre $[-30^\circ\text{C}, 350^\circ\text{C}]$. Ademais, impõe-se cota mínima de densidade líquida ($\rho \ge 100\text{ kg/m}^3$), impedindo que condições criogênicas extremas colapsem numericamente o líquido em valores de gás.
2. **Viscosidade Dinâmica (Vogel / Arrhenius):**
   Água: $\mu = \mu_{\text{ref}} \cdot 10^{247{,}8/(T_K-140) - 247{,}8/(T_{K,\text{ref}}-140)}$ (Vogel), a ≤ 1,2% da IAPWS de 5 a 250 °C. Óleo, glicol e personalizados: Arrhenius $e^{E(1/T_K - 1/T_{K,\text{ref}})}$. Há salvaguarda $T_K \ge 1\text{ K}$.
3. **Pressão de Vapor (IAPWS-IF97):**
   Para a água, $P_{\text{vap}}(T) = P_{\text{vap,ref}} \cdot P_{\text{sat}}^{\text{IF97}}(T)/P_{\text{sat}}^{\text{IF97}}(T_{\text{ref}})$, com a equação de saturação da IF97 (região 4) e referência de 25 °C e 0,0317 bar. É exata de 0 °C ao ponto crítico; a 250 °C dá 39,76 bar, contra os 41,5 bar do Antoine antigo, que só valia até 100 °C. O simulador preserva $T_{\text{ref}}$ em fluidos puros quando a temperatura operacional varia, o que permite detectar flashing e cavitação a jusante de trocadores quentes.
4. **Calor específico da água (IAPWS-IF97):** $c_p(T) = c_{p,\text{ref}} \cdot F(T)/F(T_{\text{ref}})$, com $F$ polinômio de grau 7 ajustado à IF97 de 0 a 250 °C (erro máximo 0,054%; `WATER_CP_POLY`) e a entalpia $h(T)$ como sua primitiva analítica (`calculateSpecificHeatAtTemp`, `calculateSensibleEnthalpyJkg`, `calculateMeanSpecificHeat`). Um $c_p$ digitado vale na temperatura em que foi informado e vira a referência (`refCalorEspecificoJkgK`), como $\rho$, $\mu$ e $P_{\text{vap}}$. Arquivos antigos, sem o campo, usam o $c_p$ gravado como referência.
5. **Limitações:** óleo, glicol e personalizados têm $c_p$ constante (sem referência validável; os presets serão reavaliados no passo 9h). As misturas ponderam $\ln\mu$ e $P_{\text{vap}}$ pela fração volumétrica (aproximação; Raoult usaria fração molar). Ver `Equacoes_e_Fisica_GAAP.md` §5.1.

---

### 4.5 Trocador de Calor (`TrocadorCalorLogico.js`)
Modelado a partir do método de **Efetividade - NTU (Número de Unidades de Transferência)**. Suporta dois modos de operação física:
1. **Modo Utilidade Térmica (1 corrente conectada):** O fluido de serviço possui capacidade térmica virtualmente infinita e temperatura constante configurada ($T_{\text{serviço}}$).
2. **Modo Duas Correntes Acopladas (2 correntes conectadas):** Duas correntes de processo hidraulicamente independentes (Corrente 1 nas portas `in1`/`out1` e Corrente 2 nas portas `in2`/`out2`), com troca térmica acoplada governada pelas vazões e temperaturas de ambas as correntes.

#### Taxas de Capacidade Térmica dos Escoamentos
Para cada corrente $i \in \{1, 2\}$ com vazão volumétrica $Q_i$ (em $\text{m}^3/\text{s}$), densidade $\rho_i$ e calor específico $Cp_i$, as vazões mássicas são rastreadas independentemente no estado físico (`vazaoMassaKgS` para a Corrente 1 e `vazaoMassa2KgS` para a Corrente 2):

$$\dot{m}_1 = Q_1 \cdot \rho_1, \qquad \dot{m}_2 = Q_2 \cdot \rho_2 \quad \text{[kg/s]}$$
$$C_1 = \dot{m}_1 \cdot Cp_1, \qquad C_2 = \dot{m}_2 \cdot Cp_2 \quad \text{[W/K]}$$

$Cp_i$ é o calor específico **médio na faixa** da corrente, $\Delta h_i/\Delta T_i$ entre a entrada e a saída. `calcularTrocaTermicaGlobal` itera `_calcularTrocaComCp` (ponto fixo a partir do $c_p$ na entrada, tolerância relativa $10^{-9}$, até 20 passadas); na convergência $\dot Q = \dot m_i \Delta h_i$ nas duas correntes. O gráfico do trocador (`HeatExchangerChartAdapter`) usa o mesmo $Cp_i$ médio.

Quando operando com duas correntes de processo ativas ($Q_1 > 0$ e $Q_2 > 0$):
$$C_{\min} = \min(C_1, C_2), \quad C_{\max} = \max(C_1, C_2), \quad C_r = \frac{C_{\min}}{C_{\max}}$$

No modo utilidade térmica (quando apenas uma das correntes está conectada à rede):
- Se apenas a Corrente 1 está conectada ($Q_1 > 0, Q_2 = 0$): $C_{\min} = C_1$ e $C_r = 0$, trocando calor com $T_{\text{serviço}}$.
- Se apenas a Corrente 2 está conectada ($Q_1 = 0, Q_2 > 0$): $C_{\min} = C_2$ e $C_r = 0$, trocando calor com $T_{\text{serviço}}$.

> [!IMPORTANT]
> Quando **ambas** as correntes estão fisicamente conectadas no canvas, se uma das correntes for interrompida ($Q = 0$ por bloqueio de válvula ou desligamento de bomba), a taxa de transferência de calor é estritamente anulada ($Q_{\text{térmico}} = 0$). Isso impede que um fluido estagnado troque calor indefinidamente ou atue falsamente como utilidade infinita, refletindo com fidelidade a física de escoamento de um trocador de processo real.

#### Número de Unidades de Transferência (NTU)
$$NTU = \frac{UA}{C_{\min}}$$

Onde $UA$ é o produto entre o coeficiente global de transferência de calor e a área de troca ($\text{W/K}$).

#### Efetividade Térmica ($\varepsilon$) por Modo de Escoamento
O modo de escoamento é inferido dinamicamente pela topologia de conexão das portas da Corrente 2 por meio de `getModoEscoamento(engine)` e do predicado de compatibilidade `isContracorrente(engine)`:
- **Contracorrente (Padrão / `in1 \to out1` e `out2 \to in2`):**
  $$\varepsilon = \begin{cases} \dfrac{1 - e^{-NTU (1 - C_r)}}{1 - C_r e^{-NTU (1 - C_r)}}, & C_r < 1 \\[8pt] \dfrac{NTU}{1 + NTU}, & C_r = 1 \end{cases}$$

- **Corrente Paralela / Co-corrente (`in1 \to out1` e `in2 \to out2`):**
  $$\varepsilon = \frac{1 - e^{-NTU (1 + C_r)}}{1 + C_r}$$

- **Utilidade Térmica ($C_r = 0$):**
  $$\varepsilon = 1 - e^{-NTU}$$

A efetividade instantânea vem diretamente da relação $\varepsilon$-NTU. Por padrão não existe teto artificial ($\varepsilon_{\max} = 100\%$), o que mantém a carga térmica consistente com $UA \cdot F_T \cdot \text{LMTD}$; um $\varepsilon_{\max}$ menor (0–100 %) pode ser configurado como limite opcional, por exemplo para representar incrustação.

#### Carga Térmica e Temperaturas de Saída
A taxa máxima de transferência teórica é $Q_{\max} = C_{\min} \cdot |T_{1,\text{in}} - T_{2,\text{in}}|$, resultando na carga térmica efetiva:

$$Q_{\text{térmico}} = \varepsilon \cdot C_{\min} \cdot |T_{1,\text{in}} - T_{2,\text{in}}| \quad \text{[W]}$$

As temperaturas de saída são obtidas pelo balanço de energia sensível:
- Se $T_{1,\text{in}} \ge T_{2,\text{in}}$ (Corrente 1 quente resfriando, Corrente 2 fria aquecendo):
  $$T_{1,\text{out}} = T_{1,\text{in}} - \frac{Q_{\text{térmico}}}{C_1}$$
  $$T_{2,\text{out}} = T_{2,\text{in}} + \frac{Q_{\text{térmico}}}{C_2} \quad (\text{ou } T_{\text{serviço}} \text{ no modo utilidade})$$

- Se $T_{1,\text{in}} < T_{2,\text{in}}$ (Corrente 1 fria aquecendo, Corrente 2 quente resfriando):
  $$T_{1,\text{out}} = T_{1,\text{in}} + \frac{Q_{\text{térmico}}}{C_1}$$
  $$T_{2,\text{out}} = T_{2,\text{in}} - \frac{Q_{\text{térmico}}}{C_2} \quad (\text{ou } T_{\text{serviço}} \text{ no modo utilidade})$$

#### Resposta Dinâmica: Atraso Térmico de 1ª Ordem (`volumeInternoL`)
O ε-NTU fornece o **regime** ($T_{\text{alvo}}$). Num trocador real a saída só chega a esse valor depois de renovar o fluido retido em cada lado. Cada corrente é tratada como um volume de mistura com constante de tempo igual ao tempo de residência:

$$\tau_i = \frac{V_{\text{interno}}}{Q_i}, \qquad \frac{dT_{i,\text{out}}}{dt} = \frac{T_{i,\text{alvo}} - T_{i,\text{out}}}{\tau_i}$$

integrado de forma exata no passo ($T \leftarrow T + (T_{\text{alvo}} - T)(1 - e^{-dt/\tau})$, estável para qualquer $dt$). Na partida, sai primeiro o fluido parado no trocador (na temperatura de entrada); sem vazão ($\tau \to \infty$) o fluido retido mantém a temperatura. Padrão: $V_{\text{interno}} = 2\text{ L}$ por corrente (trocador de bancada de ~1 m²); $V_{\text{interno}} = 0$ reproduz a resposta instantânea. O regime permanente é exatamente o ε-NTU — a comparação com o DWSIM e com a teoria não muda. Carga térmica, ε e LMTD exibidos são os da troca na parede (ε-NTU); `temperaturaSaidaC`/`temperaturaSaida2C` e os canos a jusante recebem a temperatura que de fato sai. A inércia térmica da parede metálica não é modelada.

#### Dimensionamento: Área ($A$), Coeficiente Global ($U$) e Produto $UA$
O trocador de calor desacopla a geometria e a transmissão térmica mantendo a relação fundamental de dimensionamento:

$$UA = U \cdot A \quad [\text{W/K}]$$

- **$A$ (Área de Troca Térmica, $\text{m}^2$):** Área superficial total efetiva de troca térmica (padrão $1{,}0\text{ m}^2$).
- **$U$ (Coeficiente Global de Transferência de Calor, $\text{W/(m}^2\cdot\text{K)}$):** Facilidade global de transferência de calor por condução e convecção ($U = UA / A$, padrão $2500\text{ W/(m}^2\cdot\text{K)}$).
- **$UA$ (Condutância Térmica Global, $\text{W/K}$):** Produto usado diretamente nas equações de $NTU$. Quando o usuário ajusta a área $A$ mantendo $U$, o $UA$ é reescalonado proporcionalmente ($UA = U \cdot A$); se o usuário altera o $UA$ diretamente, o coeficiente $U$ correspondente é recalculado ($U = UA / A$).

#### Diferença Média Logarítmica de Temperatura (LMTD) e Pinch Point

##### O que é a LMTD (Conceito e Fundamentação Física):
A **Diferença Média Logarítmica de Temperatura** ($\text{LMTD}$ ou $\Delta T_{lm}$) é a **força motriz térmica efetiva média** atuante entre duas correntes de fluido ao longo de toda a extensão do trocador de calor.
Em qualquer ponto infinitesimal da área de transferência de calor $dA$, a taxa local de troca térmica segue a Lei de Newton:
$$dQ = U \cdot (T_{\text{quente}} - T_{\text{frio}}) \cdot dA = U \cdot \Delta T(z) \cdot dA$$

Como os fluidos aquecem e resfriam ao longo do percurso, o diferencial de temperatura $\Delta T$ varia ponto a ponto. A LMTD representa o valor médio exato desse diferencial de temperatura que, multiplicado pelo coeficiente global $U$ e pela área total $A$, produz a carga térmica total transferida $Q_{\text{térmico}}$.

##### Por que a média é Logarítmica e não Aritmética?
A variação das temperaturas dos fluidos ao longo da trajetória é governada por equações diferenciais lineares de conservação de energia cuja solução analítica é **exponencial**, e não linear.
Se calculássemos a média aritmética simples entre os extremos, $\Delta T_{\text{am}} = \frac{\Delta T_a + \Delta T_b}{2}$, obteríamos invariavelmente $\Delta T_{\text{am}} \ge \text{LMTD}$.
Utilizar a média aritmética superestimaria a capacidade térmica do trocador e levaria ao subdimensionamento da área necessária em projetos industriais. A integração analítica de $dQ / \Delta T = U \, dA$ ao longo do comprimento resulta na formulação logarítmica rigorosa:

$$\text{LMTD} = \begin{cases} \dfrac{\Delta T_a - \Delta T_b}{\ln\left(\dfrac{\Delta T_a}{\Delta T_b}\right)}, & \Delta T_a \ne \Delta T_b \text{ e } \Delta T_a, \Delta T_b > 0 \\[10pt] \Delta T_a, & |\Delta T_a - \Delta T_b| < 10^{-6} \\[10pt] \max(\Delta T_a, \Delta T_b), & \Delta T_a \le 0 \text{ ou } \Delta T_b \le 0 \end{cases}$$

Onde as diferenças de temperatura nos extremos ($\Delta T_a$ e $\Delta T_b$) dependem do arranjo de escoamento:
- **Contracorrente (1 quente resfriando, 2 fria aquecendo):**
  $$\Delta T_a = T_{1,\text{in}} - T_{2,\text{out}}, \qquad \Delta T_b = T_{1,\text{out}} - T_{2,\text{in}}$$
- **Corrente Paralela / Co-corrente:**
  $$\Delta T_a = T_{1,\text{in}} - T_{2,\text{in}}, \qquad \Delta T_b = T_{1,\text{out}} - T_{2,\text{out}}$$
- **Modo Utilidade Térmica ($T_{\text{serviço}}$):**
  $$\Delta T_a = |T_{\text{in}} - T_{\text{serviço}}|, \qquad \Delta T_b = |T_{\text{out}} - T_{\text{serviço}}|$$

##### Relação com a Carga Térmica Global e Fator de Correção $F_T$:
$$Q_{\text{térmico}} = U \cdot A \cdot F_T \cdot \text{LMTD} = UA \cdot F_T \cdot \text{LMTD}$$

Em trocadores de passe único contracorrente e co-corrente puros sem cruzamento multipasse de carcaça e tubos, o fator de correção é $F_T = 1{,}0$. Para arranjos multipasse (ex.: casco e tubo com múltiplos passes nos tubos), $F_T < 1{,}0$ quantifica a penalidade térmica imposta pelas regiões onde os fluidos co-escoam paralelamente.

##### Diferença Mínima de Temperatura (Pinch Point):
O ponto de aproximação térmico mais crítico entre as duas correntes ao longo do trocador é medido pelo $\Delta T_{\min}$:
$$\Delta T_{\min} = \min(\Delta T_a, \Delta T_b) \quad [^\circ\text{C}]$$
O **Pinch Point** representa o gargalo termodinâmico do trocador: quanto menor o Pinch Point, mais próximas as temperaturas das correntes se encontram em um dos extremos, exigindo áreas de troca cada vez maiores ($A \propto 1/\text{LMTD}$) para transferir o calor. No painel de propriedades, tanto a LMTD quanto o Pinch Point são atualizados continuamente na aba **Avançado**.

#### Perfis de Temperatura no Monitoramento (Espacial e Térmico)
O monitor detalhado e o gráfico compacto oferecem dois modos visuais de diagnóstico térmico:
1. **Perfil Espacial ($T \times \text{Comprimento}$):**
   Evolução contínua das temperaturas ao longo da coordenada longitudinal relativa $z \in [0\%, 100\%]$ do equipamento.
2. **Perfil Térmico ($T \times Q$):**
   Traçado das temperaturas de ambas as correntes em função da carga térmica transferida $Q$ em $\text{kW}$, partindo de $Q = 0$ nas respectivas temperaturas de entrada ($T_{1,\text{in}}$ e $T_{2,\text{in}}$) até a carga térmica teórica máxima $Q_{\max} = C_{\min} \cdot |T_{1,\text{in}} - T_{2,\text{in}}| / 1000$:
   $$T_c(Q) = T_{c,\text{in}} + \frac{Q \cdot 1000}{C_c} \quad [^\circ\text{C}]$$
   $$T_h(Q) = T_{h,\text{in}} - \frac{Q \cdot 1000}{C_h} \quad [^\circ\text{C}]$$
   O gráfico plota uma linha vertical indicadora no ponto de operação real $Q_{\text{operação}} = Q_{\text{térmico}} / 1000\text{ kW}$, com marcadores pontuais nas temperaturas operacionais de saída $T_{1,\text{out}}$ e $T_{2,\text{out}}$.

#### Cumprimento Estrito da Segunda Lei da Termodinâmica
Para assegurar estrita validade termodinâmica e prevenir extrapolações sob condições de $UA$ extremo ou flutuações transitórias de vazão:
1. **Limites Universais de Temperatura:** Nenhuma temperatura de saída de qualquer corrente pode ultrapassar o intervalo delimitado pelas temperaturas de entrada:
   $$T_{\text{out}, i} \in \left[\min(T_{1,\text{in}}, T_{2,\text{in}}), \; \max(T_{1,\text{in}}, T_{2,\text{in}})\right], \quad \forall i \in \{1, 2\}$$
2. **Princípio de Não-Cruzamento em Escoamento Paralelo (Co-corrente):**
   Em arranjos co-correntes, a física impõe que as correntes quente e fria convergem assintoticamente para uma temperatura de equilíbrio comum ($T_{\text{eq}}$), sem jamais se cruzarem. O motor impõe essa restrição termodinâmica:
   $$T_{1,\text{in}} \ge T_{2,\text{in}} \implies T_{1,\text{out}} \ge T_{2,\text{out}} \ge T_{2,\text{in}}$$
   Caso a integração numérica preliminar indicasse $T_{1,\text{out}} < T_{2,\text{out}}$, o algoritmo reajusta as temperaturas na fronteira de equilíbrio assintótico:
   $$T_{\text{eq}} = \frac{C_1 T_{1,\text{in}} + C_2 T_{2,\text{in}}}{C_1 + C_2}, \qquad T_{1,\text{out}} = T_{2,\text{out}} = T_{\text{eq}}$$
3. **Regularização Numérica de Capacidade:** Parâmetros de fluido recebem salvaguardas mínimas ($c_p \ge 1\text{ J/(kg}\cdot\text{K)}$ e $\rho \ge 1\text{ kg/m}^3$), eliminando singularidades de divisão por zero no cálculo do $NTU$ e das taxas $C_1, C_2$.
4. **Risco de Ebulição:** o modelo é monofásico. Para cada corrente ativa, o fluido de saída é recalculado na temperatura de saída e, se $P_{\text{vap}}(T_{\text{out}}) \ge P_{\text{saída}} + P_{\text{atm}}$, o componente marca `riscoEbulicao1`/`riscoEbulicao2` (`temRiscoEbulicao()`) e o painel exibe o alerta "Risco de ebulição na saída".

#### Perdas de Carga Hidráulicas Independentes
Cada corrente calcula sua própria perda de carga por atrito/acessório singular com base na área hidráulica interna e no coeficiente local $K$:
$$\Delta P_1 = K_{\text{local}} \cdot \frac{\rho_1 v_1^2}{2}, \qquad \Delta P_2 = K_{\text{local}} \cdot \frac{\rho_2 v_2^2}{2}$$

#### Pressões Hidráulicas e Isolamento entre Correntes
O trocador de calor opera com segregação hidráulica independente entre a Corrente 1 e a Corrente 2:
- A Corrente 1 determina sua pressão de entrada específica $P_{1,\text{in}}$ a partir das contribuições na porta `in1` e fornece pressão de saída na porta `out1`:
  $$P_{1,\text{out}} = \max(0, P_{1,\text{in}} - \Delta P_1)$$
- A Corrente 2 determina sua pressão de entrada específica $P_{2,\text{in}}$ a partir das contribuições na porta `in2` (ou `out2` em contracorrente) e fornece pressão de saída na porta de descarga correspondente:
  $$P_{2,\text{out}} = \max(0, P_{2,\text{in}} - \Delta P_2)$$

O método `getPressaoEntradaPortaBar(portId)` em `BaseComponente.js` calcula a pressão média ponderada de escoamento filtrada exclusivamente pela porta e corrente selecionada. No solver global, cada conexão do trocador é ligada ao nó da própria corrente (`resolveConnectionSourceNodeId` / `resolveConnectionTargetNodeId`), prevenindo que uma corrente de menor pressão contamine a pressão motriz de uma corrente de maior pressão e evitando reduções artificiais de vazão.

#### Representação Nodal em Grafos Hidráulicos
No solver global simultâneo (`GlobalHydraulicSolver.js`), o trocador de calor é modelado como **4 nós lógicos distintos** (`${id}:in1`, `${id}:out1`, `${id}:in2`, `${id}:out2`) interconectados por **2 ramos internos independentes**, um por corrente. O sentido de cada ramo vem das portas efetivamente ligadas (`resolveHeatExchangerInletPort`): a porta que recebe uma conexão de entrada é a admissão, de modo que, em **contracorrente**, a Corrente 2 entra por `out2` e sai por `in2`; em **co-corrente / paralelo**, entra por `in2`.

Essa representação garante continuidade topológica nos nós de conexão e viabiliza a solução simultânea de circuitos fechados onde uma ou ambas as correntes pertençam a anéis de recirculação.

#### Perfis Contínuos de Temperatura e Monitoramento (`HeatExchangerChartAdapter.js`)
Para fins de monitoramento gráfico e análise de processo, o simulador resolve a distribuição de temperatura ao longo da coordenada adimensional de comprimento $z \in [0, 1]$ (onde $z = 0$ representa a entrada da Corrente 1 e $z = 1$ a saída da Corrente 1):

1. **Modo Utilidade Térmica:**
   $$T_1(z) = T_{1,\text{in}} + (T_{1,\text{out}} - T_{1,\text{in}}) \cdot \frac{1 - e^{-NTU \cdot z}}{1 - e^{-NTU}}, \qquad T_2(z) = T_{\text{serviço}}$$

2. **Modo Corrente Paralela (Co-corrente):**
   Com $\alpha = UA \left(\frac{1}{C_1} + \frac{1}{C_2}\right)$:
   $$T_1(z) = T_{1,\text{in}} + (T_{1,\text{out}} - T_{1,\text{in}}) \cdot \frac{1 - e^{-\alpha z}}{1 - e^{-\alpha}}$$
   $$T_2(z) = T_{2,\text{in}} + (T_{2,\text{out}} - T_{2,\text{in}}) \cdot \frac{1 - e^{-\alpha z}}{1 - e^{-\alpha}}$$

3. **Modo Contracorrente:**
   Com $\beta = UA \left(\frac{1}{C_1} - \frac{1}{C_2}\right)$:
   - Para $C_1 \ne C_2$:
     $$T_1(z) = T_{1,\text{in}} + (T_{1,\text{out}} - T_{1,\text{in}}) \cdot \frac{1 - e^{-\beta z}}{1 - e^{-\beta}}$$
     $$T_2(z) = T_{2,\text{out}} + \frac{C_1}{C_2} \cdot [T_1(z) - T_{1,\text{in}}]$$
   - Para $C_1 \approx C_2$, a distribuição degenera para linear:
     $$T_1(z) = T_{1,\text{in}} + (T_{1,\text{out}} - T_{1,\text{in}}) \cdot z$$
     $$T_2(z) = T_{2,\text{out}} + (T_{2,\text{in}} - T_{2,\text{out}}) \cdot z$$

O adaptador `HeatExchangerChartAdapter.js` mapeia essas funções analíticas em 40 pontos discretos, posiciona os pontos de operação das entradas e saídas e aplica a unidade de exibição de temperatura selecionada pelo usuário (°C, °F ou K).

#### Diagnóstico e Integração de Topologia
- O motor consulta `engine.isTrocadorComDuasCorrentes(trocador)` para verificar a presença de ambas as correntes.
- Quando duas correntes estão ativas, a edição da temperatura de serviço no painel é bloqueada (`temperaturaServicoEditavel: false`), e o diagnóstico informa que a troca térmica é governada pela Corrente 2.
- A remoção de qualquer das conexões da Corrente 2 reverte automaticamente o trocador para o modo utilidade com temperatura de serviço editável.

---

### 4.6 Controlador de Nível PID (`LevelController.js`)
Os tanques contam com controladores de nível PID discretos que calculam ações corretivas a cada tick sobre válvulas de controle atuadoras:

#### Erro Normalizado
O erro de controle $e(t)$ é normalizado em relação à altura útil para manter os ganhos independentes das dimensões do tanque:

$$e(t) = \frac{SP}{100} - \frac{V}{V_{\max}} \quad \in [-1, \; 1]$$

(SP em %, nível como fração do volume; como o tanque é prismático, é o mesmo que a fração da altura útil).

#### Equação do Sinal de Controle
O sinal de saída calculado $u(t)$ é a soma clássica das parcelas Proporcional, Integral e Derivativa:

$$u(t) = K_p \cdot e(t) + K_i \cdot \int_{0}^{t} e(\tau)d\tau + K_d \cdot \frac{de(t)}{dt}$$

*   **Anti-Windup (Integração Condicional):** A parcela integral deixa de acumular enquanto a saída está saturada e o erro empurraria o atuador ainda mais para o limite, com teto de segurança $|K_i \cdot \text{integral}| \le 1$. A integral **não** é zerada quando o erro troca de sinal: em regime ela sustenta a abertura de equilíbrio da válvula (com entrada constante e só válvula de saída, $u < 0$ precisa de integral persistente). O reset por troca de sinal, removido em 2026-10-08, causava um ciclo limite permanente (ex.: `T-07` oscilando entre 572 e 622 L com a válvula entre 3 % e 38 %).
*   **Ganhos Padrão do Lab:** Reescalados para erro normalizado ($K_p = 4.0$, $K_i = 0.6$, $K_d = 0.0$ - efetivamente um controlador **PI** estável e suave).
*   **Faixa dividida (split range):** $u \in [-1, 1]$. Com $u > 0$, as válvulas de entrada abrem em $u \cdot 100\%$; com $u < 0$, as de saída abrem em $-u \cdot 100\%$. Bombas da perna controlada ficam em 100% enquanto o set point está ativo.
*   **Zona morta com histerese (só com válvulas de entrada e de saída):** com $|e| \le 0{,}25\%$, o controlador entra em repouso ($u = 0$, integral zerada, válvulas fechadas na hora) e só volta a atuar com $|e| > 0{,}75\%$.
*   **Derivada:** é diferença regressiva sobre o **erro**; com $K_d \ne 0$, um degrau no set point gera um chute derivativo. A forma usual deriva só a medição. Como o padrão tem $K_d = 0$, isso não aparece.

---

## 5. Algoritmo do Solver Hidráulico

### 5.0 Solver Global Simultâneo (`GlobalHydraulicSolver.js`, padrão)
Desde a migração estrutural, toda a rede (malhas abertas e fechadas) é resolvida de uma vez pelo **Global Gradient Algorithm** (Todini–Pilati, o mesmo do EPANET):

*   **Incógnitas:** pressões manométricas dos nós (`${id}:in`, `${id}:out`; no trocador `in1/out1/in2/out2`) e vazões dos ramos (conexões, válvulas, bombas, correntes do trocador).
*   **Condições de contorno:** fonte = pressão imposta com teto de vazão (`vazaoMaxima`); dreno = contrapressão imposta; tanque = pressões dos bocais (seção 4.3) com teto de saída $V/dt$.
*   **Equação de cada ramo:** $P_{\text{de}} - P_{\text{para}} = \Phi(Q)$, com $\Phi$ = perdas (Darcy-Weisbach + $K$ locais + $K$ da válvula pelo $C_v$ efetivo) $-$ ganho estático $-$ carga da bomba $+$ **inércia**.
*   **Inércia do fluido (Euler implícito):** cada tubo contribui $I\,(Q - Q_{\text{anterior}})/dt$ com $I = \rho L / A$ (em bar/(L/s²): $I = \rho L/(A \cdot 10^8)$). Isso substitui o relaxamento empírico do solver legado: a vazão acelera fisicamente conforme $dQ/dt = (A/\rho L)\,\Delta P$ e o golpe de partida é amortecido sem parâmetros arbitrários. Antes do passo de Newton, `reconcilePreviousFlows(links)` torna conservativas as vazões históricas ($Q_{\text{anterior}}$) nos equipamentos passantes de volume zero (bombas, válvulas e correntes de trocador): aberto, o lado que excede $\min(\sum Q_{\text{in}}, \sum Q_{\text{out}})$ é reescalado proporcionalmente; fechado, os dois lados vão a zero. Isso evita picos espúrios de pressão em nós internos quando a simulação parte de snapshots não divergência-zero.
*   **Newton:** linearização $p = 1/\Phi'(Q)$, sistema nodal SPD resolvido por Cholesky (eliminação gaussiana como reserva) e atualização $Q \leftarrow (Q - p\Phi) + p(P_{\text{de}} - P_{\text{para}})$.
*   **Conjuntos ativos (estilo EPANET):** todos os ramos (canos, válvulas, bombas e correntes de trocador) são unidirecionais, exceto os ramos internos do vaso fechado (`bidirectional: true`). Eles fecham se $Q < 0$ e reabrem quando a pressão motriz volta a ser positiva. A válvula do DWSIM dinâmico também não permite fluxo reverso (`Valve.vb`: com $P_2 > P_1$, `Wi` vira 0). Fontes que atingem `vazaoMaxima` passam a injetar vazão fixa; tanques que esvaziam limitam a saída a $V/dt$; vasos fechados têm um colchão implícito (nó de gás ligado aos bocais, com a pressão de Boyle no fim do passo, $P_{\text{gás}}(V_0 + Q_{\text{líq}}\,\Delta t)$) e tetos de vazão nos ramos internos: no colchão, gás no piso (trava hidráulica, só entra o que sai); no bocal de saída, o disponível $/dt$ mais o que entra (`addClosedTankCushion`, `updateTankCushionCaps`). Ramo no teto vira injeções iguais e opostas nas pontas, sem criar nem perder massa. Se um teto de fonte e um do vaso ficam num mesmo grupo de nós sem nenhuma pressão fixa (fonte injetando 50 L/s, vaso absorvendo 0), a massa imposta não fecha: `releaseConflictingCaps` soma as vazões impostas em cada grupo sem pressão fixa e solta os tetos do lado que sobra (entrada ou saída) para o passe seguinte. Um vaso já no limite começa o passo com o colchão travado, e a bomba resiste ao fluxo reverso durante o Newton ($-\Delta P_{\text{bomba}}(0) + 10^3\,Q$ para $Q < 0$): com a curva plana abaixo de zero, ela viraria um curto, e com os nós do vaso livres isso criava massa. Grupos com alguma pressão fixa não são mexidos, o que evita ping-pong entre ramos independentes.
*   **Separação de coluna (DVCM):** nó interno (não fronteira, não tanque com nível — os bocais do vaso passante entram —, com canos de inércia ligados) que cairia abaixo de $P_{\text{vap}}$ vira o estado ativo `cavity` (`assignCavityNodes`, `updateColumnSeparation`): pressão fixa em $P_{\text{vap}}$ e volume de vapor $V^{n+1} = V^n + \Delta t(\sum Q_{\text{sai}} - \sum Q_{\text{entra}})$ rastreado em `cavityVolumesL` (atualizado por `updateCavityVolumes`). Colapsa dentro do passo se $V < 0$ (nó livre com injeção $-V^n/\Delta t$) e satura no volume dos canos adjacentes (`cavitySaturated`). O gate inercial (`isInertiaDrivenSeparation`) só abre a cavidade se $P$ + puxões inerciais $\ge P_{\text{vap}}$; sub-Pv estática/térmica segue monofásica com `global_below_vapor_pressure`. Válvula, bomba, vaso passante e correntes do trocador recebem `estadoHidraulico.vazaoInternaLps` / `vazaoInternaPorCorrente` (a vazão que atravessa o equipamento difere da que sai pela porta com cavidade) e `estadoHidraulico.cavidadePorPorta[porta] = { volumeL, crescimentoLps }`.
*   **Diagnósticos:** `global_floating_reference` (ilha sem pressão de referência), `global_not_converged`, `global_status_not_settled` (passes de estado esgotados), `global_singular_matrix`, `pump_beyond_curve`, `global_below_vapor_pressure`, `floating_closed_loop_blocked` e `global_column_separation` (severidade `info`, com tags e volume total de vapor; não entra no banner da rede).

Depois da solução, as vazões e pressões são escritas nas conexões (`writeConnectionStates`), o fluido é propagado em ordem topológica (mistura nos nós, conteúdo dos tanques, saída do trocador com o atraso térmico) e as métricas de bomba (NPSH, eficiência, fator de cavitação) são atualizadas.

> [!NOTE]
> O solver legado (push-based + nodal por ilhas) e o toggle **Solver legado** foram removidos em 2026-11-09; o solver global é o único motor hidráulico.

---

### 5.6 Detecção de Regime Permanente (`SteadyStateMonitor.js`)
A cada passo, o monitor mede a taxa de variação de todas as leituras — vazão de cada conexão, volume e temperatura de cada tanque e temperaturas de saída de cada trocador — e declara **regime permanente** quando todas ficam abaixo da resolução prática por $10\text{ s}$ seguidos:

| Grandeza | Tolerância |
|---|---|
| Vazão | $\lvert dQ/dt \rvert \le 10^{-3}\text{ L/s}^2$ |
| Volume de tanque | $\lvert dV/dt \rvert \le 10^{-3}\text{ L/s}$ |
| Temperatura | $\lvert dT/dt \rvert \le 10^{-3}\text{ °C/s}$ |

O indicador da toolbar mostra "Regime transiente" (com a grandeza que mais varia no tooltip) ou "Regime permanente · desde t = …". Qualquer perturbação (abrir válvula, mudar setpoint) devolve o estado a transiente no passo seguinte. A exportação de dados registra o tempo simulado e o instante em que o regime foi atingido.

## 6. Validação e Comparação com Outros Simuladores

Os resultados do GAAP Virtual Lab podem ser validados e comparados com simuladores comerciais de processos químicos (como DWSIM ou Aspen Plus). É essencial compreender as premissas adotadas por cada plataforma para realizar comparações coerentes.

### 6.1 Diferenças de Modelagem

| Característica | GAAP Virtual Lab | DWSIM / Aspen Plus |
|---|---|---|
| **Regime de Simulação** | Dinâmico em tempo real (inércia do fluido nos tubos, integração de tanques por Euler, atraso térmico do trocador); atinge regime permanente sozinho. | DWSIM dinâmico: Euler explícito de passo fixo; DWSIM/Aspen estacionário: balanço instantâneo. |
| **Balanço Hidráulico** | Solver global simultâneo (GGA/Newton) com conjuntos ativos e inércia. | DWSIM dinâmico: vazões algébricas por $K_v$ a cada passo, tanque atmosférico, sem tubos; estacionário: Newton global. |
| **Separabilidade de Perdas** | Perdas de canos e perdas de componentes passantes (válvulas, trocadores) são tratadas de forma totalmente isolada. | Perdas de carga de válvulas e conexões podem ser aglutinadas em trechos hidráulicos. |

### 6.2 Diretrizes de Comparação
Para comparar a perda de carga de uma tubulação simples com o DWSIM (tratado como um segmento de tubo reto - *Straight Tube*):
1.  **Isolar Perdas de Acessórios:** Não misturar perdas locais de válvulas ou trocadores no mesmo trecho.
2.  **Utilizar o Termo Canônico do Cano:** Consultar o campo `pipePressureDropBar` ("Queda de pressão no Cano") exibido no painel e na exportação tabular. Esse campo considera puramente a perda por atrito distribuído de Darcy-Weisbach e a perda local configurada no próprio Cano ($K_{\text{local}}$), sem acumular as quedas térmicas ou de válvulas adjacentes.
3.  **Habilitar Altura Relativa:** Caso o cenário contenha desníveis geométricos, certifique-se de que a opção de altura relativa esteja ativada em ambas as ferramentas para balancear o termo de pressão hidrostática estática.

### 6.3 Exportação DWSIM CurveSet
Para facilitar testes cruzados de bombas industriais, o simulador permite exportar a curva de operação da bomba selecionada em um formato JSON padronizado lido pela biblioteca de curvas de bombas do DWSIM (*CurveSet*). Os dados exportados contêm arrays de pontos estruturados:
*   Vazão em metros cúbicos por segundo ($\text{m}^3\text{/s}$).
*   Carga hidráulica em metros de coluna de fluido ($\text{m}$).
*   Potência mecânica no eixo em kilowatts ($\text{kW}$).
*   Eficiência em termos percentuais ($\%$, ex: $78.0$).

### 6.4 Importação de Simulações DWSIM (.dwxmz e .dwxm)
Para promover interoperabilidade com plantas reais e modelos criados no DWSIM, o módulo `DwsimImporter.js` permite carregar fluxogramas completos de processos:
*   **Formatos Suportados:** Pacotes `.dwxmz` (arquivo ZIP contendo o XML do fluxograma compactado com `deflate-raw`) e arquivos `.dwxm` (XML puro em texto legível).
*   **Mapeamento de Equipamentos:**
    *   `Pump` $\to$ `BombaLogica` (`pump`) com carga manométrica e potência associadas.
    *   `Valve` $\to$ `ValvulaLogica` (`valve`) com conversão dimensional de $C_v$ e $K_v$ ($K_v \approx 0{,}865 \cdot C_v$).
    *   `Tank` $\to$ `TanqueLogico` (`tank`) com volume e geometria úteis. Caso exista um controlador PID (`PIDController`, `Controller`) ou medidor de nível (`LevelGauge`) associado ao tanque (diretamente ou via `SelectedObjectID`), o importador extrai o SetPoint, parâmetros $K_p$, $K_i$ e $K_d$, normaliza o setpoint em porcentagem (0–100% da altura útil) e ativa o controle dinâmico de nível (`setpointAtivo: true`).
    *   `HeatExchanger`, `ShellAndTubeHeatExchanger`, `PlateHeatExchanger`, `Cooler`, `Heater`, `AirCooler`, `FiredHeater` $\to$ `TrocadorCalorLogico` (`heat_exchanger`) com recuperação do coeficiente global de troca $UA$ ($\text{W/K}$), área de troca $A$ ($\text{m}^2$), coeficiente global $U$ ($\text{W/(m}^2\cdot\text{K)}$ com $UA = U \cdot A$), temperatura de serviço/utilidade ($T_{\text{serviço}}$), coeficiente de perda localizada $K$ e efetividade máxima configurada. A conversão de temperaturas absolutas em Kelvin para Celsius é realizada automaticamente ($T_{^\circ\text{C}} = T_{\text{K}} - 273{,}15$ para $T > 150$). Tags visuais são atribuídas conforme a função (`TC` para trocadores de processo, `RF` para resfriadores/air coolers e `AQ` para aquecedores/aquecedores a fogo).
    *   `MaterialStream` sem nó a montante $\to$ `FonteLogica` (`source`) com temperatura (convertida de Kelvin para Celsius e associada diretamente ao objeto de fluido da fonte), pressão manométrica (convertida de Pascal absoluto do DWSIM para bar manométrico via $\max(0, P_{\text{Pa}}/10^5 - P_{\text{atm}})$), vazão máxima e propriedades termofísicas das fases da corrente ($\rho$, $\mu$, $c_p$, $P_{\text{vap}}$) importadas. Quando a temperatura da corrente diferir de 25 °C ou houver propriedades customizadas, o `fluidoEntradaPresetId` é definido como `'custom'` para garantir consistência termodinâmica. O $c_p$ gravado pelo DWSIM na corrente vira o $c_p$ de referência na temperatura da corrente; para a água, a variação com $T$ segue a IAPWS a partir dele. Atenção: com o `RaoultPropertyPackage`, a entalpia do DWSIM não é a integral do $c_p$ que ele informa (no template, o $\Delta h$ da corrente quente implica $c_p$ = 4,270 kJ/(kg·K), enquanto o $c_p$ gravado é ~4,20), então temperaturas de saída de trocadores podem diferir alguns décimos de grau; para validar a térmica, prefira o pacote Steam Tables (IAPWS-IF97) no DWSIM.
    *   `MaterialStream` sem nó a jusante $\to$ `DrenoLogico` (`sink`) com a contrapressão de descarga de processo convertida de Pascal absoluto para bar manométrico ($P_{\text{Pa}}/10^5 - P_{\text{atm}}$, negativo sob vácuo; o painel aceita até $-P_{\text{atm}}$).
    *   `Pipe` (`PipeSegment`) $\to$ Parâmetros físicos do `ConnectionModel` (diâmetro interno $D$, comprimento físico $L$, rugosidade $\varepsilon$ e perda localizada $K$) extraídos recursivamente das seções serializadas sob `Profile > Sections`. Cada seção vale `Quantidade` vezes, como no laço do `Pipe.vb`. Acessórios seguem o `Kfit` do DWSIM pelo índice entre colchetes do `TipoSegmento`: os de L/D (curvas, válvulas de linha, tês, joelhos) viram comprimento equivalente $(L/D)\cdot D$; os de $K$ (entradas, saídas, contrações, expansões, reduções) somam-se a `perdaLocalK` convertidos para a velocidade do cano, $K\cdot(D_{\text{ref}}/D_{\text{acessório}})^4$. O ΔP fixo (`[27]`) e índices desconhecidos não são traduzidos e contam como ignorados.
    *   **Elevação (`<Elevacao>`) não é importada:** o GAAP só tem desnível pela posição vertical com altura relativa, e as posições importadas vêm do desenho do DWSIM. O importador soma a elevação de cada cano (só tubo reto, × `Quantidade`) em `stats.ignoredElevations`, e a importação avisa o cano, o desnível e a ordem de grandeza de $\rho g \Delta z$, com a instrução de ligar a altura relativa e reposicionar os componentes. A planta importada sai sempre com a altura relativa desligada.
*   **Mapeamento de Múltiplas Correntes e Sentido de Escoamento:** Em trocadores de calor com duas correntes de processo:
    *   O importador extrai os índices locais e remotos dos conectores DWSIM (`AttachedFromConnIndex`, `AttachedToConnIndex` e posição sequencial).
    *   A primeira corrente de processo (índice 0) vincula-se sempre à entrada `in1` (lado esquerdo) e saída `out1` (lado direito).
    *   A segunda corrente (índice 1) respeita o modo de escoamento configurado no DWSIM (`FlowDirection`):
        *   **Contracorrente (`CounterCurrent` / `0` - padrão DWSIM):** a corrente fria/secundária entra pela porta `out2` (lado direito) e sai pela porta `in2` (lado esquerdo), estabelecendo escoamento em sentido oposto e orientando a detecção automática do GAAP para o modo analítico de contracorrente.
        *   **Cocorrente / Paralelo (`CoCurrent` / `1`):** a corrente secundária entra pela porta `in2` (lado esquerdo) e sai pela porta `out2` (lado direito), convergindo para o modo analítico paralelo.
    *   Os nós de conexão possuem offsets visuais e tipos de porta precisamente alinhados com o DOM SVG do trocador (`ComponentVisualSpecs.js`), assegurando que as portas `in2` e `out2` operem como `inout`.
*   **Normalização e Layout Inteligente Anti-Colisão (`arrangeDwsimLayout`):**
    *   As grandezas de pressão em Pascal são convertidas para bar ($1\text{ Pa} = 10^{-5}\text{ bar}$) e as vazões em $\text{m}^3/\text{s}$ para $\text{L/s}$.
    *   Como os ícones no DWSIM são compactos ($20\text{--}50\text{ px}$) enquanto no GAAP os componentes visuais são maiores ($80\text{--}200\text{ px}$), as coordenadas brutas resultavam em sobreposições (ex: válvulas dentro do tanque ou saídas dentro do trocador de calor).
    *   O importador aplica o algoritmo de layout topológico `arrangeDwsimLayout`:
        1. **Particionamento em Ilhas:** Circuitos independentes são identificados e empilhados verticalmente com margem limpa de separação ($120\text{ px}$).
        2. **Níveis Topológicos (DAG Ranks):** Componentes são organizados em colunas sequenciais no sentido do fluxo de processo (esquerda $\to$ direita). Ciclos de reciclo/retroalimentação são detectados via DFS e tratados como arestas de retorno sem bloquear o ordenamento acíclico.
        3. **Espaçamento e Tubulações Visíveis:** Define folga horizontal mínima de $120\text{ px}$ entre a borda do componente montante e a do jusante, garantindo espaço confortável para visualização do fluxo, setas dinâmicas e seleção por clique.
        4. **Alinhamento Hidráulico Vertical:** A saída inferior de tanques ($y + 200$) alinha-se perfeitamente com válvulas subsequentes ($y + 160$), e as duas correntes de trocadores de calor alinham-se simetricamente em ramos paralelos.
        5. **Alinhamento à Grade:** Todas as coordenadas $(x, y)$ são quantizadas na grade padrão do GAAP (`GRID_SIZE = 40`), produzindo esquemáticos industriais claros, elegantes e sem qualquer sobreposição.

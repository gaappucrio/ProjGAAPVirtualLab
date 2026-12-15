# Modelagem Matemática e Física do Simulador GAAP Virtual Lab

Este documento detalha o arcabouço matemático e as leis físicas que regem a simulação de processos do GAAP Virtual Lab. O objetivo é fornecer embasamento científico para documentação, artigos e validação.

## 1. Fundamentos da Mecânica dos Fluidos em Tubulações

A modelagem de perda de carga distribuída nas conexões e tubos baseia-se na **Equação de Darcy-Weisbach**:

$$\Delta P = f \cdot \frac{L}{D} \cdot \frac{\rho \cdot v^2}{2}$$

Onde:
- $\Delta P$: Perda de pressão (Pa, convertida para bar no simulador)
- $f$: Fator de atrito de Darcy
- $L$: Comprimento do tubo (m): o digitado pelo usuário (padrão 0 m, cano ideal; com altura relativa e $L>0$, $\max(L, |\Delta z|)$). A posição horizontal no canvas não entra, como a posição no fluxograma do DWSIM.
- $D$: Diâmetro interno (m)
- $\rho$: Densidade do fluido (kg/m³)
- $v$: Velocidade média do fluxo (m/s)

### Cálculo do Fator de Atrito ($f$)
O fator de atrito depende intrinsecamente do Regime de Escoamento, classificado pelo **Número de Reynolds ($Re$)**:

$$Re = \frac{v \cdot D}{\nu} = \frac{\rho \cdot v \cdot D}{\mu}$$

Onde:
- $\nu$: Viscosidade cinemática do fluido (m²/s)
- $\mu$: Viscosidade dinâmica absoluta (Pa·s)

O simulador usa as mesmas três fórmulas do DWSIM (`FlowPackageBaseClass.FrictionFactor`, em `PipeHydraulics.js`):

1. **Regime Laminar ($Re < 2100$):**
   Aplica-se a solução exata da equação de Hagen-Poiseuille:

   $$f = \frac{64}{Re}$$

2. **Regime de Transição ($2100 \le Re \le 4000$):**
   Usa-se a **correlação de Churchill (1977)**, a mesma que o DWSIM aplica nessa faixa:

   $$f = 8\left[\left(\frac{8}{Re}\right)^{12} + \frac{1}{(A+B)^{1.5}}\right]^{1/12},\quad A = \left[2.457\,\ln\frac{1}{(7/Re)^{0.9} + 0.27\,\varepsilon/D}\right]^{16},\quad B = \left(\frac{37530}{Re}\right)^{16}$$

3. **Regime Turbulento ($Re > 4000$):**
    Para regimes turbulentos, a rugosidade relativa da parede do tubo ($\varepsilon / D$) torna-se relevante. Para evitar a formulação iterativa de Colebrook-White em tempo real, o simulador aplica a **aproximação explícita de Chen (1979)**, a mesma do DWSIM:

    $$a_1 = \log_{10}\left[\frac{(\varepsilon/D)^{1{,}1096}}{2{,}8257} + \left(\frac{5{,}8506}{Re}\right)^{0{,}8961}\right],\quad b_1 = -2\log_{10}\left[\frac{\varepsilon/D}{3{,}7065} - \frac{5{,}0452\,a_1}{Re}\right],\quad f = \frac{1}{b_1^{2}}$$

    O Swamee-Jain, usado antes nesta faixa, diferia do Chen em 0,14% nas condições dos templates de validação ($Re \approx 1{,}4\cdot10^5$, $\varepsilon/D \approx 5{,}7\cdot10^{-4}$); o Chen é o que reproduz o DWSIM.

**Suavização das fronteiras (decisão de projeto, desvio do DWSIM).** O DWSIM troca de fórmula em degrau em $Re = 2100$ e $Re = 4000$. Esses degraus faziam o Newton do solver oscilar quando o Reynolds de um trecho cruzava a fronteira, então o GAAP os suaviza com *smoothstep* ($w = 3t^2 - 2t^3$, contínuo com derivada contínua, $C^1$) em duas faixas:

- $2000 \le Re \le 2300$: $f = (1-w)\,\dfrac{64}{Re} + w\,f_{\text{Churchill}}$, com $t = (Re - 2000)/300$;
- $3500 \le Re \le 4500$: $f = (1-w)\,f_{\text{Churchill}} + w\,f_{\text{Chen}}$, com $t = (Re - 3500)/1000$.

Fora dessas faixas o valor é idêntico ao do DWSIM (testado a $10^{-9}$ relativo); dentro delas o desvio é pequeno (Churchill e $64/Re$ diferem cerca de 0,6% em $Re = 2100$; Churchill e Chen, de 0,5% a 2,6% em $Re = 4000$, conforme $\varepsilon/D$). A continuidade ($|f(Re+\delta) - f(Re-\delta)|/f < 10^{-3}$ em $Re \in [10^3, 10^6]$) é verificada para $\varepsilon/D$ = 0, $10^{-4}$, $10^{-2}$ e 0,05. Não há piso para $f$; o teto de segurança é $f \le 0{,}15$ (acima do laminar). A classificação de regime exibida ao usuário segue os limites 2100 e 4000.

### Perdas de Carga Localizadas
Válvulas, curvas e trocadores de calor adicionam perdas singulares, modeladas pelo coeficiente constante de perda de carga ($K$):

$$\Delta P_{local} = K \cdot \frac{\rho \cdot v^2}{2}$$

Onde:
- $\Delta P_{local}$: Perda de pressão localizada ou singular (Pa, convertida internamente para bar via divisão por $10^5$)
- $K$: Coeficiente adimensional de perda de carga localizada da singularidade ($-$)
- $\rho$: Densidade do fluido em escoamento ($kg/m^3$)
- $v$: Velocidade média de escoamento do fluido na seção transversal da conexão ($m/s$)

O simulador soma o coeficiente $K$ de todos os componentes da malha à parcela distribuída calculada por Darcy-Weisbach. Os coeficientes $K$ de acessórios e o $K$ equivalente do $C_v$ são tratados como constantes de escoamento turbulento; a dependência de Reynolds da rede entra pelo fator de atrito de Darcy do trecho (não há fator empírico adicional multiplicando $K$).

## 2. Modelagem das Bombas Centrífugas

As bombas fornecem carga (Head) ao fluido utilizando equações interpoladas de diagramas de fabricantes adaptadas pelas **Leis de Afinidade das Máquinas de Fluxo**.

### Curva de Performance ($H \times Q$)
A curva de pressão desenvolvida pela bomba é uma parábola que cai de $H_{max}$ (shutoff) a zero em $Q_{max}$, já escalada pelas leis de afinidade (`BombaLogica.getCurvaPressaoEstendidaBar`):

$$H = H_{max} \cdot \omega^2 \cdot \left(1 - \left(\frac{Q}{Q_{max} \cdot \omega}\right)^2 \right)$$

Onde:
- $H$: Carga fornecida pela bomba (mca)
- $H_{max}$: Carga máxima na vazão nula (Shut-off head), na rotação máxima
- $Q$: Vazão de operação (L/s ou m³/s)
- $Q_{max}$: Vazão em que a curva zera (`vazaoNominal`), na rotação máxima
- $\omega = N / N_{max} \in [0, 1]$: acionamento efetivo; $Q_{max} \cdot \omega$ tem piso de $0{,}05\,Q_{max}$

Acima de $Q_{max} \cdot \omega$ a parábola continua negativa: a bomba deixa de somar carga e passa a dissipar, como uma resistência, e o solver emite o aviso `pump_beyond_curve`. O DWSIM, no modo Curves, interrompe o cálculo fora da faixa da curva (`Pump.vb`, `InterpolateCurve`).

**Modo ΔP fixo (`modoCurva = 'dpFixo'`).** O DWSIM só usa curvas no modo *Curves*; em *Delta P*, *Pressão de saída* e *Potência* (`Pump.vb`, ramos `Delta_P`/`OutletPressure`/`Power`) o aumento de pressão é fixo e a eficiência é o valor digitado, ambos independentes da vazão. No GAAP esse modo faz $\Delta P = \Delta P_{fixo}\,\omega^2$ (só a afinidade do acionamento; em $\omega = 1$ é constante), sem fator de densidade (o ΔP do DWSIM é em pressão, não em carga), $\eta$ constante e NPSHr constante. Não há fim de curva nem aviso `pump_beyond_curve`; `pressaoMaxima` guarda o $\Delta P$ fixo e `vazaoNominal` serve só de faixa do gráfico e de chute inicial do solver. O importador usa esse modo quando `<CalcMode>` não é `Curves` e toma a vazão da corrente ligada à bomba para a faixa do gráfico (o `CurveFlow` do DWSIM só é preenchido no ramo Curves, então fica em 0 nos outros modos).

O parâmetro `pressaoMaxima` da bomba é o $\Delta P$ de shutoff medido com a água de referência ($\rho_{\text{ref}} = 997\text{ kg/m}^3$). Como uma bomba centrífuga entrega a mesma **altura manométrica** para qualquer líquido, o ganho de pressão escala com a densidade do fluido bombeado:

$$\Delta P_{\text{bomba}}(Q) = \rho \, g \, H(Q) = \Delta P_{\text{curva}}(Q) \cdot \frac{\rho}{\rho_{\text{ref}}}$$

A curva $H \times Q$ já representa a carga líquida entregue ao fluido; a eficiência afeta apenas a potência de eixo e não é descontada novamente como perda hidráulica interna.

### Leis de Afinidade (Inversores de Frequência - VFD)
O simulador permite a alteração da rotação da bomba (Atuador de acionamento de 0 a 100%). O impacto é calculado usando as Leis de Afinidade exatas:
1. **Vazão:** Diretamente proporcional à rotação ($Q \propto N$).
2. **Pressão (Head):** Proporcional ao quadrado da rotação ($H \propto N^2$).
3. **Potência:** Proporcional ao cubo da rotação ($P \propto N^3$).
4. **NPSH requerido:** Proporcional ao quadrado da rotação ($NPSH_r \propto N^2$).

A eficiência é invariante ao longo da parábola de afinidade, porque o ponto de melhor eficiência (BEP) acompanha a rotação. É o mesmo tratamento do DWSIM (`Pump.vb`, modo Curves: carga e NPSHr × $s^2$, potência × $s^3$, eficiência lida em $Q/s$).

### Curva de Eficiência
A base da eficiência é uma parábola em torno do BEP (`BombaLogica.getCurvaEficienciaBase`):

$$\eta(Q) = \eta_{max} \cdot \left(1 - 0{,}32\left(\frac{Q - Q_{BEP}}{Q_{BEP}}\right)^2\right), \qquad Q_{BEP} = f_{BEP} \cdot Q_{max} \cdot \omega$$

com $f_{BEP}$ = `fracaoMelhorEficiencia` (padrão 0,72) e $\eta$ limitada a $[\min(0{,}18;\ \eta_{max});\ \eta_{max}]$. O valor reportado no ponto de operação é o mesmo da curva do gráfico e do exportador. É um modelo didático, não uma norma; quando a bomba vem do DWSIM com curvas, o importador toma $\eta_{max}$ e $f_{BEP}$ do ponto de maior eficiência da curva.

A eficiência reportada (painel, gráfico, exportação) é $\eta = P_{hid}/P_{eixo}$, com $P_{eixo}$ da curva de potência abaixo; ela coincide com a parábola a partir do BEP e cai a 0 em $Q = 0$.

### Curva de Potência no Eixo e Shutoff
Com $P_{hid} = \Delta P \cdot Q$ (`getPotenciaHidraulicaKw`), a potência no eixo é (`BombaLogica.getCurvaPotenciaEixoKw`):

$$P_{eixo}(Q) = \frac{P_{hid}(Q)}{\eta_{base}(Q)} + P_0 \left(1 - \frac{Q}{Q_{BEP}}\right)^2 \;\;(Q < Q_{BEP}), \qquad P_0 = f_{sh} \cdot P_{BEP}, \quad P_{BEP} = \frac{P_{hid}(Q_{BEP})}{\eta_{max}}$$

- $f_{sh}$ = `potenciaShutoffFracao` (padrão 0,45, editável de 0 a 200%): potência com a descarga fechada como fração da potência no BEP. O segundo termo representa as perdas que só existem abaixo do BEP (recirculação, atrito de disco sem vazão para levar o calor); ele some no BEP, então $\eta_{max}$ e $Q_{BEP}$ não mudam e $\eta \le \eta_{max}$ em toda a curva.
- $P_{BEP}$ escala com $\omega^3$ e com $\rho$, então $P_0$ segue as leis de afinidade.
- $f_{sh} = 0$ reproduz o modelo anterior e o DWSIM. No `Pump.vb`, com vazão zero o cálculo sai antes das curvas e zera a potência (linhas 693-725); no modo Curves a potência vem da curva de potência, se habilitada, ou de $\dot m g H/\eta$ (linhas 850-856).
- Não há norma com um percentual fixo de potência no shutoff: o padrão 0,45 é didático, apoiado na indicação de que, em baixa vazão, uma bomba radial típica consome menos da metade da potência do BEP ([Pumps & Systems](https://pumpsandsystems.com/follow-these-steps-more-reliable-pump)). Bombas de fluxo misto e axiais podem passar de 100%.
- No modo ΔP fixo não há BEP e o termo não existe.
- O exportador de curvas para o DWSIM grava essa mesma curva de potência (com $P_0$ em $Q = 0$) e a eficiência correspondente, com piso de 0,1% só no ponto $Q = 0$: o `Pump.vb` lança erro com $\eta \le 0$ em qualquer vazão positiva (linhas 826-828). O importador lê $f_{sh}$ da curva de potência do DWSIM quando ela começa em $Q \approx 0$ (razão entre o primeiro ponto e a potência interpolada no BEP); sem ela, grava o padrão. Arquivos salvos antes dessa curva (sem o campo) abrem com $f_{sh} = 0$, o comportamento da época.

### Aquecimento pelas Perdas e Vazão Mínima Térmica
As perdas $P_{eixo} - P_{hid}$ viram calor no líquido. Pelo balanço de energia ([Engineering ToolBox](https://www.engineeringtoolbox.com/pumps-temperature-increase-d_313.html)), a elevação de temperatura de quem passa pela bomba é (`GlobalHydraulicSolver.evaluatePumpHeating`):

$$\Delta T = \frac{P_{eixo} - P_{hid}}{\dot m \, c_p}$$

Perto do BEP é desprezível (centésimos de grau na bomba padrão), mas cresce sem limite quando $Q \to 0$. O GAAP usa $\Delta T$ **só para aviso**: a temperatura do escoamento não muda (no DWSIM, `H2 = Hi + potência·η/ṁ`, então as perdas também não aquecem o fluido). Com o líquido a $T + \Delta T$, recalcula-se o $NPSH_a$ estático com $P_{vap}(T + \Delta T)$:
- **`pump_shutoff`**: bomba ligada sem vazão; toda a potência aquece o líquido parado na carcaça (em operação real, até vaporizar).
- **`pump_low_flow_heating`**: o $NPSH_a$ frio basta para o $NPSH_r$, mas o do líquido aquecido não; a bomba está abaixo da vazão mínima térmica (conceito usado por fabricantes, ver [Pumps & Systems](https://pumpsandsystems.com/stable-versus-thermal-minimum-continuous-flow-centrifugal-pumps)). Usar a folga de NPSH como critério é uma escolha de modelagem do GAAP; não verifiquei se é a mesma de alguma norma.

A altura relativa entra pelo $NPSH_a$: com a bomba acima do tanque, a folga já começa menor e o aviso térmico aparece com menos aquecimento. A curva de $NPSH_r$ não foi alterada para baixa vazão (recirculação na sucção): faltou uma referência acessível com o formato dessa curva.

### Avaliação de Cavitação (NPSH)
A cavitação é modelada dinamicamente através do balanço de energia na linha de sucção.

**NPSH Disponível ($NPSH_a$):** Energia da instalação. O **padrão é o do DWSIM** (`Pump.vb`), só a parcela estática:

$$NPSH_a = \frac{P_{atm} + P_{hid} - \Delta P_{suc} - P_{vap}}{\rho \cdot g} = \frac{P_{suc\_abs} - P_{vap}}{\rho \cdot g}$$

Na prática algébrica do motor (`GlobalHydraulicSolver.evaluatePumpSuction`), ele recupera a pressão resultante do nó de sucção. Com a opção **"NPSHa realista"** ligada (`usarNpshaRealista`, padrão desligado), o GAAP passa à definição do Hydraulic Institute: carga total absoluta no bocal de sucção (estática + cinética) menos a carga da pressão de vapor:

$$NPSH_a = \frac{P_{suc\_abs} - P_{vap}}{\rho \cdot g} + \frac{v^2}{2g}$$

Onde:
- $P_{atm}$: Pressão atmosférica (Pa)
- $P_{hid}$: Pressão hidrostática da coluna de sucção (Pa)
- $\Delta P_{suc}$: Perdas de carga na linha de sucção (Pa)
- $P_{vap}$: Pressão de vapor do fluido na temperatura de operação (Pa)
- $P_{suc\_abs}$: Pressão absoluta no bocal de sucção da bomba (Pa)
- $v$: Velocidade no **cano de sucção** que chega ao flange (com mais de um cano, o de maior área; sem cano, o bocal da bomba)
- $g$: Aceleração da gravidade (9.81 m/s²)

Se a pressão estática absoluta cai abaixo de $P_{vap}$, a coluna se separa na sucção e $NPSH_a = 0$ (a carga cinética não é somada). No modo realista a carga cinética entra em rampa nos primeiros 0,004 bar de folga estática (um degrau fazia o aviso da bomba alternar a cada passo quando a sucção fica no piso da pressão de vapor).

**Diferença em relação ao DWSIM:** no padrão não há diferença: $NPSH = (P_i - P_{bolha}) / (\rho \cdot 9{,}81)$ (`Pump.vb`) e `npshCargaVelocidadeM` vale 0. No modo realista a diferença é o termo $v^2/2g$ (a $1{,}64$ m/s, por exemplo, 0,14 m); no placar `npm run validar:dwsim` compara-se $NPSH_a - v^2/2g$, que coincide com o padrão.

**NPSH Requerido ($NPSH_r$):** Mínimo exigido pela geometria interna da bomba. Varia com a vazão e com o acionamento ($\omega = N / N_{max} \in [0, 1]$) e é modelado em `BombaLogica.getCurvaNpshRequeridoM`:

$$NPSH_r = NPSH_{nominal} \cdot \max\left(0{,}05, \; \omega^{2}\right) \cdot \left( 0{,}42 + 0{,}58 \left(\frac{Q}{Q_{max} \cdot \omega}\right)^{1{,}8} \right)$$

com $Q / (Q_{max} \cdot \omega)$ limitado a $[0, 1]$ e $NPSH_r \geq 0{,}02\text{ m}$.

Onde:
- $NPSH_{nominal}$ (`npshRequeridoM`): NPSH exigido na **vazão máxima da curva** ($Q = Q_{max}$, rotação máxima). No BEP padrão ($0{,}72\,Q_{max}$), o valor é cerca de $0{,}74 \cdot NPSH_{nominal}$; em vazão nula, $0{,}42 \cdot NPSH_{nominal}$
- $N$: Rotação ou acionamento atual ($0$ a $100\%$)
- $N_{max}$: Rotação máxima de projeto

Caso $NPSH_a < NPSH_r$, a carga da bomba é multiplicada pelo fator de cavitação (lei de potência, não logística), resolvido junto com a rede (`calcularFatorCavitacao`):

$$f_{cav} = \left(\frac{NPSH_a}{\max(0{,}02;\ NPSH_r)}\right)^{1{,}7} \in [0, 1], \qquad H_{efetivo} = H \cdot f_{cav}$$

O fator só reduz a parte positiva da curva. Opinião, não norma: o HI define o $NPSH_r$ como o NPSH3 (queda de 3% na carga), então numa bomba real a carga já cai um pouco quando $NPSH_a = NPSH_r$; o modelo do GAAP só começa a degradar abaixo desse ponto.

### Potência Hidráulica e Potência de Eixo (BHP)
A energia mecânica transmitida ao escoamento e a potência absorvida pelo eixo da bomba são quantificadas analiticamente por:

$$P_{\text{hid}} = \frac{\Delta P_{\text{bar}} \cdot Q_{\text{L/s}}}{10} \quad [\text{kW}] \qquad \left(\equiv \frac{\Delta P_{\text{Pa}} \cdot Q_{\text{m}^3\text{/s}}}{1000}\right)$$

$$P_{\text{eixo}} = \frac{P_{\text{hid}}}{\eta(Q)} \quad [\text{kW}]$$

Onde:
- $P_{\text{hid}}$: Potência hidráulica líquida entregue ao fluido ($kW$)
- $\Delta P_{\text{bar}}$: Ganho de pressão efetivo gerado pela bomba ($bar$)
- $Q_{\text{L/s}}$: Vazão volumétrica operacional da bomba ($L/s$)
- $\eta(Q)$: Eficiência total instantânea da bomba no ponto de operação ($0 < \eta \le 1$)
- $P_{\text{eixo}}$: Potência mecânica consumida no eixo acionador (BHP - *Brake Horsepower*, em $kW$)

É a mesma conta do DWSIM sem curva de potência: $P = \dot m \cdot 9{,}81 \cdot H / \eta$ (`Pump.vb`), que é igual a $Q \cdot \Delta P / \eta$.

**Aquecimento do fluido.** Como o DWSIM no modo curvas (`Pump.vb`: $H_2 = H_i + P\,\eta/\dot m$, só a parte hidráulica da potência), a corrente que sai da bomba ganha entalpia $\Delta h = \Delta P/\rho$ (a parcela $P_{\text{eixo}}(1-\eta)$ não aquece o fluido). A temperatura de saída $T_2$ resolve, por Newton com $dh/dT = c_p(T)$, $h(T_2) = h(T_1) + \Delta P/\rho$ com a entalpia sensível do fluido (`calculateSensibleEnthalpyJkg`), só com vazão positiva e $\Delta P > 0$ (`GlobalHydraulicSolver.pumpOutletFluid`). Para a água, $\Delta T \approx 0{,}024$ K/bar. Em malha fechada sem troca de calor o fluido aquece indefinidamente (não há rejeição de calor modelada).

## 3. Dinâmica das Válvulas de Controle

A válvula de controle age como um estrangulamento de seção transversal variável.

### Conversão $C_v / K_v$ (Norma IEC 60534 / ISA-75.01)
As válvulas operam através da premissa comercial de Fator de Vazão ($C_v$ em $\text{GPM}/\sqrt{\text{psi}}$ ou $K_v$ em $\text{m}^3/\text{h}/\sqrt{\text{bar}}$). A equação de vazão de líquido em regime turbulento não engasgado é a da IEC 60534-2-1, eq. (1):

$$C = \frac{Q}{N_1}\sqrt{\frac{\rho_1/\rho_0}{\Delta p}}$$

em que $\rho_1/\rho_0$ é a densidade relativa ($= 1{,}0$ para água a 15 °C, conforme a norma). O simulador converte o Fator de Vazão em um Coeficiente de Perda Local ($K$) equivalente (`ValvulaLogica.js`, `cvToLossCoeff`):

$$K = \frac{2 \cdot \Delta P_{\text{Pa}}}{\rho v^2} \approx 0{,}001600 \cdot \frac{D_{\text{mm}}^4}{K_v^2} \approx 0{,}002139 \cdot \frac{D_{\text{mm}}^4}{C_v^2}$$

Onde:
- $K$: Coeficiente adimensional de perda de carga localizada equivalente da válvula ($-$)
- $D_{\text{mm}}$: Diâmetro da área em que $K$ é aplicado ($\text{mm}$). Para a parcela do $C_v$, a área se cancela: $\Delta P = K \rho v^2/2$ com $v = Q/A$ devolve $\Delta P = (Q/K_v)^2 \cdot \rho/\rho_0$ para qualquer $A$. Assim, o bocal fixo da válvula (0,08 m) não altera o $\Delta P$ do $C_v$; ele só pesa no $K$ manual e na perda de estrangulamento opcional, aplicados na área estrangulada $A_{\text{bocal}} \cdot (0{,}2 + 0{,}8 f(x))$
- $K_v$: Coeficiente de vazão em unidades métricas ($\text{m}^3/\text{h}$ sob $\Delta P = 1\text{ bar}$)
- $C_v$: Coeficiente de vazão em unidades imperiais ($\text{GPM}/\text{psi}^{0{,}5}$, água a 60 °F), relacionado por $K_v = 0{,}8649786 \cdot C_v$ ou $C_v = 1{,}156098 \cdot K_v$
- $\rho_0$: O GAAP usa 999,016 kg/m³ (água a 60 °F, base do $C_v$), que fica a 0,008% da água a 15 °C da IEC (~999,1). No **estacionário**, o DWSIM usa exatamente 999,1 (`Valve.vb`, `P2Liquid`/`KvLiquid`). No **dinâmico**, usa 1000 ($W = K_v\sqrt{1000\,\rho\,\Delta P_{\text{bar}}}/3600$), o que dá 0,1% no $\Delta P$. Além disso, o DWSIM converte $K_v = C_v/1{,}16$ (o GAAP usa 1,156), o que dá cerca de 0,7% no $\Delta P$ quando a válvula do DWSIM está em $C_v$

O GAAP não modela o escoamento engasgado (choked flow, $\Delta p \ge F_L^2(p_1 - F_F p_v)$ na IEC 60534-2-1). O DWSIM estacionário verifica esse limite: se a vazão passa da capacidade engasgada, o cálculo para com "Valve capacity too small, increase Kv" (`P2Liquid`). O DWSIM dinâmico não verifica. No GAAP, pressões abaixo da pressão de vapor geram o aviso `global_below_vapor_pressure`.

### Característica Inerente
A resposta entre a porcentagem de abertura do atuador e a abertura efetiva ($K_v$ resultante) é descrita por equações de curva selecionáveis (`ValvulaLogica.js`):

1. **Linear:**
   $$f(x) = x$$

2. **Igual Porcentagem (Equal Percentage):** Modelada via decaimento exponencial, onde passos iguais no curso resultam em frações iguais de aumento percentual de vazão, crucial para compensar perdas de carga dinâmicas ao longo da tubulação:
   $$f(x) = R^{x - 1}$$
   O código escreve $f = \frac{1}{R} + \left(1 - \frac{1}{R}\right)\frac{R^x - 1}{R - 1}$, que é algebricamente idêntico a $R^{x-1}$ (desvio numérico < $10^{-15}$). É a mesma forma do DWSIM (`Valve.vb`, `CharacteristicParameter ^ (OpeningPct/100 − 1)`).

3. **Abertura Rápida (Quick Opening):**
   $$f(x) = \sqrt{x}$$

4. **Tabela (DataTable do DWSIM):** pontos $(x_i, c_i)$ digitados pelo usuário, com a abertura $x_i$ e $c_i = K_v/K_{v,\max}$, ambos em %. Entre dois pontos, interpolação linear; fora da faixa da tabela, vale o ponto da ponta:
   $$f(x) = \frac{1}{100}\left[c_i + (c_{i+1} - c_i)\,\frac{100x - x_i}{x_{i+1} - x_i}\right], \qquad x_i \le 100x \le x_{i+1}$$
   A tabela precisa de 2 a 100 pontos, valores de 0 a 100% e aberturas diferentes (`normalizarTabelaCaracteristica`). A tabela padrão é a reta (0; 0)–(100; 100). O importador lê as listas `<OpeningKvRelDataTableX>` (abertura) e `<OpeningKvRelDataTableY>` (Kv/Kvmáx) do `.dwxmz`; sem pontos válidos, importa como linear com aviso.

   **Bug do DWSIM (encontrado em 2026-12-15).** O `Valve.vb` (ramos `windows` e `master` do repositório DanWBR/dwsim, linhas 424 em `RunDynamicModel` e 1046 em `Calculate`) calcula
   `MathNet.Numerics.Interpolate.RationalWithoutPoles(OpeningKvRelDataTableX, OpeningKvRelDataTableX).Interpolate(OpeningPct) / 100`:
   a coluna de abertura entra nos dois argumentos e a coluna Kv (`OpeningKvRelDataTableY`) nunca é usada no cálculo. Os dois editores do DWSIM (`EditingForm_Valve.vb` e `ValveDataEditor.cs`) gravam a coluna "Kv/Kvmax (%)" em Y, então o dado do usuário existe e é descartado. Interpolando os pontos $(x_i, x_i)$, a interpolação racional de Floater-Hormann (ordem $\min(3, N-1)$, `Barycentric.cs` do MathNet) devolve a própria abertura: no DWSIM a "tabela" sempre dá uma válvula **linear**. Conferido com um porte do `Barycentric.cs` para JavaScript (não com o MathNet compilado): com a tabela (0; 0), (10; 1,5), (20; 3), (30; 5), (50; 12), (70; 28), (90; 65), (100; 100), o DWSIM dá 25,000% de Kv a 25% de abertura e 60,000% a 60%; a interpolação de Floater-Hormann sobre a coluna Kv, que era a intenção, daria 3,9% e 18,5%, e a linear por trechos do GAAP dá 4,0% e 20,0%. Com 1 ponto só, o DWSIM devolve uma constante; com 0 pontos ou abertura repetida, falha. Não achamos issue sobre isso no repositório do DWSIM.
   O GAAP usa a coluna Kv, que é o que o usuário digitou. Por isso uma válvula com DataTable importada do DWSIM tem vazão diferente da que o DWSIM mostra, e o importador avisa. A interpolação também é outra: o DWSIM pretendia a racional de Floater-Hormann, que pode oscilar entre pontos irregulares; o GAAP usa a linear por trechos, que é monotônica quando a tabela é.

Onde:
- $f(x)$: Fração de capacidade efetiva da válvula ($0 \le f(x) \le 1$, tal que $K_{v,\text{efetivo}} = K_{v,\max} \cdot f(x)$)
- $R$: Rangeabilidade inerente da válvula (razão entre vazão máxima e mínima controlável; padrão 30 no perfil igual-%, limitada a $[5, 1000]$; o padrão do DWSIM é 50)
- $x$: Curso normalizado da haste/obturador da válvula ($0 \le x \le 1$, correspondente a $0\%$ a $100\%$ de abertura)

Abaixo de 0,05% de abertura, a válvula veda: $f = 0$. Em $x = 0$, a igual-% do DWSIM ainda deixa passar $K_{v,\max}/R$; no GAAP, a sede veda.

### Isolamento de Pressão e Bloqueio em Válvula Fechada
Quando a válvula atinge o fechamento estanque ($x \le 0$), a continuidade de escoamento é interrompida e o acoplamento de pressão entre montante e jusante é desacoplado:

$$P_{\text{saída}} = P_{\text{jusante}}$$
$$\Delta P_{\text{bloqueio}} = P_{\text{in}} - P_{\text{jusante}}$$

Onde:
- $P_{\text{saída}}$: Pressão física transmitida pela válvula para a conexão de saída ($bar$)
- $P_{\text{jusante}}$: Nível de pressão presente na rede conectada a jusante da válvula ($bar$)
- $P_{\text{in}}$: Pressão fornecida pela rede a montante ($bar$)
- $\Delta P_{\text{bloqueio}}$: Queda de pressão estática retida pela sede fechada da válvula ($bar$)

Essa modelagem impede que tubulações despressurizadas a jusante de válvulas de bloqueio recebam artificialmente a pressão de montante quando a válvula está fechada.

### Diagnóstico de Dimensionamento
O alerta didático de válvula subdimensionada (`ValveSizingDiagnostics.js`) é uma heurística, não uma norma. Ele combina abertura alta (72%/88%), queda de pressão (0,08/0,2 bar), $K$ ajustável e a razão $x = \Delta P / P_{1}$, com $P_1$ **absoluta**, como na razão de queda de pressão da IEC 60534-2-1 (limiares de 24% e 42%). A sugestão de $C_v$ mira $\Delta P = 0{,}18 \cdot P_{1,\text{abs}}$ (mínimo 0,03 bar).

## 4. Tanques e Conservação de Massa

Os reservatórios aplicam princípios fundamentais para o equacionamento em tempo contínuo (resolvido de forma discretizada via degraus temporais $\Delta t$).

### Conservação de Volume

$$\frac{dV}{dt} = \sum Q_{in} - \sum Q_{out}$$

A integração computada usa o método de Euler explícito:

$$V_{t+1} = V_t + (\Sigma Q_{in} - \Sigma Q_{out}) \cdot \Delta t$$

Onde:
- $V$: Volume de líquido no tanque ($m^3$, internamente convertido para litros no motor: $1\text{ m}^3 = 1000\text{ L}$)
- $Q_{in}, Q_{out}$: Somatório das vazões volumétricas de entrada e saída ($m^3/s$)
- $\Delta t$: Passo de tempo da simulação ($s$)

O inventário é volumétrico, mas a **massa é conservada**: o conteúdo é um tanque perfeitamente agitado (CSTR), com densidade de mistura ideal $\rho = \sum \rho_i V_i / \sum V_i$. A saída do passo leva o conteúdo anterior, e a entrada fica retida:

$$x_{t+1} = x_t + \frac{Q_{in}\,\Delta t}{V_{t+1}}\,(x_{in} - x_t)$$

que é o Euler do CSTR. Teste `tanque conserva MASSA...`: com entrada de ρ = 800 num conteúdo de ρ = 1000, o erro de massa é ~10⁻¹³ e a densidade fica a 0,002% do CSTR integrado fino. O DWSIM dinâmico acumula massa diretamente (`Tank.vb`, corrente de acumulação) e, no estacionário, o tanque é passante (P₂ = P₁ − ΔP).

### Carga Hidrostática (Fundo de Tanque)

$$P_{hid} = \rho \cdot g \cdot h $$

Onde:
- $P_{hid}$: Pressão hidrostática no bocal de fundo do tanque (Pa, convertida para bar no motor: $P_{\text{bar}} = P_{hid} / 10^5$)
- $\rho$: Densidade do líquido contido no tanque ($kg/m^3$)
- $g$: Aceleração da gravidade ($9{,}81\text{ m/s}^2$, em todo o GAAP). O DWSIM usa 9,8 no `Tank.vb` e nas correlações de escoamento chamadas pelo `Pipe.vb` (`FlowPackageBaseClass.vb`) e 9,81 no `Pump.vb`; a diferença na carga estática é de 0,1%, e a decisão (2026-12-15) foi manter um valor único.
- $h$: Altura do nível de líquido no interior do tanque ($m$, obtida por $h = (V_{\text{atual}} / V_{\max}) \cdot H_{\text{útil}}$, ou seja, tanque prismático, como no DWSIM: `RelativeLevel · Height`)

O DWSIM dinâmico calcula a saída do tanque como $101325 + \rho \cdot 9{,}8 \cdot h$ (Pa). O GAAP usa $g = 9{,}81$, o que dá 0,1% de diferença no termo $\rho g h$.

### Tanque Aberto, Vaso Fechado e Transbordo
O tanque impõe as pressões dos bocais ao solver global e, por isso, desacopla montante e jusante como um reservatório real:

$$P_{\text{saída}} = P_{\text{gás}} + \rho g \max(0, h - z_{\text{saída}}), \qquad P_{\text{entrada}} = P_{\text{gás}} + \rho g \max(0, h - z_{\text{entrada}})$$

As alturas dos bocais ($z$) só valem com **altura relativa** ligada. Com ela desligada, a saída vê a coluna inteira ($P_{\text{gás}} + \rho g h$), e a entrada é tratada como descarga acima do nível ($P_{\text{entrada}} = P_{\text{gás}}$). Todo o volume fica drenável.

- **Tanque aberto (`'atmosferico'`):** $P_{\text{gás}} = 0$ (manométrica). Com o tanque cheio ($V > V_{\max}$), o excedente escoa pelo ladrão atmosférico como **transbordo** ($Q_{\text{transbordo}} = (V_t + (\Sigma Q_{in} - \Sigma Q_{out})\Delta t - V_{\max})/\Delta t$), fechando o balanço de massa sem criar pressão fictícia.
- **Toggle "Tanque real (colchão de gás)"** (aba Avançado do painel geral, flag global `usarTanqueReal`, padrão desligado): só muda o vaso fechado.
  - **Desligado (padrão, segue o DWSIM):** o vaso fechado é **passante**, como o `Tank` do DWSIM estacionário ($P_2 = P_1 - \Delta P$, com $\Delta P = 0$). No solver, os bocais são nós livres ligados por um ramo interno `tank-passthrough` de valor nulo: $P_{\text{saída}} = P_{\text{entrada}}$ e $Q_{\text{saída}} = Q_{\text{entrada}}$. Sem fronteira de pressão de tanque, o grupo fonte → vaso → dreno continua qualificado para o dreno monitor. O volume fica congelado, o fluido de saída é a mistura que entra (sem a defasagem do CSTR), e a pré-carga, a PSV e o controle de nível não atuam (os atuadores voltam ao comando manual e o setpoint fica guardado). Um vaso passante sem saída não recebe vazão.
  - **Ligado:** colchão de gás descrito abaixo (Boyle, pré-carga, PSV, nível variável).
- **Vaso fechado (`'fechado'`, colchão de gás, toggle ligado):** Boyle isotérmico a partir da pré-carga configurada com o vaso vazio (`pressaoPreCargaBar`), com fração mínima de colchão de gás $V_{\text{gás,mín}} = 0{,}02 \, V_{\text{total}}$ (`VOLUME_GAS_MINIMO_FRACAO = 0.02`) para representar o *headspace* residual de segurança:
  $$P_{\text{gás,abs}} = (P_{\text{pré}} + P_{\text{atm}}) \frac{V_{\text{total}}}{\max(0{,}02 \, V_{\text{total}}, \; V_{\text{total}} - V_{\text{líquido}})}$$
  Como o vaso é estanque, **não há transbordo atmosférico** ($Q_{\text{transbordo}} = 0$). A pressão do colchão de gás $P_{\text{gás}}$ soma-se às pressões dos bocais de entrada e saída (`getPressaoBocalEntradaBar`, `getPressaoBocalSaidaBar`), à contrapressão vista pelos ramos a montante (`GlobalHydraulicSolver.getTargetBoundaryPressureBar`) e ao diagnóstico de saturação de setpoint (`getResumoAjustePressaoSetpoint`), fazendo o vaso pressurizar até equilibrar a alimentação.
- **Saída limitada pelo inventário:** $Q_{out} \le V_{\text{disponível}}/\Delta t$, onde $V_{\text{disponível}}$ é o volume acima do bocal de saída (com altura relativa) ou o volume todo (sem ela).
- **Vaso fechado cheio (trava hidráulica):** o colchão de gás tem um piso numérico de 2% do volume (proteção contra divisão por zero em Boyle), o que limita a pressão do gás a $(P_{\text{pré}} + P_{\text{atm}})\cdot 50 - P_{\text{atm}}$ (74,65 bar manométrica com pré-carga de 0,5 bar). Se a alimentação passa disso, o líquido para em 98% e o vaso só recebe o que sai: $Q_{in} \le (0{,}98\,V_{\text{total}} - V)/\Delta t + Q_{out}$. A entrada passa a ter a pressão que a rede impõe, e a massa é conservada (antes, o excedente era cortado em 100% sem ser contabilizado).
  - Na trava, os dois bocais ficam na pressão que a rede impõe (o vaso é passante).
- **Colchão implícito (vaso fechado, solver global):** a pressão do gás usada no passo é a do fim do passo, $P_{\text{gás}}(V_0 + (Q_{in} - Q_{out})\,\Delta t)$ (Euler implícito). No explícito, um passo de 0,1 s a 50 L/s passava do equilíbrio de Boyle (+6% a 5 bar, +19% a 50 bar) e, sem fluxo reverso, a pressão ficava presa acima da alimentação. A ultrapassagem que sobra é física: a inércia da água no cano comprime o gás além do equilíbrio (massa-mola) e cresce com a vazão; sem fluxo reverso (como no DWSIM), ela fica retida.
- **Válvula de alívio (PSV) ideal do vaso fechado:** com `pressaoAlivioBar` definida (padrão 10 bar manométrica para tanques novos), o gás não passa do set. O volume em que o gás chega ao set vem de Boyle:
  $$V_{\text{set}} = V_{\text{total}}\left(1 - \frac{P_{\text{pré}} + P_{\text{atm}}}{P_{\text{set}} + P_{\text{atm}}}\right)$$
  Acima dele, a entrada excedente sai pela PSV como **alívio**, contabilizado: $Q_{\text{alívio}} = (V_{\text{balanço}} - V_{\text{set}})/\Delta t$ (`vazaoAlivioLps`), e a massa fecha ($Q_{in} = \dot V + Q_{out} + Q_{\text{alívio}}$). No solver global, quando o nó de gás passaria do set, ele fica preso no set (estado ativo, como o teto da fonte), e a rede vê $P_{\text{set}}$ no bocal, e não a pressão da alimentação. A PSV fecha quando o alívio ficaria negativo (a rede passa a tirar líquido). É uma idealização didática, com capacidade infinita e sem acúmulo de sobrepressão. No DWSIM, a PSV é um equipamento à parte (`ReliefValve.vb`), que só age no modo dinâmico e tem abertura proporcional entre o set e a pressão de abertura total. Sem PSV (`null`), o vaso enche até a trava hidráulica acima.
- **Padrão:** tanque novo nasce **aberto** (decisão do usuário, 2026-11-11). O tipo, a pré-carga e a PSV ficam na aba Avançado. O tanque importado do DWSIM nasce fechado, sem PSV e sem perdas nos bocais, porque o tanque do DWSIM não tem nenhum dos dois; a pré-carga importada é a do vaso vazio que, por Boyle, dá a pressão da corrente do DWSIM no volume importado, $P_{\text{pré,abs}} = P_{\text{DWSIM,abs}}\,V_{\text{gás}}/V_{\text{total}}$ (pode ser manométrica negativa, até $-P_{\text{atm}}$); arquivos salvos antes de `tipoTanque` abrem como abertos, e os salvos antes da PSV abrem sem ela. No regime permanente, o vaso fechado é **passante**: o nível se ajusta até $P_{\text{gás}}$ igualar a pressão da rede, como o tanque do DWSIM estacionário.
- **Idealizações opcionais (aba Avançado):** a coluna de líquido vem ligada e as perdas nos bocais vêm desligadas, como no DWSIM, onde entrada e saída só existem como acessórios do cano. Arquivos salvos antes de `considerarPerdasBocais` abrem com as perdas ligadas.
  - `considerarColunaLiquido = false` zera o termo $\rho g h$ nos dois bocais e no fundo: $P_{\text{entrada}} = P_{\text{saída}} = P_{\text{gás}}$. Um tanque aberto assim não escoa por gravidade.
  - `considerarPerdasBocais = false` zera as perdas singulares dos bocais ($K = 1/C_d^2$ na saída e $K = 1$ na entrada, onde a energia cinética do jato se dissipa no líquido).
  - Com as duas desligadas, o tanque reproduz o vaso ideal do DWSIM estacionário (`Testes/fisica-e-dwsim.test.mjs`).

### Referência das perdas nos bocais (tanque e dreno)
No DWSIM, correntes não têm diâmetro, e entrada e saída só existem como acessórios do cano ("Entrada Borda" K = 0,25, "Saída" K = 1), com o K aplicado à velocidade do próprio segmento (`Pipe.vb`, `Kfit`). O GAAP segue essa convenção por padrão: o $1/C_d^2$ e o $K = 1$ do tanque e o $K$ de entrada do dreno usam $v_{\text{cano}} = Q/A_{\text{cano}}$.

Na aba Avançado, `usarGeometriaBocal` dá ao bocal o diâmetro próprio `diametroConexaoM` (experimento, `BocalHidraulico.js`). As perdas passam a usar $v_{\text{bocal}}$, e a mudança brusca de seção soma uma perda de transição:
- expansão (Borda-Carnot): $K = (1 - A_1/A_2)^2$ na velocidade de montante;
- contração: $K \approx 0{,}5\,(1 - A_2/A_1)$ na velocidade de jusante.

Na saída do tanque, o $1/C_d^2$ inclui a energia cinética que segue no cano (parcela 1). Com a geometria do bocal, essa parcela passa a ser a carga cinética do cano:
$$\Delta P = \frac{\rho}{2}\left[\left(\frac{1}{C_d^2} - 1\right)v_b^2 + v_c^2 + K_{\text{transição}}\,v_{\text{ref}}^2\right]$$
($v_b$: velocidade no bocal; $v_c$: no cano; $v_{\text{ref}}$: a velocidade de referência da transição, acima).
Assim a energia cinética não é cobrada duas vezes.

### Mistura de Fases e Balanceamento
No caso de confluência de fluidos distintos (em nós da malha ou no interior do tanque), `mixFluidos` (`Fluido.js`) apura a densidade da mistura volumetricamente, a temperatura por balanço de entalpia ($T_{\text{mix}}$ resolve $\sum \dot m_i\, h_i(T_{\text{mix}}) = \sum \dot m_i\, h_i(T_i)$ por Newton, com derivada $\sum \dot m_i c_{p,i}(T) > 0$; com $c_p$ constante, isso se reduz a $\sum \dot m_i c_{p,i} T_i / \sum \dot m_i c_{p,i}$). Exemplo: água 1:1 em massa a 20 e 200 °C mistura a 111,53 °C (com $c_p$ constante seriam 110,0 °C; a média $\sum \dot m\,c_p(T_i)\,T_i$ sem entalpia daria 113,2 °C) e a viscosidade dinâmica pelo modelo logarítmico de Arrhenius ($\ln \mu_{\text{mix}} = \sum \phi_i \ln \mu_i$, com $\phi_i$ = fração **volumétrica**; a forma clássica usa fração molar, ver §5.1), preservando também as propriedades termofísicas de referência (`refTemperatura`, `refDensidade`, `refViscosidadeDinamicaPaS`, `refPressaoVaporBar`) para que variações térmicas subsequentes na rede mantenham a âncora de calibração de $25^\circ\text{C}$:

$$\rho_{mix} = \frac{\rho_1 V_1 + \rho_2 V_2}{V_1 + V_2}$$

Onde:
- $\rho_{mix}$: Densidade volumétrica da mistura resultante ($kg/m^3$)
- $\rho_1, \rho_2$: Densidades dos fluidos 1 e 2 ($kg/m^3$)
- $V_1, V_2$: Volumes dos fluidos 1 e 2 adicionados ao volume total ($m^3$ ou $L$)

## 5. Termodinâmica e Transferência de Calor

Diferente de modelos puramente isotérmicos, o motor integra dependências térmicas para propriedades físicas em tempo real.

### 5.1 Propriedades Termo-Físicas Dependentes da Temperatura
As propriedades fundamentais do fluido (Densidade $\rho$, Viscosidade $\mu$ e Pressão de Vapor $P_{vap}$) são ativamente recalculadas em função da temperatura da mistura. No caso da água, o simulador aplica curvas polinomiais complexas que capturam a anomalia térmica da água próxima aos $4^\circ\text{C}$:

$$\rho(T) = \rho_{ref} \cdot f_{\text{dens}}(T)$$

Onde a função racional de densidade é dada por:

$$f_{\text{dens}}(T) = \max\left(0.1, \; 1 - \frac{(T - 3.98)^2 \cdot (T + 286.9)}{508929.2 \cdot (T + 68.12)}\right)$$

Para evitar a singularidade numérica do denominador em $T = -68.12^\circ\text{C}$, a temperatura é limitada no intervalo seguro $[-30^\circ\text{C}, 350^\circ\text{C}]$, e impõe-se a cota física inferior $\rho \ge 100\text{ kg/m}^3$ para prevenir o colapso numérico da fase líquida.

**Valor informado pelo usuário:** um $\rho$, $\mu$ ou $P_{vap}$ digitado vale na temperatura em que foi informado (a do próprio pedido ou, sem ela, a temperatura atual do fluido) e passa a ser a referência da correlação; as propriedades não informadas são reancoradas nessa mesma temperatura (`updateFluidoProperties`, `Fluido.js`). O painel da fonte só envia ao domínio os campos editados, e o preset aplica os valores exatos de `FLUID_PRESETS`, sem passar pelo texto arredondado dos campos.

A viscosidade dinâmica da água usa um polinômio de grau 5 em $x = 1000/T_K - 1000/298{,}15$ para $\ln(\mu/\mu_{25})$, ajustado por mínimos quadrados a valores IAPWS de 0 a 250 °C e ancorado em $\mu_{\text{ref}}$ no estado de referência (25 °C, 0,89 mPa·s):

$$\mu(T) = \mu_{\text{ref}} \cdot \exp\left[S(x) - S(x_{\text{ref}})\right], \quad S(x) = \sum_{k=1}^{5} c_k\,x^k$$

com $c = (2{,}02463;\ 0{,}66328;\ 0{,}44104;\ 0{,}28924;\ 0{,}08217)$, $T$ limitado a $[-20, 350]$ °C. O erro contra a IAPWS é de até 0,1% em 0, 20, 40, 60, 80, 100, 150, 200 e 250 °C. A forma de Vogel usada antes ($\mu \propto 10^{247{,}8/(T_K - 140)}$ ancorada em 25 °C) errava −2,2% a 0 °C e −1,2% a 80–100 °C.

Fluidos personalizados usam Arrhenius, $\mu = \mu_{\text{ref}}\, e^{E(1/T_K - 1/T_{K,\text{ref}})}$, com $E$ = 2500 K. Óleo e glicol seguem as correlações das fontes dos presets (ver **Presets de óleo e glicol** abaixo).

A pressão de vapor da água usa a **equação de saturação da IAPWS-IF97** (região 4, eq. 30, explícita em $T$, válida de 0 °C ao ponto crítico, 647,096 K), ancorada no estado de referência ($T_{\text{ref}} = 25^\circ\text{C}$, $P_{\text{vap,ref}} = 0{,}0317\text{ bar}$):

$$P_{\text{vap}}(T) = P_{\text{vap,ref}} \cdot \frac{P_{\text{sat}}^{\text{IF97}}(T)}{P_{\text{sat}}^{\text{IF97}}(T_{\text{ref}})}$$

Antes era usado o Antoine com B = 1730,63 e C = 233,426, válido só de 1 a 100 °C, que errava +3,1% a 200 °C e +4,4% a 250 °C (41,5 bar contra 39,76 bar). A 250 °C isso equivale a uns 22 m de NPSHa. O glicol usa a lei de Raoult sobre a água e o óleo do preset tem $P_{\text{vap}}$ desprezível (ver abaixo); um óleo com $P_{\text{vap}}$ informada pelo usuário segue Clausius-Clapeyron.

**Validação contra a IAPWS** (referências do pacote Python `iapws`; teste `propriedades da agua seguem a IAPWS...`):

| T (°C) | ρ GAAP × IAPWS-95 | μ GAAP × IAPWS | $P_{\text{vap}}$ GAAP × IF97 |
|---|---|---|---|
| 5 a 100 | ≤ 0,01% | ≤ 1,2% | ≤ 0,01% |
| 150 a 250 | ≤ 0,21% | ≤ 0,9% | ≤ 0,01% |
| 300 | +1,9% | +4,9% | ≤ 0,01% |

**Calor específico:** o $c_p$ da água varia com a temperatura pela **IAPWS-IF97** (líquido, região 1), ancorado no valor de referência como $\rho$, $\mu$ e $P_{vap}$:

$$c_p(T) = c_{p,\text{ref}} \cdot \frac{F(T)}{F(T_{\text{ref}})}, \qquad F(T) = \sum_{k=0}^{7} a_k \left(\frac{T}{100}\right)^k$$

O polinômio $F$ (grau 7, $T$ em °C) foi ajustado à IF97 de 0 a 250 °C (a 1 atm até 99 °C e logo acima da saturação acima disso), com erro máximo de 0,054% (`WATER_CP_POLY`, `Fluido.js`). A referência é 4182 J/(kg·K) a 25 °C (IAPWS: 4181,9). Valores: 4205 a 5 °C, 4180 a 50 °C, 4217 a 100 °C, 4310 a 150 °C, 4494 a 200 °C e 4862 a 250 °C. Fora da faixa, o $c_p$ fica no valor da borda. Óleo e glicol têm $c_p$ linear em $T$ das fontes dos presets, ancorado do mesmo modo, $c_p(T) = c_{p,\text{ref}}\,(a + bT)/(a + bT_{\text{ref}})$; fluidos personalizados mantêm $c_p$ constante.

**Presets de óleo e glicol (passo 9h).** Cada propriedade tem fonte verificável; os modelos são ancorados no estado de referência, como na água (um valor digitado vira a referência).

| Propriedade | Óleo ISO VG 32 (`oleo_leve`) | Etilenoglicol 30% em massa (`glicol_30`) |
|---|---|---|
| Fonte | Shell Tellus S2 MX 32, ficha técnica v4.1 (2016): $\rho_{15}$ = 0,854 kg/L; $\nu$ = 340 / 32 / 5,4 cSt a 0 / 40 / 100 °C | MEGlobal, *Ethylene Glycol Product Guide* (2013), Figs. 3, 7, 8 e 17 |
| $\rho(T)$ | Cragoe, NBS Misc. Publ. 97 (1929), Tab. 20: $V/V_{15} = 1 + A(t-15) + B(t-15)^2$, $\log(A\cdot10^5) = 1{,}09 + 0{,}70/d$, $\log(B\cdot10^8) = 2{,}10/d - 0{,}69$ ($d$ = g/mL a 15 °C, resolvido por ponto fixo) | densidade relativa ($T$/60 °F) $= A + Bx + Cx^2$ em $x$ = 30, interpolada em $T$, × 999,016 kg/m³ (água a 60 °F) |
| $\mu(T)$ | Walther (ASTM D341), $\log\log(\nu + 0{,}7) = A - B\log T_K$, $B$ = 3,74658 dos pontos de 40 e 100 °C; $\mu = \nu\,\rho(T)$ | $\log_{10}\mu = A - B/(x + C)$ em $x$ = 30, interpolado em $1/T$ |
| $c_p(T)$ | Cragoe: $(0{,}403 + 0{,}00081\,t)/\sqrt{d}$ cal/(g·°C), 1 cal = 4,183 J | $0{,}89889 + 5{,}1554\cdot10^{-4}\,T$ Btu/(lb·°F) |
| $P_{\text{vap}}(T)$ | desprezível: a ficha não informa; parte do piso numérico de $10^{-4}$ bar a 25 °C e varia pelo Clausius-Clapeyron genérico da família (sem fonte; ~0,002 bar a 100 °C) | Raoult sobre a água: $P_{\text{vap}} = x_{\text{água}}\,P_{\text{sat}}^{\text{IF97}}(T)$, $x_{\text{água}}$ = 0,889 |
| A 25 °C | 847,07 kg/m³; 55,42 mPa·s (65,4 cSt); 1915,8 J/(kg·K); $10^{-4}$ bar | 1036,79 kg/m³; 1,845 mPa·s; 3817,4 J/(kg·K); 0,02819 bar |
| Conferência | $\nu$(0 °C) previsto 336 cSt (ficha: 340, −1,2%); $\rho_{15}$ = 854,0 | pontos da tabela a 10 / 37,8 / 65,6 / 93,3 °C reproduzidos; ebulição a 1 atm prevista a 103,4 °C (Fig. 3: ~103 °C); Raoult conferido na própria fonte (razão das Antoine de 50% e 0% a 25 °C = 0,776; $x_{\text{água}}$(50%) = 0,775) |

Limites: Cragoe vale ±5% (d de 0,72 a 0,96; 0 a 400 °C no $c_p$, 0 a 100 °C na expansão); as tabelas do glicol vão de −12 a 121 °C e extrapolam com o segmento da borda. Os ids dos presets ficam os antigos por compatibilidade; arquivos salvos com "Óleo leve" ou "Glicol 30%" guardam os valores antigos, e só os modelos de temperatura passam a ser os novos.

**Entalpia sensível:** $h(T) = \int_0^T c_p\,dT$ é a primitiva analítica do mesmo polinômio (relativa a 0 °C; só diferenças têm sentido físico). Ela fecha os balanços de energia: o $c_p$ médio numa faixa é $\bar c_p = \Delta h/\Delta T$ (`calculateMeanSpecificHeat`). Misturas usam a média ponderada pela massa dos componentes (mistura ideal, sem calor de mistura).

**Regras de mistura (aproximações):** densidade, $\ln\mu$ e $P_{\text{vap}}$ são ponderados pela fração **volumétrica**. A densidade assim é exata para mistura ideal e conserva massa. Para a $P_{\text{vap}}$ é uma aproximação: a Lei de Raoult usa fração molar e só vale para líquidos miscíveis, e imiscíveis (água + óleo) somariam as pressões parciais. O GAAP não tem massa molar dos fluidos; a temperatura sai do balanço de energia $\sum \dot m_i c_{p,i} T_i / \sum \dot m_i c_{p,i}$.

### 5.2 Trocadores de Calor (Método $\epsilon$-NTU)
Os trocadores de calor do laboratório integram o **Método Efetividade-NTU ($\epsilon$-NTU)** para calcular a taxa real de transferência térmica, suportando operação com utilidade térmica ($T_{\text{serviço}}$ constante) ou com duas correntes de processo hidraulicamente independentes conectadas em portas dedicadas (Corrente 1: `in1`/`out1`; Corrente 2: `in2`/`out2`).

1. **Taxas de Capacidade Térmica e Vazões Mássicas:**
   As vazões mássicas são obtidas a partir das vazões volumétricas $Q_i$ e densidades $\rho_i$ das correntes:
   $$\dot{m}_1 = Q_1 \cdot \rho_1, \qquad \dot{m}_2 = Q_2 \cdot \rho_2 \quad [\text{kg/s}]$$
   $$C_1 = \dot{m}_1 \cdot c_{p,1}, \qquad C_2 = \dot{m}_2 \cdot c_{p,2} \quad [\text{W/K}]$$

   **$c_p$ de cada corrente:** é o médio na faixa que ela percorre, $\bar c_{p,i} = [h_i(T_{i,\text{out}}) - h_i(T_{i,\text{in}})]/(T_{i,\text{out}} - T_{i,\text{in}})$. Como $T_{i,\text{out}}$ depende de $C_i$, o cálculo itera (ponto fixo, partindo do $c_p$ na entrada, até variação relativa $\le 10^{-9}$; no máximo 20 passadas). Na convergência $\dot Q = \dot m_i\,\Delta h_i$ nas duas correntes, ou seja, o balanço fecha por entalpia, como no DWSIM. Com $c_p$ constante converge na 1ª passada. Contracorrente água 25 °C × 200 °C (1 kg/s cada, UA = 5000 W/K): saídas 107,05 / 120,93 °C e $\dot Q$ = 402,8 kW, contra 106,87 / 121,11 °C e 403,5 kW da integração com o $c_p$ local da IAPWS (−0,19% em $\dot Q$); com $c_p$ constante o erro era −1,24%.

   - **Modo Duas Correntes Ativas ($Q_1 > 0$ e $Q_2 > 0$):**
     $$C_{\min} = \min(C_1, C_2), \qquad C_{\max} = \max(C_1, C_2), \qquad C_r = \frac{C_{\min}}{C_{\max}}$$
   - **Modo Utilidade Térmica Monostream (1 corrente conectada):**
     Se apenas a Corrente 1 estiver ativa ($Q_2 = 0$): $C_{\min} = C_1$ e $C_r = 0$.
     Se apenas a Corrente 2 estiver ativa ($Q_1 = 0$): $C_{\min} = C_2$ e $C_r = 0$.
   - **Regra de Estagnação Acoplada:**
     Quando ambas as correntes estão conectadas fisicamente à rede, caso qualquer uma das correntes tenha vazão nula ($Q_1 \le \epsilon_{\text{vazão}}$ ou $Q_2 \le \epsilon_{\text{vazão}}$), a carga térmica é estritamente anulada ($\dot{Q} = 0$), impedindo troca térmica irreal com fluido parado.

2. **Número de Unidades de Transferência (NTU):**
   $$NTU = \frac{UA}{C_{\min}}$$

   *(Com proteções numéricas $c_p \ge 1\text{ J/(kg}\cdot\text{K)}$ e $\rho \ge 1\text{ kg/m}^3$ para mitigar divisão por zero).*

3. **Efetividade Térmica ($\epsilon$) por Modo de Escoamento:**
   - **Contracorrente** (detectado pela topologia quando a Corrente 2 entra por `out2` e sai por `in2`, via `isContracorrente(engine)`):
     $$\epsilon_{\text{contra}} = \begin{cases} \dfrac{1 - e^{-NTU (1 - C_r)}}{1 - C_r e^{-NTU (1 - C_r)}}, & C_r < 1 \\[6pt] \dfrac{NTU}{1 + NTU}, & C_r = 1 \end{cases}$$
   - **Corrente Paralela / Co-corrente** (detectado quando a Corrente 2 entra por `in2` e sai por `out2`):
     $$\epsilon_{\text{paralelo}} = \frac{1 - e^{-NTU (1 + C_r)}}{1 + C_r}$$
   - **Utilidade Térmica** ($C_r = 0$):
     $$\epsilon = 1 - e^{-NTU}$$

   Por padrão não há teto artificial ($\epsilon_{\max} = 1{,}0$): a efetividade vem apenas da relação $\varepsilon$-NTU, o que mantém $\dot{Q} = UA \cdot F_T \cdot \text{LMTD}$ consistente. Um $\epsilon_{\max} < 1$ pode ser configurado como limite opcional (por exemplo, para representar incrustação).

4. **Taxa de Transferência Térmica e Segunda Lei da Termodinâmica:**
   A taxa real de calor transferido é:
   $$\dot{Q} = \epsilon \cdot C_{\min} \cdot |T_{1,\text{in}} - T_{2,\text{in}}|$$

   E as temperaturas de saída acopladas resultam do balanço entálpico:
   $$T_{1,\text{out}} = T_{1,\text{in}} \pm \frac{\dot{Q}}{C_1}, \qquad T_{2,\text{out}} = T_{2,\text{in}} \mp \frac{\dot{Q}}{C_2}$$
   *(Onde o fluido de maior temperatura de entrada cede calor e o de menor temperatura recebe calor; no modo utilidade, a corrente ausente é substituída por $T_{\text{serviço}}$).*

   **Restrições Rígidas da 2ª Lei da Termodinâmica:**
   - **Envoltória de Temperatura:** Nenhuma temperatura de descarga pode violar os extremos de admissão:
     $$T_{\text{out}, i} \in \left[\min(T_{1,\text{in}}, T_{2,\text{in}}), \; \max(T_{1,\text{in}}, T_{2,\text{in}})\right], \quad \forall i \in \{1, 2\}$$
   - **Não-Cruzamento em Co-corrente:** Em escoamento paralelo, as correntes convergem para uma temperatura de equilíbrio comum $T_{\text{eq}} = (C_1 T_{1,\text{in}} + C_2 T_{2,\text{in}})/(C_1 + C_2)$, sendo proibido o cruzamento térmico ($T_{1,\text{out}} \ge T_{2,\text{out}}$ se $T_{1,\text{in}} \ge T_{2,\text{in}}$).

   **Risco de Ebulição (modelo monofásico):** o simulador trata as correntes como líquido. Quando a pressão de vapor do fluido na temperatura de saída atinge a pressão absoluta local da corrente ($P_{\text{vap}}(T_{\text{out}}) \ge P_{\text{saída}} + P_{\text{atm}}$), o trocador sinaliza `riscoEbulicao` e o painel exibe um alerta de vaporização (*flashing*), em vez de continuar apresentando o resultado como líquido sem aviso.

5. **Perda de Carga Hidráulica Individual:**
   Cada corrente calcula sua própria perda por acessório singular:
   $$\Delta P_i = K_{\text{local}} \cdot \frac{\rho_i v_i^2}{2} = K_{\text{local}} \cdot \frac{\rho_i}{2} \left(\frac{Q_i}{A_{\text{hid}}}\right)^2 \quad (i \in \{1, 2\})$$

6. **Perfis Espaciais de Temperatura para Monitoramento Gráfico:**
   A distribuição contínua da temperatura ao longo da coordenada longitudinal $z \in [0, 1]$ (onde $z = 0$ é a entrada da Corrente 1 e $z = 1$ é a saída da Corrente 1) é calculada analiticamente por:
   - **Utilidade Térmica ($T_2(z) = T_{\text{serviço}}$):**
     $$T_1(z) = T_{1,\text{in}} + (T_{1,\text{out}} - T_{1,\text{in}}) \cdot \frac{1 - e^{-NTU \cdot z}}{1 - e^{-NTU}}$$
   - **Corrente Paralela ($\alpha = UA(1/C_1 + 1/C_2)$):**
     $$T_1(z) = T_{1,\text{in}} + (T_{1,\text{out}} - T_{1,\text{in}}) \cdot \frac{1 - e^{-\alpha z}}{1 - e^{-\alpha}}, \quad T_2(z) = T_{2,\text{in}} + (T_{2,\text{out}} - T_{2,\text{in}}) \cdot \frac{1 - e^{-\alpha z}}{1 - e^{-\alpha}}$$
   - **Contracorrente ($\beta = UA(1/C_1 - 1/C_2)$):**
     $$T_1(z) = T_{1,\text{in}} + (T_{1,\text{out}} - T_{1,\text{in}}) \cdot \frac{1 - e^{-\beta z}}{1 - e^{-\beta}}, \quad T_2(z) = T_{2,\text{out}} + \frac{C_1}{C_2}(T_1(z) - T_{1,\text{in}})$$
     *(Para $C_1 \approx C_2$, as curvas assumem perfil linear).*

   As grandezas de temperatura podem ser exibidas em Celsius (°C), Fahrenheit (°F) ou Kelvin (K, com $T_{\text{K}} = T_{^\circ\text{C}} + 273{,}15$).

7. **Diferença Média Logarítmica de Temperatura (LMTD) e Fator de Correção $F_T$:**

   - **Conceito Físico da LMTD:**
     A **LMTD** (*Log Mean Temperature Difference*, ou Diferença Média Logarítmica de Temperatura) representa a **força motriz térmica efetiva média** para a transferência de calor ao longo de todo o trocador. Em cada ponto infinitesimal da área de troca superficial $dA$, a taxa local de calor trocado obedece à Lei do Resfriamento de Newton:
     $$dQ = U \cdot (T_{\text{quente}} - T_{\text{frio}}) \cdot dA = U \cdot \Delta T(z) \cdot dA$$
     Como as temperaturas dos dois fluidos mudam continuamente à medida que eles percorrem o equipamento, o gradiente $\Delta T(z)$ não é constante. A LMTD é a diferença média de temperatura equivalente que, se aplicada uniformemente sobre toda a área $A$, resultaria exatamente na mesma taxa total de transferência de calor observada $\dot{Q}$.

   - **Por que utilizar a Média Logarítmica e não a Média Aritmética simples?**
     A variação de temperatura dos fluidos ao longo do trocador **não é linear**, mas sim **exponencial** (resultado da integração das equações diferenciais de balanço de energia). 
     A média aritmética simples entre as diferenças de temperatura nos extremos, $\Delta T_{\text{am}} = \frac{\Delta T_a + \Delta T_b}{2}$, é matematicamente sempre maior ou igual à média logarítmica ($\Delta T_{\text{am}} \ge \text{LMTD}$).
     Portanto, se utilizássemos a média aritmética simples, estaríamos **superestimando a força motriz real**, o que levaria a subdimensionar a área $A$ do equipamento, projetando trocadores incapazes de fornecer a carga térmica necessária na prática. A média aritmética só coincide com a LMTD na condição particular em que $\Delta T_a = \Delta T_b$.

   - **Fórmula Analítica da LMTD:**
     $$\text{LMTD} = \frac{\Delta T_a - \Delta T_b}{\ln\left(\dfrac{\Delta T_a}{\Delta T_b}\right)}$$
     - **Contracorrente:** $\Delta T_a = T_{1,\text{in}} - T_{2,\text{out}}$, $\Delta T_b = T_{1,\text{out}} - T_{2,\text{in}}$
     - **Co-corrente (Paralelo):** $\Delta T_a = T_{1,\text{in}} - T_{2,\text{in}}$, $\Delta T_b = T_{1,\text{out}} - T_{2,\text{out}}$
     - **Utilidade:** $\Delta T_a = |T_{\text{in}} - T_{\text{serviço}}|$, $\Delta T_b = |T_{\text{out}} - T_{\text{serviço}}|$

   - **Relação com a Carga Térmica Global:**
     $$\dot{Q} = U \cdot A \cdot F_T \cdot \text{LMTD} = UA \cdot F_T \cdot \text{LMTD}$$
     Onde $F_T$ é o fator de correção adimensional que compensa arranjos que se desviam do contracorrente puro (em trocadores de passe único contracorrente ou paralelo puro, $F_T = 1{,}0$).

8. **Dimensionamento por Área ($A$) e Coeficiente Global ($U$):**
   O produto de condutância térmica é desacoplado entre área superficial e convecção/condução global:
   $$UA = U \cdot A \quad [\text{W/K}], \qquad U = \frac{UA}{A} \quad [\text{W/m}^2\cdot\text{K}]$$
   Isolando a área necessária para uma dada carga térmica $\dot{Q}$:
   $$A = \frac{\dot{Q}}{U \cdot F_T \cdot \text{LMTD}}$$
   Evidenciando que, quanto maior a LMTD (maior força motriz térmica), menor a área superficial $A$ exigida para transferir a mesma quantidade de calor (trocador mais compacto e econômico).

9. **Diferença Mínima de Temperatura (Pinch Point):**
   $$\Delta T_{\min} = \min(\Delta T_a, \Delta T_b) \quad [^\circ\text{C}]$$
   O **Pinch Point** (ponto de estrangulamento térmico) indica a menor aproximação pontual de temperatura entre os dois fluidos dentro do trocador. É um parâmetro crítico de síntese e integração térmica: se $\Delta T_{\min} \to 0$, a força motriz residual diminui drasticamente, a LMTD cai e a área de troca necessária tenderia ao infinito ($A \to \infty$). No GAAP Virtual Lab, tanto a **LMTD** quanto o **Pinch Point** são computados em tempo de execução e disponibilizados na aba **Avançado** do painel de propriedades do trocador.

10. **Perfil Térmico ($T \times Q$):**
    Curvas de temperatura em função da carga térmica transferida $Q$ ($\text{kW}$), variando de $0$ até $Q_{\max} = C_{\min} \cdot |T_{1,\text{in}} - T_{2,\text{in}}| / 1000$:
    $$T_c(Q) = T_{c,\text{in}} + \frac{Q \cdot 1000}{C_c} \quad [^\circ\text{C}]$$
    $$T_h(Q) = T_{h,\text{in}} - \frac{Q \cdot 1000}{C_h} \quad [^\circ\text{C}]$$
    Apresentando linha vertical tracejada na carga operacional $\dot{Q} / 1000\text{ kW}$ e marcadores pontuais nas saídas reais.

Onde:
- $\dot{m}_i$: Vazão mássica da corrente $i$ (kg/s)
- $c_{p,i}$: Calor específico do fluido da corrente $i$ (J/kg·K)
- $UA$: Coeficiente global de transferência de calor multiplicado pela área de troca (W/K)
- $T_{i,\text{in}}, T_{i,\text{out}}$: Temperaturas de entrada e saída da corrente $i$ (°C, °F ou K)
- $T_{\text{serviço}}$: Temperatura da utilidade quando há apenas 1 corrente ativa (°C, °F ou K)
- $K_{\text{local}}$: Coeficiente de perda singular do trocador
- $A_{\text{hid}}$: Área de escoamento da conexão ($m^2$)

### 5.3 Resposta Dinâmica do Trocador (Atraso Térmico)
O ε-NTU define a temperatura de **regime** $T_{\text{alvo}}$. A temperatura que sai segue um atraso de 1ª ordem com o tempo de residência de cada lado:

$$\tau_i = \frac{V_{\text{interno}}}{Q_i}, \qquad T_{i,\text{out}}^{n+1} = T_{i,\text{out}}^{n} + \left(T_{i,\text{alvo}} - T_{i,\text{out}}^{n}\right)\left(1 - e^{-\Delta t/\tau_i}\right)$$

Em $t = \tau$ a saída percorreu $1 - e^{-1} \approx 63{,}2\%$ do degrau; após $5\tau$, mais de $99\%$. Padrão $V_{\text{interno}} = 2\text{ L}$ por corrente; $V_{\text{interno}} = 0$ desliga o atraso. O regime permanente coincide exatamente com o ε-NTU.

## 6. Automação e Malhas de Controle (PID)

O simulador embute automação de malha fechada permitindo que tanques controlem válvulas autonomamente.
Para isso, o laboratório implementa um **Controlador PID Discreto** em tempo de execução:

$$u(t) = K_p e(t) + K_i \sum e(t)\Delta t + K_d \frac{\Delta e(t)}{\Delta t}$$

Onde:
- $u(t) \in [-1, 1]$: Sinal de controle em **faixa dividida** (*split range*). $u > 0$ abre as válvulas de **entrada** do tanque ($u \cdot 100\%$), e $u < 0$ abre as de **saída** ($-u \cdot 100\%$). Bombas na perna controlada ficam mantidas em 100% enquanto o set point está ativo
- $e(t)$: Erro normalizado, $e = SP - \text{nível}$, ambos como fração da capacidade ($0$ a $1$), limitado a $[-1, 1]$
- $K_p, K_i, K_d$: Ganhos Proporcional, Integral e Derivativo (padrão $4$; $0{,}6\ \text{s}^{-1}$; $0$), em fração de abertura por fração de nível
- $\Delta t$: Intervalo de tempo do *tick* da simulação

A forma é a discreta com integral retangular e derivada por diferença regressiva **sobre o erro** (`LevelController.js`). Com $K_d \ne 0$, um degrau no set point gera um pico na derivada ("chute derivativo"); a variante usual deriva só a medição. Com o $K_d = 0$ padrão, isso não aparece.

Para garantir a estabilidade da malha, o algoritmo embute proteção *Anti-Windup* por **integração condicional**: a integral deixa de acumular enquanto a saída está saturada e o erro empurraria o atuador ainda mais para o limite (com um teto de segurança $|K_i \cdot \text{integral}| \le 1$). A integral **não** é zerada quando o erro troca de sinal: em regime, é ela que sustenta a abertura de equilíbrio da válvula, e zerá-la provocava um ciclo limite permanente.

Quando o tanque tem válvulas de entrada **e** de saída, há uma zona morta com histerese: com $|e| \le 0{,}25\%$, o controlador entra em repouso ($u = 0$, integral zerada, válvulas fechadas na hora, o nível fica parado) e só volta a atuar com $|e| > 0{,}75\%$. Com só um lado de válvulas não há zona morta nem repouso, nem com erro exatamente zero: a integral segue sustentando a abertura de equilíbrio. Antes, com erro exatamente 0, o teste `0 <= 0` zerava a integral e fechava a válvula; foi corrigido no passo 8f, com teste.

O PID do DWSIM não entra na validação: a referência estacionária ignora o controlador, e o usuário adiou a comparação com o template dinâmico.

## 7. Arquitetura do Solucionador (Solver)

### 7.1 Solver Global Simultâneo
Todas as equações dos componentes são resolvidas **ao mesmo tempo** pelo Global Gradient Algorithm (Todini–Pilati, base do EPANET), em `GlobalHydraulicSolver.js`. Para cada ramo $j$ entre os nós $a$ e $b$:

$$P_a - P_b = \Phi_j(Q_j) = \underbrace{\operatorname{sgn}(Q_j)\,K_j \frac{\rho Q_j^2}{2A_j^2}}_{\text{perdas}} - \underbrace{\rho g \Delta z_j}_{\text{estático}} - \underbrace{H_{\text{bomba}}(Q_j)\,c_{\text{cav}}}_{\text{bomba}} + \underbrace{\frac{I_j}{\Delta t}\left(Q_j - Q_j^{\text{ant}}\right)}_{\text{inércia}}, \qquad I_j = \frac{\rho L_j}{A_j}$$

e em cada nó livre $\sum Q_{\text{entra}} - \sum Q_{\text{sai}} = 0$. O termo de inércia é Euler implícito da equação de quantidade de movimento do tubo, $\frac{\rho L}{A}\frac{dQ}{dt} = \Delta P - \Delta P_{\text{perdas}}$: a vazão acelera fisicamente e o regime é idêntico ao estacionário. Antes de avaliar a inércia no passo, `reconcilePreviousFlows` torna as vazões históricas ($Q_j^{\text{ant}}$) conservativas nos equipamentos passantes de volume zero (bombas, válvulas e correntes de trocador). Com o equipamento aberto, o lado (entrada ou saída) cuja soma passa de $\min(\sum Q_{\text{in}}^{\text{ant}}, \sum Q_{\text{out}}^{\text{ant}})$ é reescalado proporcionalmente até esse valor; com ele fechado, as vazões dos dois lados vão a zero. Isso se repete até estabilizar e evita picos espúrios de pressão em nós internos quando a simulação parte de snapshots não conservativos. Newton com $p_j = 1/\Phi_j'$ gera o sistema nodal simétrico definido positivo $\mathbf{A}\,\mathbf{P} = \mathbf{b}$, resolvido por Cholesky, com eliminação de Gauss como reserva. As derivadas são por diferença finita centrada, com piso de $10^{-6}$ bar por L/s.

**Todos os ramos são unidirecionais** (no sentido em que foram desenhados), canos inclusive; a exceção são os ramos internos do vaso fechado (gás ↔ bocais). Um ramo cuja força motriz se inverte fecha, como uma válvula de retenção, e reabre quando ela volta a ser positiva. O DWSIM dinâmico faz o mesmo na válvula (`Valve.vb`: com $P_2 > P_1$, `Wi` dá NaN e vira 0). Conjuntos ativos tratam essa retenção, os tetos de vazão das fontes e o inventário dos tanques (até 12 passes). Cada passe é resolvido com o conjunto ativo (nós fixos, no teto, monitor, alívio; ramos abertos ou travados) e o `updateStatuses` o atualiza; um ramo recém-reaberto só leva um chute de vazão, então o teto da fonte não é avaliado com ele no mesmo passe (avaliá-lo travava a fonte por um chute alto e o conjunto ciclava, p. ex. duas fontes com teto na sucção da mesma bomba). Como rede de segurança, o solver guarda a assinatura de cada conjunto ativo resolvido: se uma assinatura se repete (ciclo) ou os passes estouram, ele escolhe, entre os estados já visitados, o de menor violação (resíduo de massa, que inclui a vazão de saída de cada fonte acima do seu teto, com desempate por consistência de pressões e retenções) e o resolve como final, emitindo `global_status_not_settled`. Esse caso conta em `maxIterationsHit`, o contador que o verificador de invariantes lê. O fator de cavitação é a raiz de $g(c) = f_{\text{cav}}(c) - c$ (regula falsi Illinois).

**Ramos planos em laço ou paralelo (norma mínima).** Um ramo cujo valor não depende de $Q$ (cano de 0 m sem perdas, trocador com $K = 0$, bomba de $\Delta P$ fixo com $Q > 0$) não determina a própria vazão. Em laço ou em paralelo com outro ramo plano, qualquer vazão circulante satisfaz as equações, e o Newton conservaria a do histórico. Depois do Newton, `projectFlatBranchesToMinimumNorm` escolhe, entre essas soluções, a de menor $\sum Q^2$ nos ramos planos, mantendo o saldo de cada nó: $Q = \varphi_{\text{de}} - \varphi_{\text{para}}$, com $\mathbf{L}\,\boldsymbol{\varphi} = \text{saldo}$ (Laplaciano de peso unitário do subgrafo plano). Como todos os ramos são de sentido único ($Q \ge 0$), é um QP convexo resolvido por conjunto ativo primal: parte da vazão do Newton (factível), anda até o ótimo sem restrição, prende só o ramo que bloqueia o passo e solta um ramo preso cujo multiplicador $\mu = \varphi_{\text{para}} - \varphi_{\text{de}}$ seja negativo. "Plano" é estrutural: conexão sem inércia nem perdas, trocador ou válvula com $K = 0$, bomba em $\Delta P$ fixo e o ramo passante do vaso fechado (a derivada local em $Q = 0$ confundia uma válvula aberta com um ramo sem perda). As pressões não mudam; se algum ramo mudaria de valor ou uma bomba mudaria de fator de cavitação, o componente fica como o Newton deixou. Os ramos internos do colchão de gás ficam de fora. Exemplos: a recirculação ideal num trocador com $K = 0$ fica com vazão nula; duas bombas de $\Delta P$ fixo em paralelo dividem igual.

O termo da bomba $H_{\text{bomba}}\,c_{\text{cav}}$ vale só na parte positiva da curva; além do fim da curva, a carga negativa (dissipação) não é multiplicada por $c_{\text{cav}}$.

**Dreno monitor.** Quando o teto de vazão de uma fonte está ativo, soltar a pressão da fonte faria o dreno (fixo) mandar em todos os pontos: com o dreno em 0 a rede inteira ficaria perto de 0. Num grupo com uma fonte, um único destino (dreno ou entrada de tanque aberto, onde o jato cai no tanque) e nenhuma outra fronteira de pressão, o solver faz o contrário, como o DWSIM com vazão especificada: a fonte mantém $P_{\text{fonte}}$, o dreno vira um nó livre com retirada $-Q_{\max}$ e sua pressão é resultado, $P_{\text{dreno}} = P_{\text{fonte}} - \sum \Delta P(Q_{\max}) + \text{carga das bombas}$. O modo liga quando $Q_{\text{saída}} > Q_{\max}$ com o dreno fixo e desliga quando a pressão calculada cai abaixo da fixa ($Q_{\text{natural}} < Q_{\max}$) ou quando não há caminho aberto da fonte ao dreno. A inércia dos canos ($\frac{\rho L}{A}\frac{dQ}{dt}$) vale nos dois modos, para que ligar e desligar vejam a mesma física (sem ela a decisão oscila numa desaceleração); ao ligar, a pressão calculada do dreno inclui o transiente inercial. Na entrada do tanque aberto, a pressão do bocal continua sendo a coluna de líquido; a pressão que chega é resultado e o excesso se dissipa no jato. Com vaso fechado, saída de tanque no grupo, vários destinos ou várias fontes, o destino segue com a pressão fixa e o teto solta a pressão da fonte.

**Separação de coluna (DVCM).** Um nó interno (nem fronteira de pressão, nem tanque com nível; os bocais do vaso passante contam como nós internos) com canos de inércia ligados não pode ficar abaixo da pressão de vapor: quando a solução monofásica o levaria a $P < P_{\text{vap}}$ (manométrica, $P_{\text{vap}} - P_{\text{atm}}$), ele vira uma cavidade de vapor, um estado ativo do conjunto ativo com a pressão fixa em $P_{\text{vap}}$. O volume de vapor é rastreado entre passos (`cavityVolumesL`) e cresce pela continuidade, Euler implícito:

$$V^{n+1} = V^n + \Delta t\left(\sum Q_{\text{sai}} - \sum Q_{\text{entra}}\right)$$

As vazões do passo já são as da solução com o nó pinado em $P_{\text{vap}}$, então a massa fecha exatamente (a válvula ou a bomba vizinha passa a ter uma vazão interna diferente da que sai pela porta: `estadoHidraulico.vazaoInternaLps`). Se $V^{n+1} < 0$, a cavidade colapsa dentro do próprio passo: o nó volta a ser livre com injeção $-V^n/\Delta t$ (o líquido ocupa o volume que sobrava). Se $V^{n+1}$ passa do teto, 100% do volume dos canos adjacentes, ela satura: nó livre com injeção $(V_{\max} - V^n)/\Delta t$. Não há fluxo reverso (os ramos continuam unidirecionais), então o colapso não gera o pico de sobrepressão de uma onda elástica de retorno. Uma cavidade atrás de uma válvula totalmente fechada é mantida até a válvula reabrir.

Só abre cavidade por inércia (gate inercial): ela abre apenas se $P + \sum \text{puxões inerciais} \ge P_{\text{vap}}$, onde o puxão de um ramo que sai do nó é $\max(0, -c\,\Delta Q)$ e o de um ramo que chega é $\max(0, c\,\Delta Q)$, com $c = I_j/\Delta t$ o coeficiente de inércia e $\Delta Q = Q_j - Q_j^{\text{ant}}$. Pressão sub-vapor estática (sifão, sucção alta) é tratada pelo piso de vapor abaixo; a térmica continua monofásica, com o aviso `global_below_vapor_pressure`. Com comprimento de cano zero não há inércia, logo nunca há cavidade: a paridade com o DWSIM dinâmico, que não modela a separação, fica intacta.

Regularizações numéricas, pequenas demais para aparecer nos resultados:
- vaso fechado, ramos bocal ↔ gás: $10^{-6}$ bar por L/s (o tanque aberto é nó de pressão fixa, sem ramos internos); o ramo de Boyle tem inclinação mínima de $10^{-3}$ bar/L;
- retenção da bomba no Newton: $10^3$ bar por L/s contra o fluxo reverso;
- vaso fechado: ramo de Boyle implícito $P_{\text{gás}}(V_0 + Q\,\Delta t)$ (ver §4).

Também há os avisos `global_status_not_settled`, `global_singular_matrix`, `global_not_converged` e `global_floating_reference`.

**Piso de pressão de vapor (regime permanente, `updateVaporFloors`).** O líquido não aguenta tração. Quando a solução monofásica levaria um nó interno abaixo de $P_{\text{vap}}$ sem ser por inércia, ele fica preso em $P_{\text{vap}}$ (estado ativo `vaporFloor`, como os tetos de vazão): a coluna se rompe ali. O lado de montante entrega a vazão que consegue até $P_{\text{vap}}$, e os ramos de jusante (cano, válvula, trocador) recebem essa mesma vazão imposta (injeções iguais e opostas nas pontas, então a massa fecha); a queda que sobra é a do trecho que escoa parcialmente cheio, em queda livre. O piso solta quando o ramo cheio, com $P_{\text{vap}}$ na entrada, não daria conta da vazão, $P_{\text{vap}} - P_{\text{jus}} < \Delta P_{\text{ramo}}(Q)$: aí a pressão voltaria acima de $P_{\text{vap}}$.
- **Sifão:** a vazão cai conforme a crista sobe e vai a zero acima de ~10 m de coluna de água (a pressão atmosférica não levanta mais). Uma descida longa também rompe a coluna: a perna de jusante cheia puxaria a crista abaixo de $P_{\text{vap}}$.
- **Ruptura mecânica, não ebulição:** o piso só liga se alguma fronteira de pressão do mesmo grupo conectado, com o mesmo líquido (P_vap igual ou maior, ou seja, sem aquecimento no caminho), estiver acima da $P_{\text{vap}}$ do nó. Líquido aquecido acima da saturação (trocador em vácuo ou aquecendo além de 100 °C) é ebulição com escoamento bifásico e segue monofásico com o aviso `global_below_vapor_pressure`.
- **Fora do piso, também com o aviso:** sucção de bomba e qualquer caminho a jusante que chegue a uma bomba (quem limita é o fator de cavitação); nó com mais de um ramo de saída (a divisão entre trechos em queda livre não tem lei simples); jusante sem pressão fixa que receba a vazão imposta (dreno em modo monitor, vaso travado).
- **Cascata:** um segundo nó abaixo da $P_{\text{vap}}$ a jusante também pode ficar no piso; a vazão que chega a ele inclui a do ramo imposto de montante, e a massa fecha.
- **Relatório:** o cano em queda livre não tem perda por atrito reportada; o perfil dele fica na $P_{\text{vap}}$ (a sobra de carga é a queda livre).
- **Partida de um sifão com canos longos:** a aceleração inicial ainda pode abrir a cavidade inercial (DVCM) na crista antes do piso, como já acontecia; ela cresce até o teto e então o piso assume.
- **DWSIM:** no regime permanente ele impõe a vazão e faz flash PH na saída de cada operação (`Valve.vb:1174-1183`) e em cada trecho do tubo (`Pipe.vb:1413-1414`), com perda de carga bifásica (Beggs-Brill por padrão, `Pipe.vb:115`). Como a vazão do GAAP vem das pressões, o piso é o equivalente didático sem termodinâmica nova; o flash completo está anotado como pendência.
- Aviso `global_vapor_floor` no banner, com o componente onde a coluna se rompe.

Avisos emitidos pelo solver: `pump_beyond_curve` (vazão além do fim da curva), `global_below_vapor_pressure` (P absoluta abaixo da $P_{\text{vap}}$, além da tolerância de pressão do solver), `floating_closed_loop_blocked` e `global_column_separation` (severidade `info`: há cavidade de vapor, com as tags e o volume total; não vai para o banner). Os avisos `global_not_converged`, `global_status_not_settled`, `pump_beyond_curve` e `global_below_vapor_pressure` aparecem também no banner de diagnóstico da rede (com o componente envolvido quando há), não só no console de debug.

**Memória de inércia.** A vazão resolvida de cada conexão é gravada sem truncamento em `transientFlowLps` (o $Q_j^{\text{ant}}$ do próximo passe). Truncá-la pelo limiar de exibição (`EPSILON_FLOW`) zerava a memória quando o incremento por passo ($\Delta Q \approx \Delta P\,\Delta t/I_j$) ficava abaixo dele, com $\Delta t = 1/60$ s, e a vazão nunca partia de zero.

**Validação contra o DWSIM dinâmico** (`Testes/fisica-e-dwsim.test.mjs`): alimentação 1 bar → válvula $K_v$ ($C_v$ 40) → tanque atmosférico 2 m³ → válvula $K_v$ ($C_v$ 100) → produto. Nível e vazão coincidem com o modelo de referência do DWSIM ($Q = K_v\sqrt{1000\,\Delta P/\rho}/3{,}6$ L/s, Euler explícito) dentro de 1% de 60 s a 600 s, e o nível de regime coincide com o analítico $h = (K_{v1}/K_{v2})^2 \Delta P/(\rho g)$.

#### Trocador de calor na rede
O trocador entra na rede como 4 nós lógicos (`in1`, `out1`, `in2`, `out2`) e um ramo interno por corrente. O sentido de cada ramo vem das portas efetivamente ligadas: em contracorrente, a Corrente 2 entra por `out2` e sai por `in2`; em co-corrente / paralelo, entra por `in2`. Assim, correntes distintas do mesmo equipamento podem pertencer a circuitos diferentes, inclusive a anéis fechados.

> O solver legado (push-based + nodal por ilhas) foi removido em 2026-11-09; o solver global é o único motor.

### 7.2 Restrições Físicas e Balanceamento de Massa
A conservação de massa é uma equação do sistema: em cada nó livre, $\sum Q_{\text{entra}} = \sum Q_{\text{sai}}$. Os limites dos tanques entram como tetos por ramo: a saída fica limitada ao volume disponível no passo ($V/dt$), e a entrada do vaso fechado fica limitada ao espaço livre. No tanque aberto e cheio, o excedente vira transbordo, contabilizado no balanço do tanque.

### 7.3 Critério de Regime Permanente
O simulador declara regime permanente quando, por $10\text{ s}$ seguidos, $|dQ/dt| \le 10^{-3}\text{ L/s}^2$ em todas as conexões, $|dV/dt| \le 10^{-3}\text{ L/s}$ em todos os tanques e $|dT/dt| \le 10^{-3}\text{ °C/s}$ em tanques e saídas de trocadores (`SteadyStateMonitor.js`). Num tanque que se aproxima do nível de equilíbrio com constante de tempo $\tau_{\text{tanque}} \approx 2Ah/Q$, isso exige alguns $\tau$ — tanques grandes levam de fato vários minutos para estabilizar.

---
*Documento auditado em 2026-11-09 (passo 8 do plano de validação): cada fórmula foi conferida contra o código e contra a referência (código-fonte do DWSIM, IEC 60534-2-1, Hydraulic Institute, IAPWS-95/IF97 e Incropera para o ε-NTU).*

# Diferenças da branch `BrenoCode`

Este documento é para quem for fazer o merge da `BrenoCode` em `main`. Ele diz o que mudou, por que mudou, o que muda no comportamento de plantas existentes e onde um conflito é mais provável.

- **Commit:** `3d6b9dc`, sobre `3b59b88`.
- **Tamanho:** 60 arquivos, +4651/−1028.
- **Testes:** `npm test` passa 323 de 323 (eram 255).
- **Origem:** revisão de fidelidade ao modo dinâmico do DWSIM feita em 2026-11-26.
- **Regra adotada:** o padrão segue o DWSIM. Variantes "mais realistas" ficam atrás de toggles na seção "Modelo físico" do painel lateral. Itens sem decisão estão em [pending.md](pending.md).

---

## 1. Bugs críticos

### 1.1 Vazão travada em zero com passo de tempo pequeno
- **Arquivos:** `js/domain/services/GlobalHydraulicSolver.js` (`writeConnectionStates`).
- **O que mudou:** `connection.transientFlowLps` e `lastResolvedFlowLps` passam a guardar a vazão sem truncar. O limiar `EPSILON_FLOW` (1e-4 L/s) ficou restrito à exibição (`state.flowLps`, perdas, `_activeTick`).
- **Por quê:** a vazão truncada era usada como memória de inércia do cano. A 60 fps (dt ≈ 0,017 s), o incremento de um passo ficava abaixo de 1e-4 L/s, era zerado e o ramo nunca começava a escoar. Na planta DWSIM de exemplo, o trocador ficava parado para sempre (0 L/s, 25/80 °C). O validador não percebia porque rodava com dt = 0,1 s.
- **Teste:** `fisica-e-dwsim.test.mjs`. A planta `entradaBombaTanqueValvulaSPsaidacompipes.dwxmz` escoa com dt = 1/60 s e bate com dt = 0,05 s.

### 1.2 Física com passo fixo, independente do fps
- **Arquivos:**
  - `js/application/engine/SimulationTickPipeline.js`;
  - `js/debug/TickStepper.js`.
- **O que mudou:**
  - O tempo real × velocidade alimenta um acumulador, consumido em passos fixos de `FIXED_PHYSICS_DT_S = 0.05` s.
  - Há no máximo 40 subpassos por frame, e um frame conta no máximo 0,25 s de tempo real.
  - `calculateDeltaTime` e `MAX_FRAME_DT_SECONDS` foram removidos.
  - `advance(dt)` mantém a semântica de antes.
  - `run(timestamp, { stepDt })` executa um passo avulso; é usado pelo TickStepper.
  - Novo `resetClock()`.
- **Por quê:**
  - O passo era o tempo do frame, então os resultados e o tempo até o regime dependiam do fps (diferença de até 3,5 vezes).
  - O limite de 0,1 s fazia a velocidade 10x render cerca de 6x.
  - O DWSIM integra com passo fixo.
- **Teste:** `Testes/passo-fixo.test.mjs` (novo). 60 fps e 30 fps chegam ao mesmo estado; a velocidade 10x rende 10x; um frame de 5 s não gera rajada.

### 1.3 Ciclo no conjunto ativo do solver
- **Arquivos:**
  - `GlobalHydraulicSolver.js` (`updateStatuses`, `calculateMassResidual`, métricas);
  - `js/debug/InvariantChecker.js` (texto da regra).
- **O que mudou:**
  - **Causa raiz:** o teto de vazão da fonte não é mais avaliado no mesmo passe em que um ramo de saída dela acabou de ser reaberto (`reopenedLinks`).
  - **Rede de segurança:** o solver detecta a repetição da assinatura do conjunto ativo. Quando ela repete ou os passes estouram, resolve o estado visitado de menor violação e avisa com `global_status_not_settled`.
  - O resíduo de massa passa a incluir a vazão acima do teto das fontes.
  - `global_status_not_settled` conta em `maxIterationsHit`.
- **Por quê:** com duas fontes com teto ligadas à mesma bomba, o conjunto ativo ciclava com período 3. O último passe devolvia cerca de 250.000 L/s num cano, sem aviso e sem detecção pelo verificador de invariantes. Num teste com 3000 plantas aleatórias, as falhas caíram de 101 para 0.

### 1.4 Separação de coluna (DVCM)
- **Arquivos:**
  - `GlobalHydraulicSolver.js`: `assignCavityNodes`, `updateColumnSeparation`, `isInertiaDrivenSeparation`, `updateCavityVolumes` e o desvio em `reconcilePreviousFlows`;
  - `ValvulaLogica.js` e `BombaLogica.js` (`fluxoReal` usa `vazaoInternaLps`);
  - `InvariantChecker.js` (`cavityGrowthLps`).
- **O que mudou:**
  - Um nó interno que cairia abaixo da pressão de vapor vira um estado ativo "cavidade". A pressão fica fixa em Pv e o volume de vapor é integrado entre passos.
  - A cavidade colapsa dentro do passo quando o volume se esgota.
  - **Gate inercial:** a cavidade só se forma se a queda de pressão vem da inércia dos canos. Vácuo estático ou térmico (sifão, fluido quente) continua monofásico com o aviso de antes.
  - **Teto:** 100% do volume dos canos ligados ao nó.
  - Uma cavidade presa atrás de válvula fechada é mantida até a reabertura, para conservar massa.
  - Novo diagnóstico `global_column_separation` (info), que não aparece no banner.
- **Por quê:**
  - Com o atuador instantâneo (item 2.3), fechar uma válvula com a coluna em movimento gerava pressões abaixo do vácuo absoluto: −3,14 bar(g) na "teste planta.json" e −37 bar(g) num cano de 50 m.
  - A inércia dos canos é uma extensão do GAAP (o DWSIM dinâmico não tem), e sem a separação de coluna ela não era física.
  - Com canos de 0 m, que é o padrão, nada muda.
- **Teste:** `Testes/separacao-coluna.test.mjs` (novo), com 5 casos:
  - golpe de aríete: massa fecha em 1e-15 L, pico de 8,58 L, colapso em 4,20 s;
  - convergência com o passo de tempo;
  - L = 0 sem efeito;
  - trocador em vácuo sem cavidade;
  - cavidade isolada atrás de válvula fechada.
  
  Também há um teste novo em `invariant-checker.test.mjs`.

### 1.5 Estado do PI de nível salvo no arquivo
- **Arquivos:** `TanqueLogico.js` (`getEstadoControleNivel` e `setEstadoControleNivel`) e `ClipboardController.js` (snapshot do tanque).
- **O que mudou:** integral, lastError, derivative e resting do PI vão para o snapshot, que é usado por arquivo, undo e copiar/colar. Campo ausente ou inválido volta zerado, como antes. A versão do documento não sobe, porque o campo é opcional.
- **Por quê:** ao restaurar, o PI voltava zerado e comandava um salto. Na "teste planta.json", a V-05 ia de 34% para 3% no primeiro tick.

---

## 2. Paridade com o DWSIM

Estas mudanças alteram o resultado de plantas existentes, de propósito.

### 2.1 Fator de atrito igual ao DWSIM, com transições suaves
- **Arquivos:** `js/domain/services/PipeHydraulics.js` e `docs/Equacoes_e_Fisica_GAAP.md`.
- **O que mudou:**
  - O regime turbulento (Re > 4000) passa a usar Chen, como no `FlowPackageBaseClass.vb`, no lugar de Swamee-Jain.
  - Laminar (64/Re) e transição (Churchill) foram mantidos.
  - Há smoothstep C1 entre os regimes em Re 2000–2300 e 3500–4500.
- **Por quê:**
  - Swamee-Jain diferia do DWSIM em até 3%. A documentação afirmava "<0,1% em Re = 4000", o que era falso.
  - Os saltos do fator em Re = 2100 e 4000 faziam o Newton estourar as 60 iterações.
  - O usuário escolheu suavizar, porque o desvio fica restrito a essas faixas estreitas.
- **Impacto:** a perda de carga de canos com L > 0 muda até cerca de 3%.

### 2.2 NPSHa estático por padrão, com toggle "NPSHa realista"
- **Arquivos:** `GlobalHydraulicSolver.js` (`evaluatePumpSuction`), mais o flag no engine e na UI (item 2.7).
- **O que mudou:** o NPSHa passa a ser `(P_abs − Pv)/(ρg)`, como no `Pump.vb`. A carga de velocidade v²/2g só é somada com o toggle ligado.
- **Por quê:** é a definição do DWSIM. Além disso, na saída de tanque sem perda de bocal, somar v²/2g criava energia: num caso medido deu 43 m em vez de 14 m.
- **Impacto:** com o padrão, o NPSHa cai em bombas com velocidade alta na sucção.

### 2.3 Atuador padrão DWSIM, com toggle "Atuador de bancada real"
- **Arquivos:** `ValvulaLogica.js`, `BombaLogica.js` e engine/contexto.
- **O que mudou:**
  - A válvula aplica o comando após `atrasoAtuadorS` (campo novo, padrão 0 = instantâneo), como tempo morto: uma fila de comandos, sem rampa.
  - A bomba muda de rotação na hora.
  - As rampas antigas (tempo de curso) só rodam com o toggle ligado.
- **Por quê:** no DWSIM o "Actuator Delay" padrão é 0, com atraso é tempo morto, e a bomba não tem rampa.
- **Impacto:** transientes mais bruscos. Os testes que verificam a rampa ligam o toggle.

### 2.4 Válvula: perda local na área do cano e Kv = Cv/1,16
- **Arquivo:** `ValvulaLogica.js` (`getParametrosHidraulicos`, `cvToLossCoeff`).
- **O que mudou:**
  - O `perdaLocalK` passa a ser cobrado na área da conexão: `K·(A_estrangulada/A_cano)²` no coeficiente referido à área hidráulica.
  - A conversão passa a ser Kv = Cv/1,16, com SG = ρ/1000, como no `Valve.vb`. Antes era 0,865 e ρ_ref = 999,016.
- **Por quê:**
  - O K fixo ficava inflado em 7,7 vezes a 20% de abertura.
  - Com a constante nova, o ΔP bate exatamente com o DWSIM (0,129341 bar com Kv = 100 a 10 L/s).
- **Impacto:**
  - K da válvula +0,58% no mesmo Cv; o teste foi atualizado.
  - Só muda quem usa `perdaLocalK > 0` com a válvula estrangulada.

### 2.5 Bomba aquece o fluido
- **Arquivo:** `GlobalHydraulicSolver.js` (`pumpOutletFluid`, ramo de bomba em `propagateConnectionFluids`).
- **O que mudou:** a temperatura de saída da bomba sai de h(T2) = h(T1) + ΔP/ρ.
- **Por quê:** é o modo de curvas do DWSIM (`Pump.vb`). O aquecimento é de cerca de 0,024 K por bar, e numa malha fechada se acumula.
- **Impacto:** a igualdade exata de temperatura num teste virou tolerância de 1e-6.

### 2.6 Trocador: fator F da LMTD e K por corrente
- **Arquivos:** `TrocadorCalorLogico.js`, presenter do trocador e `ClipboardController.js`.
- **O que mudou:**
  - Campos novos `fatorF` (padrão 1) e `perdaLocal2K`.
  - O ε-NTU usa UA·F.
  - `getParametrosHidraulicos(streamId)` devolve o K da corrente pedida.
- **Por quê:** o DWSIM tem `CorrectionFactorLMTD` e Kr por lado. Antes o `ft` era sempre 1 e só aparecia na tela.
- **Impacto:** com o padrão, nenhum resultado muda. Arquivo antigo sem `perdaLocal2K` herda o `perdaLocalK`.

### 2.7 Toggles "Modelo físico"
- **Arquivos:**
  - `index.html` (seção nova no painel lateral);
  - `ToolbarController.js`, `SimulationEngine.js`, `SimulationConfigStore.js`, `HydraulicNetworkContext.js`, `SimulationContext.js`, `EventPayloads.js`;
  - `UndoController.js`, `FlowchartPersistence.js`, `LanguageManager.js`.
- **O que mudou:**
  - Flags `usarNpshaRealista` e `usarAtuadorBancadaReal`, com padrão false, salvos no arquivo e no undo.
  - O evento de configuração carrega os 3 flags.
  - `SimulationEngine.start()` ficou idempotente (não cria dois laços de animação).

### 2.8 Viscosidade da água
- **Arquivo:** `js/domain/components/Fluido.js`.
- **O que mudou:** polinômio de grau 5 em 1/T, ancorado em 25 °C, com erro ≤ 0,1% entre 0 e 250 °C em relação à IAPWS. Antes era Vogel, com erro de −2,2% a 0 °C.
- **Impacto:** Reynolds e perda de carga variam em até cerca de 1%.

### 2.9 Diagnósticos do solver visíveis
- **Arquivo:** `NetworkDiagnosticsController.js`.
- **O que mudou:** o banner passa a mostrar `global_not_converged`, `global_status_not_settled`, `pump_beyond_curve` e `global_below_vapor_pressure`, com a tag do componente.
- **Por quê:** antes esses avisos só apareciam no console de debug.

### 2.10 Critério de regime permanente
- **Arquivo:** `SteadyStateMonitor.js`.
- **O que mudou:**
  - Tolerância de vazão = max(1e-3, 1e-4·|Q|) por segundo.
  - Volume do tanque e temperatura continuam com tolerância absoluta.
  - A janela de observação é contada em tempo simulado.
- **Por quê:** vazões grandes não precisam de resolução de mL/s. Já o volume do tanque é o desbalanço de massa, que precisa ser nulo qualquer que seja o tamanho do tanque.

---

## 3. Importador DWSIM e validador

**Arquivos:**
- `js/presentation/import/DwsimImporter.js`;
- `js/presentation/controllers/DwsimImportController.js`;
- `Testes/validar-dwsim.mjs`;
- `Testes/importador-dwsim.test.mjs`.

| Mudança | Por quê |
|---|---|
| Tanque importado aberto (atmosférico), sem perdas de bocal, saída no fundo. Antes era fechado com 0,5 barg de pré-carga. | Decisão do usuário: igual ao modo dinâmico do DWSIM (`Tank.vb`: P_saída = 101325 + ρg·nível). A pré-carga bloqueava o escoamento: o TANK-1 dava 0 L/s contra 16,7 L/s no DWSIM. |
| Característica da válvula segue o enum do `Valve.vb`. `UserDefined` com `1.0*OP` vira linear; outras expressões e `DataTable` viram linear com aviso. | Antes, tudo que não era quick ou linear virava igual-porcentagem, e o padrão do DWSIM é linear. |
| `KV_PER_CV = 1/1.16`. | Fator do `Valve.vb`. |
| Lê "Actuator Delay" para `atrasoAtuadorS`. | Paridade com o item 2.3. |
| `findDynamicProperty` lê `<Property>` além de `<Item>`. | Bug antigo: o DWSIM 9 grava `<Property>`, então altura e nível do tanque nunca eram lidos. |
| Equipamentos sem mapeamento entram em `stats.skipped`; o BFS avisa quando atravessa um deles. | Antes, misturador, divisor e válvula de alívio sumiam sem aviso e a topologia mudava. |
| PID: lê `ReverseActing`, limites, `Offset`, `ManualOverride` e o objeto manipulado, com avisos; o setpoint é convertido pela unidade. | Antes eram só setpoint e ganhos, e a heurística do setpoint acertava por coincidência. A conversão dos ganhos continua pendente. |
| `stats.defaults` lista cada valor padrão usado no lugar de dado ausente; a altura padrão do tanque passou de 2,4 m para 2 m. | Antes eram substituições silenciosas. O DWSIM usa 2 m. |
| `kelvinToCelsius` sempre converte de K. | O XML do DWSIM grava SI. A heurística `> 150` falhava em casos extremos. |
| Erro RMS do ajuste da curva da bomba, com aviso acima de 2%. | A `BombaLogica` não suporta curva tabelada. |
| `CorrectionFactorLMTD` vira `fatorF`; avisa que o K do trocador não veio do DWSIM. | Paridade com o item 2.6. A conversão Kr ↔ K está pendente. |
| Validador: roda com dt = 0,1 s e 1/60 s; separa resultados independentes, vazões impostas pela fonte e entradas copiadas; o ❓ "curva da bomba" só vale se a interpolação explicar a diferença. | O placar antigo era parcialmente circular e não detectava o bug do item 1.1. |

**Placar atual:** 19/40 resultados independentes, 20/41 vazões impostas, 30/30 entradas e 81/81 na comparação entre os dois passos de tempo.

A queda em relação ao placar antigo (51/81) é esperada. Os `.dwxmz` de exemplo foram salvos em modo **estacionário**, onde o tanque é passante a 4,31 barg; o tanque aberto do modo dinâmico não chega nessa pressão. Ver o item 5 do [pending.md](pending.md).

---

## 4. Interface, unidades e persistência

| Mudança | Arquivos | Por quê |
|---|---|---|
| Rótulos "kPa (g)", "bar (g)", "psi (g)"; Patm de exibição configurável; `resumoSi` corrigido. | `DisplayUnits.js`, `PropertyPanelController.js`, `LanguageManager.js` | Quem comparava com o DWSIM (que usa absoluta) via 150 contra 251 kPa sem saber que era manométrica. |
| Casas decimais por unidade (pelo menos 4 algarismos significativos); `PropertyPresenterShared.js` reexporta os formatadores de `PropertyValueFormatters.js`. | `PropertyValueFormatters.js`, `PropertyPresenterShared.js`, `TankChartAdapter.js`, `PropertyLiveUpdater.js` | Em m³/s, 4,5 L/s aparecia como "0.005". Os formatadores estavam duplicados e divergentes. |
| Mensagens de validação na unidade do campo. | `InputValidator.js` | Antes mostravam o limite na unidade base, por exemplo "-1.01325" com kPa selecionado. |
| Limites centralizados e ampliados: diâmetro 0,001–2 m, comprimento até 10 km, tanque até 1.000.000 L e 0,1–50 m, dreno até 20 bar(g), Pv até 20 bar. Campos `min` do HTML alinhados ao validador. | `ValidationLimits.js` (novo), presenters | Os limites barravam valores fisicamente válidos e o HTML divergia do validador. |
| Painel do cano mostra o desnível Δz; aviso de "cano ideal"; Comprimento na aba Básico; tooltip "80 px = 1 m". | `ConnectionPropertiesPresenter.js`, `index.html` | Arrastar um componente mudava a física sem nenhum sinal visível. |
| Potência hidráulica e no eixo da bomba no painel e no export. | Presenter da bomba, `PropertyLiveUpdater.js`, `SimulationDataExporter.js` | O DWSIM mostra essas grandezas; o GAAP já calculava mas não exibia. |
| Botão de ajustar NPSHr respeita a unidade selecionada. | `PumpComponentPropertiesPresenter.js` | Gravava metros em campo de outra unidade. |
| Abertura, acionamento e setpoint aceitam decimais (passo 0,1). | Presenters da válvula, bomba e tanque | `parseInt` impedia aberturas como 12,5%, que importam em válvula igual-porcentagem. |
| Edição do fluido da fonte valida só os campos alterados. | `BoundaryComponentPropertiesPresenter.js`, `InputValidator.js` | Um fluido importado fora da faixa bloqueava a edição de qualquer campo. |
| Unidades de ΔT, MLDT, pinch e ΔP no painel do trocador. | Presenter do trocador, `DisplayUnits.js` (`temperatureDiff`) | Estavam fixos em °C e divergiam do export com °F selecionado. |
| Arquivo salvo em versão 2, com migração v1 → v2 e unidades no documento. | `FlowchartPersistence.js` | Defaults novos mudavam arquivos antigos em silêncio. A migração preenche cada campo ausente com o valor equivalente ao comportamento da época. |
| `nextConnectionSequence` avança com ids explícitos. | `ConnectionModel.js` | Depois de importar, canos novos repetiam ids. |
| Um único par de listeners globais no arraste. | `DragDropController.js` | Cada componente recriado por undo ou importação acumulava listeners no `document`. |
| Contexto do painel do cano usa `connection.id`. | `PropertyPanelContextController.js` | Canos paralelos compartilhavam o estado de abas e scroll. |
| Exportador declara explicitamente o tipo de cada coluna de pressão. | `SimulationDataExporter.js` | A classificação antiga, por regex no nome da coluna, era frágil. |
| Rótulos traduzidos para EN. | `LanguageManager.js` | Havia textos que ficavam em PT no modo EN. |

---

## 5. O que muda em plantas existentes

Ao abrir uma planta salva antes desta branch:
- **Atuadores:** passam a ser instantâneos (padrão DWSIM). Para voltar às rampas, ligue "Atuador de bancada real".
- **NPSHa:** passa a ser estático. Para voltar ao anterior, ligue "NPSHa realista".
- **Atrito:** a perda de carga de canos com L > 0 muda até cerca de 3% (Chen).
- **Válvula:** a vazão cai cerca de 0,3% no mesmo Cv (Kv = Cv/1,16).
- **Temperatura:** sobe levemente na saída das bombas.
- **Campos ausentes:** a migração v1 → v2 preenche com o comportamento da época. Exemplos:
  - `considerarPerdaEstrangulamento` = true;
  - `volumeInternoL` do trocador = 0;
  - `tipoTanque` = atmosférico.
- **Arquivos v2 em app antigo:** o app recusa versões mais novas do que suporta, então um arquivo salvo nesta branch não abre num app anterior a ela.

Plantas importadas do DWSIM:
- tanque aberto em vez de fechado;
- característica de válvula correta;
- avisos novos no relatório de importação.

---

## 6. Pontos de atenção no merge

- **Arquivos com maior risco de conflito** (muitas linhas alteradas):
  - `GlobalHydraulicSolver.js`;
  - `DwsimImporter.js`;
  - `FlowchartPersistence.js`;
  - `LanguageManager.js`;
  - `index.html`;
  - presenters de propriedades;
  - `ValvulaLogica.js`.
- **Ruído de fim de linha:** `docs/Equacoes_e_Fisica_GAAP.md` aparece com cerca de 1000 linhas alteradas, mas a maior parte é conversão de fim de linha. O conteúdo novo é só:
  - fator de atrito;
  - NPSHa;
  - aquecimento da bomba;
  - viscosidade;
  - ciclo do conjunto ativo;
  - DVCM.
  
  Alguns arquivos ficaram LF, e o git avisa que vai convertê-los para CRLF:
  - `package.json`;
  - `SteadyStateMonitor.js`;
  - `TankChartAdapter.js`;
  - `DragDropController.js`;
  - `PropertyPanelContextController.js`;
  - `PropertyLiveUpdater.js`;
  - `Testes/validar-calculos.mjs`;
  - `Testes/importador-dwsim.test.mjs`.
  
  Em conflito, compare com `git diff -w` ou `--ignore-cr-at-eol`.
- **`package.json`:** o script `test` ganhou `passo-fixo.test.mjs`, `separacao-coluna.test.mjs` (depois de `fisica-e-dwsim`) e `interface-e-persistencia.test.mjs` (no fim).
- **Contratos novos usados entre módulos:**
  - engine: `usarNpshaRealista`, `usarAtuadorBancadaReal`, `setUsarNpshaRealista`, `setUsarAtuadorBancadaReal`, `notifySimulationConfig`;
  - válvula: `atrasoAtuadorS`, `sincronizarAtuadorComComando`;
  - trocador: `fatorF`, `perdaLocal2K`, `getParametrosHidraulicos(streamId)`;
  - tanque: `getEstadoControleNivel`, `setEstadoControleNivel`;
  - estado hidráulico: `vazaoInternaLps`, `cavidadePorPorta`;
  - pipeline de tick: `FIXED_PHYSICS_DT_S`, `resetClock`, `run(ts, { stepDt })`.
  
  Código em `main` que chame `tickPipeline.calculateDeltaTime` precisa ser adaptado, porque o método foi removido.
- **Testes alterados de propósito** (não reverta no merge):

  | Teste | Mudança |
  |---|---|
  | NPSHa com v²/2g | Virou dois casos, padrão e realista |
  | Rastreamento de temperatura | Tolerância de 1e-6, por causa do aquecimento da bomba |
  | Tanque passante | Fecha o tanque explicitamente |
  | K da válvula | Valor esperado com a convenção do DWSIM |
  | Tempo de curso, perfis e controle de nível | Rodam com o toggle de bancada |
  | Tanque importado | Agora espera tanque atmosférico |
  | Kv do importador | Espera Kv×1,16 |
  | Rótulos de pressão | Esperam "(g)" |
  | Ordem das fases do tick-stepper | Usa `run(ts, { stepDt })` |
  | Tolerância do regime permanente | Vazão relativa; volume e temperatura absolutos |

- **Pendências:** os 17 itens sem decisão ou bloqueados estão em [pending.md](pending.md).

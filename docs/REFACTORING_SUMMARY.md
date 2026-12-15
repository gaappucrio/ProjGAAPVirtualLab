# Relatório Técnico do GAAP Virtual Lab

Este documento descreve o estado atual do projeto, suas funcionalidades, estrutura de código, fluxo de simulação, principais regras físicas e pontos importantes para manutenção futura. Ele foi escrito para servir como guia de entendimento do programa para novos desenvolvedores, pesquisadores e usuários técnicos.

## 1. Visão Geral

O GAAP Virtual Lab é um laboratório virtual em navegador para montar e simular redes hidráulicas/processos industriais simples usando uma interface visual. O usuário arrasta componentes para o canvas, conecta equipamentos com tubos, configura propriedades físicas e acompanha o comportamento dinâmico por meio de painéis e gráficos.

O projeto roda em JavaScript puro com ES Modules, sem framework de UI, sem bundler e com Chart.js carregado no navegador. A aplicação foi reorganizada em camadas para separar domínio físico, orquestração da simulação, interface e infraestrutura visual.

## 2. Funcionalidades Principais

### 2.1 Construção Visual da Planta

- Criação de componentes por drag-and-drop a partir da paleta.
- Componentes suportados:
  - Fonte de entrada.
  - Saída/dreno.
  - Bomba.
  - Válvula.
  - Tanque.
  - Trocador de calor.
- Conexão entre componentes por portas de entrada e saída.
- Seleção de componentes e conexões para edição.
- Seleção múltipla de componentes por retângulo azul no workspace ou `Ctrl+clique`.
- Remoção por tecla `Delete` ou `Backspace`, incluindo seleções múltiplas.
- Clone de componentes selecionados por `Ctrl+C` e `Ctrl+V`, preservando propriedades configuráveis, conexões internas do grupo e criando a tag com sufixo `- copia` ou `- copy` conforme o idioma ativo.
- Desfazer por `Ctrl+Z` e refazer por `Ctrl+Y` / `Ctrl+Shift+Z` para restaurar a última alteração do usuário no workspace, incluindo adição, remoção, movimentação, rotação, conexões, colagem, limpeza do canvas e edições de propriedades.
- Renderização visual de tubos, rótulos de vazão e estados de portas.
- Pontas das setas dos tubos acompanham a orientação da porta de entrada/saída quando componentes são rotacionados.
- Opção de altura relativa para considerar desníveis entre componentes.
- Identificação estável de fronteiras com tags `inlet-01`, `outlet-01` etc., independente do idioma da interface.
- Exibição localizada dos nomes padrão de entrada e saída conforme o idioma ativo.
- Helper de tutorial no cabeçalho, abrindo um popup com os principais comandos de uso do simulador.
- Toggle de idioma posicionado no canto superior direito da janela, fora da toolbar principal.
- Botão `Exportar dados` no controle superior da janela, ao lado do seletor de idioma.
- Toggle de tema claro/escuro no canto superior esquerdo da janela, com preferência persistida em `localStorage`.

### 2.2 Simulação Hidráulica

- Motor de simulação por `requestAnimationFrame`.
- Pipeline de tick separado em etapas claras.
- Solver global simultâneo (`GlobalHydraulicSolver.js`): pressões e vazões de toda a rede resolvidas juntas (Global Gradient Algorithm/Newton), com fechamento exato da pressão nos drenos; o solver push-based anterior fica disponível pelo toggle "Solver legado".
- Cálculo de perdas por atrito e perdas locais.
- Cálculo de velocidade média, Reynolds, regime de escoamento e fator de atrito.
- Dinâmica transitória de conexões pela inércia física do fluido nos tubos ($I = \rho L/A$, Euler implícito).
- Indicador de regime permanente na toolbar (`SteadyStateMonitor.js`). Com tanque aberto transbordando (ou vaso fechado aliviando pela PSV) o indicador vira o aviso "⚠ Perda de massa · T-01 transborda X" (laranja), porque as vazões estáveis escondiam que a entrada é maior que a saída; `getSteadyStateStatus().overflows` lista tag, tipo e vazão.
- Conservação de massa em componentes passantes, como válvulas e bombas.
- Suporte a múltiplas saídas e redes com dezenas de componentes.
- O fluido que entra na rede é definido pela fonte de entrada, não por uma configuração global.
- A propagação hidráulica usa as propriedades do fluido associadas ao ramo iniciado por cada entrada e mistura fluidos quando múltiplas entradas convergem.
- Em modo sem altura relativa, os trechos mantêm a geometria esquemática base, enquanto a diferença entre fluidos entra fisicamente pelo fator de atrito de Darcy (função de Reynolds/viscosidade) e pela massa específica $\rho$.
- A cor visual do fluido acompanha o preset ou a cor personalizada da entrada, afetando entrada, tubos e enchimento do tanque.
- Misturas de fluidos preservam uma composição visual própria, evitando troca instantânea de cor no tanque quando outro fluido entra em um volume já existente.

### 2.3 Bomba

- Acionamento percentual com dinâmica de rampa.
- Curva de pressão/carga em função da vazão.
- Curva de eficiência.
- Curva de NPSHr.
- Cálculo de NPSHa, NPSH requerido, margem contra cavitação e condição de sucção.
- Fator de cavitação reduzindo desempenho quando NPSHa é insuficiente, podendo zerar a capacidade efetiva quando a sucção é fisicamente inviável.
- Estado `Cavitando` separado do aviso preventivo de risco quando o solver já reduziu o desempenho da bomba por NPSH insuficiente.
- A carga cinética (v²/2g) entra no NPSHa de forma gradual nos primeiros 0,004 bar de folga estática sobre a pressão de vapor (`NPSH_VELOCITY_HEAD_RAMP_BAR`). Antes era um degrau em folga = 0: com a sucção no piso da pressão de vapor, ruído numérico fazia o NPSHa saltar de 0 ao v²/2g inteiro e o aviso alternava entre "Cavitando" e "Sucção no limite" a cada passo (800 trocas em 40 s no teste de regressão).
- Detecção explícita de falta de líquido na sucção da bomba, separada do cálculo de cavitação por NPSH.
- Monitoramento por gráfico de curva com ponto de operação.
- Exportação JSON individual da bomba a partir do gráfico de monitoramento, contendo curvas de carga, potência, eficiência e NPSHr no formato de CurveSet lido pelo DWSIM.

### 2.4 Válvula

- Abertura desejada e abertura efetiva com tempo de curso.
- Perfis prontos:
  - Igual porcentagem.
  - Resposta linear.
  - Abertura rápida.
  - Personalizado.
- Cada perfil altera características hidráulicas, como `Cv`, perda local `K`, característica, rangeabilidade e tempo de curso.
- Modo personalizado permite edição individual dos parâmetros.
- A característica da válvula altera a área hidráulica efetiva e a perda local.
- O `Cv` é convertido para um coeficiente de perda equivalente pela relação industrial `Q = Cv * sqrt(DeltaP/SG)`, permitindo comparação mais direta com ferramentas como DWSIM.
- A válvula permite alternar a unidade de edição/exibição entre `Cv` e `Kv`. O solver mantém `Cv` como valor canônico e usa `Kv = 0.8649786 * Cv` apenas para interface, gráficos, clipboard/persistência e exportação.
- Integração com controle de nível de tanque.
- Com PA ativo, o tanque modula a abertura da válvula; parâmetros de projeto como `Cv`, `K`, característica, rangeabilidade e tempo de curso permanecem locais da válvula e só mudam por edição explícita ou ajuste didático aplicado naquela válvula.

### 2.5 Tanque

- Volume atual, capacidade, altura útil e pressão no fundo.
- Bocais com elevação de entrada e saída.
- Vazão de entrada e saída.
- Pressão hidrostática calculada pela altura de líquido.
- Tipo de tanque: aberto (`'atmosferico'`, saída a $\rho g h$, desacoplando a pressão de montante) ou vaso fechado (`'fechado'`, colchão de gás por Boyle a partir da pré-carga com *headspace* mínimo de $2\%\,V_{\text{total}}$, somado aos bocais de entrada e saída, à contrapressão dos ramos e ao diagnóstico de saturação de set point).
- Transbordo com balanço de massa quando o tanque aberto está cheio (`vazaoTransbordoLps`); em vasos fechados não há transbordo atmosférico (`vazaoTransbordoLps = 0`).
- Tempo de residência atual calculado por `V/Q`, usando a vazão de saída como referência e a vazão de entrada quando não há saída.
- Controle de nível por set point.
- Bloqueio de ativação do controle caso não exista válvula conectada diretamente à saída do tanque.
- Alerta de saturação quando o set point não é alcançável com a capacidade hidráulica atual.
- O alerta de saturação do set point é exibido como popup fixo no topo da tela, fora do painel de definição do set point, para aumentar visibilidade.
- O popup de saturação mantém a ação de dimensionamento/ajuste, usa texto técnico sintetizado, é centralizado no workspace disponível e pode ser dispensado por um botão `x`; o aviso volta a aparecer quando a condição física ou o set point mudam.
- O alerta considera drenagem transitória em direção ao set point e evita disparar em condição temporária de ajuste.
- Ajuste automático recomendado para pressão das fontes de entrada e dimensionamento didático de bombas a montante quando o set point não pode ser mantido.
- Fluido de conteúdo persistente, atualizado por mistura volumétrica das entradas.

### 2.6 Trocador de Calor

- Operação em dois modos físicos:
  - **Utilidade térmica:** uma corrente de processo com troca térmica contra um fluido de serviço com temperatura constante ($T_{\text{serviço}}$). Suporta operação em monostream tanto na Corrente 1 quanto na Corrente 2 ($C_{\min} = C_i, C_r = 0$).
  - **Duas correntes acopladas:** duas correntes de processo hidraulicamente independentes (Corrente 1 em `in1`/`out1` e Corrente 2 em `in2`/`out2`), com troca térmica acoplada governada pelas vazões e temperaturas de ambas as correntes.
  - **Regra de Estagnação:** caso ambas as correntes estejam conectadas e uma delas tenha escoamento interrompido ($Q = 0$), a taxa de calor é estritamente zerada ($\dot{Q} = 0$), impedindo troca térmica espúria com fluido parado.
- Identificação automática do modo de escoamento a partir da topologia das conexões da Corrente 2:
  - **Contracorrente:** Corrente 2 entra pela porta `out2` e sai por `in2` (sentido oposto ao da Corrente 1). O método `isContracorrente(engine)` valida dinamicamente essa orientação para o solver nodal e cálculo térmico.
  - **Corrente Paralela / Co-corrente:** Corrente 2 entra pela porta `in2` e sai por `out2` (mesmo sentido da Corrente 1).
- Transferência de calor via método $\varepsilon$-NTU com balanço de energia sensível:
  - Cálculo de capacidades térmicas $C_1 = \dot{m}_1 c_{p,1}$ e $C_2 = \dot{m}_2 c_{p,2}$, determinando $C_{\min}$, $C_{\max}$ e $C_r = C_{\min}/C_{\max}$.
  - Rastreamento explícito das grandezas de vazão mássica `vazaoMassaKgS` ($\dot{m}_1$) e `vazaoMassa2KgS` ($\dot{m}_2$) no estado de domínio.
  - Efetividade calculada pela fórmula analítica correspondente ao modo de escoamento, sem teto artificial por padrão ($\varepsilon_{\max} = 100\%$, configurável como limite opcional).
  - Cálculo de temperaturas de saída acopladas ($T_{1,\text{out}}, T_{2,\text{out}}$) e carga térmica transferida ($\dot{Q}$ em Watts).
  - Atraso térmico de 1ª ordem na saída de cada corrente, $\tau = V_{\text{interno}}/Q$ (volume interno configurável, padrão 2 L; 0 L = instantâneo), convergindo exatamente ao ε-NTU.
- Independência hidráulica e integração nodal:
  - Vazões, velocidades e perdas de carga singulares ($\Delta P_1, \Delta P_2$) são resolvidas separadamente para cada corrente com base nas áreas hidráulicas e coeficientes $K$ locais.
  - Suporte completo no solucionador nodal simultâneo (`NodalHydraulicSolver.js`), com modelagem de 4 nós (`in1`, `out1`, `in2`, `out2`) e 2 ramos internos indexados por stream (`internal:${id}:1` e `internal:${id}:2`), viabilizando malhas fechadas e loops em série flutuantes em uma ou ambas as correntes.
- Diagnóstico operacional: quando duas correntes estão conectadas, a edição da temperatura de serviço é bloqueada (`temperaturaServicoEditavel: false`) e o painel exibe aviso de que a Corrente 2 governa a dinâmica; desconectar qualquer conexão da Corrente 2 reverte automaticamente o trocador ao modo utilidade com temperatura de serviço editável.
- Exportação de dados tabulares incluindo vazões volumétricas e mássicas, temperaturas de entrada e saída e perdas de pressão de ambas as correntes.

### 2.7 Conexões e Tubulações

- Diâmetro interno do Cano como propriedade física direta: o valor editado sempre altera área, velocidade, Reynolds, perda distribuída e tempo de residência.
- Comprimento do cano digitado pelo usuário na aba Avançado (`comprimentoM`). O padrão é 0 m: cano ideal (adimensional), sem atrito de comprimento, como uma corrente do DWSIM. A variável antiga de comprimento extra foi removida; arquivo antigo com `extraLengthM` abre com 1 m + extra. Efeito na planta padrão fonte→tanque aberto→dreno: antes 32 entrava e 24,71 saía (cano de 100 m estrangulava, 7,29 m³/h transbordavam); agora entrada = saída.
- Rugosidade absoluta.
- Perda local adicional.
- Velocidade média.
- Reynolds.
- Fator de atrito Darcy.
- Regime de escoamento.
- Tempo de resposta hidráulica.
- Tempo de residência no Cano calculado pelo volume interno da tubulação dividido pela vazão atual.
- Diâmetro sugerido por continuidade, usando vazão de referência e velocidade desejada.
- Vazão de referência editável no painel avançado do Cano, com botão para capturar a vazão atual/alvo como base estável do cálculo de diâmetro sugerido. Essa vazão não força nem limita a vazão real da rede.

### 2.8 Monitoramento

- Monitor compacto ligado à seleção atual.
- Monitor detalhado redimensionável.
- Comparação com até dois gráficos simultâneos.
- Cada gráfico no monitor detalhado pode ser removido individualmente, permitindo voltar de comparação dupla para análise única.
- A altura do monitor detalhado pode ser ajustada arrastando a borda superior, com limites responsivos para não quebrar o layout.
- O monitor detalhado expande horizontalmente para aproveitar o espaço liberado quando uma lateral é recolhida.
- Histórico por componente para tanque.
- Reabertura de componente já monitorado sem reinicializar a série do gráfico, inclusive após pausar a simulação.
- Gráfico de curva e ponto de operação para bomba.
- Gráfico de válvula por abertura, mostrando `Cv` efetivo, `Delta P` estimado na vazão atual e `K` equivalente conforme o perfil selecionado.
- Gráficos de bomba e válvula possuem um dropdown de seleção de eixo Y em tempo real (exibido apenas no monitor detalhado expandido, não no modo compacto) para alternar qual variável é exibida no eixo principal (esquerdo):
  - Bomba: permite alternar entre Carga (Head), Eficiência (%) e NPSHr. O ponto de operação é reposicionado automaticamente na curva e no eixo corretos.
  - Válvula: permite alternar entre Delta P estimado, Coeficiente de vazão (Cv ou Kv efetivo) e K equivalente.
- Gráficos de bomba exibem um botão `JSON` no canto superior direito para baixar os dados da bomba sem exportar a planta inteira.
- Gráfico de perfil de temperatura para trocador de calor (`HeatExchangerChartAdapter.js`):
  - Traçado contínuo das curvas de temperatura da Corrente 1 e da Corrente 2 (ou utilidade de serviço) ao longo da extensão interna (0% a 100%).
  - Representação fidedigna dos perfis térmicos conforme o modo de escoamento (contracorrente, paralelo ou utilidade).
  - Pontos operacionais discretos de entrada e saída plotados sobre as curvas com tooltips informando a função de cada corrente e ponto de operação.
  - Suporte completo tanto no monitor compacto quanto no monitor expandido para comparação com outros componentes.
- Gráfico de pressão por distância para Canos, usando a pressão física de entrada do trecho como ponto inicial e a perda real do próprio Cano como queda exibida.
- Quando o Cano sai de um componente passante com perda própria, como válvula ou trocador, a queda do componente fica separada da queda do Cano; a queda da válvula continua aparecendo no painel da válvula, e o gráfico do Cano mostra apenas a queda do trecho.
- Quando a origem do Cano é um componente passante, a pressão inicial do trecho permanece ancorada na saída física desse componente; tanques pressurizados usam a pressão recebida na entrada como pressão de saída, sem queda interna atribuída ao tanque.
- Painel da saída separa contrapressão imposta, pressão final da rede antes da perda de entrada do dreno, queda na entrada da saída e `K` de entrada.
- Redimensionamento e atualização dos gráficos por adaptadores de Chart.js.

### 2.9 Painel de Propriedades

- Separação entre aba Geral e aba Avançado.
- Propriedades complexas ficam escondidas até o usuário abrir a aba Avançado.
- Memória de contexto por componente/conexão:
  - Aba ativa.
  - Posição de rolagem.
- Tooltips em propriedades não triviais.
- Conversão de unidades para pressão, vazão, comprimento, volume e temperatura (com suporte completo a Celsius `°C`, Fahrenheit `°F` e Kelvin `K` nas preferências de unidades, refletido de forma reativa no canvas SVG, gráficos de monitoramento e relatórios).
- Bindings de propriedades de bomba, válvula e tanque possuem limpeza explícita ao trocar seleção ou re-renderizar o painel, evitando acúmulo de listeners em componentes ainda vivos.
- Presets e propriedades de fluido ficam nas propriedades da entrada selecionada.
- Não existe mais edição de fluido global quando nenhum componente de entrada está selecionado.
- O preset `custom`/`personalizado` é preservado durante troca de idioma, mesmo quando seus valores coincidem com um preset conhecido.
- Fluido personalizado permite escolher uma cor visual entre opções pré-definidas, incluindo cinza, roxo, rosa, vermelho, azul claro, laranja, verde escuro, magenta, ciano e verde.
- Estados visuais de alertas, abas, inputs, botões auxiliares e cartões do painel foram ajustados para preservar contraste no modo escuro.

### 2.10 Exportação de Dados

- Exportação dos dados atuais da simulação em arquivo `.xls` compatível com planilhas.
- Tabela de resumo com data da exportação e estado de altura relativa.
- Tabela de componentes com nome, tipo, identificadores, posição, conexões, pressões, vazões e parâmetros específicos de fontes, saídas, bombas, válvulas e tanques.
- Tabela de conexões com origem, destino, diâmetro, rugosidade, perdas, vazões, pressões, geometria, Reynolds, fator de atrito, regime e fluido do Cano.
- As unidades exibidas nas tabelas exportadas seguem as preferências selecionadas na interface para pressão, vazão, comprimento, volume e temperatura, em vez de expor apenas as unidades internas do motor.
- A exportação inclui tempo de residência do tanque e tempo de residência de cada Cano.
- A exportação foi mantida focada em dados tabulares para comparação com DWSIM, sem anexar gráficos ao arquivo.
- A exportação pontual de bomba gera um `.json` separado no formato de CurveSet esperado pelo DWSIM, com `Name`, `Description`, `ImpellerDiameter`, `ImpellerSpeed`, `ImpellerDiameterUnit`, `CurveHead`, `CurvePower`, `CurveEfficiency` e `CurveNPSHr`. As curvas usam arrays `X/Y` com vazão em `m3/s`; carga e NPSHr em `m`, potência estimada em `kW` e eficiência em `%`.

### 2.11 Aparência e Acessibilidade

- Modo escuro aplicado à estrutura principal da interface, incluindo canvas, painéis laterais, toolbar, propriedades, monitoramento, modal de tutorial e controles fixos.
- Paleta de cores do modo escuro ampliada com tokens de alerta para perigo, aviso, cautela, sucesso e estados neutros.
- Alertas de bomba, aviso de saturação de tanque e estados do controle de set point usam classes visuais compartilhadas (`gaap-alert`) para manter legibilidade e contraste.
- O aviso de saturação foi redesenhado como uma faixa horizontal no topo da tela, com botão `x` de dispensa no canto, inspirado no fechamento do tutorial.

## 3. Arquitetura Geral

O projeto segue uma arquitetura em camadas leves:

```text
index.html
  -> js/App.js
      -> js/VirtualLabRuntime.js
      -> application/
      -> domain/
      -> presentation/
      -> infrastructure/
```

O arquivo `js/App.js` atua como ponto de entrada minimo. A ordem de inicializacao do navegador fica concentrada em `js/VirtualLabRuntime.js`, que conecta o motor de simulacao aos controladores de apresentacao, adaptadores visuais e servicos de conexao.

### 3.1 `domain/`

Contém a regra física e entidades lógicas. Esta camada deve permanecer sem dependência de DOM, Chart.js, SVG ou controllers.

Arquivos principais:

- `domain/components/BaseComponente.js`
- `domain/components/FonteLogica.js`
- `domain/components/DrenoLogico.js`
- `domain/components/BombaLogica.js`
- `domain/components/ValvulaLogica.js`
- `domain/components/TanqueLogico.js`
- `domain/components/Fluido.js`
- `domain/events/ComponentEventPayloads.js`
- `domain/events/ComponentEventTypes.js`
- `domain/models/ConnectionModel.js`
- `domain/services/HydraulicNetworkSolver.js`
- `domain/services/HydraulicBranchModel.js`
- `domain/services/LevelController.js`
- `domain/services/ResidenceTime.js`
- `domain/services/PipeHydraulics.js`
- `domain/services/ValveSizingDiagnostics.js`
- `domain/context/SimulationContext.js`

Responsabilidades:

- Representar componentes físicos.
- Calcular vazões, perdas e propriedades hidráulicas.
- Calcular controle de nível PID em serviço puro, separado da dinâmica do tanque.
- Modelar conexões puramente lógicas.
- Emitir eventos de componentes lógicos sem depender da camada de aplicação.
- Preservar regras de controle e comportamento físico sem acesso visual.

### 3.2 `application/`

Contém orquestração, estado de aplicação e serviços que conectam domínio e apresentação.

Arquivos principais:

- `application/engine/SimulationEngine.js`
- `application/engine/SimulationTickPipeline.js`
- `application/engine/HydraulicNetworkContext.js`
- `application/stores/TopologyGraph.js`
- `application/stores/ConnectionStateStore.js`
- `application/stores/SelectionStore.js`
- `application/stores/SimulationConfigStore.js`
- `application/stores/TransientConnectionStore.js`
- `application/services/ConnectionService.js`
- `application/services/ConnectionGeometryService.js`
- `application/services/ConnectionGeometryCalculator.js`
- `application/events/EventTypes.js`
- `application/events/EventPayloads.js`
- `application/config/FluidPresets.js`

Responsabilidades:

- Manter lista de componentes e conexões.
- Controlar seleção e configuração da simulação.
- Orquestrar o tick físico.
- Injetar contexto hidráulico no solver.
- Emitir eventos formais para a UI.
- Centralizar presets de fluido.
- Converter geometria visual já resolvida em geometria hidráulica sem acessar DOM diretamente.

### 3.3 `presentation/`

Contém controllers, presenters, validações de UI e lógica de painel.

Arquivos principais:

- `presentation/controllers/PropertyPanelController.js`
- `presentation/controllers/ClipboardController.js`
- `presentation/controllers/DeleteSelectionController.js`
- `presentation/controllers/HelpController.js`
- `presentation/controllers/ToolbarController.js`
- `presentation/controllers/PipeController.js`
- `presentation/controllers/MonitorController.js`
- `presentation/controllers/DragDropController.js`
- `presentation/controllers/CameraController.js`
- `presentation/controllers/WorkspaceSelectionController.js`
- `presentation/controllers/UnitsController.js`
- `presentation/controllers/UndoController.js`
- `presentation/export/SimulationDataExporter.js`
- `presentation/properties/ComponentPropertiesPresenter.js`
- `presentation/properties/ConnectionPropertiesPresenter.js`
- `presentation/properties/DefaultPropertiesPresenter.js`
- `presentation/properties/PropertyLiveUpdater.js`
- `presentation/properties/PropertyDomAdapter.js`
- `presentation/properties/PropertyTabs.js`
- `presentation/properties/PropertyTooltips.js`
- `presentation/properties/component/*`
- `presentation/validation/InputValidator.js`
- `presentation/monitoring/MonitorSlotHistory.js`
- `presentation/monitoring/PipePressureProfile.js`
- `presentation/monitoring/SinkPressureProfile.js`

Responsabilidades:

- Responder a interações do usuário.
- Renderizar propriedades de componentes e conexões.
- Atualizar valores vivos do painel.
- Manipular abas e memória de contexto do painel.
- Gerenciar monitoramento compacto e detalhado.
- Gerenciar atalhos de clipboard de componentes (`Ctrl+C`/`Ctrl+V`) na camada de apresentação, incluindo grupos com conexões internas.
- Gerenciar histórico de desfazer (`Ctrl+Z`) por snapshots do workspace na camada de apresentação.
- Controlar seleção por retângulo e `Ctrl+clique` no workspace.
- Controlar popup de tutorial e comandos básicos da interface.
- Controlar tema claro/escuro, notas da toolbar e atualização visual dos alertas sem mover lógica física para a UI.
- Apresentar o alerta de saturação do set point em popup global, mantendo o ajuste didático e a dispensa visual do aviso.
- Exportar dados tabulares de componentes e conexões respeitando as unidades de exibição selecionadas.
- Validar inputs digitados.

### 3.4 `infrastructure/`

Contém adaptadores concretos para DOM, SVG e Chart.js.

Arquivos principais:

- `infrastructure/charts/PumpChartAdapter.js`
- `infrastructure/charts/PipePressureChartAdapter.js`
- `infrastructure/charts/TankChartAdapter.js`
- `infrastructure/charts/ValveChartAdapter.js`
- `infrastructure/dom/ComponentVisualConfig.js`
- `infrastructure/dom/ComponentVisualFactory.js`
- `infrastructure/dom/ComponentVisualRegistry.js`
- `infrastructure/dom/ComponentVisualSpecs.js`
- `infrastructure/dom/PortStateManager.js`
- `infrastructure/rendering/FluidVisualStyle.js`
- `infrastructure/rendering/PipeRenderer.js`
- `infrastructure/rendering/ConnectionVisualRegistry.js`
- `infrastructure/rendering/ConnectionServiceRuntimeAdapter.js`

Responsabilidades:

- Criar SVG/DOM dos componentes.
- Centralizar constantes visuais dos componentes, como tamanho da grade, cor de portas e estilo de rotulos SVG.
- Atualizar estado visual das portas conectadas/desconectadas.
- Registrar posições visuais.
- Renderizar tubos.
- Resolver cores visuais de fluidos para componentes, tubos e tanques.
- Transformar portas DOM em endpoints de conexão por meio de adapter de runtime.
- Atualizar gráficos.
- Conectar tecnologias visuais externas à aplicação.

### 3.5 Unidades, idioma e diagnóstico

Os utilitários restantes foram realocados para camadas explícitas:

- `domain/units/HydraulicUnits.js`: constantes físicas, conversões hidráulicas e padrões usados pelo domínio.
- `domain/events/ComponentEventPayloads.js`: payloads de eventos de componentes, mantendo o domínio independente de `application/events`.
- `presentation/units/DisplayUnits.js`: preferências de unidade e conversões de exibição da interface.
- `presentation/i18n/LanguageManager.js`: idioma, traduções, nomes padrão e localização de elementos da UI.
- `application/services/ConnectionGeometryCalculator.js`: ponte entre coordenadas do workspace e geometria hidráulica, removida do domínio por depender de pixels e modo visual de altura relativa.

Com isso, não há mais utilitários visuais residindo em `utils/`.

## 4. Fluxo de Inicialização

1. `index.html` carrega `js/App.js`.
2. `App.js` importa o singleton `ENGINE`.
3. `App.js` chama `setupVirtualLabRuntime({ engine: ENGINE })`.
4. O runtime cria o adapter visual de conexões sobre `ConnectionService` e inicializa os controllers de apresentacao.
5. O engine é injetado na camada de apresentação via `PresentationEngineContext`.
6. São inicializados:
   - Câmera.
   - Drag-and-drop.
   - Controle de tubos.
   - Toolbar.
   - Monitoramento.
   - Painel de propriedades.
   - Atalhos de remocao e clipboard.
   - Atualização visual de portas.
7. Adaptadores visuais são registrados no engine:
   - Resolver de posição visual.
   - Atualizador visual de conexões.
   - Hooks de limpeza visual.
8. A aplicação fica pronta para criação de componentes, conexões e simulação.

## 5. Fluxo do Tick de Simulação

O tick é coordenado por `SimulationTickPipeline`.

Etapas:

1. Calcular `dt` considerando velocidade da simulação.
2. Atualizar controles de alto nível, como controle de nível do tanque.
3. Atualizar dinâmicas internas, como rampa da bomba, curso da válvula e atraso térmico do trocador.
4. Resolver a rede hidráulica (solver global, com inércia do fluido).
5. Sincronizar métricas físicas dos componentes e avaliar o regime permanente (`SteadyStateMonitor`).
6. Atualizar tubos e estados visuais.
7. Publicar evento de atualização do painel.
8. Atualizar métricas internas do solver.

### 5.1 Passo de Integração

O passo de integração da simulação é o `dt` calculado a cada chamada de `requestAnimationFrame` em `SimulationTickPipeline.calculateDeltaTime()`.

Ele não é fixo. O cálculo usa o tempo real decorrido entre frames, em segundos, multiplicado pela velocidade configurada da simulação:

```text
dt = ((timestamp_atual - timestamp_anterior) / 1000) * velocidade
```

Em `1x`, numa tela rodando perto de 60 FPS, o passo típico fica em torno de:

```text
dt ≈ 1 / 60 s ≈ 0,0167 s
```

Com os modos de velocidade, o passo efetivo por frame fica aproximadamente:

```text
1x  -> 0,0167 s
2x  -> 0,0333 s
5x  -> 0,0833 s
10x -> limitado a 0,1 s
```

O `dt` é limitado por `MAX_FRAME_DT_SECONDS = 0.1`. Esse limite evita saltos numéricos grandes quando a aba fica travada, o navegador pausa frames ou a máquina sofre uma queda momentânea de desempenho.

Esse fluxo deixa o motor mais legível e evita concentrar toda a lógica dentro de `SimulationEngine.js`.

## 6. Modelo Hidráulico

### 6.1 Continuidade

A relação de continuidade é usada para converter vazão e área em velocidade:

```text
Q = A * v
A = pi * d² / 4
v = Q / A
d = sqrt(4Q / (pi v))
```

No código:

- `areaFromDiameter()` calcula a área.
- `getPipeHydraulics()` calcula velocidade média.
- `diameterFromFlowVelocity()` calcula o diâmetro sugerido.

O sistema usa L/s internamente para vazão, mas converte para m³/s nos cálculos de velocidade.

### 6.2 Bernoulli Simplificado

O cálculo de vazão a partir de pressão diferencial usa uma forma simplificada de Bernoulli com coeficiente de perda:

```text
v = sqrt(2 * deltaP / (rho * K))
Q = A * v
```

No código:

- `flowFromBernoulli()` calcula vazão.
- `pressureLossFromFlow()` calcula perda de pressão a partir da vazão.

### 6.3 Darcy-Weisbach

A perda distribuída é representada por:

```text
h_f = f * (L / D) * (v² / 2g)
```

No código, a parcela `f * L / D` entra como `distributedLossCoeff`. O fator de atrito é calculado com:

- Regime laminar (`Re < 2100`): `64 / Re`.
- Regime de transição (`2100 <= Re < 4000`): correlação de Churchill, como no DWSIM.
- Regime turbulento (`Re >= 4000`): aproximação de Swamee-Jain, sem piso e com teto de 0,15.

### 6.4 Viscosidade

A viscosidade não é usada diretamente pela lei de Newton da viscosidade em forma diferencial:

```text
tau = mu * du/dy
```

Ela entra no cálculo do número de Reynolds:

```text
Re = rho * v * D / mu
```

Isso é adequado para um solver de rede hidráulica simplificado, porque a viscosidade afeta o regime e o fator de atrito.

### 6.5 Altura Relativa

Quando a altura relativa está ligada:

- A geometria lógica considera desníveis entre portas.
- A carga estática influencia pressão e vazão.
- Bocais do tanque continuam definindo a disponibilidade hidrostática de saída quando o tanque atua como reservatório; quando há entrada pressurizada, a pressão de conexão é neutra entre entrada e saída do tanque.
- A interface mostra `Elev.` e `Δy` com a convenção física de `y` positivo para cima, enquanto o solver mantém internamente a convenção do canvas, onde `y` positivo aponta para baixo.

Quando está desligada:

- A malha usa comportamento mais esquemático.
- Desníveis visuais não afetam a pressão.

### 6.6 Fluido por Entrada e Mistura

O modelo deixou de usar um fluido global editável no painel padrão. Cada `FonteLogica` possui suas próprias propriedades de fluido de entrada, incluindo:

- Nome.
- Densidade.
- Temperatura.
- Viscosidade dinâmica.
- Pressão de vapor.
- Preset selecionado.
- Cor visual quando o fluido usa configuração personalizada.
- Pressão atmosférica local, padronizada em todos os presets para entradas na mesma altitude.
- Composição, usada quando o fluido é resultado de mistura.
- Composição visual, usada para misturar cores de líquidos diferentes de forma gradual no tanque.

Quando múltiplas entradas convergem em um componente passante, o domínio calcula uma mistura ponderada pela vazão recebida. A densidade, temperatura, pressão de vapor e pressão atmosférica usam média volumétrica. A viscosidade dinâmica usa mistura logarítmica, uma aproximação mais adequada para líquidos com viscosidades muito diferentes.

Tanques mantêm um `fluidoConteudo` persistente. Ao receber vazão, o conteúdo anterior é misturado ao fluido de entrada pelo volume recebido no passo de simulação. A saída do tanque usa esse fluido armazenado.

As cores visuais são resolvidas por `FluidVisualStyle.js`. Água permanece azul, óleo leve usa amarelo, glicol usa marrom e fluidos personalizados usam a cor escolhida na fonte. Quando há mistura, a cor exibida é calculada pela composição visual acumulada, então tubos e tanques acompanham a transição gradualmente.

## 7. Solver Hidráulico

O solver padrão é o **global simultâneo** (`GlobalHydraulicSolver.js`): monta nós de pressão e ramos para toda a planta e resolve tudo de uma vez por Newton (Global Gradient Algorithm, como no EPANET), com inércia do fluido, conjuntos ativos para ramos unidirecionais/retenção, teto de vazão das fontes, inventário dos tanques e fator de cavitação acoplado. Detalhes em `docs/BACKEND_PHYSICS_AND_ARCHITECTURE.md` (seção 5.0).

O texto abaixo descreve o solver **legado** (push-based), mantido atrás do toggle "Solver legado" para comparação durante a migração: fontes e tanques iniciam a emissão de vazão e pressão, e o sistema propaga pelos ramos.

Arquivos principais:

- `HydraulicNetworkSolver.js`
- `HydraulicBranchModel.js`
- `HydraulicNetworkContext.js`

Características:

- Usa fila indexada, não `shift()`.
- Limita visitas para evitar loop infinito.
- Calcula capacidade de cada ramo.
- Distribui vazão por capacidade relativa.
- Aplica dinâmica de conexão.
- Balanceia massa em componentes passantes.
- Atualiza estados de conexão.
- Propaga o fluido ou mistura em cada conexão.
- Mistura fluidos em componentes passantes com múltiplas entradas.
- Corrige perdas locais por Reynolds e viscosidade, evitando que fluidos viscosos sejam favorecidos artificialmente apenas pela menor densidade.
- Resolve bombas ativas a jusante de tanques de forma implícita, permitindo sucção acima da vazão gravitacional passiva e limitando o resultado por curva da bomba, perdas do ramo e NPSH.
- Componentes passantes não duplicam a perda base do Cano a jusante; válvulas abertas com `K=0` aplicam apenas a perda física equivalente ao `Cv`, de modo que `Cv` muito alto se aproxima de um tubo de comprimento hidráulico equivalente.
- Atuadores em bloqueio total também bloqueiam os ramos adjacentes no solver nodal e no relaxamento transiente: válvula com abertura efetiva zero e bomba com acionamento efetivo zero não deixam conexões a montante ou jusante manterem vazão artificial.

### 7.1 Conservação de Massa

Componentes passantes, como válvulas e bombas, devem ter vazão de entrada igual à vazão de saída no estado final do tick. Para isso existe uma etapa de balanceamento de jusante para montante, que reduz fluxos anteriores quando um componente não consegue repassar toda a vazão recebida.

Isso é importante em:

- Cadeias longas de válvulas.
- Redes com bombas em série.
- Cenários com muitas saídas.
- Simulações com até 30 componentes ou mais.

## 8. Componentes

### 8.1 `FonteLogica`

Representa entrada de fluido.

Propriedades principais:

- Pressão da fonte.
- Vazão máxima, com padrão de `32 m³/h` (`8,8889 L/s`) para não tornar a válvula padrão subdimensionada em sistemas simples.
- Vazão real entregue.
- Fluido de entrada, com densidade, viscosidade, temperatura, pressão de vapor, nome e preset.

A fonte é um emissor intrínseco: inicia o fluxo na rede.

No solver, `pressaoFonteBar` e `vazaoMaxima` atuam em conjunto, mas não como uma curva de bomba. A pressão da fonte define a fronteira de pressão disponível para calcular a vazão através de canos, válvulas, tanques e perdas. Depois, `vazaoMaxima` limita a capacidade entregue; se a rede pedir mais vazão que a entrada suporta, a fonte satura e a pressão efetiva vista a jusante cai em vez de sustentar artificialmente a pressão nominal.

As propriedades de fluido são editadas somente quando a fonte está selecionada. Isso evita ambiguidade entre entradas diferentes e elimina o antigo conceito de fluido global do programa.

### 8.2 `DrenoLogico`

Representa fronteira de saída.

Propriedades principais:

- Pressão de saída.
- Perda de entrada.
- Vazão recebida.

O dreno aceita vazão e impõe contrapressão.
No painel, `Contrapressão imposta` é a fronteira configurada da saída. `Pressão final da rede` é a pressão no extremo do Cano que chega à saída, recomposta pelas quedas reais dos componentes a montante e pela perda própria do Cano. `Queda na entrada da saída` mostra somente a perda de entrada associada ao `perdaEntradaK`; com `K=0`, ela permanece zerada mesmo que a rede chegue à saída com pressão residual.

### 8.3 `BombaLogica`

Representa bomba centrífuga simplificada.

Propriedades principais:

- Vazão nominal.
- Pressão máxima (no modo `dpFixo`, o ΔP fixo).
- Modo da curva (`modoCurva`: `curva` ou `dpFixo`).
- Acionamento.
- Acionamento efetivo.
- Eficiência hidráulica.
- NPSH disponível.
- NPSH requerido.
- Margem de NPSH.
- Fator de cavitação.

Comportamento:

- A rampa limita a mudança do acionamento efetivo.
- Acionamento efetivo igual a zero representa a bomba parada como bloqueio hidráulico ideal no simulador; o limite de vazão fica nulo e as conexões vizinhas são zeradas para não criar escoamento em nós mortos.
- A pressão gerada depende do acionamento e da vazão.
- A eficiência varia ao redor do ponto de melhor eficiência.
- O NPSHr varia com vazão e acionamento; o valor configurado (`npshRequeridoM`) é o NPSHr na vazão máxima da curva.
- O NPSHa segue a definição do Hydraulic Institute: carga estática absoluta + v²/2g − carga da pressão de vapor, com a velocidade do cano de sucção. A parcela v²/2g fica em `npshCargaVelocidadeM`. Com a bomba parada, sobra só a parcela estática.
- Se NPSHa for menor que NPSHr, o fator de cavitação reduz desempenho. Quando NPSHa colapsa para zero, não existe mais piso artificial de desempenho: a bomba não deve sustentar vazão apenas por estar acionada.
- Quando instalada na saída de um tanque, a bomba pode produzir pressão de sucção manométrica negativa; isso é esperado em cenários de sucção e é limitado por NPSH/cavitação.
- Em sucção com líquido disponível, mas NPSHa abaixo do NPSHr e fator de cavitação menor que 100%, a condição passa a indicar `Cavitando`, diferenciando falha física de um aviso preventivo.
- Quando a bomba está acionada mas a sucção não possui líquido disponível, por exemplo com tanque vazio ou bocal de saída descoberto, a condição passa a indicar `Sem líquido suficiente` em vez de reaproveitar uma folga de NPSH antiga. Em shutoff (descarga fechada, vazão 0) a sucção conta como afogada quando, a montante, há fonte ou tanque com líquido através de vaso passante ou componentes sem vazão; uma válvula fechada no caminho isola a sucção (2026-12-03).
- No diagnóstico de saturação do set point, quando há bomba a montante, o ajuste didático dimensiona a bomba. Quando não há bomba, o mesmo botão reduz a **vazão máxima** da fonte (e não a pressão) uma única vez, com folga de 2%, para aproximar a entrada da capacidade física de saída no set point. Antes o botão baixava a pressão, o que não reduzia a entrada: a fonte entrega o teto de vazão sempre que a pressão permite, e com cano ideal quase não há perda no caminho (medido: pressão de 1,5 para 0,45 bar, entrada continuou em 32 m³/h).

### 8.4 `ValvulaLogica`

Representa válvula controlável.

Propriedades principais:

- Abertura desejada.
- Abertura efetiva.
- Cv.
- Perda local K.
- Perfil de característica.
- Tipo de característica.
- Rangeabilidade.
- Tempo de curso.

Perfis:

- Igual porcentagem: equal percentage, curso mais lento.
- Resposta linear: comportamento intermediário.
- Abertura rápida: maior passagem no início e curso mais rápido.
- Personalizado: edição individual.

O controle de nível pode assumir temporariamente o controle da abertura da válvula e restaurar a abertura manual ao ser liberado. Para manter fidelidade física, o PA não redesenha `Cv`, `K`, característica, rangeabilidade nem tempo de curso por conta própria; esses valores representam geometria/projeto da válvula e permanecem locais ao componente. O usuário ainda pode trocar o perfil da válvula enquanto o PA está ativo para comparar a resposta da malha, e essa escolha persiste após liberar o controle.

Com abertura efetiva zero, a válvula retorna área hidráulica e `Cv` nulos. O solver trata esse estado como fronteira fechada ideal, portanto a queda de pressão pode existir estaticamente, mas a vazão estacionária através da válvula e das conexões imediatamente ligadas a ela é zero.

O coeficiente de vazão da válvula é armazenado internamente como `Cv`. A UI pode exibir e editar o mesmo coeficiente como `Cv` ou `Kv`; ao digitar `Kv`, o valor é convertido para `Cv` antes de entrar no modelo hidráulico. Alternar a unidade não altera `Cv`, `K`, abertura, curva característica nem queda de pressão calculada. Exportação, clipboard/snapshots e gráfico de válvula preservam a unidade escolhida, mantendo também a coluna canônica de `Cv` para auditoria.

O diagnóstico de dimensionamento fica em `domain/services/ValveSizingDiagnostics.js`. A razão ΔP/P1 usa a pressão de entrada ABSOLUTA (como o x da IEC 60534-2-1). Ele avalia abertura efetiva, vazão, queda de pressão e perdas ajustáveis (`K` manual e estrangulamento aplicado) para identificar quando uma válvula manual está virando gargalo hidráulico. O painel da válvula exibe um alerta didático quando a abertura está alta e a queda de pressão ainda é relevante, com ação para colocar o perfil em `custom`, aumentar Cv e reduzir K dentro dos limites do simulador. Válvulas sob controle de set point suprimem esse alerta local; nesses casos, saturação real da malha aparece pelo alerta global do tanque. O diagnóstico não implementa ainda verificação de classe pressão-temperatura ou material da válvula.
O ajuste de dimensionamento atua somente na instância selecionada e fica separado do controlador de nível; clicar para ajustar uma válvula não altera outras válvulas da mesma ilha ou de ilhas hidráulicas independentes.

### 8.5 `TanqueLogico`

Representa armazenamento com dinâmica de volume.

Propriedades principais:

- Capacidade máxima.
- Volume atual.
- Altura útil.
- Altura de bocal de entrada.
- Altura de bocal de saída.
- Pressão no fundo.
- Vazão de entrada.
- Vazão de saída.
- Fluido de conteúdo.
- Set point.
- Ganhos PID (`Kp`, `Ki`, `Kd`).
- Ganhos padrão reescalados para erro normalizado (`Kp = 4`, `Ki = 0.6`, `Kd = 0`), permitindo modulação parcial de válvulas em vez de saturação imediata em aberto/fechado. Com `Kd = 0`, o comportamento segue equivalente ao PI anterior.
- O tanque não possui mais parâmetro de perda de entrada própria; quando há entrada pressurizada, entrada e saída usam a mesma pressão de conexão.

Comportamento:

- Volume evolui por balanço: `volume += (Qin - Qout) * dt`.
- Pressão no fundo vem da carga hidrostática (acrescida de $P_{\text{gás}}$ em vasos fechados).
- No solver global padrão, o tanque atua como contorno de pressão nos bocais (aberto: $\rho g h$ e transbordo quando cheio; fechado: $P_{\text{gás}} + \rho g h$ sem transbordo atmosférico). Apenas no solver legado push-based o tanque com entrada pressurizada opera como conexão neutra de pressão.
- O controle de nível atua em válvulas de entrada e saída.
- A matemática de controle e o estado interno vivem em `domain/services/LevelController.js`; o tanque apenas fornece medição/set point e traduz a saída `u` em abertura de válvulas.
- O set point só pode ser ativado se houver válvula diretamente conectada à saída.
- O alerta de saturação compara a vazão de entrada com a capacidade estimada de saída no nível do set point e exige persistência do candidato de saturação antes de recomendar ajuste de bomba ou fonte, evitando ruído em transientes curtos.
- A apresentação do alerta de saturação fica em `TankSaturationAlertPresenter`, usando popup global no topo, botão de ação de dimensionamento e botão `x` para dispensar o aviso atual.
- Entradas simultâneas com fluidos diferentes atualizam a composição armazenada.

## 9. Conexões

As conexões são representadas por `ConnectionModel`.

Propriedades principais:

- `sourceId`.
- `targetId`.
- Endpoint de origem.
- Endpoint de destino.
- Diâmetro.
- Rugosidade.
- Comprimento do cano.
- Perda local.
- Vazão transitória.
- Vazão resolvida.
- Velocidade desejada para dimensionamento.
- Vazão de referência para dimensionamento.
- Comprimento hidráulico = o `comprimentoM` digitado (padrão 0 m), sem usar distância visual para perda de carga; com altura relativa e comprimento > 0, ao menos o desnível.

As referências visuais ficam em registries e renderizadores de infraestrutura, não no domínio.

## 10. Painel de Propriedades

O painel de propriedades é composto por presenters.

Tipos:

- `DefaultPropertiesPresenter`: estado global e unidades, sem edição de fluido global. Inclui controle de velocidade de simulação para alternar o passo do tick em tempo real (1x), acelerado (2x), rápido (5x) e muito rápido (10x).
- `ConnectionPropertiesPresenter`: edição de tubo/conexão.
- `ComponentPropertiesPresenter`: roteia para presenter por tipo.
- `PumpComponentPropertiesPresenter`.
- `ValveComponentPropertiesPresenter`.
- `TankComponentPropertiesPresenter`.
- `BoundaryComponentPropertiesPresenter`.

Características:

- Abas Geral e Avançado.
- Estado de aba e rolagem preservado por contexto.
- Tooltips em propriedades técnicas.
- Inputs convertidos por unidade de exibição.
- Validação com feedback visual.
- Atualização ao vivo por `PropertyLiveUpdater`.
- Acesso ao DOM concentrado em `PropertyDomAdapter`.
- `PropertyLiveUpdater` também atualiza os estados visuais dos alertas em modo escuro, sem alterar as regras físicas dos componentes.

## 11. Sistema de Unidades

O sistema de unidades foi dividido para preservar a arquitetura:

- `domain/units/HydraulicUnits.js` centraliza constantes hidráulicas, conversões físicas e padrões do domínio.
- `presentation/units/DisplayUnits.js` centraliza unidades selecionáveis, símbolos, passos de edição e conversões para exibição.

Unidades internas principais:

- Pressão: bar.
- Vazão: L/s.
- Comprimento: m.
- Volume: L.
- Temperatura: °C.

O painel exibe vazão em `m³/h` por padrão e pode alternar para outras unidades, como L/s, L/min, m³/s, gpm, kPa, mca e psi, sem contaminar o domínio com preferências visuais.

## 12. Monitoramento

O monitoramento é dividido entre:

- `MonitorController`.
- `MonitorSlotHistory`.
- `TankChartAdapter`.
- `PumpChartAdapter`.
- `PipePressureChartAdapter`.
- `ValveChartAdapter`.

Funcionalidades:

- Gráfico de tanque com histórico de volume.
- Gráfico de bomba com curvas e ponto de operação.
- Gráfico de válvula com curva por abertura, incluindo `Cv` efetivo, `Delta P` estimado na vazão atual e `K` equivalente.
- Gráfico de Cano com pressão ao longo da distância.
- Monitor compacto para seleção atual.
- Monitor detalhado redimensionável.
- Até dois gráficos simultâneos para comparação.
- Histórico por slot para evitar perda ao alternar seleção.
- Remoção individual de slots por botão `x`, compactando os gráficos restantes.
- Ajuste de altura do monitor detalhado por arraste da borda superior, em comportamento semelhante a uma janela.
- Seleção de Eixo Y em Tempo Real:
  - Adicionado suporte para alternância dinâmica do eixo Y em gráficos de múltiplos eixos (Bomba e Válvula) usando dropdowns `<select>` injetados dinamicamente no DOM.
  - O eixo selecionado é posicionado à esquerda (`position: 'left'`) com gridlines internas ativas, enquanto o outro eixo visível é movido para a direita (`position: 'right'`) sem gridlines (para evitar poluição visual), e o terceiro é ocultado.
  - O ponto de operação é atualizado em tempo real com o valor correspondente e associado ao `yAxisID` selecionado, garantindo precisão matemática e gráfica.
  - O estado do eixo selecionado é retido por slot no monitor detalhado (`expandedChartYAxisModes`), persistindo inclusive durante atualizações de simulação em tempo real. No modo compacto (barra lateral de propriedades), o dropdown fica oculto para manter a simplicidade visual do painel.


Semântica do gráfico de pressão do Cano:

- O eixo `x` usa o comprimento hidráulico do trecho em unidade de exibição.
- O eixo `y` usa pressão manométrica na unidade de exibição.
- O ponto inicial deve ser `pipeInletPressureBar`, que representa a pressão física na entrada do trecho depois de perdas próprias do componente de origem.
- Para Canos a jusante de válvula, bomba ou trocador, `pipeInletPressureBar` não deve ser recalculado a partir da pressão da saída/dreno quando a vazão do ramo for limitada; ele deve permanecer igual à pressão física entregue pelo componente passante.
- O ponto final deve aplicar somente `pipePressureDropBar`, a soma da perda distribuída do Cano (`pipeDistributedLossBar`) com a perda local própria da conexão (`pipeLocalLossBar`).
- Perdas próprias de componentes passantes a montante, como `deltaPAtualBar` de válvulas, não devem ser somadas de novo no perfil do Cano.
- O painel de propriedades e a exportação tabular devem usar a mesma semântica visual do monitor para `Delta P no Cano`, `Pressão na origem` e `Pressão de chegada`; campos internos como `Perda total` podem continuar expondo perdas acumuladas do ramo quando forem úteis para diagnóstico.
- Registro de comparação GAAP/DWSIM: a discrepância observada em Canos adjacentes a válvulas era causada pela mistura entre área/perdas do componente passante e área/perdas do Cano. O solver agora separa perda própria da origem, perda distribuída do Cano, perda local da conexão e perda de entrada do destino; para comparar com DWSIM como `Straight Tube`, usar `pipePressureDropBar`/`Delta P no Cano`.
- Como a separação de perdas altera a resistência hidráulica efetiva do ramo, a vazão de cenários antigos pode mudar. Antes, parte da perda da válvula/dreno podia ser computada junto com a área/perda do Cano; agora cada parcela entra no balanço em seu lugar físico.

## 13. Internacionalização e Ajuda

O sistema possui suporte a alternância de idioma entre português e inglês via `presentation/i18n/LanguageManager.js`. Os nomes padrão de componentes e os textos de interface são atualizados no DOM sem reinicializar a aplicação.

Pontos atuais:

- O antigo utilitário `I18n.js` foi renomeado para `LanguageManager.js`, deixando a função do arquivo mais explícita.
- O toggle de idioma fica fixo no canto superior direito da janela.
- O toggle de tema claro/escuro é localizado junto com os demais textos de toolbar e reaplica a atualização visual dos gráficos quando muda.
- As fronteiras usam tags técnicas estáveis (`inlet` e `outlet`) internamente, mas os nomes padrão exibidos acompanham o idioma (`Entrada`/`Saída` em português e `inlet`/`outlet` em inglês).
- Textos do tutorial, botões e títulos participam do mesmo fluxo de tradução.
- A seleção `custom`/`personalizado` de fluido é preservada como intenção do usuário, mesmo se os parâmetros forem iguais aos de um preset.
- O helper `?` no cabeçalho abre um popup com comandos básicos de operação do simulador.

## 14. Eventos

O sistema evita strings soltas em boa parte da comunicação usando:

- `EventTypes.js`.
- `EventPayloads.js`.

Eventos relevantes:

- Seleção de componente/conexão.
- Atualização de painel.
- Estado do motor.
- Atualização de fluido.
- Atualização de set point.
- Atualização de componente.
- Conexão criada/removida.

`Observable.subscribe()` retorna uma função de unsubscribe, o que permite limpar listeners quando necessário.

## 15. Testes

O projeto usa o test runner nativo do Node.

Comando:

```powershell
npm.cmd test
```

Arquivos de teste:

- `Testes/validar-calculos.mjs`
- `Testes/topologia-e-solver.test.mjs`
- `Testes/cenarios-aplicacao.test.mjs`
- `Testes/fisica-e-dwsim.test.mjs`
- `Testes/debug-console.test.mjs`
- `Testes/event-tracer.test.mjs`
- `Testes/tick-stepper.test.mjs`
- `Testes/invariant-checker.test.mjs`
- `Testes/hover-inspector.test.mjs`

Coberturas importantes:

- Cálculos hidráulicos.
- Tempo de residência em tanques e tubulações.
- Tempo de curso da válvula.
- Rampa da bomba.
- Perfis de válvula.
- Curvas de bomba e NPSH.
- Resumo de ajuste de pressão do set point.
- Controlador de nível PID como serviço puro, com estado externo ao tanque.
- Topologia sem DOM.
- Solver com fluxo em série.
- Solver com bifurcação.
- Conservação de massa em cadeia passante.
- Rede com 30 componentes e múltiplas saídas.
- Histórico de monitoramento.
- Remoção de slot no monitoramento detalhado.
- Snapshot e aplicação de propriedades clonáveis no clipboard de componentes.
- Snapshot de grupos selecionados, preservando conexões internas ao copiar e colar sistemas inteiros.
- Regras de camadas.
- Domínio sem imports de aplicação, apresentação, infraestrutura visual, DOM, Chart.js ou APIs globais do navegador.
- Aplicação sem imports de apresentação ou infraestrutura visual.
- Importação da apresentação sem DOM global.
- Tags de fronteira `inlet`/`outlet` independentes do idioma.
- Cores visuais de presets e fluidos personalizados.
- Fluido definido por entrada e usado pelo ramo hidráulico.
- Mistura de fluidos por vazão em componentes passantes.
- Mistura persistente no conteúdo de tanques.
- Mistura gradual de cor visual no conteúdo de tanques.
- Preservação do preset `custom`/`personalizado` quando os valores coincidem com um preset.
- Exportação de dados com resumo de altura relativa e sem anexos gráficos.
- Pausa da simulação preservando o último estado hidráulico visível em componentes, conexões e painel de propriedades.
- Pressão atmosférica igual em todos os presets padrão.
- Água escoando mais rápido que óleo leve em ramais equivalentes para tanque.
- Bomba ativa na saída de tanque aumentando vazão sem manter o limite puramente gravitacional do tanque.
- Tanque pressurizado mantendo a mesma pressão entre Cano de entrada e Cano de saída, inclusive quando a entrada chega após bomba no mesmo passo de simulação.
- Válvula totalmente aberta, com `Cv` alto e `K=0`, aplica apenas a perda física equivalente ao `Cv` e se aproxima de tubo equivalente quando o `Cv` é suficientemente alto.
- Válvula comandada por set point com abertura subvisual, exibida como `0.0%`, fecha hidraulicamente e não mantém vazamento residual.
- Controle de nível modula apenas abertura automaticamente; `Cv`, `K`, característica, rangeabilidade e tempo de curso continuam parâmetros de projeto. O perfil pode ser trocado manualmente durante o PA para comparar respostas da malha, e o ajuste didático de dimensionamento altera somente a válvula selecionada quando ela não está sob controle de set point.
- Válvula em malha fechada com tanques e altura relativa ligada não cria nem consome massa; o teste confere inventário total dos tanques e balanço entrada/saída da válvula.
- Malha com tanques, bomba desligada e válvula fechada não mantém fluxo em conexões adjacentes aos atuadores, mesmo quando o solver nodal é escolhido por haver ciclo dirigido.
- Sistemas hidráulicos desconectados são resolvidos por ilha quando alguma malha fechada exige solver nodal; uma malha fechada isolada não altera volumes, vazões ou controle de set point de outra ilha aberta.
- Diagnóstico de malha fechada antes do solver nodal experimental.
- Cálculos hidráulicos defensivos sem `NaN` quando fluido ou geometria ainda não foram resolvidos em estados intermediários.
- Exportação/importação de fluxograma completo.
- Configuracao visual de componentes centralizada em `infrastructure/dom/ComponentVisualConfig.js`, sem manter o antigo `js/Config.js` como fachada solta.

Auditoria dos testes:

- A suíte executada por `npm test` cobre os 9 arquivos de teste listados acima (domínio físico, solver global, plantas completas, validação analítica DWSIM e ferramentas do modo debug).
- A execução atual possui **179 testes passantes (179/179)** focados na física do domínio, termodinâmica de fluidos, equações hidráulicas, equivalência com o modo dinâmico do DWSIM, topologia, balanço de massa do solver e invariantes de execução.
- Não foi encontrado padrão trivial como `assert.ok(true)` ou similar.
- Os testes exercitam resultados observáveis: valores numéricos de pressão, vazão, temperatura, NPSH, conservação de massa e comportamento dinâmico de rede.
- O antigo `test-phase1.mjs` foi removido em 2026-05-27.

## 16. Estado Atual da Refatoração

Marcos concluídos:

- Domínio separado da interface.
- Componentes movidos para arquivos próprios.
- Engine reduzido e com pipeline de tick.
- Solver hidráulico em domínio.
- Topologia indexada por stores.
- Conexão lógica separada da conexão visual.
- Apresentação com presenters dedicados.
- Injeção do engine na apresentação.
- Monólito antigo de propriedades de bomba/válvula removido.
- Fluido global removido do painel padrão; propriedades de fluido ficam por entrada.
- Mistura de fluidos implementada no domínio e propagada pelo solver.
- Estilo visual de fluidos centralizado, com cores por preset, cores personalizadas e mistura gradual no tanque.
- Exportação tabular de dados da rede implementada para comparação externa.
- Monitoramento detalhado com remoção individual de gráficos e redimensionamento por arraste.
- Toggle de idioma movido para controle fixo no canto superior direito.
- Toggle de tema claro/escuro adicionado com persistência local e atualização visual dos gráficos.
- `I18n.js` renomeado para `LanguageManager.js` e imports atualizados.
- Helper de tutorial adicionado ao cabeçalho.
- Seleção múltipla por retângulo azul, `Ctrl+clique`, arraste em grupo, remoção em lote e clipboard de sistemas inteiros.
- Histórico de desfazer por `Ctrl+Z` e refazer por `Ctrl+Y` / `Ctrl+Shift+Z` implementado em controller dedicado, com restauração visual e lógica de componentes, conexões, configuração de altura relativa e seleção.
- Curvas de conexão passaram a considerar a direção das portas após rotação visual dos componentes, mantendo as setas dos tubos coerentes com a entrada/saída.
- Exportação tabular passou a converter cabeçalhos e valores para as mesmas unidades escolhidas pelo usuário no painel de unidades.
- Exportação tabular passou a localizar títulos, cabeçalhos e valores gerados pelo sistema conforme o idioma ativo, preservando nomes, tags e fluidos personalizados definidos pelo usuário.
- `js/Config.js` removido; constantes visuais migradas para `infrastructure/dom/ComponentVisualConfig.js`.
- Dimensionamento de canos passou a expor vazão de dimensionamento manual e captura da vazão atual/alvo, deixando claro que ela não controla a vazão real da rede.
- Modo escuro revisado em profundidade para melhorar contraste de painéis, abas, botões, inputs, alertas, notas da toolbar e monitoramento.
- Aviso de saturação do set point movido do painel do tanque para um popup global no topo, com texto sintetizado, centralização dinâmica no workspace, layout horizontal, botão de dimensionamento preservado e dispensa por `x`.
- Monitoramento detalhado passou a recalcular suas margens laterais quando painéis são recolhidos, aproveitando o espaço horizontal disponível.
- Pausa da simulação passou a congelar leituras hidráulicas em vez de zerar a UI.
- `Tooltips.js` e `PropertyTabs.js` saíram de `utils/` e foram realocados para `presentation/properties`.
- `PortStateManager.js` saiu de `utils/` e foi realocado para `infrastructure/dom`.
- `LanguageManager.js` saiu de `utils/` e foi realocado para `presentation/i18n`.
- `PortPositionCalculator.js` saiu de `domain/services`; a parte de geometria dependente de coordenadas/pixels agora vive em `application/services/ConnectionGeometryCalculator.js`.
- `ConnectionServiceRuntime.js` saiu de `application/services`; o adapter que lê portas visuais agora vive em `infrastructure/rendering/ConnectionServiceRuntimeAdapter.js`.
- Payloads e tipos de eventos de componentes foram movidos para `domain/events`, removendo a dependência invertida do domínio para `application/events`.
- `PerformanceProfiler.js` foi removido por não existir fluxo real de ativação/uso no programa.
- `Units.js` foi dividido entre `domain/units/HydraulicUnits.js` e `presentation/units/DisplayUnits.js`.
- Atalho global de remoção e limpeza visual do canvas saíram de `App.js` e foram movidos para controller/infraestrutura dedicados.
- A fachada legada `PresentationController.js` foi removida; o painel de propriedades e inicializado diretamente por `PropertyPanelController.js`.
- O hook sem uso `setConnectionFlowGetter` foi removido do engine; a vazao exibida passa a vir diretamente do estado hidraulico resolvido.
- `App.js` foi reduzido ao ponto de entrada; a ordem de inicializacao da UI foi movida para `VirtualLabRuntime.js`.
- Testes de arquitetura e comportamento adicionados.
- Testes de arquitetura passaram a impedir regressões em que `domain/` importe camadas externas ou `application/` importe apresentação/infraestrutura visual.
- Verificação final de consistência física adicionou validação numérica estrita, normalização segura de parâmetros de tubulação e proteção contra altura útil inválida em tanques.
- Solver global simultâneo adotado como padrão (2026-10-09), com solver legado sob toggle; tanques aberto/fechado com transbordo; atraso térmico do trocador; indicador de regime permanente.

Pontos ainda observáveis:

- `VirtualLabRuntime.js` agora concentra a montagem do navegador. Isso é intencional: ele é a borda de composição entre engine, controllers e infraestrutura visual.
- Nao ha mais fachada geral de apresentacao. Novas mudanças devem mirar `PropertyPanelController.js` ou controllers especificos.

## 17. Boas Práticas Para Manutenção

Ao adicionar novo componente:

1. Criar classe lógica em `domain/components`.
2. Adicionar definição estável em `presentation/registry`.
3. Adicionar visual em `infrastructure/dom`.
4. Adicionar presenter de propriedades em `presentation/properties/component`.
5. Registrar no `ComponentPropertyPresenterRegistry`.
6. Criar testes de domínio.
7. Garantir que o domínio não importe DOM, Chart ou controllers.

Ao alterar física:

1. Preferir `domain/services`.
2. Criar ou atualizar testes em `Testes/validar-calculos.mjs` ou `Testes/topologia-e-solver.test.mjs`.
3. Validar casos simples antes de redes grandes.
4. Conferir conservação de massa.
5. Conferir unidades internas.

Ao alterar UI:

1. Preferir presenters/controllers em `presentation`.
2. Manter acesso direto ao DOM centralizado em adapters quando possível.
3. Escrever textos de interface em PT-BR com acentuação correta.
4. Evitar duplicar lógica física na interface.
5. Atualizar os arquivos `.md` relevantes sempre que a mudança alterar comportamento, semântica física, fluxo de uso, monitoramento, exportação ou contrato de manutenção.
6. Rodar `npm.cmd test`.

## 18. Relatório Sobre Solver Nodal Para Malhas Fechadas

O solver atual é `push-based`: fontes e tanques iniciam uma emissão de vazão, e a rede propaga essa disponibilidade pelos ramos. Essa abordagem é adequada para cenários educacionais dirigidos, como fonte -> tanque -> bomba -> saída, séries de componentes, bifurcações simples e redes com orientação visual clara. Ela também é mais simples de explicar e depurar.

Para malhas fechadas mais realistas, porém, a física passa a depender de equilíbrio simultâneo. Em uma rede com recirculação, bypass, bombas em paralelo, válvulas em ramos concorrentes ou possibilidade de reversão de fluxo, a vazão não pode ser determinada apenas empurrando fluido a partir das fronteiras. O sistema precisa resolver pressões ou cargas nos nós internos e encontrar vazões que satisfaçam, ao mesmo tempo:

1. Conservação de massa em cada nó.
2. Relação entre vazão e perda de carga em cada ramo.
3. Ganho de carga de bombas.
4. Altura relativa entre nós.
5. Restrições de tanques, fontes, saídas, válvulas e NPSH.

A recomendação é não substituir diretamente o solver atual. O caminho mais seguro é adicionar um solver nodal como segunda implementação, por trás de uma interface comum de solver. O modo `push-based` continuaria sendo o padrão estável para redes abertas e didáticas; o modo nodal começaria experimental, ativado por opção avançada ou por detecção de malha fechada.

Estrutura sugerida:

```text
domain/services/
  HydraulicSolverInterface.js
  HydraulicNetworkAssembler.js
  HydraulicNetworkSolver.js        # push-based atual
  NodalHydraulicSolver.js          # novo solver experimental
```

O `HydraulicNetworkAssembler` ficaria responsável por transformar componentes e conexões em um grafo hidráulico com nós, ramos, condições de contorno e propriedades de fluido. O `NodalHydraulicSolver` poderia usar Newton amortecido ou método iterativo equivalente, reaproveitando o resultado do tick anterior como chute inicial para melhorar estabilidade.

Ordem recomendada de implementação:

1. Criar detector de malhas fechadas e avisar o usuário quando a topologia excede o modelo push-based.
2. Criar o assembler de rede sem trocar o solver existente.
3. Implementar solver nodal mínimo para tubos, fontes e saídas.
4. Adicionar válvulas e perdas locais.
5. Adicionar bombas e curvas de bomba.
6. Adicionar tanques como fronteiras dinâmicas de nível.
7. Integrar NPSH, falta de líquido na sucção e mistura de fluidos.
8. Comparar solver push-based e solver nodal em casos simples onde ambos devem coincidir.

Riscos principais:

- Convergência numérica em redes mal condicionadas.
- Diagnósticos ruins quando o usuário monta uma rede fisicamente impossível.
- Misturar cedo demais os dois modelos e quebrar cenários que hoje funcionam.
- Aumentar a percepção de precisão industrial sem deixar claro que o simulador ainda é didático.

Conclusão: o solver nodal é uma evolução desejável para malhas fechadas, mas deve nascer isolado, testado por cenários pequenos e introduzido como modo experimental. A prioridade imediata é detectar malhas fechadas e evitar erro silencioso.

## 19. Riscos Técnicos e Próximos Passos

Riscos atuais e mitigação:

- Desde 2026-10-09 o solver global simultâneo é o padrão para redes abertas e fechadas. O push-based e o nodal experimental continuam disponíveis apenas pelo toggle "Solver legado", para comparação; a remoção deles fica para quando a migração for considerada encerrada.
- Pendente de um arquivo DWSIM real para validação: conversão dos ganhos do PID importado (o DWSIM normaliza o erro e a saída de forma diferente; hoje os ganhos são copiados 1:1) e conversão da condutância de perda de carga do trocador ($K_r = A\sqrt{2\rho/K}$) para o $K$ local do GAAP.
- Limitações físicas assumidas: trocador sem inércia térmica da parede (só o volume de fluido), vaso fechado isotérmico, sem transporte com atraso (tempo morto) nas tubulações.
- Redes muito complexas, com recirculação real ou malhas mal condicionadas, continuam fora do escopo industrial validado. O aviso de diagnóstico deixa claro quando a planta entrou no modo nodal experimental.
- A UI continua manual; a validação automatizada permanece concentrada na suíte Node principal para evitar dependências pesadas de navegador.
- As unidades permanecem separadas entre `domain/units/HydraulicUnits.js` e `presentation/units/DisplayUnits.js`; os testes de camadas seguem impedindo recriação de `utils/` genérico.

Próximos passos concluídos em 2026-05-27:

- Smoke visual de navegador removido em 2026-05-27 por não agregar confiança proporcional ao custo de dependência.
- Detector/diagnóstico de malhas fechadas exposto na UI antes do solver nodal experimental atuar.
- Documentacao tecnica e de uso consolidada em `docs/Documentaçao-GAAPVL.md`.
- Importação/exportação de fluxogramas completos adicionada por arquivos `.gaap-flow.json`, mantendo a exportação tabular existente para dados de simulação.

## 20. Resumo Executivo

O projeto está em um estado estruturalmente muito melhor que a versão monolítica inicial. A física principal está concentrada no domínio, a aplicação orquestra o tick e a topologia, a apresentação foi dividida em controllers e presenters, e a infraestrutura visual está separada em adaptadores.

O sistema já possui suporte funcional para montagem visual, seleção múltipla por retângulo, clonagem de componentes e sistemas por teclado, desfazer por `Ctrl+Z`, simulação hidráulica, bombas, válvulas, tanques, set point com controle PID, monitoramento, unidades, tooltips, tutorial integrado, internacionalização, modo escuro, mistura de fluidos, cores visuais por fluido, setas de tubos coerentes com componentes rotacionados, popup de saturação do set point, exportação tabular de dados nas unidades selecionadas pelo usuário e testes automatizados. A base trata propriedades de fluido por entrada, composição por conexão e conteúdo misturado em tanques, desde que as fronteiras entre domínio, aplicação, apresentação e infraestrutura continuem sendo respeitadas.


- Registrado em 2026-05-29: comparação GAAP/DWSIM para válvula com perfil de abertura rápida. No caso observado (`Cv=280`, abertura `50%`, rangeabilidade `15`, vazão aproximada `28.47 m³/h`), o DWSIM calculou queda de aproximadamente `2.77 kPa`, coerente com perda quase pura por `Cv_eff = 280 * sqrt(0.5) ~= 198`. Naquele momento o GAAP calculava aproximadamente `4.37 kPa` porque `ValvulaLogica.getParametrosHidraulicos()` somava `perdaLocalK + throttlingLoss + lossFromCv`; portanto o resultado incluía `Cv` efetivo, `K` configurado e perda adicional por estrangulamento. A compatibilidade de comparação direta com DWSIM/IEC 60534 foi endereçada na atualização de 2026-06-08, deixando o estrangulamento como opção avançada desligada por padrão.
- Registrado em 2026-06-08: comparação GAAP/DWSIM revisada com `perdaLocalK=0` nos componentes e válvula DWSIM em `General Service Kv/Cv (IEC 60534)`, opção `CV`, `Cv(max)=280`, abertura `50%`, característica `Quick Opening` e parâmetro `15`. O DWSIM mostra `Actual Flow Coefficient = 170.681`; esse número é coerente como `Kv` visualmente exibido, pois convertido dá `Cv ~= 197.3`, quase `280 * sqrt(0.5) ~= 198.0`. A queda da válvula em torno de `3.03 kPa` fica, portanto, muito próxima de uma leitura de `Cv` puro/IEC para essa abertura. Antes da correção abaixo, a diferença remanescente no GAAP vinha principalmente do modelo hidráulico padrão da válvula, que ainda somava perda de estrangulamento ao termo de `Cv`, e dos perfis de Cano do DWSIM que incluem `Border Inlet [17]` e `Border Exit [25]` em seções de `0.1 m`; logo `K=0` manual não elimina todos os acessórios do perfil hidráulico comparado.
- Resolvido em 2026-06-08: os coeficientes `K` manuais agora nascem zerados em Canos, saída/dreno, trocador de calor e perfis de válvula. A fonte também deixou de aplicar uma perda de entrada implícita antes do primeiro Cano (`connectionBaseLossCoeff=0` para `FonteLogica`), então, quando a fonte não está limitada por `vazaoMaxima`, o perfil inicial passa a partir da pressão de fronteira configurada, descontando apenas atrito distribuído, desnível e perdas explicitamente informadas. Isso corrige o caso em que uma fonte de `50 kPa` podia exibir o primeiro trecho começando perto de `47 kPa` sem o usuário ter configurado um acessório. Se a fonte bater no limite de vazão, a pressão efetiva da rede ainda pode cair porque o modelo trata `vazaoMaxima` como capacidade da fronteira.
- Resolvido em 2026-06-15: a seleção de modo do set point foi removida completamente. O controle de nível do tanque agora expõe e executa somente PID, sem seletor de modo, sem exportação de modo, sem cópia de propriedades antigas e sem referências residuais em testes, documentação ou internacionalização.
- Resolvido em 2026-06-15: comparação GAAP/DWSIM mostrou que o tanque estava aparecendo como queda de pressão entre o Cano de entrada e o Cano de saída. O solver agora trata o tanque pressurizado como conexão neutra: a pressão que chega ao tanque é a pressão usada na saída, enquanto perdas continuam sendo atribuídas aos Canos, válvulas, bombas, trocadores e drenos. Quando o tanque não tem entrada ativa, ele ainda pode fornecer pressão hidrostática como reservatório.
- Resolvido em 2026-06-15: o parâmetro de perda de entrada própria do reservatório foi removido do domínio, painel de propriedades, clipboard, exportação e assinaturas de alerta, porque esse componente não representa mais perda própria de entrada. O `perdaEntradaK` permanece apenas em drenos/saídas, onde ainda modela a perda de entrada da fronteira de descarga.
- Resolvido em 2026-06-15: revisão final de robustez físico-química. As fórmulas centrais foram mantidas nas hipóteses físicas já adotadas pelo simulador: Darcy-Weisbach com fator de Darcy/Swamee-Jain, Reynolds, Bernoulli para perdas locais, `Cv/Kv` equivalente para válvulas, NPSH com pressão absoluta e pressão de vapor, mistura volumétrica/mássica com balanço de energia sensível e trocador por efetividade `1 - exp(-NTU)`. Cálculos hidrostáticos e hidráulica de Cano passaram a tolerar fluido/geometria ausentes em estados intermediários sem gerar `NaN` ou exceção, preservando resultado físico quando os dados estão válidos.
- Resolvido em 2026-06-08: a válvula separa `lossFromCv`, `throttlingLoss` calculado e `appliedThrottlingLoss`. Por padrão, `considerarPerdaEstrangulamento=false`, então a queda segue o caminho `Cv/Kv efetivo + K manual`; na aba avançada o usuário pode habilitar a penalidade adicional de estrangulamento por abertura parcial. A exportação agora mostra `Perda de estrangulamento ativa`, `K físico do Cv efetivo`, `K de estrangulamento aplicado` e `K total efetivo da válvula`, facilitando comparação direta com leituras DWSIM/IEC de `Cv`/`Kv` puro.
- Resolvido em 2026-06-03: o gráfico de pressão do Cano após uma válvula podia mostrar pressão incompatível com a queda registrada no painel da válvula. A causa era misturar a pressão efetiva interna do ramo com a pressão física de saída do componente e, em seguida, contabilizar novamente a perda própria da válvula no perfil do Cano. A semântica foi corrigida para usar `pipeInletPressureBar` e `pipePressureDropBar`, separando a queda própria da válvula da queda real do trecho.
- Resolvido em 2026-06-03: o Cano a jusante de componente passante ainda podia ser ancorado perto da pressão do dreno quando o ramo era limitado pela vazão recebida. A retropropagação de pressão por vazão limitada agora se aplica apenas a origens não passantes; para válvulas, bombas e trocadores, `pipeInletPressureBar` permanece na saída física do componente.
- Resolvido em 2026-06-03: painel/exportação ainda exibiam `state.deltaPBar` interno em `Delta P no Cano`, divergindo dos extremos do gráfico corrigido. A semântica de pressão do Cano foi centralizada em `presentation/monitoring/PipePressureProfile.js` e aplicada também às propriedades e à exportação. No mesmo ajuste, `rebuildComponentHydraulicStateFromConnections()` deixou de usar `||` para escolher pressão de chegada, preservando `0 kPa` como valor válido na saída em vez de cair no valor antes da perda de entrada do dreno.
- Resolvido em 2026-06-03: comparação de Cano GAAP/DWSIM indicou `~6.3 kPa` no GAAP contra `~0.6 kPa` em trecho equivalente no DWSIM porque o solver misturava área/perdas do componente passante com área/perdas do Cano. O cálculo do ramo agora separa perda própria da origem, perda distribuída do Cano, perda local da conexão e perda de entrada do destino; `pipePressureDropBar` passa a representar a queda real do trecho de Cano para monitoramento, propriedades e exportação.
- Resolvido em 2026-06-03: pressão da saída/dreno corrigida no painel. `Pressão final da rede` agora usa o extremo do Cano que chega ao dreno, enquanto `Contrapressão imposta` e `Queda na entrada da saída` mostram a fronteira do dreno e a perda associada ao `perdaEntradaK`.
- Registrado em 2026-06-03: a vazão de cenários comparados antes da separação de perdas pode mudar porque o balanço hidráulico deixou de tratar área/perda de componente passante como perda do Cano. A mudança é física/numérica esperada: a resistência total do ramo é recomposta em parcelas explícitas.
- Resolvido em 2026-06-03: monitoramento de válvula adicionado ao mesmo fluxo de Tanque/Bomba/Cano. O gráfico usa o perfil selecionado da válvula e apresenta curva por abertura com `Cv` efetivo, `Delta P` estimado na vazão atual, `K` equivalente e ponto operacional.
- Resolvido em 2026-06-03: risco de vazamento de memória por listeners de UI. Visuais de componentes registravam `ENGINE.subscribe`, `logica.subscribe`, idioma e unidades sem descarte garantido ao remover componentes ou limpar canvas; além disso, binds do painel de propriedades acumulavam `comp.subscribe` em re-renderizações. O registro visual agora executa funções de limpeza, `createElevationUpdater` aceita gancho de cleanup, e os presenters de bomba/válvula/tanque retornam `unsubscribe` para descarte pelo `ComponentPropertiesPresenter`.


- Resolvido em 2026-06-09: a queda fantasma no Cano `V-01 -> Saída-01` estava no caminho de apresentação do perfil, não na rangeabilidade nem no cálculo de `Cv/Kv` da válvula. O solver mantém a queda própria da válvula calculada pelo modelo hidráulico; para o gráfico do Cano a jusante, o monitor agora ancora o início do trecho na pressão física de saída do componente (`pressaoSaidaAtualBar`) quando há `deltaPAtualBar` de uma válvula/componente passante. A diferença direta `pressaoEntradaAtualBar - deltaPAtualBar` fica apenas como fallback quando a saída física não estiver disponível, evitando descontar visualmente uma perda que já pertence à válvula.
- Resolvido em 2026-06-09: a aba de propriedades da Saída podia mostrar `Pressão final da rede` abaixo do extremo exibido no gráfico do Cano e ainda interpretar a diferença até a contrapressão como `Queda na entrada da saída`. Após a sincronização física dos componentes, o estado das conexões a jusante de válvula/bomba/trocador agora é reconciliado com a pressão física de saída do componente menos a perda real do Cano. A Saída passa a usar esse extremo recomposto e a exibir como queda de entrada apenas `targetLossBar`/`perdaEntradaK`; em cenários com `K=0`, a queda da Saída fica `0` e a pressão final acompanha o último Cano.
- Resolvido em 2026-06-17: implementados modelos termodinâmicos para dependência térmica das propriedades físicas dos fluidos (densidade, viscosidade e pressão de vapor). Água utiliza a equação racional para densidade, equação de Antoine para pressão de vapor e modelo dinâmico para viscosidade; Óleo Leve e Glicol 30% usam equações de Andrade e coeficientes de expansão linear. O clone de fluidos agora preserva e propaga as propriedades de calibração originais de forma consistente. Isso garante que a pressão de vapor aumente exponencialmente com a temperatura, reduzindo com exatidão física o $NPSH_a$ de bombas operando a altas temperaturas (ex: saída do trocador de calor) e detectando corretamente a cavitação.
- Resolvido em 2026-06-17: alinhado teste de regressão em `validar-calculos.mjs` para validar as propriedades termodinamicamente calculadas para a água a 80 °C (densidade aproximada de 971.8 kg/m³ e viscosidade de 0.00035 Pa·s) em vez de asserções estáticas a 25 °C, mantendo 100% de aprovação na suíte de testes (79/79).
- Resolvido em 2026-06-17: corrigida a ausência de indicações de unidades nos eixos Y e legendas dos gráficos dinâmicos de bomba e válvula. Adicionadas as unidades entre parênteses para todas as opções de eixos e nas legendas de curvas (`Carga (bar)`, `Eficiência (%)`, `NPSHr (m)`, `Delta P estimado (bar)`, etc.) no dropdown de seleção e nas curvas. Configurada a exibição simétrica e automática dos títulos dos eixos secundários apenas no modo expandido (`showSecondaryTitles: expanded`), mantendo a interface limpa e compacta quando minimizada e com clareza técnica total quando expandida. O coeficiente adimensional `K equivalente` foi retirado da exibição gráfica e do seletor da válvula, permanecendo em uso interno exclusivo pelo backend/solver.
- Resolvido em 2026-06-17: realizada revisão de código e debloat em `Fluido.js`. Simplificado o mapeamento de propriedades de referência dos presets (`getComponentRefState`) e eliminados condicionais aninhados redundantes em `updateFluidoProperties`. Toda a suíte de 79 testes unitários e de integração mantém 100% de aprovação após as limpezas.
- Resolvido em 2026-06-17: concluído debloat completo da suíte de testes do repositório, com a remoção física de 3 arquivos redundantes/inúteis de testes de mock de interface e compatibilidade visual de DOM (`camadas-compat.test.mjs`, `monitor-slot-history.test.mjs`, `presentation-imports.test.mjs`), diminuindo a suíte para 79 testes essenciais focados exclusivamente no domínio químico-físico e na integridade do solver.
- Resolvido em 2026-09-02: implementado suporte a trocador de calor de duas correntes acopladas (`TrocadorCalorLogico.js`). O componente suporta portas dedicadas (`in1`/`out1` e `in2`/`out2`), desacoplamento hidráulico com cálculo independente de vazão e perda de carga para cada corrente, e cálculo térmico pelo método $\varepsilon$-NTU com balanço de energia sensível acoplado.
- Resolvido em 2026-09-02: detecção automática de modo de escoamento no trocador a partir da topologia de conexões. Conexões entrando por `out2` e saindo por `in2` configuram modo contracorrente, enquanto conexões entrando por `in2` e saindo por `out2` configuram modo paralelo (co-corrente). O motor desabilita a edição da temperatura de serviço quando duas correntes estão ativas e reverte dinamicamente ao modo de utilidade ao desconectar qualquer conexão da Corrente 2.
- Resolvido em 2026-09-02: expansão da suíte de testes de aplicação em `cenarios-aplicacao.test.mjs` com novos cenários para o trocador de calor de duas correntes no `SistemaSimulacao`, validando a independência hidráulica das correntes, a transição de diagnóstico operacional e a superioridade térmica do arranjo em contracorrente ($\varepsilon_{\text{contra}} > \varepsilon_{\text{paralelo}}$).
- Resolvido em 2026-09-02: adicionada a tradução dinâmica das tags padrão do trocador de calor (`translateDefaultComponentTag`) entre `TC-XX` (português) e `HX-XX` (inglês) ao alternar o idioma no `LanguageManager.js`. A suíte de testes conta agora com 85 testes automatizados e 100% de aprovação.
- Resolvido em 2026-09-04: corrigido bug de inversão de portas no solucionador nodal (`NodalHydraulicSolver.js`) para trocadores de calor em contracorrente. A verificação interna invocava `component.isContracorrente()` sem parâmetros, mas a função não existia na classe `TrocadorCalorLogico.js` (que fornecia apenas `getModoEscoamento(engine)`), avaliando falsamente como `false`. Com isso, o ramo interno da Corrente 2 era montado de `in2 -> out2`, gerando nó fonte/dreno incompatível com a tubulação externa conectada em contracorrente (`out2 -> in2`) e travando permanentemente a vazão em 0 L/s em malhas fechadas. Foi implementado o método `isContracorrente(engine)` na classe de domínio e repassado o contexto do solver (`this.context`), restabelecendo a continuidade topológica e a convergência nodal de malhas fechadas com trocador de calor.
- Resolvido em 2026-09-04: corrigido bug na resolução de anéis fechados em série flutuantes (`buildFloatingSeriesLoop` em `NodalHydraulicSolver.js`). O mapa interno de componentes indexava apenas pelo ID do componente (`branch.component.id`), fazendo com que o ramo da Corrente 2 sobrescrevesse o da Corrente 1 em trocadores de calor de duas vias. Adicionalmente, conexões fora da ilha fechada faziam a validação de grau falhar (`inDegree === 1 && outDegree === 1`), e `evaluateSeriesLoopAtFlow` utilizava nós codificados rigidamente como `${id}:in` e `${id}:out`. A resolução foi refatorada para indexar por stream (`${branch.component.id}:${streamId}`), restringir a contagem de adjacências estritamente às conexões da ilha (`island.connectionIds`), e referenciar os nós exatos `internalBranch.fromNodeId` e `internalBranch.toNodeId`, viabilizando circuitos fechados em série isolados e múltiplos loops simultâneos nas duas correntes.
- Resolvido em 2026-09-04: corrigido mascaramento numérico na conservação de massa pass-through (`balancePassThroughMass` em `HydraulicBranchModel.js`). O resíduo de desbalanceamento $\Delta Q$ acumulava a diferença total de entrada e saída global do componente ($|\sum Q_{\text{in}} - \sum Q_{\text{out}}|$), o que permitia que um desvio positivo na Corrente 1 compensasse aritmeticamente um desvio negativo na Corrente 2. A lógica foi atualizada para apurar o resíduo individualmente por corrente ($\max(|Q_{1,\text{in}} - Q_{1,\text{out}}|, |Q_{2,\text{in}} - Q_{2,\text{out}}|)$), assegurando a conservação estrita de massa e desacoplamento dinâmico.
- Resolvido em 2026-09-04: adicionado suporte a escoamento monostream na Corrente 2 com utilidade térmica e incorporada a métrica `vazaoMassa2KgS` no `TrocadorCalorLogico.js`. Anteriormente, se apenas a Corrente 2 estivesse conectada, o cálculo térmico exigia `vazao1 > EPSILON_FLOW` e abortava com calor zero; o modelo agora opera no modo utilidade para qualquer uma das correntes isoladas ($C_{\min} = C_2$ se apenas Corrente 2 ativa). Quando ambas as correntes estão conectadas, a interrupção de fluxo em qualquer uma delas zera imediatamente a taxa de calor ($Q_{\text{térmico}} = 0$). A métrica de vazão mássica da Corrente 2 (`vazaoMassa2KgS`) foi inicializada no construtor, sincronizada nas métricas físicas, limpa em `onSimulationStop` e exportada nas notificações de estado.
- Resolvido em 2026-09-04: expandido o importador de arquivos DWSIM (`DwsimImporter.js`) para suportar equipamentos térmicos. Adicionado o mapeamento dos tipos `HeatExchanger`, `Cooler` e `Heater` para o tipo `heat_exchanger` (`TrocadorCalorLogico`), extraindo coeficiente global de troca $UA$ ($\text{W/K}$), temperatura de serviço/utilidade ($T_{\text{serviço}}$) e coeficiente de perda de carga localizado $K$. Adicionada a tag padrão `TC` para o tipo importado.
- Registrado em 2026-09-04: suíte de testes de aplicação (`Testes/cenarios-aplicacao.test.mjs`) expandida com testes de regressão para malha fechada com bomba na Corrente 2 em contracorrente, operação monostream na Corrente 2 com utilidade e operação simultânea de anéis fechados nas Correntes 1 e 2.
- Resolvido em 2026-09-04: realizada limpeza e otimização da suíte de testes do laboratório (debloat). Foram removidos 6 testes redundantes e mocks visuais de interface (testes de renderização de strings HTML de painel em `validar-calculos.mjs`, testes de histórico de slots de monitoramento e de tradução de tags i18n em `cenarios-aplicacao.test.mjs`, e teste duplicado de função pura de contracorrente em `topologia-e-solver.test.mjs`), consolidando as asserções de domínio físico diretamente nos testes de aplicação. A suíte geral conta agora com 88 testes automatizados essenciais focados estritamente no domínio físico-químico e no solver, com 100% de aprovação (88/88).
- Resolvido em 2026-09-04: varredura e auditoria extensiva de integridade físico-química e correção de comportamentos irreais em todo o backend:
  1. **Trocador de Calor e 2ª Lei da Termodinâmica (`TrocadorCalorLogico.js`):** delimitadas as temperaturas de saída acopladas estritamente no intervalo termodinâmico $[T_{\min,\text{in}}, T_{\max,\text{in}}]$, prevenindo extrapolações em trocadores com $UA$ elevado; implementado o princípio físico de não-cruzamento de correntes em escoamento paralelo (co-corrente), assegurando que correntes em paralelo convirjam assintoticamente para a temperatura de equilíbrio $T_{\text{eq}}$ sem jamais inverterem o fluxo térmico ($T_{1,\text{out}} \ge T_{2,\text{out}}$ se $T_{1,\text{in}} \ge T_{2,\text{in}}$); adicionadas salvaguardas de capacidade térmica mínima ($c_p \ge 1\text{ J/(kg}\cdot\text{K)}$ e $\rho \ge 1\text{ kg/m}^3$) prevenindo divisão por zero em $NTU$.
  2. **Regularização Termodinâmica de Fluidos (`Fluido.js`):** eliminada a singularidade assintótica em $-68{,}12^\circ\text{C}$ na função racional de densidade da água (onde o denominador se anulava), limitando o argumento numérico na faixa segura $[-30^\circ\text{C}, 350^\circ\text{C}]$; imposta cota inferior de densidade líquida ($\rho \ge 100\text{ kg/m}^3$), impedindo colapso de fases líquidas sob temperaturas anômalas; garantido que a temperatura absoluta nunca caia abaixo do zero absoluto ($T_K \ge 1\text{ K}$) nas correlações de Andrade; e preservada a temperatura de referência de calibração padrão ($25^\circ\text{C}$) para fluidos puros quando criados com temperatura de processo diferente, permitindo que a equação de Antoine calcule a pressão de vapor real em altas temperaturas ($P_{\text{vap}} \approx 41{,}5\text{ bar}$ a $250^\circ\text{C}$).
  3. **Isolamento de Pressão e Bloqueio Estático em Válvulas (`ValvulaLogica.js`):** corrigido o acoplamento de pressão em válvula fechada. Quando $x \le 0$, a válvula desacopla a saída e adota a pressão da rede a jusante ($P_{\text{saída}} = P_{\text{jusante}}$), sustentando toda a pressão de montante como queda diferencial estática ($\Delta P = P_{\text{in}} - P_{\text{jusante}}$) e eliminando a transmissão espúria de pressão para tubos a jusante despressurizados.
  4. **Potência Hidráulica e Potência de Eixo (`BombaLogica.js`):** implementados no modelo de domínio os métodos canônicos `getPotenciaHidraulicaKw(flowLps, boostBar)` ($P_{\text{hid}} = \frac{\Delta P \cdot Q}{10}$) e `getPotenciaEixoKw(flowLps, boostBar, efficiency)` ($P_{\text{eixo}} = P_{\text{hid}} / \eta$), integrando cálculos energéticos com rastreamento físico de processo.
  5. **Proteção de NPSH em Ramos (`HydraulicBranchModel.js`):** adicionados fallbacks físicos consistentes para pressão atmosférica, densidade e pressão de vapor intermediárias, evitando que estados em formação propaguem `NaN` para o cálculo de cavitação da bomba.
  6. **Mapeamento Multi-Stream no Importador DWSIM (`DwsimImporter.js`):** implementado o rastreamento dos índices de conexão (`sourceConnIndex`, `targetConnIndex`) durante a busca de conectividade em grafos (BFS) e mapeamento determinístico de correntes de processo para trocadores de calor com duas correntes (`in1`/`in2` e `out1`/`out2`), preenchendo as propriedades dos endpoints de conexão.
  7. **Ampliação da Validação Automatizada (`Testes/validar-calculos.mjs`):** adicionados 5 novos testes de validação cobrindo cumprimento da 2ª Lei no trocador, limites físicos de fluidos e mitigação de singularidades, estanqueidade estática de válvulas, potências de bomba e mapeamento de portas do DWSIM, elevando a suíte para 93 testes com 100% de aprovação (93/93).
- Resolvido em 2026-09-04: corrigido bug de layout e qualidade de vida no monitoramento detalhado (`LayoutController.js` e `css/style.css`). Anteriormente, o contêiner do gráfico (`#chart-wrapper`) residia permanentemente dentro do DOM da barra lateral de propriedades (`#properties .side-panel-content`). Ao colapsar o painel da direita, a classe `.side-panel.collapsed` aplicava `width: 0 !important` e `opacity: 0` ao conteúdo do painel, fazendo com que o gráfico expandido desaparecesse junto com a barra lateral, enquanto fechar a barra esquerda apenas aumentava o gráfico. O ciclo de vida do monitor foi desacoplado: ao maximizar (`openDetailedMonitor`), o elemento `#chart-wrapper` cria um placeholder marcador em `#properties .side-panel-content` e é transferido diretamente para o `.sandbox-container`, herdando `--chart-max-left` e `--chart-max-right` diretamente do contêiner do workspace. Quando a barra de propriedades é colapsada, `--chart-max-right` é recalculado para 16px e o gráfico se expande suavemente até a borda direita, permanecendo 100% visível e interativo mesmo com ambas as barras laterais ocultas. Ao fechar o monitor detalhado (`closeDetailedMonitor`), o contêiner é restaurado no ponto exato do placeholder na barra lateral de propriedades e o placeholder é removido. Adicionado teste automatizado de layout em `Testes/cenarios-aplicacao.test.mjs`, elevando a suíte geral para 94 testes com 100% de aprovação (94/94).
- Resolvido em 2026-09-08: padronização e estruturação do módulo de importação de plantas e expansão do banco de cenários de teste em `Testes/plantas teste/`:
  1. **Persistência Headless (`FlowchartPersistence.js`):** implementada a função `loadWorkspaceIntoEngine(engine, workspace)` e atualizada `restoreFlowchartDocument(engine, payload)` para operar com fallback transparente entre ambientes DOM (interface visual do navegador) e headless (suíte automatizada em Node.js), permitindo instanciar, conectar e simular qualquer fluxograma JSON sem dependência de browser ou elementos visuais.
  2. **Cenários Canônicos Criados (`Testes/plantas teste/`):**
     * `cenario_01_bombeamento_e_controle_nivel.json`: captação, recalque centrífugo, tanque pulmão e controle ativo de nível em malha fechada via válvula modulante de saída.
     * `cenario_02_trocador_contracorrente.json`: trocador de calor em contracorrente com recuperação avançada ($UA = 5000\text{ W/K}$), demonstrando cruzamento térmico estrito ($T_{1,\text{out}} = 66{,}8^\circ\text{C} > T_{2,\text{out}} = 38{,}2^\circ\text{C}$) e efetividade $> 70\%$, em contraste didático com o teto de co-corrente ($\approx 51{,}3\%$).
     * `cenario_03_recirculacao_anel_fechado.json`: anel fechado cíclico com bomba de circulação, válvula de balanceamento e rejeição de calor em trocador de utilidade, resolvido pelo `NodalHydraulicSolver` com conservação uniforme de vazão em todos os ramos ($Q = 26{,}09\text{ L/s}$).
  3. **Validação Automatizada de Plantas (`Testes/cenarios-aplicacao.test.mjs`):** adicionados 5 testes de integração que carregam, inicializam e rodam cada uma das 5 plantas de `Testes/plantas teste/` (`cenario_01`, `cenario_02`, `cenario_03`, `teste planta.json` com 17 conexões e 6 ilhas, e `teste_trocatroca.json` com 15 conexões e convergência no equilíbrio em co-corrente), elevando a suíte geral do laboratório para 99 testes automatizados com 100% de aprovação (99/99).
  4. **Documentação Técnica Completa (`docs/CENARIOS_DE_PLANTAS_TESTE.md`):** criado documento dedicado explicando exaustivamente cada equipamento, conexão, variáveis de contorno, fundamentação física dos valores nominais e pontos de convergência esperados para servir de base e confirmação em momentos de releitura.
- Resolvido em 2026-09-10: implementação de métricas térmicas avançadas e modo Perfil Térmico ($T \times Q$) no trocador de calor (`TrocadorCalorLogico.js`, `HeatExchangerChartAdapter.js`, `MonitorController.js`):
  1. **Diferença Média Logarítmica de Temperatura (LMTD) e Fator $F_T$:** Adicionada a função de domínio `calcularLmtd({ t1In, t1Out, t2In, t2Out, modo })` e sua sincronização nas métricas físicas do trocador (`lmtdC`, `fatorCorrecaoLmtd`), com formulações exatas para contracorrente, paralelo (co-corrente) e utilidade, e proteções numéricas contra desvios assintóticos.
  2. **Diferença Mínima de Temperatura (Pinch Point) e Carga Máxima:** Implementadas as métricas `pinchPointMinDeltaTC` ($\Delta T_{\min} = \min(\Delta T_a, \Delta T_b)$) e `cargaTermicaMaximaW` ($Q_{\max} = C_{\min} \cdot |T_{1,\text{in}} - T_{2,\text{in}}|$), refletindo no painel de propriedades do componente com sincronização contínua via `PropertyLiveUpdater.js`.
  3. **Relação de Dimensionamento $UA = U \cdot A$:** Introduzidos os parâmetros de Área de Troca ($A$, $\text{m}^2$) e Coeficiente Global de Transferência Térmica ($U$, $\text{W/m}^2\cdot\text{K}$), preservando a condutância $UA$ existente e relacionando-as bidirecionalmente ($UA = U \cdot A$, $U = UA / A$) sem redundância de variáveis.
  4. **Modos de Visualização no Monitor (Perfil Espacial e Perfil Térmico $T \times Q$):** Adicionado suporte para alternar o monitor detalhado e compacto entre `Perfil Espacial (T × Comprimento)` e `Perfil Térmico (T × Q)`. No modo Perfil Térmico, o gráfico renderiza curvas térmicas em função da carga $Q$ ($\text{kW}$), com linha indicadora vertical no ponto de operação real ($Q_{\text{real}}$) e marcadores pontuais nas saídas.
- Resolvido em 2026-09-28: atualização e modernização do importador de simulações DWSIM (`DwsimImporter.js`, `ClipboardController.js`):
  1. **Expansão de Equipamentos Térmicos:** adicionado suporte completo para importação de `HeatExchanger`, `ShellAndTubeHeatExchanger`, `PlateHeatExchanger`, `Cooler`, `Heater`, `AirCooler` e `FiredHeater`, mapeando-os adequadamente para `heat_exchanger` com tags visuais funcionais (`TC` para trocadores de processo, `RF` para resfriadores e `AQ` para aquecedores).
  2. **Conversão Térmica de Kelvin para Celsius e Correção de Temperaturas Distintas:** resolução do bug onde correntes com temperaturas diferentes (ex: 25 °C e 80 °C) eram ambas importadas a 25 °C. O importador agora realiza busca profunda (deep search case-insensitive) em nós internos `<temperature>`, `<pressure>`, `<volumetric_flow>` e `<massflow>` dentro de `Phases > Phase > Properties` e `Compounds`. Quando a temperatura difere de 25 °C, o `fluidoEntradaPresetId` é definido como `'custom'`, recalculando densidade, viscosidade e pressão de vapor termicamente corretas.
  3. **Extração de Controle de Nível e Setpoint do Tanque:** resolução do bug em que o setpoint do tanque vinha desativado (`setpointAtivo: false`). O importador agora rastreia controladores PID (`PIDController`, `Controller`) e indicadores (`LevelGauge`) associados ao tanque (tanto diretamente via `ControlledObjectData ID/Name` quanto indiretamente via `SelectedObjectID`), extraindo SetPoint, Kp, Ki, Kd e Active. O valor do setpoint é automaticamente normalizado para percentual (0–100%) em função da altura útil do tanque, ativando `setpointAtivo: true` e renderizando o marcador visual de controle.
  4. **Recuperação de Parâmetros de Dimensionamento Térmico e Variações de Tags:** suporte a variações de nomenclatura DWSIM como `<FlowDir>` (em adição a `<FlowDirection>`), `<OverallCoefficient>` (em adição a `<OverallHTC>`), `<CalculationMode>` e `<ThermalEfficiency>` para efetividade térmica.
  5. **Compatibilidade com Coeficiente de Válvula Cv e Perfil de Tubos:** detecção da unidade `<FlowCoefficient>` da válvula (evitando divisão redundante quando já expressa em Cv) e extração de parâmetros de tubos (`DI`, `Comprimento`, `PipeWallRugosity`) aninhados sob `Profile > Sections`.
  6. **Parser XML com Fallback e Validação Automatizada:** inclusão de um parser leve com fallback em `DwsimImporter.js` para execução de testes em ambientes puros de Node.js sem dependências externas.
  7. **Distribuição Espaçosa e Anti-Colisão no Layout Importado (QoL):** implementação do algoritmo `arrangeDwsimLayout` em `DwsimImporter.js`. Anteriormente, as coordenadas compactas do DWSIM (com ícones de 20–50 px) causavam sobreposição física nos componentes do GAAP (com dimensões de 80–200 px), escondendo válvulas dentro de tanques ou drenos dentro de trocadores. O novo layout:
     - Particiona os componentes em ilhas/circuitos conexos independentes processados de cima para baixo.
     - Calcula níveis topológicos (DAG ranks) de fluxo no sentido esquerda → direita, isolando laços de reciclo/retroalimentação via DFS para garantir aciclicidade.
     - Garante espaçamento confortável entre colunas conectadas (mínimo de 120 px de tubo visível e desobstruído para clique e inspeção).
     - Alinha verticalmente portas de saída inferior de tanque com válvulas subsequentes e correntes paralelas de trocadores de calor.
     - Elimina 100% de colisões e sobreposições, alinhando todas as coordenadas à grade padrão do GAAP (`GRID_SIZE = 40`).
     - Suíte geral ampliada para 108 testes com 100% de aprovação (108/108).



- Resolvido em 2026-10-01: correção da sincronização de slots e gráficos de monitoramento após restauração de snapshot (`Ctrl+Z`, `Ctrl+Y`) e limpeza de tela (`MonitorController.js`, `UndoController.js`, `SimulationEngine.js`):
  1. **Purga Prévia na Seleção de Componentes (`MonitorController.js`):** `rememberMonitorChartComponent` agora invoca `pruneMonitorChartHistory()` antes de verificar a disponibilidade de slots. Isso impede que itens desfeitos/removidos do motor permaneçam ocupando slots fantasmas no histórico e gerando falsos avisos de "Slots ocupados" ao selecionar novos componentes.
  2. **Limpeza Automática de Mensagens de Bloqueio:** em `pruneMonitorChartHistory`, quando qualquer entrada órfã é descartada, `blockedMonitorSelectionLabel` é resetado para vazio, eliminando avisos estáticos desatualizados do cabeçalho do monitor detalhado.
  3. **Método `syncWithEngine()` no Monitor:** introduzida rotina dedicada que purga o histórico de slots, limpa alertas de bloqueio e valida se o equipamento/cano do gráfico compacto ainda existe no motor, voltando a `createEmptyCompactChart` caso tenha sido desfeito. Re-renderiza gráficos compactos e detalhados conforme o modo de exibição ativo.
  4. **Integração com `restoreWorkspaceSnapshot` e `engine.clear()`:** `UndoController.js` agora notifica `engine.monitorController?.syncWithEngine()` ao concluir a restauração do snapshot (`Ctrl+Z`/`Ctrl+Y`), e `SimulationEngine.js` sincroniza o monitor ao limpar a simulação (`clear()`), além de reagir ao evento `conexao_removida`.
  5. **Validação Automatizada (`Testes/cenarios-aplicacao.test.mjs`):** inclusão de teste unitário verificando a sincronização dos slots e do gráfico compacto após desfazimento e remoção de componentes, mantendo a suíte em 108 testes com 100% de aprovação (108/108).

- Resolvido em 2026-10-08: correções físicas pontuais de baixo risco após auditoria de fidelidade física:
  1. **PID sem ciclo limite (`LevelController.js`):** removido o reset da integral quando o erro troca de sinal. Com entrada constante e apenas válvula de saída, a integral é o que sustenta a abertura de equilíbrio, e zerá-la mantinha `T-07` em ciclo permanente (572–622 L, válvula entre 3 % e 38 %). O anti-windup passou a ser por integração condicional: a integral congela enquanto a saída está saturada no sentido do erro. `T-07` agora converge para 570,0 L em cerca de 45 s.
  2. **Bomba (`BombaLogica.js`, `HydraulicBranchModel.js`, `NodalHydraulicSolver.js`, `PumpDwsimJsonExporter.js`):** removida a perda interna `K = 1/η` que os dois solvers descontavam da curva H x Q, que já é carga líquida. A curva passou a preservar a altura manométrica: `getCurvaPressaoBar(Q, drive, ρ)` escala o ΔP por ρ/ρ_ref, com ρ_ref = 997 kg/m³ (novo `DEFAULT_FLUID_DENSITY_KG_M3`). Água a 25 °C não muda; outros fluidos recebem ΔP = ρgH. O exportador DWSIM passa a densidade explicitamente, mantendo a altura constante.
  3. **Correção empírica de Reynolds removida (`HydraulicBranchModel.js`):** o fator `1 + 120/√Re·w` multiplicava todos os K (inclusive o K do Cv da válvula). Não era correlação padrão, só existia no solver push e fazia a queda real da válvula divergir da calculada pelo Cv.
  4. **Bocal do tanque:** o K de saída passou de `1 + 1/Cd²` para `1/Cd²`, porque Cd já inclui a energia cinética do jato.
  5. **Trocador de calor (`TrocadorCalorLogico.js` e presenter):** efetividade sem teto artificial por padrão (ε_max = 1,0, configurável de 0 a 100 %), mantendo Q = UA·F_T·LMTD. Novo sinalizador de risco de ebulição por corrente (`riscoEbulicao1/2`, `temRiscoEbulicao()`), com alerta no painel quando Pv(T_saída) ≥ P_abs.
  6. **Fluido da fonte (`Fluido.js`, `BoundaryComponentPropertiesPresenter.js`):** editar só a temperatura recalcula ρ, μ e Pv, porque o painel deixa de reenviar como explícitos campos que o usuário não editou. Ao reancorar `refTemperatura`, as propriedades não informadas também são reancoradas, e editar só a densidade a 90 °C não deixa μ/Pv presos a 25 °C. Antes, água a 90 °C ficava com Pv = 0,0317 bar e o NPSHa não mudava.
  7. **Chart.js:** versão fixada em `chart.js@4.5.1` (a mesma que o CDN já servia) com SRI (`integrity` + `crossorigin`).
  8. **Otimização sem mudança de comportamento:**
     - Removidos códigos sem chamadores: `getFluxoSaidaFromTank` (4 classes), `getFluxoSaida`, `getPressaoSaidaPortaBar`, `getFluidoSaidaMisturadoPorPorta`, `calcularSaidaTrocadorCalor`, `setDuasCorrentesConectadasOverride`, o evento `PRESSURE_UPDATE`, validadores estáticos nunca usados e ramos inalcançáveis do `InputValidator`, helpers DOM e reexports não consumidos, imports sem uso e ternários com ramos idênticos.
     - Duplicatas idênticas consolidadas: `getGridColors`/`formatAxisTick` no novo `infrastructure/charts/ChartTheme.js`, `formatResidenceTime` em `PropertyValueFormatters`, `clearVisualSelection` exportado por `WorkspaceSelectionController` e `finiteNumber`/`FLOW_EPSILON_LPS` em `PipePressureProfile`.
  9. **Testes:**
     - Removido o teste que só verificava markup do seletor customizado e mesclado o teste duplicado de ajuste de válvula.
     - O teste da função morta do trocador passou a cobrir a classe real, incluindo o resfriamento em modo utilidade.
     - Corrigido o `finally` que restaurava a unidade de temperatura errada.
     - Asserções antigas que eram fotos numéricas foram trocadas por invariantes físicos: teto 1/(1+Cr) em co-corrente, sem cruzamento e balanço de energia fechado.
     - Adicionados 6 testes de regressão (PID sem ciclo limite em planta, integral na troca de sinal e na saturação, altura manométrica da bomba, Q = UA·F_T·LMTD acima de 95 %, risco de ebulição, recálculo de propriedades por temperatura). Todos falham no código anterior.
     - A suíte conta agora com 112 testes, todos aprovados (112/112).
  10. **Limitações conhecidas, deixadas para a avaliação estrutural:**
      - O tanque repassa a pressão de entrada para a saída.
      - O solver push-based não fecha a pressão nos drenos.
      - Uma bomba ligada diretamente a uma válvula fica quase sem vazão no solver push.
      - O solver nodal fica singular com nós de fonte/dreno sem ramos.
      - Não há fluxo reverso nem pressão subatmosférica.
- Resolvido em 2026-10-09: migração estrutural para o solver global e dinâmica física de laboratório real, comparada ao modo dinâmico do DWSIM:
  1. **Solver global simultâneo (`GlobalHydraulicSolver.js`):** Global Gradient Algorithm (Todini–Pilati/EPANET) com Cholesky. As incógnitas são as pressões nos nós e as vazões nos ramos. Ele trata:
     - inércia do fluido nos tubos por Euler implícito, $I = \rho L/A$;
     - conjuntos ativos: ramos sem fluxo reverso, retenção da bomba, teto de vazão das fontes e inventário dos tanques;
     - cavitação com o fator resolvido por regula falsi (Illinois), começando num intervalo estreito em torno do passo anterior; isso derrubou o custo de 12,2 para 3,8 ms/tick na planta de 23 componentes;
     - $NPSH_a = 0$ quando a sucção cai abaixo da pressão de vapor.
     O solver push-based fica sob o toggle **Solver legado** (`modoSolver`, persistido no fluxograma e no histórico de desfazer).
  2. **Tanques (`TanqueLogico.js`):**
     - tipo aberto ou fechado: o aberto impõe apenas $\rho g h$ na saída; o fechado usa colchão de gás por Boyle a partir de `pressaoPreCargaBar`;
     - o excedente com o tanque cheio sai como transbordo (`vazaoTransbordoLps`);
     - a entrada recebe a perda de jato $K = 1$.
     Isso substitui a "conexão neutra" de 2026-06-15, que repassava a pressão de entrada para a saída e não existe num reservatório real (o comportamento antigo segue no solver legado).
  3. **Válvula:** removido o piso de 5% do $C_v$ efetivo; válvula fechada retém a pressão de montante como um manômetro real.
  4. **Trocador de calor:** atraso de 1ª ordem $\tau = V_{\text{interno}}/Q$ na saída de cada corrente. O parâmetro `volumeInternoL` (padrão 2 L) aparece no painel, no clipboard e na exportação. O regime continua exatamente ε-NTU.
  5. **Regime permanente (`SteadyStateMonitor.js`):** indicador na toolbar e colunas na exportação (tempo simulado, regime permanente e instante em que foi atingido). O critério exige que estas taxas fiquem abaixo do limite por 10 s seguidos:
     - $|dQ/dt| \le 10^{-3}$ L/s²;
     - $|dV/dt| \le 10^{-3}$ L/s;
     - $|dT/dt| \le 10^{-3}$ °C/s.
     `SimulationTickPipeline.advance(dt)` executa um passo físico completo.
  6. **Exportação:**
     - corrigido: as colunas "Solver hidráulico", "Tipo de tanque", "Pré-carga do gás" e "Vazão de transbordo do tanque" eram preenchidas nas linhas mas não estavam nas listas de colunas, então não saíam na planilha;
     - adicionada a coluna de volume interno do trocador.
  7. **Validação (`Testes/fisica-e-dwsim.test.mjs`, 13 testes):**
     - equação de $K_v$ do DWSIM, em série e em paralelo;
     - interseção bomba × sistema;
     - nível de Torricelli;
     - inércia $dQ/dt$;
     - válvula fechada;
     - vaso de Boyle;
     - modelo de referência do DWSIM dinâmico (alimentação → $K_v$ → tanque atmosférico → $K_v$; nível e vazão dentro de 1% de 60 a 600 s);
     - atraso térmico ($63{,}2\%$ em $t = \tau$; regime = ε-NTU);
     - detecção de regime (só após o nível estabilizar; volta a transiente com perturbação).
  8. **Plantas de teste reavaliadas** (detalhes em `docs/CENARIOS_DE_PLANTAS_TESTE.md`):
     - `teste planta.json`: com o solver global as plantas mostram o comportamento físico real. Bombas alimentadas por fontes com teto de vazão cavitam (P-01, P-02, P-05). Tanques com descarga subdimensionada transbordam (T-01c, T-06, T-07). O set point de 57% da Ilha 6 é inatingível, pois a válvula totalmente aberta escoa 17,8 L/s contra 27,8 L/s de entrada. O teste de PID passou a usar uma planta programática viável.
     - `teste_trocatroca.json`: as três vazões ficam em 1 L/s, com ε = 45,1 / 34,9 / 37,5%, iguais ao analítico e sem cruzamento térmico.
  9. **Testes:** 125/125 aprovados.
- Resolvido em 2026-10-26: consolidação pós-merge na `main`, refinamento físico de tanques fechados vs. abertos e unificação da suíte de testes:
  1. **Tanque Fechado vs. Tanque Aberto (`TanqueLogico.js`, `HydraulicBranchModel.js`, `TankSaturationAlertPresenter.js`):**
     - Implementados `getPressaoGasParaNivelBar(nivelM, fluid)`, `getPressaoBocalEntradaParaNivelBar(nivelM, fluid, usarAlturaRelativa)` e `getPressaoBocalSaidaParaNivelBar(nivelM, fluid, usarAlturaRelativa)`.
     - O diagnóstico de saturação de set point (`getResumoAjustePressaoSetpoint`) e a pressão sem perda (`getPressaoConexaoSemPerdaBar`) passaram a incluir a pressão do colchão de gás comprimido em tanques fechados (`tipoTanque === 'fechado'`), em vez de assumir sempre tanque atmosférico.
     - Em `HydraulicBranchModel.getTargetBackPressureBar`, ramos que alimentam um tanque fechado passaram a enxergar a contrapressão real do bocal de entrada ($P_{\text{gás}} + \rho g \max(0, h - z_{\text{entrada}})$).
     - O transbordo atmosférico (`vazaoTransbordoLps`) foi restrito exclusivamente a tanques abertos (`tipoTanque !== 'fechado'`); vasos fechados são estanques ($Q_{\text{transbordo}} = 0$) e limitados pela contrapressão de Boyle com *headspace* mínimo de $2\%$ (`VOLUME_GAS_MINIMO_FRACAO = 0.02`).
     - Incluídos `tipoTanque` e `pressaoPreCargaBar` na assinatura de reavaliação do alerta de saturação (`getStableComponentSignature`).
  2. **Reconciliação de Inércia em Componentes Passantes (`GlobalHydraulicSolver.js`):**
     - Adicionado `reconcilePreviousFlows(links)` em `buildNetwork(dt)` para projetar vazões históricas (`previousFlowLps`) não divergência-zero através de equipamentos passantes de volume zero antes do cálculo do termo inercial $I(Q - Q^{\text{ant}})/dt$, eliminando picos espúrios de pressão em nós internos ao partir de snapshots não conservativos.
  3. **Inicialização do Atraso Térmico (`TrocadorCalorLogico.js`):**
     - `temperaturaSaidaAlvoC` e `temperaturaSaida2AlvoC` passam a iniciar como `null` (e retornam a `null` em `onSimulationStop()`), preservando temperaturas pré-configuradas até que o cálculo térmico efetivamente ocorra e garantindo compatibilidade com o verificador de invariantes da 2ª Lei (`InvariantChecker.js`).
  4. **Preservação de Referências na Mistura e Importação DWSIM (`Fluido.js`, `DwsimImporter.js`):**
     - `mixFluidos` preserva as propriedades de referência de calibração (`refTemperatura`, `refDensidade`, `refViscosidadeDinamicaPaS`, `refPressaoVaporBar`), mantendo a precisão de Antoine/Andrade em aquecimentos subsequentes.
     - `DwsimImporter.js` converte pressões absolutas (Pa) do DWSIM para pressões manométricas (bar) nas fontes e drenos e extrai propriedades termofísicas das correntes.
  5. **Suíte de Testes Unificada (`package.json`, `Testes/fisica-e-dwsim.test.mjs`):**
     - `Testes/fisica-e-dwsim.test.mjs` integrado ao comando `npm test` junto aos 8 demais arquivos de teste, adicionando teste específico de vaso fechado hidropneumático e totalizando **179/179 testes aprovados**.
- Resolvido em 2026-11-09: remoção do solver legado.
  1. **Removidos:** `HydraulicNetworkSolver.js` (push-based), `NodalHydraulicSolver.js`, `HydraulicScopedNetworkContext`, o toggle **Solver legado** da toolbar, a configuração `modoSolver` (`MODO_SOLVER_*`, `normalizarModoSolver`, `setModoSolver`), a rampa de partida de conexões criadas com a simulação rodando, os campos `transientFlowLps`, `lastResolvedFlowLps` e `startupRamp*` da conexão e `reconcileConnectionPressureStatesFromComponentDrops`.
  2. **`HydraulicBranchModel.js`** ficou reduzido à ponte usada pelo solver global: `ensureConnectionProperties`, `rebuildComponentHydraulicStateFromConnections` e `componentCanSupplyLiquidToPump`.
  3. **Compatibilidade:** arquivos e históricos de desfazer com `config.modoSolver` abrem no solver global (o campo é ignorado). A linha "Solver hidráulico" saiu da exportação.
  4. **Motivo:** o legado não tinha as correções dos passos de validação contra o DWSIM (transição de bocal, teto de entrada do vaso fechado, colchão de gás implícito e pressão negativa).
- Resolvido em 2026-11-09: auditoria de fórmulas (doc ↔ código ↔ referência), atrito e bomba. Referência: código-fonte do DWSIM (`FlowPackageBaseClass.vb`, `Pump.vb`).
  1. **Atrito (`PipeHydraulics.js`):** a transição 2100–4000 passou a usar Churchill (como o DWSIM), e não mais a interpolação linear, que ficava 28% abaixo em Re = 3000. O laminar vai até 2100. Saiu o piso f ≥ 0,008, que deixava f 35% acima do Colebrook em tubo liso com Re = 1e8; ficou o teto de 0,15. No turbulento, Swamee-Jain × DWSIM nos templates: +0,14%.
  2. **NPSHa (`GlobalHydraulicSolver.js`):** mantida a definição do HI (com v²/2g); a velocidade agora é a do cano de sucção, e não a do bocal fixo de 0,08 m. O DWSIM não soma v²/2g, por isso o placar `validar:dwsim` compara NPSHa − v²/2g. Bomba parada: NPSHa estático e fator de cavitação 1, sem valor velho.
  3. **`BombaLogica.js`:** a eficiência reportada usa a mesma curva do gráfico e do exportador, com piso min(0,18, ηmax). Antes, com ηmax 0,20, a bomba reportava 0,22. O piso do NPSHr na cavitação caiu de 0,05 para 0,02 (o mesmo da curva), então margem positiva não cavita mais.
  4. **Importador DWSIM:** o `<NPSH>` do DWSIM é o NPSH disponível e era lido como NPSHr; além disso, o padrão de 2,5 m nunca entrava (`Math.max(0.05, x) || 2.5`). Os dois foram corrigidos.
  5. **UI:** o botão "Ajustar NPSHr" não aparece mais com a bomba em "Sem bombeamento".
  6. **Docs:** `Equacoes_e_Fisica_GAAP.md` e `BACKEND_PHYSICS_AND_ARCHITECTURE.md` alinhadas ao código: curva H sem o α inexistente, curva de eficiência, cavitação por potência 1,7 (não logística) e NPSHr nominal em Qmax.
  7. **Testes:** 4 testes novos (atrito, NPSHa no cano de sucção e com bomba parada, η ≤ ηmax, NPSHr do importador); `npm test` 217/217; placar 52/81.
- Resolvido em 2026-11-09: auditoria da válvula (`ValvulaLogica.js`, `ValveSizingDiagnostics.js`), com referência no `Valve.vb` do DWSIM e na amostra oficial da IEC 60534-2-1:1998.
  1. **Característica:** linear, √x e igual-% conferem com o DWSIM. A forma da igual-% no código é algebricamente idêntica a R^(x−1); a divergência anotada no passo 3 não era bug. Diferença que fica: no GAAP a válvula veda abaixo de 0,05%, enquanto a igual-% do DWSIM deixa passar Kv/R em 0%.
  2. **Cv → K:** a área se cancela, então o ΔP do Cv não depende do bocal fixo da válvula. O ρ de referência é 999,016 kg/m³ (60 °F), a 0,008% da água a 15 °C da IEC e do DWSIM estacionário (999,1, `P2Liquid`); o DWSIM dinâmico usa 1000 (+0,1% no ΔP). Decisão: manter.
  3. **Diagnóstico de dimensionamento:** a razão ΔP/P1 e a meta de 18% passaram a usar a pressão de entrada absoluta. Antes, com a manométrica cortada em 0, uma linha a 0,1 barg dava 100% e em vácuo a entrada virava 0.
  4. **Docs:** a constante K·Cv²/D⁴ estava errada em `Equacoes_e_Fisica_GAAP.md` (0,001197; o certo é 0,002139); a rangeabilidade padrão é 30 no perfil igual-%, e não 50. Ficou registrado que o GAAP não modela o escoamento engasgado (choked flow); o DWSIM estacionário interrompe o cálculo quando a vazão passa da capacidade engasgada, e o dinâmico não verifica.
  5. **Testes:** 1 teste novo (diagnóstico com P absoluta e em vácuo); `npm test` 218/218.
- Resolvido em 2026-11-09: auditoria do tanque (`TanqueLogico.js`), com referência no `Tank.vb` do DWSIM.
  0. **Bug corrigido (achado pelo agy):** `sincronizarMetricasFisicas` sobrescrevia as pressões dos bocais com a fórmula (Boyle + ρgh). No vaso travado, o solver resolve 100,0/100,23 bar (pressão da rede), mas o tanque reportava 74,65/74,88 bar (Boyle no piso de 2%) ao painel, à exportação e ao perfil do cano. Agora, só no vaso travado (líquido em 98%), vale a pressão nodal resolvida. Fora da trava continua a fórmula com o nível do fim do passo, porque a nodal viria do início do passo e, com a saída no teto do inventário, seria a pressão da rede (revisão do agy).
  1. **Conferido:** nível prismático h = V/Vmax·H (igual ao DWSIM); ρgh nos bocais com max(0, h − z); Boyle isotérmico com piso de gás de 2% (74,65 barg com pré-carga de 0,5 bar); fórmula do transbordo; teto de saída pelo volume acima do bocal.
  2. **Massa:** o inventário é volumétrico, mas a mistura ideal conserva massa. Com entrada de ρ = 800 em conteúdo de ρ = 1000, o erro é ~1e-13, e a mistura do conteúdo é o Euler de um CSTR (0,002% do integrado fino). O DWSIM acumula massa diretamente; no estacionário, o tanque é passante.
  3. **Diferenças anotadas:** o DWSIM usa g = 9,8 no ρgh (o GAAP usa 9,81, diferença de 0,1%), e o tanque dinâmico do DWSIM é sempre aberto (101325 Pa + ρgh).
  4. **Docs:** saída com max(0, h − z); comportamento sem altura relativa (a saída vê ρgh inteiro e a entrada só P_gás); teto de saída pelo volume disponível; o K = 1 da entrada só vale com `considerarPerdasBocais` ligado.
  5. **Testes:** 1 teste novo (massa + CSTR, pega a mutação "mistura ignora o que saiu") e asserções novas no teste do vaso travado (pressão reportada = resolvida; falham no código antigo). `npm test` 219/219; placar 52/81.
  6. **Docs:** as referências a `getTargetBackPressureBar`, do solver legado, viraram `GlobalHydraulicSolver.getTargetBoundaryPressureBar`.
- Resolvido em 2026-11-09: auditoria termodinâmica (`Fluido.js`, `TrocadorCalorLogico.js`), com referência na IAPWS (pacote Python `iapws`: IAPWS-95 e IF97).
  1. **Pvap da água:** o Antoine (B = 1730,63; válido até 100 °C) foi trocado pela equação de saturação da IAPWS-IF97 (região 4), ancorada no Pvap de referência. Antes: +3,1% a 200 °C e +4,4% a 250 °C (cerca de 22 m de NPSHa). Agora o desvio é ≤ 0,01% até o ponto crítico. Coeficientes conferidos contra a IF97 da biblioteca `iapws` (desvio < 1e-14, depois de corrigir o n2 que o agy pegou).
  2. **Conferidos sem mudança:** ρ(T) da água ≤ 0,21% até 250 °C; μ(T) (Vogel, que a doc chamava de "Andrade") ≤ 1,2% até 250 °C; ε-NTU nos 3 modos com Q = UA·F_T·LMTD (erro de 3e-13, inclusive com Cr ≈ 1).
  3. **Limitações documentadas (decisão do usuário):** o cp é constante (água +7,5% a 200 °C e +16% a 250 °C), e o cp(T) fica para o passo 9. (Resolvido no passo 9g, 2026-11-11: cp(T) da água pela IAPWS-IF97.) As misturas ponderam ln μ e Pvap pela fração volumétrica, o que é uma aproximação: o comentário dizia "Lei de Raoult", que usa fração molar.
  4. **Testes:** 1 teste novo (ρ, μ e Pvap da água × IAPWS de 5 a 250 °C; falha no código antigo).
- Resolvido em 2026-11-09: auditoria do PID (`LevelController.js`) e do solver (`GlobalHydraulicSolver.js`, `SteadyStateMonitor.js`). Com isso o passo 8 (auditoria de fórmulas) está completo.
  0. **Bug corrigido (achado pelo agy e reproduzido):** sem zona morta (tanque com válvula só de um lado), `errorAbs <= deadband` com deadband 0 entrava em repouso quando o erro era exatamente 0. Isso zerava a integral que sustentava a abertura (ex.: u = −0,12) e fechava a válvula na hora. Agora o repouso exige deadband > 0. 1 teste novo, que falha no código antigo; `npm test` 221/221.
  0b. **Doc falsa corrigida:** `reconcilePreviousFlows` não pondera por 1/(I + 1e-6); ele reescala proporcionalmente o lado que excede min(ΣQin, ΣQout) e zera os dois lados com o equipamento fechado. Também corrigidos: erro do PID como fração do volume (SP/100 − V/Vmax), a resistência de 1e-6 só nos ramos bocal↔gás do vaso fechado, c_cav só na parte positiva da curva e a lista completa de diagnósticos.
  1. **PID:** a forma discreta (integral retangular, derivada regressiva) e o anti-windup conferem. As docs passaram a descrever a faixa dividida (u > 0 abre a entrada, u < 0 a saída; bombas em 100%), a zona morta com histerese (0,25%/0,75%, que zera a integral e fecha as válvulas) e o chute derivativo da derivada sobre o erro (não aparece com o Kd = 0 padrão). A comparação com o PID do DWSIM continua adiada.
  2. **Solver:** conferidos Cholesky com Gauss como reserva, tolerâncias do regime permanente (1e-3 por 10 s) e conjuntos ativos. Fato que a doc deixava ambíguo: todos os ramos, canos inclusive, são unidirecionais (exceto os internos do vaso fechado), e a válvula do DWSIM dinâmico também zera o fluxo reverso (`Valve.vb`). As regularizações numéricas (1e-6 bar por L/s no tanque, 1e3 na retenção da bomba) e os avisos do solver foram documentados. As seções da doc foram renumeradas para 7.1 a 7.3, e o rodapé "arquitetura híbrida" (do solver legado) foi trocado.
- Resolvido em 2026-11-11 (passo 9, didática/UI): "Limpar Área" deixava a UI desatualizada.
  1. **Bug:** `SistemaSimulacao.clear()` zerava `isRunning`, `elapsedTime` e o `SteadyStateMonitor`, mas não emitia evento. Com a simulação rodando, o botão continuava em "Pausar" e o indicador de regime permanente seguia mostrando o estado da planta apagada. Abrir arquivo (`FlowchartPersistence`) e desfazer (`UndoController`) já chamavam `stop()` antes, mas, sem o `PANEL_UPDATE`, o indicador também ficava visível até o próximo tick.
  2. **Correção:** `clear()` emite `MOTOR_STATE(false)` quando estava rodando e sempre `PANEL_UPDATE(0)`; com `elapsedTime = 0`, a toolbar esconde o indicador.
  3. **Testes:** 1 teste novo em `cenarios-aplicacao` (falha no código antigo); `npm test` 222/222.
- Resolvido em 2026-11-11 (passo 9): unidade do coeficiente da válvula importada do DWSIM (`DwsimImporter.js`, `valveParameters`).
  1. **Bug:** o importador convertia certo o número (`<FlowCoefficient>` Kv → Cv interno), mas gravava sempre `unidadeCoeficienteVazao: 'cv'`. Uma válvula com Kv 190,3 no DWSIM aparecia no painel como Cv 220,0, e o aluno não reconhecia o valor que tinha digitado.
  2. **Correção:** a unidade de exibição segue o arquivo (`'kv'` quando o DWSIM está em Kv; `'cv'` com `Cv` ou enum 1). O `cv` interno continua em Cv, então a física não muda; os 2 templates estão em Cv e o placar segue 52/81.
  2b. **Padrões do DWSIM conferidos no `Valve.vb`** (branch `windows`): sem `<FlowCoefficient>` a unidade é Kv (linha 126; enum Kv = 0, Cv = 1), como o importador já assumia. Dois padrões divergiam e foram alinhados (só valem quando a tag falta no arquivo; o DWSIM grava as duas): `EnableOpeningKvRelationship` = False (linha 116; antes o importador assumia true) e `CharacteristicParameter` = 50 (linha 118; antes a rangeabilidade caía em 30).
  3. **Testes:** asserções novas em `importador-dwsim` (unidade do arquivo, Kv mostrado = Kv do DWSIM e os 2 padrões; cada uma pega a sua mutação); falham no código antigo. `npm test` 222/222.
- Resolvido em 2026-11-11 (passo 9): o preset da fonte travava ρ/μ/Pv (`BoundaryComponentPropertiesPresenter.js`, `Fluido.js`).
  1. **Bug (reproduzido):** o painel decide se ρ/μ/Pv foram editados comparando `value` com `defaultValue`, mas os campos nunca eram ressincronizados depois de aplicar (o painel só é redesenhado na troca de seleção). Escolher o preset Óleo leve e depois mudar só a temperatura para 80 °C deixava ρ, μ e Pv nos valores de 25 °C (860 / 0,035 / 0,003); o certo é 819,3 / 0,0052 / 0,035. Sem preset, o domínio recalculava, mas o campo ρ continuava mostrando 997.
  2. **Achados do agy, todos com a mesma causa (o texto arredondado da tela voltava ao domínio):** temperatura e Patm iam sempre (em K, 25 °C exibido como 298,1 voltava 24,95 °C; Patm 1,01325 virava 1,013); o preset passava pelos campos formatados; o swatch de cor reenviava ρ/μ/Pv arredondados e os reancorava; após edição manual os swatches seguiam ocultos.
  3. **Correção:** só os campos editados vão ao domínio; o preset aplica os valores exatos de `FLUID_PRESETS`; swatch e "Personalizado" mudam só a cor. Um ponto único (`applySourceFluid`) grava, atualiza seletor e swatches e ressincroniza os campos (`value` e `defaultValue`). ρ é exibido com 2 casas (step "any") e μ com 4 algarismos significativos. O nome do fluido no HTML passou a usar `escapeHtml`.
  4. **Domínio (regressão pega pelo agy na 2ª rodada):** como a temperatura deixou de ir junto, ρ digitado a 80 °C virava referência de 25 °C, e a edição seguinte de cp mudava ρ sozinho (950 → 926). `updateFluidoProperties` agora reancora na temperatura atual do fluido quando o pedido não traz temperatura.
  5. **Testes:** 1 teste novo em `cenarios-aplicacao` (preset + temperatura, swatch, ρ digitado a 80 °C, preset e cp em kelvin); cada parte pega a sua mutação. `npm test` 223/223.
  6. **Fica anotado (anterior a esta mudança):** `fluidoEntradaPresetId` nasce 'agua' e impede a inferência do preset em fonte com fluido alterado sem o campo; `clearInputError` apaga o `title` (tooltip) dos campos; um campo numérico inválido bloqueia a aplicação do nome; `translateFluidName` usa o dicionário inteiro da UI (um fluido chamado "Fonte" vira "Source" em EN).
- Resolvido em 2026-11-11 (passo 9): limiar de "aberta" da válvula importada (`DwsimImporter.js`, `ValvulaLogica.js`).
  1. **Bug:** o importador marcava `aberta: grauAbertura > 0.5` (0,5%), mas o domínio veda só abaixo de 0,05% (`LIMIAR_FECHAMENTO_PERCENTUAL`) e deriva `aberta` de abertura > 0. Uma válvula importada a 0,3% aparecia fechada no estado e na exportação enquanto já deixava passar vazão; abaixo de 0,05% o importador também não zerava a abertura como `setAbertura` faz. O solver não lê `aberta`, então a hidráulica não mudava.
  2. **Correção:** `normalizarAberturaPercentual` passou a ser exportada pela `ValvulaLogica` e é usada pelo importador; `aberta` = abertura normalizada > 0, a mesma regra do domínio.
  3. **Testes:** asserções novas em `importador-dwsim` (0,3% aberta; 0,03% vedada e zerada); cada mudança pega a sua mutação. `npm test` 223/223; placar 52/81.
- Resolvido em 2026-11-11 (passo 9): fonte e dreno aceitam pressão manométrica negativa (vácuo) no painel (`InputValidator.js`, `BoundaryComponentPropertiesPresenter.js`).
  1. **Antes:** o painel recusava qualquer pressão < 0 (`validatePressure` com mínimo 0 e `min="0"` no HTML), embora o solver e o importador já trabalhem com vácuo (dreno a −0,62 barg e fontes a −0,51 barg nos templates do DWSIM). Uma planta importada não podia ser editada de volta para o mesmo valor.
  2. **Agora:** `InputValidator.validateGaugePressure` aceita de −Patm (zero absoluto) até o máximo. A fonte usa a Patm do próprio fluido de entrada; o dreno usa a Patm padrão (1,01325 bar). Os tooltips PT/EN dizem que a pressão é manométrica e que negativo é vácuo. `validatePressure` (sem negativos) segue nos campos que não são manométricos de fronteira.
  2b. **i18n (achado do agy):** 'Contrapressão da saída' e 'Perda de entrada da saída' entraram no `LEGACY_PT_TO_EN`; antes a mensagem de erro em inglês saía misturada ("Contrapressão da saída cannot be less than…"). Os rótulos do painel do dreno ('Contrapressão imposta', 'Pressão final da rede', etc.) continuam sem tradução literal (anterior a esta mudança).
  3. **Fora do escopo, anotado:** a pré-carga do tanque fechado continua ≥ 0; baixar a Patm do fluido da fonte com o painel aberto não reavalia uma pressão da fonte já gravada (o mínimo só é aplicado na próxima edição); a mensagem de erro do validador mostra o limite em bar mesmo com a UI em kPa (já era assim para o máximo); com fonte em vácuo, a sugestão didática de reduzir a pressão da fonte no set point (`TanqueLogico._criarAjustesPressaoFontes`) fica desligada, porque corta a pressão em 0.
  4. **Testes:** 1 teste novo em `cenarios-aplicacao` (validador, dreno a −62 kPa e fonte a −51 kPa pelo painel; falha no código antigo e com a mutação do dreno). `npm test` 224/224.
- Resolvido em 2026-11-11 (passo 9): geometria do cano com Altura Relativa só pelo desnível, e acessórios e elevação dos canos no importador DWSIM (`ConnectionGeometryCalculator.js`, `DwsimImporter.js`, `DwsimImportController.js`).
  1. **Altura Relativa (decisão do usuário):** o comprimento reto passou de `max(0,35, √(dx² + dy²)/80)` para `max(1 m, |dy|/80)`. O eixo X é só organização visual, como a posição no fluxograma do DWSIM; afastar componentes na horizontal não muda mais o atrito. O desnível (`headGainM = dy/80`) não mudou. **Plantas salvas com Altura Relativa ligada passam a ter menos atrito ao reabrir** (decisão: aceitar como correção de modelo, sem compensar o dx antigo). Testes de Bernoulli/Torricelli (`fisica-e-dwsim`) passaram a esperar `max(1, |Δz|)`; em `topologia-e-solver`, o limiar empírico "bomba ≥ 1,5× a vazão direta" virou 1,25× com Altura Relativa (o cano direto ficou com 1,75 m e já escoa ~33 L/s; a bomba de qMax 45 satura em ~43 L/s).
  2. **Acessórios (antes ignorados):** seguem o `Kfit` do `Pipe.vb` pelo índice entre colchetes do `TipoSegmento`. Os de L/D (0–13, 22, 28) viram comprimento equivalente (L/D)·DI; os de K (14–21, 23–26) somam-se a `perdaLocalK` na velocidade do cano, K·(D_ref/D_acessório)⁴. A `Quantidade` multiplica tudo (laço `For iq = 1 To Quantidade`). O ΔP fixo `[27]` (valor guardado no DI, na unidade do fluxograma) e índices desconhecidos seguem como ignorados.
  3. **Elevação (decisão do usuário: só avisar):** o GAAP só tem desnível pela posição vertical com Altura Relativa, e as posições importadas vêm do desenho do DWSIM. Ligar a Altura Relativa depois da importação criaria desníveis falsos (80 px = 1 m de layout). O importador soma `<Elevacao>` × `Quantidade` (só tubo reto; o DWSIM zera a do acessório) em `stats.ignoredElevations`, e o alerta da importação diz o cano, o desnível, a ordem de grandeza de ρgΔz e que é preciso reposicionar antes de ligar a Altura Relativa. **Pendência:** posicionar os componentes pelo Δz (opção 3, adiada por causa do snap da grade, das alturas de bocal dos tanques e das malhas fechadas).
  3b. **Revisão independente** (subagente; o agy estava sem cota): tabela `Kfit` conferida índice a índice (o índice 0 vale 14 no código do DWSIM, embora o comentário diga 30); a `Quantidade` engloba os acessórios; o ramo K usa a velocidade na DI do próprio acessório, então a conversão (D_ref/D_a)⁴ está certa; sinal da elevação conferido em `FlowPackageBaseClass.vb:67` (`dPh = ρ·9,8·Δz` soma na queda, então Elevacao > 0 é subida). **Corrigido:** o diâmetro de referência podia vir de um acessório L/D mais "longo" que o tubo reto (válvula globo de 2" num cano de 4"); agora vem do tubo reto mais longo, e o L/D só define a referência em cano sem tubo reto. **Limitação anotada:** cano só com acessórios K ganha o 1 m esquemático de atrito que toda conexão do GAAP tem. Typo "ignorados(s)" corrigido.
  3c. **Revisão do agy (Flash):** sem bugs de física. Aplicados: parâmetros padrão no texto do aviso (sem `headBar` o alerta não lança `TypeError`); limiar empírico 1,25× → 1,20× (razão medida 43,47/32,86 = 1,32); teste do aviso em inglês. Para trocar o idioma no teste, o erro de um `PropertyPanelController` deixado inscrito por um teste anterior (DOM falso já removido) é tolerado, e o idioma volta a PT no `finally`; sem isso, o idioma ficava preso em EN e derrubava os testes de exportação. Não aplicado (cosmético): "Cano P1, P2" no singular para trechos em série, que viram um só cano no GAAP.
  4. **Docs:** comprimento com Altura Relativa em `BACKEND_PHYSICS_AND_ARCHITECTURE.md` e `Equacoes_e_Fisica_GAAP.md`; tradução de acessórios e aviso de elevação no §6.4; a contrapressão do dreno importado não é mais `max(0, …)` (vácuo é negativo).
  5. **Testes:** geometria (só dy; mover em X não muda), acessórios L/D e K (escala de diâmetro, `Quantidade`, cano só com K, índice desconhecido) e elevação (soma × `Quantidade`, acessório ignorado, texto do aviso); cada regra pega a sua mutação. `npm test` 226/226; os 2 templates têm elevação 0 e só cano reto, placar 52/81.
- Resolvido em 2026-11-11 (passo 9g): cp(T) da água e balanço de energia por entalpia (`Fluido.js`, `TrocadorCalorLogico.js`, `HeatExchangerChartAdapter.js`).
  1. **cp(T):** polinômio de grau 7 (`WATER_CP_POLY`) ajustado à IAPWS-IF97 (pacote Python `iapws`, líquido) de 0 a 250 °C, com erro máximo de 0,054%, ancorado no cp de referência: cp(T) = cp_ref·F(T)/F(T_ref). O campo novo `refCalorEspecificoJkgK` segue as mesmas regras de ρ/μ/Pv (valor digitado vale na temperatura em que foi informado; arquivos antigos usam o cp gravado como referência). Decisão do usuário: só a água tem cp(T); óleo, glicol e personalizados seguem constantes, porque o projeto não tem referência validável para eles (no 9h os presets serão reavaliados para fluidos mais usados em processos, para todas as propriedades).
  2. **Entalpia:** `calculateSensibleEnthalpyJkg` (primitiva analítica do polinômio) e `calculateMeanSpecificHeat` (Δh/ΔT). Misturas: média mássica dos componentes.
  3. **Mistura (`mixFluidos`):** T_mix por Newton em Σm·h(T_mix) = Σm·h(Tᵢ), com conservação exata da entalpia. Água 1:1 em massa a 20 e 200 °C: 111,529 °C, contra 111,528 °C da integral do cp da IAPWS. Com cp constante dava 110,0 °C; Σm·cp(T)·T sem entalpia daria 113,2 °C. (O h tabelado da IAPWS a pressões diferentes daria 111,62 °C, porque inclui o trabalho v·ΔP; a referência certa para calor sensível é a integral do cp.)
  4. **Trocador:** o cp de cada corrente é o médio na faixa percorrida, iterado a partir do cp na entrada (ponto fixo, tolerância relativa 1e-9, até 20 passadas); na convergência Q = m·Δh nas duas correntes. Água 25 × 200 °C em contracorrente (1 kg/s cada, UA 5000 W/K): Q −0,19% da integração com cp local da IAPWS (cp constante: −1,24%; cp só na entrada: +0,64%). O gráfico do trocador usa o mesmo cp médio. O painel da fonte mostra o cp com 1 casa (step "any").
  5. **Placar 52 → 51/81 (verificado no XML do template):** a T de saída quente do HX-1 foi de −0,48 para −0,50 °C do DWSIM, no limite da tolerância. O template usa o `RaoultPropertyPackage`, cuja entalpia é inconsistente com o cp que o próprio DWSIM informa: ele grava cp = 4,203 kJ/(kg·K) a 80 °C e 4,195 a 52 °C, mas o Δh da corrente quente (−2208,748 → −2328,497 kJ/kg, 0,237483 kg/s) implica 4,270 (+1,9%); no lado frio, 4,169 (−0,3%). O importador já preserva o cp gravado pelo DWSIM em cada corrente como referência (4193,2 a 25 °C; 4203,0 a 80 °C). A maior parte do desvio do HX-1 vem da vazão da corrente 2, 1,3% abaixo do DWSIM (hidráulica, anterior a esta mudança).
  5b. **Revisão do agy (Flash):** conservação conferida na mistura, no tanque CSTR e no trocador; sem bugs de física. **Corrigido:** com a corrente 1 ausente (`fluido1 = null`), o cp inicial era `undefined` e o critério de parada nunca era satisfeito (NaN), então a iteração esgotava as 20 passadas (21 cálculos em vez de 1, mesmo resultado). Agora o cp inicial cai no padrão numérico. Testes novos a partir das lacunas que ele apontou: bordas de 0 e 250 °C (cp na borda, entalpia sem degrau), cp digitado reancorado na temperatura da edição, mistura água + glicol conservando entalpia e corrente ausente sem esgotar a iteração. Não aplicado (opinião dele): pré-calcular os pesos de massa fora do Newton, porque o custo medido é desprezível.
  6. **Testes:** 1 teste novo em `fisica-e-dwsim` (cp × tabela IAPWS de 5 a 250 °C, dh/dT = cp, óleo constante, mistura 20 + 200 °C e conservação de entalpia, trocador 25 × 200 °C contra a referência integrada e Q = m·Δh nas duas correntes). Mutações "mistura sem Newton" e "trocador sem iteração" derrubam o teste. Testes que fixavam cp = 4182 passaram a usar o cp médio da faixa (`cenarios-aplicacao`, `fisica-e-dwsim`) ou um fluido personalizado de cp constante (`validar-calculos`, para manter NTU = 1 exato). `npm test` 228/228.
- Resolvido em 2026-11-11 (passo 9): tanque aberto por padrão e PSV ideal no vaso fechado (`TanqueLogico.js`, `GlobalHydraulicSolver.js`, `TankComponentPropertiesPresenter.js`).
  1. **Contexto (verificado no git):** antes do PR #25 o tanque era "passante" e o volume era cortado na capacidade, com o excedente sumindo. A Claudião (`290ad28`) criou aberto/fechado (Boyle), com piso de gás de 0,01%; o "fix bomba" do Breno (`148a3fb`) subiu o piso para 2%; o passo 5c (`8067a5f`) criou a trava de 98% (teto de entrada) para não perder massa, mas na trava o vaso passava a ver a pressão da rede (100 bar com uma fonte de 100 bar).
  2. **Decisões do usuário:** o padrão volta a ser **aberto** (revoga o 5a); o tipo de tanque e a pré-carga vão para a aba **Avançado**, com o campo novo **pressão de alívio (PSV)**. O modo padrão "ideal" (balanços de massa, pressão e temperatura; tubulação como artifício visual) fica para depois da refatoração, numa branch nova.
  3. **PSV ideal:** `pressaoAlivioBar` (padrão 10 barg; `null` = sem PSV). No set, o volume para em V_set (Boyle) e o excedente vira `vazaoAlivioLps`, contabilizado (a massa fecha). No solver, o nó de gás fica preso no set (estado ativo `updateReliefValves`, como o teto da fonte) e solta quando o alívio ficaria negativo. A trava de 98% fica como reserva sem PSV. Verificado no DWSIM: a PSV é o equipamento `ReliefValve.vb`, só no modo dinâmico (o `Calculate` do estacionário é vazio), com abertura proporcional entre o set e a abertura total e vazão de orifício `W = A·Kd·Kv·√(2ΔPρ)`; a versão do GAAP é a idealização de capacidade infinita, embutida no tanque para não acrescentar um equipamento.
  4. **Persistência e importação:** `pressaoAlivioBar` é salvo; arquivos sem o campo abrem sem PSV (comportamento anterior). O importador DWSIM grava fechado e sem PSV (o tanque do DWSIM não tem PSV), então o placar não muda (51/81).
  5. **UI, exportação e i18n:** grupo da PSV (checkbox e set) e vazão de alívio só aparecem no vaso fechado; colunas "Pressão de alívio da PSV (bar)" e "Vazão de alívio do tanque (L/s)" na exportação; tooltips e rótulos PT/EN.
  5b. **Revisão do agy (Flash), 3 achados, todos aplicados:** (a) o checkbox e o set da PSV estavam no mesmo `prop-group`, e o associador automático de rótulos (`LanguageManager`, liga ao 1º input do grupo) ligava "Pressão de alívio" ao checkbox; agora são grupos separados; (b) com set ≤ pré-carga, V_set = 0, mas o Boyle em V = 0 dava a pré-carga (> set), e o gás reportado não batia com o nó fixo do solver; agora o set efetivo é max(set, pré-carga) e a UI exige set ≥ pré-carga (o GAAP não modela o inventário de gás); (c) trocar para aberto com a simulação pausada deixava a vazão de alívio antiga no painel e na exportação; agora é zerada.
  6. **Testes:** PSV no solver (enche até V_set, gás e bocal no set, alivia toda a entrada, massa fecha, PSV fecha quando a alimentação cai e a saída abre; a mutação "solver sem PSV" é pega pela pressão no bocal) e UI (campos na aba Avançado, visibilidade por tipo). Os testes da trava e do colchão passaram a declarar `tipoTanque = 'fechado'` (e `pressaoAlivioBar = null` onde exercitam a trava). `npm test` 230/230 (com as asserções novas de set baixo e de rótulos).
- Resolvido em 2026-11-12 (passo 9): bomba sem curvas. O importador lia o `CurveFlow` (0 fora do modo Curves, `Pump.vb`) como vazão máxima e a bomba virava 0,1 L/s. Novo modo `modoCurva = 'dpFixo'` em `BombaLogica` (ΔP e η constantes, sem fim de curva, sem aviso), importado dos modos Delta P / Pressão de saída / Potência do DWSIM, com seletor "Tipo de curva" na aba Avançado, coluna no export e persistência (`modoCurva` no snapshot; arquivo antigo abre em `curva`). Seções 2.3 de Equacoes_e_Fisica_GAAP e 8.3 daqui.
- Resolvido em 2026-11-11: a 1ª tabela do `npm run validar:dwsim` quebrava linha no terminal (~200 colunas). As linhas ❓ da bomba levavam a explicação inteira na coluna Erro, e o `console.table` somava índice e aspas. Agora a coluna mostra um rótulo curto (a explicação fica no aviso "⚠" acima da tabela) e uma impressora própria (`imprimirTabela`) alinha os emojis como 2 colunas: 138 e 106 colunas. Placar inalterado.
- Resolvido em 2026-11-23: dreno monitor (`GlobalHydraulicSolver.js`, `DrenoLogico.js`, painel do dreno). Sintoma: com a vazão no teto da fonte e o dreno em 0, a fonte soltava a pressão e todos os pontos da planta ficavam perto de 0 (fonte de 1,5 barg → válvula aberta → dreno em 0 mostrava 0,053 barg na fonte).
  1. **Regra:** num grupo com exatamente 1 fonte, 1 dreno e nenhuma outra fronteira de pressão (tanque, vaso fechado), quando o teto da fonte está ativo (a rede com o dreno fixo puxaria mais que `vazaoMaxima`), a fonte mantém a pressão, o dreno vira nó livre que retira o teto e a pressão do dreno é resultado, como no DWSIM (vazão especificada). O modo é reavaliado a cada passe de estados (`updateMonitorSinks`): desliga quando a pressão calculada cai abaixo da fixa (a rede rende menos que o teto) ou quando não há caminho aberto da fonte ao dreno (volta à pressão fixa, sem perder massa). Qualquer outra topologia (tanque no caminho, vários drenos ou fontes) segue como antes.
  2. **Inércia:** vale nos dois modos. Uma 1ª versão zerava o termo ρL/A·dQ/dt no modo monitor; o agy apontou o risco de oscilação e eu o reproduzi (cano de 1000 m, fonte de 3 → 0,05 barg e teto de 6 → 3 L/s: 21 a 42 passos de tempo com `global_status_not_settled`). O empurrão inercial de uma desaceleração ligava o monitor e, sem ele, a pressão calculada caía abaixo da fixa e o desligava. Com a inércia nos dois modos, ligar e desligar veem a mesma física (0 passos sem estabilizar). Na partida a partir do repouso a vazão sobe pela inércia em modo fixo (≈0,5 L/s no 1º passo num cano de 1000 m), o monitor liga ao chegar no teto e a pressão calculada inclui o transiente (entre a fixa e a da fonte).
  3. **Contrato:** `pressaoSaidaBar` continua sendo o valor informado (fallback); o resultado fica em `pressaoEntradaAtualBar` e a marca `DrenoLogico.pressaoMonitorada` (zerada em `resetEstadoHidraulico`). `getTargetBoundaryPressureBar` lê a pressão resolvida no modo monitor.
  4. **Painel do dreno:** linha "Modo da pressão" (Imposta / Calculada (monitor)) e campo "Contrapressão imposta" que segue editável em modo monitor (achado do agy: o valor é o limite de volta à pressão imposta, então desabilitá-lo impedia testar quando a rede sai do teto), atualizados ao vivo (`PropertyLiveUpdater.js`); textos PT/EN no `LanguageManager.js`.
  5. **Testes que mudaram de propósito:** "fonte limitada por vazão não sustenta pressão nominal no dreno" exigia a fonte cair a <1% do nominal (virou "fonte no teto mantém a pressão e o dreno monitor mostra a pressão resultante"); a Ilha 1 do `teste planta.json` (bomba de 45 L/s alimentada por fonte de 8,89 L/s) deixou de cavitar (sucção 0,5 barg, carga 4,83 bar, dreno 5,33 barg calculado); no teste do trocador o teto da fonte 1 subiu para 100 L/s, porque com 8,89 L/s a comparação aberta × 50% só media ruído. Novos: 7 testes (monitor, fallback, borda do solver, regressão da oscilação, painel, traduções). `npm test` 254/254 (com o teste do tanque aberto); placar `validar:dwsim` inalterado (51/81).
  6. **Entrada de tanque aberto (decisão do usuário, 2026-11-23):** conta como destino, igual ao dreno. Com a fonte no teto, a fonte mantém a pressão, a bomba entrega a carga da curva e a pressão que chega ao tanque é resultado; a pressão do bocal segue sendo a coluna de líquido, e o excesso se dissipa no jato de entrada. Marca `TanqueLogico.entradaMonitorada` (zerada em `resetEstadoHidraulico`). No `teste planta.json`, P-02 e P-05 (0,5 barg, 27,8 L/s) deixaram de cavitar: sucção 0,465 barg, carga 3,09 bar, chegada ao tanque 3,37 barg. O vaso fechado fica de fora (a entrada se liga ao gás do vaso).
  7. **Pendente:** vazão acima do fim da curva e ΔP negativo da bomba (item separado); vaso fechado no caminho com a fonte no teto ainda solta a pressão; unidade kPa padrão e canos ideais por padrão ficam para outras tarefas. Observado e não investigado: P-05 aparece "travada pelo controle de nível" (`estaBloqueadaPorSetpoint`) e ainda assim bombeia 27,8 L/s, igual antes desta mudança.
- Resolvido em 2026-11-24: unidades de pressão sem sufixo "g" (`DisplayUnits.js`, painel da fonte). Pedido do usuário: usar bar/kPa, sem alternar barg/kPag no meio da conversa.
  1. **Esquema:** sem sufixo = manométrica e é o padrão (1,5 bar na planta aparece como 150 kPa). "abs" = absoluta: `kPa abs`, `bar abs`, `psi abs` (soma Patm na exibição, como o DWSIM guarda). Ids: `kpa`, `kpaabs`, `bar`, `barabs`, `psi`, `psiabs`, `mca`. O estado interno do solver segue manométrico em bar. As preferências não são persistidas, então não há migração.
  2. **Nova categoria `pressureBaseAbs`:** pressão de vapor e atmosférica já são absolutas na base; usam só o fator da unidade e o rótulo diz "abs" (`kPa abs`), para não se confundirem com a manométrica que usa o mesmo símbolo. `pressureDiff` (ΔP, carga) segue sem referência.
  3. **Testes:** o teste de unidades foi reescrito para o novo esquema (padrão manométrico, 150 kPa, rótulos abs); `kpag` no teste do dreno virou `kpa`. `npm test` 254/254; `validar:dwsim` inalterado (51/81).
  4. **Pendente:** `Testes/validar-dwsim.mjs` ainda usa a unidade `barg` na saída do placar (ferramenta de desenvolvedor); `SimulationDataExporter.js:422` não foi revisado quanto ao rótulo de pressão absoluta; entradas antigas deste arquivo mantêm "barg" como história.
- Resolvido em 2026-11-24 (revisado em 2026-12-01): divisão da vazão entre ramos ideais em paralelo (`GlobalHydraulicSolver.js`). Sintoma: com cano de 0 m (padrão) e uma fonte com 4 drenos, adicionar os drenos com a simulação rodando dava 7,37 | 13,57 | 2,51 | 8,55 m³/h; pausando e voltando dava 8 × 4.
  1. **Causa:** num ramo sem perdas (0 m, K = 0) o valor `evaluateLink` é plano em Q; o piso da derivada (`MIN_LINK_DERIVATIVE_BAR_PER_LPS`) faz o Newton somar a mesma correção a todos os ramos em paralelo, então o desvio da vazão de partida (histórico) nunca é eliminado. Pausar zera esse histórico.
  2. **1ª tentativa (commit `3b59b88`, substituída):** termo linear `MIN_LINK_DERIVATIVE_BAR_PER_LPS · Q` nos ramos ideais em paralelo. A revisão do agy mostrou que ele deslocava a pressão do colchão do tanque (≈2e-7 bar, menor que o termo) e fazia a saída de tanque aberto com 2 drenos ideais oscilar entre 0,85 e 31,15 m³/h por ramo (reproduzido), além de somar ≈1e-5 bar às pressões reportadas.
  3. **Correção atual:** `markParallelIdealBranches` marca os ramos abertos, de cano 0 m e sem nenhum K, que dividem origem ou destino com outro ramo ideal; `equalizeIdealBranchGuesses` iguala a vazão de partida desses ramos à média do grupo no início de cada passe de `solveNetwork` (um ramo que reabre em `updateStatuses` volta com o chute padrão). Só muda o ponto de partida do Newton: não soma resistência nem desloca pressões.
  4. **Testes:** (a) drenos adicionados rodando dão 8 × 4 (falha sem a igualação: 7,37); (b) tanque aberto com 2 drenos ideais fica em 16 | 16 em 6 ticks consecutivos (falha com o solver do `3b59b88`: 0,85); (c) altura relativa com 2 drenos acima e 2 abaixo adicionados rodando (0 | 0 | 16 | 16; passa também sem a igualação, fica como guarda). `npm test` 256/257: a falha é o teste "pressao manometrica abaixo da atmosfera..." (`fisica-e-dwsim.test.mjs:1228`), que lê `entrada cano valve cano saida.dwxmz`, arquivo que o usuário modificou (o `_backup` é idêntico ao do HEAD); falha igual sem esta mudança. Placar `validar:dwsim` no conjunto novo (142 itens): 87/142 com o solver de antes das correções e com este (a versão do termo linear dava 84).
  5. **Cano ideal e altura relativa (não é bug):** com cano de 0 m, toda a vazão vai ao dreno mais baixo (0 | 0 | 0 | 32), a única resposta para ramos sem atrito; com 100 m fica 0 | 0 | 7,9 | 24,1.
  6. **Pendente:** (a) a imagem "versão antiga" do usuário (6,81 | 11,01 | 14,18 com +1,5 / 0 / −1,5 / −3,5 m) não foi reproduzida em nenhuma versão testada (DwCalor bf1d272, 290ad28, 8067a5f, b5fd22e, 9f4912a) com parâmetros padrão; falta o fluxograma exportado da antiga; (b) a correção foi verificada no engine sem interface, não no app; (c) casos degenerados da mesma classe, já existentes: laço com trocador de K = 0 e recirculação ideal (vazão circulante arbitrária) e duas bombas `dpFixo` em paralelo; (d) `markParallelIdealBranches` roda só em `buildNetwork`, então ramos bloqueados depois por válvula fechada ou bomba parada a jusante contam como abertos (a igualação é inofensiva nesse caso).
- Resolvido em 2026-12-01: restos da troca de unidades de pressão (bar/kPa). (1) Tooltips de pressão da fonte, do dreno, do fundo do tanque e da pré-carga (PT e EN) não afirmam mais uma referência fixa nem "negativo até −Patm" (errado em `kPa abs`): dizem "manométrica, salvo na unidade abs"; o hint do seletor de pressão traz a convenção (sem sufixo = manométrica, "abs" = absoluta). (2) Rótulos "Queda de pressão 1/2" do trocador ganharam a unidade (`pressureDiff`) e o ΔP do diagnóstico da válvula mostra o símbolo; a tradução do sufixo `(kPa)` foi conferida. (3) `Testes/validar-dwsim.mjs` exibe `[bar]` com "(man.)" no nome da grandeza; a chave interna `barg` (tolerância e formato) ficou. Nomes encurtados ("P fonte (man.)", "P dreno (man.)") para a tabela continuar com 138 colunas no máximo (140 com os nomes longos). (4) Comentários e mensagens "barg" dos testes e do `InputValidator` viraram "bar manométrica". `npm test` 256/257 (mesma falha do `.dwxmz` modificado); `validar:dwsim` 87/142.
- Investigado em 2026-12-01 (sem mudança de código): "P-05 travada pelo controle de nível mas bombeando 27,8 L/s" não é inconsistência. `estaBloqueadaPorSetpoint` significa que o acionamento fica fixo em 100% enquanto o set point do tanque atua nas válvulas (`BombaLogica.getAcionamentoAlvo`; o painel diz "Bomba fixa em 100% durante o set point"); a bomba bombeia de propósito.
- Investigado em 2026-12-01 (sem mudança de código): bomba acima do fim da curva. Fonte 1,5 bar → bomba (qMax 45 L/s, 5 bar) → dreno 0, cano 0 m: com o teto da fonte em 8,9 e 30 L/s o dreno monitor dá ΔP 4,81 e 2,78 bar e P do dreno 6,31 e 4,28 bar (físico, sem ΔP negativo); com o teto em 100 L/s a vazão passa do qMax (51,3 L/s) e a bomba entrega ΔP −1,50 bar (parábola estendida, `BombaLogica.getCurvaPressaoEstendidaBar`), com P de descarga 0. As bombas das plantas de teste (`teste planta.json`: P-01 8,9; P-02 e P-05 27,8 L/s) estão todas abaixo do qMax depois do dreno monitor. Segurar a bomba em qMax e ao mesmo tempo sem ΔP negativo não fecha: os ≈1,5 bar entre sucção e dreno precisam ser dissipados em algum lugar. Decisão do usuário (2026-12-01): manter a parábola estendida atual (como o EPANET); não haverá teto com dissipação nem aviso estilo DWSIM.
- Resolvido em 2026-12-01: duas correções da revisão do agy. (1) **Igualação de ramos ideais no grafo em N** (`GlobalHydraulicSolver.equalizeIdealBranchGuesses`): com F1 (10 m³/h) → D1 e D2 e F2 → D2, o grupo por nó de destino (D2, de pressão fixa) desfazia a igualdade dos ramos de F1 (4,06 | 5,94 com F2 a 20 m³/h; 0 | 10 com F2 a 100, fechando um ramo válido). Agora só um nó livre (`nodeState.fixed === false`) agrupa ramos; num nó fixo cada ramo é independente. Testes novos: grafo em N (5 | 5 com F2 a 20 e 100; falha sem o filtro: 4,062) e segundo dreno adicionado à saída de um tanque aberto que já drena (16 | 16; falha sem a igualação: 22,95). `npm test` 258/259 (mesma falha do `.dwxmz`); `validar:dwsim` 87/142. Limites conhecidos: dois nós livres sobrepostos por ramos ideais ainda são igualados em sequência (from, depois to); a reabertura em `updateStatuses` não tem teste próprio. (2) **Hint do seletor de pressão**: o `title="${hint}"` do `UnitsController` não escapa HTML, então as aspas duplas de `"abs"` quebravam o atributo e a tradução do title; as aspas saíram do hint e dos tooltips de pressão (PT e EN). O cabeçalho do `validar-dwsim` também deixou de imprimir `barg`.
- Pendente (2026-12-01, o usuário vai avaliar depois): ramos sem resistência que a igualação de chute não cobre. (a) Laço com trocador de K = 0 e recirculação ideal (0 m): o laço fica plano em Q e uma vazão circulante arbitrária fica presa (agy mediu 2,5 L/s com 8,9 L/s entrando e saindo; afeta a vazão vista pelo trocador). (b) Duas bombas `dpFixo` em paralelo: a divisão é indeterminada (agy mediu 16 | 16 com canos ideais contra 12,47 | 19,53 sem eles; não se sabe qual é o correto). Medidas do agy, não reproduzidas por mim. Próximo passo se o usuário quiser: reproduzir num teste e ver se há resposta física única; se não houver, registrar como limitação. Não mexer no solver sem acompanhamento.
- Resolvido em 2026-12-02 (passo 9, decisão do usuário): **toggle "Tanque real" e vaso fechado passante por padrão**. Pendência dos tanques `TANK-1`/`TANK-1_copy` do 1º template (0 L/s × 16,67/9,53).
  1. **Aba Avançado no painel geral (sem seleção):** estrutura trazida do commit `c55c138` da main (`renderPhysicalModelToggle`, delegação no `document` em `ToolbarController` com undo, chaves `toolbar.physicalModel*`). Só tem o toggle novo, porque os toggles de NPSHa e atuador do Breno não existem nesta branch. Flag global `usarTanqueReal` (padrão `false`) em `SimulationConfigStore`, engine (`setUsarTanqueReal`, `notifySimulationConfig`), contexto de simulação, evento `config_simulacao`, snapshot/undo, arquivo e coluna no export.
  2. **Desligado (padrão, segue o DWSIM):** o vaso fechado é passante (`TanqueLogico.isPassante()`), como o `Tank` do DWSIM estacionário (P2 = P1).
     - **Solver:** os bocais são nós livres, sem `boundaryKind` de tanque, para continuar qualificando o dreno monitor. Eles se ligam pelo ramo `tank-passthrough`, de valor nulo.
     - **Tanque:** o volume fica congelado e o fluido de saída é a mistura da entrada.
     - **Controle de nível:** suspenso (`isControleNivelAtuante`). Os atuadores voltam ao manual e o setpoint fica guardado.
     - **Pré-carga e PSV:** não atuam. O painel do tanque mostra uma nota avisando isso.
     - **Ligado:** volta o colchão de gás anterior. Os testes do colchão ligam o toggle e mantêm os valores esperados.
  3. **Importador ("opção A"):**
     - A pré-carga é a do vaso vazio que, por Boyle, dá a pressão da corrente do DWSIM: P_pré,abs = P_DWSIM,abs·V_gás/V_total.
     - A pré-carga pode ser manométrica negativa; o mínimo na UI é −Patm.
     - `considerarPerdasBocais: false`: o tanque do DWSIM não tem perdas nos bocais. Sem a chave, o restore de snapshot ligava as perdas, e só os bocais somavam ~0,021 bar a 6,6 L/s.
  4. **Bug no caminho:** o ramo novo não tem área, e `initialFlowGuess` dava NaN, gerando matriz singular. Ele agora parte de EPSILON_FLOW.
  5. **Placar:** 87/142 → 100/142.
     - TANK-1: 16,635 L/s (DWSIM 16,667) e −0,526 bar manométrica.
     - TANK-1_copy: 9,528 L/s (DWSIM 9,528).
     - As plantas `_copy_copy` (fonte → bomba → tanque → válvula → dreno) passaram de ✅ para ❓. Antes o colchão desacoplava e a fonte enchia no teto (8,889). Agora a cadeia fica acoplada como no DWSIM, e a vazão sai da curva da bomba contra o dreno fixo (8,02 L/s). É a diferença de curva da PUMP-1 já anotada no passo 6c.
  6. **Testes:** passante (P entrada = P saída, volume congelado, pré-carga sem efeito, toggle ligado volta o Boyle), PID suspenso, flag no evento e no snapshot, TANK-1 importado nos dois modos. `npm test` 265/266.
     - A falha restante é antiga: o teste `pressao manometrica abaixo da atmosfera…` espera −0,6048 bar na VALVE-1, mas o template atual grava −0,0915 (o GAAP dá −0,0909). O valor esperado ficou velho depois que o `.dwxmz` foi editado.
- Resolvido em 2026-12-02 (decisão do usuário, "norma mínima"): **ramos planos em laço ou paralelo** (pendência de 2026-12-01 acima). `GlobalHydraulicSolver.projectFlatBranchesToMinimumNorm` roda depois do Newton.
  1. **Algoritmo:**
     - Nos ramos de valor independente de Q (derivada central < 1e-9 bar por L/s), escolhe a solução de menor ΣQ² que mantém o saldo de cada nó. É o Laplaciano unitário por componente conexo (`minimumNormFlows`).
     - Conjunto ativo: ramo de sentido único que sairia negativo fica em 0.
     - Reverte o componente se algum ramo mudaria de valor.
     - Os ramos internos de tanque ficam de fora.
     - As pressões não mudam.
  2. **Reproduzido antes:**
     - Laço fonte → trocador (K = 0) → dreno, com recirculação ideal out1 → in1: prendia 9,76 L/s circulando (o trocador via 19,5 com 9,76 entrando). Agora a recirculação fica em 0 e o trocador vê 9,758.
     - Duas bombas `dpFixo` em paralelo com histórico 10 | 22: davam 12 | 20 no 1º passo e só depois convergiam para 16 | 16 (a igualação de chute cobre só os canos). Agora dá 16 | 16 já no 1º passo.
     - Com canos de 10 m, a divisão é inercial e determinada (10,4 | 21,6 no 1º passo), e a projeção não mexe.
     - As medidas antigas do agy (2,5 L/s; 12,47 | 19,53) não foram reproduzidas exatamente. A 2ª é compatível com um instante do transiente inercial.
  3. **Testes novos** (os 2 primeiros falham sem a chamada):
     - laço do trocador;
     - bombas em paralelo, com o caso determinado como guarda;
     - tanque aberto com 2 drenos ideais em 2500 passos, sem oscilar (a 1ª tentativa, um termo linear, oscilava entre 0,85 e 31,15 m³/h).
- Resolvido em 2026-12-02: correções das duas revisões do agy sobre as entradas acima (todos os achados foram conferidos no código antes de mudar).
  1. **Tanque passante** (cada uma das 3 primeiras tem teste que falha sem a correção):
     - `componentCanSupplyLiquidToPump` tratava o passante sem entrada como reservatório: a bomba cavitava contra a Pvap com Q = 0, em vez de acusar falta de líquido.
     - Desligar o toggle (ou trocar o tipo para fechado) com a simulação pausada deixava a válvula presa ao controle de nível. Agora há `sincronizarModoPassante`. Além disso, `setSetpointAtivo` num vaso passante não captura mais as bombas.
     - `HydraulicNetworkAnalyzer.isPressureBoundary` contava o vaso passante como fronteira. A malha bomba → vaso passante → bomba não era vista como flutuante, e o banner agora também escuta `config_simulacao`.
     - A coluna do export não estava em `EXPORT_METADATA_COLUMNS`. Ela passa a se chamar "Tanque real" (Ligado/Desligado), com tradução EN.
     - O ramo `tank-passthrough` ganhou `fluid` (para o aviso de Pvap).
     - `isPassante(usarTanqueReal)` aceita a flag para não montar outro contexto nos laços quentes.
     - O solver é zerado ao trocar de modo, mesmo rodando.
     - Pré-carga mínima: a validação prende em −Patm (em psi, −14,696 voltava como −1,013253 bar e era recusada).
     - `escapeHtml` no toggle.
     - Teste com a linha duplicada e o teste de tanque aberto deixaram de ligar o toggle.
  2. **Norma mínima:**
     - (a) O conjunto ativo que prendia todos os violadores de uma vez falhava nos contraexemplos do agy. No anel A → B → C → A com saldos (+10, −9, −1), ele isolava C e mantinha a circulação. Com o atalho A → D → C, achava ΣQ² = 75 em vez de 68,75. Foi trocado por conjunto ativo primal: parte do Newton, prende só o ramo bloqueador e solta o de multiplicador negativo. Testes unitários com os dois anéis.
     - (b) "Plano" passou a ser estrutural, e não pela derivada local. Uma válvula aberta com K ≈ 3,4 em Q = 0 dava derivada 6,7e-10 e entrava como plana. Uma bomba `dpFixo` parada não entrava (o lado reverso tem 1e3 bar por L/s).
     - (c) A checagem de cavitação foi incluída na admissibilidade.
     - (d) O ramo passante do vaso entrou no conjunto plano.
     - O caso 32 | 0 com bomba parada agora dá 16 | 16 no 1º passo.
  3. **Limite conhecido:** paralelos que são árvore no subgrafo plano, porque terminam em nós de pressão fixa distintos (ex.: tanque → 2 drenos), não passam pela projeção. Para canos, quem cobre é `equalizeIdealBranchGuesses`. Duas bombas `dpFixo` para dois drenos distintos ficam sem cobertura (não reproduzido).
  4. **Sugestão do agy não aplicada:** selo "PA ativo" e bloco do PID no painel continuam aparecendo no vaso passante, com o controle suspenso. É decisão de UI do usuário.
  5. `npm test` 271/272 (a mesma falha antiga do `.dwxmz`); placar 100/142.
- Verificado em 2026-12-02 no app real (Edge headless via CDP, sem erros no console):
  - com nada selecionado, o painel mostra as abas Geral e Avançado;
  - o toggle vem desmarcado; ao clicar, `usarTanqueReal` passa a true, e o Ctrl+Z desfaz;
  - no tanque fechado selecionado, a nota do passante aparece com o toggle desligado e some com ele ligado.
- **Merge com a `main` (commits do Breno): pontos de atenção.**
  1. **Risco silencioso:** `EventPayloads.simulationConfig`. Aqui o 2º argumento posicional é `usarTanqueReal`; na main, o 2º é `usarNpshaRealista` e o 3º é `usarAtuadorBancadaReal`. Resolver o conflito "pegando os dois lados" pode mandar a flag do NPSHa para o tanque. No merge, `usarTanqueReal` passa a ser o 4º argumento, tanto na definição quanto em `notifySimulationConfig`.
  2. **Conflitos textuais esperados:**
     - `SimulationConfigStore`;
     - o mapa `physicalModelToggleHandlers` do `ToolbarController` (é só unir as entradas);
     - `advancedContent` do `DefaultPropertiesPresenter` (unir os toggles);
     - as chaves `toolbar.physicalModel*` do `LanguageManager` (aqui iguais às da main: manter uma cópia só);
     - `UndoController`/`FlowchartPersistence` (config);
     - `SimulationEngine` (setters).
  3. **Conflito de lógica:** `GlobalHydraulicSolver` e `TanqueLogico`. O commit "Claudio" da main mexe em +312 e +29 linhas (passo fixo, separação de coluna, ciclo de conjunto ativo), na mesma região do passante e da projeção de norma mínima. Depois do merge, rodar `npm test` e `npm run validar:dwsim` e comparar com 271/272 e 100/142.
- Resolvido em 2026-12-02: correções da 2ª revisão do agy sobre o conjunto ativo primal.
  1. **Ótimo não atingido:** o conjunto ativo começava com todos os ramos em zero presos. Isso partia o subgrafo, e os ramos presos entre componentes nunca eram soltos.
     - Paralelo S→T (10) e S→X→T (0): dava (10, 0, 0) em vez de (20/3, 10/3, 10/3).
     - K2,2: dava (10, 10, 0, 0) em vez de (5, 5, 5, 5).
     - **Correção:** o conjunto ativo começa vazio. Para ramos presos entre componentes, `findNegativeCrossComponentCycle` (Bellman-Ford no grafo dos componentes) solta os ramos de um ciclo negativo.
  2. **Bomba parada com ruído negativo:** −2e-9 L/s no lado reverso, de 1e3 bar por L/s, recusava a projeção. Agora o valor do ramo na vazão projetada é comparado com a queda de pressão resolvida nos nós, com folga de 1e-8 L/s nas bombas. Duas bombas com ΔP diferentes (5e-4 bar) continuam recusando.
  3. **Saldo e partida:** o saldo é calculado com a vazão de partida já zerada no ruído, então a partida é exatamente factível.
  4. **Bloqueador:** só conta quando o alvo é < −1e-12.
  5. **Testes:** os contraexemplos e um teste aleatório (300 grafos) contra força bruta.
     - A força bruta enumera as faces e toma a melhor solução de norma mínima factível.
     - Fora da suíte, 20 mil grafos bateram com e sem o Bellman-Ford. O ramo do BF não foi alcançado com a partida vazia e fica como salvaguarda, sem teste dedicado. Se falhar, o limite de iterações devolve null e mantém o Newton.
  6. `npm test` 273/274 (a falha antiga); placar 100/142.
- Resolvido em 2026-12-02 (passo 9h, escolha do usuário: "glicol 30% + óleo ISO VG 32"): **presets de óleo e glicol com fonte verificável para todas as propriedades** (`Fluido.js`, `FluidPresets.js`).
  1. **Óleo ("Óleo ISO VG 32", id `oleo_leve`):** Shell Tellus S2 MX 32, ficha técnica v4.1 (2016), lida no PDF: ρ15 = 0,854 kg/L e ν = 340 / 32 / 5,4 cSt a 0 / 40 / 100 °C.
     - **ν(T):** equação de Walther (ASTM D341) com a inclinação de 40 e 100 °C. Prevê 336 cSt a 0 °C (−1,2% da ficha).
     - **ρ(T) e cp(T):** Cragoe, NBS Misc. Publ. 97 (1929), Tabela 20 métrica, lida no PDF do NIST. O d15 sai por ponto fixo, para a ida e volta de temperatura ser exata.
     - **Pv:** a ficha não informa; fica no piso de 1e-4 bar, constante. Óleo com Pv informada pelo usuário segue Clausius.
  2. **Glicol ("Etilenoglicol 30%", id `glicol_30`):** MEGlobal, Ethylene Glycol Product Guide (2013), lido no PDF.
     - **μ e ρ:** tabelas das Figs. 7 e 17 em x = 30.
     - **cp:** linear da Fig. 8.
     - **Pv:** Raoult sobre a água (IF97). Conferido na própria fonte: a razão das Antoine de 50% e 0% é 0,776 contra x_água = 0,775. A ebulição prevista a 1 atm é 103,4 °C, contra ~103 °C na Fig. 3.
  3. **Valores a 25 °C:**
     - óleo: 847,07 kg/m³; 55,42 mPa·s; 1915,8 J/(kg·K);
     - glicol: 1036,79 kg/m³; 1,845 mPa·s; 3817,4 J/(kg·K); 0,02819 bar.
     - Os antigos eram 860 / 35 mPa·s / 2000 e 1045 / 3,5 mPa·s / 3800 / 0,02, sem fonte. A μ antiga do glicol estava ~1,9 vez acima.
  4. **cp linear com entalpia analítica:** óleo e glicol. Fluido personalizado segue com cp constante.
  5. **Compatibilidade:** ids mantidos e nomes novos com i18n PT/EN e export. Arquivos com "Óleo leve" ou "Glicol 30%" guardam os valores antigos; só os modelos de T mudam.
  6. **Testes:**
     - teste novo contra as três fontes;
     - teste do cp do óleo atualizado: agora é linear;
     - testes de mistura usando `FLUID_PRESETS.oleo_leve.nome`;
     - a Engineering ToolBox (ASHRAE) dá ρ 0,7% acima da MEGlobal a 25 °C para 30% em massa; ficou a MEGlobal, que é a fonte primária lida.
- Resolvido em 2026-12-02 (decisões do usuário):
  - (1) Arquivos sem a chave `usarTanqueReal` abrem com o padrão atual, passante. É o comportamento que já existia, sem mudança.
  - (2) No vaso passante, a linha e o selo de SP do canvas e o grupo do controle de nível do painel ficam escondidos e voltam quando o controle atua (`isControleNivelAtuante`). Verificado no app real: real → visível, passante → escondido, de volta → visível.
  - (3) O teste `pressao manometrica abaixo da atmosfera…` passou a usar a VALVE-1_copy, que no template atual faz o papel que a VALVE-1 fazia: fonte a −0,513 e saída a −0,6525 bar manométrica no DWSIM, −0,6516 no GAAP.
  - `npm test` 275/275; placar 100/142.
- Resolvido em 2026-12-02: revisão do agy sobre o 9h e o selo (achados conferidos no código antes de mudar).
  1. **Bug de reancoragem** (`updateFluidoProperties`): as referências eram reescritas uma a uma. Editar só a ρ do óleo a 80 °C misturava a ρ nova com a Tref antiga no Walther (ν = μ/ρ), e a μ se deslocava. O mesmo acontecia na própria cadeia de reancoragem, porque a ρ reancorada era usada pela μ. Agora todos os valores reancorados saem do estado anterior, e só depois as referências são gravadas. Teste novo, que falha sem a correção.
  2. **Pré-carga:** a folga de arredondamento da unidade (−14,696 psi) só se aplica até 1e-3 bar abaixo de −Patm. Antes, o `Math.max` engolia qualquer valor inválido sem avisar.
  3. **Kp/Ki/Kd:** a sintonia do PID (aba Avançado do tanque e `TankSaturationAlertPresenter`) também some no vaso passante (`isControleNivelAtuante`).
  4. **Arquivo salvo antes do 9h** com id `oleo_leve`/`glicol_30` e fluido antigo ("Óleo leve", 860…): o seletor da fonte mostra "Personalizado", em vez do preset novo com números antigos, e escolher o preset aplica os valores novos.
  5. **Pv do óleo:** volta ao Clausius da família sempre. Manter constante no piso travava a Pv de um óleo personalizado depois de uma reancoragem a frio.
  6. **Guardas numéricas** para extrapolação extrema via API: T absoluta mínima no glicol, piso na densidade relativa, Walther finito, `Number(T)` no cp. Tabela do glicol em 1/T pré-calculada.
  7. **Não alterado** (preexistente ou opinião):
     - misturas usam o estado de referência do preset da família (o salto agora é maior porque os presets mudaram);
     - a coluna "Preset do fluido" do export em PT sai com o id;
     - a Pv do óleo aparece "0.000" em bar com 3 casas;
     - bomba volta a "mantida" só no tick seguinte ao sair do passante com a simulação pausada.
  8. `npm test` 276/276; placar 100/142.
- **Merge com a `main`: mapa ATUALIZADO em 2026-12-02** (substitui a lista anterior). Base comum: `3b59b88`.
  1. **Risco silencioso (resolver à mão):** `EventPayloads.simulationConfig`. Na main, os argumentos posicionais são (alturaRelativa, npshaRealista, atuadorBancadaReal); aqui são (alturaRelativa, tanqueReal). No merge, `usarTanqueReal` passa a ser o 4º argumento, tanto na definição quanto em `notifySimulationConfig`.
  2. **Arquivos alterados nos dois lados (30)**, obtidos com `comm -12` de `git diff --name-only base main` × `git diff --name-only base` (inclui o trabalho não commitado):
     - **docs:** `BACKEND_PHYSICS_AND_ARCHITECTURE.md`, `Equacoes_e_Fisica_GAAP.md`.
     - **application:** `HydraulicNetworkContext`, `SimulationEngine`, `SimulationTickPipeline`, `EventPayloads`, `SimulationConfigStore`.
     - **domain:** `Fluido` (9h × ajustes do Breno), `TanqueLogico`, `SimulationContext`, `GlobalHydraulicSolver` (passante e norma mínima × passo fixo, separação de coluna e ciclo de conjunto ativo do Breno; é o conflito de lógica mais delicado).
     - **presentation:** `NetworkDiagnosticsController`, `ToolbarController` (unir o mapa de toggles), `UndoController`, `SimulationDataExporter`, `FlowchartPersistence`, `LanguageManager` (manter uma cópia só das chaves `toolbar.physicalModel*`), `DwsimImporter` (pré-carga e perdas de bocal do tanque), `BoundaryComponentPropertiesPresenter`, `HeatExchangerComponentPropertiesPresenter`, `TankComponentPropertiesPresenter`, `ValveComponentPropertiesPresenter`, `DefaultPropertiesPresenter` (unir os toggles em `advancedContent`), `InputValidator`.
     - **Testes:** `cenarios-aplicacao`, `fisica-e-dwsim`, `importador-dwsim`, `topologia-e-solver`, `validar-calculos`, `validar-dwsim`.
  3. **Testes da main que precisam de ajuste depois do merge:**
     - `viscosidade da agua: erro <= 0,5% contra a IAPWS…` (`fisica-e-dwsim`): o final confere o óleo pelo Arrhenius antigo (0,035 Pa·s, 3645,4 K). Com o 9h, o óleo segue Walther; trocar pela conferência da ficha (32 cSt a 40 °C, 5,4 a 100 °C) ou remover esse trecho.
     - Testes de vaso fechado com colchão de gás que existem nos dois lados: manter o `setUsarTanqueReal(true)` desta branch.
     - Os testes novos do Breno (`separacao-coluna`, `passo-fixo`, `interface-e-persistencia`) usam tanque aberto, que o passante não afeta (conferido por grep).
  4. **Depois do merge:** rodar `npm test` (aqui 276/276) e `npm run validar:dwsim`. O `validar-dwsim.mjs` mudou na main, então o total 100/142 deixa de ser comparável; conferir especificamente as linhas TANK-1 e TANK-1_copy (16,63 e 9,53 L/s; −0,526 e −0,518 bar manométrica).
- Resolvido em 2026-12-03: **merge da `main` (commits do Breno) na `feat/dreno-monitor`** (`git merge -X ignore-cr-at-eol origin/main`; sem commit, para o usuário revisar). 18 conflitos de texto, resolvidos assim:
  1. **Toggles dos dois lados mantidos:** NPSHa realista, Atuador de bancada real e Tanque real em `SimulationConfigStore`, `SimulationContext`, `HydraulicNetworkContext`, `SimulationEngine`, `UndoController`, `FlowchartPersistence`, `ToolbarController`, `DefaultPropertiesPresenter` (com o `escapeHtml` da branch) e `LanguageManager` (PT/EN). `EventPayloads.simulationConfig` e `notifySimulationConfig` ficaram com a ordem (alturaRelativa, npshaRealista, atuadorBancadaReal, tanqueReal).
  2. **Importador com opção de tanque (decisão do usuário: toggle entre os dois):** `translateDwsimToWorkspace(parsed, { modeloTanque })` com `DWSIM_TANK_MODEL.ATMOSFERICO` (padrão; o modelo da main, DWSIM dinâmico) ou `PASSANTE` (vaso fechado, `coeficienteSaida` 0,82 e pré-carga de Boyle pela pressão da corrente; DWSIM estacionário). A geometria (bocal de saída no fundo, altura padrão de 2 m) é a da main nos dois modos; o teste do TANK-1 passante continua batendo. Na UI, a escolha (hoje um popup ao clicar em "Importar DWSIM"; antes, uma caixa ao lado do botão; `DwsimImportController`) vale só para a próxima importação: a escolha não entra na configuração da simulação, porque o `tipoTanque` já fica no snapshot de cada tanque.
  3. **Demais:** `GlobalHydraulicSolver` (constantes de cavidade e de norma mínima juntas; a lógica veio do auto-merge), `Fluido` (Walther da branch sobre a água IAPWS da main), `TankComponentPropertiesPresenter` (pré-carga mínima da branch com o `unitCategory` 'pressure' da main), `ValveComponentPropertiesPresenter` (imports dos dois lados), `validar-dwsim.mjs` (placar da main com o rótulo "bar manométrica"), testes de `topologia-e-solver` e `fisica-e-dwsim` (blocos dos dois lados).
  4. **Testes ajustados:** o final do teste IAPWS da main (óleo por Arrhenius) saiu, porque o teste dos presets ISO VG 32 já confere o óleo; o snapshot esperado em `cenarios-aplicacao` ganhou `usarTanqueReal: false`; o teste do TANK-1 passa `modeloTanque: PASSANTE`; teste novo do toggle em `importador-dwsim`.
  5. **Resultado:** `npm test` 345/345 (main pura: 323/323). `validar:dwsim`: resultados 34/71, entradas 55/55, consistência de dt 142/142 (main pura: 19/40, com menos plantas, então não é comparável). O TANK-1 no validador (padrão atmosférico) segue em 0 L/s, como na main pura. Rodando o validador com `modeloTanque: PASSANTE` (cópia temporária), TANK-1 = 16,67 L/s / −0,526 bar e TANK-1_copy = 9,53 L/s / −0,518 bar (manométrica) batem com o DWSIM, e o placar vai a 66/71.
  6. **Pendências:** `docs/Equacoes_e_Fisica_GAAP.md` ficou com fim de linha misto (a main converteu para CRLF). Revisão do agy: `setUsarTanqueReal` com a simulação pausada não chama `sincronizarMetricasFisicas` e `sincronizarModoPassante` não zera `vazaoAlivioLps`, então o painel mostra a pressão do fundo do modelo anterior. É anterior ao merge (`sincronizarMetricasFisicas` já existia na base `3b59b88`) e ainda não foi corrigido.
- Resolvido em 2026-12-03 (depois do merge, decisão do usuário): **passante como padrão do importador e pendências do merge**.
  1. `translateDwsimToWorkspace` usa `DWSIM_TANK_MODEL.PASSANTE` por padrão e o popup da importação o traz como opção recomendada; sem o popup no DOM, vale o padrão do importador. Com passante e PID ativo, o importador avisa que o controle de nível só atua com "Tanque real" ligado ou com a importação atmosférica. Os testes da main que dependem do modo dinâmico fixam `ATMOSFERICO` ("tanque importado é atmosférico…" e os de PID, via `plantaTanque`). `validar:dwsim` no padrão: resultados 66/71 (TANK-1 16,67 L/s / −0,526 bar; TANK-1_copy 9,53 L/s / −0,518 bar manométrica).
  2. Achado do agy: `setUsarTanqueReal` com a simulação pausada agora chama `sincronizarMetricasFisicas` nos tanques, e `sincronizarModoPassante` zera `vazaoAlivioLps` e `vazaoTransbordoLps`. Teste novo em `fisica-e-dwsim`: o fundo vai a 5,13 bar com o colchão e volta a 0 no passante (antes ficava 0 e 5,13).
  3. `docs/Equacoes_e_Fisica_GAAP.md`: o "fim de linha misto" vinha de LaTeX corrompido na main: `\text` tinha virado TAB + "ext" (10 vezes), `\right` virado CR + "ight" e `\varepsilon` virado VT + "arepsilon". Os comandos foram restaurados e o arquivo voltou a LF (`git ls-files --eol`: `i/lf`). O mesmo defeito estava em `docs/BACKEND_PHYSICS_AND_ARCHITECTURE.md` (5 `\text` na linha da separação de coluna) e foi corrigido igual. Varredura dos .md mexidos pela main (caracteres de controle, TAB e linhas com número ímpar de cifrões, que denunciariam um `\n` virado quebra de linha): nada mais. A ferramenta que gravou esses textos provavelmente usa string sem escape cru (Python sem prefixo r); vale avisar o Breno.
  4. `npm test` 346/346; revisão do agy: sem problemas. As correções 1 e 2 ficaram fora do stage (o merge staged é o já testado); a 3 entrou no stage do merge.
- Resolvido em 2026-12-03 (passo 10, parte 1): **debug recalibrado para o passo fixo e o tanque passante** (só `js/debug/`, testes e `docs/MODO_DEBUG.md`). Com o passo fixo da main, `run()` é um frame que roda de 0 a 40 `advance()` de 0,05 s; o debug contava frames como ticks.
  1. `vigiar` (`InvariantChecker`) embrulha `advance` em vez de `run`: um check por passo de física; antes, violações em passos intermediários do frame passavam e frames sem passo contavam como tick. Com `pausarNoErro`, os passos restantes do frame são descartados (o laço de `run()` não relê `isRunning`).
  2. `medir` (`TickProfiler`) conta os `advance` de cada frame; frames sem passo ficam fora das médias e o `TOTAL` diz frames, passos e passos por frame. Sem nenhum passo, o `medir` avisa em vez de mostrar tabela.
  3. `passo()` usa `FIXED_PHYSICS_DT_S` (0,05 s) como dt padrão, em vez de 1/60 s: segue a mesma trajetória do ▶. Botões do painel: **+10** = 0,5 s, **+1 s** = 20 passos. Saiu o "máx. 0,1 s" (o limite foi removido na main).
  4. Regras novas: `BALANCO_PASSANTE` também no vaso fechado passante (`isPassante()`, entrada = saída) e `VOLUME_ACIMA_PSV` (tanque real com PSV: volume ≤ `getVolumeAlivioL()`). Varredura das plantas de `Testes/plantas dwsim/` e `Testes/plantas teste/`, "Tanque real" desligado e ligado, 1200 passos cada: nenhuma violação.
  5. Pendências antigas do debug conferidas: `global_status_not_settled` já soma em `maxIterationsHit` (`GlobalHydraulicSolver.js`, main); `simulateTicks` dos cenários usa `advance()` e roda o PID. Nada a mudar.
  6. Revisão do agy (achados conferidos no código): (a) "`BALANCO_PASSANTE` não registrada em `INVARIANT_RULES`" é falso (está lá; o agy só viu o contexto do diff). (b) `haltRequested` ficava preso depois de uma pausa ao vivo e descartava `advance` diretos com a simulação parada: agora é zerado no primeiro passo com a simulação rodando. (c) O contador de passos do `medir` fica por fora do `vigiar` (o monitor liga no boot) e contava os subpassos descartados: agora só conta se `elapsedTime` andou. (d) Tooltips do painel derivados de `FIXED_PHYSICS_DT_S`. Um teste novo para (b) e outro para (c); os dois falham sem a correção.
  7. `npm test` 354/354; `node -c` em `js/debug/*.js`.
- Resolvido em 2026-12-03 (fechamento da versão base para o WordPress):
  1. **Export:** a coluna "Preset do fluido" mostrava o id interno (`agua`, `custom`); agora mostra o nome do preset, traduzido em EN, e "Personalizado" quando o fluido não é mais o do preset (mesma regra do painel para arquivo antigo). Teste novo em `interface-e-persistencia` (falha sem a correção).
  2. **Pv do fluido da fonte:** o campo usava 3 casas fixas e a Pv do óleo (1e-4 bar) aparecia como "0.000" em bar, abaixo do `min` do próprio campo. Agora usa o formatador de algarismos significativos dos outros campos (0,0001 bar; 0,01 kPa abs). Só visual: o painel só envia ao modelo o campo editado.
  3. **Verificações de publicação:** 436 referências de caminho (imports, `src`/`href`, `url()`, assets) conferidas com maiúsculas e minúsculas exatas (servidor Linux): nenhuma quebrada; nomes do índice do git iguais aos do disco; nenhum caminho absoluto; único recurso externo é o Chart.js do jsDelivr. App servido de uma subpasta (`python -m http.server` na pasta pai) e aberto no Edge headless: 129 arquivos com 200, nenhum erro de console, painel de debug só com `?debug=1`. `localStorage` (tema e idioma) já é protegido por `try`, então funciona em `<iframe>` com armazenamento bloqueado. Salvar e abrir com "Tanque real" ligado preserva o toggle.
  4. **Varredura final (agy sobre o merge; cada achado reproduzido antes de mudar):**
     - **Golpe de aríete a jusante de vaso passante:** `assignCavityNodes` excluía todo tanque da cavidade de vapor, mas no passante os bocais são nós livres. Fonte → válvula (100% → 10%) → passante → 50 m → dreno chegava a −17 bar (abaixo do vácuo absoluto). Agora só o tanque com nível (aberto ou colchão) fica fora; o passante dá −0,982 bar e 8,58 L de cavidade, igual ao mesmo circuito sem tanque. O `BALANCO_PASSANTE` do tanque passante desconta o crescimento da cavidade. Teste em `separacao-coluna`.
     - **Bomba em shutoff atrás de passante:** com a descarga fechada, a vazão pelo passante é 0 e `componentCanSupplyLiquidToPump` marcava "sem líquido na sucção" (carga 0, NPSHa 0), apesar da sucção afogada pela fonte. Agora o passante supre se algo passa por ele ou se há quem supra a montante (com proteção contra laço). O passante sem entrada continua sem suprir. Teste em `topologia-e-solver`.
     - **Shutoff com válvula aberta na sucção (preexistente, achado no reteste):** Fonte → válvula 100% → bomba → válvula 0% → dreno também acusava "sem líquido" (carga 0, descarga 2 bar). Mesma regra do passante: componente sem vazão pergunta a quem está a montante; válvula fechada não supre. Agora carga 5 bar e descarga 7 bar; com a válvula de sucção fechada continua "sem líquido". Teste em `topologia-e-solver`.
     - **PID × passante pausado:** religar "Tanque real" (ou sair do passante) com a simulação pausada não recapturava as bombas do controle de nível; o painel deixava editar à mão até o play. `sincronizarModoPassante` recaptura na hora. Teste em `topologia-e-solver`.
     - **Rastreador × `passo()`:** `tracedRun` repassava só o `timestamp` e perdia `{ stepDt }`; com `rastrear()` ligado, `passo()` não avançava a física. Agora repassa todos os argumentos. Teste em `tick-stepper`.
     - Os 5 testes novos falham sem a correção. Docs de física (`Equacoes_e_Fisica_GAAP.md`, `BACKEND_PHYSICS_AND_ARCHITECTURE.md`): os bocais do vaso passante entram na separação de coluna.
     - **Não alterado:** arquivo antigo com tanque fechado abre passante (decisão do usuário de 2026-12-02); Ctrl+Z depois de importar sobre canvas vazio não guarda os toggles (preexistente, vale para todos).
     - **Limitação conhecida (preexistente na main, conferida no código de antes do merge):** tanque aberto quase vazio com cano longo (50 m) mostra por um instante −1,17 bar na entrada do cano, pouco abaixo do vácuo; com "Tanque real" ligado, o vaso que esvazia com 50 m a jusante chega a −7 bar (os dois casos foram reproduzidos iguais no código de antes do merge). A regra nova de suprimento na sucção atravessa o trocador olhando as entradas das duas correntes: uma bomba na saída da corrente 1 sem alimentação, com a corrente 2 alimentada, pode aparecer como afogada em shutoff (caso raro, não tratado). A coluna freia de golpe quando o tanque seca e não há entrada de ar no modelo.
  5. `npm test` 360/360; varredura das plantas DWSIM e de teste com o `vigiar`, nos dois modos do tanque: nenhuma violação; `validar:dwsim` 66/71 (igual à referência; TANK-1 16,667 e TANK-1_copy 9,528 L/s); app recarregado no Edge headless sem erro de console.
- Resolvido em 2026-12-03 (popup do "Importar DWSIM", pedido do usuário): saiu a caixa "Tanque passante" da barra de ferramentas. Agora o clique em "Importar DWSIM" abre um popup (`#dwsim-import-modal`, mesmo estilo do tutorial) com duas opções e uma descrição curta de cada: **Tanque passante (recomendado)**, vaso fechado como no DWSIM estacionário, e **Tanque atmosférico**, como no DWSIM dinâmico. A opção escolhida abre o seletor de arquivo no mesmo clique (o navegador só abre o seletor durante um gesto do usuário) e vale só para essa importação; Cancelar, ✖, Esc e clique fora fecham sem importar. Sem o popup no DOM, o botão abre o arquivo direto com o padrão (passante). Textos em PT/EN (`toolbar.importDwsimChoose*`, `importDwsimPassThroughOption/Desc`, `importDwsimAtmosphericOption/Desc`, `importDwsimCancel`); saíram `importDwsimPassThrough` e `importDwsimPassThroughTitle`. `resolveDwsimTankModel` converte a opção no `DWSIM_TANK_MODEL`. Ao fechar, o foco volta para "Importar DWSIM" antes do `aria-hidden` (o navegador bloqueia `aria-hidden` com o foco dentro); o foco visível tem contorno, que o alto contraste do Windows mantém. Quatro testes novos em `importador-dwsim`, com um DOM falso: a opção vira o modelo; o popup abre antes do arquivo e Esc, ✖, Cancelar e o fundo fecham sem importar e devolvem o foco; a escolha abre o arquivo e chega ao importador (`importDocument` injetável só para teste); os textos existem em PT e EN. Revisão do agy: a ordem foco × `aria-hidden` e a cobertura fraca dos primeiros testes foram corrigidas (com a ordem antiga, 2 testes falham); o foco não fica preso no popup com Tab, igual ao tutorial (não tratado). `npm test` 364/364.
- Resolvido em 2026-12-09: convenção de rótulos de pressão invertida a pedido do usuário. Sufixo "g" = manométrica: `kPag`, `barg`, `psig` (ids `kpa`, `bar`, `psi`); sem sufixo = absoluta: `kPa`, `bar`, `psi` (ids `kpaabs`, `barabs`, `psiabs`), e o padrão passou a ser `kpaabs` (1,5 bar manométrico na planta aparece como 251,3 kPa). `pressureBaseAbs` (Pvap, Patm) usa o símbolo sem sufixo; só a `mca`, que existe apenas manométrica, mantém `mca abs`. Hint do seletor, `resumoSi` e tooltips de fonte, dreno, fundo do tanque e pré-carga (PT e EN) reescritos. O solver segue manométrico em bar; arquivos salvos guardam o id, então os antigos com `kpa` reabrem em kPag. Este item substitui o esquema descrito na entrada de 2026-11-24. `npm test` 364/364.
- Resolvido em 2026-12-15: código morto removido (pendência 13). `BaseComponente.smoothFirstOrder`, `flowFromBernoulli` (sem chamador nenhum, nem nos testes) e `PipeHydraulics.getConnectionResponseTimeS` não eram usados pelo simulador; o tempo de resposta exibido vem do solver (`responseTimeS = I/Φ'`). Saíram junto `solverLossCoeff`, `MIN_SOLVER_LOSS_COEFF`, imports sem uso e o teste que só cobria `smoothFirstOrder`. `npm test` 371/371.
- Resolvido em 2026-12-15: leitor ZIP do importador DWSIM lê pelo diretório central (pendência 12). Um `.dwxmz` gravado em streaming (bit 3, data descriptor) tem tamanho 0 no local header, e a varredura antiga lia 0 bytes. `extractXmlFromZip` localiza o fim do diretório central (aceita comentário no fim), lê método, tamanho comprimido e offset de cada entrada e só usa o local header para achar o início dos dados (o extra field local pode diferir do central). Sem diretório central, cai na varredura antiga; ZIP64 dá erro claro. Teste novo em `importador-dwsim` com um ZIP em streaming, um `.txt` antes do XML e comentário no fim (falha sem a correção). Revisão do agy: confirmou os offsets da APPNOTE e a remoção do código morto, e achou três problemas no leitor, corrigidos: nome truncado gerava `RangeError` (agora cai no fallback ou dá a mensagem de XML não encontrado), bytes `PK\x05\x06` dentro do comentário enganavam a busca do EOCD (agora o tamanho do comentário precisa fechar no fim do arquivo) e ZIP64 marcado só na entrada dava "corrompido" (agora dá a mensagem de ZIP64). Mais dois testes. `npm test` 374/374; placar DWSIM inalterado (66/71).
- Resolvido em 2026-12-15: característica da válvula por tabela (pendência 6). Novo tipo `table` em `ValvulaLogica`: pontos abertura % × Kv/Kvmáx % (`tabelaCaracteristica`, 2 a 100 pontos, 0–100%, aberturas distintas), interpolação linear por trechos e ponto da ponta fora da faixa. Painel: opção "Tabela (abertura × Kv)" e um textarea com `<label for>` (uma linha por ponto; aceita `;`, tabulação, espaço e vírgula decimal; validado por `InputValidator.validateValveCharacteristicTable`), visível só nesse tipo e bloqueado como os outros parâmetros fora do perfil Personalizado. A tabela vai no snapshot (copiar/colar, desfazer, arquivo; arquivo antigo abre com a reta padrão), é restaurada ao liberar o controle de nível e sai na exportação (coluna nova). Textos PT/EN. Importador: lê `<OpeningKvRelDataTableX>`/`<…Y>` (listas de `<Item>`, cultura invariante, formato do XMLSerializer do DWSIM). **Bug do DWSIM documentado** em `Equacoes_e_Fisica_GAAP.md` (seção 3): o `Valve.vb` interpola `RationalWithoutPoles(X, X)` e ignora a coluna Kv, então lá a tabela vira linear; o GAAP usa a coluna Kv e o importador avisa que a vazão vai diferir. Testes novos em `valvula-tabela.test.mjs` e `importador-dwsim`. Revisão do agy: confirmou o bug do DWSIM na fonte (inclusive que, com 2 pontos ou mais, a tabela dá sempre linear) e apontou, corrigidos: nomes dos métodos do `Valve.vb` trocados na doc (424 é `RunDynamicModel`, 1046 é `Calculate`), os 3,9%/18,5% da doc eram da Floater-Hormann e não da linear do GAAP (4,0%/20,0%), tabela inválida de arquivo editado à mão era regravada (agora o snapshot normaliza), o alerta de saturação ignorado não reabria ao editar só os pontos (a assinatura inclui a tabela) e o cabeçalho exportado em inglês saía misturado (coluna renomeada para `Tabela da característica (%)`). Sem teste automatizado: o `bind` do textarea (eventos de DOM). `npm test` 384/384; placar DWSIM inalterado (66/71).

Resolvido em 2026-12-15: potência de eixo da bomba no shutoff (pendência 10). `BombaLogica` ganhou a curva de potência $P_{eixo} = P_{hid}/\eta_{base} + P_0(1 - Q/Q_{BEP})^2$, com $P_0$ = `potenciaShutoffFracao` × $P_{BEP}$ (padrão 0,45; 0 reproduz o modelo antigo e o DWSIM), e a eficiência reportada virou $P_{hid}/P_{eixo}$ (0 no shutoff, $\eta_{max}$ no BEP). O solver calcula o aquecimento pelas perdas, $\Delta T = (P_{eixo} - P_{hid})/(\dot m c_p)$, só para aviso, e emite `pump_shutoff` (ligada sem vazão) e `pump_low_flow_heating` (NPSHa do líquido aquecido abaixo do NPSHr). Painel (campo na aba Avançado e leitura do aquecimento), cópia/arquivo, exportação de dados, exportação de curvas para o DWSIM (P(0) = P_0) e importação (fração lida da curva de potência do DWSIM) acompanham. Comparado com o `Pump.vb`: lá, com vazão zero, potência e aquecimento são zerados e o NPSH só é exibido, sem comparar com o NPSHr. Testes em `bomba-shutoff.test.mjs` e `importador-dwsim`. Revisão do agy, corrigido: ΔT = Infinity no shutoff disparava o `InvariantChecker` (agora `null`); a coluna de condição térmica não traduzia o valor em inglês; o aviso de shutoff aparecia com P0 = 0 (fração 0 ou ΔP fixo); o estado térmico ficava velho ao editar com a simulação pausada ou após o reset hidráulico; o NPSHa aquecido ignorava a carga cinética do modo realista; ΔT usava a carga sem cavitação; fração inválida de arquivo editado à mão não era saneada; o importador lia P_BEP na ponta da tabela quando o BEP ficava fora dela; η(0) = 0 exportada faria o `Pump.vb` lançar erro (η <= 0) em vazões perto de zero (agora piso de 0,1% só nesse ponto); o comentário do exportador dizia Floater-Hormann d = 0, mas o `Pump.vb` atual usa d = 1. Decisão do usuário: arquivos salvos antes da mudança abrem no estado em que foram salvos (fração 0, sem P0); bombas novas e importadas usam 45%.

Decidido em 2026-12-15: gravidade (pendência 11). O GAAP mantém g = 9,81 m/s² em todo o código; o DWSIM mistura 9,8 (`Tank.vb` e `FlowPackageBaseClass.vb`, usado pelo `Pipe.vb`) e 9,81 (`Pump.vb`), e a diferença na carga estática é de 0,1%. Sem mudança de código.

Resolvido em 2026-12-15: separação permanente abaixo da pressão de vapor (pendência 16, opção B). Novo estado ativo `vaporFloor` no `GlobalHydraulicSolver` (`updateVaporFloors`): nó interno que a solução monofásica levaria abaixo de P_vap sem ser por inércia fica preso em P_vap, e os ramos de jusante recebem a vazão que chega (reaproveita o `appliedCapLps` dos tetos do vaso). Antes, um sifão com crista 12 m acima do tanque escoava 23,8 L/s com −0,55 bar absoluto na crista; agora para (vazão zero) e com 9 m a vazão cai de 24,4 para 11,6 L/s. Ficam fora a sucção de bomba (fator de cavitação) e a ebulição térmica (nenhuma fronteira acima da P_vap do nó), que segue com o aviso; o flash completo virou a pendência 19 (cenário C). Aviso `global_vapor_floor`. Revisão do agy, corrigido: piso em cascata perdia massa (a vazão imposta de montante não entrava na conta); `releaseConflictingCaps` soltava o ramo sem desligar o piso e o conjunto ativo ciclava (dreno monitor, vaso travado); piso antes de bomba ciclava em todos os passos; o critério de fronteira varria a planta inteira (um tanque desconexo ligava o piso numa ilha em vácuo) e não distinguia aquecimento no caminho; numa bifurcação a divisão congelava a proporção monofásica; o perfil do cano em queda livre descia abaixo do vácuo. Ficou como limite conhecido: na partida de sifão com canos longos, a cavidade inercial pode abrir antes do piso (comportamento anterior). Testes em `piso-vapor.test.mjs` (7); `npm test` 401/401 e placar DWSIM inalterado (66/71).

Resolvido em 2026-12-15: removida a opção `considerarPerdaEstrangulamento` da válvula (pendência 7). Ela somava $(1/f - 1)$ ao K por cima do Kv efetivo $K_v \cdot f(x)$, que já representa o estrangulamento, e contava a perda duas vezes. Saíram o campo, o setter, a caixa do painel e o tooltip (PT/EN), as colunas 'Perda de estrangulamento ativa' e 'K de estrangulamento aplicado' da exportação, o campo do importador DWSIM e o preenchimento v1 (`FlowchartPersistence`). Arquivos antigos que tinham a opção ligada (inclusive os v1 sem o campo, que a ligavam por padrão) passam a abrir sem a perda extra, com mais vazão na válvula parcialmente aberta; o campo gravado é ignorado ao abrir.

Resolvido em 2026-12-15: balanço térmico do trocador com cavidade na porta de entrada (pendência 17). `TrocadorCalorLogico.getVazaoCorrenteLps` usa a vazão interna da corrente (`vazaoInternaPorCorrente`, gravada pelo solver quando há cavidade numa porta) em vez da vazão do cano de entrada; sem cavidade, segue a do cano. Medido na partida de um sifão com o trocador (K = 0) na crista: cavidade em `in1`, cano trazendo 0,55 L/s e 1,81 L/s atravessando; antes a carga térmica era calculada com 0,55. Achado junto: com só uma corrente ligada na planta, o reset parcial (`resetEstadoHidraulicoStream`) não descartava a cavidade e a vazão interna antigas, e depois do colapso o `InvariantChecker` acusava `BALANCO_PASSANTE` em todos os passos; o trocador agora limpa as duas por corrente no reset. Teste em `separacao-coluna.test.mjs`.

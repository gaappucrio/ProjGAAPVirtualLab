# Pendências

Itens que ainda não têm uma decisão fechada. Cada um diz por que está parado e o que destrava.

Origem: revisão de fidelidade ao DWSIM de 2026-11-26.

## Bloqueados por falta de arquivo do DWSIM

| # | Pendência | O que destrava |
|---|---|---|
| 1 | **Modelo dinâmico do trocador de calor.** O GAAP usa ε-NTU com atraso de 1ª ordem (τ = V/Q). O `HeatExchanger.vb` (`RunDynamicModel`) usa volumes de acúmulo por lado e `Q = U·A·LMTD·timestep`, onde a LMTD é calculada entre as entradas e as temperaturas dos volumes, então o resultado depende do passo. Ainda não sabemos o quanto os dois divergem na prática. | Uma planta `.dwxmz` com trocador rodada em modo dinâmico, com os resultados salvos. |
| 2 | **Energia no transiente do trocador.** Durante o transiente, o calor perdido pelo lado quente não é igual ao ganho pelo frio, porque cada saída tem seu próprio atraso. Com um lado parado, o duty fica 0. O conserto depende da decisão do item 1. | Item 1. |
| 3 | **Conversão Kr ↔ K do trocador no importador.** O DWSIM usa `ΔP = (W/Kr)²` por lado (`KrHot`, `KrCold`). | Uma planta `.dwxmz` com trocador. |
| 4 | **Conversão dos ganhos do PID no importador.** O DWSIM normaliza o erro pelo setpoint (`BaseSP`) e calcula a saída como `OutputAbs = (1 ∓ Output)·BaseSP`. Os ganhos não são equivalentes aos do GAAP. | Uma planta `.dwxmz` com PID ativo e o histórico do controlador. |
| 5 | **Validador compara com o modo estacionário.** O tanque agora é importado aberto, como no modo dinâmico do DWSIM (`Tank.vb`: P_saída = 101325 + ρ·g·nível). Os resultados salvos nos dois `.dwxmz` de `Testes/plantas dwsim/` são do modo estacionário (confirmado em 2026-11-26: tanque passante a 4,31 barg), onde `P2 = Pi − ΔP`. Por isso o placar caiu de 51/81 para 39/81: as linhas do tanque e as vazões a jusante não batem. | Salvar as mesmas plantas rodadas em modo dinâmico até o regime, para o validador comparar com a referência certa. |

## Aguardando revisão independente

Mudanças de 2026-12-15 que passaram em `npm test` (402/402), no `validar:dwsim` (66/71, inalterado) e no build, mas ainda não tiveram uma revisão por outro agente ou pessoa (a cota do agy acabou). Detalhes de cada uma em `REFACTORING_SUMMARY.md`.

| Mudança | Onde olhar | O que conferir |
|---|---|---|
| **Piso de pressão de vapor (pendência 16, opção B), depois das correções da 1ª revisão.** A 1ª revisão (agy) achou cascata perdendo massa, ciclo com `releaseConflictingCaps`, ciclo com bomba a jusante, critério de fronteira global e sem distinção térmica, bifurcação e perfil do cano abaixo do vácuo; tudo foi corrigido. Falta revisar as correções. | `GlobalHydraulicSolver.js`: `updateVaporFloors`, `releaseVaporFloor`, `vaporFloorBoundaryGroups`, `inspectVaporFloorDownstream`, `restoreVaporFloorFlows`, `pumpHasOpenSupply`, `isStructurallyFlatLink`, `activeSetSignature`, `writeConnectionStates`. Testes em `piso-vapor.test.mjs`. | Regressões das correções; convergência do conjunto ativo (sem `global_status_not_settled`); massa fechando em cascata; vaso fechado real travado (não testado); a limitação conhecida da partida de sifão com canos longos (cavidade inercial abre antes do piso). |
| **Remoção da opção `considerarPerdaEstrangulamento` da válvula (pendência 7).** | `ValvulaLogica.js`, painel e `PropertyLiveUpdater`, `ClipboardController`, `SimulationDataExporter`, `LanguageManager` (PT/EN), `DwsimImporter`, `FlowchartPersistence`, `ValveSizingDiagnostics`. | Nenhuma referência restante; arquivos antigos com o campo abrem sem erro (o campo é ignorado); i18n PT/EN em sincronia. |
| **Trocador com cavidade na porta de entrada (pendência 17).** | `TrocadorCalorLogico.js`: `getVazaoCorrenteLps` e `resetEstadoHidraulicoStream`. Teste em `separacao-coluna.test.mjs`. | Balanço térmico com a vazão interna; limpeza do estado antigo no reset parcial; efeito em trocador com as duas correntes ligadas. |

## Sem decisão ou para depois

| # | Pendência | Observação |
|---|---|---|
| 8 | **Massa térmica da parede do trocador.** O DWSIM também não tem: o `HeatExchanger.vb` (`RunDynamicModel`, branch `windows`) só acumula um volume de fluido por lado ("Volume for Cold/Hot Fluid", linhas 388-389), sem propriedade de parede. Não muda o regime permanente. | **Fora do escopo didático por enquanto (decisão de 2026-12-15); rever depois.** Seria recurso próprio do GAAP, sem referência no DWSIM para validar. |
| 9 | **Atraso de transporte nos canos.** No DWSIM o `Pipe.vb` tem modelo dinâmico só na versão Debug (`SupportsDynamicMode = True` dentro de `#If DEBUG`, linhas 65-77; `False` na Release): divide o cano em incrementos com acúmulo (`AccumulationStreams`) e o conteúdo avança a cada passo, o que dá atraso com mistura entre trechos. Não muda o regime permanente. | **Fora do escopo didático por enquanto (decisão de 2026-12-15); rever depois.** Se for feito, o modelo de incrementos do DWSIM (Debug) serve de base. |
| 14 | **Colapso da cavidade sem fluxo reverso.** A separação de coluna (DVCM) fecha a cavidade dentro do passo, mas os ramos são unidirecionais, então a sobrepressão do colapso (onda de retorno) fica subestimada. | **Fora do escopo didático (decisão de 2026-12-15).** Limite aceito: só afeta o pico transitório do colapso; o regime permanente não muda. |
| 15 | **Pico de sobrepressão de coluna rígida cresce quando dt → 0 em fechamento instantâneo.** Falta um teto de Joukowsky (onda elástica, ΔP = ρ·a·Δv), pois a coluna é tratada como rígida. Só aparece com tempo de curso da válvula (ou rampa da bomba) zerado; não afeta o regime permanente. | **Fora do escopo didático (decisão de 2026-12-15).** O teto foi implementado e revertido: o foco do simulador é o regime permanente. |
| 18 | **Fechamento total da válvula não gera golpe de aríete.** Com a válvula indo a 0% num passo, o ramo fecha por status e a vazão vai a zero sem termo de inércia: a pressão de montante fica na da fonte. | **Fora do escopo didático (decisão de 2026-12-15).** Transiente momentâneo; o regime com a válvula fechada está correto. |
| 19 | **Flash e escoamento bifásico (cenário C).** O piso de vapor (2026-12-15) cobre a ruptura de coluna mecânica (sifão, crista alta). Falta a vaporização térmica: líquido aquecido acima da saturação (trocador em vácuo, fluido quente) segue monofásico com `global_below_vapor_pressure`. Modelar exigiria fração de vapor por balanço de entalpia (calor latente por fluido), queda de temperatura no flash, densidade do vapor e perda de carga bifásica (homogênea ou Beggs-Brill, como o `Pipe.vb` do DWSIM). | Futuro: fora do curto prazo. |

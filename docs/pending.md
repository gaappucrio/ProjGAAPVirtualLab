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

## Sem decisão ou para depois

| # | Pendência | Observação |
|---|---|---|
| 6 | **Característica `DataTable` da válvula.** Hoje o importador cai para linear e avisa. | Implementar a interpolação da tabela do DWSIM. |
| 7 | **Opção `considerarPerdaEstrangulamento` da válvula.** Ela soma `(1/f − 1)` por cima do Kv efetivo, que já representa o estrangulamento, então conta a perda duas vezes. O padrão é desligado. | Decidir entre remover a opção ou mantê-la rotulada como "extra didático". |
| 8 | **Massa térmica da parede do trocador.** | Item aberto desde a migração de 2026-10. |
| 9 | **Atraso de transporte nos canos.** | Item aberto desde a migração de 2026-10. |
| 10 | **Potência de eixo da bomba no shutoff.** Precisa refazer o modelo H(Q). | Item aberto desde a migração de 2026-10. |
| 11 | **Gravidade.** O GAAP usa g = 9,81 e o `Pipe.vb`/`Tank.vb` usam 9,8 (diferença de 0,1% na carga estática). | Decidir se vale igualar. |
| 14 | **Colapso da cavidade sem fluxo reverso.** A separação de coluna (DVCM) fecha a cavidade dentro do passo, mas os ramos são unidirecionais, então a sobrepressão do colapso (onda de retorno) fica subestimada. | Decidir se vale modelar o fluxo reverso na cavidade ou aceitar o limite. |
| 15 | **Pico de sobrepressão de coluna rígida cresce quando dt → 0 em fechamento instantâneo.** Falta um teto de Joukowsky (onda elástica, ΔP = ρ·a·Δv), pois a coluna é tratada como rígida. Só aparece com tempo de curso da válvula (ou rampa da bomba) zerado; não afeta o regime permanente. | **Fora do escopo didático (decisão de 2026-12-15).** O teto foi implementado e revertido: o foco do simulador é o regime permanente. |
| 16 | **Separação permanente (sifão, fluido quente) segue monofásica com aviso.** O gate inercial só abre a cavidade por desaceleração; sub-Pv estática ou térmica continua com `global_below_vapor_pressure`. | Decidir se vale modelar o flash/ebulição estática. |
| 17 | **Balanço térmico do trocador com cavidade na porta de entrada.** Usa a vazão dos canos, não a vazão interna da corrente (`vazaoInternaPorCorrente`). | Passar a vazão interna ao balanço térmico, se o caso aparecer. |
| 18 | **Fechamento total da válvula não gera golpe de aríete.** Com a válvula indo a 0% num passo, o ramo fecha por status e a vazão vai a zero sem termo de inércia: a pressão de montante fica na da fonte. | **Fora do escopo didático (decisão de 2026-12-15).** Transiente momentâneo; o regime com a válvula fechada está correto. |

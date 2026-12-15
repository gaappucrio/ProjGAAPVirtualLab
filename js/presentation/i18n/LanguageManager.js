const LANGUAGE_STORAGE_KEY = 'gaap-lab-language';
const DEFAULT_LANGUAGE = 'pt';
const SUPPORTED_LANGUAGES = new Set(['pt', 'en']);

const TOOLTIP_TEXTS = {
    pt: {
        unidades: {
            painel: 'Configura as unidades exibidas e editadas no painel.',
            resumoSi: 'Padrão: bar (absoluta), m³/h, m, m³ e °C.',
            categorias: {
                pressure: {
                    label: 'Pressão',
                    hint: 'Unidade usada para exibir e editar pressão. Sem sufixo = absoluta (padrão; soma a pressão atmosférica); sufixo g = manométrica (kPag, barg, psig, atmg, kgf/cm²g).'
                },
                flow: {
                    label: 'Vazão',
                    hint: 'Unidade usada para exibir e editar vazão.'
                },
                massFlow: {
                    label: 'Vazão mássica',
                    hint: 'Unidade usada para exibir e editar vazão mássica (fonte).'
                },
                molarFlow: {
                    label: 'Vazão molar',
                    hint: 'Unidade usada para exibir e editar vazão molar (fonte).'
                },
                length: {
                    label: 'Comprimento',
                    hint: 'Unidade usada para exibir e editar comprimentos e cotas.'
                },
                volume: {
                    label: 'Volume',
                    hint: 'Unidade usada para exibir e editar volumes e capacidades.'
                },
                temperature: {
                    label: 'Temperatura',
                    hint: 'Unidade usada para exibir e editar temperatura.'
                }
            }
        },
        painel: {
            tagComponente: 'Identificação visual do equipamento no diagrama.',
            estadoVazio: 'Clique em um componente ou em um Cano para editar os parâmetros físicos da planta.',
            alertaSaturacao: 'Aviso exibido quando a saída do tanque limita o controle de nível no ponto de ajuste configurado.',
            aplicarAjusteSaturacao: 'Aplica um dimensionamento didático na bomba a montante. O set point automático continua atuando somente nas válvulas.'
        },
        fluido: {
            velocidadeSimulacao: 'Multiplicador de tempo da simulação física.',
            preset: 'Seleciona um conjunto típico de propriedades físicas do fluido.',
            nome: 'Nome exibido para o fluido operante atual.',
            densidade: 'Massa específica do fluido usada nas equações hidráulicas.',
            viscosidade: 'Viscosidade dinâmica usada para Reynolds e perdas por atrito.',
            calorEspecifico: 'Calor específico usado em balanços térmicos como o trocador de calor.',
            temperatura: 'Temperatura do fluido operante para referência do caso.',
            pressaoVapor: 'Pressão de vapor absoluta usada no cálculo de cavitação.',
            pressaoAtmosferica: 'Pressão atmosférica absoluta usada como referência externa.',
            massaMolar: 'Massa molar do fluido (g/mol = kg/kmol), usada para converter a vazão molar da fonte. Vazio = não definida (vazão molar indisponível).'
        },
        conexao: {
            titulo: 'Conexão',
            Cano: 'Mostra o componente de origem e o componente de destino conectados por este Cano.',
            diametro: 'Diâmetro hidráulico interno usado para calcular a área de escoamento.',
            vazaoAtual: 'Vazão efetivamente resolvida no Cano no instante atual da simulação.',
            vazaoAlvo: 'Vazão estimada antes da dinâmica transitória do Cano suavizar a resposta.',
            deltaPTrecho: 'Queda de pressão calculada entre a origem e o destino do Cano.',
            comprimentoTotal: 'Comprimento hidráulico total usado no cálculo (o comprimento digitado no cano; com altura relativa, ao menos o desnível).',
            desnivel: 'Desnível entre a porta de origem e a de destino do Cano (positivo = desce). Só entra no cálculo com a Altura relativa ligada; no fluxograma, 80 px = 1 m.',
            comprimento: 'Comprimento do cano digitado pelo usuário. Padrão 0 m: cano ideal, sem perda de carga por comprimento, como uma corrente do DWSIM.',
            rugosidade: 'Rugosidade absoluta da parede interna do Cano.',
            perdaLocal: 'Perda localizada adicional causada por curvas, acessórios ou singularidades.',
            velocidadeProjeto: 'Velocidade média desejada para dimensionar o diâmetro sugerido pela equação de continuidade.',
            vazaoProjeto: 'Vazão usada somente como base de dimensionamento para calcular o diâmetro sugerido na velocidade desejada. Ela não força nem limita a vazão real da rede.',
            usarVazaoAtualProjeto: 'Copia a vazão atual ou alvo do Cano para a base de dimensionamento. O valor capturado não vira condição de contorno da simulação.',
            diametroSugerido: 'Diâmetro calculado por d = sqrt(4Q / (pi v)), usando a vazão atual ou alvo do Cano e a velocidade de projeto.',
            aplicarDiametroSugerido: 'Aplica o diâmetro sugerido ao Cano para aproximar a velocidade de projeto configurada.',
            velocidade: 'Velocidade média do fluido dentro do Cano, calculada a partir da vazão e da área interna.',
            reynolds: 'Número adimensional usado para identificar se o escoamento está laminar, transicional ou turbulento.',
            fatorAtritoDarcy: 'Fator de atrito usado na equação de Darcy-Weisbach para estimar perdas distribuídas.',
            regime: 'Classificação do escoamento com base no número de Reynolds.',
            tempoResidencia: 'Tempo estimado para o volume interno do Cano ser atravessado pela vazão atual.',
            respostaHidraulica: 'Tempo característico usado para suavizar a variação de vazão no Cano.',
            temperaturaFluido: 'Temperatura atual do fluido que escoa neste Cano.'
        },
        componentes: {
            sourcePressure: 'Pressão disponível na fronteira de entrada da planta (absoluta, salvo nas unidades com sufixo g, que são manométricas). Abaixo da atmosfera é vácuo, até o zero absoluto.',
            sourceFlow: 'Limite máximo de vazão que a fonte consegue entregar, na grandeza escolhida em "Especificar vazão por". 0 = fonte fechada (não entrega vazão).',
            sourceFlowMode: 'Grandeza em que a vazão máxima é especificada. Mássica ou molar: o valor digitado fica fixo e a vazão volumétrica é recalculada com a densidade (e a massa molar) do fluido de entrada. Molar exige massa molar no fluido.',
            sourceFlowEquivalent: 'Vazão máxima atual convertida para esta grandeza com as propriedades do fluido de entrada.',
            sourceCurrentFlow: 'Vazão atualmente entregue pela fonte.',
            sinkPressure: 'Contrapressão imposta pela fronteira de saída, depois da perda de entrada do dreno (absoluta, salvo nas unidades com sufixo g, que são manométricas). Abaixo da atmosfera é vácuo, até o zero absoluto.',
            sinkCurrentFlow: 'Vazão atualmente absorvida pela saída.',
            sinkFluid: 'Fluido atualmente recebido na saída.',
            sinkFluidTemperature: 'Temperatura do fluido recebido nesta saída.',
            sinkFinalPressure: 'Pressão calculada no ponto final da rede, imediatamente antes da perda de entrada desta saída.',
            sinkPressureMode: 'Imposta: a saída fixa a contrapressão informada. Calculada (monitor): a fonte está no teto de vazão e não há tanque no caminho, então a pressão da saída é resultado da rede; o valor informado vira o limite abaixo do qual a saída volta a impor a contrapressão.',
            sinkEntryPressureDrop: 'Queda de pressão entre o ponto final da rede e a contrapressão imposta pela saída.',
            sinkEntryK: 'Coeficiente de perda localizado na entrada da saída/dreno, aplicado à velocidade do cano (como um acessório do cano no DWSIM). Explica a diferença entre a pressão final da rede e a contrapressão imposta.',
            nozzleGeometry: 'Experimento: o bocal passa a ter diâmetro próprio. As perdas do bocal usam a velocidade no bocal e a mudança brusca de seção entre o cano e o bocal soma a perda de transição (Borda-Carnot na expansão, 0,5·(1 − A2/A1) na contração), mesmo com K = 0 ou com as perdas nos bocais desligadas. Desligado, como no DWSIM, as perdas usam a velocidade do cano.',
            nozzleDiameter: 'Diâmetro interno do bocal, usado só quando a geometria do bocal está ativa.',
            pumpDrive: 'Comando percentual aplicado ao acionamento da bomba.',
            pumpCurveMode: 'Curva: carga e eficiência variam com a vazão (parábola). ΔP fixo: a bomba entrega sempre o mesmo aumento de pressão com eficiência constante, como o DWSIM fora do modo Curves (Delta P, Pressão de saída, Potência).',
            pumpFlow: 'Vazão nominal máxima no ponto de projeto da bomba.',
            pumpPressure: 'Carga ou pressão máxima gerada na condição de vazão zero.',
            pumpEfficiency: 'Eficiência hidráulica máxima esperada perto do ponto de melhor eficiência.',
            pumpRamp: 'Tempo de resposta do acionamento da bomba até atingir o novo comando.',
            pumpNpshr: 'NPSH Requerido (NPSHr) nominal da bomba. Este valor indica a energia mínima necessária na sucção para evitar cavitação quando a bomba opera a 100% de acionamento na sua vazão máxima de projeto.',
            pumpCurve: 'Curva nominal da bomba mostrando carga, eficiência e NPSHr em função da vazão.',
            pumpCurrentFlow: 'Vazão atual de operação da bomba.',
            pumpPressureIncrease: 'Aumento de pressão efetivamente gerado pela bomba no ponto de operação atual.',
            pumpSuctionPressure: 'Pressão medida na entrada da bomba.',
            pumpDischargePressure: 'Pressão medida na saída da bomba.',
            pumpEffectiveDrive: 'Acionamento realmente aplicado após a dinâmica de rampa da bomba. Pode diferir do comando quando há transição.',
            pumpCurrentNpsha: 'NPSH disponível nas condições atuais de sucção.',
            pumpCurrentNpshr: 'NPSH requerido pela bomba no ponto de operação atual, considerando a vazão e o acionamento.',
            pumpNpshMargin: 'Diferença entre o NPSH disponível no sistema e o NPSH requerido pela bomba. Valores positivos indicam maior folga contra cavitação.',
            pumpNpshCondition: 'Resumo qualitativo da folga entre NPSHa e NPSHr no instante atual.',
            pumpHydraulicHealth: 'Percentual de desempenho hidráulico restante após possíveis limitações por sucção/cavitação.',
            pumpCurrentEfficiency: 'Eficiência instantânea da bomba no ponto de operação atual.',
            pumpHydraulicPower: 'Potência hidráulica entregue ao fluido: ΔP × Q no ponto de operação atual.',
            pumpShaftPower: 'Potência no eixo: potência hidráulica dividida pela eficiência da parábola, mais as perdas de baixa vazão. Com a bomba ligada e sem vazão (shutoff), vale a potência de shutoff, não zero.',
            pumpShutoffPower: 'Potência que a bomba consome com a descarga fechada, em % da potência no ponto de melhor eficiência (BEP). Bombas radiais costumam ficar abaixo de 50%. Use 0 para o comportamento do DWSIM, que não consome nada sem vazão.',
            pumpLossHeating: 'Quanto o líquido esquenta ao passar pela bomba com as perdas (P_eixo − P_hidráulica)/(ṁ·cp). Só aviso: a temperatura do escoamento não muda. Se o líquido aquecido já não tiver NPSH suficiente, a bomba está abaixo da vazão mínima térmica.',
            valveOpening: 'Posição de abertura desejada para a válvula de controle.',
            valveEffectiveOpening: 'Abertura realmente aplicada após a dinâmica de curso da válvula ou atuação do controlador.',
            valveCv: 'Capacidade intrínseca de vazão da válvula em plena abertura, usando a convenção industrial de Cv. Com o PA ativo, este parâmetro fica bloqueado; o controlador modula somente a abertura.',
            valveFlowCoefficientUnit: 'Escolhe se o coeficiente de vazão será exibido e editado como Cv ou Kv. O solver converte Kv para Cv internamente sem mudar a física da válvula.',
            valveK: 'Perda localizada adicional introduzida pelo corpo e internos da válvula. Com o PA ativo, este parâmetro fica bloqueado; o controlador modula somente a abertura.',
            valveThrottlingLoss: 'Inclui uma penalidade hidráulica extra associada ao estrangulamento por abertura parcial. Desligado por padrão para comparar no estilo Cv/Kv puro do DWSIM/IEC.',
            valveProfile: 'Perfil pronto que ajusta Cv, K, característica, rangeabilidade e tempo de curso como um conjunto coerente.',
            valveProfiles: {
                equal_percentage: 'Igual Porcentagem: usa característica de igual porcentagem e curso mais lento, bom para modulação estável e ajustes delicados perto de baixa abertura.',
                linear: 'Resposta linear: usa crescimento proporcional e tempo de curso intermediário, oferecendo comportamento previsível no meio do curso.',
                quick_opening: 'Abertura rápida: privilegia grande passagem logo no início e curso mais rápido, útil quando a válvula precisa aliviar ou alimentar rapidamente.',
                custom: 'Personalizado: libera os parâmetros individuais para você definir manualmente unidade, Cv/Kv, K, estrangulamento, característica, rangeabilidade e tempo de curso.'
            },
            valveCharacteristic: 'Lei intrínseca que relaciona abertura e capacidade de passagem.',
            valveCharacteristics: {
                equal_percentage: 'Igual porcentagem: cada incremento de abertura aumenta a capacidade em uma proporção parecida. Dá controle fino em baixas aberturas e resposta forte perto de 100%.',
                linear: 'Linear: a capacidade cresce quase proporcionalmente à abertura. É simples de entender e útil quando se deseja resposta uniforme ao longo do curso.',
                quick_opening: 'Abertura rápida: libera grande parte da capacidade logo no início do curso. É indicada para comportamento mais liga/desliga do que igual porcentagem.',
                table: 'Tabela: a capacidade (Kv/Kvmáx) em cada abertura vem dos pontos que você digitar, como a opção DataTable do DWSIM, com interpolação linear entre eles.'
            },
            valveCharacteristicTable: 'Pontos da curva da válvula: abertura (%) e Kv/Kvmáx (%), uma linha por ponto. Mínimo de 2 pontos, valores de 0 a 100% e sem abertura repetida. Dá para colar duas colunas de uma planilha.',
            valveRangeability: 'Razão entre a maior e a menor capacidade controlável da válvula.',
            valveStroke: 'Tempo necessário para a válvula percorrer o curso até a nova posição. Só é usado com "Atuador de bancada real" ligado (rampa).',
            valveActuatorDelay: 'Atraso do atuador (Actuator Delay do DWSIM): tempo morto entre o comando de abertura e a válvula realmente se mover. 0 = abertura instantânea. Não é uma rampa: a posição salta para o comando depois do atraso. Com "Atuador de bancada real" ligado, vale o tempo de curso.',
            valveCurrentFlow: 'Vazão atual na válvula.',
            valveCurrentDeltaP: 'Queda de pressão atual através da válvula.',
            heatExchangerServiceTemperature: 'Temperatura do meio térmico externo que troca calor com a corrente principal.',
            heatExchangerUA: 'Coeficiente global de transferência de calor multiplicado pela área. Valores maiores aproximam a temperatura de saída da temperatura de serviço.',
            heatExchangerInletTemperature: 'Temperatura atual do fluido que entra na Corrente 1.',
            heatExchangerOutletTemperature: 'Temperatura calculada do fluido após a troca na Corrente 1.',
            heatExchangerInletTemperature1: 'Temperatura do fluido que entra na Corrente 1 (in1).',
            heatExchangerOutletTemperature1: 'Temperatura calculada do fluido na saída da Corrente 1 (out1).',
            heatExchangerInletTemperature2: 'Temperatura do fluido que entra na Corrente 2 (in2).',
            heatExchangerOutletTemperature2: 'Temperatura calculada do fluido na saída da Corrente 2 (out2).',
            heatExchangerDeltaT: 'Diferença de temperatura na Corrente 1.',
            heatExchangerDeltaT2: 'Diferença de temperatura na Corrente 2.',
            heatExchangerDuty: 'Potência térmica transferida entre as correntes.',
            heatExchangerFlow: 'Vazão atual na Corrente 1.',
            heatExchangerFlow2: 'Vazão atual na Corrente 2.',
            heatExchangerK: 'Perda localizada adicional do casco, bocais e internos do trocador (corrente 1).',
            heatExchangerK2: 'Perda localizada adicional do casco, bocais e internos do trocador na corrente 2.',
            heatExchangerFactorF: 'Fator de correção F da LMTD (Q = UA·F·LMTD). 1 = contracorrente puro; valores menores representam arranjos multipasse ou de escoamento cruzado, reduzindo o calor trocado.',
            heatExchangerMaxEffectiveness: 'Limite opcional de efetividade térmica (padrão 100%: sem limite, efetividade pelo método NTU). Use valores menores para representar incrustação.',
            heatExchangerHoldupVolume: 'Volume de fluido retido em cada lado do trocador. A temperatura de saída responde com atraso de 1ª ordem, τ = V/Q (tempo de residência), até o regime ε-NTU; 0 L torna a resposta instantânea.',
            heatExchangerEffectiveness: 'Efetividade térmica calculada pelo método NTU.',
            heatExchangerPressureDrop: 'Queda de pressão na Corrente 1.',
            heatExchangerPressureDrop2: 'Queda de pressão na Corrente 2.',
            heatExchangerDualStreamAlert: 'Aviso de operação acoplada quando duas correntes estão conectadas ao trocador de calor.',
            heatExchangerServiceTemperatureDisabled: 'Temperatura de serviço desabilitada pois a Corrente 2 está conectada e governa a troca térmica.',
            tankCapacity: 'Volume total útil armazenável no tanque.',
            tankVolume: 'Volume atual de fluido dentro do tanque.',
            tankHeight: 'Altura útil de líquido usada para gerar carga hidrostática.',
            tankInletHeight: 'Elevação vertical do bocal de entrada em relação ao fundo do tanque.',
            tankOutletHeight: 'Elevação vertical do bocal de saída em relação ao fundo do tanque.',
            tankCd: 'Coeficiente de descarga efetivo da saída do tanque.',
            tankNozzleLosses: 'Inclui as perdas singulares dos bocais: 1/Cd² na saída e K = 1 na entrada (energia cinética do jato dissipada no líquido), na velocidade do cano. Desligado (padrão), os bocais não têm perda, como no tanque do DWSIM estacionário.',
            tankLiquidColumn: 'Inclui a coluna de líquido (rho·g·h) na pressão do fundo e dos bocais. Desligado, a pressão do tanque é só a do gás no topo, como no tanque do DWSIM estacionário; um tanque aberto deixa de escoar por gravidade.',
            tankBottomPressure: 'Pressão no fundo do tanque (absoluta, salvo nas unidades com sufixo g, que são manométricas): pressão do gás no topo mais a coluna de líquido (rho·g·h).',
            tankType: 'Aberto: o topo fica à pressão atmosférica e a saída enxerga só a coluna de líquido; cheio, transborda. Fechado: um colchão de gás comprimido (lei de Boyle) pressuriza o vaso, como num tanque hidropneumático.',
            tankPrecharge: 'Pressão do gás com o vaso vazio (absoluta, salvo nas unidades com sufixo g, que são manométricas). Ao encher, o gás é comprimido e a pressão sobe na proporção volume total / volume de gás. Pode ser negativa (vácuo parcial), até −Patm (zero absoluto). Só atua com o toggle "Tanque real" ligado.',
            tankPassthroughNote: 'Tanque real desligado (aba Avançado do painel geral, sem nada selecionado): o vaso fechado é passante, como no estacionário do DWSIM. A pressão de saída é a de entrada, o volume fica constante e a pré-carga, a PSV e o controle de nível não atuam.',
            tankOverflow: 'Vazão que sai pelo ladrão quando o tanque aberto está cheio; a massa continua contabilizada no balanço.',
            tankRelief: 'Válvula de segurança/alívio (PSV) ideal do vaso fechado: quando a pressão do gás atinge este ajuste, ela para de subir e o excedente sai como alívio, contabilizado no balanço. Desligada, o vaso enche até a trava hidráulica (gás no mínimo de 2%) e passa a ver a pressão da rede.',
            tankReliefFlow: 'Vazão que sai pela válvula de alívio (PSV) do vaso fechado; a massa continua contabilizada no balanço.',
            tankLiquidLevel: 'Altura atual do espelho de líquido em relação ao fundo.',
            tankInletFlow: 'Vazão de entrada atual no tanque.',
            tankOutletFlow: 'Vazão de saída atual no tanque.',
            tankResidenceTime: 'Tempo estimado de residência do fluido no tanque, calculado por volume atual dividido pela vazão de saída; se não houver saída, usa a vazão de entrada como estimativa de troca.',
            tankSpActive: 'Liga ou desliga o controlador automático de nível do tanque. Enquanto ativo, o PID modula apenas válvulas e bombas associadas operam fixas em 100%.',
            tankSetpoint: 'Nível desejado para o controlador automático em percentual da capacidade útil.',
            tankKp: 'Ganho proporcional do controlador de nível. Usa erro normalizado: valores na faixa de 2 a 8 costumam modular sem saturar imediatamente.',
            tankKi: 'Ganho integral do controlador de nível. Usa erro acumulado no tempo; aumente com cuidado para evitar oscilação.',
            tankKd: 'Ganho derivativo do controlador de nível. Reage à velocidade de variação do erro; mantenha em 0 para comportamento PI.',
            tankPiController: 'Controle automático do nível do tanque por sinal proporcional, integral e derivativo, atuando somente nas válvulas e mantendo bombas associadas fixas em 100%.'
        }
    },
    en: {
        unidades: {
            painel: 'Configures the units displayed and edited in the panel.',
            resumoSi: 'Default: bar (absolute), m³/h, m, m³, and °C.',
            categorias: {
                pressure: {
                    label: 'Pressure',
                    hint: 'Unit used to display and edit pressure. No suffix = absolute (default; adds atmospheric pressure); g suffix = gauge (kPag, barg, psig, atmg, kgf/cm²g).'
                },
                flow: {
                    label: 'Flow',
                    hint: 'Unit used to display and edit flow.'
                },
                length: {
                    label: 'Length',
                    hint: 'Unit used to display and edit lengths and elevations.'
                },
                volume: {
                    label: 'Volume',
                    hint: 'Unit used to display and edit volumes and capacities.'
                },
                massFlow: {
                    label: 'Mass flow',
                    hint: 'Unit used to display and edit mass flow (source).'
                },
                molarFlow: {
                    label: 'Molar flow',
                    hint: 'Unit used to display and edit molar flow (source).'
                },
                temperature: {
                    label: 'Temperature',
                    hint: 'Unit used to display and edit temperature.'
                }
            }
        },
        painel: {
            tagComponente: 'Visual equipment identifier in the diagram.',
            estadoVazio: 'Click on a component or a pipe to edit the plant physical parameters.',
            alertaSaturacao: 'Warning shown when the tank outlet limits level control at the configured set point.',
            aplicarAjusteSaturacao: 'Applies didactic sizing to the upstream pump. Automatic set point control still actuates valves only.'
        },
        fluido: {
            velocidadeSimulacao: 'Time multiplier for the physical simulation.',
            preset: 'Selects a typical set of fluid physical properties.',
            nome: 'Name displayed for the current operating fluid.',
            densidade: 'Fluid density used in the hydraulic equations.',
            viscosidade: 'Dynamic viscosity used for Reynolds and friction losses.',
            calorEspecifico: 'Specific heat used in thermal balances such as the heat exchanger.',
            temperatura: 'Operating fluid temperature for case reference.',
            pressaoVapor: 'Absolute vapor pressure used in the cavitation calculation.',
            pressaoAtmosferica: 'Absolute atmospheric pressure used as the external reference.',
            massaMolar: 'Fluid molar mass (g/mol = kg/kmol), used to convert the source molar flow. Empty = undefined (molar flow unavailable).'
        },
        conexao: {
            titulo: 'Connection',
            Cano: 'Shows the source and target components connected by this line.',
            diametro: 'Internal hydraulic diameter used to calculate flow area.',
            vazaoAtual: 'Flow effectively resolved in this line at the current simulation instant.',
            vazaoAlvo: 'Estimated flow before the line transient dynamics smooth the response.',
            deltaPTrecho: 'Pressure drop calculated between the line source and target.',
            comprimentoTotal: 'Total hydraulic length used in the calculation, the length typed on the pipe (with relative height, at least the elevation difference).',
            desnivel: 'Elevation difference between the pipe source and destination ports (positive = downhill). It only counts with Relative height on; on the flowchart, 80 px = 1 m.',
            comprimento: 'Pipe length typed by the user. Default 0 m: ideal pipe, no length-based pressure loss, like a DWSIM stream.',
            rugosidade: 'Absolute roughness of the line internal wall.',
            perdaLocal: 'Additional minor loss caused by bends, fittings, or singularities.',
            velocidadeProjeto: 'Average target velocity used to size the diameter suggested by the continuity equation.',
            vazaoProjeto: 'Flow used only as the sizing basis for calculating the suggested diameter at the desired velocity. It does not force or limit the real network flow.',
            usarVazaoAtualProjeto: 'Copies the current or target line flow into the sizing basis. The captured value does not become a simulation boundary condition.',
            diametroSugerido: 'Diameter calculated by d = sqrt(4Q / (pi v)), using the current or target line flow and design velocity.',
            aplicarDiametroSugerido: 'Applies the suggested diameter to this line to approach the configured design velocity.',
            velocidade: 'Average fluid velocity inside the line, calculated from flow and internal area.',
            reynolds: 'Dimensionless number used to identify whether flow is laminar, transitional, or turbulent.',
            fatorAtritoDarcy: 'Friction factor used in the Darcy-Weisbach equation to estimate distributed losses.',
            regime: 'Flow classification based on the Reynolds number.',
            tempoResidencia: 'Estimated time for the current flow to pass through the line internal volume.',
            respostaHidraulica: 'Characteristic time used to smooth flow variation in this line.',
            temperaturaFluido: 'Current temperature of the fluid flowing in this line.'
        },
        componentes: {
            sourcePressure: 'Pressure available at the plant inlet boundary (absolute, except in the g-suffixed units, which are gauge). Below atmospheric is vacuum, down to absolute zero.',
            sourceFlow: 'Maximum flow limit the source can deliver, in the quantity chosen in "Specify flow as". 0 = closed source (delivers no flow).',
            sourceFlowMode: 'Quantity used to specify the maximum flow. Mass or molar: the typed value stays fixed and the volumetric flow is recalculated with the inlet fluid density (and molar mass). Molar requires a fluid molar mass.',
            sourceFlowEquivalent: 'Current maximum flow converted to this quantity with the inlet fluid properties.',
            sourceCurrentFlow: 'Flow currently delivered by the source.',
            sinkPressure: 'Backpressure imposed by the outlet boundary, after the sink inlet loss (absolute, except in the g-suffixed units, which are gauge). Below atmospheric is vacuum, down to absolute zero.',
            sinkCurrentFlow: 'Flow currently absorbed by the outlet.',
            sinkFluid: 'Fluid currently received at the outlet.',
            sinkFluidTemperature: 'Temperature of the fluid received at this outlet.',
            sinkFinalPressure: 'Calculated pressure at the network endpoint, immediately before this outlet inlet loss.',
            sinkPressureMode: 'Imposed: the outlet fixes the entered backpressure. Calculated (monitor): the source is at its flow limit and there is no tank in the path, so the outlet pressure is a network result; the entered value becomes the limit below which the outlet imposes the backpressure again.',
            sinkEntryPressureDrop: 'Pressure drop between the network endpoint and the backpressure imposed by the outlet.',
            sinkEntryK: 'Minor-loss coefficient at the outlet/sink inlet, applied to the pipe velocity (like a pipe fitting in DWSIM). It explains the difference between network final pressure and imposed backpressure.',
            nozzleGeometry: 'Experiment: the nozzle gets its own diameter. Nozzle losses use the nozzle velocity and the sudden change of section between pipe and nozzle adds a transition loss (Borda-Carnot on expansion, 0.5·(1 − A2/A1) on contraction), even with K = 0 or with nozzle losses off. When off, as in DWSIM, losses use the pipe velocity.',
            nozzleDiameter: 'Inner diameter of the nozzle, used only when the nozzle geometry is active.',
            pumpDrive: 'Percentage command applied to the pump drive.',
            pumpCurveMode: 'Curve: head and efficiency vary with flow (parabola). Fixed ΔP: the pump always delivers the same pressure increase at constant efficiency, like DWSIM outside Curves mode (Delta P, Outlet Pressure, Power).',
            pumpFlow: 'Maximum nominal flow at the pump design point.',
            pumpPressure: 'Maximum head or pressure generated at zero-flow condition.',
            pumpEfficiency: 'Maximum hydraulic efficiency expected near the best efficiency point.',
            pumpNpshr: 'Nominal Required NPSH (NPSHr). This value indicates the minimum suction energy needed to avoid cavitation when the pump operates at 100% drive and maximum design flow.',
            pumpRamp: 'Pump drive response time until the new command is reached.',
            pumpCurve: 'Nominal pump curve showing head, efficiency, and NPSHr as a function of flow.',
            pumpCurrentFlow: 'Current pump operating flow.',
            pumpPressureIncrease: 'Pressure increase effectively generated by the pump at the current operating point.',
            pumpSuctionPressure: 'Pressure measured at the pump inlet.',
            pumpDischargePressure: 'Pressure measured at the pump outlet.',
            pumpEffectiveDrive: 'Drive actually applied after pump ramp dynamics. It may differ from the command during transitions.',
            pumpCurrentNpsha: 'NPSH available under current suction conditions.',
            pumpCurrentNpshr: 'NPSH required by the pump at the current operating point, considering flow and drive.',
            pumpNpshMargin: 'Difference between system NPSH available and pump NPSH required. Positive values indicate more cavitation margin.',
            pumpNpshCondition: 'Qualitative summary of the Avaiable NPSH and NPSHr margin.',
            pumpHydraulicHealth: 'Remaining hydraulic performance percentage after possible suction/cavitation limits.',
            pumpCurrentEfficiency: 'Instantaneous pump efficiency at the current operating point.',
            pumpHydraulicPower: 'Hydraulic power delivered to the fluid: ΔP × Q at the current operating point.',
            pumpShaftPower: 'Shaft power: hydraulic power divided by the parabola efficiency, plus the low-flow losses. With the pump running and no flow (shutoff), it is the shutoff power, not zero.',
            pumpShutoffPower: 'Power the pump draws with the discharge closed, as % of the power at the best efficiency point (BEP). Radial pumps are usually below 50%. Use 0 for the DWSIM behavior, which draws nothing without flow.',
            pumpLossHeating: 'How much the liquid heats up through the pump from the losses (P_shaft − P_hydraulic)/(ṁ·cp). Warning only: the flow temperature does not change. If the heated liquid no longer has enough NPSH, the pump is below its thermal minimum flow.',
            valveOpening: 'Desired opening position for the control valve.',
            valveEffectiveOpening: 'Opening actually applied after valve stroke dynamics or controller actuation.',
            valveCv: 'Intrinsic valve flow capacity at full opening, using the industrial Cv convention. With active SP, this parameter is locked; the controller modulates only the opening.',
            valveFlowCoefficientUnit: 'Chooses whether the flow coefficient is displayed and edited as Cv or Kv. The solver converts Kv to Cv internally without changing the valve physics.',
            valveK: 'Additional minor loss introduced by the valve body and internals. With active SP, this parameter is locked; the controller modulates only the opening.',
            valveThrottlingLoss: 'Includes an extra hydraulic penalty associated with partial-opening throttling. It is off by default for DWSIM/IEC-style pure Cv/Kv comparisons.',
            valveProfile: 'Ready-made profile that adjusts Cv, K, characteristic, rangeability, and stroke time as a coherent set.',
            valveProfiles: {
                equal_percentage: 'Fine control: uses an equal-percentage characteristic and slower stroke, good for stable modulation and delicate adjustments near low opening.',
                linear: 'Linear response: uses proportional growth and intermediate stroke time, offering predictable behavior around mid-stroke.',
                quick_opening: 'Quick opening: favors high passage near the beginning and faster stroke, useful when the valve needs to relieve or feed quickly.',
                custom: 'Custom: unlocks the individual parameters so you can manually define unit, Cv/Kv, K, throttling, characteristic, rangeability, and stroke time.'
            },
            valveCharacteristic: 'Intrinsic law relating opening and passage capacity.',
            valveCharacteristics: {
                equal_percentage: 'Equal percentage: each opening increment increases capacity by a similar proportion. It gives fine control at low openings and strong response near 100%.',
                linear: 'Linear: capacity grows almost proportionally to opening. It is simple to understand and useful when uniform response across the stroke is desired.',
                quick_opening: 'Quick opening: releases much of the capacity near the beginning of the stroke. It is suited to behavior closer to on/off than fine control.',
                table: 'Table: the capacity (Kv/Kvmax) at each opening comes from the points you enter, like the DWSIM DataTable option, with linear interpolation between them.'
            },
            valveCharacteristicTable: 'Valve curve points: opening (%) and Kv/Kvmax (%), one line per point. At least 2 points, values from 0 to 100% and no repeated opening. You can paste two columns from a spreadsheet.',
            valveRangeability: 'Ratio between the largest and smallest controllable valve capacity.',
            valveStroke: 'Time required for the valve to travel to the new position. Only used with "Real bench actuator" on (ramp).',
            valveActuatorDelay: 'Actuator delay (DWSIM "Actuator Delay"): dead time between the opening command and the valve actually moving. 0 = instantaneous opening. It is not a ramp: the position jumps to the command after the delay. With "Real bench actuator" on, the stroke time applies instead.',
            valveCurrentFlow: 'Current flow through the valve.',
            valveCurrentDeltaP: 'Current pressure drop across the valve.',
            heatExchangerServiceTemperature: 'Temperature of the external thermal medium exchanging heat with the main stream.',
            heatExchangerUA: 'Overall heat-transfer coefficient times area. Higher values move the outlet closer to the service temperature.',
            heatExchangerInletTemperature: 'Current fluid temperature entering Stream 1.',
            heatExchangerOutletTemperature: 'Calculated fluid temperature after exchange in Stream 1.',
            heatExchangerInletTemperature1: 'Fluid temperature entering Stream 1 (in1).',
            heatExchangerOutletTemperature1: 'Calculated fluid temperature at Stream 1 outlet (out1).',
            heatExchangerInletTemperature2: 'Fluid temperature entering Stream 2 (in2).',
            heatExchangerOutletTemperature2: 'Calculated fluid temperature at Stream 2 outlet (out2).',
            heatExchangerDeltaT: 'Temperature difference across Stream 1.',
            heatExchangerDeltaT2: 'Temperature difference across Stream 2.',
            heatExchangerDuty: 'Thermal power transferred between the streams.',
            heatExchangerFlow: 'Current flow through Stream 1.',
            heatExchangerFlow2: 'Current flow through Stream 2.',
            heatExchangerK: 'Additional minor loss from the shell, nozzles, and internals (stream 1).',
            heatExchangerK2: 'Additional minor loss from the shell, nozzles, and internals on stream 2.',
            heatExchangerFactorF: 'LMTD correction factor F (Q = UA·F·LMTD). 1 = pure counterflow; lower values represent multipass or cross-flow arrangements and reduce the exchanged heat.',
            heatExchangerMaxEffectiveness: 'Optional thermal effectiveness limit (default 100%: no limit, effectiveness from the NTU method). Use lower values to represent fouling.',
            heatExchangerHoldupVolume: 'Fluid volume held on each side of the exchanger. The outlet temperature follows a first-order lag, τ = V/Q (residence time), towards the ε-NTU steady state; 0 L makes the response instantaneous.',
            heatExchangerEffectiveness: 'Thermal effectiveness calculated using the NTU method.',
            heatExchangerPressureDrop: 'Pressure drop across Stream 1.',
            heatExchangerPressureDrop2: 'Pressure drop across Stream 2.',
            heatExchangerDualStreamAlert: 'Coupled operation warning when two streams are connected to the heat exchanger.',
            heatExchangerServiceTemperatureDisabled: 'Service temperature disabled because Stream 2 is connected and governs heat exchange.',
            tankCapacity: 'Total usable volume that can be stored in the tank.',
            tankVolume: 'Current fluid volume inside the tank.',
            tankHeight: 'Useful liquid height used to generate hydrostatic head.',
            tankInletHeight: 'Vertical elevation of the inlet nozzle relative to the tank bottom.',
            tankOutletHeight: 'Vertical elevation of the outlet nozzle relative to the tank bottom.',
            tankCd: 'Effective discharge coefficient of the tank outlet.',
            tankNozzleLosses: 'Includes the nozzle minor losses: 1/Cd² at the outlet and K = 1 at the inlet (jet kinetic energy dissipated in the liquid), at the pipe velocity. When off (default), the nozzles are lossless, like the DWSIM steady-state tank.',
            tankLiquidColumn: 'Includes the liquid column (rho·g·h) in the bottom and nozzle pressures. When off, the tank pressure is only the gas pressure at the top, like the DWSIM steady-state tank; an open tank no longer drains by gravity.',
            tankBottomPressure: 'Pressure at the tank bottom (absolute, except in the g-suffixed units, which are gauge): gas pressure at the top plus the liquid column (rho·g·h).',
            tankType: "Open: the top is at atmospheric pressure and the outlet only sees the liquid column; when full, it overflows. Closed: a compressed gas cushion (Boyle's law) pressurizes the vessel, like a hydropneumatic tank.",
            tankPrecharge: 'Gas pressure with the vessel empty (absolute, except in the g-suffixed units, which are gauge). As it fills, the gas is compressed and the pressure rises in proportion to total volume / gas volume. It can be negative (partial vacuum), down to −Patm (absolute zero). Only acts with the "Real tank" toggle on.',
            tankPassthroughNote: 'Real tank off (Advanced tab of the general panel, with nothing selected): the closed vessel is a pass-through, as in DWSIM steady state. Outlet pressure equals inlet pressure, the volume stays constant and the pre-charge, PSV and level control do not act.',
            tankOverflow: 'Flow leaving through the overflow when the open tank is full; the mass is still accounted for in the balance.',
            tankRelief: 'Ideal pressure safety/relief valve (PSV) of the closed vessel: when the gas pressure reaches this setting it stops rising and the excess leaves as relief, accounted for in the balance. When off, the vessel fills up to the hydraulic lock (gas at the 2% minimum) and then sees the network pressure.',
            tankReliefFlow: 'Flow leaving through the closed vessel relief valve (PSV); the mass is still accounted for in the balance.',
            tankLiquidLevel: 'Current liquid surface height relative to the bottom.',
            tankInletFlow: 'Current inlet flow into the tank.',
            tankOutletFlow: 'Current outlet flow from the tank.',
            tankResidenceTime: 'Estimated fluid residence time in the tank, calculated as current volume divided by outlet flow; if there is no outlet flow, inlet flow is used as a turnover estimate.',
            tankSpActive: 'Turns the automatic tank level controller on or off. While active, the PID modulates valves only and associated pumps run fixed at 100%.',
            tankSetpoint: 'Desired level for the automatic controller as a percentage of usable capacity.',
            tankKp: 'Proportional gain of the level controller. It uses normalized error: values from 2 to 8 usually modulate without immediate saturation.',
            tankKi: 'Integral gain of the level controller. It uses error accumulated over time; increase carefully to avoid oscillation.',
            tankKd: 'Derivative gain of the level controller. It reacts to error rate of change; keep it at 0 for PI behavior.',
            tankPiController: 'Automatic tank level control by proportional, integral, and derivative signal, actuating valves only and keeping associated pumps fixed at 100%.'
        }
    }
};

const TEXTS = {
    pt: {
        tooltips: TOOLTIP_TEXTS.pt,
        toolbar: {
            start: '&#9654; Iniciar Simulação Física',
            pause: '&#9208; Pausar Simulação',
            clear: 'Limpar Área',
            exportData: 'Exportar dados',
            exportDataTitle: 'Exporta dados dos componentes e conexões atuais para tabelas.',
            exportFlowchart: 'Exportar planta',
            exportFlowchartTitle: 'Exporta o fluxograma completo em JSON para reabrir depois.',
            importFlowchart: 'Importar planta',
            importFlowchartTitle: 'Importa um fluxograma completo salvo em JSON.',
            importFlowchartError: 'Nao foi possivel importar o fluxograma.',
            importDwsim: 'Importar DWSIM',
            importDwsimTitle: 'Importa uma simulação do DWSIM (.dwxmz ou .dwxm), traduzindo componentes e conexões para o laboratório.',
            importDwsimChooseTitle: 'Como importar os tanques?',
            importDwsimChooseIntro: 'Escolha como os tanques do arquivo DWSIM entram no laboratório. Só vale para esta importação.',
            importDwsimPassThroughOption: 'Tanque passante (recomendado)',
            importDwsimPassThroughDesc: 'Vaso fechado, como no DWSIM estacionário: a pressão de saída é a de entrada e o volume fica constante. A pré-carga, a PSV e o controle de nível não atuam. Deixe "Tanque real" desligado.',
            importDwsimAtmosphericOption: 'Tanque atmosférico',
            importDwsimAtmosphericDesc: 'Como no DWSIM dinâmico: tanque aberto, o nível sobe e desce e a pressão de saída vem da coluna de líquido.',
            importDwsimCancel: 'Cancelar',
            importDwsimError: 'Não foi possível importar o arquivo DWSIM.',
            importDwsimEmpty: 'Nenhum componente compatível foi encontrado no arquivo DWSIM.',
            importDwsimSuccess: ({ count }) => `Importação DWSIM concluída: ${count} componente(s) criado(s).`,
            importDwsimSkipped: ({ count }) => `${count} componente(s) DWSIM sem equivalente foram ignorado(s).`,
            importDwsimElevationIgnored: ({ pipes = '?', elevationM = 0, headBar = 0 } = {}) => `⚠ Cano ${pipes}: no DWSIM este trecho ${elevationM > 0 ? 'sobe' : 'desce'} ${Math.abs(elevationM).toFixed(2)} m. O comprimento e os acessórios foram importados, mas o desnível não: a pressão depois dele fica ~${headBar.toFixed(3)} bar (água) ${elevationM > 0 ? 'mais alta' : 'mais baixa'} que no DWSIM.`,
            importDwsimElevationHint: 'Para reproduzir o desnível, ligue a Altura Relativa e reposicione os componentes na vertical (80 px = 1 m). Não ligue a Altura Relativa sem reposicionar: as posições vieram do desenho do DWSIM, não das elevações reais.',
            relativeHeight: 'Altura relativa',
            physicalModel: 'Modelo físico',
            physicalModelDescription: 'Opções de modelagem física do simulador. Desligadas, seguem o padrão do DWSIM; ligadas, usam a variante mais próxima de uma bancada real.',
            npshaRealistic: 'NPSHa realista',
            npshaRealisticTitle: 'Desligado (padrão do DWSIM): NPSHa = (P − Pv)/ρg, só a parcela estática. Ligado: soma a carga de velocidade v²/2g na sucção da bomba.',
            benchActuator: 'Atuador de bancada real',
            benchActuatorTitle: 'Desligado (padrão do DWSIM): a válvula responde ao comando na hora ou após o atraso do atuador, e a bomba muda de rotação na hora. Ligado: usa o tempo de curso finito (rampa) das válvulas e a rampa de rotação das bombas.',
            realTank: 'Tanque real (colchão de gás)',
            realTankTitle: 'Só afeta o tanque fechado (o aberto não muda). Desligado (padrão do DWSIM): o tanque fechado é passante, como no estacionário do DWSIM: a pressão de saída é a de entrada, o volume fica constante e a pré-carga, a PSV e o controle de nível não atuam. Ligado: vaso com colchão de gás (Boyle) a partir da pré-carga, com PSV e nível variável.',
            transientState: 'Regime transiente',
            overflowState: ({ items }) => `⚠ Perda de massa · ${items}`,
            overflowItem: ({ tag, flow }) => `${tag} transborda ${flow}`,
            reliefItem: ({ tag, flow }) => `${tag} alivia ${flow} pela PSV`,
            overflowTitle: 'O tanque está cheio e o excedente sai pelo ladrão (ou pela PSV, no vaso fechado). As vazões podem estar estáveis, mas a entrada é maior que a saída: aumente a capacidade de saída (abra a válvula, encurte ou aumente o cano) ou reduza a entrada.',
            steadyStateSince: ({ time }) => `Regime permanente · desde t = ${time} s`,
            steadyStateTitle: ({ hold }) => `Regime permanente: vazões, volumes dos tanques e temperaturas variando menos que 0,001 por segundo (L/s², L/s e °C/s) durante ${hold} s seguidos.`,
            transientDominant: ({ label, variable }) => `Maior variação agora: ${variable} em ${label}.`,
            steadyStateVariable: {
                flow: 'vazão',
                volume: 'volume',
                temperature: 'temperatura'
            },
            language: 'Inglês',
            languageTitle: 'Alterna os textos do laboratório entre português e inglês.',
            themeLightTitle: 'Ativar modo escuro',
            themeDarkTitle: 'Ativar modo claro',
            heightEnabled: 'Desníveis entre componentes afetam a pressão e a vazão.',
            heightDisabled: 'Modo sem altura relativa: a bomba perde utilidade para vencer desníveis.'
        },
        chart: {
            expand: '⛶ Expandir',
            close: '✕ Fechar',
            closeChart: '✖ Fechar Gráfico',
            head: 'Carga',
            efficiency: 'Eficiência',
            operation: 'Operação',
            flow: 'Vazão',
            volume: 'Volume',
            pressure: 'Pressão',
            distance: 'Distância',
            time: 'Tempo',
            currentPoint: 'Ponto atual',
            outsideCurve: 'Fora da curva: exibido no limite do gráfico',
            endpoints: 'Extremos',
            selectMonitorable: 'Selecione um Componente',
            tank: 'Tanque',
            pump: 'Bomba',
            valve: 'Válvula',
            heatExchanger: 'Trocador de calor',
            pipe: 'Cano',
            pipeGroup: 'Perfil de canos',
            component: 'Componente',
            pumpSubtitle: 'Curva: carga, eficiência e NPSHr',
            valveSubtitle: 'Curva: Cv efetivo, Delta P e K equivalente por abertura',
            heatExchangerSubtitle: ({ tempUnit, mode } = {}) => mode === 'thermal'
                ? `Perfil de troca de calor (${tempUnit} × kW)`
                : `Perfil de temperatura (${tempUnit}) ao longo do trocador`,
            heatExchangerPosition: 'Posição no trocador',
            heatExchangerHeatDuty: 'Calor Trocado Q',
            heatExchangerModePosition: 'Perfil Espacial (T × Comprimento)',
            heatExchangerModeThermal: 'Perfil Térmico (T × Q)',
            operatingPointLine: 'Ponto de operação',
            stream1: 'Corrente 1',
            stream2: 'Corrente 2',
            utility: 'Utilidade',
            stream1Inlet: 'Entrada Corrente 1 (in1)',
            stream1Outlet: 'Saída Corrente 1 (out1)',
            stream2Inlet: 'Entrada Corrente 2 (in2)',
            stream2Outlet: 'Saída Corrente 2 (out2)',
            utilityService: 'Temperatura de serviço',
            operatingPoints: 'Pontos de operação',
            temperature: 'Temperatura',
            pipeSubtitle: ({ pressureUnit, lengthUnit }) => `Pressão (${pressureUnit}) ao longo da distância (${lengthUnit})`,
            pipeGroupTitle: ({ count }) => `Perfil de canos (${count} trechos)`,
            pipeGroupLegend: ({ count }) => `${count} trechos de cano`,
            pipeGroupSubtitle: ({ count, pressureUnit, lengthUnit }) => `${count} trechos: pressão (${pressureUnit}) ao longo da distância acumulada (${lengthUnit})`,
            waiting: 'Aguardando gráfico',
            emptyPrimary: 'Clique em um tanque, bomba, válvula, trocador de calor ou Cano para exibir um gráfico.',
            emptySecondary: 'Clique em outro tanque, bomba, válvula, trocador de calor ou Cano para comparar.',
            statusCompare: 'Comparando os itens monitoráveis. Use o x para liberar um slot antes de adicionar outro gráfico.',
            statusOne: 'Clique em outro tanque, bomba, válvula, trocador de calor ou Cano para ocupar o slot livre.',
            statusEmpty: 'Clique em um tanque, bomba, válvula, trocador de calor ou Cano para exibir um gráfico aqui.',
            statusSlotsFull: ({ item }) => `Slots ocupados. Use o x para liberar um slot antes de monitorar ${item}.`,
            effectiveCv: 'Cv efetivo',
            effectiveFlowCoefficient: ({ unit }) => `Coeficiente de vazão efetivo (${unit})`,
            estimatedPressureDrop: 'Delta P estimado',
            equivalentK: 'K equivalente (-)',
            opening: 'Abertura',
            removeChart: 'Remover gráfico do monitoramento',
            exportPumpJson: 'Exportar dados da bomba em JSON',
            exportPumpJsonTitle: 'Exporta a curva e o ponto de operação da bomba em JSON para comparação no DWSIM.',
            resizeMonitor: 'Arraste para ajustar a altura do monitoramento.',
            dragHint: 'Arraste para trocar posição. Solte sobre outro gráfico de cano do mesmo sistema para aglutinar os trechos.',
            badge: ({ count }) => `${count} gráfico${count === 1 ? '' : 's'}`
        },
        visual: {
            capacity: 'Capacidade',
            height: 'Altura',
            elevation: 'Elev.',
            sp: 'PA',
            spActive: 'PA ativo',
            counter: 'Contra',
            parallel: 'Paralelo'
        },
        componentPrefixes: {
            source: 'Entrada',
            sink: 'Sa\u00edda',
            pump: 'P',
            valve: 'V',
            tank: 'T',
            heat_exchanger: 'TC'
        },
        saturation: {
            heightOn: ({ baseInlet, outlet }) => ` Altura relativa ativa: entrada ${baseInlet}, saída ${outlet}.`,
            heightOff: ({ outlet }) => ` Altura relativa desligada: saída estimada no set point (${outlet}).`,
            pressure: ({ setpoint }) => `Para estabilizar no set point de <b>${setpoint}%</b>, o controlador continuará atuando somente na válvula.`,
            noSource: 'O set point automático não altera fontes de entrada.',
            pumps: ({ count }) => ` ${count} bomba(s) a montante ficam fixas em 100%.`,
            valveOnly: 'Sem bomba a montante para dimensionar. Revise manualmente a alimentação, adicione uma válvula de entrada controlável ou aumente a capacidade da saída.',
            pumpLimited: 'Com bomba a montante fixa em 100%, reduzir a pressão da fonte não é uma variável de controle confiável para o PA. O ajuste didático deve dimensionar a bomba ou a planta fora da malha de controle.',
            pumpSizingAvailable: 'Dimensionamento de bomba disponível. A ação ajusta a vazão nominal da bomba para a capacidade física estimada no set point; o PA segue atuando somente nas válvulas.',
            pumpSizing: ({ count, flow, pressure }) => ` Sugestão: dimensionar ${count} bomba(s) para ${flow}/bomba e pressão mínima ${pressure}; o botão aplica esse ajuste didático.`,
            sourceFlowAvailable: 'Ajuste de fonte disponível. A ação reduz a vazão máxima da fonte uma única vez para aproximar a entrada da capacidade física estimada no set point; o PA segue atuando somente nas válvulas.',
            sourceFlowSizing: ({ count, flow }) => ` Sugestão: limitar a vazão máxima de ${count} fonte(s), somando ${flow}, uma única vez; o PA segue só nas válvulas.`,
            message: ({ setpoint, flow, heightText, pumpText, sizingText }) => `Set point <b>${setpoint}%</b> limitado pela saída: vazão máxima estimada <b>${flow}</b>. O PA só modula a válvula; fonte e bomba não são alteradas continuamente.${heightText}${pumpText}${sizingText}`,
            applyOne: 'Dimensionar bomba',
            applyMany: ({ count }) => `Dimensionar ${count} bombas`,
            applySourceOne: 'Ajustar fonte',
            applySourceMany: ({ count }) => `Ajustar ${count} fontes`,
            unavailable: 'Ajuste automático indisponível',
            connectSource: 'O set point automático atua somente nas válvulas.',
            successOne: 'Bomba dimensionada para o limite físico do set point.',
            successMany: ({ count }) => `${count} bombas dimensionadas para o limite físico do set point.`,
            successSourceOne: 'Fonte ajustada para o limite físico do set point.',
            successSourceMany: ({ count }) => `${count} fontes ajustadas para o limite físico do set point.`
        },
        networkDiagnostics: {
            closedLoop: ({ count }) => `Malha fechada detectada em ${count} ilha(s): pressões e vazões são resolvidas simultaneamente pelo solver global.`,
            floatingActive: ({ count }) => `${count} malha(s) fechada(s) sem fonte, dreno ou tanque: as pressões são relativas a uma referência manométrica arbitrária. Use como experimento didático.`,
            floatingPassive: ({ count }) => `${count} malha(s) fechada(s) passiva(s) sem fronteira de pressao: a solucao fisica esperada e vazao zero.`
        },
        common: {
            rangeSeparator: ' a '
        }
    },
    en: {
        tooltips: TOOLTIP_TEXTS.en,
        toolbar: {
            start: '&#9654; Start Physical Simulation',
            pause: '&#9208; Pause Simulation',
            clear: 'Clear Area',
            exportData: 'Export data',
            exportDataTitle: 'Exports current component and connection data to tables.',
            exportFlowchart: 'Export plant',
            exportFlowchartTitle: 'Exports the full flowchart as JSON so it can be reopened later.',
            importFlowchart: 'Import plant',
            importFlowchartTitle: 'Imports a full flowchart saved as JSON.',
            importFlowchartError: 'The flowchart could not be imported.',
            importDwsim: 'Import DWSIM',
            importDwsimTitle: 'Imports a DWSIM simulation (.dwxmz or .dwxm), translating components and connections into the lab.',
            importDwsimChooseTitle: 'How should the tanks be imported?',
            importDwsimChooseIntro: 'Choose how the tanks in the DWSIM file enter the lab. This applies to this import only.',
            importDwsimPassThroughOption: 'Pass-through tank (recommended)',
            importDwsimPassThroughDesc: 'Closed vessel, as in DWSIM steady state: outlet pressure equals inlet pressure and the volume stays constant. Pre-charge, PSV and level control do not act. Keep "Real tank" off.',
            importDwsimAtmosphericOption: 'Atmospheric tank',
            importDwsimAtmosphericDesc: 'As in DWSIM dynamic mode: open tank, the level rises and falls and the outlet pressure comes from the liquid column.',
            importDwsimCancel: 'Cancel',
            importDwsimError: 'The DWSIM file could not be imported.',
            importDwsimEmpty: 'No compatible components were found in the DWSIM file.',
            importDwsimSuccess: ({ count }) => `DWSIM import complete: ${count} component(s) created.`,
            importDwsimSkipped: ({ count }) => `${count} DWSIM component(s) without an equivalent were skipped.`,
            importDwsimElevationIgnored: ({ pipes = '?', elevationM = 0, headBar = 0 } = {}) => `⚠ Pipe ${pipes}: in DWSIM this section ${elevationM > 0 ? 'rises' : 'drops'} ${Math.abs(elevationM).toFixed(2)} m. Length and fittings were imported, but not the elevation: the pressure after it will be ~${headBar.toFixed(3)} bar (water) ${elevationM > 0 ? 'higher' : 'lower'} than in DWSIM.`,
            importDwsimElevationHint: 'To reproduce the elevation, turn on Relative Height and reposition the components vertically (80 px = 1 m). Do not turn on Relative Height without repositioning: the positions came from the DWSIM drawing, not from the real elevations.',
            relativeHeight: 'Relative height',
            physicalModel: 'Physical model',
            physicalModelDescription: 'Physical modeling options of the simulator. Off, they follow the DWSIM default; on, they use the variant closest to a real lab bench.',
            npshaRealistic: 'Realistic NPSHa',
            npshaRealisticTitle: 'Off (DWSIM default): NPSHa = (P − Pv)/ρg, static part only. On: adds the velocity head v²/2g at the pump suction.',
            benchActuator: 'Real bench actuator',
            benchActuatorTitle: 'Off (DWSIM default): the valve responds to the command immediately or after the actuator delay, and the pump changes speed immediately. On: uses the finite stroke time (ramp) of the valves and the speed ramp of the pumps.',
            realTank: 'Real tank (gas cushion)',
            realTankTitle: 'Only affects the closed tank (the open one is unchanged). Off (DWSIM default): the closed tank is a pass-through, as in DWSIM steady state: outlet pressure equals inlet pressure, the volume stays constant and the pre-charge, PSV and level control do not act. On: vessel with a gas cushion (Boyle) from the pre-charge, with PSV and variable level.',
            transientState: 'Transient state',
            overflowState: ({ items }) => `⚠ Mass loss · ${items}`,
            overflowItem: ({ tag, flow }) => `${tag} overflows ${flow}`,
            reliefItem: ({ tag, flow }) => `${tag} relieves ${flow} through the PSV`,
            overflowTitle: 'The tank is full and the excess leaves through the overflow (or the PSV, in a closed vessel). Flows may be steady, but inflow exceeds outflow: increase the outlet capacity (open the valve, shorten or enlarge the pipe) or reduce the inflow.',
            steadyStateSince: ({ time }) => `Steady state · since t = ${time} s`,
            steadyStateTitle: ({ hold }) => `Steady state: flows, tank volumes and temperatures changing less than 0.001 per second (L/s², L/s and °C/s) for ${hold} s in a row.`,
            transientDominant: ({ label, variable }) => `Largest change now: ${variable} at ${label}.`,
            steadyStateVariable: {
                flow: 'flow',
                volume: 'volume',
                temperature: 'temperature'
            },
            language: 'English',
            languageTitle: 'Switches the lab text between Portuguese and English.',
            themeLightTitle: 'Turn on dark mode',
            themeDarkTitle: 'Turn on light mode',
            heightEnabled: 'Height differences between components affect pressure and flow.',
            heightDisabled: 'Without relative height: the pump is less useful for overcoming elevation changes.'
        },
        chart: {
            expand: '⛶ Expand',
            close: '✕ Close',
            closeChart: '✖ Close Chart',
            head: 'Head',
            efficiency: 'Efficiency',
            operation: 'Operation',
            flow: 'Flow',
            volume: 'Volume',
            pressure: 'Pressure',
            distance: 'Distance',
            time: 'Time',
            currentPoint: 'Current point',
            outsideCurve: 'Outside the curve: shown at the chart limit',
            endpoints: 'Endpoints',
            selectMonitorable: 'Select a Component',
            tank: 'Tank',
            pump: 'Pump',
            valve: 'Valve',
            heatExchanger: 'Heat Exchanger',
            pipe: 'Pipe segment',
            pipeGroup: 'Pipe profile',
            component: 'Component',
            pumpSubtitle: 'Curve: head, efficiency, and NPSHr',
            valveSubtitle: 'Curve: effective Cv, Delta P, and equivalent K by opening',
            heatExchangerSubtitle: ({ tempUnit, mode } = {}) => mode === 'thermal'
                ? `Heat exchange profile (${tempUnit} × kW)`
                : `Temperature profile (${tempUnit}) along the exchanger`,
            heatExchangerPosition: 'Position along exchanger',
            heatExchangerHeatDuty: 'Heat duty Q',
            heatExchangerModePosition: 'Spatial Profile (T × Length)',
            heatExchangerModeThermal: 'Thermal Profile (T × Q)',
            operatingPointLine: 'Operating point',
            stream1: 'Stream 1',
            stream2: 'Stream 2',
            utility: 'Utility',
            stream1Inlet: 'Inlet Stream 1 (in1)',
            stream1Outlet: 'Outlet Stream 1 (out1)',
            stream2Inlet: 'Inlet Stream 2 (in2)',
            stream2Outlet: 'Outlet Stream 2 (out2)',
            utilityService: 'Service temperature',
            operatingPoints: 'Operating points',
            temperature: 'Temperature',
            pipeSubtitle: ({ pressureUnit, lengthUnit }) => `Pressure (${pressureUnit}) along distance (${lengthUnit})`,
            pipeGroupTitle: ({ count }) => `Pipe profile (${count} sections)`,
            pipeGroupLegend: ({ count }) => `${count} pipe sections`,
            pipeGroupSubtitle: ({ count, pressureUnit, lengthUnit }) => `${count} sections: pressure (${pressureUnit}) along accumulated distance (${lengthUnit})`,
            waiting: 'Waiting for chart',
            emptyPrimary: 'Click on a tank, pump, valve, heat exchanger, or pipe segment to display a chart.',
            emptySecondary: 'Click on another tank, pump, valve, heat exchanger, or pipe segment to compare.',
            statusCompare: 'Comparing monitorable items. Use x to free a slot before adding another chart.',
            statusOne: 'Click on another tank, pump, valve, heat exchanger, or pipe segment to occupy the free slot.',
            statusEmpty: 'Click on a tank, pump, valve, heat exchanger, or pipe segment to display a chart here.',
            statusSlotsFull: ({ item }) => `Slots are occupied. Use x to free a slot before monitoring ${item}.`,
            effectiveCv: 'Effective Cv',
            effectiveFlowCoefficient: ({ unit }) => `Effective Flow Coefficient (${unit})`,
            estimatedPressureDrop: 'Estimated Delta P',
            equivalentK: 'Equivalent K (-)',
            opening: 'Opening',
            removeChart: 'Remove chart from monitoring',
            exportPumpJson: 'Export pump data as JSON',
            exportPumpJsonTitle: 'Exports the pump curve and operating point as JSON for comparison in DWSIM.',
            resizeMonitor: 'Drag to adjust monitoring height.',
            dragHint: 'Drag to swap position. Drop on another pipe chart from the same system to merge sections.',
            badge: ({ count }) => `${count} chart${count === 1 ? '' : 's'}`
        },
        visual: {
            capacity: 'Capacity',
            height: 'Height',
            elevation: 'Elev.',
            sp: 'SP',
            spActive: 'SP active',
            counter: 'Counter',
            parallel: 'Parallel'
        },
        componentPrefixes: {
            source: 'inlet',
            sink: 'outlet',
            pump: 'P',
            valve: 'V',
            tank: 'T',
            heat_exchanger: 'HX'
        },
        saturation: {
            heightOn: ({ baseInlet, outlet }) => ` Relative height on: inlet ${baseInlet}, outlet ${outlet}.`,
            heightOff: ({ outlet }) => ` Relative height off: outlet estimated at the set point (${outlet}).`,
            pressure: ({ setpoint }) => `To stabilize at a <b>${setpoint}%</b> set point, the controller will keep actuating valves only.`,
            noSource: 'Automatic set point control does not change inlet sources.',
            pumps: ({ count }) => ` ${count} upstream pump(s) stay fixed at 100%.`,
            valveOnly: 'No upstream pump is available for sizing. Manually review feed conditions, add a controllable inlet valve, or increase outlet capacity.',
            pumpLimited: 'With an upstream pump fixed at 100%, reducing source pressure is not a reliable PA control variable. The didactic adjustment should size the pump or plant outside the control loop.',
            pumpSizingAvailable: 'Pump sizing is available. The action adjusts pump nominal flow to the estimated physical capacity at the set point; PA still actuates valves only.',
            pumpSizing: ({ count, flow, pressure }) => ` Suggestion: size ${count} pump(s) for ${flow}/pump and minimum pressure ${pressure}; the button applies this didactic adjustment.`,
            sourceFlowAvailable: 'Source adjustment is available. The action reduces the source maximum flow once to approach the estimated physical capacity at the set point; PA still actuates valves only.',
            sourceFlowSizing: ({ count, flow }) => ` Suggestion: limit the maximum flow of ${count} source(s), summing ${flow}, once; PA still actuates valves only.`,
            message: ({ setpoint, flow, heightText, pumpText, sizingText }) => `Set point <b>${setpoint}%</b> is outlet-limited: estimated maximum flow <b>${flow}</b>. PA only modulates the valve; source and pump settings are not changed continuously.${heightText}${pumpText}${sizingText}`,
            applyOne: 'Size pump',
            applyMany: ({ count }) => `Size ${count} pumps`,
            applySourceOne: 'Adjust source',
            applySourceMany: ({ count }) => `Adjust ${count} sources`,
            unavailable: 'Automatic adjustment unavailable',
            connectSource: 'Automatic set point control actuates valves only.',
            successOne: 'Pump sized to the physical set point limit.',
            successMany: ({ count }) => `${count} pumps sized to the physical set point limit.`,
            successSourceOne: 'Source adjusted to the physical set point limit.',
            successSourceMany: ({ count }) => `${count} sources adjusted to the physical set point limit.`
        },
        networkDiagnostics: {
            closedLoop: ({ count }) => `Closed loop detected in ${count} island(s): pressures and flows are solved simultaneously by the global solver.`,
            floatingActive: ({ count }) => `${count} closed loop(s) without source, sink, or tank: pressures are relative to an arbitrary gauge reference. Treat it as a didactic experiment.`,
            floatingPassive: ({ count }) => `${count} passive closed loop(s) without a pressure boundary: the expected physical solution is zero flow.`
        },
        common: {
            rangeSeparator: ' to '
        }
    }
};

const LEGACY_PT_TO_EN = {
    'Sandbox GAAP - Fronteiras e Fluxo Visual': 'GAAP Sandbox - Boundaries and Visual Flow',
    'Sandbox Modular GAAP - Fronteiras de Controle': 'GAAP Modular Sandbox - Control Boundaries',
    'Abrir tutorial do simulador': 'Open simulator tutorial',
    'Fechar tutorial': 'Close tutorial',
    'Tutorial do Simulador': 'Simulator Tutorial',
    'Adicionar componentes': 'Add components',
    'Abra a paleta lateral, arraste uma entrada, saida, tanque, bomba ou valvula para a area de trabalho.': 'Open the side palette and drag an inlet, outlet, tank, pump, or valve into the workspace.',
    'Abra a paleta lateral, arraste uma entrada, saida, tanque, bomba, valvula ou trocador de calor para a area de trabalho.': 'Open the side palette and drag an inlet, outlet, tank, pump, valve, or heat exchanger into the workspace.',
    'Conectar componentes': 'Connect components',
    'Clique em uma porta de saida e depois em uma porta de entrada para criar o Cano.': 'Click an output port and then an input port to create the line.',
    'Navegar no canvas': 'Navigate the canvas',
    'Use a rolagem do mouse para aproximar ou afastar. Segure Espaco e arraste para mover a visao.': 'Use the mouse wheel to zoom in or out. Hold Space and drag to pan the view.',
    'Editar propriedades': 'Edit properties',
    'Clique em um componente ou Cano para abrir as propriedades no painel lateral.': 'Click a component or line to open its properties in the side panel.',
    'Selecionar varios': 'Select multiple',
    'Clique e arraste em uma area vazia para abrir a selecao azul. Ctrl+clique adiciona ou remove componentes da selecao.': 'Click and drag on empty space to open the blue selection box. Ctrl+click adds or removes components from the selection.',
    'Comandos rapidos': 'Quick commands',
    'DEL ou Backspace remove o item selecionado. Clique duplo edita componentes e desconecta trechos.': 'DEL or Backspace removes the selected item. Double click edits components and disconnects lines.',
    'Ctrl+C e Ctrl+V copiam e colam a selecao. DEL ou Backspace remove itens selecionados. Clique duplo edita componentes e desconecta trechos.': 'Ctrl+C and Ctrl+V copy and paste the selection. DEL or Backspace removes selected items. Double click edits components and disconnects lines.',
    'Simular': 'Simulate',
    'Use Iniciar Simulacao Fisica para rodar ou pausar o comportamento hidraulico.': 'Use Start Physical Simulation to run or pause the hydraulic behavior.',
    'Use a': 'Use the',
    'rolagem do mouse para aproximar ou afastar': 'mouse wheel to zoom in or out',
    'e arraste segurando': 'and drag while holding',
    'Espaço': 'Space',
    'para navegar. Aperte': 'to pan. Press',
    'para deletar um componente e': 'to delete a component and',
    'CLIQUE DUPLO': 'DOUBLE CLICK',
    'para editar. Você também pode desconectar componentes usando': 'to edit. You can also disconnect components using',
    'nas setas.': 'on the arrows.',
    'Fronteiras': 'Boundaries',
    'Entrada': 'Inlet',
    'Saída': 'Outlet',
    'Fonte': 'Source',
    'Dreno': 'Sink',
    'Equipamentos': 'Equipment',
    'Tanque': 'Tank',
    'Tanque de Fluido': 'Fluid Tank',
    'Bomba': 'Pump',
    'Bomba Centrífuga': 'Centrifugal Pump',
    'Válvula': 'Valve',
    'Válvula de Controle': 'Control Valve',
    'Trocador de calor': 'Heat exchanger',
    'Trocador de Calor': 'Heat Exchanger',
    'Limpar Área': 'Clear Area',
    'Altura relativa': 'Relative height',
    'Com a Altura relativa ligada, o desnível entre as portas (80 px = 1 m) entra no cálculo da pressão e da vazão.': 'With Relative height on, the elevation difference between ports (80 px = 1 m) enters the pressure and flow calculation.',
    'Contrapressão imposta': 'Imposed backpressure',
    'Pressão final da rede': 'Final network pressure',
    'Queda na entrada da saída': 'Outlet inlet pressure drop',
    'Perda de entrada (K)': 'Inlet loss (K)',
    'Temperatura do Fluido': 'Fluid temperature',
    'Potência hidráulica': 'Hydraulic power',
    'Potência no eixo': 'Shaft power',
    'Desnível Δz': 'Elevation change Δz',
    'Cano ideal (L = 0 m): sem perda por atrito': 'Ideal pipe (L = 0 m): no friction loss',
    'Inglês': 'English',
    'Desníveis entre componentes afetam a pressão e a vazão.': 'Height differences between components affect pressure and flow.',
    'Modo sem altura relativa: a bomba perde utilidade para vencer desníveis.': 'Without relative height: the pump is less useful for overcoming elevation changes.',
    'Propriedades': 'Properties',
    'Para ver as propriedades de um componente, clique nele.': "To view a component's properties, click it.",
    'Monitoramento': 'Monitoring',
    'Monitoramento Detalhado': 'Detailed Monitoring',
    'Abre o monitoramento detalhado para comparar até dois gráficos lado a lado.': 'Opens detailed monitoring to compare up to two charts side by side.',
    'Fecha o monitoramento detalhado e retorna ao gráfico compacto da barra de propriedades.': 'Closes detailed monitoring and returns to the compact chart in the properties panel.',
    'Clique em outro tanque ou bomba para comparar os dois ultimos graficos.': 'Click another tank or pump to compare the last two charts.',
    'Clique em outro tanque, bomba ou Cano para comparar os dois ultimos graficos.': 'Click another tank, pump, or pipe segment to compare the last two charts.',
    'Clique em outro tanque, bomba, válvula ou Cano para comparar os dois ultimos graficos.': 'Click another tank, pump, valve, or pipe segment to compare the last two charts.',
    'Clique em outro tanque, bomba, válvula, trocador de calor ou Cano para comparar os dois ultimos graficos.': 'Click another tank, pump, valve, heat exchanger, or pipe segment to compare the last two charts.',
    'Grafico 1': 'Chart 1',
    'Grafico 2': 'Chart 2',
    'Nenhum componente com grafico selecionado.': 'No component with chart selected.',
    'Clique em outro tanque ou bomba para comparar.': 'Click another tank or pump to compare.',
    'Clique em outro tanque, bomba ou Cano para comparar.': 'Click another tank, pump, or pipe segment to compare.',
    'Clique em outro tanque, bomba, válvula ou Cano para comparar.': 'Click another tank, pump, valve, or pipe segment to compare.',
    'Clique em outro tanque, bomba, válvula, trocador de calor ou Cano para comparar.': 'Click another tank, pump, valve, heat exchanger, or pipe segment to compare.',
    'Geral': 'General',
    'Avançado': 'Advanced',
    'Seções de propriedades': 'Property sections',
    'Unidades de Exibição': 'Display Units',
    'Pressão': 'Pressure',
    'Vazão': 'Flow',
    'Comprimento': 'Length',
    'Temperatura': 'Temperature',
    'Posição no trocador': 'Position along exchanger',
    'Pontos de operação': 'Operating points',
    'Corrente 1': 'Stream 1',
    'Corrente 2': 'Stream 2',
    'Utilidade': 'Utility',
    'Tag (Nome)': 'Tag (Name)',
    'Ocultar aviso': 'Dismiss warning',
    'Saída Saturada no Set Point': 'Outlet Saturated at Set Point',
    'Velocidade da Simulação': 'Simulation Speed',
    '1x (Tempo real)': '1x (Real time)',
    '2x (Acelerado)': '2x (Accelerated)',
    '5x (Rápido)': '5x (Fast)',
    '10x (Muito rápido)': '10x (Very fast)',
    'Predefinição do Fluido': 'Fluid Preset',
    'Nome do Fluido': 'Fluid Name',
    'Fluido': 'Fluid',
    'Cor do Fluido': 'Fluid Color',
    'Cinza': 'Gray',
    'Roxo': 'Purple',
    'Rosa': 'Pink',
    'Vermelho': 'Red',
    'Azul claro': 'Light blue',
    'Laranja': 'Orange',
    'Verde escuro': 'Dark green',
    'Magenta': 'Magenta',
    'Ciano': 'Cyan',
    'Verde': 'Green',
    'Propriedades registradas nesta fronteira de entrada para suportar futuras misturas de fluidos.': 'Properties recorded at this inlet boundary to support future fluid mixtures.',
    'Fluido no Cano': 'Line Fluid',
    'Fluido no Tanque': 'Tank Fluid',
    'Fluido Recebido': 'Received Fluid',
    'Fluido atualmente recebido nesta saída.': 'Fluid currently received at this outlet.',
    'Temperatura do fluido recebido nesta saída.': 'Temperature of the fluid received at this outlet.',
    'Temperatura atual do fluido que escoa neste Cano.': 'Current temperature of the fluid flowing in this line.',
    'Temperatura do fluido ou mistura atualmente armazenado no tanque.': 'Temperature of the fluid or mixture currently stored in the tank.',
    'Densidade do Fluido (kg/m³)': 'Fluid Density (kg/m³)',
    'Viscosidade do Fluido (Pa.s)': 'Fluid Viscosity (Pa.s)',
    'Fluido atualmente transportado neste Cano.': 'Fluid currently transported by this line.',
    'Fluido ou mistura atualmente armazenado no tanque.': 'Fluid or mixture currently stored in the tank.',
    'Densidade do fluido ou mistura armazenado no tanque.': 'Density of the fluid or mixture stored in the tank.',
    'Densidade do fluido ou mistura que está no Cano.': 'Density of the fluid or mixture in the line.',
    'Viscosidade dinâmica do fluido ou mistura que está no Cano.': 'Dynamic viscosity of the fluid or mixture in the line.',
    'Densidade': 'Density',
    'Densidade (kg/m³)': 'Density (kg/m³)',
    'Viscosidade Dinâmica (Pa.s)': 'Dynamic Viscosity (Pa.s)',
    'Calor Específico (J/kg.K)': 'Specific Heat (J/kg.K)',
    'Calor específico (J/kg.K)': 'Specific heat (J/kg.K)',
    'Pressão de Vapor': 'Vapor Pressure',
    'Pressão Atmosférica': 'Atmospheric Pressure',
    'Personalizado': 'Custom',
    'Água': 'Water',
    'Óleo leve': 'Light oil',
    'Glicol 30%': 'Glycol 30%',
    'Óleo ISO VG 32': 'ISO VG 32 oil',
    'Etilenoglicol 30%': 'Ethylene glycol 30%',
    'Pressão de alimentação': 'Feed pressure',
    'Vazão máxima': 'Maximum flow',
    'Modo da pressão': 'Pressure mode',
    'Imposta': 'Imposed',
    'Calculada (monitor)': 'Calculated (monitor)',
    'Vazão atual': 'Current flow',
    'Pressão de descarga': 'Discharge pressure',
    'Vazão recebida': 'Received flow',
    'Pressão final': 'Final pressure',
    'Acionamento do motor': 'Motor drive',
    'Bomba fixa em 100% durante o set point; o PI ajusta apenas válvulas.': 'Pump fixed at 100% during set point; the PI adjusts valves only.',
    'Vazão nominal máx.': 'Max. nominal flow',
    'Pressão máxima': 'Maximum pressure',
    'Carga máxima da curva': 'Maximum curve head',
    'Aumento de pressão atual': 'Current pressure increase',
    'Pressão de sucção': 'Suction pressure',
    'Pressão na Entrada': 'Inlet Pressure',
    'Pressão na Saída': 'Outlet Pressure',
    'NPSH disponível': 'Avaiable NPSH',
    'NPSH requerido': 'Required NPSH',
    'mostra o que o sistema está entregando na sucção agora.': 'shows what the system is delivering at suction now.',
    'mostra o que a bomba está exigindo agora no ponto de operação.': 'shows what the pump is requiring at the current operating point.',
    'é a diferença entre os dois; valor negativo indica risco de cavitação.': 'is the difference between the two; a negative value indicates cavitation risk.',
    'NPSH disponível mostra o que o sistema está entregando na sucção agora. NPSH requerido mostra o que a bomba está exigindo agora no ponto de operação. Folga contra cavitação é a diferença entre os dois; valor negativo indica risco de cavitação.': 'Avaiable NPSH shows what the system is delivering at suction now. Required NPSH shows what the pump is requiring at the current operating point. Cavitation margin is the difference between the two; a negative value indicates cavitation risk.',
    'Eficiência hidráulica': 'Hydraulic efficiency',
    'Eficiência hidráulica (%)': 'Hydraulic efficiency (%)',
    'Tipo de curva': 'Curve type',
    'Curva (parábola)': 'Curve (parabola)',
    'ΔP fixo (como o DWSIM)': 'Fixed ΔP (like DWSIM)',
    'Aumento de pressão (ΔP fixo)': 'Pressure increase (fixed ΔP)',
    'Tempo de rampa (s)': 'Ramp time (s)',
    'Acionamento efetivo (%)': 'Effective drive (%)',
    'Folga contra cavitação': 'Cavitation margin',
    'Condição de sucção': 'Suction condition',
    'Saúde hidráulica': 'Hydraulic health',
    'Potência no shutoff (% da potência no BEP)': 'Shutoff power (% of BEP power)',
    'Potência no shutoff': 'Shutoff power',
    'Aquecimento pelas perdas': 'Heating from losses',
    'Shutoff: o líquido parado só aquece': 'Shutoff: the trapped liquid only heats up',
    'NPSH insuficiente se aquecido': 'insufficient NPSH if heated',
    'Eficiência atual': 'Current efficiency',
    'Parâmetros de curva, cavitação e dinâmica da bomba. Os campos atuais mostram a condição instantânea da sucção e ajudam a entender se a bomba está operando com folga ou perto da cavitação.': 'Pump curve, cavitation, and dynamics parameters. Current fields show instantaneous suction condition and help explain whether the pump is operating with margin or near cavitation.',
    'Capacidade total': 'Total capacity',
    'Tipo de tanque': 'Tank type',
    'Pré-carga do gás (bar)': 'Gas pre-charge (bar)',
    'Vazão de transbordo do tanque (L/s)': 'Tank overflow flow (L/s)',
    'Pressão de alívio da PSV (bar)': 'PSV relief pressure (bar)',
    'Vazão de alívio do tanque (L/s)': 'Tank relief flow (L/s)',
    'Válvula de alívio (PSV)': 'Relief valve (PSV)',
    'Pressão de alívio (PSV)': 'Relief pressure (PSV)',
    'Vazão de alívio (PSV)': 'Relief flow (PSV)',
    'Pressão de alívio': 'Relief pressure',
    'Aberto (atmosférico)': 'Open (atmospheric)',
    'Fechado (colchão de gás)': 'Closed (gas cushion)',
    'Pré-carga do gás (vaso vazio)': 'Gas pre-charge (empty vessel)',
    'Pré-carga do gás': 'Gas pre-charge',
    'Vazão de transbordo': 'Overflow flow',
    'Volume atual': 'Current volume',
    'Altura útil': 'Useful height',
    'Pressão no fundo': 'Bottom pressure',
    'Nível líquido': 'Liquid level',
    'Vazão de entrada': 'Inlet flow',
    'Vazão de saída': 'Outlet flow',
    'Tempo de residência (s)': 'Residence time (s)',
    'Controlador de nível (PID)': 'Level controller (PID)',
    'Ativar controle automático': 'Enable automatic control',
    'Ponto de ajuste': 'Set point',
    'Elevação do bocal de entrada': 'Inlet nozzle elevation',
    'Elevação do bocal de saída': 'Outlet nozzle elevation',
    'Coeficiente de descarga (Cd)': 'Discharge coefficient (Cd)',
    'Ganho proporcional (Kp)': 'Proportional gain (Kp)',
    'Ganho integral (Ki)': 'Integral gain (Ki)',
    'Ganho derivativo (Kd)': 'Derivative gain (Kd)',
    'O controlador usa a válvula de saída para modular o escoamento e estabilizar o nível.': 'The controller uses the outlet valve to modulate flow and stabilize the level.',
    'Conecte uma válvula diretamente à saída do tanque para habilitar o controlador de nível.': 'Connect a valve directly to the tank outlet to enable the level controller.',
    'Aqui ficam o tipo de tanque (aberto ou fechado, com pré-carga e válvula de alívio), os parâmetros de bocais e a sintonia do controlador PID. Eles refinam a dinâmica do tanque e costumam ser ajustados só em estudos mais detalhados. Desligar as perdas nos bocais e a coluna de líquido aproxima o tanque do vaso ideal dos simuladores estacionários, como o DWSIM.': 'Tank type (open or closed, with pre-charge and relief valve), nozzle parameters and PID controller tuning are here. They refine tank dynamics and are usually adjusted only in more detailed studies. Turning off nozzle losses and the liquid column brings the tank closer to the ideal vessel of steady-state simulators such as DWSIM.',
    'Abertura': 'Opening',
    'Válvula sob controle do ponto de ajuste do tanque. Abertura e perfil são ajustados automaticamente.': 'Valve under tank set point control. Opening and profile are adjusted automatically.',
    'Válvula sob controle do ponto de ajuste do tanque. O PA modula a abertura; o perfil ainda pode ser alterado na aba Avançado.': 'Valve under tank set point control. SP modulates the opening; the profile can still be changed in the Advanced tab.',
    'Abertura efetiva (%)': 'Effective opening (%)',
    'Queda de pressão atual': 'Current pressure drop',
    'Temperatura de serviço': 'Service temperature',
    'Duas Correntes Conectadas': 'Two Connected Streams',
    'O trocador opera com troca térmica acoplada entre as Correntes 1 e 2. A temperatura de serviço fixa está desabilitada pois a temperatura da Corrente 2 governa o processo.': 'The heat exchanger operates with coupled heat transfer between Streams 1 and 2. The fixed service temperature is disabled because Stream 2 temperature governs the process.',
    'Operação com utilidade: a troca térmica utiliza a temperatura de serviço configurada.': 'Utility operation: heat exchange uses the configured service temperature.',
    'Desabilitada: a Corrente 2 está conectada e governa a temperatura de troca.': 'Disabled: Stream 2 is connected and governs the exchange temperature.',
    'Risco de ebulição na saída': 'Boiling risk at outlet',
    'A pressão de vapor do fluido na temperatura de saída atinge a pressão absoluta local. O simulador trata o escoamento como líquido monofásico; em uma planta real haveria vaporização (flashing).': 'The fluid vapor pressure at the outlet temperature reaches the local absolute pressure. The simulator treats the flow as single-phase liquid; a real plant would flash.',
    'Troca Térmica Global': 'Global Heat Transfer',
    'Modo do gráfico': 'Chart profile mode',
    'Define a exibição do perfil térmico no monitor: Espacial (T vs Comprimento) ou Térmico (T vs Q).': 'Sets the thermal profile display in the monitor: Spatial (T vs Length) or Thermal (T vs Q).',
    'Perfil Espacial (T × Comprimento)': 'Spatial Profile (T × Length)',
    'Perfil Térmico (T × Q)': 'Thermal Profile (T × Q)',
    'Área de troca (m²)': 'Heat exchange area (m²)',
    'Área de troca': 'Heat exchange area',
    'Área superficial total de transferência de calor.': 'Total heat transfer surface area.',
    'Coeficiente global U (W/m²·K)': 'Global heat transfer coeff U (W/m²·K)',
    'Coeficiente U': 'U coefficient',
    'Coeficiente global de transferência de calor U.': 'Overall heat transfer coefficient U.',
    'Coeficiente global UA (W/K)': 'Overall UA coefficient (W/K)',
    'Temperatura de entrada': 'Inlet temperature',
    'Temperatura de saída': 'Outlet temperature',
    'Delta T (°C)': 'Delta T (°C)',
    'Carga térmica': 'Thermal duty',
    'Carga térmica máxima': 'Maximum heat exchange',
    'Calor Trocado': 'Heat Exchanged',
    'Calor Trocado máximo': 'Maximum Heat Exchanged',
    'Troca térmica teórica máxima admissível pela Segunda Lei da Termodinâmica.': 'Theoretical maximum heat exchange allowed by the Second Law of Thermodynamics.',
    'Efetividade máxima (%)': 'Maximum effectiveness (%)',
    'Efetividade atual': 'Current effectiveness',
    'Arranjo térmico': 'Flow arrangement',
    'Direção do Fluxo': 'Flow Direction',
    'Contracorrente': 'Countercurrent',
    'Corrente Paralela (Co-corrente)': 'Parallel Flow (Co-current)',
    'Contra': 'Counter',
    'Paralelo': 'Parallel',
    'contracorrente': 'countercurrent',
    'paralelo': 'parallel',
    'Corrente 1 (Processo - in1 / out1)': 'Stream 1 (Process - in1 / out1)',
    'Vazão Corrente 1': 'Stream 1 Flow',
    'Temperatura de entrada 1': 'Stream 1 inlet temperature',
    'Temperatura de saída 1': 'Stream 1 outlet temperature',
    'Delta T Corrente 1': 'Stream 1 Delta T',
    'Delta T Corrente 1 (°C)': 'Stream 1 Delta T (°C)',
    'Queda de pressão 1': 'Stream 1 pressure drop',
    'Corrente 2 (Serviço - in2 / out2)': 'Stream 2 (Service - in2 / out2)',
    'Vazão Corrente 2': 'Stream 2 Flow',
    'Temperatura de entrada 2': 'Stream 2 inlet temperature',
    'Temperatura de saída 2': 'Stream 2 outlet temperature',
    'Delta T Corrente 2': 'Stream 2 Delta T',
    'Delta T Corrente 2 (°C)': 'Stream 2 Delta T (°C)',
    'Queda de pressão 2': 'Stream 2 pressure drop',
    'Análise Térmica Rigorosa': 'Rigorous Thermal Analysis',
    'LMTD (Média Logarítmica)': 'Log Mean Temperature Difference (LMTD)',
    'MLDT (Média Logarítmica)': 'Log Mean Temperature Difference (LMTD)',
    'LMTD (Diferença Média Logarítmica)': 'Log Mean Temperature Difference (LMTD)',
    'Diferença Média Logarítmica de Temperatura entre as correntes: força motriz térmica média ao longo do trocador.': 'Log Mean Temperature Difference between streams: average thermal driving force along the exchanger.',
    'Fator de correção FT': 'FT correction factor',
    'Fator de correção LMTD': 'LMTD correction factor',
    'Fator FT de correção geométrica shell-and-tube aplicado ao LMTD em arranjos multipasse/misto.': 'Shell-and-tube geometric correction factor FT applied to LMTD in multi-pass/mixed arrangements.',
    'Pinch Point (ΔT mín)': 'Pinch Point (min ΔT)',
    'Diferença Mínima de Temperaturas': 'Min Temperature Difference',
    'Menor diferença pontual de temperatura entre os dois fluidos ao longo do trocador (ponto de estrangulamento térmico).': 'Smallest localized temperature difference between the two fluids along the exchanger (thermal pinch point).',
    'Parâmetros Hidráulicos e de Limite': 'Hydraulic and Limit Parameters',
    'Perda local K': 'Minor loss K',
    'Parâmetros de análise térmica rigorosa (LMTD, fator FT, pinch point), limites de efetividade e perda de carga do trocador.': 'Rigorous thermal analysis parameters (LMTD, FT factor, pinch point), effectiveness limits, and exchanger pressure drop.',
    'O trocador usa um modelo de efetividade NTU com meio de serviço em temperatura constante: quanto maior UA e menor m_dot*cp, mais a saída se aproxima da temperatura de serviço.': 'The exchanger uses an NTU effectiveness model with a constant-temperature service medium: higher UA and lower m_dot*cp move the outlet closer to the service temperature.',
    'Perfil da válvula': 'Valve profile',
    'Igual porcentagem': 'Equal percentage',
    'Resposta linear': 'Linear response',
    'Abertura rápida': 'Quick opening',
    'Tabela (abertura × Kv)': 'Table (opening × Kv)',
    'Pontos da tabela: abertura (%); Kv/Kvmáx (%)': 'Table points: opening (%); Kv/Kvmax (%)',
    'Uma linha por ponto, por exemplo "50; 20". Entre os pontos a capacidade é interpolada em linha reta; fora da faixa vale o ponto da ponta.': 'One line per point, for example "50; 20". Between points the capacity is interpolated linearly; outside the range the end point applies.',
    'Tabela da característica': 'Characteristic table',
    'Use uma linha por ponto: abertura (%); Kv/Kvmáx (%)': 'Use one line per point: opening (%); Kv/Kvmax (%)',
    'A tabela precisa de 2 a 100 pontos, valores de 0 a 100% e aberturas diferentes': 'The table needs 2 to 100 points, values from 0 to 100% and distinct openings',
    'Para alterar unidade, Cv/Kv, K, estrangulamento, curva, rangeabilidade ou tempo de curso individualmente, selecione o perfil Personalizado.': 'To change unit, Cv/Kv, K, throttling, curve, rangeability, or stroke time individually, select the Custom profile.',
    'Com o ponto de ajuste ativo, o tanque modula somente a abertura; desative o PA para alterar unidade, Cv/Kv, K, estrangulamento, curva, rangeabilidade ou tempo de curso.': 'With the set point active, the tank modulates only the opening; disable SP to change unit, Cv/Kv, K, throttling, curve, rangeability, or stroke time.',
    'Com o ponto de ajuste ativo, trocar o perfil altera a geometria/curva usada pelo controle. Cv/Kv, K, estrangulamento, curva, rangeabilidade e tempo de curso continuam bloqueados para evitar ajustes finos acidentais durante a malha fechada.': 'With the set point active, changing the profile changes the geometry/curve used by control. Cv/Kv, K, throttling, curve, rangeability, and stroke time stay locked to avoid accidental fine tuning during closed-loop operation.',
    'Unidade do coeficiente de vazão': 'Flow coefficient unit',
    'Tipo do Coeficiente': 'Flow Coefficient Type',
    'Coeficiente de vazão (Cv)': 'Flow coefficient (Cv)',
    'Coeficiente de vazão (Kv)': 'Flow coefficient (Kv)',
    'Coeficiente de perda (K)': 'Loss coefficient (K)',
    'Considerar perda de estrangulamento': 'Include throttling loss',
    'Considerar perdas nos bocais': 'Include nozzle losses',
    'Considerar coluna de líquido': 'Include liquid column',
    'Usar geometria do bocal': 'Use nozzle geometry',
    'Diâmetro do bocal': 'Nozzle diameter',
    'Característica da válvula': 'Valve characteristic',
    'Relação Abertura / Kv[Cv]': 'Opening / Kv[Cv] Relationship',
    'Válvula restritiva': 'Restrictive valve',
    'A válvula está muito aberta e ainda consome uma parcela alta da pressão disponível. Aumente o Cv ou reduza K para liberar a passagem sem mascarar a perda nos canos.': 'The valve is very open and still consumes a high share of the available pressure. Increase Cv or reduce K to free the passage without hiding pipe losses.',
    'A válvula manual está muito aberta e ainda consome uma parcela alta da pressão disponível. Aumente o Cv ou reduza K manual para liberar a passagem sem mascarar a perda nos canos.': 'The manual valve is very open and still consumes a high share of the available pressure. Increase Cv or reduce manual K to free the passage without hiding pipe losses.',
    'Válvula no limite': 'Valve at the limit',
    'A queda de pressão na válvula já é relevante para a abertura atual. O sistema ainda opera, mas a válvula pode estar virando o gargalo hidráulico.': 'The pressure drop across the valve is already relevant for the current opening. The system still operates, but the valve may be becoming the hydraulic bottleneck.',
    'A queda de pressão na válvula manual já é relevante para a abertura atual. O sistema ainda opera, mas vale revisar Cv, K ou o perfil se ela não deveria limitar a rede.': 'The pressure drop across the manual valve is already relevant for the current opening. The system still operates, but Cv, K, or the profile should be reviewed if it should not limit the network.',
    'Ajustar Cv e K': 'Adjust Cv and K',
    'Parâmetros ajustados para reduzir a restrição da válvula.': 'Parameters adjusted to reduce the valve restriction.',
    'Desative o set point do tanque para editar esta válvula manualmente.': 'Turn off the tank set point to edit this valve manually.',
    'A válvula já está dentro dos limites de ajuste automático.': 'The valve is already within the automatic adjustment limits.',
    'Igual porcentagem': 'Equal percentage',
    'Linear': 'Linear',
    'Rangeabilidade': 'Rangeability',
    'Tempo de curso (s)': 'Stroke time (s)',
    'Atraso do atuador (s)': 'Actuator delay (s)',
    'Atraso do atuador': 'Actuator delay',
    'Modelo físico': 'Physical model',
    'Fator de correção F da LMTD': 'LMTD correction factor F',
    'Perda local K (corrente 1)': 'Minor loss K (stream 1)',
    'Perda local K (corrente 2)': 'Minor loss K (stream 2)',
    'Fator F': 'Factor F',
    'Aba indicada para escolher perfis de válvula. Use Personalizado quando quiser ajustar unidade, Cv/Kv, K, estrangulamento, característica, rangeabilidade e tempo de curso individualmente.': 'Tab for choosing valve profiles. Use Custom when you want to adjust unit, Cv/Kv, K, throttling, characteristic, rangeability, and stroke time individually.',
    'Conexão': 'Connection',
    'Diâmetro Interno': 'Internal diameter',
    'Velocidade de Projeto': 'Design velocity',
    'Velocidade de Projeto (m/s)': 'Design velocity (m/s)',
    'Velocidade desejada (m/s)': 'Target velocity (m/s)',
    'Vazão de Projeto': 'Design flow',
    'Vazão de Dimensionamento': 'Sizing flow',
    'Vazão de referência': 'Reference flow',
    'Capturar vazão atual': 'Capture current flow',
    'Diâmetro Sugerido': 'Suggested diameter',
    'Sugestão de diâmetro': 'Diameter suggestion',
    'Aplicar diâmetro sugerido': 'Apply suggested diameter',
    'Vazão Alvo': 'Target flow',
    'Vazão transitória alvo': 'Transient target flow',
    'Queda de Pressão no Cano': 'Line pressure drop',
    'Comprimento Total': 'Total length',
    'Tempo de Residência (s)': 'Residence time (s)',
    'Rugosidade Absoluta': 'Absolute roughness',
    'Perda Local K': 'Minor loss K',
    'Velocidade (m/s)': 'Velocity (m/s)',
    'Reynolds': 'Reynolds',
    'Fator de Atrito Darcy': 'Darcy friction factor',
    'Regime': 'Regime',
    'Resposta Hidráulica (s)': 'Hydraulic response (s)',
    'Sem fluxo': 'No flow',
    'Não aplicado': 'Not applied',
    'não aplicado': 'not applied',
    'Os parâmetros desta aba refinam perdas distribuídas, perdas locais e a resposta transitória da linha. São úteis quando você quer aproximar melhor a hidráulica do Cano.': 'Parameters in this tab refine distributed losses, minor losses, and the transient response of the line. They are useful when you want a closer approximation of line hydraulics.',
    'Viscosidade e pressões absolutas influenciam atrito, cavitação e disponibilidade de sucção. Em usos mais simples, a aba Geral costuma bastar.': 'Viscosity and absolute pressures influence friction, cavitation, and suction availability. For simpler uses, the General tab is usually enough.',
    'Sem bombeamento': 'No pumping',
    'Sem líquido suficiente': 'Not enough liquid',
    'Cavitando': 'Cavitating',
    'Risco de cavitação': 'Cavitation risk',
    'No limite': 'At the limit',
    'Com folga': 'With margin',
    'Sem líquido suficiente na sucção': 'Not enough liquid at suction',
    'A bomba está acionada, mas não recebeu fluido suficiente. Verifique o nível do tanque, o bocal de saída e as conexões a montante.': 'The pump is driven, but it did not receive enough fluid. Check the tank level, outlet nozzle, and upstream connections.',
    'Bomba cavitando': 'Pump cavitating',
    'O NPSHa está abaixo do NPSHr e o desempenho já foi reduzido pelo solver. A bomba não deve conseguir sustentar essa vazão sem melhorar a sucção.': 'NPSHa is below NPSHr and the solver has already reduced performance. The pump should not sustain this flow without improving suction.',
    'O NPSHa está menor que o NPSHr. Aumente a pressão ou o nível na sucção, reduza perdas a montante ou diminua a vazão da bomba.': 'NPSHa is lower than NPSHr. Increase suction pressure or level, reduce upstream losses, or lower the pump flow.',
    'Sucção no limite': 'Suction at the limit',
    'A folga entre NPSHa e NPSHr está baixa. A bomba ainda opera, mas pequenas perdas ou queda de nível podem levar à cavitação.': 'The margin between NPSHa and NPSHr is low. The pump still operates, but small losses or a level drop can lead to cavitation.',
    'A bomba está sem acionamento efetivo. As condições de sucção serão avaliadas quando houver bombeamento.': 'The pump has no effective drive. Suction conditions will be evaluated when there is pumping.',
    'Sucção com folga': 'Suction with margin',
    'A bomba possui líquido e margem positiva entre NPSHa e NPSHr nas condições atuais.': 'The pump has liquid and positive margin between NPSHa and NPSHr under current conditions.',
    'Sem leitura': 'No reading',
    'sem fluxo': 'no flow',
    'laminar': 'laminar',
    'transição': 'transition',
    'turbulento': 'turbulent',
    'Nenhuma fonte de entrada foi encontrada para aplicar o ajuste automaticamente.': 'No inlet source was found to apply the adjustment automatically.',
    'Pressão de alimentação ajustada automaticamente.': 'Feed pressure adjusted automatically.',
    'Conecte uma fonte de entrada para permitir o ajuste automático.': 'Connect an inlet source to allow automatic adjustment.',
    'Campo': 'Field',
    'Valor': 'Value',
    'valor': 'value',
    'Diâmetro': 'Diameter',
    'Rugosidade': 'Roughness',
    'Coeficiente Perda': 'Loss coefficient',
    'Velocidade desejada': 'Target velocity',
    'Velocidade de projeto': 'Design velocity',
    'Vazão de referência': 'Reference flow',
    'Vazão de projeto': 'Design flow',
    'Vazão de dimensionamento': 'Sizing flow',
    'Pressão da fonte': 'Source pressure',
    'Pressão de saída': 'Outlet pressure',
    'Contrapressão da saída': 'Outlet backpressure',
    'Perda de entrada da saída': 'Outlet entry loss',
    'Vazão nominal': 'Nominal flow',
    'Carga máxima': 'Maximum head',
    'Eficiência': 'Efficiency',
    'NPSH requerido': 'Required NPSH',
    'Tempo de rampa': 'Ramp time',
    'Capacidade máxima': 'Maximum capacity',
    'Altura útil': 'Useful height',
    'Elevação do bocal de entrada': 'Inlet nozzle elevation',
    'Elevação do bocal de saída': 'Outlet nozzle elevation',
    'Coeficiente de descarga': 'Discharge coefficient',
    'Perda na entrada': 'Inlet loss',
    'Ganho proporcional': 'Proportional gain',
    'Ganho integral': 'Integral gain',
    'Ganho derivativo': 'Derivative gain',
    'Coeficiente Cv': 'Cv coefficient',
    'Unidade do coeficiente da válvula': 'Valve coefficient unit',
    'Coeficiente exibido da válvula': 'Displayed valve coefficient',
    'Coeficiente Kv': 'Kv coefficient',
    'Coeficiente de perda K': 'K loss coefficient',
    'Perda de estrangulamento ativa': 'Throttling loss active',
    'Perdas nos bocais do tanque ativas': 'Tank nozzle losses active',
    'Coluna de líquido do tanque ativa': 'Tank liquid column active',
    'K físico do Cv efetivo': 'Physical K from effective Cv',
    'K de estrangulamento aplicado': 'Applied throttling K',
    'K total efetivo da válvula': 'Total effective valve K',
    'Tempo de curso': 'Stroke time',
    'Coeficiente UA': 'UA coefficient',
    'Perda local': 'Minor loss',
    'Efetividade máxima': 'Maximum effectiveness',
    'Volume interno por corrente (L)': 'Holdup volume per stream (L)',
    'Volume interno por corrente': 'Holdup volume per stream',
    'Calor específico': 'Specific heat',
    'Especificar vazão por': 'Specify flow as',
    'Volumétrica': 'Volumetric',
    'Mássica': 'Mass',
    'Molar': 'Molar',
    'Molar (requer massa molar)': 'Molar (requires molar mass)',
    'Vazão mássica': 'Mass flow',
    'Vazão molar': 'Molar flow',
    'Vazão volumétrica': 'Volumetric flow',
    'Equivalente volumétrico': 'Volumetric equivalent',
    'Equivalente mássico': 'Mass equivalent',
    'Equivalente molar': 'Molar equivalent',
    'Massa molar (g/mol)': 'Molar mass (g/mol)',
    'Massa molar': 'Molar mass',
    'Não definida': 'Undefined'
};

const FLUID_NAME_VARIANTS = {
    'Água': ['Água', 'Water'],
    'Óleo leve': ['Óleo leve', 'Light oil'],
    'Glicol 30%': ['Glicol 30%', 'Glycol 30%'],
    'Óleo ISO VG 32': ['Óleo ISO VG 32', 'ISO VG 32 oil'],
    'Etilenoglicol 30%': ['Etilenoglicol 30%', 'Ethylene glycol 30%']
};

let currentLanguage = readStoredLanguage();
const listeners = new Set();

function readStoredLanguage() {
    try {
        const stored = globalThis.localStorage?.getItem(LANGUAGE_STORAGE_KEY);
        return SUPPORTED_LANGUAGES.has(stored) ? stored : DEFAULT_LANGUAGE;
    } catch {
        return DEFAULT_LANGUAGE;
    }
}

function storeLanguage(language) {
    try {
        globalThis.localStorage?.setItem(LANGUAGE_STORAGE_KEY, language);
    } catch {
        // Storage is optional; the UI still updates in memory.
    }
}

function normalizeText(value) {
    return String(value ?? '').trim().replace(/\s+/g, ' ');
}

function normalizeTagPrefix(value) {
    return normalizeText(value)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
}

function preserveOuterWhitespace(original, translated) {
    const source = String(original ?? '');
    const leading = source.match(/^\s*/)?.[0] ?? '';
    const trailing = source.match(/\s*$/)?.[0] ?? '';
    return `${leading}${translated}${trailing}`;
}

function resolvePath(language, path) {
    return path.reduce((node, part) => node?.[part], TEXTS[language]);
}

function interpolate(template, params = {}) {
    return String(template).replace(/\{(\w+)\}/g, (_, key) => params[key] ?? '');
}

function flattenPairs(ptNode, enNode, pairs = []) {
    if (typeof ptNode === 'string' && typeof enNode === 'string') {
        pairs.push([ptNode, enNode]);
        return pairs;
    }

    if (!ptNode || !enNode || typeof ptNode !== 'object' || typeof enNode !== 'object') {
        return pairs;
    }

    Object.keys(ptNode).forEach((key) => flattenPairs(ptNode[key], enNode[key], pairs));
    return pairs;
}

function buildTranslationMap(fromLanguage) {
    const entries = flattenPairs(TEXTS.pt.tooltips, TEXTS.en.tooltips);
    const basePairs = fromLanguage === 'pt'
        ? [...Object.entries(LEGACY_PT_TO_EN), ...entries]
        : [...Object.entries(LEGACY_PT_TO_EN).map(([pt, en]) => [en, pt]), ...entries.map(([pt, en]) => [en, pt])];

    return new Map(basePairs.map(([from, to]) => [normalizeText(from), to]));
}

const PT_TO_EN = buildTranslationMap('pt');
const EN_TO_PT = buildTranslationMap('en');

function getActiveMap() {
    return currentLanguage === 'en' ? PT_TO_EN : EN_TO_PT;
}

function translateUnitLabel(normalized, map) {
    // O sufixo aceita um nível de parênteses interno: "Pressão (kPa (g))".
    const match = normalized.match(/^(.+?)\s+\(((?:[^()]|\([^()]*\))+)\)$/);
    if (!match) return null;

    const translatedBase = map.get(match[1]);
    return translatedBase ? `${translatedBase} (${match[2]})` : null;
}

function translatePattern(normalized) {
    if (currentLanguage === 'en') {
        let match = normalized.match(/^(\d+) gráfico(s?)$/);
        if (match) return t('chart.badge', { count: Number(match[1]) });
        match = normalized.match(/^Grafico (\d+)$/);
        if (match) return `Chart ${match[1]}`;
        match = normalized.match(/^Capacidade:\s*(.+)$/);
        if (match) return `${t('visual.capacity')}: ${match[1]}`;
        match = normalized.match(/^Altura:\s*(.+)$/);
        if (match) return `${t('visual.height')}: ${match[1]}`;
        match = normalized.match(/^Tempo:\s*(.+)$/);
        if (match) return `${t('chart.time')}: ${match[1]}`;
        match = normalized.match(/^Vazão:\s*(.+)$/);
        if (match) return `${t('chart.flow')}: ${match[1]}`;
        match = normalized.match(/^Ponto atual:\s*(.+)$/);
        if (match) return `${t('chart.currentPoint')}: ${match[1]}`;
        match = normalized.match(/^Aplicar nas (\d+) fontes de entrada$/);
        if (match) return t('saturation.applyMany', { count: Number(match[1]) });
        match = normalized.match(/^Pressão ajustada automaticamente em (\d+) fontes de entrada\.$/);
        if (match) return t('saturation.successMany', { count: Number(match[1]) });
        match = normalized.match(/^(.+) deve ser um número válido$/);
        if (match) return `${translateLiteral(match[1])} must be a valid number`;
        match = normalized.match(/^(.+) não pode ser menor que (.+)$/);
        if (match) return `${translateLiteral(match[1])} cannot be less than ${match[2]}`;
        match = normalized.match(/^(.+) não pode ser maior que (.+)$/);
        if (match) return `${translateLiteral(match[1])} cannot be greater than ${match[2]}`;
        match = normalized.match(/^(.+) não pode exceder (.+)$/);
        if (match) return `${translateLiteral(match[1])} cannot exceed ${match[2]}`;
        match = normalized.match(/^(.+) deve estar entre (.+)$/);
        if (match) return `${translateLiteral(match[1])} must be between ${match[2]}`;
        match = normalized.match(/^(.+) deve ser maior que 0$/);
        if (match) return `${translateLiteral(match[1])} must be greater than 0`;
        match = normalized.match(/^Erro:\s*(.+)$/);
        if (match) return `Error: ${translateLiteral(match[1])}`;
        match = normalized.match(/^(.+)\s+\((Contra|Paralelo)\)$/);
        if (match) return `${match[1]} (${match[2] === 'Contra' ? t('visual.counter') : t('visual.parallel')})`;
    } else {
        let match = normalized.match(/^(\d+) chart(s?)$/);
        if (match) return t('chart.badge', { count: Number(match[1]) });
        match = normalized.match(/^Chart (\d+)$/);
        if (match) return `Grafico ${match[1]}`;
        match = normalized.match(/^Capacity:\s*(.+)$/);
        if (match) return `${t('visual.capacity')}: ${match[1]}`;
        match = normalized.match(/^Height:\s*(.+)$/);
        if (match) return `${t('visual.height')}: ${match[1]}`;
        match = normalized.match(/^Time:\s*(.+)$/);
        if (match) return `${t('chart.time')}: ${match[1]}`;
        match = normalized.match(/^Flow:\s*(.+)$/);
        if (match) return `${t('chart.flow')}: ${match[1]}`;
        match = normalized.match(/^Current point:\s*(.+)$/);
        if (match) return `${t('chart.currentPoint')}: ${match[1]}`;
        match = normalized.match(/^Apply to (\d+) inlet sources$/);
        if (match) return t('saturation.applyMany', { count: Number(match[1]) });
        match = normalized.match(/^Pressure adjusted automatically in (\d+) inlet sources\.$/);
        if (match) return t('saturation.successMany', { count: Number(match[1]) });
        match = normalized.match(/^(.+) must be a valid number$/);
        if (match) return `${translateLiteral(match[1])} deve ser um número válido`;
        match = normalized.match(/^(.+) cannot be less than (.+)$/);
        if (match) return `${translateLiteral(match[1])} não pode ser menor que ${match[2]}`;
        match = normalized.match(/^(.+) cannot be greater than (.+)$/);
        if (match) return `${translateLiteral(match[1])} não pode ser maior que ${match[2]}`;
        match = normalized.match(/^(.+) cannot exceed (.+)$/);
        if (match) return `${translateLiteral(match[1])} não pode exceder ${match[2]}`;
        match = normalized.match(/^(.+) must be between (.+)$/);
        if (match) return `${translateLiteral(match[1])} deve estar entre ${match[2]}`;
        match = normalized.match(/^(.+) must be greater than 0$/);
        if (match) return `${translateLiteral(match[1])} deve ser maior que 0`;
        match = normalized.match(/^Error:\s*(.+)$/);
        if (match) return `Erro: ${translateLiteral(match[1])}`;
        match = normalized.match(/^(.+)\s+\((Counter|Parallel)\)$/);
        if (match) return `${match[1]} (${match[2] === 'Counter' ? t('visual.counter') : t('visual.parallel')})`;
    }

    return null;
}

export function getLanguage() {
    return currentLanguage;
}

export function isEnglishLanguage() {
    return currentLanguage === 'en';
}

export function setLanguage(language) {
    const nextLanguage = SUPPORTED_LANGUAGES.has(language) ? language : DEFAULT_LANGUAGE;
    if (nextLanguage === currentLanguage) return;

    currentLanguage = nextLanguage;
    storeLanguage(currentLanguage);
    listeners.forEach((listener) => listener(currentLanguage));
}

export function subscribeLanguageChanges(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function t(path, params = {}) {
    const parts = Array.isArray(path) ? path : String(path).split('.');
    const value = resolvePath(currentLanguage, parts) ?? resolvePath(DEFAULT_LANGUAGE, parts);
    if (typeof value === 'function') return value(params);
    if (value === undefined || value === null) return '';
    return interpolate(value, params);
}

export function createTranslationProxy(path = []) {
    return new Proxy({}, {
        get(_target, prop) {
            if (prop === Symbol.toPrimitive) return () => String(resolvePath(currentLanguage, path) ?? '');
            if (prop === 'toString') return () => String(resolvePath(currentLanguage, path) ?? '');
            if (prop === 'valueOf') return () => resolvePath(currentLanguage, path);

            const nextPath = [...path, prop];
            const value = resolvePath(currentLanguage, nextPath) ?? resolvePath(DEFAULT_LANGUAGE, nextPath);
            if (value && typeof value === 'object') return createTranslationProxy(nextPath);
            return value ?? '';
        }
    });
}

export function translateLiteral(value) {
    const original = String(value ?? '');
    const normalized = normalizeText(original);
    if (!normalized) return original;

    const map = getActiveMap();
    const translated = map.get(normalized)
        ?? translateUnitLabel(normalized, map)
        ?? translatePattern(normalized);

    return translated ? preserveOuterWhitespace(original, translated) : original;
}

export function localizeElement(root) {
    if (!root || typeof document === 'undefined') return;

    const elementNodeType = typeof Node !== 'undefined' ? Node.ELEMENT_NODE : 1;
    const textRoot = root.nodeType === elementNodeType ? root : document.body;
    if (!textRoot || typeof document.createTreeWalker !== 'function') return;

    const filter = typeof NodeFilter !== 'undefined' ? NodeFilter.SHOW_TEXT : 4;
    const walker = document.createTreeWalker(textRoot, filter);
    const textNodes = [];
    while (walker.nextNode()) textNodes.push(walker.currentNode);

    textNodes.forEach((node) => {
        const translated = translateLiteral(node.nodeValue);
        if (translated !== node.nodeValue) node.nodeValue = translated;
    });

    textRoot.querySelectorAll?.('[title], [alt], [aria-label], [placeholder]').forEach((element) => {
        ['title', 'alt', 'aria-label', 'placeholder'].forEach((attr) => {
            if (!element.hasAttribute(attr)) return;
            const translated = translateLiteral(element.getAttribute(attr));
            if (translated !== element.getAttribute(attr)) element.setAttribute(attr, translated);
        });
    });

    textRoot.querySelectorAll?.('input[disabled], textarea[disabled]').forEach((element) => {
        const translated = translateLiteral(element.value);
        if (translated !== element.value) element.value = translated;
    });

    // Auto-associar labels com seus respectivos controles para acessibilidade
    if (typeof textRoot.querySelectorAll === 'function') {
        textRoot.querySelectorAll('label').forEach((label) => {
            if (label.hasAttribute('for') || label.getAttribute('for')) return;
            if (label.querySelector('input, select, textarea')) return;

            const parent = label.parentElement;
            if (!parent) return;

            let control = parent.querySelector('input:not([type="hidden"]), select, textarea');
            if (!control) {
                control = parent.querySelector('input, select, textarea');
            }

            if (control) {
                let id = control.getAttribute('id');
                if (!id) {
                    id = 'auto-id-' + Math.random().toString(36).substr(2, 9);
                    control.setAttribute('id', id);
                }
                label.setAttribute('for', id);
            }
        });
    }
}

export function applyLanguageToDocument(root = globalThis.document) {
    if (!root) return;

    const documentElement = root.documentElement;
    if (documentElement) documentElement.lang = currentLanguage === 'en' ? 'en' : 'pt-BR';
    if (root.title) root.title = translateLiteral(root.title);
    localizeElement(root.body ?? root);
}

export function getComponentTagPrefix(type) {
    return t(['componentPrefixes', type]);
}

export function translateDefaultComponentTag(tag) {
    const text = String(tag ?? '');
    const match = text.match(/^(.+)-(\d+)$/);
    if (!match) return text;

    const typeByPrefix = {
        entrada: 'source',
        source: 'source',
        inlet: 'source',
        saida: 'sink',
        sink: 'sink',
        outlet: 'sink',
        tc: 'heat_exchanger',
        hx: 'heat_exchanger'
    };
    const type = typeByPrefix[normalizeTagPrefix(match[1])];
    if (type) return `${getComponentTagPrefix(type)}-${match[2]}`;

    return text;
}

export function translateFluidName(name) {
    return translateLiteral(name);
}

export function getFluidNameVariants(name) {
    return FLUID_NAME_VARIANTS[name] ?? [name, translateFluidName(name)];
}

;

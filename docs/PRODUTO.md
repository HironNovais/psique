# Quem usa o Psique

O [mapa de telas do MVP](MVP.md) distingue quatro perfis. As [decisões de 21/12/2026](context/OWNER_SETUP.md) acrescentam organização/consultório, proprietário, profissionais e gestores. O psicólogo contrata o Psique. O paciente paga suas consultas ao profissional. São relações financeiras distintas.

| Perfil | Jornada | Resultado |
| --- | --- | --- |
| Público | Acessa a página institucional e escolhe entre criar conta profissional/organização ou enviar contato para um consultório. | Autocadastro profissional confirmado por e-mail; contato de paciente não cria conta. |
| Super Admin | Faz login, consulta psicólogos, dados, CRP, plano, situação, assinaturas, faturas Asaas e receita recorrente mensal (MRR). | Pode ativar ou suspender manualmente, configurar plano, trial, carência e reajuste, acompanhar assinaturas, MRR e notificações. |
| Psicólogo | Faz login, vê as sessões do dia, pendências e atalhos. Gerencia pacientes, convites, disponibilidade, agenda, integrações Google e Asaas, cobranças e assinatura. | Organiza o atendimento e acompanha o pagamento de consultas e da própria assinatura em telas separadas. |
| Paciente | Ativa o acesso por e-mail, define a senha e faz login. Consulta o painel, Minhas Sessões, Financeiro e Perfil. | Entra na chamada no período permitido, solicita reagendamento e acessa cobranças e segundas vias. |

A plataforma prevê autocadastro, avaliação de 30 dias, gestão de plano único, notificações, personalização do consultório, recuperação de senha e restrição seletiva após carência de 7 dias. O paciente não perde o portal por dívida do profissional. Uma cobrança vencida de paciente não é dívida do profissional com o Psique. As consultas são recebidas na conta Asaas independente do profissional.

Consulte [Atendimento](ATENDIMENTO.md), [Meet](CLINICA.md) e [Financeiro](FINANCEIRO_FISCAL.md) para acompanhar cada jornada. O [PDF original](MVP.pdf) e as [decisões aprovadas](context/OWNER_SETUP.md) definem os requisitos vigentes.

## Evolução futura

**Decisão do proprietário (21/12/2026): lançar primeiro o MVP atual, sem TISS.** Foco inicial em psicólogos independentes e consultórios, com a base extensível a outras atividades compatíveis com agendamento. O objetivo inicial é conquistar clientes e validar a utilidade da agenda, atendimento e cobranças particulares, sem exigir um sistema clínico complexo para quem não precisa dele. A conclusão, homologação e entrada autorizada em produção do MVP têm precedência. O proprietário avaliará a experiência com os primeiros clientes e a demanda real antes de decidir pela expansão; não há meta comercial quantitativa nem prazo aprovado.

As possibilidades abaixo são referências de produto, **não são entregas liberadas**, nem promessa de plano, calendário, integração ou preço:

| Etapa | Possibilidade de evolução |
| --- | --- |
| MVP — escopo em execução | Os 21 itens e ampliações aprovadas no [checklist](MVP.md) e nas [decisões do proprietário](context/OWNER_SETUP.md). Agenda, pacientes, portal, equipe, Meet, comunicação e financeiro Asaas independente. |
| Validação inicial | Homologação e lançamento autorizados, uso por clientes reais de psicologia e nichos compatíveis, feedback e identificação das necessidades que merecem investimento. |
| Segunda fase — proposta | [Convênios/TISS](FASE_2_TISS.md) multioperadora, elegibilidade, autorizações, guias, faturamento, glosas, recepção/check-in, fila de espera e pagamentos presenciais integrados. Avaliar token/QR/biometria e dispositivos homologados somente se requeridos; não pressupor banco biométrico próprio, fornecimento de hardware pelo Psique ou compatibilidade universal. Para cartões presenciais, avaliar API de POS/TEF de parceiros: o dinheiro deve ir diretamente ao estabelecimento, sem trânsito pela conta da plataforma. Registro manual e alternativa oficial de contingência são opções a estudar, preservando o que já foi aprovado no MVP. |
| Expansões seguintes — ideias | Prontuário/registro eletrônico por profissão, documentos clínicos e assinatura digital, agenda de salas/equipamentos, unidades, gestão de caixa e relatórios, despesas, estoque, fiscal/contabilidade, repasses internos e outras funções de ERP conforme demanda. Definir prioridade, requisitos legais/setoriais, permissões e retenção, custos, integrações e modelo comercial antes de autorizar. |

O produto deverá continuar modular: funcionalidades específicas de saúde não devem ser exigidas de quem só gerencia agenda. As etapas são uma visão de possibilidades, não um novo quadro de trabalho; a expansão depende de nova decisão expressa de Hiron, posterior à validação do MVP. O [Coruja](context/DOT.md) continua com o escopo atual, sem novas tarefas derivadas desta seção.

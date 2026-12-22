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

Proposta de 22/12/2026: [diretório público Caminos de profissionais](expansao/DIRETORIO_PROFISSIONAIS.md) para pesquisa por região, especialidade e convênios, perfil publicado voluntariamente e solicitação de contato ao profissional escolhido. Hoje o contato é direcionado ao consultório e o paciente somente solicita reagendamento de sessões existentes; o autoagendamento é incremento futuro. A proposta integra o planejamento bloqueado, sem alterar a missão do MVP. Antes da publicação do agendador, a [auditoria de segurança pré-produção](SEGURANCA_PRE_PRODUCAO.md) exige aceite na homologação, sem interromper o desenvolvimento local.


**Decisão atualizada do proprietário (21/12/2026): concluir o Psique como agendador e evoluir para Caminos ERP, plataforma SaaS modular multissegmento.** Saúde será o primeiro mercado de expansão, não uma limitação da arquitetura. O agendador simplificado continuará disponível. Não alterar nome, repositório ou interfaces do MVP agora.

O [plano Caminos ERP v2.0](expansao/CAMINOS_ERP.md) consolida a visão, quatro ambientes, módulos, modelo conceitual, roadmap e avaliação do documento Gemini. A separação é explícita: ERP interno somente para colaboradores autorizados; portal para clientes/pacientes e responsáveis, com escopos independentes. As possibilidades Caminos Sites/Agenda/ERP não pressupõem fusão técnica de projetos.

| Etapa | Escopo |
| --- | --- |
| MVP — execução autorizada | [21 itens](MVP.md), ampliações do [OWNER_SETUP](context/OWNER_SETUP.md), testes, pendências de homologação. |
| Transição pós-MVP | Hiron confirma conclusão e libera expressamente o início da expansão. Não esperar quantidade de clientes ou lançamento comercial; feedback orienta as próximas prioridades. |
| Expansão isolada — planejamento bloqueado | Fundação, pessoas/equipes/unidades, recepção/portal, financeiro completo, clínica, [TISS multioperadora](FASE_2_TISS.md), POS, estoque/compras/fiscal/relatórios e novos segmentos, conforme roadmap futuro. |

Até a liberação, o [Coruja](context/DOT.md) continua exclusivamente na main e no MVP. Não criar branch, fila, código ou migração ERP agora. A branch planejada `expansao/caminos-erp` nascerá da base estável após a autorização. Funcionalidades de expansão somente entram na main depois de aprovação e homologação. Não há promessa de preço, calendário de módulos, integração, provedor ou implantação. Preservar o sistema enxuto para profissionais que não precisam de funções adicionais.

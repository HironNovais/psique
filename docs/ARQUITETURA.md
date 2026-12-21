# Base técnica definida pelo MVP

O [PDF](MVP.pdf) estabelece os limites abaixo. As escolhas de implementação continuam abertas onde o documento não especifica uma solução.

| Área | Requisito |
| --- | --- |
| Isolamento | Usar `psychologist_id` em todas as consultas e rotas de dados do psicólogo. Preservar o limite de acesso também no portal. Ver [Privacidade](PRIVACIDADE.md). |
| Convite | Token expirável de uso único, definição de senha e reenvio pelo psicólogo. |
| Sessão | Google Calendar/Workspace via OAuth, evento associado a `meet_url` e alternativa manual. Validar o acesso antes de [redirecionar](CLINICA.md). |
| Asaas | Manter os [dois fluxos](FINANCEIRO_FISCAL.md) separados. O webhook idempotente contempla `PAYMENT_RECEIVED`, `PAYMENT_OVERDUE` e `SUBSCRIPTION_*`. O desenho da idempotência fica para depois. |
| E-mail | Envio transacional do convite do paciente, lembrete de sessão e aviso de cobrança gerada. |

Nenhum provedor adicional, linguagem, banco ou framework é exigido pelo checklist.

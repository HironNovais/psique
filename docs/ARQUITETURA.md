# Base técnica definida pelo MVP

O [PDF](MVP.pdf) é a base histórica. As [decisões aprovadas](context/OWNER_SETUP.md) de 21/12/2026 complementam e prevalecem em divergência.

| Área | Requisito |
| --- | --- |
| Isolamento | Evoluir o atual `psychologist_id` para limites por organização/tenant e vínculo/papel profissional; migrar dados sem reduzir isolamento. Preservar o limite de acesso também no portal. Ver [Privacidade](PRIVACIDADE.md). |
| Convite | Token de uso único com validade de 24h, definição de senha e reenvio pelo psicólogo; autocadastro profissional separado. |
| Sessão | Google Calendar/Workspace via OAuth, evento associado a `meet_url` e alternativa manual. Validar o acesso antes de [redirecionar](CLINICA.md). |
| Asaas | Manter os [dois fluxos](FINANCEIRO_FISCAL.md) separados. O webhook idempotente contempla `PAYMENT_RECEIVED`, `PAYMENT_OVERDUE` e `SUBSCRIPTION_*`. Implementar adaptadores independentes de conta A/B, checkout hospedado, atualização por vigência, webhooks autenticados/idempotentes e testes locais. |
| E-mail | Transporte desacoplado no ecossistema Zoho (ZeptoMail preferencial, SMTP configurável), fila de convite/recuperação, lembrete, cobrança e comunicações da assinatura; credenciais e envio externo durante homologação. |

Preservar a stack existente (Fastify, PostgreSQL, React, TypeScript) e migrar de forma compatível. Implementar com dados fictícios e sem produção até homologação.

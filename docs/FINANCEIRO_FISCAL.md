# Asaas · dois fluxos financeiros

| | A · Assinatura do psicólogo | B · Cobrança do paciente |
| --- | --- | --- |
| O que está sendo pago | Uso do Psique pelo psicólogo | Consulta do paciente |
| Operação | Criar assinatura recorrente no Asaas | Gerar cobrança por Pix, boleto ou cartão e reenviar o link |
| Psicólogo | Minha Assinatura | Cobranças e pendências no painel |
| Outro perfil | Super Admin acompanha assinaturas, faturas, MRR e situação da conta | Paciente acompanha resumo, extrato com abertas, pagas e vencidas e segunda via de Pix ou boleto |
| Atraso | Bloqueio automático da conta do psicólogo por inadimplência da assinatura | Exibir a pendência da consulta no extrato |

Não reutilizar identificadores de assinatura da plataforma para cobranças de pacientes. Interpretar cada evento do Asaas no fluxo correspondente. A cobrança gerada é um dos envios transacionais previstos na [frente 6](MVP.md).

## Decisão aberta antes de implementar o repasse

O [PDF](MVP.pdf) apresenta subcontas com split ou cobrança centralizada com repasse manual e conciliação. O proprietário ainda precisa escolher o modelo. Nenhuma opção está aprovada por padrão.

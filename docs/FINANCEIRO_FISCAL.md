# Asaas · dois fluxos financeiros independentes

As [decisões de 21/12/2026](context/OWNER_SETUP.md#6-recebimento-direto-do-profissional--modelo-aprovado-fluxo-b) prevalecem onde divergem do PDF original.

| | A · Assinatura do Psique | B · Cobrança do paciente |
| --- | --- | --- |
| O que está sendo pago | Uso do Psique pela organização | Consulta do paciente |
| Conta recebedora | Asaas da plataforma | Conta Asaas independente da organização/profissional |
| Operação | Checkout hospedado, plano mensal único, 30 dias de avaliação, reajuste programado, avisos e recorrência | Pix, boleto ou cartão, checkout/fatura hospedada, reenvio, conciliação; registro manual sem integração |
| Profissional | Minha Assinatura | Cobranças e pendências do consultório |
| Outro perfil | Super Admin acompanha plano, reajustes, assinaturas, faturas, MRR e situação da conta | Paciente acompanha resumo, extrato com abertas, pagas e vencidas e segunda via |
| Atraso | Carência configurável de 7 dias, depois restrição seletiva; jamais revogar portal por dívida do profissional | Exibir a pendência da consulta no extrato; não afeta assinatura do Psique |

Não reutilizar identificadores, segredos ou contas da plataforma nas cobranças B. Interpretar cada evento no fluxo/tenant correspondente. O titular recebe em seu Asaas e pode transferir o saldo por conta própria; não existe repasse pelo Psique, split ou subconta no MVP. A decisão está aprovada, mas os adaptadores B/reajuste/checkout ainda precisam de implementação, testes locais e homologação externa. Não coletar dados de cartão. Ver [regras completas](context/OWNER_SETUP.md) e [checklist vigente](MVP.md).
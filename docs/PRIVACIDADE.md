# Limites de acesso do MVP

A [frente 6](MVP.md) exige isolamento por `psychologist_id` em todas as consultas e rotas. O contexto de acesso deve corresponder ao psicólogo autorizado. No portal também importa o vínculo com o paciente autenticado.

| Perfil | Limite a conferir |
| --- | --- |
| Público | O envio de contato não concede acesso a pacientes, agendas ou cobranças. |
| Psicólogo | Só administra pacientes, agenda, integrações e cobranças do próprio consultório e sua assinatura. |
| Paciente | Só acessa o próprio perfil, sessões e financeiro. O acesso ao Meet exige ainda a janela da consulta. |
| Super Admin | A visão geral da plataforma é de psicólogos, assinaturas, faturas e receita. O mapa não concede acesso geral às sessões de pacientes. |

Na verificação, use dois psicólogos fictícios e pacientes distintos. Confirme que os registros de um não aparecem nas telas ou respostas do outro. Use apenas evidências sem dados pessoais ou segredos.

# Limites de acesso do MVP

A [frente 6](MVP.md) exige isolamento em todas as consultas e rotas (hoje `psychologist_id`). A [decisão de 21/12](context/OWNER_SETUP.md) requer evolução para organização/tenant, identidade e vínculos/permissões de profissionais e gestores, sem regressão. O contexto de acesso deve corresponder à organização e ao perfil autorizado. No portal também importa o vínculo com o paciente autenticado.

| Perfil | Limite a conferir |
| --- | --- |
| Público | A criação de conta profissional confirma e-mail e só concede acesso à própria organização. O envio de contato não concede acesso a pacientes, agendas ou cobranças. |
| Psicólogo | Só administra pacientes, agenda, integrações e cobranças do próprio consultório e sua assinatura. |
| Paciente | Só acessa o próprio perfil, sessões e financeiro. O acesso ao Meet exige ainda a janela da consulta. |
| Super Admin | A visão geral da plataforma é de psicólogos, assinaturas, faturas e receita. O mapa não concede acesso geral às sessões de pacientes. |

Credenciais Asaas próprias por organização, cifradas e com menor privilégio, e segredos de webhook separados; dados mínimos e sem notas clínicas no provedor. Não coletar cartões, expor links ou publicar arte privada. Na verificação, use dois consultórios fictícios com papéis, contas/segredos e pacientes distintos. Confirme que os registros de um não aparecem nas telas ou respostas do outro. Use apenas evidências sem dados pessoais ou segredos.

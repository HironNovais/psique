# Limites de acesso do MVP

A [frente 6](MVP.md) adota a organização como limite de acesso. O campo histórico `psychologist_id` representa `organizations.id` nas tabelas e nos contratos compatíveis. O servidor resolve o contexto interno pela sessão, identidade e vínculo ativos. Há apenas um vínculo por identidade interna nesta versão. O paciente possui credenciais e sessão próprias, sempre vinculadas ao consultório e ao paciente.

| Perfil | Operações permitidas |
| --- | --- |
| Público | Escolher destino ativo para o contato, sujeito à carência. Escolher consultório para login ou recuperação do portal. Um envio de contato nunca autoriza acesso. |
| Proprietário e profissional titular | Ler e revisar contatos. Administrar pacientes e convites, disponibilidade, agenda, Meet e cobranças de consultas da organização. Consultar a própria assinatura e acessar faturas pagáveis. A restrição financeira bloqueia apenas novas captações, novos pacientes e novos agendamentos. |
| Profissional adicional | Consultar a lista de contatos da própria organização, sem acesso a revisões ou dados clínicos. |
| Gestão e secretaria | Consultar contatos, comparar conflitos e registrar a decisão de manter separados na organização. Sem pacientes, agenda, Meet, cobranças, assinatura, credenciais ou administração de contas. |
| Paciente | Acessar o próprio perfil, sessões, solicitações e extrato. A entrada no Meet exige sessão ativa, vínculo, modalidade, situação da consulta e janela válida. |
| Super Admin | Cadastrar e suspender organizações, acompanhar planos, assinaturas, faturas e receita da plataforma. Sem vínculo de equipe, contatos, pacientes ou sessões clínicas. |

As [permissões](../server/organizations.ts) são verificadas no servidor. O login da equipe e a recuperação de senha dependem do vínculo ativo. A alteração de papel ou situação do vínculo revoga as sessões e os links de recuperação daquela identidade. A suspensão da organização afeta todos os seus vínculos e o portal. O atraso do titular preserva o acesso do paciente.

Credenciais Asaas próprias por organização, cifradas e com menor privilégio, e segredos de webhook separados; dados mínimos e sem notas clínicas no provedor. Não coletar cartões, expor links ou publicar arte privada. Na verificação, use dois consultórios fictícios com papéis, contas/segredos e pacientes distintos. Confirme que os registros de um não aparecem nas telas ou respostas do outro. Use apenas evidências sem dados pessoais ou segredos.

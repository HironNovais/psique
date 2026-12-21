# Limites de acesso do MVP

A [frente 6](MVP.md) adota a organização como limite de acesso. O campo histórico `psychologist_id` representa `organizations.id` nas tabelas e nos contratos compatíveis. O servidor resolve o contexto interno pela sessão, identidade e vínculo ativos. Há apenas um vínculo por identidade interna nesta versão. O paciente possui credenciais e sessão próprias, sempre vinculadas ao consultório e ao paciente.

| Perfil | Operações permitidas |
| --- | --- |
| Público | Solicitar confirmação de e-mail para um novo consultório. Somente o link privado permite ativar uma identidade nova de titular. Escolher destino ativo para o contato, sujeito à avaliação e à carência. Escolher consultório para login ou recuperação do portal. Um envio de contato nunca autoriza acesso. |
| Proprietário e profissional titular | Convidar, alterar funções e revogar integrantes da própria organização. Ler e revisar contatos. Administrar pacientes e convites, disponibilidade, agenda, Meet e cobranças de consultas da organização. Consultar a própria assinatura e acessar faturas pagáveis. A restrição financeira bloqueia apenas novas captações, novos pacientes e novos agendamentos. |
| Profissional adicional | Consultar a lista de contatos da própria organização, sem acesso a revisões ou dados clínicos. |
| Gestão e secretaria | Consultar contatos, comparar conflitos e registrar a decisão de manter separados na organização. Sem pacientes, agenda, Meet, cobranças, assinatura, credenciais ou administração de contas. |
| Paciente | Acessar o próprio perfil, sessões, solicitações e extrato. A entrada no Meet exige sessão ativa, vínculo, modalidade, situação da consulta e janela válida. |
| Super Admin | Cadastrar e suspender organizações, acompanhar planos, assinaturas, faturas e receita da plataforma. Sem vínculo de equipe, contatos, pacientes ou sessões clínicas. |

As [permissões](../server/organizations.ts) são verificadas no servidor. O login da equipe e a recuperação de senha dependem do vínculo ativo. A alteração de papel ou situação do vínculo revoga as sessões e os links de recuperação daquela identidade. A suspensão da organização afeta todos os seus vínculos e o portal. O atraso do titular e a avaliação expirada preservam o acesso do paciente. O [cadastro](../server/signup.ts) usa HMAC do documento, mantém a autorização de uso e separa conflitos para revisão pelo Super Admin. O painel de revisão mostra o pedido verificado e o tipo de conflito, sem expor documento, HMAC ou titular do registro anterior. O uso de dados reais exige validar identidade, retenção, privacidade, transporte e gestão de chaves.

A [gestão da equipe](../server/team.ts) não permite nomear outro titular ou administrador, transferir identidade, definir senhas nem excluir o histórico. O convite tem uso único e prazo configurável. O destinatário confirma o consultório e a função antes de obter acesso. O aceite registra a verificação local do e-mail. Uma troca de função desativa o acesso até novo aceite. A auditoria registra organização, autor, destino ou convite, função, ação e instante. Ela não armazena senha nem token.

Pacientes, disponibilidade e consultas têm referência composta ao consultório e ao perfil do titular. A atribuição a outros profissionais continua bloqueada até que agenda, disponibilidade, portal, Google e processos em segundo plano respeitem o escopo individual.

Credenciais Asaas próprias por organização, cifradas e com menor privilégio, e segredos de webhook separados; dados mínimos e sem notas clínicas no provedor. Não coletar cartões, expor links ou publicar arte privada. Na verificação, use dois consultórios fictícios com papéis, contas/segredos e pacientes distintos. Confirme que os registros de um não aparecem nas telas ou respostas do outro. Use apenas evidências sem dados pessoais ou segredos.

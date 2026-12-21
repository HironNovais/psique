# Limites de acesso do MVP

A [frente 6](MVP.md) adota a organização como limite de acesso. O campo histórico `psychologist_id` representa `organizations.id` nas tabelas e nos contratos compatíveis. O servidor resolve o contexto interno pela sessão, identidade e vínculo ativos. Há apenas um vínculo por identidade interna nesta versão. O paciente possui credenciais e sessão próprias, sempre vinculadas ao consultório e ao paciente.

| Perfil | Operações permitidas |
| --- | --- |
| Público | Solicitar confirmação de e-mail para um novo consultório. Somente o link privado permite ativar uma identidade nova de titular. Escolher destino ativo para o contato, sujeito à avaliação e à carência. Escolher consultório para login ou recuperação do portal. Um envio de contato nunca autoriza acesso. |
| Proprietário e profissional titular | Gerenciar equipe, contatos, convites de pacientes, disponibilidade, valores, pacientes e agenda por profissional da organização. Gerenciar cobranças de consultas e a assinatura. Conectar somente o próprio Google e acessar apenas as próprias chamadas. Consultar registros de profissionais inativos. |
| Profissional adicional | Ler contatos do consultório. Consultar, cadastrar e editar os próprios pacientes (nome e frequência na edição). Definir horários, operar a própria agenda e conectar o próprio Google. Sem acesso a exclusão, troca de e-mail, convite de paciente, valores, cobrança, assinatura ou equipe. |
| Gestão e secretaria | Consultar e revisar contatos. Selecionar profissional ativo, consultar nome e e-mail de seus pacientes, horários e consultas agendadas ainda não encerradas. Agendar, decidir pedidos de horário, reagendar e cancelar. Sem frequência, texto do pedido, histórico de sessões, conclusão, Meet, valores, credenciais ou gestão de contas. |
| Paciente | Acessar o próprio perfil, sessões, solicitações e extrato. A entrada no Meet exige sessão ativa, vínculo, modalidade, situação da consulta e janela válida. |
| Super Admin | Cadastrar e suspender organizações, acompanhar planos, assinaturas, faturas e receita da plataforma. Sem vínculo de equipe, contatos, pacientes ou sessões clínicas. |

As [permissões](../server/organizations.ts) são verificadas no servidor. O login da equipe e a recuperação de senha dependem do vínculo ativo. A alteração de papel ou situação do vínculo revoga as sessões e os links de recuperação daquela identidade. A suspensão da organização afeta todos os seus vínculos e o portal. O atraso do titular e a avaliação expirada preservam o acesso do paciente. O [cadastro](../server/signup.ts) usa HMAC do documento, mantém a autorização de uso e separa conflitos para revisão pelo Super Admin. O painel de revisão mostra o pedido verificado e o tipo de conflito, sem expor documento, HMAC ou titular do registro anterior. O uso de dados reais exige validar identidade, retenção, privacidade, transporte e gestão de chaves.

A [gestão da equipe](../server/team.ts) não permite nomear outro titular ou administrador, transferir identidade, definir senhas nem excluir o histórico. O convite tem uso único e prazo configurável. O destinatário confirma o consultório e a função antes de obter acesso. O aceite registra a verificação local do e-mail. Uma troca de função desativa o acesso até novo aceite. A auditoria registra organização, autor, destino ou convite, função, ação e instante. Ela não armazena senha nem token.

O [escopo clínico](../server/care.ts) verifica o vínculo do ator, a organização da sessão e o profissional escolhido. A chave composta da consulta exige o mesmo consultório e responsável do paciente. Um paciente tem um profissional, sem transferência neste incremento. O e-mail do paciente continua único dentro da organização. O portal e o histórico persistem após a saída do profissional. A restrição por avaliação ou atraso impede novas captações, novos pacientes e novas consultas em todos os papéis. A suspensão administrativa continua separada.

Credenciais, identidade Google, estado OAuth e eventos pertencem à organização e ao profissional. O worker revalida o vínculo antes de usar a credencial. A revogação ou saída da função remove tokens locais, preserva a associação Google e deixa a limpeza remota dependente de reconexão pela mesma pessoa. O Psique não controla cópias externas de links já entregues. A revisão da agenda antes da saída e a revogação das permissões diretamente no Google fazem parte do procedimento operacional.

Credenciais Asaas próprias por organização, cifradas e com menor privilégio, e segredos de webhook separados; dados mínimos e sem notas clínicas no provedor. Não coletar cartões, expor links ou publicar arte privada. Na verificação, use dois consultórios fictícios com papéis, contas/segredos e pacientes distintos. Confirme que os registros de um não aparecem nas telas ou respostas do outro. Use apenas evidências sem dados pessoais ou segredos.

## Exportação de cadastro e atendimento

A [exportação](../server/export.ts) serve à consulta e à portabilidade dos dados disponíveis no MVP. Use o menor escopo necessário. A avaliação encerrada e o atraso, inclusive após a carência, preservam essa função.

| Acesso | Escopo do arquivo | Conteúdo |
| --- | --- | --- |
| Portal → Meu Perfil → Baixar meus dados | `self` | Próprio cadastro, preferência de lembretes, sessões, pedidos de reagendamento e extrato visível nessa organização. |
| Painel → Pacientes → ícone de download na linha | `patient` | Uma pessoa do escopo do profissional ou do titular. Somente o titular inclui valores e extrato. |
| Pacientes → Exportar meus pacientes | `practice` | Profissional adicional, somente seus pacientes, sessões e pedidos, sem valores. |
| Pacientes → Exportar consultório | `office` | Titular, todos os pacientes da organização e respectivos atendimentos e lançamentos, inclusive de profissionais inativos, independentemente dos filtros em tela. |

Gestão, secretaria e Super Admin não recebem acesso. Confira o escopo no diálogo, digite a senha atual e escolha **Confirmar e baixar**. A resposta é um anexo privado sem cache. O navegador recebe o arquivo completo antes de oferecer o download. Não há link de compartilhamento, envio por e-mail ou arquivo permanente no servidor. Guarde a cópia em dispositivo protegido e descarte-a quando deixar de ser necessária. Sair da conta não apaga arquivos já recebidos.

### Formato v1

`psique-<escopo>-v1.json` usa JSON UTF-8, `formato` igual a `psique`, `versao` numérica 1, `escopo`, `gerado_em`, `fuso` IANA e a lista `registros`. Instantes em ISO 8601 UTC, datas de vencimento locais no formato AAAA-MM-DD, valores em centavos de real. O campo numérico `paciente` relaciona linhas apenas dentro da cópia. Não use a ordem das linhas ou essa referência para juntar arquivos diferentes.

- `cadastro` inclui nome, e-mail, frequência, profissional e CRP quando aplicável. `lembretes` é exclusivo da própria pessoa no portal. `valor_sessao_centavos` é o valor cadastrado acessível ao titular.
- `sessao` traz início, fim, modalidade e situação (`scheduled` agendada, `completed` realizada, `cancelled` cancelada). `solicitacao` e `horario_solicitado` representam o pedido registrado, com estado pendente (`pending`), recusado (`declined`) ou reagendado (`rescheduled`). Campos sem informação podem ser nulos.
- `lancamento` traz origem, ambiente quando aplicável, sessão, modalidade, centavos, vencimento, meio e situação do extrato. `open`, `late` e `paid` indicam em aberto, vencido e pago. Estados de revisão ou processamento não comprovam baixa. A origem `simulation` aparece exclusivamente em modo de simulação.

A projeção exclui notas livres, dados cadastrais do pagador, documentos, credenciais, identificadores internos, endereços de reunião e de fatura. Não inclui a administração da assinatura, leads ou cadastros de equipe.

### Controles e solicitações assistidas

`POST /api/portal/export` e `POST /api/export` exigem sessão ativa da área, contexto da aba, confirmação explícita e senha atual. O servidor resolve organização e papel, valida a atribuição e registra em `export_audit` organização, autor, papel, escopo, paciente quando individual e momento da autorização. A auditoria não armazena o conteúdo nem comprova que o destinatário concluiu o download.

O PostgreSQL mantém uma visão consistente em cursor privado da conexão, com possível uso temporário de disco. Exige conexão dedicada durante a resposta, sem multiplexar transações entre sessões. A aplicação lê até 200 linhas por vez e revalida o acesso sob bloqueio a cada lote. Uma revogação interrompe os lotes seguintes. Limites por instância de duas exportações simultâneas, cinco tentativas por IP por rota por minuto, 3 s de espera por bloqueio, 12 s por instrução SQL e 60 s para a transmissão. Em caso de interrupção descarte cópias incompletas, confira a sessão e tente um escopo individual. Dimensionar temporários do banco e espaço no dispositivo antes de trabalhar com grandes volumes.

A suspensão administrativa mantém o acesso bloqueado. Em caso de suspensão, perda de acesso ou impossibilidade de obter a cópia, solicite atendimento pelo canal oficial de privacidade do consultório. O responsável deve registrar o pedido sem conteúdo clínico, validar identidade e eventual representação por canal seguro, confirmar organização, finalidade e escopo, encaminhar à equipe autorizada pelo controlador e registrar a resposta e a entrega segura. Sem reativar contas para contornar a suspensão, compartilhar senhas ou enviar o banco inteiro. Antes do uso real, publicar o canal e validar responsáveis, prazos, retenção da auditoria e descarte conforme LGPD e obrigações profissionais.

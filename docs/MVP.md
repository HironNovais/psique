# MVP Psique — Checklist de Telas e Funcionalidades

[PDF original](MVP.pdf) · Escopo de produto e execução. Em caso de divergência, vale o PDF. As caixas registram o andamento conforme o [critério de aceite](ACEITE.md).

Guia de implementação para clientes psicólogos, portal de pacientes, Google Meet e financeiro duplo no Asaas.

**Resumo do modelo:** O Psique opera em arquitetura multi-tenant onde você gerencia os psicólogos (assinatura recorrente), e cada psicólogo cadastra internamente seus pacientes (sem auto-cadastro público), envia convite por e-mail, controla consultas com redirecionamento ao Google Meet e gerencia cobranças via Asaas.

## Mapa rápido de telas para o MVP

| Ator | Telas essenciais | O que resolve |
| --- | --- | --- |
| Você (Super Admin) | Login Admin, Lista de Psicólogos, Assinaturas & Faturas | Controla quem paga o Psique, ativa ou suspende contas e acompanha receita. |
| Psicólogo (Cliente) | Login, Dashboard, Pacientes (CRUD + Enviar Convite), Agenda, Cobranças, Minha Assinatura, Integrações (Google/Asaas) | Opera o consultório, dispara cobranças dos pacientes e mantém a assinatura ativa. |
| Paciente | Ativação por E-mail, Login, Dashboard, Minhas Sessões, Financeiro, Perfil | Confirma o cadastro, acessa o link do Meet na hora certa e quita pendências. |
| Público | Landing Page + Formulário de Contato | Capta o lead para o psicólogo iniciar o atendimento e cadastrar internamente. |

## Checklist completo por frente

### 1. Plataforma & Seus Clientes (Psicólogos)

- [ ] Landing page institucional + formulário de captação de leads (pacientes)
  - Implementado em [web/main.tsx](../web/main.tsx), [web/panel.tsx](../web/panel.tsx) e [server/app.ts](../server/app.ts). O visitante escolhe um psicólogo ativo por nome e CRP e envia nome e e-mail. O profissional lê o contato no painel. Testado com dados fictícios em PostgreSQL 17.9 e Chromium, com validação, correção sem perder campos, confirmação e recarga. A contagem de contas permaneceu igual. Sem envio de e-mail.
- [ ] Cadastro de clientes do Psique (psicólogos): dados, CRP, plano e status
  - Implementado no diálogo do Super Admin e em [server/schema.sql](../server/schema.sql). Nome, e-mail, senha definida pelo administrador, CRP, plano de texto livre e situação. Testados cadastro e persistência, formato do CRP e conflitos de CRP e e-mail. Sem consulta a conselho ou contratação de plano.
- [ ] Login, recuperação de senha e bloqueio automático por inadimplência de assinatura
  - Implementação parcial em [server/auth.ts](../server/auth.ts) e [web/main.tsx](../web/main.tsx). Login comum com acesso por perfil e saída. Testados senha incorreta, expiração, limite de tentativas, suspensão manual e reativação sem recuperar a sessão antiga. Falta o bloqueio automático por inadimplência.
  - Recuperação para Super Admin e psicólogo em [server/recovery.ts](../server/recovery.ts), com [caixa local simulada](../README.md#recuperar-a-senha-em-ambiente-local). Testados resposta pública uniforme, hash, expiração configurável, substituição, suspensão, limites e revogação das sessões. Duas confirmações simultâneas aceitaram o link uma única vez. Fluxo pelo Chromium até o novo login. Nenhum e-mail real.
- [ ] Painel Super Admin (seu): lista de psicólogos, MRR, faturas Asaas e ativação manual
  - Implementação parcial em [web/panel.tsx](../web/panel.tsx). Lista, ativação e suspensão testadas pelo navegador. Faltam assinaturas, MRR e faturas Asaas. A restrição de Super Admin único em [server/schema.sql](../server/schema.sql) foi testada com duas inicializações concorrentes. Comparação com os dois HTMLs privados em 1440×900 e 390×844, com fonte e ícones carregados. O público e o Super Admin usam o padrão comum, sem telas equivalentes nas artes. O painel mostra só as ações disponíveis. As tabelas viram listas no celular. Controles de pelo menos 44 px e lilás #6543E8 sob texto branco pequeno (5,96:1 frente a 4,40:1 no original). Testados menu, Escape, retorno de foco, texto longo e largura de 320 px. Capturas privadas. Aguardando avaliação humana.

### 2. Área do Psicólogo & Agenda

- [ ] Dashboard do psicólogo: sessões do dia, pendências financeiras e atalhos
  - Parcial em [web/clinic.tsx](../web/clinic.tsx) e [web/panel.tsx](../web/panel.tsx). Visão Geral mostra sessões de segunda a domingo, separa agendadas e realizadas e exclui canceladas do total. Agenda de Hoje permite reagendar e registrar a realização. Testados no Chromium os indicadores, a busca, os atalhos e a atualização após conclusão. Mantidos os quatro cartões, o painel inferior 2:1 e o menu móvel. Pendências financeiras continuam indisponíveis.
- [ ] CRUD de pacientes (cadastro interno feito pelo psicólogo, sem auto-registro)
  - Implementado em [server/clinic.ts](../server/clinic.ts) e [web/clinic.tsx](../web/clinic.tsx). No Chromium, cadastro interno, busca, alteração e recarga, cancelamento da exclusão e exclusão confirmada. A exclusão com consulta vinculada, inclusive cancelada ou realizada, é bloqueada pelo banco e explicada na tela. O e-mail é único dentro do consultório. O cadastro interno não dá acesso ao portal por si só. O psicólogo pode enviar e reenviar convites na lista de pacientes e conferir a ativação. Alterar o e-mail invalida acesso e links anteriores e exige novo convite. Testados os dois envios na caixa local e a revogação por mudança de e-mail.
- [ ] Agenda do psicólogo: criar, reagendar e cancelar consultas (próximas, hoje e realizadas)
  - Implementada em [server/appointments.ts](../server/appointments.ts) e [web/agenda.tsx](../web/agenda.tsx). O psicólogo pode agendar, reagendar, cancelar mantendo o histórico e confirmar a realização após o término. Realizadas e canceladas ficam sem edição. Usar `CLINIC_TIMEZONE` no ambiente ou em `.env` para o fuso IANA da instalação (padrão `America/Sao_Paulo`). Início e fim são armazenados em `timestamptz`. A agenda se atualiza ao voltar à janela e a cada minuto com a página visível.
  - Testados criação, conflito, reagendamento, cancelamento, recarga, conclusão, virada de dia e retorno do foco ao fechar o modal com Escape. Testes com relógio controlado e dados fictícios no PostgreSQL 17.9 e Chromium. Comparados Agenda, Novo Agendamento e Visão Geral ao HTML privado em 1440×900 e 390×844, com verificação adicional a 320 px. O modal usa data real, fuso e disponibilidade. Os cartões exibem datas completas e ações disponíveis. Há filtros de canceladas e de sessões anteriores ainda sem desfecho. A agenda permite gerenciar o Meet para sessões online. Cobranças seguem pendentes. A Agenda mostra os pedidos recebidos do portal no filtro Solicitações. Manter horário recusa o pedido. Reagendar preenche a sugestão para revisão e validação antes de salvar. Capturas privadas, aguardando aceite visual.
- [ ] Configuração de disponibilidade (dias, horários, duração da sessão e valor padrão)
  - Configuração básica em [server/clinic.ts](../server/clinic.ts). Testados dias, intervalo comum, duração, valor padrão, validação de horários, persistência e preenchimento do novo cadastro. Criação e reagendamento validam o dia e o intervalo completo com a duração vigente. Testado que a mudança de duração não altera reservas existentes.

### 3. Portal do Paciente & Onboarding

- [ ] Tela de ativação por link de e-mail (token expirável + definição de senha do paciente)
  - Implementada em [server/portal-access.ts](../server/portal-access.ts) e [web/portal-access.tsx](../web/portal-access.tsx). Link de uso único com hash em banco. `INVITE_HOURS` configura a validade em horas. O padrão local de 48 h é provisório, sem decisão do proprietário. O reenvio substitui o link anterior. Testados expiração, reenvio na mesma aba, senhas divergentes e rejeição de link usado. Duas ativações simultâneas resultaram em um único sucesso.
  - Acesso por Área do paciente na página inicial ou `/portal/entrar`. Login e recuperação usam profissional, e-mail e sessão própria do portal. Testados recuperação com resposta uniforme, troca de senha, invalidação de sessão, novo login e saída. Recuperação usa `RESET_MINUTES`, com padrão local de 30 minutos. Perfil disponível para consulta dos dados internos. Alterações ficam com o consultório.
- [ ] Dashboard do paciente: próxima consulta, botão de entrar na chamada e resumo financeiro
  - Parcial em [web/portal.tsx](../web/portal.tsx) e [web/portal.css](../web/portal.css). Visão Geral exibe a sessão em andamento ou a próxima agendada, duração, modalidade, fuso, total de realizadas e resumo de atividades. O botão Entrar na Chamada aparece durante a janela de acesso ao Meet. O resumo financeiro continua indisponível.
  - No Chromium, comparadas ativação, Visão Geral, Minhas Sessões e Meu Perfil ao portal lilás privado em 1440×900 e 390×844. Verificados largura de 320 px, estado vazio, menu, Escape, foco e validação. Mantidos cartão lilás, três indicadores e listas. Usado o tom #6A48F5 da arte para contraste com texto branco. Sem barra de demonstração ou campos de perfil fora do cadastro do MVP. Capturas privadas, sem homologação.
- [ ] Histórico de consultas (realizadas e a realizar) + solicitação de reagendamento
  - Implementado em [server/portal.ts](../server/portal.ts), [web/portal.tsx](../web/portal.tsx) e [web/agenda.tsx](../web/agenda.tsx). Sessões futuras, realizadas, canceladas e anteriores sem desfecho. O paciente sugere data, horário e mensagem opcional para sessão futura. A sugestão não reserva horário. Testados pedido duplicado simultâneo, recusa com horário mantido, conflito sem perda do pedido e novo horário após decisão do psicólogo. O resultado aparece no portal. A consulta guarda a última resposta e descarta a mensagem após a decisão.
- [ ] Extrato financeiro do paciente: cobranças abertas, pagas, vencidas e 2ª via (Pix/Boleto)

### 4. Google Meet & Sessões

- [ ] Conexão OAuth com Google Calendar/Workspace para gerar link de Google Meet por consulta
  - Implementados [adaptador](../server/google.ts), [rotas](../server/google-routes.ts) e [Integrações](../web/google.tsx). O psicólogo autoriza a agenda principal pelo [OAuth para servidor web](https://developers.google.com/identity/protocols/oauth2/web-server) com acesso offline, PKCE S256 e apenas `calendar.events.owned`. O estado aleatório de uso único vale 10 minutos e fica vinculado à sessão e ao consultório por hash. Verificador e token de renovação usam AES-256-GCM com contexto por finalidade e consultório. O token de acesso fica apenas em memória.
  - O ambiente requer `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` e `GOOGLE_TOKEN_KEY` (32 bytes aleatórios em 64 dígitos hexadecimais, mantidos em segredo). Registrar a origem HTTPS da aplicação com o caminho exato `/painel/google/retorno`. HTTP só em localhost ou 127.0.0.1. Com configuração incompleta, o OAuth e o processamento automático ficam desativados. Não registrar a consulta da URL de retorno nos logs.
  - A [fila persistente](../server/calendar.ts) cria [eventos privados](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert) com título “Sessão”, horários e conferência, sem pacientes identificados ou convites. Inclui sessões online agendadas ao conectar. Usa `conferenceDataVersion=1`, ID próprio do evento e o mesmo `requestId` em repetições. Consulta [estado da conferência](https://developers.google.com/workspace/calendar/api/v3/reference/events) pendente após 15 s, reconcilia conflito de ID e distingue falha. O servidor verifica a fila a cada 5 s. Erros técnicos têm até três tentativas com intervalo de 30 s.
  - Reagendar, cancelar ou mudar para presencial invalida o link local na mesma transação. Antes da nova conferência, a fila remove o evento antigo. Falhas de remoção podem ser repetidas em Integrações. Desconectar apaga a credencial local, retira links automáticos vigentes e tenta revogar a autorização do projeto no Google. Eventos podem permanecer no Google até reconectar a mesma conta. A conta externa não é conferida por identidade. Conferir o calendário anterior se mudar de conta. Edições feitas diretamente no Google não são sincronizadas.
  - Usados apenas [provedor fictício](../tests/google-fake.ts) e transporte HTTP simulado. Testados estado expirado, recusa, uso único concorrente, isolamento de sessão, renovação expirada, desconexão com falha de revogação, repetição de limpeza e reagendamento durante criação. Sem credenciais, chamadas ao Google ou homologação. Pendentes consentimento real, políticas Workspace e verificação de eventos e chamadas em conta autorizada.
- [ ] Rota/botão de redirecionamento seguro para o Google Meet (valida sessão e janela de acesso)
  - [Portal](../server/portal.ts) e painel validam sessão, conta ativa, consultório, consulta online agendada, horário e URL no servidor. O portal também exige o paciente vinculado. Os dados das telas incluem somente o estado. O navegador recebe o destino no HTTP 302 autorizado, com cache desabilitado. O Psique não controla cópias do endereço depois do acesso.
  - `MEET_BEFORE_MINUTES` antes do início (inclusive) e `MEET_AFTER_MINUTES` após o fim (exclusive) aceitam inteiros de 0 a 1440. Padrões provisórios de 10 minutos cada, sem aprovação comercial. [Testes de API](../tests/google.test.ts) cobrem limites exatos, suspensão, cancelamento e modalidade. [Chromium](../tests/browser.test.ts) verificou os dois redirecionamentos locais sem seguir para o Google. Comparados cartão roxo, ações da Agenda e Minhas Sessões ao material privado em 1440×900 e 390×844, também verificada largura de 320 px. A gestão segura substitui a cópia de link da arte. Integrações usa os cartões do painel. Capturas privadas.
- [ ] Fallback manual de link do Meet caso o OAuth do psicólogo expire ou falhe
  - Em Agenda Clínica → Google Meet, o profissional pode salvar, substituir e remover uma sala da consulta mesmo sem OAuth. Apenas `https://meet.google.com/abc-defg-hij` no formato canônico, sem porta, parâmetros ou fragmento. Validação de formato e domínio, sem consultar a existência da sala. O link manual sobrevive à desconexão e é retirado ao reagendar. Testados URL inválida, conflito de versão e entrada manual.
  - A [validade dos tokens Google](https://developers.google.com/identity/protocols/oauth2) para aplicativo externo em teste com este escopo é de sete dias para o token de renovação. Expiração informada ou `invalid_grant` exige reconexão. O painel indica falha de criação, pendência ou necessidade de reconectar.

### 5. Financeiro com Asaas (Duplo Fluxo)

- [ ] Fluxo A (Assinatura do psicólogo): criar assinatura recorrente no Asaas + tela "Minha Assinatura"
- [ ] Fluxo B (Cobrança do paciente): gerar cobrança Pix/Boleto/Cartão no Asaas e reenviar link
- [ ] Decisão de arquitetura Asaas: subconta/split vs. cobrança centralizada com repasse manual

### 6. Segurança, Webhooks & Base Técnica

- [ ] Isolamento multi-tenant por psychologist_id em todas as queries e rotas
  - Para Meet, a [chave composta](../server/schema.sql) vincula o evento à consulta do consultório. Testados dois psicólogos, sessões distintas, outro paciente do mesmo consultório e de consultório diferente. Sem URL de reunião nas listagens. Reaplicação do esquema duas vezes no PostgreSQL 17.9 preservou a conta fictícia.
  - Implementação parcial para contatos. [Teste de API](../tests/api.test.ts) e [navegador](../tests/browser.test.ts) executados com Fastify e PostgreSQL local, sem Docker disponível. Dois psicólogos fictícios receberam contatos separados. A API recusou troca de identificador, leitura pelo Super Admin e gestão pelo psicólogo. Pacientes, disponibilidade e resumo também foram testados no PostgreSQL 17.9. Dois consultórios usaram o mesmo e-mail de paciente sem compartilhar cadastros. Leitura, alteração e exclusão cruzadas foram recusadas. Na agenda, a [chave composta](../server/schema.sql) impediu vincular paciente de outro consultório. O mesmo horário foi aceito entre consultórios e somente uma de duas reservas simultâneas passou no mesmo consultório. No Chromium, o segundo psicólogo viu os quatro filtros vazios e o total semanal zerado. Testados horários contíguos, liberação após cancelamento, recusa de versão desatualizada e bloqueio de alterações cruzadas. No portal, a sessão vincula `psychologist_id` e `patient_id`. Testados API e Chromium com três pacientes em dois consultórios, inclusive o mesmo e-mail em consultórios distintos. Recusados IDs adulterados, pedido por outro paciente e acesso durante suspensão. A reativação não recuperou sessão nem convite anteriores. Esquema reaplicado sem perda da conta fictícia. Falta verificar o Google em ambiente autorizado e implementar o Asaas.
- [ ] Webhook Asaas idempotente (PAYMENT_RECEIVED, PAYMENT_OVERDUE, SUBSCRIPTION_*)
- [ ] Envio transacional de e-mails (convite do paciente, lembrete de sessão, cobrança gerada)
  - Simulação local de convite e recuperação em `private/outbox/`. Para testar, abra no navegador o campo `path` do JSON mais recente para o destinatário e consultório, a partir da origem local do Psique. Tipos `patient_invite` e `patient_reset`. Arquivos privados com permissão 0600 contêm o link e devem permanecer fora do Git. Sem entrega real, lembrete ou cobrança.

## Pontos de atenção antes de codar no Codex

1. Asaas no duplo fluxo: Defina logo se o repasse dos pacientes aos psicólogos usará subcontas/split ou cobrança vinculada com conciliação, sem misturar identificadores de assinatura da plataforma com cobranças de consulta.
2. Acesso ao Google Meet: Evite expor links soltos; valide autenticação e vínculo da consulta no redirecionamento e armazene meet_url junto ao identificador do evento.
3. E-mail de confirmação do paciente: Utilize token de uso único com expiração (ex.: 24–72h) e botão de reenvio no painel do psicólogo para lidar com spam ou expiração.

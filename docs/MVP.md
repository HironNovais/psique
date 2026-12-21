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
- [ ] Cadastro de clientes do Psique (psicólogos): dados, CRP, plano e status
- [ ] Login, recuperação de senha e bloqueio automático por inadimplência de assinatura
- [ ] Painel Super Admin (seu): lista de psicólogos, MRR, faturas Asaas e ativação manual

### 2. Área do Psicólogo & Agenda

- [ ] Dashboard do psicólogo: sessões do dia, pendências financeiras e atalhos
- [ ] CRUD de pacientes (cadastro interno feito pelo psicólogo, sem auto-registro)
- [ ] Agenda do psicólogo: criar, reagendar e cancelar consultas (próximas, hoje e realizadas)
- [ ] Configuração de disponibilidade (dias, horários, duração da sessão e valor padrão)

### 3. Portal do Paciente & Onboarding

- [ ] Tela de ativação por link de e-mail (token expirável + definição de senha do paciente)
- [ ] Dashboard do paciente: próxima consulta, botão de entrar na chamada e resumo financeiro
- [ ] Histórico de consultas (realizadas e a realizar) + solicitação de reagendamento
- [ ] Extrato financeiro do paciente: cobranças abertas, pagas, vencidas e 2ª via (Pix/Boleto)

### 4. Google Meet & Sessões

- [ ] Conexão OAuth com Google Calendar/Workspace para gerar link de Google Meet por consulta
- [ ] Rota/botão de redirecionamento seguro para o Google Meet (valida sessão e janela de acesso)
- [ ] Fallback manual de link do Meet caso o OAuth do psicólogo expire ou falhe

### 5. Financeiro com Asaas (Duplo Fluxo)

- [ ] Fluxo A (Assinatura do psicólogo): criar assinatura recorrente no Asaas + tela "Minha Assinatura"
- [ ] Fluxo B (Cobrança do paciente): gerar cobrança Pix/Boleto/Cartão no Asaas e reenviar link
- [ ] Decisão de arquitetura Asaas: subconta/split vs. cobrança centralizada com repasse manual

### 6. Segurança, Webhooks & Base Técnica

- [ ] Isolamento multi-tenant por psychologist_id em todas as queries e rotas
- [ ] Webhook Asaas idempotente (PAYMENT_RECEIVED, PAYMENT_OVERDUE, SUBSCRIPTION_*)
- [ ] Envio transacional de e-mails (convite do paciente, lembrete de sessão, cobrança gerada)

## Pontos de atenção antes de codar no Codex

1. Asaas no duplo fluxo: Defina logo se o repasse dos pacientes aos psicólogos usará subcontas/split ou cobrança vinculada com conciliação, sem misturar identificadores de assinatura da plataforma com cobranças de consulta.
2. Acesso ao Google Meet: Evite expor links soltos; valide autenticação e vínculo da consulta no redirecionamento e armazene meet_url junto ao identificador do evento.
3. E-mail de confirmação do paciente: Utilize token de uso único com expiração (ex.: 24–72h) e botão de reenvio no painel do psicólogo para lidar com spam ou expiração.

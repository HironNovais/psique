# Homologação do Psique

O [checklist único](MVP.md) mantém as 21 linhas do [PDF](MVP.pdf). Este roteiro descreve como repetir os testes e obter o aceite de Hiron segundo as [decisões aprovadas](context/OWNER_SETUP.md). Uma simulação local, uma resposta do provedor e uma entrega na caixa de entrada são evidências diferentes.

## Ordem e responsabilidades

1. Engenharia registra a versão, ambiente, horário e fuso. Primeiro use banco descartável, relógio de teste, integrações desligadas, nomes sintéticos e endereços de teste. Não copie uma base de pacientes para homologação. TISS fica na fase 2.
2. Execute instalação, migração, restauração e casos locais. Crie um Super Admin, duas organizações independentes, dois profissionais na primeira, gestor, secretaria, dois pacientes de um profissional e outro do segundo. Repita um e-mail de paciente na outra organização. Use perfis de navegador separados e teste também duas abas com troca de conta.
3. Só depois de autorização específica do proprietário, separe um ambiente HTTPS por provedor e finalidade, use contas de teste consentidas e registre a configuração sem segredos. Isole sandbox de produção por banco, volumes, usuários, carteiras, chaves, destinos e rotas. A aplicação pode acionar workers ao iniciar. Mantenha o tráfego bloqueado até liberar cada ensaio. Não movimente dinheiro real.
4. O responsável por segurança verifica domínio, privacidade, acesso, retenção e restauração antes de qualquer piloto. Hiron valida as telas, parâmetros e condições comerciais e aceita cada linha separadamente. Registre versão, navegador, perfil, resultado, diferença e evidência sanitizada no MVP. Uma falha de isolamento, duplicação, valor divergente ou destinatário errado interrompe a etapa.

## Instalação e configuração

Na raiz, com Bash, Node 24, npm, OpenSSL 3, PostgreSQL 17 e Chromium, use o [passo a passo de bootstrap](../README.md#executar-localmente). Prepare `DATABASE_URL` de teste, execute `npm ci`, `npm test`, `npm run test:browser` e `npm run test:restore`. O navegador requer `CHROMIUM_PATH` local ou `npx playwright install chromium`. O último comando de teste requer o build, utilitários PostgreSQL no PATH e permissão de criar bancos em loopback. Para uso interativo, defina `ADMIN_EMAIL` e `ADMIN_PASSWORD` temporariamente, execute `npm start -- --bootstrap` uma vez, remova essas variáveis e rode `npm start`. Abra `http://127.0.0.1:3000/`. Em instalação nova, o plano aguarda valor positivo do Super Admin.

Os responsáveis devem inserir segredos diretamente no cofre do ambiente ou em arquivo privado com permissões 0600, fora do Git, compartilhado apenas com o processo correto. Não usar chat, argumentos de comandos, histórico de terminal, capturas, tickets ou logs de requisição. No proxy, excluir corpos, cookies, cabeçalhos de autenticação e query OAuth dos registros. Testar HTTPS e encaminhamento da origem, limites por IP, expiração, encerramento de sessão e acesso ao banco com privilégios mínimos.

| Responsável | Variáveis e uso |
| --- | --- |
| Infraestrutura | `POSTGRES_PASSWORD` hexadecimal no Compose, `DATABASE_URL` na execução direta, `HOST` e `PORT` para escuta (local 127.0.0.1 e 3000). Compose publica somente em loopback. `COOKIE_SECURE=true` no HTTPS, cookies HttpOnly e SameSite Strict. `CLINIC_TIMEZONE` padrão America/Sao_Paulo, fuso IANA da agenda configurável na organização. |
| Segurança | Preservar `private/outbox/.mail-key` mesmo com transporte remoto. `SIGNUP_HMAC_KEY` opcional de 64 hexadecimais aleatórios, definida antes do primeiro pedido ou mantida ausente para usar derivação da chave local. `GOOGLE_TOKEN_KEY` e `ASAAS_RECEIVER_ENCRYPTION_KEY` independentes, de 64 hexadecimais cada, protegendo credenciais dos respectivos serviços. Não reutilizar valores entre finalidades. |
| Produto e operação | `SIGNUP_HOURS`, `TEAM_INVITE_HOURS` e `INVITE_HOURS` em 24 h, `RESET_MINUTES` em 30, `TRIAL_DAYS` em 30, `TRIAL_NOTICE_DAYS` em 7,3, `INVOICE_NOTICE_DAYS` em 3, `ACCOUNT_NOTICE_MAX_HOURS` em 48, `REMINDER_MINUTES` em 1440 salvo preferência do consultório. `MEET_BEFORE_MINUTES` e `MEET_AFTER_MINUTES` em 10 por padrão. Validar limites definitivos. |
| Administrador Google e profissional | Habilitar Calendar e consentimento do cliente web, registrar `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` e `GOOGLE_REDIRECT_URI` na origem HTTPS com caminho exato `/painel/google/retorno`, sem query. Configurar a chave de tokens. Cada profissional autoriza a própria conta. |
| Plataforma A | `ASAAS_PLATFORM_ENV=sandbox`, `ASAAS_PLATFORM_KEY` da plataforma, `ASAAS_PLATFORM_WEBHOOK_TOKEN` distinto com pelo menos 32 caracteres, `ASAAS_PLATFORM_CHECKOUT_RETURN` na origem HTTPS com caminho `/painel/assinatura` para cartão. Webhook POST `/api/webhooks/asaas/platform` com `asaas-access-token`. |
| Infraestrutura B e titular do consultório | `ASAAS_RECEIVER_ENV=sandbox` igual a A, chave de criptografia de B, `ASAAS_RECEIVER_ORIGIN` HTTPS sem barra final e `ASAAS_RECEIVER_ALERT_EMAIL` para alertas. Titular informa a própria chave dedicada em Integrações, confere identidade e configura webhook. Rota `/api/webhooks/asaas/receiver/:route` e segredo específicos. Em nova implantação autorizada, `production` exige contas e instalação próprias. |
| Teste local | `LOCAL_CHARGE_SIMULATION=false` normalmente. Somente em base fictícia sem integrações, habilitar `true` e usar `LOCAL_CHARGE_WEBHOOK_TOKEN` exclusivo de pelo menos 32 caracteres para o webhook do simulador. Desligar para lançamentos manuais. |
| Domínio e correio | `MAIL_TRANSPORT=local` e demais campos de correio vazios. Para provedor autorizado, `MAIL_ORIGIN` na origem HTTPS sem caminho e `MAIL_FROM` verificado. `zeptomail` usa `ZOHO_REGION` do agente (us, eu, au, in, jp, ca, ae, sg, uk ou sa) e `ZOHO_SEND_KEY` somente de envio, sem prefixo. Em `zoho-smtp` usar `ZOHO_SMTP_HOST` smtp.zoho.com ou smtppro.zoho.com. Em `zeptomail-smtp` usar smtp.zeptomail.com. Nos dois, `ZOHO_SMTP_PORT` 465 com TLS ou 587 com STARTTLS obrigatório e `ZOHO_SMTP_PASSWORD` próprio. Deixar vazios os parâmetros do transporte alternativo. |

## Restauração e prontidão

Na suíte local, `npm run test:restore` cria dois bancos de nomes aleatórios, inicia o servidor com provedores desligados, cria um trial, convida um paciente, para o processo, copia banco e caixa, restaura, testa chave ausente, alterada e HMAC divergente, inicia o destino duas vezes e remove somente os recursos temporários do ensaio. Compara a identidade anterior, testa ativação única, tentativa de repetir trial e novo cadastro. O endpoint `GET /api/ready` retorna apenas `ready` verdadeiro com HTTP 200 ou falso com 503 quando a consulta ao esquema falha. Um processo em execução pode estar indisponível. O endpoint não mede entregas, filas ou conectividade externa.

**Ensaio futuro com Docker Compose v2.** Usar somente dados fictícios, armazenamento privado cifrado e projeto de destino inédito. Conferir o nome do projeto de origem, digests de imagem e versão do esquema. Parar todas as instâncias, workers, produtores e acesso externo antes de copiar. Preservar em cofre separado as versões originais das chaves e a configuração completa do transporte e integrações. Restringir o acesso aos arquivos de dump e tar. O segundo projeto precisa de portas livres.

```bash
set -eu
umask 077
backup=$(mktemp -d)
docker compose stop app
docker compose exec -T db pg_dump -U psique -d psique -Fc --no-owner > "$backup/db.dump"
docker compose run --rm -T --no-deps app tar -C /app/private/outbox -cpf - . > "$backup/caixa.tar"
(cd "$backup" && sha256sum db.dump caixa.tar > manifesto && sha256sum -c manifesto)
docker compose stop db
```

Transferir o conjunto por canal protegido e conferir o manifesto contra cópia confiável. Usar uma sessão limpa de Bash com o mesmo caminho `backup` ou redefini-lo no destino. Preparar `.env.restore` privado na raiz com senha de banco própria, modo original de `SIGNUP_HMAC_KEY`, correio local e sem credenciais externas exportadas. Confirmar que o projeto e os volumes de destino ainda não existem. Não usar `down -v` ou restaurar sobre a origem.

```bash
set -eu
destino="psique-restauro-$(openssl rand -hex 6)"
restauro() { docker compose --env-file .env.restore -p "$destino" "$@"; }
(cd "$backup" && sha256sum -c manifesto)
restauro build app
restauro up -d --wait db
restauro exec -T db pg_restore -U psique -d psique --exit-on-error --no-owner --no-privileges < "$backup/db.dump"
restauro run --rm -T --no-deps app tar -C /app/private/outbox -xpf - < "$backup/caixa.tar"
restauro run --rm -T --no-deps app node server/start.ts --check
```

`--check` reaplica o esquema e valida a identidade sem iniciar servidor ou workers. A pasta deve ser privada 0700 e a chave, arquivo regular 0600 de 32 bytes. Em bancos anteriores ao registro de `mail_identity`, conferir a cópia original independentemente antes da primeira inicialização normal que fixa a identidade. Sem fingerprint anterior e com HMAC explícito, o banco antigo sozinho não comprova a chave de correio. Nunca editar `signup_key`, `mail_identity` ou `delivery_route` para contornar divergências.

Apenas no ensaio fictício, executar `restauro up -d --wait app`, verificar `curl -fsS http://127.0.0.1:3000/api/ready`, parar com `restauro stop app` e iniciar novamente. Conferir o cadastro anterior, convite ainda válido e uso único, fila e novo cadastro. Em recuperação operacional futura, manter o destino isolado até conciliar efeitos posteriores ao backup (faturas, avisos, eventos e revogações), sessões e tokens que poderiam voltar a valer. Restaurar os segredos corretos e autorizar uma única instância escritora. Não repetir POST, disparo ou baixa por ausência no backup. Manter a origem parada e o conjunto original íntegro até verificar a recuperação.

## Casos de aceite por linha do PDF

Em cada linha, registrar o que foi observado e o que falta verificar. Usar a [matriz de permissões](PRIVACIDADE.md). Para cada página e diálogo pertinente, comparar lado a lado com os HTMLs privados do painel e do portal em 1440 × 900, 390 × 844 e 320 × 640. Conferir Plus Jakarta Sans, composição lilás padrão, menu lateral e móvel, cartões, tabelas, altura das ações, foco, Escape, zoom, teclado virtual, campos inválidos e estados vazio, indisponível e carregando. Repetir em aparelhos físicos com Safari/iOS e Chrome/Android, além de desktop. Guardar evidências privadas com identidade sintética. Não distribuir as artes, tokens, faturas ou URLs assinadas.

| Caso | Ação por perfil | Resultado esperado | Evidência e limite |
| --- | --- | --- | --- |
| 1 | Público envia contatos simultâneos variando maiúsculas, telefone com DDI e uma colisão entre dois contatos. | Um ID por consultório, primeira e última data, conflito separado para revisão, nenhum cadastro de paciente. | Painel e resposta pública uniforme. Conferir legibilidade e texto de privacidade. |
| 2 | Titular pede link e confirma cadastro, repete CPF, CNPJ numérico ou alfanumérico e CRP. Admin cria outra organização. | Somente e-mail confirmado inicia trial de 30 dias sem cartão. Colisão vai para revisão. CRP apenas em psicologia. | Datas, revisão e papéis sem documento integral. Verificar aceitação do documento pelo provedor. |
| 3 | Recuperar senha, vencer trial, simular quatro ciclos atrasados e pagamento parcial, suspender manualmente. | Sessões antigas invalidadas na recuperação. Trial sem carência adicional. Restrição seletiva e suspensão distintas. | Comparar as duas sessões e datas pela matriz abaixo. |
| 4 | Admin define preço, confere MRR, lista e suspende um consultório. | Receita de A separada de B, faturas históricas e suspensão preservadas. | Comparar contratos e somas. Validar preço e critérios com Hiron. |
| 5 | Profissional abre Visão Geral antes e depois de concluir sessão e receber valor. | Agenda e totais respeitam escopo, fuso e dados autorizados. | Capturar antes/depois, inclusive com profissional adicional sem valores. |
| 6 | Criar, buscar, editar, convidar e tentar excluir paciente com histórico. Alterar e-mail. | Histórico protegido, acesso antigo revogado e nova autorização de fatura necessária. | Testar outro profissional e outro consultório. |
| 7 | Dois usuários reservam o mesmo intervalo e criam série com uma colisão. Reagendar, concluir, cancelar. | Uma reserva, série atômica, histórico intacto. Profissionais diferentes podem atender simultaneamente. | Comparar agenda e portal, inclusive reagendamento concorrente. |
| 8 | Configurar turnos, pausa, férias, exceção, duração, intervalo, preço e fuso. | Exige sessão inteira válida, rejeita horário ambíguo ou inexistente, preserva instantes e preços antigos. | Revisão explícita de conflitos. Conferir virada do dia e horário de verão. |
| 9 | Titular convida e reenvia. Paciente tenta os dois links e duas ativações simultâneas. | Só o último link funciona uma vez em 24 h. Expirado e substituído falham. | Caixa local, depois entrega consentida. Sem fragmentos nas capturas. |
| 10 | Paciente entra no consultório correto e abre próxima sessão, resumo, perfil e preferências. | Vê apenas dados próprios, marca correta e ação de chamada quando permitida. | Verificar conta homônima, ausência de sessão e atraso de A. |
| 11 | Paciente solicita mudança. Profissional aceita, recusa ou altera a sessão durante o pedido. | Agenda só muda após ação válida. Histórico permanece. | Conferir ambas as telas e notificação de conflito. |
| 12 | Abrir extrato manual e hospedado, segunda via, vencida, cancelada e estornada. | Mesma fatura enquanto elegível. Nenhum redirecionamento com autorização desatualizada. | Conferir sem dados do pagador no Psique, depois inspecionar a página hospedada autorizada. |
| 13 | Cada profissional conecta seu Google e agenda online. Simular expiração, revogação e tentativa de outra identidade. | Evento único na agenda correta, sem misturar contas, com atualização e retirada conciliadas. | Verificar estado no Calendar após falha, retomada e cancelamento. |
| 14 | Paciente e profissional tentam entrar antes, no limite e depois da janela, inclusive alterando IDs. | Apenas usuários elegíveis recebem redirecionamento. Nenhuma URL antecipada no portal. | Conferir horário e resposta sem guardar Location. Admissão exige teste Google separado. |
| 15 | Inserir link manual inválido e válido, inclusive igual ao automático. Reagendar, desconectar, trocar modalidade e cancelar. | Manual preservado online. Presencial e cancelamento bloqueiam entrada. | Comparar ação, horário e ausência de sobrescrita após worker. |
| 16 | Titular vê proposta durante trial, aceita ao término, abre checkout, paga em ambiente autorizado, regulariza, encerra e recontrata. | Sem antecipação. Contrato, competência e aceite vinculados. Sem duplicar ou perder período pago. | Conferir também reajuste, estorno, histórico e avisos. |
| 17 | Titular registra manualmente ou emite Pix, boleto e cartão hospedado para consultas distintas, reenvia e concilia. | Conta B própria, um pedido por consulta, baixa comprovada e auditoria manual separada. | Verificar privacidade e negativa de cartão, sem cobrança adicional. |
| 18 | Tentar chave A em B e carteira B de outro consultório. Rotacionar e desconectar. | Recusa cruzada. Histórico vinculado à carteira inicial. Recebimento direto. | Inspecionar permissões e destino no painel do provedor sem registrar chaves. |
| 19 | Trocar identificadores, aba, organização, papel ou sessão durante uma escrita. Revogar vínculo e testar logotipo inválido, prévia e reset. | Sem leitura cruzada ou escalada. Identidade visual e credenciais isoladas. | Verificar payload mínimo, resultado transacional e cache após logout. |
| 20 | Repetir eventos A e B em paralelo, com segredo incorreto, rota trocada, valor ou referência divergente e ordem invertida. | Autenticação, deduplicação persistente, nova leitura canônica. Sem baixa por evento isolado. | Registrar contagens e estados sem cabeçalhos nem corpo sensível. |
| 21 | Testar cadastro, equipe, recuperação interna, convite e recuperação de paciente, lembrete, cobrança e aviso de conta. | Vínculo e validade revistos, um aviso por evento. Resultado incerto protegido. | Estados de fila e referência opaca. Separar simulação, aceitação e chegada. |

## Conferências que exigem cuidado adicional

**Papéis e continuidade.** Super Admin não acessa clínica. O titular controla equipe, cobranças, integrações B e plano. Cada profissional opera seus pacientes, horários e seu Google. Gestor e secretaria coordenam agendamentos com contato mínimo, sem histórico, conteúdo do pedido, conclusão, Meet, valores ou credenciais. Revogar membro durante escrita, conferir sessões invalidadas e histórico. Testar personalização de nome, logo raster e paleta em contato público, painel e portal, sem alterar profissional ou CRP.

No último dia de carência (padrão 7 dias corridos) conferir acesso integral, no dia seguinte bloquear novos pacientes, captação e consultas, inclusive séries. Manter login, avisos, assinatura, pacientes, agenda existente, reagendamento, cancelamento, conclusão, Meet, recebimentos B e portal. Conferir âncora fixa em quatro ciclos, três atrasos em seis, redução opcional prospectiva e duas dívidas com apenas uma paga. Suspensão manual bloqueia também o portal e não desaparece por baixa. Testar avisos 7 e 3 dias antes do fim do trial e no término, leitura individual, vencimento, atraso, regularização e retirada de reajuste, inclusive com worker parado.

**Asaas A.** Conferir no sandbox a relação exata de checkout, cliente, assinatura e fatura. Cartão somente hospedado. Pix e boleto exigem ação na fatura. Verificar tentativa terminal, callback sem baixa, resposta perdida e retorno duplicado. Para reajuste em 15/03, preservar dívida de 10/03 e liquidadas. Com aceite prévio, conferir fatura antecipada de 20/03 e ciclo de 20/04. Repetir sem aceite, com aceite tardio, dia 31 e corrida com pagamento e cancelamento. Conferir atualização individual de pendentes futuras e nova leitura, sem alteração em massa. Ao cancelar, confirmar recorrência inativa e destino de cada futura. Preservar dívida e período pago, sem reembolso automático. Para mudar cartão sem jornada hospedada comprovada, usar somente encerramento confirmado e nova contratação elegível. Não guardar dados de cartão.

**Asaas B.** Conferir menor privilégio para identificação, clientes, cobranças e webhook. Excluir saque, transferência e pagamento de contas. Simular quedas entre reserva e resposta, revogação e baixa simultânea ao cancelamento. Reconciliar o pedido original sem novo POST. Diferenciar confirmação, recebimento, disputa e estorno. Conferir quem é o pagador, o destinatário e a autorização antes de compartilhar. Se a página do provedor expuser dados excessivos, interromper a liberação. A autorização do titular registrada no Psique precisa de respaldo verificável do pagador. Conferir a [política de vencidas](../README.md#fatura-do-paciente-na-conta-independente) por conta, método e configuração. Validar o comportamento dos avisos nativos do Asaas.

**Google.** Verificar tela de consentimento, usuários de teste, revisão de escopos sensíveis, `openid` e `calendar.events.owned`, refresh e possível expiração em sete dias no modo externo de teste. Confirmar autoria, ausência de dados clínicos e política de convidados. Testar anfitrião e convidado fictício desconectado e conectado com outra conta. Comparar Workspace e conta pessoal se disponíveis, com e sem anfitrião presente. Registrar necessidade de admissão, recusas e comportamento de link já conhecido. O Psique controla a entrega da URL. A sala tem controles próprios do Google.

**Correio.** Validar domínio e remetente, SPF, DKIM e DMARC, limites, TLS, certificado e portas. Desabilitar rastreamento e retenção de corpo. Agente sandbox ZeptoMail simula entrega, com logs de três dias e sem promoção para live. Chegada à caixa exige outro agente live e teste posterior autorizado com destinatário consentido. Conferir a mesma referência em REST e a chave específica apenas no SMTP CPaaS. Dentro das 24 h de deduplicação do provedor, o worker limita novas tentativas a 23 h. Após queda, mudança de destinatário, origem, conteúdo ou credencial, inspecionar `mail_outbox` e logs por UUID com acesso separado. Nunca remapear a rota nem reenviar automaticamente SMTP comum com resultado incerto após DATA. Conferir atraso, 429, cancelamento e alteração de lembrete. Ver [procedimento e estados](../README.md#transporte-transacional-zoho).

**Aceite humano.** Hiron e responsáveis devem validar valores, vigência, cadência, antecedência, aceite e cancelamento, carência e reincidência, janela Meet, antecedência de lembretes e termos dos provedores. Revisar LGPD, regras aplicáveis do CFP, base legal, operações com terceiros, minimização, retenção, direitos de acesso e exportação, incidentes, restauração e exclusão. Definir custódia de segredos, responsáveis pela reconciliação e critérios para interromper ou reverter uma ativação. Credenciais e acesso real continuam reservados a essa etapa.

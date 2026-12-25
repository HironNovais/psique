# Psique

**25/12/2026 · [Descoberta de psicólogos](docs/DESCOBERTA.md).** Abra `/painel/perfil` com uma conta de psicologia para editar o perfil público, conferir a prévia e autorizar a exibição. Teste `/psicologos` como visitante e confira o pedido em `/painel/contatos` como destinatário. Uma instalação sem perfis verificados e publicados começa com a busca vazia. O portal do paciente continua por convite.

**Escopo aprovado em 23/12/2026.** O [prontuário psicológico individual](docs/PRONTUARIO_PSICOLOGICO.md) integra o MVP. Consulte o [andamento](docs/MVP.md). Para avaliar a interface, baixe [prontuario-psique-compacto.html](docs/design/prontuario-psique-compacto.html) e abra localmente com dados fictícios. O exemplo reinicia ao recarregar e não deve receber informações de pacientes.

O Psique organiza a agenda e as cobranças do psicólogo. O profissional cadastra os pacientes e os convida por e-mail. No portal, cada paciente acompanha as sessões, entra no Google Meet e consulta suas cobranças. O Super Admin gerencia os psicólogos e suas assinaturas.

**[Abrir o checklist do MVP](docs/MVP.md)** · [Consultar o PDF original](docs/MVP.pdf)

O PDF é a base histórica; as [decisões aprovadas do proprietário](docs/context/OWNER_SETUP.md) de 21/12/2026 complementam e prevalecem em caso de divergência. O checklist reproduz os quatro perfis, as seis frentes e os 21 itens na ordem original. O registro de implementação e testes fica no checklist. Nenhuma funcionalidade foi homologada.

O [roteiro de homologação](docs/HOMOLOGACAO.md) cobre os 21 casos, os responsáveis pelas configurações, a validação externa e a recuperação de banco e caixa privada.

**Planejamento futuro — não executável agora:** [Caminos ERP v2.0](docs/expansao/CAMINOS_ERP.md), evolução modular multissegmento. O Coruja deve concluir apenas o MVP atual na `main`; a transição exige confirmação e liberação expressa de Hiron, sem meta de clientes. Expansão em branch separada e promoção somente após aprovação/homologação. Nenhum requisito ERP passa a integrar o checklist atual.

## Como ler o projeto

- [Engenharia SaaS para agentes e revisores](docs/ENGENHARIA_SAAS.md) e [contrato técnico do diretório pós-MVP](docs/expansao/DIRETORIO_TECNICO.md), com [validação reproduzível](docs/expansao/DIRETORIO_VALIDACAO.md).

- [Auditoria de segurança pré-produção](docs/SEGURANCA_PRE_PRODUCAO.md): condição de liberação a executar na homologação; não bloqueia desenvolvimento local.
- [Descoberta de psicólogos no MVP](docs/DESCOBERTA.md) e [proposta multissegmento posterior](docs/expansao/DIRETORIO_PROFISSIONAIS.md). O ERP, os convênios e o autoagendamento permanecem fora desta etapa.


- [Produto](docs/PRODUTO.md) explica quem faz o quê, da captação ao atendimento.
- [Atendimento](docs/ATENDIMENTO.md) liga o painel do psicólogo ao portal do paciente.
- [Integração com o Meet](docs/CLINICA.md) e [Asaas](docs/FINANCEIRO_FISCAL.md) detalham os fluxos previstos.
- [Experiência](docs/EXPERIENCIA.md) orienta a aplicação das referências visuais lilás.
- [Retomada](docs/context/RETOMADA.md), [instruções de trabalho](AGENTS.md) e [missão do DOT](docs/context/DOT.md) orientam as próximas entregas.

**Retomada autorizada:** implementar todas as decisões de 21/12/2026 na `main`. A conta Asaas independente do profissional/organização é o modelo aprovado para recebimento de consultas, separado da conta da plataforma. O cadastro público inicia uma avaliação local. O titular pode contratar durante ou após a avaliação quando houver preço e integração habilitados. Credenciais reais e homologação ficam para depois. Em 22/12/2026, Hiron autorizou o [refinamento final do MVP](docs/context/OWNER_SETUP.md#10-refinamento-final-do-mvp--autorizado-em-22122026): métodos e experiência de pagamento hospedado, dados do pagador, Meu Perfil, segurança e revisão de registro/identidade profissional. São requisitos pendentes de implementação/teste, não recursos homologados. O ERP segue bloqueado.

## Executar localmente

Use somente dados fictícios e um banco de desenvolvimento. Para a primeira execução, deixe as variáveis Google, Asaas e Zoho ausentes, o transporte de mensagens no padrão local e a simulação desligada. O Fastify serve a interface React compilada pelo Vite, as fontes e os ícones na mesma origem. O esquema é aplicado na inicialização. Preserve cópias do banco e da caixa privada antes de atualizar uma instalação existente.

### Windows com Docker Desktop

Com Docker Desktop e Node.js 24 instalados, dê dois cliques em **[Iniciar Psique.cmd](Iniciar%20Psique.cmd)**. Ele usa a pasta do projeto, inicia o Docker se necessário, prepara o `.env` se estiver ausente, compila a aplicação e abre [o Psique local](http://127.0.0.1:3000/) quando o banco e o servidor estiverem prontos. A primeira execução baixa as imagens e pode demorar. Guarde o `.env` junto aos backups privados.

Em um banco novo, crie o primeiro Super Admin uma única vez. Abra o PowerShell na pasta que contém `compose.yaml` e escolha uma senha de teste de 12 a 128 caracteres.

```powershell
$cred = Get-Credential -UserName 'admin@example.test' -Message 'Super Admin local do Psique'
if ($cred) {
    try {
        $env:ADMIN_EMAIL = $cred.UserName
        $env:ADMIN_PASSWORD = $cred.GetNetworkCredential().Password
        docker compose exec -T -e ADMIN_EMAIL -e ADMIN_PASSWORD app node server/start.ts --bootstrap
    } finally {
        Remove-Item Env:ADMIN_EMAIL, Env:ADMIN_PASSWORD
        Remove-Variable cred
    }
}
```

Entre pela **[Área profissional](http://127.0.0.1:3000/entrar)**. Para encerrar a aplicação e o banco mantendo os dados, dê dois cliques em **[Parar Psique.cmd](Parar%20Psique.cmd)**.

### Instalação manual

Os comandos abaixo usam Bash na raiz do projeto. Escolha uma das duas instalações. O Compose requer Docker com o plugin Compose v2 com suporte a `--wait` e OpenSSL. A instalação nativa usa Node.js 24 com npm, PostgreSQL 17 e as ferramentas de linha de comando do banco. A primeira instalação das dependências, das imagens ou do Chromium pode exigir internet. Para repetir os testes de navegador, use Node.js também no host.

### Com Docker Compose

Na raiz, prepare uma vez o `.env` local com Bash e OpenSSL. O comando preserva um arquivo existente. Mantenha a mesma senha ao reutilizar o volume do banco. Para a URL abaixo, use uma senha hexadecimal.

```bash
(
  set -eC
  umask 077
  secret=$(openssl rand -hex 24)
  printf 'POSTGRES_PASSWORD=%s\nDATABASE_URL=postgresql://psique:%s@127.0.0.1:55432/psique\n' "$secret" "$secret" > .env
)
docker compose up --build -d --wait
```

Crie o primeiro Super Admin uma única vez. Digite uma senha de teste com 12 a 128 caracteres e guarde-a localmente. O comando recusa um segundo cadastro administrativo.

```bash
export ADMIN_EMAIL=admin@example.test
read -rsp "Senha local do Super Admin " ADMIN_PASSWORD
echo
export ADMIN_PASSWORD
docker compose exec -T -e ADMIN_EMAIL -e ADMIN_PASSWORD app node server/start.ts --bootstrap
unset ADMIN_EMAIL ADMIN_PASSWORD
```

Abra [Psique](http://127.0.0.1:3000/) e escolha **Área profissional**. Entre como Super Admin e cadastre um psicólogo ativo em **Novo psicólogo**. Defina um plano de teste e uma senha fictícia. Abra a página inicial em uma janela privada e envie um contato ao profissional. Entre nessa janela com as credenciais dele e confira **Contatos**. Na primeira janela, suspenda a conta. Atualize a segunda janela para conferir o encerramento da sessão. A reativação permite um novo login. Use `docker compose down` para parar e preservar o volume.

### Sem Docker e testes

Com o PostgreSQL local iniciado e uma conta autorizada a criar papéis e bancos, prepare uma base nova. Se já dispõe de uma base exclusiva, use sua própria `DATABASE_URL` e pule a criação. O papel da aplicação precisa criar tabelas e, para os testes, esquemas. Use uma senha de teste hexadecimal longa e repita a mesma senha ao preparar o arquivo. Os comandos presumem a porta nativa 5432 e preservam um `.env` existente.

```bash
createuser --pwprompt psique
createdb --owner=psique psique
(
  set -eC
  umask 077
  read -rsp "Senha hexadecimal do papel psique " pgpass
  echo
  printf 'DATABASE_URL=postgresql://psique:%s@127.0.0.1:5432/psique\n' "$pgpass" > .env
)
npm ci
npm run build
```

Na primeira execução, cadastre o Super Admin com uma senha fictícia de 12 a 128 caracteres. A senha não é registrada no `.env`.

```bash
(
  export ADMIN_EMAIL=admin@example.test
  read -rsp "Senha local do Super Admin " ADMIN_PASSWORD
  echo
  export ADMIN_PASSWORD
  npm start -- --bootstrap
)
npm start
```

Abra [a página inicial](http://127.0.0.1:3000/) e siga o mesmo roteiro de cadastro e contato da instalação com Compose. Use `Ctrl+C` para parar. Nas próximas execuções, basta `npm start`. Recompile após alterar o frontend. As alterações no `.env` exigem reinício. Não rode os dois servidores na mesma porta.

### Verificar a instalação

Para os testes, instale também o executável OpenSSL 3 (certificado temporário do SMTP local). Use o PostgreSQL local ou suba somente o banco do Compose com `docker compose up -d --wait db` e o `.env` correspondente à porta 55432. Cada suíte cria e remove um esquema isolado. Use os parâmetros padrão e deixe credenciais externas fora do ambiente de teste. Se já tiver Chromium compatível, defina `CHROMIUM_PATH` para o executável e pule a instalação do navegador.

```bash
npm ci
npm test
npx playwright install chromium
npm run test:browser
```

O teste de navegador compila o cliente, abre um servidor HTTP local em porta livre e salva as capturas em `private/evidence/`. Não versionar capturas, credenciais nem dados locais.

O servidor carrega no início apenas os arquivos JS, CSS, WebP e fontes WOFF/WOFF2 públicos gerados pelo Vite em `dist/assets`. Reinicie após uma nova compilação. Em cada atualização confira `npm audit --omit=dev` contra o registro público, o processamento de imagens com `sharp` e o carregamento das telas em instalação limpa.

### Prontidão e recuperação

Com o servidor em execução, use `curl -fsS http://127.0.0.1:3000/api/ready`. A rota responde 200 com `{"ready":true}` após conferir a versão registrada e a presença dos objetos essenciais do PostgreSQL e 503 com `{"ready":false}` em falha. O Compose usa essa rota para avaliar a aplicação. A disponibilidade do processo ou do banco isolado não comprova funcionamento de workers e provedores.

Faça backup pareado de banco, caixa inteira (incluindo `.mail-key`), configuração e versões originais dos segredos com a aplicação parada. Em instalações na versão atual, `npm start -- --check` verifica a versão e a identidade sem escrever dados, executar DDL, abrir porta ou iniciar workers. Na instalação local, a primeira preparação e as migrações pendentes reconhecidas usam executor único; inicializações já na versão atual não reaplicam o esquema. Para migrar deliberadamente com a aplicação parada e backup pareado, execute `npm start -- --migrate`. Em ambiente de operação real, use um processo separado com `DATABASE_URL` do papel de migração, por exemplo `node server/start.ts --migrate`, e inicie o runtime com a URL do papel de menor privilégio e `PSIQUE_REQUIRE_MIGRATED=true`. O executor não depende de chaves de provedores. A migração da agenda exige a extensão confiável `btree_gist` do PostgreSQL: se o papel migrador não puder criá-la no banco, o DBA deve instalá-la previamente e conceder USAGE ao esquema da extensão. O runtime não cria extensões. O banco deve usar codificação UTF8 para validação e busca Unicode; instalações em SQL_ASCII ou outra codificação são recusadas antes de migrar. Em caso de horários ativos sobrepostos, a migração para antes de alterar os dados; revisar os conflitos com backup preservado. O modo estrito e o modo `--check` recusam banco sem versão atual; em restauração de backup anterior ao registro de versões, migre explicitamente antes de verificar e não substitua a chave da caixa. Nunca substitua a chave ou remova o fingerprint por causa de uma falha. Instalações anteriores ao registro da identidade da caixa exigem conferência independente da cópia original antes da primeira inicialização após atualizar.

Para ensaiar com dados fictícios, use PostgreSQL local descartável, `DATABASE_URL` sem parâmetros em localhost ou 127.0.0.1, papel com `CREATEDB`, `pg_dump` e `pg_restore` compatíveis no PATH. Rode `npm run build` e `npm run test:restore`. O teste cria e remove dois bancos temporários e usa uma caixa privada temporária. Veja [restauração e prontidão](docs/HOMOLOGACAO.md#restauração-e-prontidão) para os passos futuros do Compose.

### Criar um consultório pelo site

A página inicial é institucional. **Criar meu consultório** leva a `/cadastro`, **Área profissional** a `/entrar`, **Área do paciente** a `/portal/entrar` e **Encontrar psicólogos** a `/psicologos`. A avaliação gratuita começa após a confirmação do e-mail e a ativação. O padrão é de 30 dias. Na prévia restrita, abrir a página de cadastro não comprova que o cadastro está liberado.

1. Abra [Psique](http://127.0.0.1:3000/) e escolha **Criar meu consultório**. Informe um e-mail fictício exclusivo, como `titular@example.test`. A opção **Solicitar contato** é para pacientes e não cria conta.
2. Procure o arquivo `signup` para esse endereço na [caixa privada](#caixa-privada-de-mensagens). Abra o campo `path` após a origem local. O link expira em 24 horas por padrão. Um novo envio substitui o anterior. Aguarde 60 segundos entre envios, com até cinco por e-mail em 24 horas. O pedido dá a mesma resposta para e-mails novos e já cadastrados.
3. Confira o e-mail. Preencha o nome, o nome público do consultório e a atividade. Use CRP fictício somente em psicologia. Informe um CPF ou CNPJ de teste com dígitos verificadores válidos, como os das [fixtures](tests/signup.test.ts). Crie uma senha de teste, confirme o uso do documento e ative. Não há cartão ou cobrança. Entre pela **Área profissional**. O paciente continua entrando pelo convite do consultório.
4. Confira o término da avaliação e **Ver plano e contratação**. O prazo começa na ativação. Sem pagamento confirmado, no instante final novas captações, consultas e pacientes ficam bloqueados. O portal, a agenda existente, a recuperação e as operações de atendimento continuam disponíveis. Não há carência adicional. Suspensão administrativa e débitos têm regras próprias. Os consultórios anteriores à migração mantêm a situação anterior.
5. Para conferir a revisão, repita com outro e-mail, outro CRP e o mesmo documento. Entre em outro perfil como Super Admin e abra **Cadastros em revisão**. Uma coincidência de documento pode ser encerrada ou, após verificação independente, autorizada **sem avaliação**. Oriente a pessoa a solicitar outro link, repetir os mesmos dados e aceitar explicitamente essa condição. A conta fica com novas entradas restritas até a contratação. E-mails, CRPs e convites pendentes não podem ser transferidos por essa decisão. A análise não envia mensagem externa.

**Configuração local.** Defina em `.env` e reinicie o servidor ou recrie o serviço no Compose. As condições gravadas na ativação não mudam ao modificar o ambiente.

| Variável | Comportamento |
| --- | --- |
| `TRIAL_DAYS` | Prazo de 1 a 365 dias de 24 horas, padrão 30. |
| `TRIAL_NOTICE_DAYS` | Antecedências inteiras separadas por vírgula, padrão `7,3`. O banco agenda uma ocorrência por prazo válido e uma no término. Após uma interrupção, somente a etapa atual gera um aviso. |
| `SIGNUP_HOURS` | Validade de 1 a 168 horas do link de cadastro, padrão 24. |
| `SIGNUP_HMAC_KEY` | Chave estável de 32 bytes codificada em 64 dígitos hexadecimais. Gere uma vez em ambiente privado, por exemplo com `openssl rand -hex 32`, antes do primeiro pedido. Nunca compartilhe ou versione a chave. |

Na ausência de chave explícita, a instalação local deriva uma chave separada de `.mail-key` no volume da caixa. Use sempre a mesma configuração e faça backup protegido. A primeira solicitação fixa um identificador da chave no banco. Uma chave divergente interrompe a inicialização para proteger a fila e evitar avaliações duplicadas. Não há rotação automática. O CPF, o CNPJ numérico e o alfanumérico são validados localmente e reduzidos a identificadores HMAC. A verificação não consulta conselho, Receita ou identidade civil. Proteja também a caixa local, que permite concluir o cadastro.

### Conferir preço e contratação mensal

1. Como Super Admin, abra **Assinaturas e faturas → Definir preço**, informe o preço positivo em reais e o motivo. Use somente dados fictícios em testes. Confira **Histórico de preços** e recarregue a página pública. A definição inicial é imediata. Use **Programar reajuste** para alterações futuras. O campo de plano do cadastro administrativo legado é descritivo.
2. Como titular, abra **Minha Assinatura**. O botão **Contratar plano** já aparece durante a avaliação. O primeiro pagamento confirmado encerra o teste e os dias restantes não são somados ao plano. Abrir a proposta ou gerar uma fatura pendente preserva o prazo original. Sem preço ou integração, o painel informa que a contratação está indisponível. A rota antiga de criação administrativa está desativada.
3. Para percorrer o restante em segurança, use `npm test` e `npm run test:browser` com os provedores injetados pela suíte. O titular escolhe **Contratar plano**, confere a forma de pagamento, a mensalidade e o primeiro vencimento no dia do aceite em `CLINIC_TIMEZONE`. Confirma a renovação mensal e informa novamente o CPF/CNPJ para cadastro no Asaas. O Psique não recupera o documento do HMAC nem grava o número no contrato. Uma proposta vencida ou desatualizada exige nova conferência.
4. Para os métodos Pix/boleto disponíveis, use **Abrir fatura** a cada mês. No ensaio do titular, Pix direto na criação de assinatura Sandbox retornou `invalid_billingType`; boleto foi conciliado, mas a opção Pix na fatura não foi comprovada. A revisão aprovada deve impedir presunção de disponibilidade em produção ou substituição silenciosa do método. Para cartão recorrente, use **Abrir checkout do Asaas** em até 60 minutos. O cartão fica exclusivamente no provedor. **Atualizar situação** consulta a conciliação. O retorno do checkout por si só não ativa o plano. Confira as capturas privadas `plano-preco`, `plano-proposta`, `assinatura-criar`, `plano-cartao`, `plano-checkout` e `plano-pago`. O navegador de teste confere o redirecionamento HTTP 302 sem segui-lo.

Para testar o prazo sem esperar 30 dias, execute `node --env-file-if-exists=.env --test tests/signup.test.ts` em banco de testes. A suíte controla o relógio e usa configurações próprias.

### Programar e conferir reajustes

1. No Super Admin, abra **Assinaturas e faturas → Programar reajuste**. Informe valor positivo diferente, início da vigência, motivo, antecedência e intervalo dos avisos. Os padrões técnicos são 30 e 7 dias, ajustáveis de 1 a 365. O início deve respeitar a antecedência. Só pode haver uma mudança futura por vez. Para substituí-la, use **Cancelar reajuste**, registre o motivo e programe outra versão. A retirada só é permitida antes da vigência e invalida os aceites daquela versão. Consulte autores, datas e motivos no histórico.
2. A partir da meia-noite de vigência em `CLINIC_TIMEZONE`, novas adesões exigem a versão vigente. Uma proposta antiga exige nova conferência. Para contratos existentes com pedido e conversão comprovados, o titular abre **Minha Assinatura → Revisar reajuste**. Confira os dois valores, o primeiro vencimento elegível e a autorização de recorrência. Sem aceite explícito, o valor contratado permanece. **Cancelar renovação** continua independente. Contratos legados sem pedido verificável exigem revisão e ficam fora da atualização automática.
3. **Avisos de reajuste** permite conferir as entregas internas e marcar cada uma como lida. Há uma entrega por destinatário, contrato, versão e etapa. A rotina de conciliação e a abertura da tela conferem os avisos devidos. Após interrupção, emite-se somente o aviso atual. O aceite interrompe novos lembretes da proposta. O cancelamento da programação gera aviso para quem já havia recebido a proposta. A leitura é compartilhada com a central de notificações.
4. A regra técnica mantém o valor antigo até a vigência, o aceite e a conciliação. O vencimento deve continuar estritamente futuro no dia do processamento. Se cair no próprio dia da vigência ou do aceite, o ciclo iniciado fica protegido. Escolhe-se a próxima âncora mensal livre, respeitando o fim de mês e pagamentos já observados. Uma demora pode adiar o primeiro vencimento afetado. Confira a confirmação na tela. A vigência global não comprova o valor de uma fatura individual.
5. O Super Admin acompanha cada contrato e usa **Conciliar**. O titular pode usar **Atualizar situação**. A reserva persistida contém os IDs e vencimentos a conferir. O adaptador altera a [recorrência](https://docs.asaas.com/reference/atualizar-assinatura-existente) com `updatePendingPayments: false` e cada [cobrança](https://docs.asaas.com/reference/atualizar-cobranca-existente) elegível por ID, conservando meio e vencimento. Exige releitura da assinatura, do extrato e das parcelas. A retomada de uma reserva já emitida usa apenas leituras. Em falha ou revisão persistente, confira o provedor antes de qualquer intervenção. Não apague reservas. O sistema não reenvia uma atualização incerta, mesmo após interrupção entre a reserva e o primeiro envio.
6. Para reproduzir localmente, rode `node --env-file-if-exists=.env --test tests/pricing.test.ts` com PostgreSQL de testes. A suíte injeta o transporte. Homologar prazos, termos, notificações próprias do Asaas, permissões de escrita, emissão antecipada, concorrência com liquidação, cartão e retornos reais antes de habilitar. A API consultada não comprova atualização condicional atômica entre leitura e escrita.

### Conferir notificações da conta

1. Como titular, abra **Notificações** na Área profissional. Confira o contador, filtre por **Não lidas**, use **Marcar como lido** e recarregue a página. A leitura do reajuste também aparece em **Minha Assinatura**. A avaliação usa as etapas gravadas na ativação e deixa de emitir avisos após a primeira conversão comprovada, inclusive se o plano for cancelado depois.
2. Para testar os avisos financeiros sem credenciais, rode `node --env-file-if-exists=.env --test tests/notifications.test.ts` com PostgreSQL de testes e `npm run test:browser`. As suítes injetam um provedor fictício. Durante a restrição por atraso, escolha **Regularizar assinatura**. Confira o saldo atual em **Minha Assinatura** antes de qualquer decisão. Um aviso histórico de uma mensalidade regularizada não quita outras pendências. Os avisos financeiros exigem o ambiente correspondente e o vínculo de titular ativo. Não aparecem para pacientes, equipe ou Super Admin.
3. Confira o tipo `account_notice` na [caixa privada](#caixa-privada-de-mensagens). O aviso aponta só para `/painel/assinatura`. O banco grava o aviso interno e reserva a mensagem na mesma transação. Avisos essenciais de conta independem das preferências de lembrete de consultas. O processador confere titularidade, versão de acesso, endereço atual, ambiente e validade do evento antes da publicação. Troca da versão de acesso invalida cópias pendentes, preservando o histórico no painel.

**Parâmetros técnicos provisórios.** Defina em `.env` e reinicie o servidor ou recrie o serviço no Compose. `INVOICE_NOTICE_DAYS=3` aceita 1 a 30 dias antes do vencimento. A conciliação também confere o próprio dia e o atraso em `CLINIC_TIMEZONE`. Considera uma fatura por tipo de aviso e contrato em cada conciliação, priorizando o vencimento futuro mais próximo e a competência mais recente nos avisos de atraso ou de baixa. A regularização exige a transição da mesma fatura vencida para RECEIVED ou CONFIRMED. A ausência na listagem não comprova pagamento. O histórico de faturas permanece em Minha Assinatura. `ACCOUNT_NOTICE_MAX_HOURS=48` aceita 1 a 168 horas desde a criação do aviso interno para processar a mensagem pendente. O prazo não apaga avisos da central. As antecedências de avaliação e reajuste têm configurações próprias.

O UUID do aviso identifica a [reserva de envio](#transporte-transacional-zoho). A leitura no painel usa o campo independente `read_at`.

### Conferir organizações e equipe

Ao atualizar uma instalação de teste, preserve uma cópia privada do banco e pare a versão anterior antes de iniciar a nova. O servidor aplica [o esquema](server/schema.sql) na inicialização. O UUID do consultório continua o mesmo. A conta anterior entra como proprietária da organização. Volte a entrar como Super Admin e confira que cada organização consta uma vez e mantém a situação da assinatura. Não execute a versão antiga contra o banco migrado.

1. Entre na **Área profissional** como titular e abra **Equipe → Convidar integrante**. Use um nome e um e-mail fictícios exclusivos. Escolha **Gestão**, **Secretaria** ou **Profissional**. Para profissional, informe também a atividade. Apenas psicologia exige e aceita CRP.
2. Clique em **Gerar convite**. Localize o JSON `team_invite` na [caixa privada](#caixa-privada-de-mensagens). Teste **Reenviar** e abra o `path` mais recente após a origem local em outro perfil do navegador. O link anterior perde a validade. O prazo padrão é de 24 horas. Configure `TEAM_INVITE_HOURS` de 1 a 8760 no ambiente e reinicie o servidor ou recrie o serviço no Compose para novos convites.
3. Confira nome, e-mail, consultório, função e acesso. Crie a senha no primeiro aceite, confirme e entre pela **Área profissional**. O profissional adicional lê os contatos e administra os próprios atendimentos. Gestão e secretaria revisam colisões e coordenam horários. Consulte a [matriz de acesso](docs/PRIVACIDADE.md).
4. No painel do titular, confira **Atividade recente**. Use **Revogar acesso** e atualize a aba do integrante. A sessão deve ser recusada. Para restabelecer o acesso, use **Convidar novamente**. **Alterar função** encerra o acesso anterior imediatamente. Nos dois casos, o integrante precisa aceitar um novo convite e conserva a senha. **Cancelar convite** invalida o link e mantém desativado o vínculo anterior.

Cada login interno admite um único vínculo, inclusive quando revogado. Não use o mesmo e-mail para duas organizações. O acesso à caixa local simula a verificação do destinatário, sem entrega externa. Execute `node --env-file-if-exists=.env --test tests/organizations.test.ts tests/team.test.ts tests/care.test.ts` com o banco local de testes e `npm run test:browser` para conferir o fluxo com dados fictícios.

### Conferir a atribuição clínica

1. Com o perfil profissional aceito, abra **Disponibilidade**, escolha dias, início, fim e duração. O titular pode definir o valor padrão desse profissional. Salvar novos horários pelo perfil profissional preserva o valor. **Integrações** usa o Google da própria pessoa. Para os testes locais deixe o OAuth desligado.
2. Como titular, abra **Pacientes** e selecione **Profissional responsável** antes de cadastrar. Confira o nome no diálogo, use um e-mail fictício exclusivo dentro do consultório e envie o convite de portal pela lista. A ativação e o portal identificam o responsável. O login do paciente continua associado ao consultório.
3. Abra **Agenda** pelo menu e confira a seleção. Em **Novo Agendamento**, confirme que o paciente só aparece após aceitar o convite e definir a senha do portal. Confira o e-mail exibido e reserve um horário. Se o titular alterar o e-mail do paciente, ele precisará aceitar um novo convite para receber novas reservas. Troque para seu próprio nome e confira que é possível atender outra pessoa no mesmo horário. A Visão Geral apresenta os pacientes e a agenda do titular, com contatos e pendências financeiras da organização. A seleção acompanha a navegação entre as páginas de pacientes, agenda e disponibilidade. Em outras áreas o titular volta ao próprio contexto clínico.
4. Como profissional, confira a consulta e a opção de administrar o Meet. Gestão e secretaria precisam escolher uma pessoa ativa para consultar nomes e e-mails, agendar, responder aos pedidos de horário, reagendar e cancelar. Confira a ausência de valores, observações dos pedidos, chamadas, conclusão e histórico nesses perfis.
5. Antes de revogar um profissional, revise suas consultas futuras e combine a desconexão do Google. A revogação não cancela nem transfere registros. O titular pode consultar o histórico do vínculo inativo. O portal preserva o histórico e o extrato. Com o vínculo inativo, chamadas, novos pedidos de horário e lembretes ficam indisponíveis. Para voltar a operar esses atendimentos, convide a mesma pessoa novamente para a função profissional. Para retirada de eventos automáticos pendentes é preciso reconectar a mesma identidade Google. A revogação da equipe apaga a credencial local e não remove autorizações no serviço externo.

### Conferir a captação e a revisão de contatos

Use somente dados fictícios. Na página pública, envie `Contato@Example.test` e `+55 (11) 99999-0001`. Reabra a página e repita só com `+5511999990001` e outro nome. Em **Contatos**, confira um registro com o nome mais recente, o e-mail preservado em minúsculas e as duas datas. Pelo menos um canal é obrigatório. O telefone precisa de código do país e número completo. A validação é local e não envia WhatsApp.

Envie outro contato só com `+55 (11) 98765-4321`. Depois combine esse número com o e-mail do primeiro. A confirmação pública permanece igual. No painel, abra **Revisar** e confira os dois registros antes de selecionar **Manter separados**. A revisão arquiva o envio sem alterar os contatos ou pacientes. Repita com outro profissional para conferir o isolamento. A [migração de contatos](server/schema.sql) roda na inicialização e preserva no banco os dados de origem e os registros ambíguos. Não publique históricos nem capturas.

### Conferir o consultório

Em **Disponibilidade**, defina os dias e horários do profissional, a duração em minutos e, como titular, o valor em reais. Em **Pacientes**, use **Novo paciente**. Confira o valor sugerido, salve e busque por nome ou e-mail. Na tabela, use as ações de editar e excluir. No celular, deslize a tabela para ver as últimas colunas. O cadastro interno não envia convites nem gera uma conta de portal.

### Personalizar o consultório e os lembretes

1. Como titular, abra **Configurações** no painel. Preencha o nome de exibição (até 60 caracteres), escolha Lilás, Oceano ou Floresta e confira a prévia do painel e da área do paciente. Desmarque **Usar esta identidade no portal do paciente** para manter o portal Psique lilás. O cadastro da organização, o nome profissional e o CRP permanecem independentes da identidade visual.
2. Para conferir o logotipo, use uma imagem fictícia estática PNG, JPEG ou WebP de até 512 KiB e 2048 × 2048 px. O servidor valida formato e dimensões, decodifica e gera WebP de até 256 × 256 px sem metadados de origem. Apenas essa versão é guardada, no PostgreSQL da organização. O servidor usa `sharp`. Mantenha os pacotes opcionais nativos da plataforma ao executar `npm ci`.
3. Clique em **Salvar configurações** e recarregue. Verifique o painel, o portal após login e a seção **Solicitar contato** do site ao escolher o consultório. Também é possível abrir `/?consultorio=UUID#contato` com o identificador público de um consultório disponível. O nome de exibição e a imagem são públicos nesse formulário. Nunca inclua dados de pacientes, fotos privadas ou segredos. A página institucional e as telas de entrada preservam a marca Psique.
4. Para voltar ao padrão, clique em **Restaurar aparência padrão** e salve. A ação preserva as comunicações. Se outra aba tiver salvado antes, recarregue e revise as alterações. Os atalhos abrem Disponibilidade, Integrações, Cobranças e Minha Assinatura nos fluxos já existentes.
5. Em **Comunicações**, ajuste os lembretes de sessão por e-mail. Informe de 1 a 10080 minutos ou deixe em branco para herdar `REMINDER_MINUTES` (padrão técnico de 1440). Os lembretes continuam habilitados por padrão. Em **Meu Perfil**, cada paciente pode alterar a própria escolha e clicar em **Salvar alterações**. A pausa do consultório preserva a escolha individual. O lembrete depende das duas permissões. Convites, recuperação de senha e comunicações necessárias permanecem independentes dessas preferências.
6. Teste com a [caixa privada](#caixa-privada-de-mensagens). O modo padrão publica em arquivo local. Um aviso descartado antes da entrega pode voltar à fila quando a configuração o tornar devido. A chave por consultório, consulta e instante é preservada. Um aviso já entregue não se repete nesse horário. Reagendar para outro instante cria nova oportunidade de aviso.

### Conferir horários, séries e revisão

1. Em **Disponibilidade**, escolha o responsável. Cada profissional edita seus horários. O titular também define o valor padrão de cada perfil e o fuso IANA do consultório inteiro. Gestão e secretaria podem coordenar reservas dentro dos horários publicados. Para testar, configure segunda das 09:00 às 12:00 e das 14:00 às 18:00, duração de 50 minutos e intervalo de 10. Use **Adicionar período** para separar turnos. Dias sem períodos ficam fechados.
2. Em **Exceções por data**, feche uma segunda futura. Informe a mesma data nos dois campos ou um intervalo inclusivo para férias. Use **Abrir horário especial** para substituir os horários daquele dia ou faixa. São até 120 exceções sem sobreposição e até 12 períodos por dia. Cada período deve comportar a duração padrão e o intervalo.
3. Em **Novo Agendamento**, use as setas de **Horários livres** para localizar a semana anterior ao fechamento. Selecione segunda e 11:00. Também é possível digitar a data e a hora. Escolha repetição semanal e de 2 a 52 sessões, contando a primeira. Confira que as sugestões excluem horários indisponíveis em qualquer data da série. Ao confirmar o horário em conflito, confira as datas recusadas e a ausência de reserva parcial. Ajuste para quinzenal e confirme. Cada ocorrência pode ser reagendada ou cancelada individualmente. Reagendar preserva a duração original salvo edição explícita. A restrição de novas consultas bloqueia também séries.
4. Altere um turno para excluir uma sessão já marcada. Em **Agenda → Revisar**, confira o motivo e decida se deve reagendar, cancelar ou manter a reserva como está. O aviso permanece enquanto existir conflito em consulta agendada ainda não encerrada. O titular deve revisar a agenda de cada profissional após uma mudança de fuso.

A sessão inteira e o intervalo posterior precisam caber em um único período do mesmo dia. O servidor recusa colisões, horas inexistentes ou ambíguas e sessões ou intervalos que cruzem a mudança de horário. A série mantém a hora civil mesmo quando o deslocamento UTC muda entre semanas. Se outro usuário alterar os horários ou o fuso enquanto o formulário estiver aberto, atualize a página e confira os dados antes de confirmar.

Na atualização do esquema, horários antigos passam a um período por dia selecionado, sem intervalo adicional. O formato antigo da API só pode editar perfis que ainda usam o horário comum. Novas gravações enviam a versão das regras e o fuso exibido. O valor padrão sugere valores futuros. Alterá-lo preserva os valores registrados nos pacientes e nas cobranças.

### Conferir a ficha do paciente

Em **Pacientes → Novo paciente**, comece pelo nome e e-mail de teste. O valor e a frequência continuam no cadastro interno. Use **Família e trabalho** e **Emergência** para completar a ficha agora ou depois. Para salvar um contato de emergência, preencha nome e telefone juntos. O CPF é opcional e fica bloqueado depois de salvo.

Após aceitar o convite, o paciente pode completar os dados em **Meu Perfil**, consultar **Meu vínculo** e alterar a senha em **Conta e senha**. Para trocar o e-mail, o titular edita o cadastro e envia novo convite. Use dados fictícios e confira os [limites de privacidade](docs/PRIVACIDADE.md).

### Conferir o portal e a agenda

1. Em **Pacientes**, use **Enviar convite** e depois **Reenviar convite**. Na [caixa privada](#caixa-privada-de-mensagens), procure os arquivos `patient_invite` para o destinatário. Abra o campo `path` após a origem local em outra janela. Verifique a recusa do primeiro link, defina a senha no último e tente reutilizá-lo. A validade padrão é de 24 horas, ajustável por `INVITE_HOURS` entre 1 e 8760. Se houver um valor explícito no ambiente, ele continua prevalecendo.
2. Em **Área do paciente**, escolha o consultório e informe o e-mail e a senha ativados ali. Confira **Consultório atual** e **Meu Perfil**. O portal mantém uma sessão de paciente por perfil de navegador.
3. No painel, crie um **Novo Agendamento** online dentro da disponibilidade. Confira **Visão Geral** e **Minhas Sessões** no portal. Peça outro horário, confira que a agenda permanece intacta e então aceite ou recuse no painel. Teste também um conflito e o cancelamento de uma segunda consulta. A exclusão de paciente com histórico é recusada.
4. Use **Google Meet** na agenda para conferir a validação de um link manual de teste no formato `https://meet.google.com/abc-defg-hij`. Reagende a consulta online e confira que o estado continua **Link manual**. A desconexão do Google e a expiração da autorização também preservam a sala manual. Adotar uma URL automática como manual mantém o evento de origem enquanto a sala estiver em uso. Após reagendar, consulte o horário no Psique, pois o evento de origem pode conservar o horário anterior. Cancelar, mudar para presencial e remover o link retiram o acesso. Não entre em uma sala real. Compare a disponibilidade do botão antes e dentro da janela. O teste automatizado verifica o redirecionamento local sem segui-lo.
5. Ative dois convites de consultórios distintos com o mesmo e-mail e senhas diferentes. No menu, escolha **Trocar consultório** e confirme **Sair e trocar**. Entre no segundo consultório e confira o nome, o profissional, a agenda e o saldo. Teste **Esqueci minha senha** naquele consultório e verifique que a senha anterior deixa de funcionar apenas ali. Para testar duas sessões simultâneas, use perfis de navegador separados.

O fuso inicial segue `CLINIC_TIMEZONE` (padrão `America/Sao_Paulo`) até o titular escolher outro em **Disponibilidade**. A troca muda o horário exibido na agenda, no portal, nos dados de sessão do extrato e em novos lembretes. Os instantes das consultas, links manuais e valores registrados permanecem intactos. Vencimentos e regras financeiras continuam na referência da instalação, independente da edição do calendário.

### Baixar uma cópia dos dados

No portal, use **Meu Perfil → Baixar meus dados**. No painel, abra **Pacientes** e escolha o ícone de download na linha de uma pessoa. Para o conjunto completo, o titular usa **Exportar consultório** e o profissional adicional usa **Exportar meus pacientes**. Confira o escopo, informe a senha atual e confirme. A cópia JSON UTF-8 contém dados sensíveis. Use apenas dispositivo privado. O [formato v1, permissões e atendimento durante suspensão](docs/PRIVACIDADE.md) detalham os limites da cópia. O acesso continua disponível em atraso e após a avaliação.

### Recuperar a senha em ambiente local

Em **Área profissional**, escolha **Esqueci minha senha**. Informe o e-mail fictício de uma conta ativa de psicólogo ou Super Admin. A resposta pública é igual para endereços conhecidos e desconhecidos. A aplicação grava uma mensagem JSON apenas na caixa privada de desenvolvimento, sem envio externo. Abra o arquivo mais recente do destinatário em `private/outbox/`. No Compose, consulte a mesma pasta dentro do contêiner com `docker compose exec app ls -lt private/outbox` e `docker compose exec app cat private/outbox/NOME_DO_ARQUIVO.json`.

Acrescente o campo `path` à origem local `http://127.0.0.1:3000` e abra o endereço no navegador. O fragmento após `#` é segredo e sai da barra de endereço ao abrir a tela. Use o link original se precisar recarregar a página. Após trocar a senha, entre novamente. Os arquivos contêm links sensíveis e persistem no volume local `maildata` mesmo ao recriar o contêiner. Mantenha-os fora do Git e das capturas.

Cada solicitação substitui o link anterior. A validade padrão é de 30 minutos, ajustável em `.env` com `RESET_MINUTES` entre 1 e 1440. Reinicie a aplicação ao alterar o valor ou recrie o serviço no Compose. A solicitação e a confirmação têm limites separados de cinco tentativas por minuto por IP nesta instância.

### Caixa privada de mensagens

No padrão `MAIL_TRANSPORT=local`, deixe as demais variáveis de transporte em branco. O servidor processa a fila PostgreSQL a cada cinco segundos. Convites, recuperação dos dois perfis de acesso e cobranças simuladas têm uma primeira tentativa logo após a confirmação no banco. Em caso de falha de gravação, a primeira espera é de 16 a 25 segundos. Confira os arquivos `.json` em `private/outbox/` na instalação local ou dentro do contêiner, conforme a seção anterior. Esse modo não conecta a um provedor.

Use um único diretório de entrega por banco, compartilhado entre as instâncias locais. Ele requer permissões 0700 e suporte a links físicos. As mensagens e a chave aleatória `.mail-key` usam 0600. Proteja esse diretório junto com o banco. Se a chave de uma instalação identificada estiver ausente ou inválida, o processo recusa a inicialização. Restaure o conjunto original antes de retomar a fila. Nunca exponha a pasta pelo servidor HTTP.

Para conferir um lembrete, habilite a preferência no consultório e no portal, salve uma antecedência de 10 minutos em **Configurações** e marque uma sessão fictícia para daqui a mais de dez minutos. Confira o arquivo `session_reminder` quando faltarem dez minutos. Abra o campo `path` no portal autenticado do paciente. O padrão técnico provisório é 1440 minutos, configurável entre 1 e 10080. A janela de entrega começa na antecedência configurada e dura cinco minutos ou metade da antecedência, o que for menor. Lembretes fora da janela são descartados. Reagendar para outro horário permite um lembrete para o novo horário.

### Transporte transacional Zoho

Para testar com dados fictícios, mantenha o padrão local. Com o banco de teste, rode `node --env-file-if-exists=.env --test tests/zoho.test.ts tests/mail.test.ts`. O [teste de transporte](tests/zoho.test.ts) injeta respostas REST e conecta o Nodemailer a um servidor SMTP em loopback, com certificado temporário. O [percurso Chromium](tests/browser.test.ts) exercita o convite pela tela de pacientes, o fragmento privado, a ativação e a recuperação. Nenhuma conta Zoho é necessária.

**Configuração reservada à homologação autorizada.** O servidor e o Compose usam as variáveis abaixo. Proteja o ambiente, o banco, a chave `.mail-key` e os backups. Use `COOKIE_SECURE=true` com HTTPS, `LOCAL_CHARGE_SIMULATION=false`, `MAIL_ORIGIN` com a origem HTTPS canônica do Psique (domínio em minúsculas, sem barra, porta ou caminho) e `MAIL_FROM` com uma única caixa verificada, sem nome de exibição. Escolha somente uma linha e deixe vazios os campos dos outros transportes. Configurações incompletas ou incompatíveis impedem a inicialização. Nunca coloque senhas ou chaves em URLs, argumentos, logs ou capturas.

| `MAIL_TRANSPORT` | Configuração do servidor |
| --- | --- |
| `zeptomail` (preferencial) | `ZOHO_REGION` conforme o [centro de dados](https://www.zoho.com/cpaas/help/api/multiple-data-centers.html) do agente, entre `us`, `eu`, `au`, `ca`, `in`, `jp`, `ae`, `sg`, `uk` e `sa`. `ZOHO_SEND_KEY` recebe só a chave de envio do agente, sem prefixo. [POST /v1.1/email](https://www.zoho.com/cpaas/help/api/email-sending.html) no host regional fixo, `Authorization: Zoho-enczapikey` adicionado pelo servidor, sem redirecionamento, limite de 12 s. |
| `zoho-smtp` | `ZOHO_SMTP_HOST` igual a `smtp.zoho.com` ou `smtppro.zoho.com` conforme a [conta Zoho Mail](https://www.zoho.com/mail/help/zoho-smtp.html). Autenticação com o endereço do remetente e `ZOHO_SMTP_PASSWORD` contendo senha de aplicação. Verificar se o plano permite o uso transacional. |
| `zeptomail-smtp` | [SMTP do agente CPaaS](https://www.zoho.com/cpaas/help/smtp-home.html) com `ZOHO_SMTP_HOST=smtp.zeptomail.com`, usuário fixo `emailapikey` e `ZOHO_SMTP_PASSWORD` exclusivo do agente. Somente esse modo SMTP envia `x-tm-idempotency-key`. |

Em ambos os modos SMTP, defina `ZOHO_SMTP_PORT` como `465` para TLS imediato ou `587` para STARTTLS obrigatório. TLS 1.2 ou superior, certificado e nome verificados, limite total de 15 s. Não há redirecionamento para um host diferente em caso de falha. Se a região exigir outro servidor SMTP, não habilite o transporte até verificar o domínio oficial.

Os links de ativação e recuperação usam token no fragmento. O lembrete aponta a Minhas Sessões, a cobrança ao extrato e o aviso da conta a Minha Assinatura. As rotas exigem autenticação e verificam o acesso no consultório. A mensagem externa é texto simples, sem link de pagamento, Meet, documento de pagador ou anotação clínica. O envio externo é assíncrono. A confirmação de uma solicitação na interface não comprova envio.

**Interrupções e conciliação.** Cada linha em `mail_outbox` guarda o destino lógico da instalação no momento da gravação. A migração conserva o destino local. A mesma configuração e a mesma chave privada devem ser usadas em todas as instâncias. Ao alterar agente, credencial, remetente, região, porta ou origem, interrompa os processadores antigos e confira a fila anterior. Mensagens antigas não migram para a configuração nova. Se a rotação for urgente, revogue primeiro a chave comprometida. Não edite reservas para liberar reenvios.

- `pending` aguarda tentativa. `discarded` indica perda de elegibilidade sem publicação conhecida. `failed` encerra recusas ou tentativas bloqueadas sem evidência de aceite. `sent` registra publicação em arquivo local. `accepted` registra aceite do provedor, inclusive deduplicação comprovada. `published_at` indica quando o Psique registrou esse resultado. Nenhum estado comprova entrega na caixa do destinatário.
- `uncertain` reserva a tentativa antes da chamada e permanece se houver dúvida. A fila guarda HMAC da versão, destinatário e conteúdo, sem nova cópia do corpo ou token. Confere vínculos, validade e estado novamente sob bloqueio. Uma mudança interrompe a retomada. Falhas recuperáveis usam até seis tentativas, espera exponencial a partir de 15 s com acréscimo aleatório de 1 a 10 s e espera do provedor em 429. `retry_at=infinity` encerra a retomada automática.
- [Idempotência CPaaS](https://www.zoho.com/cpaas/help/idempotency_key.html) usa o mesmo UUID por até 23 horas da reserva inicial, com uma hora de margem. Em REST é também `client_reference`. A combinação `TM_7001` e `SM_158` registra `deduplicated` somente após tentativa incerta da mesma reserva. No SMTP comum uma queda sem resposta conclusiva após DATA ou durante a reserva exige conferência. A mensagem conserva o mesmo Message-ID, sem garantia de deduplicação do servidor.
- Em análise autorizada, filtre por UUID e confira `channel`, `attempts`, `reserved_at`, `state`, `retry_at`, `published_at`, `provider_request` e `deduplicated`. Nos [logs CPaaS](https://www.zoho.com/cpaas/help/api/get-email-logs.html), use o agente original, o intervalo e a referência opaca REST. O acesso OAuth de leitura é separado e não pertence ao processador. No SMTP, confira o Message-ID formado pelo UUID e domínio remetente e os registros de submissão. Ausência de registro não prova falha. Não limpe o estado incerto, não gere outro identificador para driblar a janela e não reative um lembrete possivelmente enviado. Um novo convite, recuperação ou reenvio de extrato exige ação explícita e elegibilidade atual.

Antes de habilitar, verificar conta, região, domínio, remetente, SPF, DKIM, DMARC, limites, termos e retenção. Desligar [armazenamento do corpo completo](https://www.zoho.com/cpaas/help/content-setting.html) e [rastreamento de cliques e aberturas](https://help.zoho.com/portal/en/kb/zeptomail/faqs/tracking/articles/what-data-is-collected-from-recipients-to-track-click-and-open-rates) no agente. Verificar também a cópia em Enviados do SMTP comum. O [agente sandbox](https://www.zoho.com/cpaas/help/agent-sandbox.html) simula entrega, conserva logs por três dias e não pode ser promovido. Verificar caixa de entrada exige agente ativo separado, destinatário de teste e autorização específica posterior.

### Recebimentos manuais do consultório

1. Mantenha a simulação desligada e deixe as variáveis Asaas vazias. Como titular, em **Cobranças → Novo lançamento**, selecione uma consulta ainda sem cobrança. Confira valor, vencimento e meio. Escolha **A receber** ou, somente se o valor integral já foi recebido fora do Psique, **Já recebi o valor integral**. O lançamento não cria transação ou mensagem no Asaas. Não informe cartão, chave ou documento de paciente.
2. Abra o painel e o **Financeiro** do paciente correspondente. Confira o valor no extrato manual e a situação conforme o dia no fuso do consultório. O pagamento é combinado com o consultório, sem botão de segunda via. Em **Dar baixa**, confira consulta, valor e meio antes de confirmar o recebimento integral. **Histórico** mostra autoria e horário ao titular. O paciente não tem acesso a essa auditoria.
3. A consulta fica reservada para uma única origem. Reagendar preserva o vínculo. O cancelamento de consulta impede a baixa de um lançamento aberto e mantém o histórico pago. Não há baixa parcial, edição ou estorno manual nesta etapa. Uma cobrança do simulador, inclusive uma reserva pendente, impede outro lançamento para a mesma consulta. A restrição por dívida da assinatura mantém os recebimentos de atendimentos existentes e o extrato.

### Conta Asaas do consultório

Para conferir o fluxo sem conta ou credencial real, rode `node --env-file-if-exists=.env --test tests/receiver.test.ts tests/signup.test.ts` no banco de teste e `npm run test:browser`. A suíte injeta o [transporte fictício](tests/receiver-fake.ts). O servidor padrão permite registros manuais sem configurar Asaas. A conexão B fica indisponível até configuração específica. A emissão Asaas exige também o webhook verificado e autorização explícita por consulta.

**Configuração reservada à homologação autorizada.** Separe banco e segredos por ambiente. Configure a [conta A](#asaas-da-plataforma) e, para B, `ASAAS_RECEIVER_ENV` no mesmo ambiente (`sandbox` ou `production`) e `ASAAS_RECEIVER_ENCRYPTION_KEY` exclusiva e estável de 32 bytes aleatórios em 64 caracteres hexadecimais. Proteja e faça backup da chave fora do repositório. Não troque a chave mestra nem a carteira de A sem uma migração planejada. Use HTTPS e cookies seguros. Nunca inclua credenciais em capturas ou logs de corpo de requisição.

O titular abre **Integrações → Conectar Asaas**, informa o documento da conta recebedora e a chave dedicada do próprio consultório. A verificação compara a [carteira autenticada](https://docs.asaas.com/reference/recuperar-walletid) de cada conta e o CPF/CNPJ informado com os [dados comerciais](https://docs.asaas.com/reference/recuperar-dados-comerciais) de B. Requer `ACCOUNT_INFO:READ` em A e B. Uma carteira ambígua, de outro consultório ou igual à de A impede a conexão. A primeira associação fixa a carteira de A por ambiente e a de B por organização e ambiente. A comparação do documento com o provedor não certifica os poderes de representação do usuário.

Confira as [permissões da chave](https://docs.asaas.com/docs/gerenciamento-de-permiss%C3%B5es-de-chaves-de-api) diretamente no Asaas. As leituras de identidade não comprovam a ausência de permissões excessivas. A emissão exige leitura e gravação de clientes, cobranças e webhooks. Não conceda saque, transferência ou pagamento de contas. Não há divisão de valores ou repasse pela plataforma.

Use **Verificar conexão** para uma nova leitura. Uma falha de verificação exige revisão. **Trocar chave** requer chave inédita da mesma conta e documento. **Desconectar Asaas** elimina a credencial local e conserva o vínculo histórico. Revogue a chave substituída ou desconectada também no painel Asaas. O servidor mantém a chave e um segredo aleatório reservado ao webhook B em um pacote cifrado por organização, ambiente, carteira e versão. Nenhum deles é devolvido ao painel. O webhook exige configuração pelo titular após cada troca de chave.

**Documentos.** Cadastro do titular, contratação de A e verificação de B compartilham a [validação](contracts.ts) de CPF e CNPJ. Aceitam CNPJ numérico ou os 12 primeiros caracteres alfanuméricos e dois dígitos numéricos, como `12.ABC.345/01DE-35`. O cálculo segue a [Receita Federal](https://www.gov.br/receitafederal/pt-br/centrais-de-conteudo/publicacoes/documentos-tecnicos/cnpj/). A normalização remove pontuação e converte letras em maiúsculas antes do HMAC e da transmissão como texto. Conferir a aceitação pelo provedor em homologação. O cadastro clínico permanece sem exigência de documento.

### Fatura do paciente na conta independente

O ensaio local usa [HTTP injetado](tests/receiver-fake.ts) e o PostgreSQL de teste. Mantenha as variáveis externas vazias. Rode `node --env-file-if-exists=.env --test tests/receiver.test.ts` e `npm run test:browser`. A suíte guarda capturas em `private/evidence/emitir-*.png` e interrompe a navegação no 302. Nunca use dados de produção nesses ensaios.

1. **Configurar na homologação autorizada.** Além das chaves descritas acima, definir `ASAAS_RECEIVER_ORIGIN` com a origem HTTPS pública do Psique, sem caminho, porta ou barra final, e `ASAAS_RECEIVER_ALERT_EMAIL` com o endereço para alertas técnicos do Asaas. O Compose repassa essas duas variáveis. Deixar `LOCAL_CHARGE_SIMULATION` desligado. Não reutilizar o banco entre ambientes.
2. **Integrações → Configurar webhook.** Autorize a [criação](https://docs.asaas.com/docs/criar-novo-webhook-pela-api) de um webhook dedicado de cobranças v3 em `POST /api/webhooks/asaas/receiver/:route`. A rota contém um UUID público. O segredo viaja em `asaas-access-token`. Após troca ou reconexão, repita a configuração para atualizar o mesmo recurso e o segredo. Se a criação não for confirmada, a ação procura nome e URL exatos, verifica o ID já conhecido e [atualiza](https://docs.asaas.com/reference/atualizar-webhook-existente) apenas esse destino. Em caso de ausência ou ambiguidade, confira o Asaas. A desconexão local bloqueia autenticação e mantém histórico. Desative o webhook correspondente também no Asaas caso não vá reconectar.
3. **Cobranças → Fatura Asaas.** Selecione consulta, valor, vencimento e Pix, boleto ou cartão. Informe nome e CPF/CNPJ do pagador, inclusive terceiro. Confirme que pode compartilhar a fatura com o paciente. Trocar a consulta limpa os dados do pagador. Alterações no formulário exigem nova confirmação. O Psique [cadastra o pagador](https://docs.asaas.com/reference/criar-novo-cliente) por ordem com notificações do Asaas desabilitadas e [emite uma única cobrança](https://docs.asaas.com/reference/criar-nova-cobranca). O banco mantém um HMAC por referência para conferir nome e documento. Cartão é digitado exclusivamente na [fatura hospedada](https://docs.asaas.com/docs/cobrancas-via-cartao-de-credito). Sem notas clínicas no provedor.
4. **Financeiro do paciente → 2ª via.** Após ativação do portal, a ação abre uma rota autenticada. O servidor confere novamente organização, paciente, conta, pagador e fatura. Só redireciona para o caminho `/i/` no host HTTPS exato de sandbox ou produção. Exige estado canônico não liquidado e instrumento elegível, inclusive após o vencimento quando confirmado. Se a confirmação falhar, contate o consultório. Uma recusa de cartão com fatura ainda pendente permite nova tentativa na mesma fatura. O reenvio usa a fila local e aponta ao extrato. Sem portal ativo, ative por convite e use **Reenviar link**.
5. **Retomar emissão** só pode avançar do cadastro de pagador já comprovado para a primeira emissão autorizada. **Conciliar** confere a reserva original. Cada criação tem reserva durável anterior ao POST. Em resposta incerta, a recuperação usa [clientes](https://docs.asaas.com/reference/listar-clientes) e [cobranças](https://docs.asaas.com/reference/listar-cobrancas) por referência exclusiva, páginas completas e leitura individual. Não exclua reservas. Se faltar prova de criação ou houver divergência, a ordem permanece para conferência mesmo após reinício. Nenhum novo POST de criação é tentado para o recurso incerto.
6. **Conferir situação.** [Eventos](https://docs.asaas.com/docs/webhook-para-cobrancas) antecipam uma nova leitura. O processo de `npm start` procura trabalho a cada 15 s em lotes de até dez. Conciliação periódica em 15 min para revisão, 2 h para pendentes ou confirmadas e 24 h para recebidas, canceladas ou estornadas. Há distinção entre confirmação e recebimento. Estorno parcial, disputa ou devolução em curso suspendem o link. Não há estorno automático nem baixa manual de ordem Asaas. Histórico em `receiver_orders`, `receiver_history` e `receiver_events`.
7. **Agenda e substituição.** Concluir ou mudar apenas o horário/duração preserva o vencimento e a fatura. Cancelar, mudar modalidade/responsável ou confirmar **Retirar fatura** suspende o link interno e aciona conferência para [remover](https://docs.asaas.com/reference/excluir-cobranca) apenas a fatura ainda não paga. Após confirmação de retirada (ou prova de que não chegou à emissão), a consulta não cancelada pode receber outra fatura por ação explícita. O Psique preserva a anterior, relê as retiradas no Asaas antes da emissão hospedada e impede duas reservas vigentes. Resultado ambíguo, baixa, estorno ou disputa não liberam substituição. Não restaure pelo painel Asaas uma cobrança já substituída. Uma contradição conhecida na cobrança anterior bloqueia a segunda via/reenvio da atual até revisão.

**Antes de operar**, validar permissões, domínios, eventos, preservação de nome/documento e referências, aceitação do CNPJ alfanumérico, campos obrigatórios por modalidade, ausência de avisos do Asaas ao pagador, privacidade da fatura quando o pagador é terceiro, limites de API, taxas, prazos, expiração e corrida entre pagamento e remoção. A documentação não assegura exclusão condicional atômica. Falhas antes do envio e respostas perdidas podem ser indistinguíveis após uma queda. Casos sem prova canônica exigem revisão operacional. Nenhuma integração externa foi homologada.

**Compartilhamento.** A emissão registra a confirmação do titular por fatura e versão do contato. Se o nome ou e-mail mudar, ou se a fatura antiga não tiver autorização registrada, confira o cadastro e a fatura original antes de usar **Compartilhar fatura**. A autorização fica auditada e não dispara envio ou emissão. Use **Reenviar link** somente depois de validar o destinatário. Um aviso antigo não é transferido ao novo contato. Confira o respaldo da autorização do pagador e a exposição de dados no Asaas antes de operar.

**Vencidas.** A segunda via e o reenvio usam a mesma fatura. O [retorno da cobrança Asaas](https://docs.asaas.com/reference/recuperar-uma-unica-cobranca) precisa indicar que o boleto aceita pagamento após vencer; o Psique também verifica a janela conhecida e eventos de baixa do registro. Para [Pix](https://docs.asaas.com/docs/cobrancas-via-pix), exige QR atual e não expirado da própria cobrança. A presença de URL não basta. Para cartão vencido e outros casos sem confirmação, confira a cobrança no Asaas; se necessário, use **Retirar fatura**, aguarde confirmação e então emita outra. O Asaas pode [bloquear vencidas por conta](https://central.ajuda.asaas.com/hc/pt-br/articles/31973886083099-%C3%89-poss%C3%ADvel-bloquear-o-pagamento-de-cobran%C3%A7as-vencidas). Verificar essa configuração, fuso de expiração do Pix e disponibilidade real do checkout na homologação. O Asaas é o responsável pelo aceite do pagamento.

### Simulação local de cobranças dos pacientes

O simulador fica desativado por padrão. Quando ligado, substitui a visão manual por dados de teste separados e desabilita a conexão B. Para testar com dados fictícios, defina `LOCAL_CHARGE_SIMULATION=true` no `.env` e reinicie o servidor ou recrie o serviço com `docker compose up -d --build app`. Não configure credenciais reais. A inicialização recusa combinar a simulação com a configuração de B, com produção de A ou com correio externo. O simulador não acessa o Asaas. O webhook local também exige `LOCAL_CHARGE_WEBHOOK_TOKEN` de pelo menos 32 caracteres distinto das credenciais da plataforma.

No painel, abra **Cobranças** e gere uma cobrança para uma consulta. Confira a mensagem `patient_charge` no diretório privado. Abra o caminho local e entre como paciente do consultório para testar a segunda via. Use **Simular pagamento** e confira a atualização no extrato e no painel. O webhook opcional do simulador usa `POST /api/webhooks/local/charges` com `x-local-charge-token`. A interface funciona sem configurar esse webhook. Desative a opção e reinicie para ocultar o extrato simulado e bloquear as operações. Os registros simulados continuam no banco de desenvolvimento. Use bancos separados por ambiente.

### Conferir a carência e o atendimento

No Super Admin, abra **Assinaturas e faturas → Editar carência**. O padrão é de 7 dias corridos após o vencimento. Uma mensalidade vencida no dia 12 mantém o acesso integral até o fim do dia 19. A partir de 00h do dia 20, o painel limita novas entradas enquanto a mensalidade estiver vencida. A referência é o dia civil em `CLINIC_TIMEZONE`. A regra depende da conciliação do estado `OVERDUE`. Depois de confirmado o atraso, a virada de data independe de outro webhook.

O painel mostra o prazo e como regularizar a assinatura. Após a carência, ficam indisponíveis novos pacientes, novas consultas e captação pública. Continuam disponíveis os pacientes e contatos existentes, os convites, a agenda, as alterações de consultas, o Meet, as cobranças de consultas existentes e **Minha Assinatura**. O paciente conserva acesso integral. A baixa não exige novo login, e o painel atualiza ao recuperar o foco ou na consulta periódica. A suspensão manual continua revogando sessões e acessos do portal.

A reincidência inicial é de 3 atrasos nos últimos 6 ciclos mensais. A redução é opcional. O campo em branco mantém o prazo normal. Zero concede acesso até o fim do dia do vencimento. Uma edição cria uma versão para vencimentos a partir do dia seguinte. A redução considera apenas os ciclos anteriores à competência da fatura. A data original permanece fixa mesmo que a baixa ocorra mais tarde. Se não houver data efetiva de pagamento, só se considera atraso já observado na conciliação. Não se estima a data pelo recebimento do webhook.

Para reproduzir sem credenciais, rode `npm test` e `npm run test:browser` nas condições da seção [Verificar a instalação](#verificar-a-instalação). O provedor de assinatura de teste é injetado pela suíte. Confira as capturas locais `carencia-admin`, `assinatura-carencia`, `assinatura-restrita`, `agenda-restrita`, `portal-durante-atraso` e `assinatura-paga`. No término da avaliação a restrição seletiva é imediata e só cessa após a primeira mensalidade conciliada e sem outras restrições. A ausência de uma assinatura em um cadastro legado, por si só, não comprova o fim de uma avaliação.

## Antes de ativar integrações externas

O processo de inicialização recusa configurações parciais de Google ou A, ambientes A/B divergentes e origens HTTPS de integração sem `COOKIE_SECURE=true`. Configure primeiro a instalação local sem provedores.

A demonstração local dispensa todas as credenciais externas. Os provedores fictícios do Google e da assinatura são injetados apenas nos testes. Sem configuração, o painel indica indisponibilidade. Configurar os adaptadores reais pode iniciar tráfego e conciliações ao subir o servidor. Mesmo o sandbox é externo. Aguarde autorização específica de Hiron. Separe bancos, caixas e credenciais por ambiente. Use HTTPS, `COOKIE_SECURE=true`, segredos protegidos e acesso restrito aos registros. Não cole chaves em comandos, capturas ou no Git. Em arquivos de ambiente privados, use aspas simples para preservar valores literais com `$`.

### Google Calendar e Meet

É preciso habilitar a API Calendar, configurar o consentimento e obter um cliente OAuth web para uma conta com permissão de criar conferências. Defina `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` e `GOOGLE_TOKEN_KEY`. Cadastre a mesma origem da aplicação com o caminho exato `/painel/google/retorno`, sem parâmetros. HTTP só é aceito em localhost ou 127.0.0.1. A chave de proteção dos tokens deve ter 64 caracteres hexadecimais aleatórios. Mantenha uma cópia protegida e estável. Perder a chave pode impedir a manutenção de eventos existentes.

O profissional inicia a conexão em **Integrações**. São solicitados `openid` e `https://www.googleapis.com/auth/calendar.events.owned` com acesso offline. A conexão pode criar eventos no calendário principal para sessões online já agendadas. Antes de liberar, validar consentimento, expiração, revogação e remoção de eventos com a mesma conta. Em teste externo o Google pode expirar a autorização em sete dias. A reconexão exige a identidade vinculada. Conferir registros antigos sem identidade antes de migrar.

`MEET_BEFORE_MINUTES` e `MEET_AFTER_MINUTES` aceitam 0 a 1440, com 10 minutos provisórios de cada lado. A entrada abre no início menos a antecedência e fecha no fim mais a tolerância. O Psique controla a entrega do endereço. Uma URL já conhecida depende também dos controles de admissão do Google.

### Asaas da plataforma

O Fluxo A fica desligado sem `ASAAS_PLATFORM_ENV` (`sandbox` ou `production`), `ASAAS_PLATFORM_KEY` e `ASAAS_PLATFORM_WEBHOOK_TOKEN` com pelo menos 32 caracteres, distinto da chave. Isole banco, segredos e conta da plataforma por ambiente. Cartão exige também `ASAAS_PLATFORM_CHECKOUT_RETURN`, URL HTTPS do próprio Psique terminada em `/painel/assinatura`, sem parâmetros. Usar o mesmo retorno para sucesso, expiração e cancelamento. A contratação voluntária durante a avaliação tem primeiro vencimento no dia do aceite.

O webhook HTTPS `POST /api/webhooks/asaas/platform` exige `asaas-access-token`. Habilitar os eventos de pagamentos, inclusive confirmação, recebimento, atraso e reversão, `SUBSCRIPTION_*`, `CHECKOUT_CREATED`, `CHECKOUT_PAID`, `CHECKOUT_EXPIRED` e `CHECKOUT_CANCELED`. O servidor confere IDs e relê os recursos no ambiente da plataforma. Referências para homologação futura incluem [checkout recorrente](https://docs.asaas.com/docs/checkout-com-assinatura-recorrente), [criação de checkout](https://docs.asaas.com/reference/criar-novo-checkout), [eventos](https://docs.asaas.com/docs/eventos-para-checkout), [filtro checkoutSession](https://docs.asaas.com/reference/listar-cobrancas) e [assinaturas](https://docs.asaas.com/docs/faq-assinaturas).

A reserva local antecede a chamada. Em falha ambígua use **Conciliar** ou **Atualizar situação**. Não apague a reserva nem repita a emissão. Sem vínculo inequívoco ou vencimento válido antes da emissão, a tentativa permanece para revisão. Uma recusa inequívoca do cadastro permite corrigir os dados e aceitar novamente. A recusa definitiva da assinatura exige uma nova confirmação pelo titular.

O MRR inclui assinaturas legadas ativas e novas com acesso confirmado, sem as renovações em encerramento. A prova da primeira conversão mantém o valor original após alteração do preço. Para liberar um novo período após estorno, o servidor exige uma mensalidade válida do mesmo contrato no ciclo correspondente. Uma baixa antiga não dá acesso indefinido. A [carência](#conferir-a-carência-e-o-atendimento) e a suspensão manual são independentes.

### Cancelar a renovação e trocar o meio de pagamento

1. Para reproduzir sem acessar o Asaas, execute `npm test` e `npm run test:browser` no [ambiente de teste](#verificar-a-instalação). Os [cenários locais](tests/lifecycle.test.ts) usam um relógio controlado e transporte injetado. No servidor sem configuração externa os comandos financeiros ficam indisponíveis.
2. Como titular, em **Minha Assinatura → Cancelar renovação**, confira o último período pago, o corte no dia do pedido e as parcelas abertas até esse dia. Marque o aceite e clique em **Confirmar cancelamento**. O pedido registra o titular, a tentativa, o instante e as condições exibidas. Se o saldo ou período tiver mudado, atualize e confira novamente.
3. **Encerramento pendente** exige conferência. A inativação da recorrência preserva as cobranças já emitidas. O sistema confere a assinatura, a lista e cada cobrança futura elegível por ID. Somente cobranças pendentes, ainda futuras, com data original, valor, âncora e vínculo conferidos podem ser removidas. Vencidas, parcelas até o corte e pagamentos permanecem. A retirada não solicita reembolso. Em caso de falha ou resposta contraditória, use **Atualizar situação**. Uma cobrança ainda em processamento pode ser paga, inclusive durante o cancelamento.
4. **Renovação cancelada** conserva os períodos pagos. A regra técnica provisória considera a competência desde o vencimento original até o início do próximo vencimento mensal, no fuso de faturamento gravado na contratação. Por exemplo, o ciclo iniciado em 31/01/2032 termina ao iniciar 29/02 e o seguinte termina ao iniciar 31/03. Um pagamento tardio mantém a âncora. Dívidas anteriores seguem exigíveis e quitá-las não reativa a recorrência. Ao fim da vigência, as restrições atingem novas entradas. Continuam permitidos portal, histórico, assistência existente e recebimentos do consultório.
5. Após o encerramento confirmado, o titular pode usar **Reativar assinatura** durante o período pago. Confira preço mensal, vencimento, meio e pagador, marque o aceite e escolha **Agendar reativação**. A conexão do ambiente original é necessária para confirmar. Até o processamento, **Cancelar agendamento** desfaz somente o agendamento. Sem agendamento, use **Nova contratação** quando terminar o período pago. Para trocar de pagador, use a nova contratação. Faturas anteriores permanecem no histórico. Nunca informe o cartão ao Psique.
6. Para um checkout ainda sem assinatura, use **Encerrar checkout**. A expiração local desabilita o link sem liberar uma nova emissão. O servidor verifica o resultado de [cancelar checkout](https://docs.asaas.com/reference/cancelar-um-checkout) e reconsulta pagamentos pelo ID. Se uma assinatura já tiver sido gerada, confira-a e trate sua renovação separadamente.
7. Como Super Admin, em **Assinaturas e faturas → Revisar**, confira a referência e registre o motivo sem dados sensíveis. A revisão normal pede nova leitura. Para checkout com resultado ambíguo, a liberação manual exige comprovação independente no Asaas, evento terminal autenticado correspondente e consulta sem pagamentos. A nova contratação verifica novamente. Sem essas evidências o bloqueio permanece. Não há liberação administrativa genérica.

**Exemplo de reativação.** Com a mensalidade de 22/12 quitada, o período anterior termina no início de 22/01 no fuso do contrato. O titular pode agendar em dezembro pelo valor aceito. O Psique solicita a nova assinatura mensal em 22/01. A primeira mensalidade liquidada cobre de 22/01 até o início de 22/02. Uma quitação tardia não desloca a data original.

- Boleto e Pix direto habilitado exigem pagamento a cada mês. A geração de uma fatura não comprova pagamento. O Asaas pode gerar parcelas seguintes com antecedência, conforme a [FAQ de assinaturas](https://docs.asaas.com/docs/faq-assinaturas). A competência segue o vencimento original. O pagamento por Pix de uma fatura de boleto vinculada mantém a modalidade contratada. Pagamentos avulsos e cobranças de consultas ficam fora do cálculo.
- Para cartão, o titular volta no vencimento e solicita o checkout hospedado. O agendamento não utiliza o cartão anterior. Acesso ao checkout e retorno pelo navegador não comprovam quitação.
- Se o provedor ficar indisponível antes do envio, o serviço tenta novamente no dia acordado para boleto e Pix. Se o dia passar sem emissão e o agendamento continuar aberto, cancele-o e confira uma nova proposta. Em caso de resposta perdida depois do envio, use **Atualizar situação**. A conciliação busca o pedido existente antes de permitir outra tentativa.

No cancelamento, a [atualização de assinatura](https://docs.asaas.com/reference/atualizar-assinatura-existente) usa somente `status: INACTIVE`. A [exclusão da assinatura](https://docs.asaas.com/reference/remover-assinatura) atingiria dívidas antigas e não é usada. O adaptador [consulta a cobrança](https://docs.asaas.com/reference/recuperar-uma-unica-cobranca) antes e depois da [exclusão individual](https://docs.asaas.com/reference/excluir-cobranca). Homologar permissões, forma de retorno dos itens retirados, concorrência entre liquidação e retirada e regra de fim de período antes de ativar. A API consultada não documenta exclusão condicional atômica. Respostas ausentes ou divergentes requerem revisão.

O Fluxo B oferece [registros manuais](#recebimentos-manuais-do-consultório) e [conexão independente](#conta-asaas-do-consultório). A [emissão na conta do consultório](#fatura-do-paciente-na-conta-independente) e a conciliação foram testadas apenas com transporte injetado. Nenhuma configuração da plataforma habilita recebimento de pacientes. Nunca coletar dados de cartão no Psique.

O [transporte Zoho](#transporte-transacional-zoho) permanece desativado por padrão. Consulte [decisões e parâmetros](docs/context/OWNER_SETUP.md), [checklist](docs/MVP.md) e [aceite](docs/ACEITE.md). A ativação externa e o aceite humano continuam reservados.

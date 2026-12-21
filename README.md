# Psique

O Psique organiza a agenda e as cobranças do psicólogo. O profissional cadastra os pacientes e os convida por e-mail. No portal, cada paciente acompanha as sessões, entra no Google Meet e consulta suas cobranças. O Super Admin gerencia os psicólogos e suas assinaturas.

**[Abrir o checklist do MVP](docs/MVP.md)** · [Consultar o PDF original](docs/MVP.pdf)

O PDF define o escopo. O checklist reproduz os quatro perfis, as seis frentes e os 21 itens na ordem original. O registro de implementação e testes fica no checklist. Nenhuma funcionalidade foi homologada.

## Como ler o projeto

- [Produto](docs/PRODUTO.md) explica quem faz o quê, da captação ao atendimento.
- [Atendimento](docs/ATENDIMENTO.md) liga o painel do psicólogo ao portal do paciente.
- [Integração com o Meet](docs/CLINICA.md) e [Asaas](docs/FINANCEIRO_FISCAL.md) detalham os fluxos previstos.
- [Experiência](docs/EXPERIENCIA.md) orienta a aplicação das referências visuais lilás.
- [Retomada](docs/context/RETOMADA.md), [instruções de trabalho](AGENTS.md) e [missão do DOT](docs/context/DOT.md) orientam as próximas entregas.

A decisão sobre o repasse dos pagamentos dos pacientes permanece aberta.

## Executar localmente

Use somente dados fictícios. A interface React e TypeScript é compilada pelo Vite e servida pelo Fastify na mesma origem. O PostgreSQL 17 mantém as contas, as sessões e os contatos. Os arquivos de fonte e os ícones acompanham a aplicação.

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

Com Node.js 24 e PostgreSQL 17 local, defina `DATABASE_URL` no ambiente ou no `.env` para uma base de desenvolvimento. O usuário do banco precisa criar tabelas e, para os testes, esquemas. Rode `npm ci` e `npm run build`. Para preparar o Super Admin, repita o bloco acima trocando a linha de `docker compose exec` por `npm start -- --bootstrap`. Inicie com `npm start`. Recompile após alterar o frontend.

Para os testes, use o PostgreSQL local ou o banco do Compose acessível pelo `.env`. Cada suíte cria e remove um esquema isolado. Se já tiver Chromium compatível, defina `CHROMIUM_PATH` para o executável em vez de instalar o navegador.

```bash
npm ci
npm test
npx playwright install chromium
npm run test:browser
```

O teste de navegador compila o cliente, abre um servidor HTTP local em porta livre e salva as capturas em `private/evidence/`. Não versionar capturas, credenciais nem dados locais.

### Conferir o consultório

Em **Visão Geral**, abra **Disponibilidade** e escolha os dias, um intervalo de atendimento comum a esses dias, a duração em minutos e o valor em reais. Em **Pacientes**, use **Novo paciente**. Confira o valor sugerido, salve e busque por nome ou e-mail. Na tabela, use as ações de editar e excluir. No celular, deslize a tabela para ver as últimas colunas. O cadastro interno não envia convites nem gera uma conta de portal.

### Recuperar a senha em ambiente local

Em **Área profissional**, escolha **Esqueci minha senha**. Informe o e-mail fictício de uma conta ativa de psicólogo ou Super Admin. A resposta pública é igual para endereços conhecidos e desconhecidos. A aplicação grava uma mensagem JSON apenas na caixa privada de desenvolvimento, sem envio externo. Abra o arquivo mais recente do destinatário em `private/outbox/`. No Compose, consulte a mesma pasta dentro do contêiner com `docker compose exec app ls -lt private/outbox` e `docker compose exec app cat private/outbox/NOME_DO_ARQUIVO.json`.

Acrescente o campo `path` à origem local `http://127.0.0.1:3000` e abra o endereço no navegador. O fragmento após `#` é segredo e sai da barra de endereço ao abrir a tela. Use o link original se precisar recarregar a página. Após trocar a senha, entre novamente. Os arquivos contêm links sensíveis e persistem no volume local `maildata` mesmo ao recriar o contêiner. Mantenha-os fora do Git e das capturas.

Cada solicitação substitui o link anterior. A validade padrão é de 30 minutos, ajustável em `.env` com `RESET_MINUTES` entre 1 e 1440. Reinicie a aplicação ao alterar o valor ou recrie o serviço no Compose. A solicitação e a confirmação têm limites separados de cinco tentativas por minuto por IP nesta instância.

### Caixa privada de mensagens

O servidor processa a fila PostgreSQL a cada cinco segundos. Convites, recuperação dos dois perfis de acesso e cobranças simuladas têm uma primeira tentativa logo após a confirmação no banco. Em caso de falha de gravação, a mensagem fica disponível para nova tentativa após 15 segundos. Confira os arquivos `.json` em `private/outbox/` na instalação local ou dentro do contêiner, conforme a seção anterior. Não há transporte de e-mail externo.

Use um único diretório de entrega por banco, compartilhado entre as instâncias locais. Ele requer permissões 0700 e suporte a links físicos. As mensagens e a chave aleatória `.mail-key` usam 0600. Proteja esse diretório junto com o banco. Perder a chave impede a entrega de convites e recuperações ainda na fila. Nesse caso, solicite links novos. Nunca exponha a pasta pelo servidor HTTP.

Para conferir um lembrete, defina `REMINDER_MINUTES=10` no `.env`, reinicie o servidor e marque uma sessão fictícia para daqui a mais de dez minutos. Confira o arquivo `session_reminder` quando faltarem dez minutos. Abra o campo `path` no portal autenticado do paciente. O padrão técnico provisório é 1440 minutos, configurável entre 1 e 10080. A janela de entrega começa na antecedência configurada e dura cinco minutos ou metade da antecedência, o que for menor. Lembretes fora da janela são descartados. Reagendar para outro horário permite um lembrete para o novo horário.

### Simulação local de cobranças dos pacientes

O Fluxo B fica desativado por padrão. Para testar com dados fictícios, defina `LOCAL_CHARGE_SIMULATION=true` no `.env` e reinicie o servidor ou recrie o serviço com `docker compose up -d --build app`. Não configure credenciais reais. Com `ASAAS_PLATFORM_ENV=production`, a simulação permanece indisponível mesmo com a opção ligada. O simulador não acessa o Asaas. O webhook local também exige `LOCAL_CHARGE_WEBHOOK_TOKEN` de pelo menos 32 caracteres distinto das credenciais da plataforma.

No painel, abra **Cobranças** e gere uma cobrança para uma consulta. Confira a mensagem `patient_charge` no diretório privado. Abra o caminho local e entre como paciente do consultório para testar a segunda via. Desative a opção e reinicie para ocultar o extrato simulado e bloquear as operações. Os registros simulados continuam no banco de desenvolvimento. Use bancos separados por ambiente.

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

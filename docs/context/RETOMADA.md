# Retomada do Psique

**23/12/2026 · nova entrega do MVP.** Ao retomar, ler a [seção 12](OWNER_SETUP.md#12-prontuário-psicológico-individual), o contrato do [prontuário psicológico individual](../PRONTUARIO_PSICOLOGICO.md) e abrir [prontuario-psique-compacto.html](../design/prontuario-psique-compacto.html). Ler a [auditoria de 36ffeab](../AUDITORIA_PRONTUARIO.md) e reproduzir `npm run test:clinical-integrity` em PostgreSQL descartável. Conferir as linhas 6, 7 e 19 antes de concluir que só resta homologação. O exemplo de equipe do arquivo histórico permanece excluído.

1. Confirme que está em `HironNovais/psique` na única branch de trabalho, `main`. Confira a revisão atual e o estado local. Leia [AGENTS.md](../../AGENTS.md).
2. Abra o [checklist](../MVP.md). Consulte o [PDF](../MVP.pdf) como base histórica e as [decisões aprovadas](OWNER_SETUP.md), que prevalecem em caso de divergência. A página 1 traz o modelo, o mapa dos quatro perfis e a primeira frente. A página 2 completa as frentes e traz três pontos de atenção.
3. Identifique o perfil, a tela e a operação solicitada. Confira o que existe no código e nas evidências de [aceite](../ACEITE.md). Para telas, leia o [guia visual](../EXPERIENCIA.md).
4. Consulte as [decisões aprovadas e pendências reservadas à homologação](OWNER_SETUP.md).
5. Antes de especificar ou iniciar o próximo incremento, aplicar o [método obrigatório de engenharia](../ENGENHARIA_SAAS.md#método-obrigatório-para-novas-implementações) da [seção 13](OWNER_SETUP.md#13-metodologia-de-engenharia). Recuperar as regras e os testes já definidos, conferir o que mudou no SHA atual e revisar os impactos antes de programar. Preservar o trabalho em curso na adoção da política.

O [DOT](DOT.md) é o responsável pela implementação completa. Confira o registro de execução antes de retomar qualquer item.

## Delimitação da expansão Caminos ERP — 21/12/2026

O [plano de evolução multissegmento](../expansao/CAMINOS_ERP.md) é planejamento bloqueado. Na retomada, conferir primeiro o MVP e continuar apenas seus 21 itens e ampliações autorizadas. Manter a main como única branch de trabalho. Não iniciar expansão ou mudança de marca sem confirmação expressa de Hiron de que o MVP está concluído e liberação da transição; não exigir meta de clientes. Depois da autorização, revisar AGENTS/DOT e criar branch isolada para o ERP, sem promover funcionalidades à main sem aprovação/homologação.

## Retomada autorizada em 21/12/2026

Base auditada: `4b41239f4f4fb49187e96596af12a68572fb6987` (todos os 21 itens aguardavam aceite humano; teste local e simulação não equivalem a integração real). O proprietário aprovou todas as regras do [OWNER_SETUP](OWNER_SETUP.md) e liberou desenvolvimento de todos os itens e ampliações na `main`. As correções prioritárias estão nas frentes 1–6: restrição seletiva, preservação Meet manual, deduplicação, cadastro/tenancy, disponibilidade, plano/trial/reajuste/checkout/notificações, Asaas B independente e Zoho. Não aguardar preço, credenciais ou design para desenvolver. Atualizar evidências em MVP.md, manter todas as caixas de homologação abertas e preparar roteiro de integração real para quando Hiron fornecer credenciais/autorização. Não iniciar tráfego externo ou produção agora. A autorização no Git não inicia por si uma sessão do DOT.

## Retomada do refinamento de 22/12/2026

Base de revisão: `8b798f1c8145ab1f67c5f9f34b9a0a8f32d9814d`, após as correções anteriores em `60c468e` e o ensaio de boleto realizado pelo proprietário no Sandbox. Leia a [seção 10 das decisões aprovadas](OWNER_SETUP.md#10-refinamento-final-do-mvp--autorizado-em-22122026). Priorizar pagamento hospedado e clareza dos meios (não assumir suporte de Pix direto em produção), Meu Perfil e cadastros completos conforme finalidade, verificação manual de CRP e identidade, segurança e regressão. Reutilizar o existente. Manter os 21 itens, evidências e caixas abertas; reconciliar pendências históricas com a implementação atual. Trabalhar apenas na main. Implementar e testar localmente; não executar testes externos autenticados sem autorização. Encerrar as novas implementações quando restarem apenas as entradas de homologação. A expansão continua bloqueada.

## Base de 20/12/2026

O proprietário adotou o checklist do MVP como escopo integral. As duas artes lilás permanecem como referências visuais. Na adoção do PDF, os 21 itens estavam em aberto e o repositório continha apenas documentação e recursos de design. Acompanhe a situação atual no próprio checklist.

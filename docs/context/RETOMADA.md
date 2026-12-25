# Retomada do Psique

## Início de cada sessão

1. Leia [AGENTS.md](../../AGENTS.md) e identifique o pedido vigente, o modo de trabalho, os limites de escrita e o ponto de parada. Consulte a [missão do Coruja](DOT.md) se aplicável. Esta leitura não inicia uma execução.
2. Confirme `HironNovais/psique`, `main` e seu SHA remoto. Se houver checkout, confira HEAD, branch e alterações locais, inclusive arquivos novos. Ao retomar trabalho em andamento, identifique o escritor, a última base testada, o que ficou pendente e os arquivos de terceiros. Não limpe nem sobrescreva o trabalho alheio.
3. Leia o [checklist](../MVP.md) e as [decisões de Hiron](OWNER_SETUP.md), em especial as seções 8 a 13. O [PDF](../MVP.pdf) traz quatro perfis, seis frentes e três pontos de atenção. Confira o perfil, a tela, a operação e o estado real no código. Separe o que precisa de implementação, verificação local e homologação.
4. Aplique a [seção 13](OWNER_SETUP.md#13-metodologia-de-engenharia), o [método de engenharia](../ENGENHARIA_SAAS.md#método-obrigatório-para-novas-implementações) e o [aceite](../ACEITE.md). Compare o diff desde a última evidência. Se mudaram contrato, autorização, esquema, testes ou dependências, refaça a parte afetada da análise, revisão e verificação. Em telas, consulte [Experiência](../EXPERIENCIA.md).
5. Em tarefa clínica, leia a [seção 12](OWNER_SETUP.md#12-prontuário-psicológico-individual), o [contrato individual](../PRONTUARIO_PSICOLOGICO.md) e a [auditoria](../AUDITORIA_PRONTUARIO.md). Confira as linhas 6, 7 e 19. Use o [HTML aprovado](../design/prontuario-psique-compacto.html) preservando as exceções do contrato. Ao implementar ou verificar a correção, execute a suíte de integridade em PostgreSQL descartável conforme o [roteiro de verificação](../ENGENHARIA_SAAS.md#verificações-no-repositório-atual).

Para retomar um recorte, aproveite evidências ainda válidas. Se houver interrupção no meio de uma operação com efeito externo, determine primeiro o que foi persistido e conciliado. Nunca repita o envio só porque faltou uma mensagem de conclusão. Ao mudar de sessão ou de responsável, repasse a base, o diff, os casos já verificados, os pendentes e a próxima ação autorizada, sem segredos.

## Delimitação da expansão Caminos ERP — 21/12/2026

**Exceção delimitada em 25/12/2026.** A [descoberta de psicólogos](../DESCOBERTA.md) faz parte do MVP nas linhas atuais. Para o registro da decisão e as fronteiras da expansão, ler a [seção 11](OWNER_SETUP.md#11-auditoria-pré-produção-e-planejamento-do-diretório--22122026). Não iniciar o diretório multissegmento.

O [plano de evolução multissegmento](../expansao/CAMINOS_ERP.md) é planejamento bloqueado. Na retomada, conferir primeiro o MVP e continuar apenas seus 21 itens e ampliações autorizadas. Manter a main como única branch de trabalho. Não iniciar expansão ou mudança de marca sem confirmação expressa de Hiron de que o MVP está concluído e liberação da transição; não exigir meta de clientes. Depois da autorização, revisar AGENTS/DOT e criar branch isolada para o ERP, sem promover funcionalidades à main sem aprovação/homologação.

## Histórico de retomadas

As notas abaixo explicam as decisões de cada data. Os SHAs registram verificações passadas. Reconfira pendências na revisão atual antes de decidir o que executar.

### Retomada autorizada em 21/12/2026

Base auditada: `4b41239f4f4fb49187e96596af12a68572fb6987` (todos os 21 itens aguardavam aceite humano; teste local e simulação não equivalem a integração real). O proprietário aprovou todas as regras do [OWNER_SETUP](OWNER_SETUP.md) e liberou desenvolvimento de todos os itens e ampliações na `main`. As correções prioritárias estão nas frentes 1–6: restrição seletiva, preservação Meet manual, deduplicação, cadastro/tenancy, disponibilidade, plano/trial/reajuste/checkout/notificações, Asaas B independente e Zoho. Não aguardar preço, credenciais ou design para desenvolver. Atualizar evidências em MVP.md, manter todas as caixas de homologação abertas e preparar roteiro de integração real para quando Hiron fornecer credenciais/autorização. Não iniciar tráfego externo ou produção agora. A autorização no Git não inicia por si uma sessão do DOT.

### Retomada do refinamento de 22/12/2026

Base de revisão: `8b798f1c8145ab1f67c5f9f34b9a0a8f32d9814d`, após as correções anteriores em `60c468e` e o ensaio de boleto realizado pelo proprietário no Sandbox. Leia a [seção 10 das decisões aprovadas](OWNER_SETUP.md#10-refinamento-final-do-mvp--autorizado-em-22122026). Priorizar pagamento hospedado e clareza dos meios (não assumir suporte de Pix direto em produção), Meu Perfil e cadastros completos conforme finalidade, verificação manual de CRP e identidade, segurança e regressão. Reutilizar o existente. Manter os 21 itens, evidências e caixas abertas; reconciliar pendências históricas com a implementação atual. Trabalhar apenas na main. Implementar e testar localmente; não executar testes externos autenticados sem autorização. Encerrar as novas implementações quando restarem apenas as entradas de homologação. A expansão continua bloqueada.

### Base de 20/12/2026

O proprietário adotou o checklist do MVP como escopo integral. As duas artes lilás permanecem como referências visuais. Na adoção do PDF, os 21 itens estavam em aberto e o repositório continha apenas documentação e recursos de design. Acompanhe a situação atual no próprio checklist.

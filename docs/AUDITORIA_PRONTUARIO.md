# Auditoria do prontuário psicológico individual

**23/12/2026 · revisão [36ffeab](https://github.com/HironNovais/psique/commit/36ffeabe2cc43fb2a03f274751a3aae413971f8c).** Esta revisão complementa o [contrato do prontuário](PRONTUARIO_PSICOLOGICO.md) e a [seção 12 das decisões](context/OWNER_SETUP.md#12-prontuário-psicológico-individual). O andamento continua exclusivamente nas linhas 6, 7 e 19 do [MVP](MVP.md). Os resultados abaixo descrevem a base auditada. A homologação cabe a Hiron.

**Limite de execução.** Corrigir os comportamentos do prontuário individual e sua integração com a agenda no MVP. Preservar integralmente o [HTML aprovado](design/prontuario-psique-compacto.html), a cópia histórica e o layout da aplicação. Manter as quatro abas, os 56 campos, ordem, grade, densidades, espaçamentos, tipografia, navegação e comparador. Usar os estados, mensagens e áreas de ação existentes para avisos e conflitos. Sem modificações de CSS global, redesenho, novas telas, compartilhamento clínico ou expansão do Caminos ERP.

## Evidência de partida

A revisão local usou dados fictícios, Node 24.24.0, PostgreSQL 17.12 e Chromium 158. O HTML coincidiu com a implementação em chave, ordem, aba, agrupamento e largura declarada dos 56 campos. No compacto, o peso manteve 30 px no desktop, 35 px no celular e 6 px de espaço interno horizontal. As diferenças verticais móveis vieram sobretudo do CRP e das datas de vigência. A distribuição aprovada deve permanecer.

| Ensaio da auditoria | Resultado em 36ffeab |
| --- | --- |
| Compilação, testes gerais e restauração | Compilação aprovada, 216/216 testes gerais e 1/1 de restauração. |
| Navegador | 30/31 na rodada conjunta. O texto do adendo não apareceu em 10 s. Duas rodadas isoladas das jornadas clínicas passaram 2/2 cada. A causa da instabilidade ficou em aberto. |
| [Cinco regressões adicionais](../tests/clinical-integrity.test.ts) | 0/5 passaram. As falhas verificam quatro regras, pois a anamnese obsoleta é testada ao salvar e ao finalizar. A suíte não cobre sozinha todos os achados. |

### Reprodução da suíte adicional

Na raiz, usar `npm ci` e um PostgreSQL local descartável com `DATABASE_URL` **exportada no ambiente**. O comando dedicado não carrega `.env`. Executar `npm run test:clinical-integrity`. Na base auditada o processo termina com erro por cinco falhas de asserção. Erro de conexão, migração ou compilação não reproduz os achados. Usar somente nomes e dados fictícios.

O [package.json](../package.json) mantém a suíte em comando separado enquanto as regressões estão abertas. **Na mesma entrega que corrigir os cinco casos, incluir `tests/clinical-integrity.test.ts` na lista explícita de `npm test`**, preservando o comando dedicado. Não ignorar, inverter, marcar como pendente, remover verificações nem aceitar uma falha genérica como prova. Se mudar a API, ajustar a preparação e a leitura do teste ao contrato final. Confirmar que um pedido atualizado funciona, que o pedido obsoleto continua sendo o da leitura original e que o banco preserva o estado correto.

## Integridade entre consultas

### Anamnese e objetivos herdados

**Bloqueia o aceite.** Na ficha das 11h, aberta antes da finalização das 9h, constava “Nenhuma relatada”. A sessão das 9h passou a registrar alergia a látex. Ao voltar o foco, o GET trouxe `REPORTED`, mas a tela manteve `NONE_REPORTED`. Alterar apenas o sono provocou salvamento automático com HTTP 200 e restabeleceu a negativa nas 11h. A sessão das 9h permaneceu intacta. A revisão da consulta das 11h continuava em zero.

- A [API](../server/clinical-records.ts) deve identificar a versão efetiva da anamnese e dos objetivos herdados, inclusive a origem vazia. Revalidar essas referências e a revisão da evolução na mesma transação de escrita, após a espera pelos bloqueios. Considerar versões intermediárias registradas depois da abertura, sem herdar dados do futuro. Preservar versões finalizadas, adendos e a idempotência das tentativas.
- Na [ficha](../web/clinical-record.tsx), atualizar os campos herdados intocados e suas datas quando a origem mudar. Preservar alterações locais, inclusive valores ainda em digitação. Se houver divergência, interromper a gravação automática até revisão. Reaplicar somente as mudanças escolhidas. Nenhuma ação de salvar ou finalizar deve reenviar silenciosamente uma ficha antiga inteira.
- Com uma versão de origem obsoleta, PUT e finalização devem responder 409 com código estável e sem gravação parcial. Duas abas editando a mesma sessão e duas consultas diferentes do mesmo paciente são cenários distintos. Testar ambos, inclusive com rascunho já salvo, sem origem anterior, com alteração de objetivo ou medicamento e com resposta fora de ordem. No navegador repetir a alteração isolada do sono e conferir tela, GET e persistência.
- Verificar mudança de data das versões, sessões no mesmo dia, finalização retroativa e conflito entre edição local e valor herdado. Quem já revisou a nova versão deve conseguir fazer uma alteração deliberada.

### Reagendamento e cancelamento

**Bloqueiam o aceite.** A [agenda](../server/appointments.ts) aceitou mover um rascunho de 03/03 às 14h30 para 04/03 às 8h mantendo o ID. No novo horário foi possível finalizar o relato antigo sob a nova data. Em um ensaio independente, cancelar uma consulta com evolução finalizada retornou 200 e deixou a agenda cancelada e a evolução finalizada.

| Estado clínico | Comportamento esperado no fluxo comum |
| --- | --- |
| Sem evolução | Manter as regras atuais de disponibilidade, remarcação e cancelamento. A simples abertura da ficha não cria evolução. |
| Rascunho persistido | Impedir mover ou cancelar o atendimento pelo fluxo comum. Preservar vínculo, dia, hora, fuso, autoria e conteúdo. Manter o caminho legítimo de confirmar a realização. |
| Evolução finalizada | Impedir reagendamento ou cancelamento comum. Preservar o original. Correções clínicas posteriores usam adendo com autoria e motivo. |

- Recusar operações incompatíveis com 409 antes de alterar estado, revisão ou efeitos externos. Se precisar de outra data, usar nova ocorrência com ID próprio pela agenda existente. Não transportar a evolução. Não confirmar presença, cobrar, notificar ou gerar consulta automaticamente ao finalizar uma evolução.
- Proteger também a ordem inversa. Se a agenda mudar primeiro, impedir a gravação baseada na leitura antiga, mesmo que o ID continue igual. Conferir revisão administrativa ou identidade temporal da ocorrência na primeira escrita e nas seguintes. Usar ordem consistente de bloqueios, reler o estado sob proteção e preservar instantes originais.
- Aplicar as mesmas regras em todas as rotas autorizadas, inclusive secretaria e resolução de pedidos de remarcação. Mensagens administrativas não podem revelar conteúdo clínico. Testar duas conexões concorrentes nas duas ordens, horários ainda em andamento, tentativas repetidas e controles positivos sem evolução. Conferir banco, agenda, histórico, fila, cobrança e integrações simuladas.
- Identificar inconsistências preexistentes sem reescrever silenciosamente o passado. Documentar recuperação segura com cópias sintéticas. Uma nova migração deve ser incremental e preservar a [0013](../server/migrations/0013_clinical_records.sql).

## Continuidade e histórico

### Quando o horário termina

Ao passar do horário previsto com a agenda ainda pendente, o rascunho ficou `INELIGIBLE`, os campos sumiram e a finalização retornou 409. Confirmar a realização recuperou o rascunho. Separar o estado da evolução da elegibilidade para editar. Manter o rascunho protegido em leitura para o autor habilitado, preservar texto local ainda não confirmado e informar a pendência. Reutilizar a ação autorizada de confirmar atendimento no espaço já existente, sem redesenhar a tela. Revalidar acesso e horário após a confirmação e permitir retomar a mesma versão. Não autorizar evolução de consulta futura, cancelada ou com falta. Testar a virada do relógio com e sem salvamento em curso e com vínculo revogado.

### Catálogo de ocupações

Ao inativar `ANALYST_PROJECTS`, a chave continuou no banco, mas o rótulo “Analista de projetos” sumiu do catálogo usado na leitura. O salvamento de uma alteração de sono na sessão seguinte retornou 400 por conta do valor herdado. Preservar o significado histórico, inclusive após renomear uma ocupação. Usar rótulo versionado ou dicionário de leitura com referências históricas. Mostrar como opção nova apenas valores ativos. Permitir manter uma ocupação inativa já vinculada sem aceitá-la como nova escolha. Testar também recarga, comparação, revisão da anamnese, troca deliberada para opção ativa e recusa de código desconhecido. Manter catálogo com FK.

### Numeração e datas

Três sessões finalizadas receberam números 1, 4 e 5 porque a lista também continha horários futuros, cancelados ou sem realização confirmada. Separar a posição na agenda da contagem de sessões clínicas. Na massa auditada, as três realizadas devem aparecer como 1, 2 e 3. Identificar o rascunho e os horários não realizados sem inflar o total. Usar o UUID para vínculo, ordenação determinística por instante e desempate, data civil no fuso próprio e hora para consultas no mesmo dia. Mostrar o ano quando houver ambiguidade no histórico, no seletor móvel, no comparador e nos indicadores. Testar mudança de ano e paginação preservando a seleção e a contagem.

## Volume, confiabilidade e manutenção

### Leituras e bloqueios

Mesmo selecionando uma consulta, o GET devolveu 26 horários e repetiu 23 vezes uma demanda sintética de 2.000 caracteres. A [tela](../web/clinical-record.tsx) relê a ficha em intervalos de 30 segundos enquanto visível. A [API](../server/clinical-records.ts) também usa [bloqueio por organização](../server/owner-access.ts) na leitura. O teste mediu repetição de dados. A saturação em produção não foi medida.

- Devolver o registro selecionado e a origem vigente, carregar histórico por páginas limitadas de resumos, buscar narrativas conforme a consulta aberta e restringir comparações aos registros necessários. Indicadores usam projeções de medidas que preservem lacunas e zeros ao longo do período. Preservar seleção, filtros e aparência.
- Separar a verificação leve de sessão, autorização e versões da transferência da ficha completa. Manter checagens de acesso em todas as rotas e ao recuperar foco, revogação efetiva, limpeza de dados em memória, auditoria e respostas sem cache. Evitar reprocessamento de todas as consultas e adendos em cada gravação. Não introduzir cache de dados clínicos no navegador.
- Reduzir a contenção sem remover garantias de isolamento ou revalidação transacional. Comparar antes e depois com a mesma massa e concorrência. Registrar volume transferido, quantidade de consultas SQL, plano de execução, latência e espera por bloqueios. Cobrir históricos pequenos e extensos, leitura de um profissional enquanto outro agenda no mesmo consultório e um segundo consultório independente. Não expor narrativas nas métricas.

### Adendos

A [jornada de navegador](../tests/clinical-browser.test.ts) excedeu o prazo ao esperar o texto do adendo. Rastrear o envio, a confirmação HTTP, a releitura persistida e a renderização, sem conteúdo clínico nos logs. Assegurar que resposta atrasada, atualização periódica, perda de resposta ou repetição não apaguem nem dupliquem o adendo. Usar sincronização por evento observável, conferir a contagem após recarregar e repetir a rodada conjunta após o ajuste. Aumentar o timeout ou isolar o teste não comprova a correção. Não atribuir perda de dados a esse episódio sem evidência.

### Responsabilidades e contratos

Seguir [Engenharia SaaS](ENGENHARIA_SAAS.md). Dentro do módulo afetado, separar tratamento HTTP, autorização, regras de transição, transações e persistência. Extrair do componente somente responsabilidades que precisem de isolamento, como edição, conflito e comparação. Manter elementos, classes e aparência. Evitar uma reescrita global.

Completar o [contrato compartilhado](../clinical-contract.ts) com validação estrita de saídas em execução, incluindo respostas de sucesso e erros, exatidão das chaves e projeções distintas para lista, ficha, indicadores e mutações. Testar rejeição de chaves extras, compatibilidade e ausência de conteúdo clínico em respostas operacionais, logs e integrações. Toda nova escolha exige domínio fechado ou catálogo. Preservar as narrativas condicionais e a distinção entre nulo, zero, negativa, nenhum documento e não aplicável.

## Evidências para encerrar a correção

- Executar `npm run build`, `npm run test:clinical-integrity`, `npm test` com a suíte incluída, `npm run test:browser` e `npm run test:restore` em ambiente isolado. Registrar totais por execução e a revisão exata. Não somar sucessos de execuções diferentes. Incluir os casos adicionais descritos acima e a evidência persistida para cada falha original.
- Repetir isolamento por organização, profissional, papéis administrativos, portal e vínculo revogado. Preservar proteção de narrativas e cópias, auditoria sem conteúdo e imutabilidade dos finalizados. Validar atualização sobre a versão anterior e recuperação sem apagar registros caso haja migração.
- Abrir o HTML e a aplicação com a mesma massa fictícia nas larguras 320, 390, 768, 1024, 1366 e 1440 px. Comparar as quatro abas, navegação, histórico, popover, diferenças, condicionais, documentos e densidades. Conferir os tamanhos medidos e as ações em 1366 × 768. Preservar o original e as referências de comparação. Registrar diferenças, sem publicar capturas privadas.
- Registrar evidências e pendências **apenas** nas linhas 6, 7 e 19 de [MVP.md](MVP.md), mantendo as caixas de homologação abertas. Informar o SHA remoto e os comandos realmente executados. Não liberar produção, acionar serviços externos, usar dados reais ou iniciar o ERP. A [auditoria pré-produção](SEGURANCA_PRE_PRODUCAO.md), as credenciais e o aceite permanecem separados.

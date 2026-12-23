# Prontuário psicológico individual do Psique

**Correções de 23/12/2026.** A [auditoria do prontuário](AUDITORIA_PRONTUARIO.md) complementa este contrato com regras de concorrência entre consultas, consistência com a agenda, preservação histórica e critérios de regressão. A referência visual permanece inalterada.

**Decisão de 23/12/2026 · MVP · profissional de Psicologia.** A [seção 12 das decisões](context/OWNER_SETUP.md#12-prontuário-psicológico-individual) autoriza esta entrega. O andamento pertence exclusivamente às linhas 6, 7 e 19 do [MVP](MVP.md). Este documento especifica comportamento e aceite.

## Referência obrigatória

Abra localmente [prontuario-psique-compacto.html](design/prontuario-psique-compacto.html) em navegador. Este é o modelo que o Coruja deve reproduzir, inclusive nas telas pequenas. Contém oito sessões fictícias e as correções solicitadas. A [cópia original](design/referencias/Prontuario-Psique-Compacto.html) existe apenas para auditoria das diferenças. Sua simulação de equipe fica fora do produto. Não editar as referências para fazer um teste passar.

- O HTML corrigido rege apresentação, controles, comportamento de navegação e opções visíveis. Este contrato rege segurança, significado, estados e persistência. [Experiência](EXPERIENCIA.md) rege o restante do produto. Se surgir divergência não prevista, apontar o trecho, preservar o que já está aprovado e seguir com o trabalho independente.
- Abrir pelo paciente ou pela consulta da agenda na mesma ficha ampla, com identificação, profissional, data, hora, número da sessão e estado. Manter cabeçalho, histórico lateral com miniatura de sono, seletor móvel, abas **Sessão → Anamnese → Plano → Indicadores**, agrupamentos, ordem, ícones, cores lilás, grade de 12 colunas e rodapé. Preservar **Compacto** como padrão e **Confortável** como escolha. No compacto, controle simples de 30 px, padding horizontal de 6 px, intervalo base de 8 px e fonte base de 13 px no desktop. Em telas de até 680 px usar os ajustes da referência, incluindo controles de 35 px.
- Sem cartões extras, assistente por etapas, nova barra de navegação, abas adicionais, duplicação de dados cadastrais ou alteração global do CSS. A avaliação de densidade fica para homologação. Ações por teclado, mouse e toque com foco visível, rótulos associados, erros próximos ao campo e retorno do foco após fechar o comparador. Sem informação acessível apenas por cor ou passagem do mouse.
- As adaptações funcionais são dados reais do contexto autenticado, flexão dos rótulos conforme aplicável, estados vazio/carregando/erro, ações de persistência e adendo. Substituir “Restaurar exemplo” e mensagens de simulação pelo estado real do salvamento e pelas ações compactas do registro. Preservar a navegação por consulta. Não servir o HTML, embutir iframe, importar seu script, copiar nomes, datas ou contagens fixas para a aplicação. Nada de dados de demonstração em produção.

## Conteúdo e origem dos valores

O registro pertence à combinação de organização, paciente e psicólogo responsável. Cada consulta identifica uma evolução, inclusive se existirem duas no mesmo dia. Preservar o instante, o fuso do consultório, a autoria e a identificação profissional na data. A aplicação exibe datas locais e unidades como no HTML. Usar os identificadores dos grupos do protótipo como mapa de correspondência para os campos tipados do produto.

| Aba e grupo | Campos da referência | Regra de preenchimento |
| --- | --- | --- |
| Sessão · Atendimento | type, mode, length, freq | Tipo e frequência são escolhas. Usar a modalidade e duração da agenda como proposta inicial e registrar o atendimento efetivo. Duração inteira de 1 a 480 min. |
| Sessão · Medidas e rotina | kg, cm, sleep, wake, quality, appetite | Opcionais. Peso e altura positivos até 999 kg e 300 cm, sono de 0 a 24 h, despertares inteiros de 0 a 100. Até duas casas para decimais, aceitar vírgula ou ponto. Limites técnicos do modelo. |
| Sessão · Percepção da semana | mood, energy, focus, engage, stress, worry, rest, well | Quatro escolhas e quatro escalas inteiras de 0 a 10. Zero é válido. Sem interpretação diagnóstica automática. |
| Sessão · Evolução da sessão | theme, intervention, progress, report, response, agreed | Tema, intervenção principal e evolução são classificações. Relato, intervenção e resposta, e combinado são narrativas breves da sessão. |
| Anamnese · Identificação e contexto | job, work, school, home, support, origin | Contexto do acolhimento. Ocupação por catálogo com ID estável, com as opções do exemplo disponíveis na massa de teste. Não limitar a população à profissão fictícia da demonstração. |
| Anamnese · Demanda e história | demand, impact, onset, before, follow, background | Demanda, impacto e contexto são narrativas. Início, psicoterapia anterior e outro acompanhamento são escolhas. Outro acompanhamento é informação relatada. |
| Anamnese · Saúde e hábitos relatados | allergy, med, exercise, coffee, allergyText, medText, daily, resources | Quatro escolhas, dois detalhes condicionais e duas narrativas de rotina e recursos. |
| Plano · Objetivos do acompanhamento | goal, goal2, adherence, goalstate | Um objetivo principal e um complementar opcional. O cumprimento do combinado anterior e o estado do objetivo principal são independentes. |
| Plano · Continuidade do cuidado | nextdate, referral, continue, plan, indicator, reviewdate, outcome, doc | Datas de retorno e revisão, encaminhamento, conduta, próxima sessão, critério, motivo condicional e conjunto de documentos da consulta. |
| Indicadores | Sono, peso, estresse e bem-estar, mais tabela com altura | Derivar das mesmas evoluções. Identificar o rascunho, manter lacunas nas séries e oferecer o histórico tabular com acesso à consulta. |

São 24 campos de sessão, 20 de anamnese e 12 de plano, contando condicionais. **Não tornar 56 campos obrigatórios.** Para finalizar, exigir vínculo e autoria válidos, data, tipo, modalidade, duração, demanda e objetivo principal vigentes, síntese do atendimento em “Intervenção e resposta” e conduta. Validar os condicionais abaixo. Aceitar dados parciais no rascunho, indicar faltas ao finalizar e focar o primeiro erro, mesmo em outra aba. Submeter o mínimo clínico proposto à validação do responsável técnico antes do uso real.

Cada escolha usa enum estável ou catálogo com FK conforme [Engenharia SaaS](ENGENHARIA_SAAS.md). Mapear os rótulos e opções do HTML em contrato tipado, com validação no servidor e restrições no banco. Rejeitar valores desconhecidos, tipos errados, chaves extras e datas impossíveis. Usar datas civis para retorno e revisão. Permitir narrativas somente nos campos previstos, texto simples, com limite explícito igual no formulário e API (1.000 caracteres por detalhe de saúde, 4.000 por outra narrativa). Escapar na exibição, inclusive no histórico e nas comparações.

## Correções sobre o modelo original

### Alergias e medicamentos

| Campo | Estados persistidos | Quando mostrar o relato livre |
| --- | --- | --- |
| Alergias | `null` Sem registro, `NONE_REPORTED` Nenhuma relatada, `REPORTED` Relatada, `NOT_ASSESSED` Não avaliado | Só em Relatada, abrir “Alergias relatadas”. Exemplo fictício “Refere reação ao látex. Não recorda quando ocorreu.” |
| Uso de medicação | `null` Sem registro, `NONE_REPORTED` Não relatado, `REPORTED` Uso relatado, `NOT_ASSESSED` Não avaliado | Só em Uso relatado, abrir “Medicamentos em uso relatados”. Exemplo fictício “Refere uso diário de medicamento para pressão. Não soube indicar nome ou dose.” |

- São independentes. Sem positivos, não reservar espaço. Um positivo ocupa a linha. Dois ficam lado a lado no desktop e empilhados em tela pequena. Permitir várias substâncias no respectivo relato, nas palavras do paciente. Dose e frequência somente se informadas. Sem prescrição, sugestão ou preenchimento automático.
- Sem registro, ausência explicitamente informada e assunto não avaliado têm significados diferentes. Abrir uma ficha vazia com `null`. Nunca deduzir negativa pelo silêncio. Em caso positivo, o texto pode ficar pendente no rascunho. Para finalizar, exigir conteúdo além de espaços em branco.
- Ao sair do estado positivo com texto, confirmar a remoção antes de salvar a mudança. Cancelar restaura a seleção e o conteúdo. Confirmar limpa o detalhe no rascunho na mesma operação. Recusar payload com detalhe oculto. Preservar integralmente os registros anteriores e mostrar cada detalhe apenas onde era aplicável na data consultada.

### Plano sem repetições

| Decisão | Significado e efeito |
| --- | --- |
| Retirar “Etapa” | “Tipo de consulta” em Sessão identifica avaliação inicial, acompanhamento, reavaliação ou encerramento. Derivar o rótulo da linha do tempo desse valor. Sem segunda coluna editável para a etapa. |
| Manter “Combinado anterior” | Mede a realização da ação acordada na consulta anterior. Primeira sessão admite “Não se aplica”. “Combinado até a próxima sessão” registra a próxima ação. |
| Manter “Situação da meta principal” | Refere-se ao objetivo principal. Uma meta alcançada pode coexistir com acompanhamento em curso. Não encerrar o atendimento ou a agenda ao mudar esse campo. |
| Unificar decisão de continuidade | “Conduta” admite manter, reavaliar, pausar ou encerrar. Remover o antigo estado paralelo “Em acompanhamento”. Só “Encerrar acompanhamento” exibe e exige “Motivo do encerramento” ao finalizar, com Alta, Interrupção ou Transferência. Fora dessa condição, motivo nulo. |
| Distinguir datas | Retorno previsto é uma intenção clínica. Revisão do plano é uma data para reavaliar objetivos. Se preenchidas, não podem anteceder a sessão. Encerrar requer resolver pendências de retorno e revisão futuros sem apagar valores silenciosamente. Nenhuma escolha cria, cancela ou cobra consultas. |

O tipo descreve a sessão realizada. A conduta descreve o que foi decidido nela. Uma interrupção pode ocorrer durante um acompanhamento. Se o tipo for Encerramento, exigir conduta de encerrar e motivo no fechamento. Encerrar o acompanhamento difere de finalizar a escrita de uma evolução. Não desativar a conta do paciente.

### Documentos emitidos por consulta

Trocar o seletor único por **Declaração** (`DECLARATION`), **Relatório** (`REPORT`) e **Atestado** (`ATTESTATION`) com caixas independentes. Aceitar um, dois ou os três na mesma sessão. “Nenhum” é exclusivo e limpa as demais marcas. Marcar um tipo desmarca “Nenhum”. Desmarcar o último tipo volta a “Sem registro”. Não criar opção “Todos” nem enumerar combinações.

No contrato, `null` indica sem registro, `[]` indica nenhum confirmado e uma lista de códigos únicos indica os tipos. Persistir essa distinção, por exemplo com indicador de preenchimento e linhas filhas únicas por evolução e tipo em uma transação. Rejeitar códigos repetidos, desconhecidos e `NONE` junto ou separado. Ordenar pela referência para comparar independentemente da ordem dos cliques. Registrar os tipos não emite, assina, armazena a cópia nem envia documentos. São as três opções do modelo, sem pretensão de esgotar as modalidades profissionais.

## Histórico, rascunho e integridade

1. A consulta escolhida na agenda define o contexto. Pela ficha do paciente, abrir o atendimento em curso do profissional ou o último autorizado em leitura. Havendo mais de um possível, exigir escolha por data e hora. Não criar registro ao abrir. Sem atendimentos, mostrar estado vazio. Sessões canceladas, futuras ou com falta não admitem evolução de atendimento realizado. Permitir registrar uma consulta realizada ainda sem evolução, identificando separadamente o momento do lançamento.
2. Usar a chave da consulta com restrição de unicidade e FKs que impeçam cruzar organização, paciente, vínculo profissional e consulta. `psychologist_id` é a organização legada. Não o usar como identidade do autor. Reutilizar os identificadores reais do modelo após conferir [schema](../server/schema.sql) e [atendimento](../server/care.ts). Separar dados clínicos dos retornos operacionais da agenda e dos pacientes. Escolhas e valores consultáveis precisam de contrato tipado, sem formulário arbitrário chave/valor.
3. Criar rascunho na primeira alteração. Na abertura de nova sessão, mostrar a versão anterior de anamnese e objetivos vigentes com data e origem. Vincular a versão efetivamente usada ao finalizar. Não replicar automaticamente medidas, autoavaliações, relatos da sessão, cumprimento, decisões, documentos ou datas passadas. Mudanças de contexto valem para a nova versão. Consultar o passado deve reconstruir o que era visível naquela data.
4. Salvar no servidor com versão esperada, idempotência e indicação de alteração, salvando, salvo, falha e conflito. Proteger contra resposta fora de ordem e duplo clique. Em interrupção, preservar a edição em memória, oferecer nova tentativa e alertar antes de sair com alterações não salvas. Em conflito, impedir sobrescrita silenciosa, permitir revisar a versão remota e reaplicar. Sem armazenamento clínico persistente no navegador. Limpar a memória da ficha ao trocar de conta, perder acesso ou encerrar a sessão.
5. Finalizar em transação com nova verificação de permissão, vínculo, versão, campos e consistência. Fluxo `DRAFT → FINALIZED`. Bloquear atualização e exclusão destrutiva de registro finalizado, também em cancelamentos, desativação, exclusão de paciente ou troca de vínculo. Correção posterior por adendo separado, datado, com autoria, justificativa e referência ao original. Exibir original e adendos em ordem, sem reescrever o histórico. Diferenciar finalização interna de assinatura digital.
6. Navegação por setas, data, lista, “Hoje” e “Consulta anterior” preserva aba compatível e rascunho. Identificar claramente a data e a sessão de referência. Usar “Hoje” apenas quando for hoje. No passado, somente leitura e botão ⇄ por campo, acessível por foco, toque e clique, com fechamento por Escape. Mostrar valor atual, unidade, data, origem e variação quando comparável. Na ausência de peso, altura, sono ou despertares atuais, indicar “Sem registro hoje” e o último valor conhecido com data e origem, sem preencher a consulta. Nunca aproximar outra data como atual.
7. Em “Comparar”, escolher o atendimento anterior, mostrar as duas datas lado a lado, destacar mudanças e permitir “Só diferenças”. Distinguir zero, vazio, não aplicável e negativa explícita. Incluir campos condicionais que existam em qualquer lado e proteger as duas leituras. Não oferecer comparação sem histórico. Gráficos e comparações usam apenas registros autorizados.

## Sigilo e limites

- No servidor, exigir sessão válida, organização correta, vínculo ativo e habilitação clínica de Psicologia, permissão específica, responsabilidade pelo paciente e identidade do profissional do registro. Autor, organização e data de escrita vêm do servidor. O cargo, o plano pago e a permissão genérica de atender não concedem leitura clínica. Titular que também atua como psicólogo só acessa os próprios atendimentos elegíveis. Negar por padrão, inclusive em listagem, busca, contagens, histórico, gráficos, comparação, adendos e URLs diretas.
- Secretaria, gestão, administrador da plataforma, outros profissionais e portal operacional do paciente não recebem conteúdo clínico. Na reatribuição, não transferir histórico automaticamente nem manter acesso pelo vínculo antigo. Preservar originais e definir antes de produção um processo autorizado de custódia, continuidade e atendimento a pedidos de acesso ou cópia. Separar o direito do titular de obter acesso da visualização automática no portal.
- Não expor relatos ou indicadores em logs, eventos de erro, telemetria, notificações, extratos, CSV da agenda, listas gerais, e-mail, Asaas, Google Calendar ou Meet. Usar respostas privadas sem cache, proteção de sessão, criptografia em trânsito e no armazenamento, inclusive backups, com gestão de chaves segregada. Auditar acesso, tentativa negada, criação, edição, finalização e adendo com ator, organização, referência interna, horário, resultado e correlação, sem conteúdo clínico. Restringir e proteger a trilha.
- Antes do primeiro uso com pacientes reais, validar com responsável técnico e assessoria jurídica finalidade e base de tratamento, identificação profissional, acesso e cópia, retificação, sigilo, assinatura, custódia, retenção e descarte aplicáveis, tratamento de incidentes, guarda de cópias e comprovação de entrega de documentos. Definir como atender essas obrigações mesmo quando a plataforma só registra o tipo. Manter material de testes psicológicos e anotações privativas fora desta ficha. Submeter os controles à [auditoria pré-produção](SEGURANCA_PRE_PRODUCAO.md). Este protótipo não comprova conformidade.
- Referências para essa validação em 23/12/2026 — [CRP-12 · Registro documental](https://transparencia.cfp.org.br/crp12/pergunta-frequente/registro-documental/), [LGPD](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709compilado.htm), [Lei 13.787/2018](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13787.htm) e [Estatuto dos Direitos do Paciente](https://www.planalto.gov.br/ccivil_03/_ato2023-2026/2026/lei/l15378.htm).

**Fora desta entrega** ficam ficha multiprofissional, resumo de equipe, outros prontuários, compartilhamento entre especialidades, diagnóstico automático, prescrição, emissão de documentos, anexos, diretório, integração com convênios, TISS, biometria, POS/TEF e qualquer expansão do Caminos ERP. As opções de encaminhamento não concedem acesso nem criam integrações.

## Demonstração e critérios de aceite

Para conferir a referência, abrir o HTML localmente sem dados reais. Na sessão de 23/12 alterar o peso de 72,4 para 72,0 kg. Voltar a 16/12 às 10h30. O campo deve continuar com 73,1 kg e ⇄ deve apresentar o novo valor de 23/12. Voltar a Hoje, abrir Anamnese e selecionar os dois estados positivos. Em Plano, marcar os três documentos e alternar a conduta para encerrar. Recarregar a página restaura a simulação. A aplicação precisa persistir.

| Evidência a produzir na implementação | Resultado esperado |
| --- | --- |
| Comparação entre HTML e aplicação com a mesma massa fictícia | Capturas pareadas das quatro abas, histórico, popover, comparação e condicionais em desktop e celular. Conferir larguras de 320, 390, 768, 1024, 1366 e 1440 px, sem corte de ações ou rolagem horizontal da página. Registrar diferenças e preservar a referência. |
| Cadastro e agenda | Mesmo registro pelas duas entradas, duas consultas no dia sem colisão, paciente sem histórico, ausência, cancelamento, recarga, troca de aba e navegação por teclado e toque. |
| Anamnese e plano | Testar relatos isolados e simultâneos, branco, limite e excesso, cancelamento da limpeza, texto malicioso como texto, estado oculto enviado diretamente, fechamento sem motivo e meta alcançada com continuidade. |
| Documentos | Testar os sete subconjuntos não vazios, nenhum, sem registro, ordem de seleção, desmarcação, payload inválido, recarga e comparação com 16/12. |
| Persistência | Dados anteriores preservados na migração, rascunho em duas abas, falha de rede, repetição, finalização concorrente, adendo, imutabilidade, restauração do backup e recuperação segura sem descartar registros. |
| Privacidade | Testes negativos entre organizações e entre profissionais da mesma organização, papéis administrativos, paciente, vínculo revogado e IDs trocados. Inspecionar respostas operacionais, logs e integrações simuladas para excluir vazamentos. |

Seguir [Aceite](ACEITE.md) e [Homologação](HOMOLOGACAO.md). Registrar novas suítes nos comandos executados pelo projeto. Em ambiente descartável usar `npm ci`, `npm run build`, `npm test`, `npm run test:browser` e `npm run test:restore`, além da migração sobre versão anterior. Informar comandos, resultados, limitações, diferenças visuais e SHA na entrega. Não marcar homologação. Sem deploy, terceiros reais, credenciais ou tráfego autenticado externo.

# Descoberta de psicólogos no MVP

**Decisão de 25/12/2026.** Hiron autorizou a implementação da busca, do perfil individual e do contato direcionado. A [decisão do proprietário](context/OWNER_SETUP.md#11-auditoria-pré-produção-e-planejamento-do-diretório--22122026) delimita o recorte. O [diretório multissegmento](expansao/DIRETORIO_TECNICO.md), a contratação de serviços pelo público, convênios e TISS continuam para outra fase.

## Quem faz o quê

1. O profissional abre **Meu Perfil → Perfil público → Editar perfil público**. Pode preparar um rascunho mesmo durante a verificação. A prévia usa o componente da página pública, sem ações de visitante.
2. O interessado acessa **Encontrar psicólogos** na página inicial ou `/psicologos`. Busca por nome, área, tema, abordagem, público, idioma, modalidade e localização. Pode favoritar na aba atual e compartilhar o link `/psicologos/<slug>`. O identificador público é criado pelo servidor. Os filtros e favoritos ficam na memória da tela.
3. O visitante seleciona uma pessoa e solicita contato. Informa nome e sobrenome, WhatsApp brasileiro, um ou mais motivos administrativos e e-mail opcional. A seleção de motivos cobre início de acompanhamento, disponibilidade, valores, informações ou outro assunto. Evitar relatos clínicos nesse canal. A denúncia de perfil vai para o fluxo de revisão já existente.
4. O destinatário abre **Contatos → Solicitações do meu perfil**. Pode abrir o WhatsApp, marcar como contatado ou reabrir. O contador do menu inclui os contatos gerais e as solicitações pessoais recebidas. O destinatário combina o atendimento diretamente, obtém o e-mail quando necessário, cadastra o paciente no fluxo existente e envia o convite. A solicitação não reserva horário, cria conta, dispara mensagem, cria prontuário ou gera cobrança.
5. **Retirar da busca** revoga a autorização e a divulgação da foto. O profissional continua podendo ler os pedidos recebidos. A revogação não depende da validade de uma edição local. Salvar rascunho de uma ficha publicada também a retira da busca.

O antigo formulário institucional de contato com o consultório e o seletor do portal mantêm seus propósitos. A retirada do perfil pessoal não apaga o consultório dessas listas. O profissional não precisa manter um perfil de descoberta para atender pacientes existentes.

## Campos e origem

| Informação | Como preencher | O que aparece |
| --- | --- | --- |
| Nome público, CRP e áreas | Dados pessoais e profissionais, e-mail confirmado e revisão pelo responsável pela verificação. Ao menos uma área ativa | A conferência se refere à identidade e ao registro. Área de atuação declarada não comprova título de especialista |
| Foto | Imagem da conta, opcional. Marcar a autorização específica para exibi-la | Imagem ou iniciais. Outra revisão dos dados da conta invalida a autorização da foto até nova publicação |
| Sobre mim e como trabalho | Escolher apresentação e, se desejar, texto complementar de catálogo | Textos escolhidos, sem biografia livre, preço, anúncios ou contatos pessoais |
| Abordagens, temas, público e idiomas | Uma ou mais opções de cada catálogo, no máximo dez por grupo | Dados de busca e informações do cartão ou do perfil |
| Formação declarada | De uma a oito entradas. Selecionar nível, formação e ano de conclusão, de 1900 até o ano corrente. Graduação corresponde a Psicologia | Ordem de conclusão decrescente. Sem selo de validação de curso |
| Modalidades | Marcar online, presencial ou ambas. Escolher uma duração do catálogo, em minutos. Atendimento particular no MVP | Se oferecer ambas, as duas ficam visíveis juntas. A modalidade na busca é um filtro. Na ficha e no pedido não existe alternância |
| Localização presencial | Escolher UF, município e informar apenas o bairro. O servidor deriva a UF do código municipal. O bairro é um nome local informado pelo profissional e tem validação de formato, sem certificação geográfica | Bairro, cidade e UF. Sem endereço privado, número, CEP, mapa ou link de sessão. Retirar o presencial limpa a localização. Exclusivamente online fica fora de filtros geográficos |

Os [códigos e regras compartilhados](../directory-contract.ts) alimentam o [editor](../web/directory-settings.tsx) e a [página pública](../web/discovery.tsx). O [servidor](../server/directory.ts) rejeita opções desconhecidas, repetições, dados de sessão no corpo, município inexistente e combinação inválida de localização. O catálogo local de 5.571 códigos municipais, nomes e UFs foi extraído de `municipios-brasil@0.2.1`. Licença e atribuição acompanham a [migração 0015](../server/migrations/0015_directory.sql). Atualizações devem usar outra migração sem reaproveitar identificadores.

## Regras de publicação e contato

| Condição | Efeito exigido |
| --- | --- |
| Primeira utilização | Privado. Não importar profissionais como anúncios. A publicação requer a ação explícita na ficha individual |
| Perfil ativo de psicologia | Titular ou profissional com sessão e vínculo ativos, verificação vigente de identidade e CRP por outro revisor, área ativa, dados completos para publicação e consultório apto a receber novos interessados. A simulação de admissão da agenda não habilita a busca |
| Secretário, gestor sem atribuição de atendimento, outro profissional ou outro consultório | A própria sessão delimita o acesso. Não herdar permissão pelo cargo de dono ou pelo consultório. O seletor de equipe não concede acesso à caixa de um colega |
| Troca de identidade, vínculo ou revisão profissional | A publicação anterior deixa de valer. Conferir a nova situação e publicar novamente. A foto exige a revisão da conta autorizada |
| Restrição comercial | Suspender novas solicitações e a exibição. Ao regularizar, a autorização ainda vigente pode voltar a produzir efeito. A retirada explícita impede esse retorno |
| Edição concorrente | Revisões obsoletas não sobrescrevem dados. A retirada no mesmo vínculo prioriza a intenção de revogar e lê a revisão atual sob bloqueio. O histórico registra ator, ação, revisão, autorização de foto, versão da política e instante |
| Listagem, detalhe, foto, localidade, denúncia e contato | Aplicar o mesmo conjunto de critérios. Perfil retirado é indisponível inclusive pelo link. Revalidar a cada requisição, inclusive ao voltar à busca. Conteúdo já lido por um visitante não pode ser recuperado |
| Pedido repetido | Um identificador de envio por tentativa lógica. Repetir o mesmo corpo após perda de resposta não reabre atendimento. Uma mudança do formulário usa outro identificador. Reutilizar a chave com corpo diferente produz conflito |
| Novos pedidos | A mesma combinação de nome normalizado, telefone e e-mail no mesmo perfil atualiza a solicitação, preserva o primeiro registro e guarda cada envio com data e motivos. Compartilhar só um canal gera aviso para conferência manual. Nenhum envio anônimo substitui os canais de outro solicitante |
| Outro destinatário | Pedidos encaminhados a pessoas diferentes são independentes, inclusive dentro do mesmo consultório. Não criar uma cópia na caixa compartilhada de leads |

## Homologação e operação

- Usar dois profissionais de teste no mesmo consultório, um segundo consultório e uma secretaria. Efetuar a verificação manual pelos meios da instalação de teste. Testar publicação, retirada e nova visita em outra aba. Testar atendimento híbrido e cada modalidade isolada, inclusive alteração de presencial para online.
- Conferir filtros combinados e sem resultados, remoção individual, navegação por teclado, rolagem da ficha no celular, retorno, ausência de dados privados e destino dos pedidos. Verificar a caixa e a ausência de cadastro automático antes de fazer um convite.
- Executar `npm test` e `npm run test:browser`, que incluem as suítes [da API](../tests/directory.test.ts) e [da jornada](../tests/directory-browser.test.ts). Conferir a migração e restauração conforme o [guia de execução](../README.md). As evidências ficam no [checklist do MVP](MVP.md).
- Para atualizar, preservar backup pareado, parar a versão anterior, executar `npm start -- --migrate` com o migrador e aplicar permissões ao papel de execução das novas tabelas. Conferir `npm start -- --check` com `PSIQUE_REQUIRE_MIGRATED=true` antes de iniciar a aplicação. O papel de execução precisa ler o catálogo, gravar os dados do diretório e inserir no histórico. O histórico de publicação rejeita alteração, exclusão e truncamento.
- Para interromper exposição de uma ficha, usar a retirada. Para reverter a instalação inteira, suspender o tráfego e restaurar conjunto compatível de versão, banco e caixa, reconciliando também as retiradas feitas após o backup antes de reabrir o tráfego. Evitar voltar apenas o binário sobre uma versão de esquema incompatível.
- Antes da liberação pública, homologar o desenho, as mensagens de autorização, a política de retenção dos pedidos e o processo de conferência das credenciais. Avaliar escala com volume representativo de profissionais e localidades. A migração não instala perfis fictícios.

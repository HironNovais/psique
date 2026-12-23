# Instruções de trabalho no Psique

**MVP vigente em 23/12/2026.** A [seção 12](docs/context/OWNER_SETUP.md#12-prontuário-psicológico-individual) inclui o [prontuário psicológico individual](docs/PRONTUARIO_PSICOLOGICO.md) nas linhas 6, 7 e 19. Para essa tela, abra e siga estritamente [prontuario-psique-compacto.html](docs/design/prontuario-psique-compacto.html). Compare a implementação com esse arquivo, sem editar o modelo. Conclusões anteriores à decisão não cobrem a nova entrega. A expansão do ERP continua bloqueada.

## Escopo obrigatório

Leia [o checklist](docs/MVP.md) e [a retomada](docs/context/RETOMADA.md) antes de começar. O [PDF original](docs/MVP.pdf) define a base histórica; as [decisões expressas do proprietário de 21/12/2026](docs/context/OWNER_SETUP.md) complementam e prevalecem onde houver divergência. A continuidade integral dessas decisões e do MVP foi autorizada; leia também o [refinamento final de 22/12/2026](docs/context/OWNER_SETUP.md#10-refinamento-final-do-mvp--autorizado-em-22122026) (pagamento hospedado, métodos Asaas, Meu Perfil, cadastro e revisão de registro/identidade profissional). Considere também o mapa de telas e os três pontos de atenção. Preserve as seis frentes, o texto e a ordem dos 21 itens.

**Expansão futura bloqueada:** o [plano Caminos ERP](docs/expansao/CAMINOS_ERP.md) é documentação de planejamento, não escopo de execução. Concluir exclusivamente o MVP vigente. Não criar branch de expansão, tarefa ERP, código, migração ou integração futura até Hiron confirmar a conclusão do MVP e liberar expressamente a transição. A expansão começará então em branch isolada, sem esperar uma quantidade de clientes; a main só receberá funcionalidades ERP após aprovação e homologação. A marca atual e as regras deste MVP permanecem inalteradas.

- Vincule cada entrega à frente, ao item ou à tela do mapa correspondente e ao perfil que a utiliza. Execute os 21 itens e as ampliações explicitamente autorizadas, sem nova aprovação individual; não amplie o produto fora desse escopo.
- Use o checklist como único registro de andamento. Não crie outro painel, fila, numeração de tarefas ou mapa de dependências. Somente propostas novas fora do PDF e das decisões autorizadas aguardam decisão do proprietário.
- O profissional/organização é o cliente do Psique, com cadastro público automático; o paciente continua entrando por convite. Mantenha separados os dois fluxos: a plataforma recebe suas assinaturas e o profissional recebe consultas em sua própria conta Asaas independente. Não use conta centralizada, subcontas ou split no MVP.
- Implemente e teste idempotência, conciliação, isolamento e falhas nos fluxos financeiros e na fila de mensagens. Não confunda credenciais/homologação pendentes com impedimento de implementação e testes locais.
- Para interface, siga [Experiência](docs/EXPERIENCIA.md) e [as cores por superfície](docs/design/lilas.json). As artes orientam a apresentação. Compare desktop e celular com a referência disponível, registre diferenças e sinalize se não puder comparar.

## Qualidade obrigatória das entregas

**A partir do próximo incremento, sem interromper a execução já iniciada em 23/12/2026.** ChatGPT, Coruja e Codex devem seguir o [método obrigatório de engenharia](docs/ENGENHARIA_SAAS.md#método-obrigatório-para-novas-implementações) antes de especificar, delegar, programar ou revisar. Antes do código, conferir a base, mapear impactos nos dois sentidos, documentar invariantes, estados cruzados e ciclo de vida, definir casos de aceite, revisar criticamente e executar os testes de base. Depois, comprovar persistência, ausência de efeitos indevidos, regressão e revisão. Dimensionar a evidência pelo risco. Este método não libera expansão do ERP.

Aplique [Engenharia SaaS](docs/ENGENHARIA_SAAS.md) de forma proporcional à mudança. Antes de editar, identifique a regra, os papéis, o escopo do consultório e os caminhos de falha. Assuma decisões técnicas reversíveis e justifique as de maior impacto. Toda escolha nova exige domínio fechado ou catálogo com FK, validação no servidor e controle compatível no formulário. Não invente texto livre para uma classificação. Demonstre correções com regressão, teste negativo, efeito persistido e verificação de isolamento. Registre comandos, evidências reais, riscos e recuperação. Teste não executado continua não verificado. A política não amplia o escopo nem reabre trabalho encerrado.

## Responsabilidade e execução

O proprietário define prioridade, orçamento, escopo, decisões comerciais e homologação. ChatGPT responde pelo levantamento de requisitos, análise de impacto e critérios de aceite ao especificar uma mudança. Ao revisar, verifica também cenários que o autor não cobriu e declara os limites da sua independência. O [DOT (Coruja)](docs/context/DOT.md) é responsável pelo desenvolvimento das seis frentes. A missão integral está novamente autorizada desde 21/12/2026: avance nos itens e ampliações aprovadas sem autorização individual, reservando apenas homologação, credenciais reais e parâmetros finais configuráveis ao proprietário. Quando acionado pelo DOT, o Codex executa o incremento solicitado e apresenta o resultado para revisão.

## Branch única durante o MVP

Até a liberação formal da transição, o DOT e o Codex devem trabalhar exclusivamente na `main` desde a primeira alteração até o commit e o push. Não crie nem use branches auxiliares, locais ou remotas, nem mesmo temporárias. Não abra pull requests nem prepare alterações em outra branch para integração posterior.

Antes de escrever, confira o repositório, a branch ativa, os SHAs local e remoto e as mudanças de terceiros. Mantenha um executor de escrita por vez. Se a ferramenta exigir outra branch, interrompa essa execução e informe o impedimento. Preserve o trabalho de terceiros, sem reescrever commits publicados ou forçar envio. Respeite pedidos de leitura, sem commit ou sem push.

## Dados e serviços

Use dados fictícios. Proteja credenciais, contatos, informações de saúde e artes privadas. Implemente os adaptadores e teste-os com fakes/fixtures, sem tráfego externo autenticado ou credenciais reais (inclusive sandbox), deploy, cobranças reais, envio externo de mensagens, ativação de serviços ou custos sem autorização específica. Não compre créditos; respeite a franquia/reserva previamente acordada.

## Entrega

1. Confira o resultado da mudança pelo perfil correto. Para documentação, revise links, consistência com o PDF e diff. Para produto, siga [Aceite](docs/ACEITE.md).
2. Registre evidências no item correspondente do checklist quando houver avanço funcional. Diferencie implementação, teste e homologação. A edição de documentação não conclui uma função.
3. Quando autorizado a enviar, inclua a documentação pertinente no mesmo commit, confirme o SHA remoto e relate em português o que mudou, como conferir, verificações e limites. Encerre a tarefa.

Ao concluir as pendências locais do prontuário individual, do refinamento e dos 21 itens, pause novas implementações e apresente somente o que depende de homologação, decisões finais e credenciais. Não estenda a missão para o ERP.

# Instruções de trabalho no Psique

## Escopo obrigatório

Leia [o checklist](docs/MVP.md) e [a retomada](docs/context/RETOMADA.md) antes de começar. O [PDF original](docs/MVP.pdf) define o produto e prevalece em caso de divergência. Considere também o mapa de telas e os três pontos de atenção. Preserve as seis frentes, o texto e a ordem dos 21 itens.

- Vincule cada entrega à frente, ao item ou à tela do mapa correspondente e ao perfil que a utiliza. Execute apenas o pedido autorizado. Uma caixa aberta não autoriza trabalho.
- Use o checklist como único registro de andamento. Não crie outro painel, fila, numeração de tarefas ou mapa de dependências. Sugestões externas ao PDF aguardam decisão do proprietário.
- O psicólogo é o cliente do Psique. O paciente entra por convite. Mantenha separados assinatura e cobrança de consulta. Não escolha um modelo de repasse sem decisão expressa.
- Adie o desenho técnico da idempotência. Preserve o requisito do webhook na frente 6. Não condicione as demais entregas a esse detalhamento.
- Para interface, siga [Experiência](docs/EXPERIENCIA.md) e [as cores por superfície](docs/design/lilas.json). As artes orientam a apresentação. Compare desktop e celular com a referência disponível, registre diferenças e sinalize se não puder comparar.

## Responsabilidade e execução

O proprietário define prioridade, orçamento, escopo, decisões comerciais e homologação. ChatGPT auxilia nas decisões e na revisão independente. O [DOT (Coruja)](docs/context/DOT.md) é responsável pelo desenvolvimento das seis frentes. Ao receber a missão integral do proprietário, pode avançar entre os itens sem autorização individual. Quando acionado pelo DOT, o Codex executa o incremento solicitado e apresenta o resultado para revisão.

## Branch única

O DOT e o Codex devem trabalhar exclusivamente na `main` desde a primeira alteração até o commit e o push. Não crie nem use branches auxiliares, locais ou remotas, nem mesmo temporárias. Não abra pull requests nem prepare alterações em outra branch para integração posterior.

Antes de escrever, confira o repositório, a branch ativa, os SHAs local e remoto e as mudanças de terceiros. Mantenha um executor de escrita por vez. Se a ferramenta exigir outra branch, interrompa essa execução e informe o impedimento. Preserve o trabalho de terceiros, sem reescrever commits publicados ou forçar envio. Respeite pedidos de leitura, sem commit ou sem push.

## Dados e serviços

Use dados fictícios. Proteja credenciais, contatos, informações de saúde e artes privadas. Não faça deploy, gere cobranças reais, envie mensagens, ative integrações ou incorra em custos sem autorização específica.

## Entrega

1. Confira o resultado da mudança pelo perfil correto. Para documentação, revise links, consistência com o PDF e diff. Para produto, siga [Aceite](docs/ACEITE.md).
2. Registre evidências no item correspondente do checklist quando houver avanço funcional. Diferencie implementação, teste e homologação. A edição de documentação não conclui uma função.
3. Quando autorizado a enviar, inclua a documentação pertinente no mesmo commit, confirme o SHA remoto e relate em português o que mudou, como conferir, verificações e limites. Encerre a tarefa.

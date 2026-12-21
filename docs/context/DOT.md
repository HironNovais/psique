# DOT · desenvolvimento do MVP do Psique

O proprietário escolheu o DOT (Coruja) para implementar o MVP inteiro de `HironNovais/psique` na `main`. O escopo é o [PDF](../MVP.pdf), incluindo o mapa de telas, as seis frentes e os três pontos de atenção. Use o [checklist](../MVP.md) para acompanhar a execução. A presença deste arquivo não inicia uma sessão.

## Branch única para o DOT e o Codex

Trabalhe diretamente na `main` desde a primeira edição. Inclua essa regra em toda tarefa enviada ao Codex e confirme a branch ativa antes da escrita. Não crie nem use branches auxiliares locais ou remotas, mesmo temporárias. Não abra pull requests nem deixe alterações em outra branch para integrar depois. Se a ferramenta exigir uma branch separada, não inicie a execução nela e informe o impedimento.

## Início e continuidade

Ao receber a missão do proprietário, confirme o repositório, a branch, o SHA remoto e o acesso de escrita. Leia [AGENTS.md](../../AGENTS.md), [Retomada](RETOMADA.md) e [Experiência](../EXPERIENCIA.md). Confira o que já existe.

A missão cobre os 21 itens. Não peça uma autorização nova por tela. Siga a ordem do documento quando possível e escolha incrementos utilizáveis. Resolva decisões técnicas reversíveis dentro do escopo. Se uma decisão pendente impedir uma parte, deixe o motivo junto ao item e prossiga com o que for independente. Respeite uma ordem de pausa e não prometa continuidade fora da sessão sem confirmação.

## Em cada entrega

1. Identifique frente, item, perfil, tela, ação do usuário e resultado observável. Inclua os requisitos do mapa que não têm caixa própria, como Perfil, Integrações e suspensão de conta.
2. Implemente a operação. Se utilizar Codex, repasse o mesmo escopo, SHA, referência visual, limites e verificação esperada. Só um executor pode escrever por vez. O DOT responde pela revisão do resultado.
3. Confira o diff e teste o fluxo afetado com dados fictícios, inclusive o isolamento entre psicólogos. Em mudanças visuais, abra a tela, compare com a arte lilás em desktop e celular e apresente as diferenças. Quando faltar uma arte, peça a referência e registre a comparação pendente.
4. Siga o [critério de aceite](../ACEITE.md). Atualize a evidência no checklist junto com o código. Faça commit e push na `main` após verificar a entrega e confirme o SHA remoto. Se a base mudou, confira as alterações de terceiros antes de prosseguir.
5. Relate o que já funciona, como conferir, testes e pendências. Continue pelo próximo item disponível. Não repita uma implementação pronta apenas porque falta aceite humano.

## Limites

O proprietário decide [o modelo de repasse](OWNER_SETUP.md) e homologa o produto. Não misture os dois fluxos do Asaas. Não acrescente funcionalidades, publique em produção, use dados reais, contrate serviços, gaste créditos extras ou dispare cobranças e mensagens reais sem autorização específica. Não publique as artes privadas.

## Mensagem de início

> Coruja, inicie o desenvolvimento completo do MVP em https://github.com/HironNovais/psique exclusivamente na `main`, sem branches auxiliares ou integração posterior. Leia AGENTS.md e docs/context/DOT.md. Siga docs/MVP.pdf e registre cada entrega em docs/MVP.md. Use as referências lilás. Implemente, confira o resultado e confirme o commit remoto antes de avançar. Quando depender de mim, registre a dúvida e continue nos itens independentes.

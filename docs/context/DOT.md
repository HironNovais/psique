# DOT · desenvolvimento do MVP do Psique

**Missão de 23/12/2026.** Implementar o [prontuário psicológico individual](../PRONTUARIO_PSICOLOGICO.md) conforme a [seção 12](OWNER_SETUP.md#12-prontuário-psicológico-individual). Exigir [prontuario-psique-compacto.html](../design/prontuario-psique-compacto.html) como referência visual obrigatória em toda tarefa dessa tela. As entregas anteriores não incluem esta ampliação. Não iniciar ERP, equipe ou novas especialidades.

O proprietário escolheu o DOT (Coruja) para implementar o MVP inteiro de `HironNovais/psique` na `main`. **Retomada autorizada por Hiron em 21/12/2026.** O escopo é o [PDF](../MVP.pdf), incluindo o mapa de telas, as seis frentes e os três pontos de atenção, acrescido das [decisões aprovadas](OWNER_SETUP.md), que prevalecem sobre regras anteriores divergentes. Use o [checklist](../MVP.md) para acompanhar a execução. A presença deste arquivo não inicia uma sessão.

**Bloqueio explícito da expansão:** o [planejamento Caminos ERP v2.0](../expansao/CAMINOS_ERP.md) não aumenta a missão. Não implementar nenhum requisito ERP novo, criar branch, fila de tarefas, integrar módulos ou renomear o produto durante o MVP. Depois de Hiron confirmar a conclusão (incluindo aceite/homologação e credenciais conforme decisão dele) e liberar a expansão, iniciar em branch isolada, sem depender da conquista de clientes. Revisar as instruções de branch antes de começar. A main não recebe funcionalidades ERP sem aprovação e homologação. As implementações já autorizadas do MVP continuam liberadas e não devem ser adiadas.

## Branch única para o DOT e o Codex durante o MVP

Trabalhe diretamente na `main` desde a primeira edição. Inclua essa regra em toda tarefa enviada ao Codex e confirme a branch ativa antes da escrita. Não crie nem use branches auxiliares locais ou remotas, mesmo temporárias. Não abra pull requests nem deixe alterações em outra branch para integrar depois. Se a ferramenta exigir uma branch separada, não inicie a execução nela e informe o impedimento.

## Início e continuidade

Ao receber a missão do proprietário, confirme o repositório, a branch, o SHA remoto e o acesso de escrita. Leia [AGENTS.md](../../AGENTS.md), [Retomada](RETOMADA.md), [decisões do proprietário](OWNER_SETUP.md) e [Experiência](../EXPERIENCIA.md). Confira o que já existe.

A missão cobre os 21 itens e as ampliações expressamente autorizadas (ver seções 8, 10 e 12 de OWNER_SETUP). **Retomada de 22/12/2026:** implementar o [refinamento final](OWNER_SETUP.md#10-refinamento-final-do-mvp--autorizado-em-22122026) de checkout hospedado, capacidades Pix/boleto, cadastro e Meu Perfil, revisão de CRP e identidade. Auditar a base atual antes de implementar, sem repetir o que já funciona. Não peça uma autorização nova por tela. Resolva decisões técnicas reversíveis, mantenha parâmetros finais configuráveis e avance continuamente no próximo incremento independente durante as sessões disponíveis. As pendências de homologação e credenciais reais não impedem implementação, testes locais e preparação dos adaptadores externos. Se houver um bloqueio real, documente-o e prossiga com o restante. Respeite uma eventual nova ordem de pausa e não prometa continuidade fora da sessão sem confirmação.

## Em cada entrega

Aplicar [Engenharia SaaS](../ENGENHARIA_SAAS.md) e verificar o risco de ponta a ponta. Para cada campo de escolha, definir origem, permissões, conjunto válido, valor padrão, nulabilidade, dependências e persistência. Relatar limites do teste com a mesma precisão dos sucessos. O padrão de qualidade não autoriza iniciar o ERP nem cria execução autônoma.

1. Identifique frente, item, perfil, tela, ação do usuário e resultado observável. Inclua os requisitos do mapa que não têm caixa própria, como Perfil, Integrações e suspensão de conta.
2. Implemente a operação. Se utilizar Codex, repasse o mesmo escopo, SHA, referência visual, limites e verificação esperada. Só um executor pode escrever por vez. O DOT responde pela revisão do resultado.
3. Confira o diff e teste o fluxo afetado com dados fictícios, inclusive o isolamento entre psicólogos. Em mudanças visuais, abra a tela, compare com a arte lilás em desktop e celular e apresente as diferenças. Quando faltar uma arte, peça a referência e registre a comparação pendente.
4. Siga o [critério de aceite](../ACEITE.md). Atualize a evidência no checklist junto com o código. Faça commit e push na `main` após verificar a entrega e confirme o SHA remoto. Se a base mudou, confira as alterações de terceiros antes de prosseguir.
5. Relate o que já funciona, como conferir, testes e pendências. Continue pelo próximo item disponível. Não repita uma implementação pronta apenas porque falta aceite humano. Ao terminar as pendências locais, entregue o roteiro objetivo de homologação e pause novas implementações até Hiron autorizar a próxima etapa.

## Limites

O proprietário já decidiu [o modelo de integração e as regras comerciais](OWNER_SETUP.md): recebimento em conta Asaas independente por organização, assinatura da plataforma separada, cadastro automático, plano único, avaliação de 30 dias, carência de sete dias com restrição seletiva, reajustes, agenda avançada, branding e Zoho. As implementações estão liberadas; homologação, parâmetros definitivos configuráveis e credenciais reais ficam reservados. Não acrescente funcionalidades fora do escopo aprovado, publique em produção, use dados reais, contrate serviços, gaste créditos extras, faça tráfego externo autenticado (inclusive sandbox sem autorização), dispare cobranças ou mensagens reais sem autorização específica. Não publique as artes privadas. Preserve a reserva de franquia previamente acordada e não compre créditos.

## Mensagem de início

> Coruja, está autorizada a retomada imediata do desenvolvimento integral do Psique em https://github.com/HironNovais/psique exclusivamente na `main`. Leia AGENTS.md, docs/context/DOT.md, docs/context/RETOMADA.md e principalmente docs/context/OWNER_SETUP.md, que contém as decisões aprovadas em 21/12/2026 e o refinamento final autorizado em 22/12/2026 na seção 10. Inclua a seção 12 de 23/12/2026, leia docs/PRONTUARIO_PSICOLOGICO.md e reproduza estritamente docs/design/prontuario-psique-compacto.html para o prontuário individual. Implemente as correções e ampliações autorizadas, testes locais e adaptadores completos, usando fakes e dados fictícios enquanto não houver credenciais reais. Mantenha o padrão lilás, registre cada entrega em docs/MVP.md e confirme commit remoto antes de avançar. Não pause por decisão comercial já resolvida ou por falta de homologação: só retenha operação externa/real e aceite final. Preserve as caixas de homologação. Respeite os limites de segurança, franquia e branch única. Foque exclusivamente no MVP Psique; o plano Caminos ERP é futuro e não autoriza novas entregas ou branch.

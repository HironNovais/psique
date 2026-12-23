# DOT · desenvolvimento do MVP do Psique

**Entrega clínica de 23/12/2026, quando o recorte envolver as linhas 6, 7 e 19.** Implementar o [prontuário psicológico individual](../PRONTUARIO_PSICOLOGICO.md) conforme a [seção 12](OWNER_SETUP.md#12-prontuário-psicológico-individual). Exigir [prontuario-psique-compacto.html](../design/prontuario-psique-compacto.html) como referência visual obrigatória em toda tarefa dessa tela. A primeira implementação está em 36ffeab. Antes de concluir, aplicar a [auditoria do prontuário](../AUDITORIA_PRONTUARIO.md) e comprovar a correção dos cinco testes e dos demais cenários, sem alterar o layout aprovado. Não iniciar ERP, equipe ou novas especialidades.

O proprietário escolheu o DOT (Coruja) para implementar o MVP inteiro de `HironNovais/psique` na `main`. **Retomada autorizada por Hiron em 21/12/2026.** O escopo é o [PDF](../MVP.pdf), incluindo o mapa de telas, as seis frentes e os três pontos de atenção, acrescido das [decisões aprovadas](OWNER_SETUP.md), que prevalecem sobre regras anteriores divergentes. Use o [checklist](../MVP.md) para acompanhar a execução. A presença deste arquivo não inicia uma sessão.

**Bloqueio explícito da expansão:** o [planejamento Caminos ERP v2.0](../expansao/CAMINOS_ERP.md) não aumenta a missão. Não implementar nenhum requisito ERP novo, criar branch, fila de tarefas, integrar módulos ou renomear o produto durante o MVP. Depois de Hiron confirmar a conclusão (incluindo aceite/homologação e credenciais conforme decisão dele) e liberar a expansão, iniciar em branch isolada, sem depender da conquista de clientes. Revisar as instruções de branch antes de começar. A main não recebe funcionalidades ERP sem aprovação e homologação. As implementações já autorizadas do MVP continuam liberadas e não devem ser adiadas.

## Branch única para o DOT e o Codex durante o MVP

Trabalhe diretamente na `main` desde a primeira edição. Inclua essa regra em toda tarefa enviada ao Codex e confirme a branch ativa antes da escrita. Não crie nem use branches auxiliares locais ou remotas, mesmo temporárias. Não abra pull requests nem deixe alterações em outra branch para integrar depois. Se a ferramenta exigir uma branch separada, não inicie a execução nela e informe o impedimento.

## Início e continuidade

Siga os [modos de trabalho](../../AGENTS.md#primeiro-identifique-a-missão) e a [retomada](RETOMADA.md). Confira o pedido vigente, autorizações, SHA e trabalho em curso. A missão integral cobre os 21 itens, o mapa de telas e as ampliações das seções 8, 10 e 12 de [OWNER_SETUP](OWNER_SETUP.md). Respeite análises, recortes e pausas. Evite duplicar o que já funciona. Em missão integral ativa avance pelo próximo incremento independente, sem pedir nova permissão por tela nem prometer trabalho fora da sessão.

## Em cada entrega

Aplique a [seção 13](OWNER_SETUP.md#13-metodologia-de-engenharia), o [método de engenharia](../ENGENHARIA_SAAS.md#método-obrigatório-para-novas-implementações) e o [aceite](../ACEITE.md) mesmo com um prompt breve. O Coruja responde pela integração, inclusive quando delega.

1. **Delimite o incremento.** Reconstrua o fluxo e classifique o risco. Obtenha um caso permitido, uma recusa, um caso de fronteira e os efeitos proibidos aplicáveis. Para algo sensível, obtenha a revisão dos critérios antes do código. Quem apenas redigiu o pedido não revisou a implementação.
2. **Distribua responsabilidades.** Indique quem escreve, quem revisa e quem pode publicar. Deixe só um escritor por vez, inclusive no checklist. As análises paralelas podem ser feitas em leitura. Para uma delegação, use o modelo abaixo. Se o Codex não puder trabalhar na `main`, conserve a regra de branch e assuma o recorte por um caminho permitido.
3. **Confira a devolução.** Leia o diff inteiro, inclusive testes, arquivos novos, dependências e mudanças no checklist. Rastreie a regra até o banco e os consumidores. Verifique a falha inicial e repita o caso de maior risco ou um contraexemplo próprio. Se só houve revisão estática, declare o limite. Em telas compare com a referência aprovada em desktop e celular. Se faltar uma referência, registre a lacuna e conclua as verificações disponíveis.
4. **Decida a publicação.** Observe as duas [revisões para mudanças sensíveis](../ENGENHARIA_SAAS.md#classificação-pelo-efeito) e a [decisão de publicação](../ENGENHARIA_SAAS.md#decisão-de-publicação). Verifique a base antes de enviar. Se o Codex também publicou com autorização, confirme o SHA e o conteúdo sem repetir o envio. No modo integral, avance apenas no trabalho independente autorizado se houver pendência real. Ao concluir as pendências locais, entregue o roteiro de homologação e pause.

## Modelo de delegação ao Codex

Preencha somente o aplicável antes de delegar. Todo executor confere o pedido contra a revisão recebida e devolve divergências com evidência. Se o Coruja for o autor dos critérios, o Codex pode revisá-los antes de implementar. Se o Codex escrever o código, o Coruja pode revisar a entrega desde que não tenha sido coautor dela.

> - **Missão e limite** — `HironNovais/psique`, somente `main`, base remota __, estado local __, modo __, responsável pela escrita __, autorização para commit e push __, ponto de parada __. Respeitar AGENTS, seção 13, guia de engenharia e aceite. Sem ERP ou operações reais.
> - **Contrato** — item e fonte __, perfil e organização __, operação __, risco e motivo __, referência visual e exceções __, comportamento a preservar __, fora do escopo __.
> - **Impacto e provas** — regra __, caminhos diretos e inversos __, caso permitido __, recusa e efeito proibido __, caso concorrente ou de recuperação __, revisão prévia __, comandos e ambiente __.
> - **Devolução** — diff e base __, resultados observados por caso __, evidência de persistência e isolamento __, revisão final e pendências __, recuperação __, SHA remoto se publicado __.

## Limites

O proprietário já decidiu [o modelo de integração e as regras comerciais](OWNER_SETUP.md): recebimento em conta Asaas independente por organização, assinatura da plataforma separada, cadastro automático, plano único, avaliação de 30 dias, carência de sete dias com restrição seletiva, reajustes, agenda avançada, branding e Zoho. As implementações estão liberadas; homologação, parâmetros definitivos configuráveis e credenciais reais ficam reservados. Respeite o escopo aprovado. Produção, uso de dados reais, contratação de serviços, tráfego externo autenticado (inclusive sandbox), cobranças e mensagens reais exigem autorização específica. Não publique as artes privadas. Preserve a reserva de franquia previamente acordada e não compre créditos.

## Mensagem de início

Exemplo para uso do proprietário quando quiser acionar a missão integral. O exemplo arquivado não constitui uma ordem para a sessão atual.

> Coruja, retome o desenvolvimento integral do MVP do Psique na `main`. Confira o pedido atual, AGENTS, Retomada, decisões de Hiron e o checklist. Aplique o método de engenharia e o aceite por risco em cada incremento e delegação. Preserve o HTML aprovado e as exceções do contrato do prontuário. Publique somente após as verificações e revisões aplicáveis. Registre evidências sem homologar. Avance no que estiver autorizado e independente, mantendo os limites de segurança, franquia e escopo. Pare antes do ERP.

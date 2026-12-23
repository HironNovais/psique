# Psique · direção visual lilás

**Prontuário psicológico · 23/12/2026.** Para essa superfície prevalece [prontuario-psique-compacto.html](design/prontuario-psique-compacto.html), conforme o [contrato visual e funcional](PRONTUARIO_PSICOLOGICO.md). Reproduzir a versão corrigida em densidade compacta, sem modificar as demais telas. O arquivo em `design/referencias/` preserva a versão histórica.

**Referência escolhida em 20/12/2026.** Usar as duas artes lilás mais recentes fornecidas pelo proprietário. Elas substituem a direção visual anterior no painel profissional e no portal do paciente. A escolha da arte está definida. A fidelidade da futura implementação ainda depende de avaliação humana.

As artes orientam aparência, composição e hierarquia. O [MVP](MVP.md) determina telas, perfis e operações. Use apenas os elementos da arte que correspondem ao escopo do [PDF](MVP.pdf) e das [ampliações autorizadas](context/OWNER_SETUP.md).

## Referências para o Codex

| Superfície | Arte privada ou anexo equivalente | Como reconhecer a revisão |
| --- | --- | --- |
| Profissional | `private/design/painel.html` | Menu branco, quatro indicadores e ações Novo Cliente e Novo Agendamento |
| Paciente | `private/design/portal.html` | Menu lateral, próxima sessão em lilás e resumo de atividades |

O diretório `private/` é local e ignorado pelo Git. Quem abrir apenas o repositório terá os [valores de design em JSON](design/lilas.json) e este guia. Para validar fidelidade, usar a arte correspondente ou capturas aprovadas. Se faltarem, registrar a comparação como pendente. Confirmar que os estilos, fontes e ícones carregaram antes de comparar.

## Identidade compartilhada

| Elemento | Painel profissional | Portal do paciente |
| --- | --- | --- |
| Fundo e superfície | `#F7F5FF` e `#FFFFFF` | Iguais |
| Ação e fundo suave | `#7C5CFA` e `#EFEAFE` | Iguais |
| Texto principal | `#1E1B2E` | Igual |
| Texto secundário e leve | `#5D5875` e `#8F8AA6` | `#646175` e `#938FA6` |
| Divisória e borda lilás | `#E7E2F7` e `#D9CFFC` | `#EAE6F7` e `#DDD3FD` |
| Interação | Hover `#6543E8` e fundo sutil `#F4F1FF` | Hover `#6A48F5` e lilás escuro `#5737D6` |

- **Plus Jakarta Sans** em títulos, valores, formulários e navegação. Pesos 400, 500, 600 e 700. Alternativas Inter e fonte do sistema. Títulos em negrito, ícones Lucide e alinhamento claro de números.
- Cartões e diálogos brancos com raio de 16 px, linha fina e sombra discreta. Controles de 12 px de raio. Reservar cápsulas a indicadores de estado. Não transformar todos os botões em cápsulas.
- Manter as cores de situação de cada superfície no JSON. O painel diferencia pendente em âmbar e vencido em rosa. O portal usa rosa para pendência financeira e âmbar para sessão agendada. Não inferir o estado de negócio pela cor.
- Medir contraste em todas as combinações. Se o texto pequeno sobre lilás ficar abaixo de 4,5:1, testar um tom mais escuro da própria arte e registrar a diferença. Não usar os tons claros como única indicação de informação importante. Garantir foco visível, teclado, zoom, redução de movimento e meta de toque de 44 px.
- Ambas as superfícies têm navegação lateral branca de 256 px a partir de 1024 px, com marca no topo, item ativo lilás suave e perfil na base. Abaixo disso, abrir menu em camada com fundo atenuado, fechar por Escape e devolver o foco. Conteúdo com laterais de 16 px, passando a 32 px a partir de 640 px.

## Painel do psicólogo

1. Use o menu lateral para Visão Geral, Pacientes, Agenda, Cobranças, Minha Assinatura, Integrações, Notificações e Configurações do consultório. Cabeçalho branco com título de 20 ou 24 px. Mantenha Novo Paciente como ação secundária e Novo Agendamento em lilás. Largura central máxima de 1152 px.
2. Destaque as sessões do dia, pendências financeiras e atalhos. Use os cartões da referência para esses dados. Abaixo, Agenda de Hoje ocupa duas colunas de três no desktop e Pendências Financeiras ocupa a terceira. Em telas menores, mantenha a ordem em uma coluna.
3. Em Pacientes, deixe visíveis o cadastro interno e as ações de enviar e reenviar convite. Diferencie a confirmação do cadastro da confirmação de envio. Na Agenda, preserve Hoje, Próximas e Realizadas e o acesso à disponibilidade.
4. Separe visualmente Cobranças dos pacientes e Minha Assinatura. Em Integrações, identifique Google e Asaas.
5. Use diálogos de até 448 px para cadastro e agendamento, com rótulos, título curto e ações visíveis. Combine campos na mesma linha apenas quando couberem.

## Portal do paciente

1. Apresente a ativação por convite em cartão central de até 448 px. Depois do login, use o menu Visão Geral, Minhas Sessões, Financeiro e Perfil, com conteúdo de até 1024 px.
2. Destaque a próxima sessão em cartão lilás, com data e hora em branco. Use ação branca para entrar na chamada durante a janela permitida e secundária para solicitar reagendamento. Mostre quando não houver consulta marcada.
3. Mostre o resumo financeiro no painel, separe sessões futuras das realizadas e use uma tabela responsiva para o extrato. Diferencie cobranças abertas, pagas e vencidas por texto e cor. Deixe a segunda via acessível para Pix e boleto.

## Super Admin e público

O mapa prevê login administrativo, lista de psicólogos, assinaturas e faturas, além da página institucional com formulário de contato público. Aplique a identidade compartilhada. As duas artes fornecidas não representam essas telas. A página pública apresenta o Psique, plano e cadastro automático profissional, além da captação de contatos sem oferecer cadastro público de paciente. Super Admin inclui gestão de plano/reajustes e notificações. Configurações do consultório oferecem logotipo, paleta validada e preferências, preservando identidade estrutural, hierarquia e acessibilidade das artes.

## Verificação visual

Ao enviar um formulário, mostre o andamento, confirme o resultado e aponte erros junto ao campo, preservando os valores preenchidos. Garanta rótulos, foco visível e acesso por teclado.

Compare painel e portal com as artes em 1440×900 e 390×844, com dados fictícios. Confira telas estreitas, texto longo e agenda vazia. Relate diferenças e mantenha capturas privadas. O proprietário avalia a fidelidade visual.

Use a marca Psique. Não publique os arquivos originais, dados de demonstração, contatos ou identificadores das artes. Não copie as barras de simulação nem os scripts dos esboços.

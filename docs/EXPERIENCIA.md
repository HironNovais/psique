# Psique · direção visual lilás

**Referência escolhida em 20/12/2026 · P003.** Usar as duas artes lilás mais recentes fornecidas pelo proprietário. Elas substituem a direção visual anterior no painel profissional e no portal do paciente. A escolha da arte está definida. A fidelidade da futura implementação ainda depende de avaliação humana.

As artes orientam aparência, composição e hierarquia. As [regras de atendimento](ATENDIMENTO.md) e de [recebimento](FINANCEIRO_FISCAL.md) determinam comportamento, dados e permissões. Um botão representado na arte não libera integração, cobrança ou atendimento remoto.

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

## Painel profissional

1. Menu com Visão Geral, Pacientes, Agenda e Financeiro. Cabeçalho branco fixo ao rolar com título da seção em 20 ou 24 px, contexto breve e ações. **Novo Cliente** é secundária e **Novo Agendamento** recebe preenchimento lilás. Largura central máxima de 1152 px.
2. Quatro indicadores na ordem sessões na semana, pacientes ativos, receita a receber e convites pendentes. Uma coluna no celular, duas a partir de 640 px e quatro a partir de 1280 px. Espaçamento de 16 a 20 px. Usar métricas reais do escopo permitido e ocultar valores para quem não tem acesso.
3. Abaixo, **Agenda de Hoje** ocupa duas colunas de três no desktop e **Pendências Financeiras** ocupa a terceira. Em telas menores, preservar essa ordem numa coluna. Títulos de seção em 16 px, links para a visão completa e ações claras por linha.
4. Pacientes em tabela com busca e filtro de ativação, frequência, valor, estado e ações do convite. Agenda com Hoje, Próximas e Realizadas. Financeiro com filtros, três totais e tabela de vencimentos. Conservar campos e ações essenciais em telas estreitas.
5. Diálogos de cadastro e agendamento com até 448 px. Manter títulos curtos, campos com rótulo, pares de campos quando couberem e rodapé de ações. O cadastro interno pode iniciar um convite. Informar separadamente se o cadastro foi salvo e se o convite chegou a ser enviado.

## Portal do paciente

1. Menu com Visão Geral, Minhas Sessões, Financeiro e Meu Perfil. Miolo de até 1024 px. Em tela estreita, barra compacta com botão de menu. Na visão geral, data, saudação em 24 ou 30 px, profissional e ação de reagendamento.
2. A próxima sessão é o destaque principal. Usar cartão lilás preenchido, texto branco, situação, data e hora em destaque, duração e modalidade. Ação primária branca e secundária translúcida. Exibir entrada na chamada apenas quando elegível. No presencial, mostrar local autorizado. Prever estado sem próxima sessão.
3. Depois, três resumos na ordem próxima sessão, pendências financeiras e sessões realizadas. Uma coluna até 640 px e três a partir desse ponto. Abaixo, resumo de atividades com ações de consulta, cobrança e recibo.
4. Separar sessões futuras e realizadas. Financeiro em tabela. Perfil em grade responsiva, com distinção visual entre informação protegida e campo editável. Respeitar verificação de alteração de contato.
5. Ativação por convite em cartão central de até 448 px. Remarcação em diálogo de até 448 px e Pix em diálogo de até 384 px, quando disponível. Não incluir barra de simulação, alternância de contas de demonstração ou inspeção de tokens na aplicação.

Manter a marca de trabalho Psique. Usar informações fictícias coerentes entre as telas. Não publicar arquivos originais, contatos, links ou identificadores de exemplo.

## Estados obrigatórios e prova

| Momento | Resposta esperada |
| --- | --- |
| Primeira visita | Sem cartões de faturamento enganadores. Ação direta para abrir a primeira agenda ou entender o convite |
| Enviando | Informar o que está sendo salvo, impedir novo envio e evitar deslocamento do botão |
| Sucesso | Exibir resumo persistente com dia e hora e atualizar a listagem. Informar entrega do lembrete separadamente |
| Erro de campo | Texto objetivo junto ao controle, associação acessível, foco no primeiro erro, valores preservados |
| Conflito | Explicar que a vaga mudou, mostrar alternativas e preservar a consulta anterior |
| Resultado incerto | Consultar a operação antes de repetir. Mostrar como recuperar. Um aviso transitório sozinho é insuficiente |
| Sem permissão ou sessão expirada | Remover dados sensíveis da tela e oferecer retorno seguro |

Comparar referências e implementação em 1440×900 e 390×844, com os mesmos dados fictícios. Conferir também 320, 768 e 1024 px. Demonstrar nome longo, ausência de foto, valores extensos, agenda vazia, horário ocupado, erro de conexão e teclado aberto. Guardar evidências sanitizadas fora do repositório público. Explicar cada diferença. Nenhum teste automatizado concede aceite visual. O proprietário avalia as duas superfícies antes de propagar o padrão.

A implementação deverá hospedar localmente as fontes e ícones licenciados ou usar substitutos aprovados. Não herdar scripts de demonstração, CDNs em tempo de execução, segredos em links, telas de acesso simuladas ou dados do exemplo.

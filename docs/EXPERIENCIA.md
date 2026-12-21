# Direção visual do Psique

**Decisão do proprietário.** As duas artes HTML fornecidas para o painel profissional e para o portal do paciente são a referência de design. A ausência de funcionamento é intencional. Os esboços definem composição, proporção, tipografia, ritmo e atmosfera. As [regras de atendimento](ATENDIMENTO.md) e de [recebimento](FINANCEIRO_FISCAL.md) definem comportamento e permissão.

As artes originais permanecem fora do repositório público. Este contrato descreve os elementos observáveis para a equipe. Antes de afirmar fidelidade, abrir ambas as referências na sessão de trabalho autorizada ou comparar com capturas aprovadas. Se faltarem, declarar a limitação. Não improvisar outra linguagem visual.

### Referência local para a equipe

Quando as artes forem disponibilizadas em ambiente privado, usar os nomes locais `private/design/painel.html` e `private/design/portal.html` ou os anexos autorizados da sessão. A pasta `private/` está excluída do Git. Não enviar os originais ao repositório público. Na revisão visual, conferir se estilos, fontes e ícones carregaram antes de capturar. A captura de uma arte sem estilos não serve de referência. Registrar no cartão quais telas foram comparadas e quais diferenças ficaram pendentes.

## Identidade e medidas extraídas

| Elemento | Painel profissional | Portal do paciente |
| --- | --- | --- |
| Fundo geral e superfícies | Linho `#FAF6F1` e creme `#FFFDF9` | Mesmos |
| Linha e preenchimento secundário | Areia `#EDE5DA` e `#F4EFE8` | `#EFE7DC` e `#F4EFE8` |
| Tinta e texto auxiliar | Espresso `#3D352E` e `#7A6E63` | Carvão `#3A3532` e `#736A63` |
| Ação principal | Sálvia `#5E7B6A`, hover `#4E6859`, fundo `#EBF1ED`, borda `#D5E1D9` | Mesmos tons, fundo `#EDF2EF` |
| Pendência e atenção | Terracota `#C97A63`, hover `#B56953`, fundo `#FAF0EC`, borda `#EED6CD` | Mesmos |
| Títulos, saudações e ênfase | Lora 400/500, alternativa Georgia | Mesmo tratamento |
| Texto, valores, botões e navegação | Plus Jakarta Sans, pesos 400 a 700 | Mesmo tratamento |
| Sombra de superfície | 0 8px 30px com espresso a 4% | Mesma geometria com carvão a 4% |
| Sombra de botão | 0 4px 14px com sálvia a 18% | Sálvia a 20% |

Usar Lucide de traço leve, ícones comuns de 16 a 20 px, iniciais em círculos discretos, arredondamento de 24 px nas superfícies principais e 16 px em campos. Botões de ação e filtros em cápsula, com verbo claro. Título principal 30 px em tela estreita e 36 px a partir de 640 px. Seções 20–24 px. Rótulos e conteúdo geral em fonte sem serifa, com valores alinhados. Respeitar espaço negativo e bordas finas. Evitar gradientes saturados, sombras pesadas, roxo genérico, excesso de gráficos e substituição por tema padrão de biblioteca.

**Acessibilidade é parte da fidelidade.** Medir contraste de cada combinação, inclusive crachás e texto auxiliar. Tons claros de apoio servem para fundos e ornamentos. Se necessário, escurecer a tinta da mesma família para texto pequeno, registrar o par ajustado e mostrar a diferença. Alvos de toque de 44 px como meta. Provar zoom, foco visível, redução de movimento e navegação sem mouse. Não depender apenas de cor.

## Painel profissional

1. A partir de 1024 px, coluna lateral creme de 288 px, altura da janela e divisor areia. Marca em cima, menu com destaque sálvia suave e perfil ancorado embaixo. Em telas menores, menu acionado no cabeçalho, com foco contido e retorno ao fechar.
2. Área principal centralizada, largura máxima de 1152 px. Margens internas de 20 px e 40 px a partir de 640 px. Cabeçalho com data discreta, saudação em Lora, resumo breve e ações de acesso ao portal e **Novo agendamento**. A ação de agenda é a mais forte.
3. Três indicadores na ordem sessões do dia, pacientes ativos e recebimentos pendentes. Uma coluna no celular, três a partir de 768 px, espaço de 24 px. Ocultar valores financeiros sem permissão. Não preencher com números fictícios em ambiente real.
4. Abaixo, agenda ocupa duas de três colunas em tela ampla. Ao lado, cobranças e lembretes, seguidos do acesso ao portal. Em tela estreita, a agenda vem primeiro. Preservar os filtros de confirmação, horário e duração, iniciais, nome, modalidade, estado e ação contextual em cada linha.
5. Pacientes em uma, duas e três colunas, com busca, próxima sessão e ações permitidas. Financeiro com resumo do mês, filtros, referência e situação. Adaptar tabela a lista no celular sem perder valor, ação ou contexto.
6. Agendamento em diálogo curto, com paciente, profissional quando necessário, serviço, modalidade, data, hora, duração, local e resumo. Reservar espaço para conflito junto ao horário. Em tela estreita preservar ações sem encobrir campos com o teclado.

## Portal do paciente

- Cabeçalho horizontal leve, fixo, com fundo linho translúcido. Altura de 64 px ou 80 px a partir de 640 px. Miolo até 1024 px, laterais de 16 ou 24 px. Manter a saudação, identificação do profissional e o destaque da próxima sessão logo no início.
- O destaque mostra data, intervalo, modalidade e situação. Para presencial, acesso ao endereço. Para remoto habilitado, entrada na sala durante a janela válida. Pedido de mudança como ação secundária. No celular, ações empilhadas quando necessário.
- Três resumos menores e abas **Minhas sessões**, **Financeiro** e **Meu perfil**. Diferenciar por vir e realizadas. Lista com data compacta à esquerda, atendimento ao centro e ação disponível à direita ou abaixo. O financeiro prioriza saldo em aberto e depois histórico.
- Ativação por convite em tela centrada. Diálogos de remarcação e Pix mantêm o padrão visual, quando disponíveis. O botão de alternar entre simulações e a inspeção de tokens pertencem apenas à arte. Não entregar essas ferramentas ao usuário.
- A marca de trabalho é Psique. Substituir textos, links, contatos e valores dos exemplos por dados sintéticos consistentes. As duas telas devem representar a mesma consulta na prova integrada.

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

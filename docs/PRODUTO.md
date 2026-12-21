# Produto e descoberta

**Versão inicial · 20/12/2026.** Direção solicitada pelo proprietário — gestão de pacientes e agendas de profissionais e clínicas de saúde mental no Brasil. As etapas, políticas, métricas e tecnologias abaixo são propostas para validação. Psique é o nome de trabalho. Validar marca e domínio antes de lançar.

## A promessa a validar

Ao abrir o dia, o profissional sabe quem vem, quem pediu mudança e o que precisa receber. A pessoa atendida confirma ou pede outro horário pelo celular, sem reconstruir a conversa em mensagens. Recepção, profissional e paciente veem a mesma reserva com permissões diferentes. Um horário perdido, uma baixa duplicada ou uma informação exposta quebram essa promessa.

## Público e sequência

| Público | Problema observado como hipótese | Entrega verificável |
| --- | --- | --- |
| Psicólogo independente | Reescreve horários semanais e confere recebimentos manualmente | Repetir a sessão, mudar só uma ocorrência, baixar e conferir o mês |
| Paciente adulto | Não encontra a próxima sessão ou o comprovante | Abrir convite privado, confirmar, pedir mudança e consultar o próprio saldo |
| Recepção | Alterna profissionais e salas em calendários dispersos | Reservar sem colisão, confirmar presença sem acesso clínico |
| Gestão e financeiro | Divergências entre produção, caixa e repasses | Comparar realizado, recebido e pendente, sem abrir relatos clínicos |
| Psiquiatra | Durações de primeira consulta e retorno distintas, continuidade do tratamento | Agenda de modalidades diferentes. Evolução médica e prescrição seguem trilha regulada |
| Clínica multiprofissional | Uma pessoa é atendida por mais de um profissional | Cadastro administrativo único na clínica, acesso por vínculo e sigilo por atendimento |

**Ponto Zero.** Uma organização consegue operar a agenda de um dia inteiro e resolver uma mudança sem perder o horário, duplicar paciente ou recorrer ao banco. O paciente vê o mesmo resultado após entrar novamente. O serviço permite recuperar a operação após falha. O fechamento manual distingue sessões realizadas, valores devidos e dinheiro recebido. A validação requer prova com o usuário.

## Recorte proposto

1. **Primeira fatia local.** Um profissional, um paciente adulto sintético, uma agenda presencial. Entrar, cadastrar, reservar, reabrir, recusar horário sobreposto e cancelar. Uma segunda organização sintética prova isolamento desde o início. Fazer o caminho funcionar antes de construir cartões de indicadores.
2. **MVP administrativo para aceite local.** Convite e portal, confirmação, pedido de remarcação, série semanal com exceções, ausências, lembretes simulados, caixa manual, visão do dia e exportação. Sem dados clínicos livres, intermediador financeiro ou comunicação real.
3. **Piloto controlado.** Privacidade, contratos, validação profissional, operação, segurança, recuperação, canal transacional autorizado e suporte. Começar com adultos, atendimento particular e um profissional por organização. A elegibilidade para dados reais exige aprovação separada. Piloto pago exige também resolver cobrança, cancelamento e fiscal do próprio SaaS.
4. **Expansão mediante evidência.** Recepção, salas, equipes, autoagendamento, pacotes, Pix e automação fiscal por emissor. Fluxos clínicos e de psiquiatria dependem de liberação própria. Aceitar um fluxo administrativo não libera atendimento remoto.

Não serão construídos editor de páginas, hospedagem de sites, catálogo de nichos, publicidade ou marketplace. Não prometer IA clínica, transcrição, faturamento de convênio, prescrição ou emissão fiscal no pacote inicial. Sem migração automática de outros sistemas.

## Leitura do mercado

As [referências de mercado](FONTES.md#mercado) são páginas comerciais consultadas em 20/12/2026. Não foram feitas entrevistas nem teste pago dos concorrentes.

| Referência | Capacidade anunciada | Implicação para a descoberta |
| --- | --- | --- |
| PsicoManager | Agenda, recursos financeiros, prontuário e agenda de salas | Investigar a dor da recorrência, do pacote e da ocupação da sala antes de investir em mais relatórios |
| iClinic para psiquiatria | Histórico, anamnese personalizável e exames | Separar gestão da relação clínica. Um psiquiatra pode exigir prontuário e prescrição para trocar de software |
| Alternativa a investigar | Calendário pessoal, conversa, planilha e comprovante | Medir retrabalho e erros na passagem entre ferramentas |

**Tese comercial.** Começar pelo profissional que quer reduzir mensagens administrativas sem trocar seu processo de registro clínico. O diferencial candidato é resolver a exceção de uma série semanal, manter o financeiro coerente e deixar o paciente informado numa única ação. Validar se o usuário pagaria por isso sem prontuário integrado. Se for requisito de compra recorrente, reavaliar a ordem dos módulos antes de escalar.

## Roteiro de pesquisa sem dados identificáveis

Amostra proposta de cinco profissionais independentes, duas recepções, dois psiquiatras e três adultos que já utilizaram portais. Pedir autorização para a conversa. Trabalhar com cenários inventados. Não solicitar telas reais, diagnósticos, gravações ou nomes. Registrar papel, processo, frequência, tempo, falha, impacto, alternativa e condição de compra.

1. Como organiza uma semana, bloqueia férias e ajusta um horário recorrente? O que acontece com as próximas sessões?
2. Quem confirma, quem pode alterar, quem paga e quem recebe o comprovante? Como lidam com respostas tardias, falta, pacote e pagamento parcial?
3. Em que momento descobre um erro de agenda ou cobrança? Quanto tempo gasta conciliando o mês?
4. O que precisa estar disponível quando falta internet? Como exportaria seu histórico ao sair?
5. Recebe por CPF, CNPJ ou ambos? Quem emite e corrige recibos, notas e informes? Qual município e regime? Pedir apenas exemplos sintéticos.
6. O que precisa ficar fora da visão da recepção e do paciente? Que sistema de prontuário já usa? Aceitaria uma agenda separada?
7. Mostrar um protótipo e observar, sem instruir, a reserva, a exceção semanal e a correção de uma baixa. Perguntar o que impediria a contratação e em que unidade compara preço.

## Medição e preço

Medir tempo até primeiro agendamento, percentual de tarefas concluídas sem ajuda, solicitações resolvidas sem mensagem externa, faltas por sessão elegível, tempo de fechamento, falhas de entrega e divergências. Definir denominador e período antes do piloto. Coletar somente eventos operacionais mínimos, sem textos ou identificadores de pacientes em ferramentas externas. Uma colisão confirmada ou exposição entre contas interrompe o piloto.

Testar plano individual e plano de equipe por profissional ativo. Separar custo de mensagens, emissão, armazenamento, suporte, impostos e meios de pagamento. Calcular margem por organização antes de incluir franquias. Preço, teste gratuito, limites, SLA e tratamento da inadimplência estão abertos. A saída deve permitir continuidade e exportação segura.

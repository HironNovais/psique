# Pacientes, agenda e portal

Proposta de contrato operacional. Todos os cenários de construção e teste usam pessoas fictícias. Consulta, pagamento e documento fiscal têm ciclos independentes.

## Atores e limites

| Perfil | Pode fazer dentro do vínculo ativo | Limite obrigatório |
| --- | --- | --- |
| Titular ou gestor | Configurar organização, equipe, unidades, políticas, contratos e relatórios permitidos | Propriedade não concede acesso clínico |
| Profissional | Gerir a própria agenda, vínculo assistencial, presença e, se autorizado, valores | Outra agenda exige concessão específica. Registros clínicos têm autorização própria |
| Recepção | Cadastro mínimo, contato, confirmação, salas e agenda das equipes atribuídas | Sem evolução, hipótese, anexos clínicos ou caixa por padrão |
| Financeiro | Consultar lançamentos, conciliar, corrigir e tratar documentos fiscais | Recebe identificadores e dados estritamente necessários. Sem conteúdo clínico |
| Paciente | Ver compromissos próprios, agir conforme política, acompanhar cobranças e documentos que lhe cabem | Nunca recebe a agenda completa, dados de terceiros ou notas internas |
| Representante ou pagador | Funções específicas, verificadas e revogáveis | Pagar uma sessão não autoriza acessar sua existência no calendário nem o prontuário |
| Suporte da plataforma | Estado técnico, assinatura e diagnóstico minimizado | Sem acesso ordinário aos dados da clínica. Exceção formal e auditada |

Uma conta pode ter múltiplos vínculos. Exigir escolha visível de organização. A troca encerra o contexto anterior, cancela leituras pendentes e invalida caches. Bloquear escrita com vínculo revogado mesmo com uma tela já aberta. O portal e o painel têm permissões e respostas distintas.

## Primeira configuração

1. Verificar contato e criar organização individual ou clínica. Identificar titular e profissional separadamente. Prever profissional vinculado a mais de uma organização.
2. Registrar nome de uso, categoria, conselho e UF ou região, inscrição, especialidade quando aplicável, situação da verificação e responsável técnico quando exigido. Não publicar selo automático.
3. Cadastrar serviço com duração, intervalo de preparação e finalização, modalidade, unidade, sala opcional, valor padrão em centavos e regra de confirmação. Permitir primeira consulta diferente do retorno.
4. Definir fuso IANA, horários por dia, pausas, exceções, antecedência, horizonte de abertura, prazos de mudança e política de falta. Pré-visualizar a semana antes de ativar. Não impor multa por padrão.
5. Explicitar quais canais estão ativos, quais são simulados e quem resolve solicitações. A agenda funciona sem gateway ou sincronização externa.

## Cadastro e ciclo de relacionamento

- Criar com nome de uso e identificador interno. Exigir contato validável só para ações que o utilizam. Separar nome civil e social, beneficiário, pagador, contato autorizado e representante. Solicitar CPF, documento e endereço apenas conforme finalidade. Não pedir diagnóstico para reservar.
- Buscar por nome normalizado e, com permissão, contato. Sinalizar possíveis duplicatas na mesma organização sem mesclar automaticamente. Telefone familiar ou homônimo não é chave única. Nunca revelar existência em outra clínica.
- Estados propostos de vínculo são ativo, em pausa e arquivado. Arquivar com consultas futuras exige resolver essas ocorrências antes. Pausar comunicações e revogar acessos quando cabível. Preservar histórico, recebíveis e deveres de guarda. A reativação não recupera privilégios revogados.
- Correção de cadastro usa revisão esperada e histórico mínimo. Troca de e-mail exige validar o novo destino, informar o anterior por canal seguro e invalidar convites antigos. Mescla futura exige prévia, prova de identidade, autorização e possibilidade de desfazer.
- No piloto adulto, interromper o fluxo de menor ou representado sem suporte adequado. Para expansão, verificar poderes, vigência, restrições de guarda, conflitos, privacidade e transição para maioridade. Tratar contato de emergência como finalidade distinta, nunca como senha alternativa.

## Agenda

A agenda oferece Hoje, dia, semana e lista móvel. Filtrar profissional, unidade, sala, modalidade e situação. A visão de recepção recomenda o próximo horário possível. Exibir data e horário absolutos, duração, fuso e local antes de confirmar. Cor sempre acompanhada por texto. Sem dados clínicos em títulos, URLs, calendários ou notificações.

### Disponibilidade

Calcular janelas semanais na hora civil local. Aplicar exceções específicas, férias, feriados configurados e indisponibilidade de recursos. Subtrair consultas e retenções válidas, incluindo intervalos de preparação. Só oferecer uma opção quando toda a duração couber. Salvar instantes UTC, zona de origem e regra local de recorrência. Explicar hora inexistente ou ambígua antes de confirmar. Revalidar no servidor no momento da gravação.

| Ação | Condição e efeito | Se algo falhar |
| --- | --- | --- |
| Reservar | Profissional, paciente e recursos elegíveis e livres. Criar uma ocorrência pendente de confirmação ou confirmada conforme política | Conflito sem nome do ocupante. Manter os campos e oferecer alternativas |
| Confirmar | Paciente ou equipe autorizada em ocorrência vigente. Gravar autor e instante | Clique repetido devolve o mesmo resultado. Link antigo não restaura consulta |
| Pedir mudança | Registrar pedido separado com opções e data limite. Manter o horário atual | Pedido em aberto visível em ambas as áreas. Evitar duplicata |
| Aprovar mudança | Validar revisão, vaga e política. Trocar recursos e horários na mesma transação, fechar o pedido e substituir lembretes | Manter horário anterior e oferecer nova seleção. Recusa e expiração não cancelam |
| Cancelar | Identificar autor, política aplicada e motivo administrativo padronizado. Liberar os recursos, encerrar pedidos e invalidar acessos da ocorrência | Sem exclusão do histórico. Cobrança ou estorno seguem fluxo próprio |
| Registrar presença | Marcar chegada, início opcional e depois realizada, ou falta conforme permissão e horário | Nunca encerrar só pela passagem do tempo. Corrigir por evento auditado |
| Corrigir encerramento | Justificativa e permissão específica. Reconciliar eventual efeito no caixa | Nenhuma alteração silenciosa de recibo ou pagamento |

**Estados da consulta.** Pendente de confirmação → confirmada → em atendimento → realizada. Permitir concluir diretamente uma confirmada. Cancelada ou falta seguem caminhos próprios. Pendente ocupa vaga até decisão ou expiração configurada. Reagendamento é evento de mudança de horário, não soma uma segunda sessão realizada. Links e notificações levam a versão atual.

**Séries.** Criar por dia da semana, intervalo, quantidade ou término. Gerar ocorrências identificáveis em horizonte limitado. Mostrar prévia de colisões e datas excepcionais. Toda a seleção é atômica, salvo escolha explícita das datas válidas. Distinguir esta, esta e futuras e todas as futuras elegíveis. Preservar exceções, pagamentos, sessões passadas e alterações isoladas. Ao editar disponibilidade, listar reservas afetadas sem cancelá-las.

**Expansões.** Autoagendamento só para paciente autorizado, por serviço e regras. Retenção temporária com validade visível e liberação transacional. Pagamento tardio não pode tomar hora ocupada. Lista de espera com preferência, convite por vez, prazo e auditoria. Salas compartilhadas têm a mesma proteção de colisão que profissionais. Em terapia de grupo, separar vaga, participante, presença, cobrança e documentos sem revelar demais participantes. Em múltiplas clínicas, impedir conflitos entre vínculos por recurso consentido que mostre apenas ocupado.

## Portal e comunicações

- Convite por vínculo, destino validado, token aleatório de uso único armazenado como resumo, prazo curto e revogação no reenvio. Abrir link por GET não consome o convite. Exigir ação consciente e prova do destinatário. Remover segredo da URL antes de navegar. Copiar endereço genérico só abre o login.
- Exibir próximo compromisso elegível, demais horários, pedidos e histórico, saldo pessoal, documentos liberados e contato administrativo. Separar sessões desmarcadas de realizadas. Perfil com pedidos de correção e escolha de canal. Não expor outros pacientes nem horários ocupados.
- Gerar aviso somente após confirmação no banco. Canal, texto neutro, janela de silêncio, fuso, preferência, rejeição e devolução devem ser verificáveis. Atrasos e falhas ficam na caixa de trabalho. Reprocessar sem repetir envio confirmado. Nunca prometer entrega na criação do compromisso.
- Acesso a sala remota, quando autorizado, exige autenticação, vínculo, versão e janela de tempo. Ausência de acesso mostra canal administrativo alternativo. O portal não é canal de emergência. Não incluir chat de crise ou triagem automática.
- Exibir métricas calculadas da mesma fonte. Próxima sessão ignora canceladas e passadas. Abertos são saldos positivos, vencidos formam subconjunto. Filtros do resumo e da listagem devem fechar no mesmo fuso e período.

## Cenário de referência

Uma profissional abre uma série às terças, 14h, de 50 minutos com 10 minutos de intervalo. O paciente pede outra data só para a segunda ocorrência. Outra pessoa reserva a alternativa antes da aprovação. A primeira tentativa de aprovar falha sem perder a terça. A profissional escolhe outro horário livre e aprova. O portal mostra a nova data, a série seguinte mantém 14h e o lembrete antigo não sai. Ao concluir a sessão, a equipe registra dois pagamentos parciais. O saldo zera uma vez. A emissão fiscal segue o perfil do prestador.

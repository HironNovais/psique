# Como registrar o avanço

**Prontuário individual · linhas 6, 7 e 19.** Aplicar os [critérios específicos](PRONTUARIO_PSICOLOGICO.md#demonstração-e-critérios-de-aceite). Exigir evidências pareadas com [prontuario-psique-compacto.html](design/prontuario-psique-compacto.html), persistência e testes negativos por papel e vínculo. Aplicar também os [critérios de regressão](AUDITORIA_PRONTUARIO.md#evidências-para-encerrar-a-correção). Uma rodada geral sem os cinco novos testes não comprova a correção.

Use somente o [checklist do MVP](MVP.md) para registrar andamento. Preserve o texto dos 21 itens; as [decisões aprovadas em 21/12](context/OWNER_SETUP.md) ampliam o escopo e os critérios sem criar nova fila. Sob a linha pertinente, registre de forma breve a revisão ou os arquivos, o resultado observado e o que falta. Inclua as telas do mapa e os pontos de atenção relacionados. Não transfira o andamento para outra lista.

- **Em aberto** significa que falta execução ou comprovação. Uma proposta, arte ou especificação não implementa a função.
- **Implementado** exige código identificável e descrição do que o perfil consegue fazer.
- **Testado** exige o cenário verificado, o ambiente, o resultado e as limitações. Diferencie simulação, sandbox e serviço real.
- **Homologado** exige aceite explícito do proprietário. Só então marque a caixa. Para a decisão do Asaas, registre a escolha expressa do proprietário.

O [roteiro de homologação](HOMOLOGACAO.md) reúne pré-requisitos, procedimentos e limites das 21 linhas. Guardar as evidências privadas por versão e perfil. Para a base técnica, demonstrar prontidão com o banco disponível e indisponível, migração e restauração com a caixa original. Em B, repetir a tentativa de abrir ou reenviar após mudança de contato, nova autorização do titular, vencimento e baixa posterior. Conferir o conteúdo da fatura de terceiros no ambiente autorizado.

Os complementos aprovados em 22/12 seguem a [seção 10 das decisões](context/OWNER_SETUP.md#10-refinamento-final-do-mvp--autorizado-em-22122026) e os cenários correspondentes do roteiro de homologação. Para as linhas 1–4, 6–7 e 19, demonstrar Meu Perfil, validação de campos, verificação manual de registro e identidade, estados e permissões de atendimento, denúncia, sessões e 2FA. Para 12, 16–18 e 20, demonstrar fluxo hospedado, dados legais do pagador, métodos condicionados à capacidade comprovada, recusa segura e conciliação com testes adversos. Não aceitar simulador de conselho como prova de identidade, redirecionamento como pagamento, teste de boleto como prova de Pix nem uma caixa marcada por número de testes.

O [padrão de engenharia](ENGENHARIA_SAAS.md) define os testes por risco e o formato da evidência. Em equipe e perfil, demonstrar inclusive a troca de função de profissional para secretaria/gestão e o retorno posterior. Conferir dados privados preservados, edição permitida por vínculo ativo e recusa de gravação profissional por funcionário exclusivamente administrativo. Registro histórico não concede permissão.

## Evidência das novas implementações

Aplicar o [método obrigatório de engenharia](ENGENHARIA_SAAS.md#método-obrigatório-para-novas-implementações). Para cada regra, distinguir resultado previsto antes do código, comportamento na base e resultado observado após a mudança. Registrar o teste, SHA, ator, estado persistido, efeitos proibidos que permaneceram ausentes, evidência de isolamento e revisão aplicável. Em refatoração, demonstrar preservação do comportamento. Em correção, demonstrar a falha original e o sucesso do mesmo cenário. Incluir as transições entre módulos e a recuperação quando pertinentes.

O revisor confronta as evidências com a regra de negócio e procura um contraexemplo fora dos testes do autor. Registrar o que foi verificado de forma independente e o que permaneceu sem confirmação. Uma regra sem prova não recebe o estado de testada. Manter a evidência no item existente do [MVP](MVP.md), sem outra fila ou alteração de homologação.

### Registro mínimo no item existente

- Indicar fonte e regra, risco, SHA de base, operação e perfil, dados sintéticos, resultado esperado, observado antes e depois, teste e comando. Para a recusa, descrever qual efeito não ocorreu e como foi conferido. Para algo sensível, identificar as duas revisões, o que o revisor tentou invalidar e o que continua sem prova.
- Separar revisão estática, PostgreSQL, navegador, restauração, provedor simulado e homologação externa. Mostrar totais por execução, falhas, casos ignorados ou pendentes e limitações. Não somar rodadas sobrepostas. Informar recuperação, riscos residuais e como reproduzir sem dados privados. No retorno ao solicitante incluir o SHA remoto confirmado após o envio.
- Aplicar a [decisão de publicação](ENGENHARIA_SAAS.md#decisão-de-publicação). Teste que falhou, não foi selecionado, foi ignorado ou passou apenas após alterar a expectativa de negócio não demonstra aceite. Uma falha intermitente precisa de investigação. Mostrar o que resta para homologar sem transformar volume de testes em percentual de conclusão.

**Exemplo de revisão, sem valor de execução.** Se a secretaria recebe recusa ao reagendar, confirme que ela conseguiria reagendar outra consulta equivalente sem evolução. Na consulta protegida verifique o conflito específico, mesmos ID, horário, vínculo e revisão, sem efeitos de calendário, cobrança ou envio. Repita com a operação inversa. Uma recusa por falta de login deixaria a regra clínica sem prova.

## O que demonstrar por frente

| Frente | Exemplo de verificação vinculada ao PDF |
| --- | --- |
| 1 · Plataforma | Mostrar autocadastro de profissional/organização, verificação, convite separado, deduplicação concorrente de contato, trial e checkout; conferir gestão de plano, reajuste/notificações e vigência por fatura, MRR, carência e matriz de restrição sem afetar pacientes. |
| 2 · Psicólogo | Cadastrar paciente, convidar/reenviar; configurar múltiplas janelas por dia, exceções, intervalo, fuso, recorrência, duração e conflitos; conferir branding/configurações e mudança/cancelamento sem apagar consultas existentes. |
| 3 · Paciente | Verificar ativação, expiração de 24h e uso único, preservando o portal durante atraso do profissional. Conferir login, Perfil, próxima sessão, histórico, solicitação de reagendamento, extrato e segunda via. |
| 4 · Meet | Conferir link gerado e manual; preservar manual ao reagendar online/desconectar, desativar no cancelamento/presencial. Verificar entrada autorizada, vínculo incorreto e horário fora da janela. |
| 5 · Asaas | Demonstrar checkout recorrente hospedado no fluxo A e cobranças B por conta independente em Pix, boleto/cartão; verificar duas contas/chaves, sem movimentação pela plataforma, reenvio, baixa, falhas, estado manual e reajuste de faturas futuras elegíveis. |
| 6 · Base técnica | Conferir [isolamento](PRIVACIDADE.md) também por organização, papel, credenciais, webhook e destinatário; eventos Asaas, fila e transporte Zoho/ZeptoMail, idempotência e notificações. Indicar o que ainda não foi verificado externamente. |

Em Integrações, conferir com transporte injetado a identidade da carteira, a separação de A e B, a recusa de outra organização, a troca de chave e a desconexão sem perda de histórico. Não registrar credenciais nas evidências. Em Cobranças, demonstrar lançamento, baixa e histórico manuais sem Asaas, a recusa de duplicação sobre uma reserva incerta e o extrato isolado no portal. Verificar também que formatos equivalentes do CNPJ alfanumérico levam à mesma análise de avaliação.

Em **Integrações → Configurar webhook**, simular perda da resposta e verificar que há um único recurso, com destino exclusivo e segredo próprio. Repetir após rotação. Em **Cobranças → Fatura Asaas**, informar terceiro como pagador com CPF ou CNPJ de teste. Conferir valor, data, autorização e modalidade. Tentar criar duas vezes e conciliar após falha do cadastro e da emissão. No portal, verificar a separação de pacientes e organizações e interromper a segunda via no 302. Os testes locais não devem seguir o redirecionamento. Conferir na caixa privada que o reenvio aponta só ao extrato.

Simular recusa de cartão, evento duplicado, evento atrasado, confirmação, baixa, disputa e estorno. Verificar a continuidade do tratamento mesmo em atraso de A. Cancelar e reagendar consultas com faturas abertas e registrar pagamento simultâneo à retirada. Conferir que **Retirada pendente** impede o acesso interno sem prometer cancelamento no provedor. Reaplicar o esquema com histórico. Para os limites de homologação, ver o [roteiro de fatura](../README.md#fatura-do-paciente-na-conta-independente).

Na central do titular, conferir o contador, leitura individual persistente nas duas telas, vencimento, atraso, acesso à regularização, conversão, reajuste e retirada. Demonstrar que outra organização, equipe e paciente não recebem os avisos financeiros. Conferir a mesma mensagem na fila, distinguindo reserva, publicação local, leitura no painel e eventual entrega externa. Verificar a retomada após interrupção e o bloqueio de reenvio incerto.

Em **Pacientes**, gerar convite com transporte injetado, ativar pelo link e conferir a recuperação. Testar a fila das oito categorias em modo local e os modelos no [adaptador Zoho](../server/zoho.ts). Conferir aceitação separada da leitura e da entrega final, resultado incerto após queda, troca de destinatário, vínculo ou origem, prazo de retomada, limite de tentativas e comportamento do SMTP comum após DATA. Seguir o [procedimento de conciliação](../README.md#transporte-transacional-zoho) sem credenciais reais. Reservar o ensaio com agente ativo e caixa autorizada para a homologação.

Para a linha 19, demonstrar os quatro [escopos do JSON](PRIVACIDADE.md) com senha atual e confirmação. Comparar registros baixados e telas em dois consultórios, inclusive após carência e avaliação. Recusar senha errada, troca de sessão, revogação, suspensão e papéis sem permissão. Conferir a auditoria e excluir os arquivos de teste. Registrar somente escopo, contagens, resultado e versão da aplicação.

Na interface, comparar com as [referências visuais](EXPERIENCIA.md). Uma suíte automatizada não concede homologação visual. Para documentação, conferir a correspondência com o PDF e decisões posteriores autorizadas, os links e o diff. A decisão do item 18 está resolvida; manter sua caixa aberta até homologação, tal como os demais itens.

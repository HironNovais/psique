# Caminos ERP — Atendimento e acesso do paciente entre clínicas

**23/12/2026 · Planejamento pós-MVP, execução bloqueada.** Complemento das fases 2 e 3 do [roteiro do ERP](CAMINOS_ERP.md) e da [decisão de escopo](../context/OWNER_SETUP.md#9-estratégia-de-lançamento-e-expansão--decisão-atualizada-em-21122026). Hiron pediu que qualquer clínica possa convidar seu paciente, inclusive quem já usa o Caminos em outro estabelecimento, e que se avaliem alternativas ao e-mail e à recuperação de senha. Os métodos, papéis adicionais e regras de migração abaixo são propostas para validação. Este documento não autoriza implementação, branch, contratação de serviço, coleta, envio de mensagens ou aceite do MVP.

**Objetivo.** Na expansão, a recepção poderá agendar uma consulta presencial mesmo quando o paciente não tem e-mail, celular ou conta digital. Se a pessoa quiser usar o portal, poderá aceitar um convite de cada estabelecimento em uma única conta pessoal. Cada clínica continua responsável pela própria ficha.

**Recorte incorporado ao MVP.** A [conta pessoal](../CONTA_PACIENTE.md), as [atribuições por profissional](../EQUIPE_PACIENTE.md), a agenda anterior à ativação e os [perfis públicos](../PERFIS_CLINICAS.md) seguem a decisão posterior do titular do produto. A ficha ainda exige e-mail. Métodos alternativos, novos papéis e demais fases seguem em planejamento.

## 1. O que muda em relação ao Psique

Base de comparação [7078579](https://github.com/HironNovais/psique/commit/70785798a67f976432363fe910fcd5c1a469283d). Os [três percursos de homologação](../HOMOLOGACAO.md#três-cenários-de-homologação-do-mvp) foram atualizados após essa base. A tabela mantém o ponto de partida histórico.

| Na base de comparação | Proposta para a expansão |
| --- | --- |
| O [cadastro](../../server/signup.ts) cria titular com perfil profissional. [Gestão e Secretaria](../PRIVACIDADE.md) têm permissões limitadas. | Um titular por organização, inclusive exclusivamente administrativo. Vários administradores delegados com atribuições e unidades explícitas. A pergunta “Você também realiza atendimentos?” abre o cadastro de prestador apenas se necessário. |
| A [identidade da equipe](../../server/schema.sql) tem vínculo único. O titular participa da seleção pública e da identificação do consultório. | Identidade com vínculos independentes por organização. Seleção explícita do contexto. Mostrar a marca da clínica no acesso e a identidade verificada de quem atende na consulta, inclusive quando o titular não atende. |
| A [ficha](../../contracts.ts) exige e-mail e um responsável. A [agenda](../../server/appointments.ts) depende da ativação do portal. | Uma ficha por pessoa em cada organização, com vários vínculos de atendimento. Agendamento interno independente da adesão digital. A equipe pode localizar uma ficha local sem consultar a rede Caminos. |
| O [acesso do paciente](../../server/portal-access.ts) exige consultório e e-mail. Cada consultório tem credenciais próprias. | Uma conta opcional do paciente e vínculos externos autorizados. Calendário pessoal e extrato podem reunir apenas os vínculos aceitos, sempre identificando o estabelecimento, profissional e destinatário de cada pagamento. |

## 2. Na recepção

**Pergunta sugerida** — “Posso marcar sua consulta aqui mesmo. Você quer acompanhar os horários e pagamentos pelo Caminos? Se já usa o portal, pode aproveitar sua conta.”

Para localizar a ficha, a recepção pode perguntar se a pessoa já foi atendida **naquela clínica**. Não precisa saber se ela utiliza outra clínica, onde se trata ou se já possui conta global. Evitar solicitar CPF ou telefone em voz alta. Oferecer digitação privada, leitura em voz alta apenas a pedido e atendimento assistido.

| Situação | Ação da equipe | Resultado para o paciente |
| --- | --- | --- |
| Sem e-mail, mas quer usar o portal | Oferecer ativação presencial reservada ou canal pessoal autorizado, com a conferência de identidade da seção 3. | Escolher chave de acesso ou identificador e senha. Cadastrar um meio de recuperação independente. |
| Não quer usar o portal | Conferir a identidade pelo procedimento local, localizar ou criar a ficha mínima e agendar. Registrar a preferência de contato. | Confirmação verbal em privacidade ou comprovante impresso discreto. Pode aderir depois, sem repetir o cadastro. |
| Já usa o Caminos | Emitir um convite para a ficha daquela clínica, pelo canal escolhido ou presencialmente. | Entrar na própria conta, conferir o estabelecimento e aceitar ou recusar o vínculo. |
| Primeiro acesso com celular próprio | Oferecer ativação assistida, com código de uso único no canal escolhido e conferência da pessoa. | Criar seu acesso em privacidade. O paciente digita o código e define a credencial sem ditá-los à equipe. |
| Celular compartilhado ou de familiar | Perguntar se é seguro receber mensagens. Oferecer alternativa presencial sem mensagem e sem sessão memorizada. | Pode manter apenas atendimento local, usar método pessoal em dispositivo de confiança ou autorizar um representante quando cabível. |
| Sem dispositivo ou com dificuldade de leitura | Oferecer apoio humano, linguagem simples, fonte ampliável, teclado e leitor de tela. Disponibilizar alternativa sem QR Code ou aplicativo. | A consulta permanece marcada mesmo se a pessoa abandonar a ativação. Não exigir conta de parente, senha da recepção ou e-mail inventado. |

Ao criar a ficha, solicitar apenas os dados necessários para identificar e atender naquela situação. Campos exigidos por uma operação específica, por exemplo dados do pagador para uma fatura, pertencem àquela etapa. Um prestador pode exigir dados próprios do atendimento. A falta de um canal digital, isoladamente, não impede reserva presencial, registro clínico autorizado nem registro de recebimento manual. Não prometer teleconsulta ou entrega digital sem meio compatível.

## 3. Exemplo de vínculo com a segunda clínica

Eva já usa o portal do Consultório Ipê e chega à Clínica Horizonte.

1. **Localizar.** A Horizonte consulta somente suas próprias fichas. Se necessário, cadastra Eva localmente e marca o horário. A pesquisa jamais retorna “paciente do Ipê”, uma lista de organizações, contato global mascarado ou confirmação de conta no Caminos.
2. **Convidar.** Um integrante autorizado da Horizonte confirma o canal em privacidade. O convite pertence àquela organização, ficha, finalidade e destinatário. A tela da equipe apresenta o estado do seu convite da mesma forma para pessoa nova ou já cadastrada na plataforma.
3. **Confirmar.** Eva abre o portal oficial e escolhe entrar ou ativar uma conta. A posse do convite por si só não comprova que quem o recebeu é Eva. Exigir conferência independente da correspondência com a ficha, por exemplo confirmação presencial registrada e código de vínculo entregue em mãos, ou procedimento remoto de identidade aprovado. Dois códigos enviados ao mesmo número continuam dependentes do mesmo canal.
4. **Vincular.** Autenticada e identificada, Eva confere a Horizonte, quem vai atendê-la e o alcance do acesso. Escolhe “Vincular esta clínica” ou “Agora não”. Só o aceite explícito e válido cria o vínculo. Se ela já tiver conta, usa a existente. Se esqueceu o acesso, pode recuperá-lo sem cancelar a reserva. Nenhuma conta é criada automaticamente a partir de um contato público.
5. **Usar.** Eva pode filtrar a própria agenda e o extrato por estabelecimento ou ver um resumo pessoal. Cada ação mostra clínica e responsável. Uma cobrança abre a fatura do credor correto. O Ipê e a Horizonte continuam com visões separadas. Somente Eva vê o resumo conjunto. O representante acessa a pessoa e a clínica selecionadas dentro de sua autorização.
6. **Desvincular.** Eva pode retirar seu acesso à Horizonte ou a clínica pode revogar seu vínculo local conforme permissão. Invalidar acessos e entregas pendentes daquele vínculo, sem afetar o Ipê, apagar registros de guarda obrigatória, quitar dívidas ou cancelar consultas. Reativação exige nova autorização. Distinguir retirada de acesso, mudança de profissional e encerramento do tratamento.

**Quando houver dúvida de identidade**, manter a ficha local e suspender só a vinculação em análise. Um número de telefone idêntico, CPF coincidente ou nome parecido nunca autoriza anexar outra ficha à conta. Resolver divergência por procedimento privado, com histórico da decisão e possibilidade de correção.

## 4. Login e recuperação sem e-mail

### Como identificar e entrar

- **CPF opcional.** Quando houver finalidade justificada, admitir pesquisa exata dentro da organização e, se a pessoa quiser, uso como identificador de entrada previamente conferido e vinculado. Formato e dígitos válidos não comprovam titularidade. Oferecer identificador pessoal alternativo a quem não tem CPF ou prefere não usá-lo. Não pedir CPF na pesquisa pública de profissionais. Não criar índice de pacientes consultável por outras clínicas.
- **Celular e WhatsApp.** Distinguir número informado, canal verificado, preferência de contato e meio de autenticação. CPF e telefone digitados juntos não dão acesso. Um código confirma controle daquele canal naquele momento. Número compartilhado, reciclado ou em revisão não pode vincular familiares nem servir sozinho para recuperar conta. Trocar o telefone da ficha na recepção não altera o contato da conta pessoal.
- **Entrada proposta.** Priorizar chave de acesso pessoal em aparelho compatível. Como alternativa, oferecer identificador do Caminos ou CPF previamente habilitado + senha pessoal, com verificação adicional para dispositivo novo e operações sensíveis. Possibilitar fator previamente cadastrado sem e-mail. Lembrar o dispositivo só por opção explícita em aparelho privado. Em dispositivo compartilhado, não memorizar sessão ou identificador. Disponibilizar saída visível e limpar os dados da sessão ao sair.
- **Mensagens.** Avaliar WhatsApp oficial como canal opcional de código e alternativas independentes, conforme acessibilidade e disponibilidade. Separar autenticação de lembretes e publicidade. Não enviar diagnóstico, profissional, nome de clínica que revele a especialidade, CPF, dados financeiros ou links de prontuário no aviso. Fora do portal, usar texto neutro. Não repassar segredo por atendimento humano. Falha de entrega permite escolher outra via autorizada.

### Esqueci a senha ou perdi o celular

| Situação | Procedimento proposto |
| --- | --- |
| Ainda há chave de acesso válida | Autenticar novamente com essa chave e permitir cadastrar nova senha. Conferir os canais de recuperação antes de concluir. |
| Esqueceu a senha e mantém o canal pessoal previamente verificado | Iniciar pelo identificador. Combinar código temporário no canal já cadastrado com prova independente previamente configurada, como código de recuperação de uso único guardado em papel. Oferecer atendimento assistido se a segunda prova não estiver disponível. |
| Esqueceu também o identificador e não dispõe de CPF, aparelho ou e-mail | Oferecer atendimento presencial reservado. Encaminhar a conferência supervisionada ao Caminos. Com a identidade comprovada conforme o procedimento aprovado, permitir que a própria pessoa recupere o identificador e defina nova credencial em ambiente privado, com alternativa de atendimento sem uso do portal. Sem prova suficiente, preservar a agenda local e não revelar a conta. |
| Quer trocar de número e ainda acessa a conta | Exigir nova autenticação por meio pessoal já cadastrado e independente do novo número, comprovar o novo canal, avisar o anterior quando seguro e retirar sua autorização para códigos futuros. Uma edição cadastral na clínica não realiza esta troca. |
| Perdeu o número, o telefone foi reciclado ou não há meios digitais disponíveis | Usar outro método pessoal já habilitado ou solicitar nova comprovação de identidade em processo supervisionado. A clínica pode orientar e registrar o pedido com a pessoa presente, sem receber a lista de vínculos dela. A decisão sobre a conta comum cabe à equipe autorizada do Caminos, com revisão independente e evidência mínima. A recepção não pode redefinir senha nem transferir a conta de todas as clínicas para um novo número. |
| Nunca ativou o portal | Confirmar a pessoa e renovar o convite local. Não iniciar troca de senha de conta de terceiro. |
| Não foi possível comprovar a identidade | Nenhum acesso adicional. Permitir continuar o atendimento local e informar como concluir a conferência sem expor dados de outras clínicas. |

Na ativação, oferecer meio independente de recuperação e explicar como guardá-lo, com opção física privada. Um código de recuperação é pessoal e descartável. Registrar uso, invalidar e permitir substituição. Recuperar a conta não aceita convites pendentes.

Usar resposta genérica para solicitações de recuperação. Limitar tentativas e reenvios. Após recuperação da conta pessoal, encerrar sessões anteriores dessa conta em todos os dispositivos, invalidar desafios pendentes e credenciais comprometidas, avisar pelos canais confiáveis disponíveis e exigir novo login. Preservar os vínculos válidos. A revogação de apenas uma clínica continua restrita àquela clínica.

## 5. Modelo proposto e permissões

Manter a [separação entre cargo, permissão, profissão, oferta e publicação](DIRETORIO_TECNICO.md). Os domínios abaixo são propostas fechadas para a expansão. Definir os contratos definitivos antes de implementar.

| Objeto | Escopo e regra de integridade |
| --- | --- |
| Titularidade e administração | Um titular por organização. Vários gestores podem receber permissões delimitadas por unidade e operação. Usar o papel de gestão já previsto, sem conceder Super Admin. Reservar transferência de titularidade, encerramento e controle da assinatura ao titular. Registrar concessão, alteração e revogação. |
| Equipe e profissional | Papéis cumulativos por vínculo e unidade. Atendimento exige atribuição profissional ativa e habilitação aplicável. Um gestor que também atende usa essa atribuição separadamente. Formação de uma secretária não cria agenda ou perfil público. Nenhum cargo administrativo libera prontuário. |
| Paciente local | Chave composta por organização e ID local. E-mail e celular opcionais e potencialmente compartilhados. Duplicidade suspeita leva a revisão local. O CPF, quando coletado, deve ser protegido, mascarado e corrigível por processo autorizado. Não utilizá-lo como chave primária. |
| Relação de atendimento | Uma ficha admite vários profissionais e serviços por unidade. Manter início, fim, responsável e estado `active`, `ended` ou `suspended`. Consulta referencia a relação da mesma organização. Verificar conflito de horário do paciente e dos recursos naquele estabelecimento. Encerrar uma relação preserva as demais e a autoria anterior. |
| Identidade do portal | Conta pessoal opcional com identificador interno estável. Credenciais e canais de recuperação próprios, separados dos dados de contato locais. A equipe interna usa sessão e permissões distintas, mesmo se a pessoa também for paciente. |
| Vínculo externo | Liga conta a organização e ficha, com tipo `self` ou `representative`, estado `active`, `suspended` ou `revoked`. No máximo um vínculo próprio ativo por ficha e um por par conta–organização. Conflito exige revisão. Representações adicionais exigem registros próprios. |
| Representação | Registrar representado, representante com conta própria, clínica, fundamento validado, escopos, validade, reavaliação e revogação. Separar agenda, financeiro e documentos expressamente liberados. Parentesco, pagamento, idade avançada ou celular compartilhado não concedem acesso. Rever a autorização quando a situação do dependente mudar. |
| Convite | Emissor autorizado, organização, ficha, finalidade, canal, versão do destino, criação, expiração e consumo. Canais propostos `in_person`, `email`, `whatsapp`. Estados `pending`, `accepted`, `declined`, `expired`, `replaced` e `revoked`. O aceite só ocorre após as conferências da seção 3. |

**Emissão e aceite.** O titular poderá delegar emissão à recepção por permissão específica, sem entregar acesso clínico ou financeiro. Cada clínica convida apenas para sua própria ficha. Proposta inicial de validade do convite de 24 h, com segredo de uso único. Os códigos transitórios do canal terão prazo curto separado, a validar. Armazenar somente verificador do segredo. Reenvio substitui o anterior. Mudança do destinatário ou perda de autorização invalida pendências. Revalidar também no momento da entrega e do aceite. Recusa ou expiração não cria vínculo. Em dois aceites simultâneos, consumir o convite e criar o vínculo na mesma transação, uma única vez. Repetir após perda de resposta não duplica conta, convite, autorização ou mensagem.

**Portais e dados.** O serviço do portal resolve os vínculos vigentes da pessoa autenticada. A clínica só pode conhecer a situação do próprio vínculo. A visão unificada fica restrita ao titular da conta para os próprios vínculos. Para representar outra pessoa, selecionar explicitamente o paciente e a clínica antes de exibir dados ou pagar. Nunca misturar os resumos de dois dependentes ou os de um dependente com os próprios. Conferir organização, pessoa, escopo e validade em cada leitura, gravação, pagamento, download e notificação. Exibir a identidade do estabelecimento, o responsável de cada consulta e o credor da fatura. Manter o recebimento direto na conta da organização. Não somar dívidas de credores distintos em um único pagamento.

**Atendimento e sigilo.** Operar com vários profissionais não dá acesso automático às evoluções uns dos outros. Autorizar por relação de atendimento, especialidade e finalidade. O portal só exibe os documentos liberados no escopo autorizado. O titular sem atividade clínica administra a organização sem figurar na pesquisa. Para a [busca pública](DIRETORIO_PROFISSIONAIS.md), verificar o prestador da oferta, sua habilitação e a opção individual de aparecer. Cadastro no portal não publica paciente nem profissional. Autorreserva, compartilhamento clínico e integração TISS continuam decisões separadas.

**Privacidade e operação.** Antes do piloto, definir responsável por cada operação, finalidade e base legal, retenção, procedimento de identidade e contestação, tratamento de dados de menores, contratos com fornecedores e suporte a pessoas sem acesso digital. Restringir buscas locais a pessoal autorizado. Registrar ator, organização, tipo de evento, referência interna, resultado e horário. Nunca registrar senha, código, link privado, CPF completo, telefone integral ou narrativa clínica em logs, métricas ou evidências. Prever auditoria para acesso concedido por engano, revogação e correção. A escolha de receber uma mensagem não autoriza outros usos dos dados.

## 6. Migração e validação futura

1. **Fundação.** Inventariar exigências de e-mail, senha do portal, atribuição automática ao titular e unicidade por organização. Incluir recorrência, seletores da agenda, criação de ficha, convites, recuperação, notificações, exportações, Meet e faturas. Preservar IDs e histórico. Ensaiar cópia, restauração e migração em ambiente isolado com massa sintética.
2. **Pessoas e equipe.** Converter o responsável atual em uma relação de atendimento com a mesma autoria. Preservar os papéis vigentes sem conceder novos poderes ou publicar ninguém automaticamente. Preparar a seleção de prestador sem depender do titular. Antes de tornar o portal opcional, remover a dependência de ativação das regras de reserva interna e preservar validações de identidade local, habilitação, disponibilidade e assinatura.
3. **Portal e recepção.** Liberar gradualmente por organização. Manter acessos antigos válidos durante a transição. Exigir comprovação e aceite de cada vínculo antes de apresentar clínicas juntas. Nunca importar senhas de uma organização para outra, juntar contas por coincidência ou converter um convite legado em autorização global. Manter a recuperação anterior isolada até a transição concluída.
4. **Reversão.** Desligar novas adesões e a visão agregada por organização. Preservar fichas sem e-mail, vínculos, agenda, adendos e financeiro. Manter atendimento local e acesso individual autorizado por versão compatível. Uma versão antiga que exija e-mail e um profissional por ficha não pode ser simplesmente reinstalada sobre os novos dados.

| Ensaio futuro com dados fictícios | Prova exigida |
| --- | --- |
| Paciente sem e-mail, telefone, CPF disponível ou interesse no portal | Agendamento presencial interno, retorno e confirmação em papel funcionam com os dados mínimos justificados. Nenhuma conta, mensagem ou cobrança digital surge por padrão. |
| Novo convite da Horizonte para quem já usa o Ipê | Antes do aceite, Horizonte não descobre o Ipê e Eva não vê a nova ficha. Após o aceite, apenas Eva vê os dois vínculos no próprio portal. Recusa, expiração e reenvio preservam a reserva. |
| Dois cliques, duas abas, destinatário corrigido ou vínculo suspenso | Dois aceites válidos concorrentes geram um vínculo. Com convite substituído, ficha divergente ou vínculo suspenso não há novo acesso. Avisos obsoletos ficam sem envio. |
| CPF informado incorretamente, número reciclado ou duas pessoas com o mesmo celular | Não revelar contas ou clínicas. Não unir fichas. Não entregar dados após apenas informar os números ou receber um código no canal compartilhado. |
| Perda da senha e depois do celular | Exercitar meio independente e revisão assistida. Mudança do contato local não transfere a conta comum. Após recuperação aprovada, sessões antigas deixam de funcionar. Verificar a alternativa com usuário sem familiaridade digital. |
| Titular sem atendimento, dois gestores, secretária com formação clínica | Administração delegada funciona no escopo. Ausência de agenda, prontuário e publicação por mero cargo. Revogar um gestor não altera o titular ou o outro gestor. |
| Uma paciente com dois profissionais na mesma unidade | Uma ficha, duas relações e agendas identificadas, histórico preservado e prontuários separados. Encerrar uma relação mantém a outra. |
| Representante e pagador distintos | Alternar entre dois dependentes e conferir nome, clínica e credor antes de pagar. Cada pessoa vê só o que foi autorizado. Expiração ou revogação tem efeito também em sessão aberta e avisos pendentes. O pagador não ganha acesso ao atendimento. |
| Migração das contas distintas com mesmo e-mail e retorno à versão compatível | Sem associação automática ou perda de histórico. Comparar quantidades, autoria, credores, saldos e acessos por organização antes e depois. |

**Pontos para decidir na expansão.** Validar com usuários o método preferido de entrada, a assistência à pessoa sem dispositivo próprio, o processo de comprovação para acesso remoto e recuperação, os canais e custos, prazos dos códigos e os critérios para representação. Essas decisões não condicionam o MVP. Homologar separadamente o transporte do canal e a jornada completa.

### Referências para revisão

- [LGPD, texto oficial](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm) — revisar em especial finalidade, necessidade, dados sensíveis, crianças e adolescentes e segurança nos arts. 5º, 6º, 11, 14 e 46.
- [NIST, recuperação de conta](https://pages.nist.gov/800-63-4-Implementation-Resources/account-recovery/index.html) — alternativas de recuperação, independência dos meios e nova comprovação de identidade. Referência de engenharia, sem declarar certificação.
- [Meta, modelos de autenticação do WhatsApp](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/authentication-templates/authentication-templates) — consultar os requisitos vigentes do canal antes de aprovar o provedor. Não há integração contratada ou autorizada por este plano.

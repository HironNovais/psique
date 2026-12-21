# Arquitetura proposta

**Estado.** Hipótese técnica para revisão. Nenhum componente implantado. Reutilizar padrões de projeto, sem dependência de um produto anterior ou de sua infraestrutura. Validar custo, equipe e enquadramento antes da escolha definitiva.

## Decisões iniciais

| Decisão proposta | Motivo e alternativa evitada | Quando rever |
| --- | --- | --- |
| A01 · Monólito modular em TypeScript, API Fastify e PostgreSQL | Reserva, auditoria e emissão de eventos podem usar a mesma transação. Serviços distribuídos aumentariam o custo de consistência | Necessidade medida de escala ou isolamento regulatório |
| A02 · React com Vite, entradas separadas para painel e portal | Duas experiências autenticadas com componentes compartilhados e respostas específicas | Medir pacote, acessibilidade e necessidade de aplicativo móvel |
| A03 · Uma organização por fronteira de dados, inclusive consultório solo | Permite evoluir para clínica e recepção sem migrar os primeiros clientes | Exigência de armazenamento dedicado ou residência |
| A04 · Caixa de saída transacional no PostgreSQL, executor de tarefas separado | Uma confirmação gera uma intenção durável. Evita exigir Redis para o MVP | Avaliar Redis e BullMQ mediante volume. Manter o banco como autoridade |
| A05 · Adaptadores de fornecedor com simuladores locais | Trocar mensageria, cobrança, armazenamento ou emissão fiscal sem alterar regras clínicas | Antes de contratar cada integração |
| A06 · Dados clínicos em módulo segregado futuro | Reduz coleta e perfis de risco no piloto administrativo | Revisão profissional, jurídica, de acesso e recuperação |

Estrutura sugerida quando houver autorização de implementação — aplicações de painel, portal, API e executor. Pacotes comuns de componentes visuais, contratos de entrada e saída e utilitários puros. Domínios no servidor definem regras. Controladores HTTP e filas chamam os mesmos casos de uso. Proibir acesso ao banco pelo cliente ou importação de código clínico no pacote do portal.

## Modelo de dados conceitual

| Módulo | Entidades | Integridade |
| --- | --- | --- |
| Identidade | Conta, sessão, fator, organização, vínculo, concessão, convite | Conta pode participar de várias organizações. Permissões têm escopo, validade e revogação |
| Diretório | Profissional, registro, estabelecimento, unidade, serviço, sala | Credencial e profissão separadas do papel administrativo |
| Pacientes | Paciente local, contato, vínculo profissional, acesso ao portal, representante, pagador | Identidade de login não é o registro assistencial. Nenhum cadastro global pesquisável por CPF |
| Agenda | Regra semanal, exceção, série, ocorrência, ocupação, pedido de mudança, evento de presença | Intervalos válidos e recursos exclusivos. Exceções não reescrevem o passado |
| Comunicação | Preferência, modelo versionado, intenção, tentativa e retorno | Uma chave por evento, versão, destinatário e canal |
| Financeiro | Título, movimento, alocação, crédito, reversão, fechamento | Livro de movimentos auditável. Preço e acordo congelados no evento |
| Fiscal | Perfil emissor, obrigação, documento, lote, referência, protocolo, evento | Escopo por emissor e ambiente. Dados do tomador distintos dos dados clínicos |
| SaaS | Plano versionado, assinatura, período, fatura da plataforma, direito de acesso | Financeiro da operadora não lê pagamentos assistenciais |
| Governança | Auditoria, chave de idempotência, caixa de saída, política, solicitação de titular | Registros mínimos, prazos e permissões próprias |
| Clínico futuro | Episódio, registro, adendo, documento, assinatura, custódia | Autor, categoria, vínculo, versões imutáveis e acesso verificado |

### Isolamento

- Tabelas de negócio usam organização obrigatória. Incluir o identificador da organização nas chaves estrangeiras compostas, unicidades, consultas, índices, tarefas e objetos. Verificar também vínculo do profissional e do paciente em cada leitura e escrita.
- Resolver identidade e organização no servidor a partir da sessão e vínculo vigentes. Aplicar contexto local à transação, com PostgreSQL RLS e papel de aplicação sem privilégios de proprietário ou bypass. Separar migrations. Ausência de contexto deve negar acesso. Testar reutilização de conexão pelo pool, processamento assíncrono e exportação.
- O portal resolve o paciente do vínculo ativo. Nunca confiar no identificador da URL como autorização. Projeções de resposta permitem campos explícitos. Contagem, busca, autocomplete e mensagens de erro respeitam o mesmo limite.
- Preferências visuais podem ser locais. Agenda, vínculos, permissões e caixa pertencem ao servidor. Não armazenar cópias assistenciais permanentes no navegador. Ao sair, invalidar sessão e limpar telas e caches privados.

## Comandos críticos

**Criar consulta.** Validar esquema, permissão, vínculo, serviço, modalidade, recursos e horários. Uma chave de idempotência é vinculada à organização, ator, operação e resumo normalizado do pedido. A mesma chave com carga divergente falha. Revalidar autorização mesmo em repetição. Gravar consulta, ocupações, resultado recuperável do comando, auditoria e intenção de notificação em uma transação. O sucesso aparece após confirmação do banco.

**Impedir colisão.** Reservar por recurso com intervalo semiaberto incluindo preparo e descanso. Duas consultas consecutivas podem encostar apenas se os intervalos efetivos permitirem. Usar garantia transacional no banco, por exemplo exclusão de sobreposição por recurso ativo e faixa de tempo. Remover retenções expiradas sob sincronização antes de reutilizar a vaga. Bloquear recursos em ordem estável. Uma consulta que falha em uma sala não deixa o profissional reservado. A consulta prévia de disponibilidade não garante vaga.

**Remarcar.** Pedido mantém ocorrência atual. Na aprovação, bloquear ocorrência e recursos, conferir revisão e política, validar destino, trocar ocupações e horário, aumentar revisão, fechar pedido e invalidar lembretes antigos. Falha desfaz tudo. Repetição não gera dois avisos. Preservar exceções da série.

**Receber.** Bloquear títulos em ordem estável e calcular saldos válidos. Registrar pagamento e alocações, iniciar obrigação fiscal elegível e emitir evento em uma transação. Sem chamada externa dentro da transação. Evento repetido não cria crédito. Guardar referência única por prestador, ambiente e provedor.

## Contratos HTTP candidatos

| Operação | Exemplo | Resposta e controle |
| --- | --- | --- |
| Contexto | `GET /v1/me` | Vínculos disponíveis e escopo mínimo |
| Cadastro | `POST /v1/patients` · `PATCH /v1/patients/{id}` | Identificador, revisão e conflitos de edição |
| Agenda | `GET /v1/availability` · `GET /v1/appointments` | Faixa limitada, paginação, fuso e projeção conforme papel |
| Reserva | `POST /v1/appointments` | Chave idempotente e horário efetivo |
| Alterações | `POST /v1/appointments/{id}/cancel` · `/attendance` | Revisão esperada, política, autor e motivo |
| Portal | `GET /v1/portal/me/appointments` · `POST /v1/portal/me/appointments/{id}/changes` | Vínculo resolvido no servidor. Resposta sem terceiros |
| Mudança | `POST /v1/changes/{id}/approve` · `/decline` | Preservar agendamento se a revisão estiver vencida |
| Caixa | `POST /v1/payments` · `POST /v1/payments/{id}/reversals` | Resultado idempotente e saldo atualizado |
| Integração futura | `POST /v1/integrations/{provider}/events` | Autenticidade verificada, deduplicação e resolução interna da organização |

Publicar esquemas versionados e exemplos sintéticos. Distinguir credencial inválida, ação negada, recurso não visível, conflito, erro de campo e indisponibilidade. Erros trazem código estável, campo quando aplicável e identificador de correlação sem dados sensíveis. Validar tamanho, formato, limites, valores ausentes e nulos no servidor.

## Operação proposta

Ambiente local reproduzível, dependências travadas, banco descartável, migrações versionadas e caixa de e-mail local. Contêineres para execução reproduzível quando úteis. CI verifica contratos, tipos, lint, testes, migrações, build e jornadas críticas. Não ativar deploy por push nesta fase.

Em produção, separar segredos e redes por ambiente. Avaliar armazenamento privado compatível com S3 para documentos, sem acesso público. Monitorar latência, falhas por operação, conflitos, filas atrasadas, retornos pendentes, espaço e idade do último backup verificado. Usar apenas identificadores opacos e agregados. Para cada tarefa, definir limite de tentativas, atraso crescente, fila de revisão e conciliação. Mudança de esquema aditiva primeiro, leitura compatível e remoção posterior somente após prova de recuperação. Ver [aceite operacional](ACEITE.md).

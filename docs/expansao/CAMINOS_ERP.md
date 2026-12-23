# Caminos ERP — visão, arquitetura de referência e roteiro pós-MVP

**Delimitação de 23/12/2026.** Apenas o [prontuário psicológico individual](../PRONTUARIO_PSICOLOGICO.md) foi antecipado para o MVP por decisão específica. O módulo clínico amplo, as demais profissões e o compartilhamento de prontuários descritos aqui continuam bloqueados.

**21/12/2026 · Revisão da proposta Gemini v2.0 · PLANEJAMENTO FUTURO — EXECUÇÃO BLOQUEADA.**

> Esta especificação é de evolução do produto, não uma ordem de implementação, uma fila de execução ou uma declaração de entrega. O único escopo executável do Coruja/Codex continua sendo o [MVP Psique](../MVP.md) e as [decisões já autorizadas](../context/OWNER_SETUP.md). Não iniciar a expansão, criar branch, migração, tarefa executável, refatoração ERP, contratação ou integração externa agora.

## 1. Fonte, avaliação e precedência

Referência analisada: PDF fornecido por Hiron, **Caminos ERP — Documento Mestre de Arquitetura, Especificação Funcional e Checklist Codex (v2.0).pdf**, 13 páginas (21/12/2026). Esta síntese crítica em Markdown registra o conteúdo aproveitável e as correções necessárias; não presume que o PDF seja uma especificação final aprovada. O PDF do MVP, o checklist e as decisões do proprietário continuam normativos para o MVP.

| Seção da proposta | Avaliação e encaminhamento |
| --- | --- |
| p. 1–3 e 11: marca, quatro ambientes, matriz de segmentos e nove fases | Direção alinhada; adotar como visão futura com os limites deste documento. |
| p. 3–4: entidades | Evoluiu para PF/PJ, papel e relacionamento, mas os dois diagramas se contradizem: identidade não deve pertencer à organização diretamente, nem cadastros ser compartilhados implicitamente entre empresas. Detalhar vínculos e escopos. |
| p. 3–10: seções legadas do Psique | O PDF incorpora parte da versão anterior, com duas nomenclaturas de branch, dois roadmaps, catálogos e checklists repetidos. Não reproduzir as duplicidades como entregas. A sequência abaixo é a referência de planejamento. |
| p. 5–6: permissões, estados, TISS e financeiro | Bons princípios; matrizes e transições são insuficientes para codificar sem análise adicional. Não assumir integrações, obrigações legais ou APIs com base em nomes de fornecedores. |
| p. 7, 10–11: catálogo | Continuação de agrupamentos de telas, não inventário de campos, rotas, operações, erros, permissões e testes. |
| p. 8–10 e 12–13: tarefas | Macrotarefas repetidas (13 no bloco legado; 12 agrupamentos no novo bloco, incluindo dois IDs no grupo final). Usar para decomposição posterior, não copiar para a fila atual; nenhuma tarefa ERP está autorizada ou concluída. |
| Entregáveis ausentes | Não há protótipos/wireframes efetivos, diagramas completos, pesquisa comparativa de mercado, referências oficiais verificáveis, especificação detalhada das APIs e contratos, fluxogramas dos cenários críticos, matriz de rastreabilidade ou roteiro granular de testes/rollback. A palavra "completo" no título não certifica completude. |

A v2.0 é uma boa referência estratégica, ainda não o documento mestre executável. As decisões e os detalhes do MVP não serão substituídos por resumos do Gemini. Referências já pesquisadas e condições externas estão em [TISS](../FASE_2_TISS.md), [Financeiro](../FINANCEIRO_FISCAL.md), [Privacidade](../PRIVACIDADE.md) e no OWNER_SETUP; revalidar fontes oficiais na etapa pertinente.

## 2. Identidade, produto e liberação

- **Caminos ERP** é a identidade planejada para a evolução multissegmento do Psique, com saúde como primeiro segmento de expansão. Manter o nome atual no código, repositório `HironNovais/psique`, domínio, configuração e interfaces do MVP. A mudança efetiva de marca e domínios é decisão da expansão. Caminos Agenda é uma possibilidade de nome para a oferta simplificada; Caminos Sites é um projeto independente. Não migrar/acoplar repositórios, contas, bancos ou infraestrutura por mera identidade de marca.
- O MVP permanece a solução simples de agenda, pacientes, portal, comunicações e recebimentos particulares. Não obrigar os profissionais autônomos a usar módulos clínicos ou administrativos pesados. A solução deve continuar disponível após o ERP.
- **Gatilho de transição:** tão logo o proprietário confirme a conclusão do MVP e libere a próxima etapa (aceite do checklist, homologação/credenciais avaliadas pelo proprietário), iniciar a expansão em branch separada. Não aguardar quantidade mínima de clientes, feedback comercial obrigatório ou lançamento em produção como condição adicional; a demanda real orienta prioridades e escolha de integrações, não bloqueia o início da fundação. Até essa confirmação expressa, Coruja continua exclusivamente no MVP, inclusive se todos os testes locais passarem. Não interpretar a revisão do PDF como liberação.
- Branch planejada: `expansao/caminos-erp` (não criar agora). `main` continua estável como base comercial; as novas funcionalidades ERP ficam isoladas até aprovação e homologação explícitas do proprietário. Levar correções da main à expansão com revisão, sem merge inverso automático. Usar staging, banco de teste isolado, fakes/sandboxes autorizados, dados sintéticos, feature flags, migrações expand/backfill/contract compatíveis, backups, rollback, regressão e compatibilidade dos IDs. Não usar credenciais reais em Git; branch não é ambiente de produção. Feature branches adicionais somente se política futura aprovada. A regra vigente de branch única na main não é alterada agora.
- Quando a expansão for formalmente liberada, atualizar AGENTS, DOT, Retomada e política de integração antes da primeira alteração de código; registrar a versão estável de base e autorização, decompor a primeira fase e revisar as dependências. A autorização de uma fase não confere aceite das demais nem autoriza deploy, serviços reais, gastos ou homologação automática.

## 3. Arquitetura modular e segmentos

Preservar Node.js/Fastify/TypeScript/React/PostgreSQL/Docker Compose. Monólito modular com interfaces de integração desacopladas; não introduzir microsserviços, Redis ou outro serviço sem necessidade concreta. Núcleo de organizações, pessoas, identidades, vínculos, permissões, serviços/recursos, auditoria, configurações, assinatura e comunicação separado de domínios administrativos e verticais. Licenciamento comercial, feature flag de liberação e autorização de usuário são controles distintos. Desabilitar novos usos sem apagar históricos nem impedir operações essenciais, pagamentos pendentes, direitos de consulta/exportação ou atendimentos existentes; definir permissões de leitura/continuidade por estado do módulo.

| Segmento | Núcleo reutilizável | Especializações candidatas |
| --- | --- | --- |
| Psicologia e autônomos | Pessoas, agenda, portal, cobranças, notificações | Registro conforme profissão. Psicologia requer CRP. |
| Clínicas médicas/multidisciplinares | Equipes, unidades, recursos, recepção, financeiro | Prontuários específicos, convênios, TISS, insumos. |
| Odontologia, nutrição, fisioterapia | Agenda, serviços, pacotes, financeiro, estoque | Documentação conforme profissão, procedimentos e sessões. |
| Estética, salões e barbearias | Agenda, comissões, serviços, caixa, estoque | Pacotes, consumo, venda presencial. |
| Veterinária | Pessoas/tutores, agenda, serviços, financeiro | Animal como entidade própria vinculada ao tutor, registro veterinário. |
| Assistências técnicas/oficinas | Pessoas, serviços, compras, estoque, financeiro | Ativo/equipamento/veículo, ordens de serviço e histórico técnico. |

Não tornar campos de saúde, CRP, TUSS ou prontuário obrigatórios no núcleo. Cada novo segmento exige descoberta de operação, validação de requisitos e definição de escopo antes de desenvolver.

**Diretriz de 22/12/2026:** separar segmento, cargo/função/permissões, profissão/ocupação, especialidade ou área de atuação e serviço ofertado. Catálogo curado por atividade, com requisitos de registro/qualificação quando aplicáveis e vínculos explícitos de prestador por unidade. Titular pode não ser prestador; secretaria com formação clínica não é profissional ofertante apenas por ter diploma. Vitrine pública exige opt-in individual (desligado por padrão), vínculo/serviço ativo, verificações e elegibilidade da organização. Filtrar somente ofertas efetivamente publicáveis de prestadores; outras verticais podem reutilizar o núcleo e optar por diretório próprio, sem exposição automática. Ver [modelagem e regras do diretório](DIRETORIO_PROFISSIONAIS.md#5-segmento-cargo-profissão-especialidade-serviço-e-publicação).

Ver [especificação de engenharia do diretório](DIRETORIO_TECNICO.md) e [dicionário de campos](DIRETORIO_CONTRATO.json) antes de definir vínculos e ofertas. O site institucional inclui uma superfície pública de descoberta, independente do acesso de colaboradores ao ERP.

## 4. Superfícies e responsabilidades

| Superfície | Acesso | Jornadas futuras a especificar |
| --- | --- | --- |
| Site institucional | Público | Apresentação, demonstração, segmentos, planos, cadastro automático de empresa, suporte, termos. |
| Diretório público (proposta pós-MVP) | Visitantes, sem acesso ao ERP ou portal privado | [Descoberta de profissionais](DIRETORIO_PROFISSIONAIS.md), perfis autorizados, busca por região/atividade/especialidade/modalidade/convênios, pedido de contato direcionado; agendamento autônomo em incremento posterior. |
| Super Admin Caminos | Equipe interna autorizada | Clientes SaaS, planos, assinatura, reajustes, flags, indicadores, monitoramento e suporte auditável. Não concede acesso clínico/empresarial genérico. |
| ERP do estabelecimento | Somente proprietários, gestores, funcionários, profissionais e colaboradores com vínculo autorizado | Operação administrativa, agenda, recepção, recursos, financeiro e módulos habilitados, com escopo por unidade e operação. |
| Portal externo | Público na parte institucional; autenticado para clientes/pacientes/responsáveis | Marca própria (slug inicialmente; domínio futuro sujeito a decisão), agenda, histórico, documentos liberados, pagamentos/segunda via, notificações, Meet, dependentes, solicitações. |

Distinguir contratante da assinatura, cliente atendido, paciente, responsável legal e pagador. Um funcionário-paciente alterna contextos explícitos: credencial e sessão não transferem privilégios do ERP para o portal. Não alterar as regras de convite e cadastro do paciente MVP. Futuro autorregistro externo só se especificado/autorizado. Inadimplência SaaS não bloqueia indiscriminadamente portal, pagamentos pendentes, assistência existente ou consulta/exportação permitida. Preservar integralmente regras de trial, preço único, carência, reajuste e Asaas independente do OWNER_SETUP.

## 5. Dados, multiempresa, segurança e permissões (modelo conceitual)

- Identidade humana autenticável opcional para cadastro de pessoa. Acesso a um tenant por vínculo/membership explicitamente ativo, com papéis de acesso atribuídos, escopo de unidades, expiração/revogação, convite e auditoria. Uma identidade pode ter vínculos independentes em empresas distintas. Pessoa PF/PJ é cadastro de negócio escopado à organização; PJ representada por PF autorizada, nunca login genérico. Contrato SaaS vinculado à organização/contratante e não à profissão.
- Papéis de negócio (cliente, paciente, profissional, funcionário, fornecedor, proprietário, responsável legal/financeiro, beneficiário etc.) não são permissões. Evitar cadastro obrigatório de conta para pacientes. Separar relações assistenciais profissional-paciente, responsabilidade financeira, responsabilidade legal, representação e autorização de acesso, cada qual com validade, evidência e revogação. Um pagador não herda direito clínico.
- Distinguir tenant/organização, entidade jurídica, unidade operacional, recursos e hierarquia societária. A hierarquia matriz/filial não autoriza visualização automática; explicitar dados compartilhados, regras de unidade e relatórios consolidados. Preservar IDs, referências de cobranças, convites, agenda, auditoria e exportabilidade na migração. Deduplicar apenas dentro do tenant, normalizar identificadores, revisão de colisões e fusões auditáveis; não sobrescrever pacientes por contatos. Não unificar empresas independentes por CPF/e-mail/telefone.
- Modelo a validar antes da implementação: Identity -> Membership (N) -> Organization; Organization -> Person/LegalEntity/Unit (1:N); Person <-> Identity opcional, mediado por vínculo autorizado; Person -> PersonRole/Relationships (N); Membership -> RoleAssignment -> Permission (escopo); Unit -> Resource; Appointment -> reservas por recurso; ClinicalRecord ligado ao paciente, atendimento e relação assistencial. Elaborar cardinalidades reais, chaves, índices, referências compostas por tenant e testes de regressão. Não converter esse desenho conceitual em schema sem ADR e revisão da base legada.
- RBAC com regras contextuais ABAC quando necessárias. Permissões explícitas por operação, unidade, registro/campo e vínculo; deny por padrão no backend, inclusive exportações, filas, APIs e arquivos. Separar recepção, financeiro, caixa, profissional assistencial, faturista, estoque, contador/auditor e suporte, sem proprietário automaticamente acessar prontuário. Definir matriz de leitura/criação/edição/inativação/exportação/estorno/aprovação/auditoria; segregação de funções e perfis personalizáveis. MFA, sessões revogáveis, auditoria, mínimo privilégio. Acesso excepcional de suporte com autorização específica aplicável, motivo/chamado, escopo mínimo, expiração, revogação, log e revisão; ciência do proprietário não é autorização genérica para prontuários.
- Validar LGPD, retenção, consentimentos/bases aplicáveis, sigilo e regras profissionais/fiscais com fontes oficiais e especialistas antes de tratar dados reais; backups/restauração, segregação de ambientes, logs sem segredos, direitos do titular conforme regras aplicáveis, resposta a incidentes. Não presumir que o PDF confirma requisitos legais.

## 6. Operação, módulos e integrações — catálogo de descoberta

| Domínio | Escopo a detalhar na fase correspondente |
| --- | --- |
| Cadastros e equipes | Pessoas, empresas, unidades, recursos, profissionais, especialidades, serviços, produtos, fornecedores, bancos, centro de custo, tabelas de preço, escalas, vínculos, comissão e desligamento. Folha de pagamento não é requisito inicial. |
| Agenda e serviços | Janelas/exceções, bloqueios, pacotes, lista de espera, simultaneidade profissional+sala+equipamento e capacidade, transações PostgreSQL, conflitos e idempotência; nenhuma reserva parcial silenciosa. Serviços e preços por unidade/modalidade/convênio quando aplicável. Preservar links Meet manuais e agendas existentes. |
| Recepção | Identificação, chegada/check-in único, elegibilidade/autorização, cobrança, fila e prioridade, chamada, check-out, retorno; TV sem informação sensível. Separar agendamento, presença, atendimento, autorização, pagamento, faturamento; transições por ator/guarda/evento, não apenas setas. |
| Financeiro | Títulos AP/AR separados de tentativas de cobrança e liquidação, parcelamento, juros/descontos, caixa por unidade e operador, sangria/suprimento, conciliação, reemissão, pagamentos parciais, duplicados, disputa, estorno, créditos autorizados, despesas, centro de custo, projeções, repasses internos e relatórios. Distinguir confirmação e liquidação, vencimento e quitação, cancelamento e reembolso. Fluxos A–D independentes, sem custódia/split. |
| Clínica | Prontuários e registros por profissão, anamnese/evolução/documentos/anexos, autoria, versões, adendos, controle de divulgação e acesso assistencial. Definir requisitos de assinatura, retenção, documentos e exportação por profissão com validação oficial; não automatizar diagnóstico. |
| Convênios | [Estudo TISS](../FASE_2_TISS.md) multioperadora é a base de pesquisa preexistente. Separar guia/lote, protocolo, autorização parcial/negada/expirada, demonstrativo, glosa parcial/total, recurso, aceitação, liquidação parcial/total. Adaptadores por parceiro e versão; a trilha normal sem glosa também precisa existir. |
| POS/TEF | Lançamento presencial manual auditado, sem equipamento obrigatório. Investigar API/SDK/adquirente, modalidade, dispositivo, operação web, credenciamento, homologação, eventos, falha, contingência, conciliação e custo. Não armazenar cartão completo nem presumir compatibilidade dos fornecedores citados no PDF. |
| Biometria | Priorizar validação oficial de cada operadora, quando requerida; mapear equipamento/instalação, responsabilidade, alternativas e contingência. Não armazenar biometria própria por padrão nem prometer fornecer hardware. |
| Estoque e compras | Lotes/validade, serial quando necessário, entradas/saídas, inventário, transferência, perdas, consumo por serviço/OS e compras conectadas a AP. |
| Fiscal | Documentos por entidade jurídica/atividade/localidade, emissão/cancelamento/substituição, exportação e integrações. Confirmar modalidades, requisitos e fornecedor com fontes oficiais e contador. |
| Comunicação | Zoho conforme MVP, outbox/fila, templates, deduplicação, retry, auditoria, preferências e notificações. WhatsApp oficial/SMS são opções futuras, não contratação autorizada. |
| Relatórios | Financeiro, gerencial, caixa, ocupação, no-show, produção, convênios, glosas, estoque e compras; fórmula, fonte, período, filtros, escopo, exportação e testes. |

**Fluxos financeiros:** A organização paga assinatura à plataforma; B paciente/cliente paga diretamente ao estabelecimento via sua conta independente (ou meio manual autorizado); C operadora paga prestador credenciado; D clínica paga profissionais/fornecedores internamente. Não custodiar dinheiro de terceiros. O modelo aprovado A/B do MVP não muda por este estudo. O núcleo ERP de títulos/cobranças/liquidações deve preservar a dívida e histórico quando uma cobrança é substituída; não postergar correções equivalentes já exigidas no MVP para a expansão.

## 7. Roteiro pós-MVP (ordem orientadora; todas as fases futuras bloqueadas)

| Fase | Escopo de planejamento | Condição de passagem a especificar |
| --- | --- | --- |
| 0 — MVP vigente | 21 itens, ampliações autorizadas, testes e homologação | Hiron confirma conclusão/aceite; checklist e evidências preservados. |
| 1 — Fundação | Plano de migração, branch de expansão, staging, flags/licenciamento, regressão | Revisão da base, isolamento, migração reversível e paridade do agendador. |
| 2 — Pessoas/equipes/unidades | Cadastros, vínculos, permissões, recursos; taxonomia segmento/profissão/especialidade/serviço e atribuição de prestador separada de cargo | Provas de isolamento, preservação de IDs, acessos revogáveis, compatibilidade de especialidades e nenhum privilégio adquirido por qualificação declarada. |
| 3 — Portal/recepção | Marca própria, usuários externos, check-in/fila, agenda multirrecurso; [diretório público e captação por profissional](DIRETORIO_PROFISSIONAIS.md) como proposta independente de TISS, depois autoagendamento se aprovado | Jornadas, isolamento, publicação, concorrência, exceções e regressão de portal existentes. |
| 4 — Financeiro | Título/cobrança/baixa, AP/AR, caixa, conciliação, repasses, registro presencial manual | Regras e conciliação verificadas; invariantes A–D e sem custódia. |
| 5 — Clínico | Registros por especialidade, documentos e assinatura conforme exigências verificadas | Validação profissional/legal, acesso e auditoria. |
| 6 — Convênios/TISS/POS | Integrações reais somente por parceiro autorizado; elegibilidade, guias/glosas e biometria oficial | Matriz por parceiro, homologação, contingência e reconciliação. |
| 7 — Administrativo | Estoque, compras, fiscal, relatórios e comunicações adicionais | Regras por atividade, testes operacionais e integrações validadas. |
| 8 — Novos segmentos | Verticais (vet, estética, oficinas etc.) conforme pesquisa/mercado | Núcleo estável, escopo de cada vertical e aceite específicos. |

Ordem sujeita a revisão de dependências na expansão; tarefas independentes de integração podem ser desenvolvidas com fakes quando autorizadas. Selecionar operadoras e adquirentes por viabilidade/demanda; não bloquear a fundação aguardando estas escolhas. Cada gate de promoção à main exige aprovação explícita; não assumir que uma fase é comercialmente liberada.

## 8. Entregáveis obrigatórios a completar antes de executar cada fase

1. Especificação funcional por módulo e jornada, com catálogo de telas por rota e operação: campos/tipos/obrigatoriedade/defaults/validações, filtros, ações, modais, erros, permissões, auditoria, loading/vazio, responsividade, critérios de aceite e testes. Exemplos: separar lista/detalhe de títulos, baixa/estorno, fechamento e conciliação, check-in/fila/chamada/saída, portal público e área autenticada por papéis. Sem prometer tela não definida. Construir protótipos/wireframes desktop/mobile e design system distintos para cada superfície, com comparação de usabilidade; aprovação de design na homologação. Não copiar interfaces proprietárias.
2. Fluxos com exceções verificáveis: autocadastro/trial e atraso/reajuste; inclusão/desligamento; consultas particulares/convênios, conflito de recursos, remarcação com cobrança, cancelamento/estorno, check-in/fila e retorno, Meet, autorização negada e operadora fora, pagamento presencial/duplicado, lote sem glosa e recurso com glosa parcial, repasse, compra/transferência, revogação, migração e módulo desativado com histórico. Registrar atores, guardas, pré-condições, transições, efeito financeiro, erros, recuperação e auditoria.
3. Modelagem/ADRs, contratos API por operação, restrições e índices, transações, fila/outbox/retry, autorização, isolamento, observabilidade, migração e rollback. Cache não é fonte definitiva para reserva, financeiro ou clínica.
4. Pesquisa oficial e matriz por integração: operação, campos e exemplos sintéticos, endpoint/schema/versão, quem credencia/contrata, credenciais do prestador/ERP, permissões, sandbox, equipamento/SDK, homologação, limites/custos, contingência, responsabilidades e fontes com data. Separar confirmado, hipótese e pendência. Pesquisa de mercado por segmento e diferenciação sem copiar designs. Não declarar validação externa sem evidência.
5. Decompor macrotarefas do PDF em especificações pequenas por tela/ação. Exemplo: REC-001 abrange check-in, fila, chamada, saída, TV e isolamento — cada operação deve possuir pré-condições, regras, modelo/back/frontend, auditoria, testes positivos/negativos/concorrência e critérios de aceite. FND/PES/ORG/SEG/AGD/POR/SAAS/FIN/CLI/TIS/EST/FIS são referências de domínio, **não IDs de tarefas liberadas**. SAAS/POR/AGD/FIN que já existam no MVP são base e não justificam reimplementação nem transferência de pendências.
6. Matriz de rastreabilidade requisito -> tela -> entidade/API -> permissão -> tarefa -> teste -> aceite -> fase; testes unitários, integração, E2E, isolamento, concorrência, regressão, segurança, desempenho, restauração e homologação por perfil. Registro de decisões e riscos com dependências, impactos, mitigação, responsável e evidências. Não confundir planejamento, implementado, testado localmente, dependente de parceiro e homologado.

## 9. Decisões e pendências

**Definido:** Caminos ERP como marca futura; agenda simplificada permanece; saúde primeiro e núcleo multissegmento; quatro ambientes; separação dos recebimentos; expansão isolada após conclusão confirmada do MVP, sem meta de clientes; nenhuma execução ERP neste ciclo.

**Antes de cada fase:** aprovar seu escopo detalhado, arquitetura e migração; escolher mecanismos de autorização, modelo e contratos, revisar fontes legais quando aplicáveis. Nome de domínio/slug, preço de add-ons, planos adicionais e nichos seguintes podem aguardar; não bloquear o MVP nem fundação por decisões adiáveis. Provedor definitivo de POS/fiscal/TISS, requisitos clínicos e credenciais reais devem estar validados antes das funcionalidades correspondentes, conforme condições do proprietário.

**Agora:** continuar o [checklist do MVP](../MVP.md) somente; versão 2.0 não altera caixas, prioridades ou autorização de execução. Este arquivo não é checklist ativo.

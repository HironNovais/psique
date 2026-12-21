# Privacidade, segurança e ciclo de vida

[Referências brasileiras](FONTES.md#dados-e-segurança). Base de trabalho para revisão jurídica e técnica. Mesmo sem prontuário, a combinação entre uma pessoa e uma agenda de saúde mental pode revelar informação sensível. Proteger esse vínculo desde a primeira implementação.

## Antes de receber dados reais

1. Inventariar coleta, finalidade, necessidade, compartilhamento, origem, base legal, categorias de titulares, agentes, prazo, país de tratamento e descarte. Examinar os arts. 7º e 11 da LGPD conforme o dado e a finalidade. Não presumir que execução de contrato ou um aceite genérico resolve dados de saúde.
2. Validar em cada fluxo se clínica ou profissional decide o tratamento e em que condições o Psique atua como operador. Para contas, segurança e faturamento próprios, avaliar o papel autônomo da plataforma. Formalizar instruções, subprocessadores, transferências internacionais, assistência aos direitos e resposta a incidentes.
3. Aprovar aviso de privacidade acessível, termos, contrato de tratamento, canal responsável, revisão de riscos e relatório de impacto quando aplicável. Registrar versão, idioma, finalidade e ação. Separar ciência contratual, consentimento clínico e preferências de mensagens.
4. Projetar privilégios por organização, função, vínculo ao paciente, ação e tipo de dado. Revisar periodicamente equipe, prestadores temporários e contas de suporte. Desligamento revoga sessões e tarefas pendentes. Proibir usuários compartilhados e acesso universal de gestor.
5. Validar responsáveis, melhor interesse, guarda, autorização e autonomia progressiva antes de atender menores. Uma simples caixa de seleção não resolve representação legal. Escopo inicial proposto para adultos sem representação.
6. Homologar restauração, exportação, revogação, contingência, supervisão de alertas e resposta a incidente com dados fictícios. Nenhum ambiente de desenvolvimento recebe cópia da produção.

## Matriz mínima a completar

| Tratamento | Mínimo proposto | Destino e saída |
| --- | --- | --- |
| Identificação e acesso | Contato verificado, vínculo, credencial protegida e eventos de segurança | Expirar desafios, revogar acessos e separar prova de auditoria |
| Agenda | Referências internas, instante, modalidade, situação | Preservar histórico conforme finalidade. Retirar de buscas operacionais após arquivamento |
| Comunicações | Canal autorizado e conteúdo neutro | Fornecedor aprovado recebe só o necessário. Eliminar carga temporária após prazo definido |
| Fiscal | Identificação legal exigida do contribuinte e das partes, datas e valores | Exposição apenas a destinatários habilitados. Prazos tributários validados pelo contador |
| Registro assistencial futuro | Dados específicos da profissão e autoria | Custódia, acesso, correção, retenção e descarte da [trilha clínica](CLINICA.md) |
| Suporte e análise | Identificador técnico, versão, erro classificado | Sem nome, texto de atendimento, CPF, imagem, gravação de tela ou reprodução de sessão |

## Controles técnicos propostos

- Autenticação por biblioteca mantida, verificação de endereço, limitação de tentativas, sessões seguras, expiração, rotação, encerramento remoto e MFA para equipe com acesso sensível. Reautenticar na troca de contato, exportação e alteração de privilégios. Recuperação não revela se uma pessoa tem cadastro.
- Negar por padrão na API. Validar relacionamentos no banco e em cada tarefa assíncrona. Sem redirecionamento que exponha vínculos. A sessão do paciente não reutiliza permissões do operador. Testar acesso com conta revogada, outro profissional e outra organização.
- HTTPS, segredos em cofre, rotação e separação de ambientes. Criptografia em repouso em banco, objetos e cópias. Proteger chaves separadamente. Conteúdo sensível não fica em localStorage, cache compartilhado, URL, rastreador, log de exceção ou metadados de arquivo. Impedir cache de respostas privadas.
- Uploads futuros com limites, lista de tipos permitidos, inspeção de conteúdo, quarentena e verificação antes de liberar. Chaves opacas, arquivos privados, acesso autenticado e temporário, autorização no download. Revogar novas emissões de links ao perder acesso e definir validade curta.
- Auditoria de leitura sensível, exportação, alteração, acesso excepcional e concessão. Guardar ator, organização, categoria, ID opaco, instante, finalidade e resultado. Sem corpo recebido ou segredo. Limitar leitura, proteger contra alteração e revisar eventos incomuns.
- Dados de saúde não alimentam anúncios, treinamento de IA ou ferramentas de análise de terceiros. Evitar pixels de marketing e gravação de sessões. Avisos externos não mencionam especialidade, dívida, tratamento ou endereço de sala.

## Direitos, desligamento e incidentes

**Solicitação.** Protocolo, verificação proporcional de identidade, representação, escopo, controlador responsável, prazo aplicável, resposta e prova de entrega. Prever confirmação, acesso, correção, portabilidade quando cabível, informação de compartilhamento e demais direitos. Exportação é privada, revisada quanto a terceiros e com expiração. Exclusão exige avaliar obrigação de guarda e bloqueios legais. Explicar retenção, restringir uso e registrar decisão fundamentada.

**Encerramento.** Revogar acessos operacionais, organizar custódia e exportação protegida, impedir novas cobranças indevidas e preservar obrigações. Definir destino de anexos, cópias e subprocessadores. Depois de restaurar backup, reaplicar revogações e exclusões legalmente concluídas antes de abrir acesso.

**Incidente.** Registrar conhecimento, conter, preservar evidências restritas, acionar segurança e informar o controlador sem demora injustificada. Avaliar dados afetados, escala, risco ou dano relevante e impacto em titulares. Planejar comunicação pelo controlador à ANPD e aos titulares nos casos obrigatórios. A regra geral consultada prevê três dias úteis, com exceções e prazos específicos a verificar. Registrar inclusive os casos sem comunicação por pelo menos cinco anos conforme o regulamento aplicável. Simular incidente e documentar decisões e correções.

**Bloqueios.** Vazamento entre contas, exposição de segredo, exportação indevida, perda de dados ou impossibilidade de restaurar interrompem o piloto. Conter o fluxo atingido e exigir evidência da correção antes da retomada.

# Atendimento por mais de um profissional

## Como usar

1. Em **Pacientes**, o titular seleciona o profissional responsável e abre **Equipe de atendimento** na linha do paciente.
2. Escolhe **Incluir**, confere a identidade do profissional e confirma. A ficha passa a aparecer também na lista desse profissional, marcada como **Atendimento compartilhado**. Não é preciso duplicar o cadastro nem enviar outro convite.
3. Na **Agenda**, o profissional ou a coordenação escolhe o paciente e um horário disponível. A clínica pode reservar antes da ativação do portal. O convite para o paciente acessar o portal é uma ação separada.
4. Para encerrar o atendimento adicional, o titular abre o mesmo painel e escolhe **Remover**. Antes da remoção, confira as consultas ainda marcadas como agendadas, inclusive as passadas, e registre quais foram realizadas ou canceladas. O responsável principal permanece na ficha.

Antes de desativar uma pessoa em **Equipe**, regularize a agenda quando possível. Com o acesso profissional inativo, a agenda fica disponível só para leitura. A revogação urgente do acesso à organização continua independente da retirada em uma ficha.

## Quem vê o quê

| Pessoa | Acesso |
| --- | --- |
| Paciente | Usa a conta pessoal para consultar os atendimentos e as cobranças das clínicas cujo acesso confirmou. A equipe da clínica não precisa conhecer a senha. |
| Titular da clínica | Administra a equipe de cada ficha, a agenda e as cobranças. A função administrativa não concede acesso ao prontuário de outro profissional. |
| Profissional adicional | Vê os dados básicos para identificar o paciente e agenda suas próprias consultas. Não pode alterar o cadastro principal, enviar convites, acessar o financeiro ou exportar a ficha principal. |
| Profissional de psicologia habilitado | Pode registrar e consultar o próprio prontuário para a ficha atribuída a ele. Cada consulta mantém a autoria individual. |
| Secretaria e gestão | Podem trabalhar na agenda com as permissões existentes. Não podem alterar a equipe de atendimento nem acessar o prontuário. |

## Regras que protegem o histórico

- Cada clínica mantém sua própria ficha. O acesso à conta do portal não autoriza o compartilhamento de dados entre clínicas.
- A [migração 0016](../server/migrations/0016_care_team.sql) registra a equipe em `patient_professionals`, com organização, paciente, profissional e revisão. Cadastros anteriores e novos recebem a atribuição do responsável principal. O servidor rejeita uma alteração baseada em revisão desatualizada.
- O titular pode escolher profissionais ativos da própria clínica que estejam aptos a receber pacientes. O encerramento da atribuição preserva as sessões e cobranças anteriores. O profissional removido perde o acesso à ficha e ao prontuário e não pode registrar novas consultas para o paciente.
- A prévia de horários, a reserva e a restrição de sobreposição no PostgreSQL consideram a ficha dentro da clínica. Uma consulta simultânea em outra agenda da mesma clínica bloqueia o horário sem revelar quem atende o paciente.
- O valor sugerido para o responsável principal vem da ficha ou da disponibilidade. Para o profissional adicional, vale o preço da sua disponibilidade. A cobrança permanece associada à consulta e ao profissional que a realizou.
- Lembretes e avisos do extrato dependem de portal ativo. O sistema verifica o destinatário novamente antes de enviar. Uma alteração de e-mail exige nova ativação para receber avisos.

## Como conferir com dados fictícios

Os testes em [care.test.ts](../tests/care.test.ts) exercitam a atribuição, a agenda, a concorrência por horários, os preços, as mensagens e a revogação. [clinical-record.test.ts](../tests/clinical-record.test.ts) verifica o isolamento das evoluções na mesma ficha e a migração dos dados anteriores. [browser.test.ts](../tests/browser.test.ts) cobre a inclusão e a remoção pelo titular, a reserva antes do convite e os limites de cada função.

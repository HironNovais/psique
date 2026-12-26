# Conta pessoal do paciente

## Como entrar

O paciente usa **Área do paciente** na página institucional. Informa e-mail e senha uma vez. Pode voltar ao portal sem escolher uma clínica.

- **Primeiro convite** — confira o consultório e o destinatário e crie a senha pelo link privado. A ficha exige e-mail no MVP. Não há cadastro público de paciente.
- **Outro consultório** — o titular cria uma ficha local. Pode agendar e cobrar antes do aceite. O paciente abre o convite e confirma com sua senha pessoal. Após entrar novamente, a nova ficha aparece junto das anteriores. Uma sessão já aberta não ganha esse acesso.
- **Acessos antigos** — quem tinha um único acesso ativo usa a senha que já conhecia. Quem usava o mesmo e-mail em mais de um consultório escolhe **Integrar acesso antigo**. Seleciona o consultório, comprova a senha antiga e define ou confirma a senha pessoal. Repete para cada consultório, sempre com a mesma senha pessoal. Se preciso, usa **Esqueci a senha antiga** para recuperar apenas o acesso ainda separado.
- **Recuperação** — a redefinição da senha pessoal por e-mail encerra todas as sessões anteriores da conta. A troca dentro do portal exige a senha atual e mantém só a sessão usada na alteração. Os links são de uso único.
- **Correção de e-mail na clínica** — o titular corrige o contato e envia outro convite. O acesso àquela ficha é retirado da conta anterior. A alteração local não muda o login da pessoa nem suas demais fichas.

A clínica não precisa saber se o paciente tem conta ou se foi atendido em outro lugar. Nunca solicite a senha dele. Uma caixa de e-mail compartilhada por pessoas diferentes é inadequada para representar duas identidades pessoais. Alternativas de identificação sem e-mail seguem no [planejamento do ERP](expansao/PORTAL_PACIENTE.md).

## O que fica junto e o que fica separado

| Onde conferir | Regra |
| --- | --- |
| Visão Geral, Minhas Sessões e Financeiro | A conta reúne as fichas confirmadas e disponíveis. Consultas e cobranças conservam consultório e profissional de origem. Cada compromisso usa o fuso da sua agenda. O extrato reúne lançamentos sem trocar o credor, a conta de recebimento ou o estado de pagamento. |
| Meus consultórios | Cada cartão abre a clínica, o histórico de quem já atendeu o paciente e a equipe pública autorizada, quando publicada. A [página do consultório](PERFIS_CLINICAS.md) é opcional. |
| Meus profissionais | Sessões realizadas, organizadas por profissional e clínica. Um agendamento pendente ou cancelado não conta como atendimento realizado. A retirada de um perfil público preserva o histórico privado. |
| Meu Perfil | Escolha a ficha para alterar cadastro, configurar lembretes e baixar uma cópia dos dados daquela clínica. A senha é pessoal. |
| Painel profissional | O titular escolhe a [equipe de atendimento](EQUIPE_PACIENTE.md) da ficha local. Atribuir outro profissional permite atender a mesma pessoa e mantém os prontuários individuais separados. |

## Migração e operação

1. Antes da atualização, confira o [procedimento de cópia e restauração](../README.md) e mantenha banco, caixa de mensagens, configuração e segredos da mesma instalação. Restrinja o acesso a esses arquivos.
2. A [migração 0016](../server/migrations/0016_care_team.sql) registra o profissional de cada ficha e preserva a autoria das consultas. A [0017](../server/migrations/0017_patient_identity.sql) cria a identidade pessoal e as permissões por sessão. Só promove uma credencial se for a única ativada com aquele e-mail. Mantém acessos duplicados separados e convites pendentes sem associação. A [0018](../server/migrations/0018_clinic_profile.sql) introduz a página de cada clínica, inicialmente privada.
3. Confira a integridade com `npm start -- --check` e a prontidão em `/api/ready`. Uma sessão promovida exige novo login. Uma sessão antiga de ficha ainda separada permanece local até expirar ou ser invalidada. Uma sessão pessoal dura no máximo oito horas e confere a validade da conta, da clínica e da ficha a cada operação.
4. Em caso de falha de migração, interrompa a publicação. Confira o histórico de versões com a aplicação parada. Para voltar à versão anterior após a migração, restaure o conjunto pareado em ambiente isolado e valide os dados e a caixa antes do retorno. Não use o servidor antigo com as tabelas novas.

A separação entre conta, ficha e atribuição profissional permite evoluir os fluxos de recepção e os papéis da equipe sem centralizar o prontuário. As operações de ficha restringem a leitura ou escrita à organização autorizada. Consultas, chamadas e cobranças exigem também que o recurso pertença à ficha.

## Como conferir

Use duas clínicas fictícias, uma profissional adicional e outra pessoa sem acesso. Siga o [roteiro de homologação](HOMOLOGACAO.md#três-cenários-de-homologação-do-mvp). Confira o convite antes e depois do aceite, a agenda e o extrato, a separação das fichas e o efeito de trocar um e-mail. Compare o histórico de atendimentos com a equipe publicada e retire o consentimento de divulgação. O histórico precisa continuar disponível.

As provas de [conta e migração](../tests/patient-account.test.ts), [navegação](../tests/portal-switch-browser.test.ts), [agenda](../tests/care.test.ts), [prontuário](../tests/clinical-record.test.ts) e [publicação](../tests/clinic-profile.test.ts) usam dados fictícios. Consulte o [checklist](MVP.md) para os resultados.

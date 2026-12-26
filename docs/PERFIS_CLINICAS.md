# Página do consultório e perfis da equipe

O titular define a marca e a página do consultório. Cada profissional mantém o próprio perfil e escolhe se deseja aparecer na equipe. A página pública não recebe dados de consultas ou pacientes.

## Publicar pela primeira vez

1. Como profissional, abra **Meu perfil → Perfil público → Editar perfil público**. Preencha os campos do [diretório de psicólogos](DESCOBERTA.md). Marque a opção de participar da equipe se desejar divulgar a relação com o consultório. A opção de exibir a foto é independente. Autorize a publicação e clique em **Publicar perfil**.
2. Como titular, abra **Configurações → Identidade do consultório**. Preencha o nome e, se quiser, envie um logotipo. Quem atende individualmente pode usar o próprio nome público ou a foto salva em Meu perfil. Confira a prévia e clique em **Salvar configurações**.
3. Em **Página pública do consultório**, escolha uma apresentação e acrescente uma foto de capa opcional. Use apenas imagens próprias para divulgação, sem pacientes ou documentos visíveis. São aceitos PNG, JPEG e WebP estáticos de até 512 KiB e 2048 × 2048 pixels. A aplicação remove metadados e mantém uma cópia em WebP.
4. Confira a marca, a capa e a quantidade de perfis autorizados. Marque o consentimento e clique em **Publicar página**. Use **Abrir página** para consultar e compartilhar o endereço `/consultorios/<slug>`. É preciso um nome de exibição salvo e pelo menos um profissional habilitado, publicado e participante.
5. Como visitante, abra o perfil de um profissional participante e siga o link **Conhecer a equipe**. A página mostra nome, imagem, apresentação e os perfis participantes. Cada cartão identifica o profissional, o registro, as áreas declaradas, o atendimento online e os locais presenciais autorizados. Use **Ver perfil** para abrir os detalhes e solicitar contato quando disponível.

## Marca e privacidade

- O titular pode copiar seu próprio nome profissional e sua foto para a marca. A operação confere a revisão do perfil e usa somente os dados do titular autenticado. A cópia permanece independente em atualizações posteriores. Para removê-la ou substituí-la, edite a identidade do consultório e salve. Se a foto coincidir com o logotipo, o cartão da equipe mostra iniciais.
- A opção de aplicar a marca ao portal controla a identidade nas telas internas. O nome e o logotipo continuam visíveis no formulário de contato público. A autorização da página do consultório é separada.
- O histórico de atendimento aparece somente na área autenticada do paciente. A lista de profissionais que já o atenderam independe de quem aparece na equipe pública hoje. A página pública não identifica quais profissionais atenderam um paciente.
- A exibição da equipe segue os mesmos critérios de verificação e disponibilidade do diretório. A adesão à equipe exige uma escolha adicional. Os perfis anteriores à migração continuam fora dela até nova autorização.
- O titular pode usar **Retirar página do ar** ou salvar um rascunho privado. Os perfis individuais permanecem sob controle de cada profissional. Para sair da equipe sem sair da busca, basta desmarcar a participação e publicar o perfil atualizado.
- Sem nome de exibição, equipe elegível ou disponibilidade do consultório, a página e sua capa ficam indisponíveis. A exibição pode retornar quando as condições forem restabelecidas, se a publicação ainda estiver autorizada.

## Conferência técnica

A [migração 0018](../server/migrations/0018_clinic_profile.sql) acrescenta consentimentos, perfis e histórico de publicação. A [API](../server/clinic-profile.ts) serializa edições por organização e confere as revisões da marca e do perfil do consultório. A retirada pode ser solicitada mesmo com uma edição desatualizada. O endereço público usa um UUID próprio, sem o identificador interno da organização.

Em banco descartável, execute `node --test tests/clinic-profile.test.ts`. Com a interface compilada e Chromium disponível, execute `node --test tests/clinic-profile-browser.test.ts`. Para verificar a integração, inclua `tests/directory.test.ts`, `tests/directory-browser.test.ts` e `tests/preferences.test.ts`.

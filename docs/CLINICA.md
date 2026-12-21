# Sessões pelo Google Meet

A [frente 4 do MVP](MVP.md) define o acesso à chamada de cada consulta.

1. O psicólogo conecta a conta Google Calendar/Workspace por OAuth em Integrações.
2. A integração gera um link do Google Meet por consulta. O sistema guarda `meet_url` junto ao identificador do evento.
3. Se a autorização expirar ou a integração falhar, o psicólogo pode informar manualmente o link da consulta.
4. No portal, o paciente usa o botão da próxima sessão. Antes de redirecionar, a rota verifica a autenticação, o vínculo com a consulta e a janela de acesso.

O link manual segue as mesmas verificações. A URL não deve ficar exposta como link público. A duração da janela permanece em aberto.

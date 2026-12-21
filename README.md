# Psique

Gestão de pacientes e agenda para psicologia, psiquiatria e clínicas no Brasil.

**Fase de especificação · 20/12/2026.** Este repositório contém requisitos, critérios de aceite e decisões propostas. Ainda não há aplicação, integração fiscal, tratamento de dados reais ou operação homologada.

## A primeira entrega que importa

Um profissional cadastra uma pessoa, marca uma consulta e vê o mesmo compromisso quando volta ao sistema. Uma segunda tentativa de reservar o horário não cria conflito silencioso. O paciente acessa somente o próprio agendamento. Se uma remarcação falhar, ninguém perde o horário original.

## Como consultar

Abra [documento-mestre.html](docs/documento-mestre.html) em um navegador após baixar o repositório. O painel funciona offline e os links de documentação usam os arquivos vizinhos. No GitHub, o HTML aparece como código.

| Pergunta | Referência |
| --- | --- |
| Qual é o recorte inicial e o que depende de validação? | [Produto e pesquisa](docs/PRODUTO.md) |
| Como funcionam pacientes, agenda, recepção e portal? | [Jornadas e regras](docs/ATENDIMENTO.md) |
| Como devem ser as telas e mensagens? | [Experiência de uso](docs/EXPERIENCIA.md) |
| O que muda entre psicologia, psiquiatria e clínica? | [Escopo profissional](docs/CLINICA.md) |
| Quem paga, quem recebe e qual documento emitir? | [Financeiro e fiscal](docs/FINANCEIRO_FISCAL.md) |
| Como proteger dados e dar continuidade ao cuidado? | [Privacidade e segurança](docs/PRIVACIDADE.md) |
| Como estruturar o sistema e testar uma entrega? | [Arquitetura](docs/ARQUITETURA.md) · [Aceite e operação](docs/ACEITE.md) |
| Quais fontes consultar antes de implementar? | [Fontes e limites](docs/FONTES.md) |
| Como retomar o projeto? | [Retomada](docs/context/RETOMADA.md) · [Regras de trabalho](AGENTS.md) |

Somente exemplos sintéticos. Nunca inclua dados de pacientes, prontuários, documentos fiscais reais, tokens ou credenciais em arquivos, issues, capturas ou logs deste projeto.

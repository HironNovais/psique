# Financeiro, recebimentos e obrigações fiscais

Especificação para o Brasil. [Pesquisa e fontes](FONTES.md#fiscal) consultadas em 20/12/2026. Revalidar enquadramento e leiautes com o contador de cada emissor. Nenhum provedor contratado, configurado ou testado.

## Três relações independentes

| Relação | Quem presta e recebe | Como tratar |
| --- | --- | --- |
| Atendimento | Profissional ou clínica indicado no contrato assistencial | Conta a receber da organização com beneficiário e pagador distintos. Documento conforme o prestador efetivo |
| Repasse | Clínica e profissional vinculado | Regra contratual versionada, base, descontos, competência, aprovação e conciliação próprias |
| Assinatura do Psique | Operadora do software e organização assinante | Cobrança e documento fiscal do SaaS em contas e credenciais separadas, sem nomes de pacientes |

Começar registrando pagamentos recebidos diretamente pelo prestador. Não custodiar ou dividir dinheiro do paciente. Qualquer intermediação exige revisão contratual, regulatória e operacional própria. O provedor de emissão fiscal não é o meio de pagamento.

## Caixa manual do MVP

1. Ao realizar uma sessão particular, propor a cobrança com valor congelado do acordo vigente. Exigir confirmação e impedir dois títulos pela mesma ocorrência e natureza. Permitir sessão isenta com motivo administrativo. Cancelamento, falta e pacote não geram cobrança adicional automática.
2. Exibir competência, vencimento, prestador, pagador, beneficiário, origem, valor original, abatimentos autorizados, alocações, saldo e situação. Permitir pagamento parcial, inclusive com mais de um pagador. Evitar CPF e detalhes clínicos na listagem.
3. Registrar data efetiva, meio, valor e referência. Validar moeda, precisão, permissão e revisão do título. Repetir o comando retorna a mesma baixa. Após resposta incerta, recuperar o resultado antes de liberar nova tentativa.
4. Corrigir por lançamento compensatório com motivo e autor. Distinguir correção de registro, devolução em dinheiro e cancelamento fiscal. Dinheiro efetivamente devolvido requer conciliação. Nunca apagar a operação anterior.
5. Mostrar caixa por data de liquidação, produção por atendimento e previsão por vencimento. Separar vencido de a vencer. Permitir exportação privada por período, prestador e meio, com total conferível, trilha de acesso e proteção de células de planilha.

**Invariantes.** Valores monetários em centavos de BRL. Saldo do título = valor ajustado menos pagamentos alocados mais reversões de alocações. Excedente vai para análise ou crédito autorizado, sem saldo negativo silencioso. Impedir alocar mais que o pagamento. Não contar autorização do cartão como liquidação. Pagamento pode cobrir vários títulos. Uma alocação não é um novo recebimento.

**Exemplo de prova.** Consulta de R$ 220. Entrada de R$ 80 deixa R$ 140 de saldo. Segunda entrada de R$ 140 encerra o título. Repetir a confirmação mantém R$ 220 recebidos. Reverter R$ 40 da segunda baixa abre R$ 40 de saldo e pendência de revisão fiscal. O histórico preserva os dois recebimentos e a reversão.

## O que precisa ser emitido

| Situação | Comportamento esperado | Limite |
| --- | --- | --- |
| Psicólogo ou médico que presta como pessoa física abrangida pelo Receita Saúde | Tratar a efetivação de cada pagamento como evento de recibo. Distinguir CPF do pagador e do beneficiário, identificação e registro do profissional, data e valor | Desde 01/01/2025, uma NFS-e eventualmente exigida do autônomo não substitui o Receita Saúde. Confirmar exceções e pagadores PJ |
| Clínica ou profissional prestando como PJ | Determinar emissor, inscrição, município, código de serviço, competência, incidência, regime, retenções e regras de emissão da NFS-e | Não gerar Receita Saúde da pessoa física só por ter atendido. Avaliar Dmed e demais obrigações com contador |
| Atendimento por clínica com profissional associado | Confirmar contratante, recebedor e obrigações de cada parte | Um repasse isolado não define quem faturou o paciente |
| Comprovante interno | Identificar recebimento, valor, data e eventual correção | Não apresentar como Receita Saúde, atestado, NFS-e ou prova de quitação de outro título |

Não usar a conclusão de uma sessão como gatilho fiscal universal. A política é versionada por estabelecimento e vigência. PJ pode ter obrigação vinculada à prestação ou competência independentemente da baixa. Cadastro incompleto deve gerar tarefa com prazo e responsável, sem fabricar documentos.

### Pessoa física e Receita Saúde

- Criar uma obrigação por pagamento elegível. Duas parcelas pagas em datas diferentes para a mesma prestação geram dois recibos. Consolidar múltiplas alocações do mesmo pagamento somente segundo a regra fiscal aplicável. Revisar pacotes, reembolsos e pagador diferente.
- Primeiro, mostrar pendência, preparar dados mínimos e permitir registrar o identificador após emissão pelo canal oficial. Disponibilizar apenas cópia autorizada e conciliada. Controlar retificação, cancelamento e vencimento dos prazos conforme norma vigente.
- Próxima automação candidata — exportação conforme o leiaute do Carnê-Leão Web. O manual prevê CSV separado por ponto e vírgula, até 1.000 linhas no leiaute consultado. Antes de gerar, verificar versão, campos, limites, codificação e elegibilidade. Validar CPF e datas. Conferir quantidade e valor por profissional.
- A importação adiciona registros. Manter manifesto do lote com versão, referências dos pagamentos e resumo de integridade. Nunca reenviar todo o lote após rejeição parcial. Marcar exportado, importação informada e emitido como situações diferentes. Pedir conciliação do retorno.
- A emissão em lote não adia a obrigação de emissão no pagamento. Não coletar senha gov.br, simular acesso do contribuinte ou prometer API de emissão direta sem documentação e autorização oficial.

### Pessoa jurídica e Focus NFe

**Viabilidade documental.** A Focus oferece API municipal de NFS-e e fluxo nacional de DPS, a declaração usada para gerar a nota. O envio nacional pode entrar em processamento. O Psique só poderá anunciar emissão automática após testar a combinação concreta de município, emissor, regime e provedor.

**Joinville como estudo de caso.** A prefeitura orientou uso do Emissor Nacional a partir de 20/07/2026. Conferir a rota válida na data do piloto, regras da prestação, adesão, certificado e credenciamento do contribuinte. Não extrapolar a instrução local para todas as cidades.

1. Habilitar um estabelecimento de teste com autorização e revisão contábil. Validar cadastro fiscal, certificado ou credencial exigidos, validade, série, numeração, tributos, ambiente, custo, limites e suporte do município. Guardar CNPJ como texto, compatível com formato alfanumérico e documentos anteriores.
2. Criar prévia privada com descrição fiscal mínima aprovada. Nunca enviar queixa, CID, evolução, texto de sessão ou contato de emergência. Mostrar valor, tomador, competência, retenções e total antes de habilitar automação.
3. Persistir intenção, emissor, ambiente, versão do evento, referência imutável, resumo dos dados e tarefa na mesma transação. O adaptador escolhe entre emissão municipal e nacional. Não alternar rotas automaticamente em caso de falha.
4. Processar em segundo plano. Diferenciar preparada, enviada, processando, autorizada, rejeitada e resultado desconhecido. Após timeout, consultar pela referência antes de considerar reenvio. Se a situação não puder ser determinada, bloquear nova emissão e encaminhar para revisão.
5. Validar a origem das notificações conforme contrato do provedor. Deduplicar evento, conferir emissor, ambiente, referência e valor com consulta independente. Prever notificação perdida ou fora de ordem e conciliação periódica.
6. Após autorização, armazenar número, chave, datas, protocolo e representação oficial disponível em área privada. Expor pelo portal somente ao destinatário autorizado. Enviar aviso neutro com link autenticado, com trilha de acesso. Nunca anexar automaticamente por WhatsApp.
7. Para rejeição, preservar motivos sanitizados e permitir correção versionada. Cancelamento ou substituição exige permissão, justificativa, regra local e confirmação oficial. Manter original, substituto e protocolos relacionados. Alerta de divergência se houver estorno sem ajuste fiscal ou vice-versa.

**Aceite fiscal.** Exercitar dois emissores, certificado vencido, referência repetida, queda após envio, rejeição, notificação duplicada e perdida, cancelamento recusado, indisponibilidade e isolamento do arquivo. Conferir arquivo e situação na autoridade competente. Obter validação contábil antes de produção. Manter procedimento manual de contingência com conciliação.

## Expansão financeira

- **Pix e cartão.** Escolher provedor somente após confirmar liquidação ao prestador, contas por recebedor, custos, reembolso e suporte. QR e copia e cola dinâmicos com validade. Confirmar pelo servidor. Verificar divergência de valor, pagamento em duplicidade, disputa e pagamento depois da perda do horário. Não armazenar dados de cartão.
- **Pacotes.** Livro de créditos com compra, validade, reserva, consumo, reposição e devolução. Consultas não consomem duas vezes. Políticas explícitas para feriados, ausência e encerramento. Não tratar parcela como quantidade de sessões.
- **Clínicas.** Repasse por valor ou percentual com regra congelada, base bruta ou líquida, arredondamento e estorno posterior. Conferência por profissional e fechamento por período. Despesas operacionais e relatórios de fluxo de caixa são módulos futuros.
- **Convênios.** Separar beneficiário, operadora, elegibilidade, guia, autorização, procedimento, lote, protocolo, glosa e recurso. Conferir versão aplicável do padrão TISS antes de integrar. Para Dmed, avaliar obrigação, mapear pagador e beneficiário, reconciliar ano e permitir revisão contábil. Sem declaração automática no MVP.

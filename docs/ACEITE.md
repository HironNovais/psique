# Aceite e operação

Roteiro proposto. Não há aplicação em execução nesta revisão. Marcar cada prova com ambiente, SHA, comando, resultado, evidência sanitizada e limite. Relatar também tentativas que falharam. Uma execução verde não apaga uma falha intermitente.

## Ensaio mínimo reproduzível

Usar duas organizações fictícias A e B, dois profissionais na A e um na B, uma recepção sem acesso clínico, dois pacientes homônimos e um pagador diferente do beneficiário. Fuso America/Sao_Paulo. Serviço de 50 minutos e intervalo de dez minutos. Congelar o relógio do teste. Não incluir cadastros reais.

| Prova | Ação | Aceite |
| --- | --- | --- |
| T01 · primeira consulta | Criar pessoa, agendar 14h, recarregar, reiniciar API e banco | Mesmos IDs, horário e contagem. Reabertura sem duplicar |
| T02 · clique e resposta perdida | Duplo clique, queda após confirmação no servidor e repetição do mesmo pedido | Uma ocorrência, um resultado recuperável, uma intenção de aviso |
| T03 · concorrência | Duas transações independentes solicitam 14h e 14h30 para o mesmo recurso | Uma vence. A outra explica indisponibilidade sem expor ocupante. 15h permanece elegível |
| T04 · alteração | Duas abas editam a mesma revisão. Aprovar remarcação depois de ocuparem o alvo | Conflito visível e dados originais preservados. Sem lembrete de mudança indevida |
| T05 · série | Criar quatro terças, bloquear feriado e mudar somente a segunda | Prévia destaca conflito. Exceções e histórico sobrevivem à edição futura |
| T06 · sigilo | Exercitar agenda, busca, exportação, contagem e arquivo em A, B e portal | Nenhum cruzamento entre organizações, profissionais sem vínculo ou pacientes. Revogação vale com sessão aberta |
| T07 · acesso | Reenviar convite, abrir com pré-visualizador de e-mail, ativar, reutilizar e recuperar senha | Apenas o fluxo válido ganha acesso. Reenvio invalida convite anterior. Links antigos falham sem expor cadastro |
| T08 · notificações | Tornar o canal indisponível e remarcar antes de retomar a fila | Aviso antigo suprimido, falha sinalizada, sem duplicação e sem cancelar a consulta |
| T09 · caixa | Título de R$ 220, pagamentos de R$ 80 e R$ 140, repetição e reversão parcial | Totais de painel, portal e exportação fecham. Checar o [exemplo](FINANCEIRO_FISCAL.md) |
| T10 · fiscal futuro | Repetir retorno, omitir notificação e interromper emissão após envio | Referência única, consulta posterior, sem nota duplicada. Exportar não marca recibo emitido |
| T11 · experiência | Comparar painel e portal às duas artes em desktop e celular. Usar teclado e conexão lenta | Hierarquia preservada, campos legíveis, foco e erros acessíveis, nenhum sucesso antecipado |
| T12 · continuidade | Restaurar cópia isolada, recuperar acesso e confrontar totais, anexos e trilha | Integridade comprovada, revogações reaplicadas e nenhuma mensagem ou cobrança externa |

## Marcos

- **Local.** Comprovar fatia mínima em PostgreSQL real descartável e navegador. Simular integrações. Para o conjunto administrativo, executar T01–T09 e T11–T12 nas capacidades entregues. Não contar um caso indisponível como aprovado. T10 é obrigatório para liberação fiscal.
- **Revisão do proprietário.** Abrir as duas telas, cadastrar e reservar, confirmar pelo portal, provocar conflito, remarcar, lançar um pagamento e reabrir. Registrar aceites funcional e visual separadamente. Entregar de três a cinco ações manuais por etapa para não repetir todo o roteiro.
- **Piloto real.** Validar riscos, bases legais, contratos, fornecedores, credenciais, exercício profissional, treinamento, suporte, contatos de contingência, segurança, backup e saída do cliente. Obter decisão explícita sobre usuários, dados, período e limites. Começar com grupo reduzido. Nenhuma operação clínica ou fiscal é liberada por este aceite.
- **Venda.** Verificar planos, cobrança da plataforma, contrato, suporte, fiscal do SaaS, interrupção segura, recuperação, cancelamento, exportação e margem. Definir critérios de permanência e interrupção. Produto administrativo deve informar limites clínicos de forma clara.

## Continuidade e suporte

1. Propor para discussão inicial recuperação dos dados até 15 minutos antes da falha e retomada do serviço em quatro horas. São metas candidatas, sem SLA contratado. Validar custo e risco com clientes. Se aprovadas, usar cópias e recuperação pontual compatíveis, monitoradas e criptografadas.
2. Antes do piloto e após mudanças relevantes, ensaiar restauração em rede isolada. Testar banco, anexos, credenciais de contingência, integridade referencial e acesso por papel. Medir tempo e perda real. Bloquear saídas externas durante o ensaio. Preservar registro do resultado.
3. Para indisponibilidade na hora da sessão, prever canal de suporte, roteiro operacional da clínica e registro temporário controlado. Reconciliar ao retornar. Nunca enviar lista aberta de pacientes ou guardar planilhas de emergência sem proteção.
4. Em entrega com regressão, interromper novas ativações, desabilitar o recurso afetado, preservar dados e rastrear o commit. Reverter aplicação apenas se o esquema permanecer compatível. Tratar migrations por recuperação testada. Não usar reset destrutivo.
5. Acompanhar filas, falhas de acesso, entrega de mensagens, divergências de caixa e falhas de restauração. Cada alerta precisa de responsável, gravidade e ação. Definir horários de suporte, escalonamento e comunicação de incidente antes do piloto.

## Modelo de evidência

Registrar no cartão o que já existia, o incremento, o SHA disponível, data, ambiente, entrada, resultado esperado e observado, como reproduzir, pendências, responsável e próximo passo. Não publicar dados pessoais ou capturas reais. Usar repositório privado de evidências quando necessário. Não confundir demonstração local, homologação por fornecedor e aceite do proprietário.

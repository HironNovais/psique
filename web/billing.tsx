import { useListPage, ListControls, ListNavigation } from './admin-list-page.tsx'
import { useToast } from './toast.tsx'
import { useEffect, useState } from 'react'
import { CreditCard, ExternalLink, RefreshCw } from 'lucide-react'
import type { BillingPolicy, Membership, Bill, Finance, BillingInvoicePage } from '../contracts.ts'
import { api, Feedback, Load, message, Modal, useData, useForm } from './common.tsx'
import { validTaxId } from '../server/tax-id.ts'
import { formatCnpj, formatCpf, maskDocument } from './document-mask.ts'

const money = (amount: number) =>
  (amount / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const date = (iso: string) => iso.split('-').reverse().join('/')
const label = {
  paid: 'Recebida',
  open: 'Pendente',
  late: 'Vencida',
  other: 'Outras',
  removed: 'Cancelada',
  review: 'Em revisão',
}
const reviewReason = {competence:'Vencimento fora da competência do contrato.',amount:'Valor divergente do contrato.',duplicate:'Mais de uma cobrança para a mesma competência.',state_conflict:'O Asaas informou estados incompatíveis.',unknown_status:'Situação externa não reconhecida.',missing:'A cobrança não apareceu na última consulta ao Asaas.'}
const status = { ACTIVE: 'Ativa', INACTIVE: 'Inativa', DELETED: 'Removida', EXPIRED: 'Expirada' }
const resource = (person: Membership) => 'admin/subscriptions/' + person.psychologist_id
const invoicePath = (bill: Bill) => '/api/subscription/invoices/' + bill.id
const canPay = (bill: Bill) => bill.payable && (bill.state === 'open' || bill.state === 'late')

function PolicyDialog({
  rule,
  close,
  saved,
}: {
  rule: BillingPolicy
  close: () => void
  saved: () => void
}) {
  const form = useForm('admin/billing-policy', saved, 'PUT', { version: rule.version })
  return (
    <Modal
      title="Carência da assinatura"
      subtitle="Os prazos valem para vencimentos a partir de amanhã. Os atrasos atuais mantêm a regra anterior."
      close={close}
      pending={form.pending}
    >
      <form noValidate onSubmit={form.submit}>
        {form.field('grace_days', 'Carência em dias corridos', {
          inputMode: 'numeric',
          defaultValue: rule.grace_days,
        })}
        <p>Considere reincidente quem atingir a quantidade de atrasos no período abaixo.</p>
        <div className="pair">
          {form.field('threshold', 'Atrasos', {
            inputMode: 'numeric',
            defaultValue: rule.threshold,
          })}
          {form.field('cycles', 'Últimos ciclos', {
            inputMode: 'numeric',
            defaultValue: rule.cycles,
          })}
        </div>
        {form.field('reduced_days', 'Dias para reincidentes (opcional)', {
          inputMode: 'numeric',
          required: false,
          defaultValue: rule.reduced_days ?? '',
          placeholder: 'Sem redução',
        })}
        <p>
          Deixe em branco para manter a carência normal. Zero restringe novas entradas no dia
          seguinte ao vencimento.
        </p>
        <Feedback error={form.error} />
        <div className="actions">
          <button type="button" disabled={form.pending} onClick={close}>
            Cancelar
          </button>
          <button className="primary" disabled={form.pending}>
            {form.pending ? 'Salvando…' : 'Salvar regra'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

const methods = { PIX: 'Pix', BOLETO: 'Boleto', CREDIT_CARD: 'Cartão de crédito' }
const rateLabels = {
  offered: 'Aguardando aceite',
  waiting: 'Aceite registrado',
  reserved: 'Em conciliação',
  processed: 'Processado',
  failed: 'Falha na atualização',
  review: 'Em revisão',
}
function AdjustmentCard({ data, done }: { data: Finance; done: (msg: string) => void }) {
  const a = data.accounts[0],
    f = a.adjustment
  const [offer, show] = useState<typeof f>(null)
  const [consent, check] = useState(false)
  const [pending, wait] = useState(false)
  const [error, fail] = useState('')
  const unread = data.notices.filter((n) => !n.read_at).length
  const accept = useForm(
    'subscription/accept-price',
    () => {
      show(null)
      done('Aceite registrado. Confira o andamento em Minha Assinatura.')
    },
    'POST',
    {
      ticket: a.ticket,
      version: offer?.version,
      cents: offer?.cents,
      old_cents: offer?.old_cents,
      starts: offer?.starts,
      first_due: offer?.first_due,
      terms: 'adjust-v1',
    },
  )
  async function mark(id: string) {
    wait(true)
    fail('')
    try {
      await api('subscription/read-notice', { id })
      done('Aviso marcado como lido.')
    } catch (e) {
      fail(message(e))
    } finally {
      wait(false)
    }
  }
  if (!f && !data.notices.length) return null
  return (
    <section className="card offer">
      {f && (
        <>
          <div className="row billHead">
            <h2>Reajuste da mensalidade</h2>
            <span className={'badge' + (f.stage === 'processed' ? '' : ' off')}>
              {rateLabels[f.stage]}
            </span>
          </div>
          <div className="billPlan">
            <div>
              <small>Valor anterior</small>
              <strong>{money(f.old_cents)}</strong>
            </div>
            <div>
              <small>Novo valor</small>
              <strong>{money(f.cents)}</strong>
            </div>
          </div>
          <p>
            Vigência em {date(f.starts)} · Primeiro vencimento elegível em {date(f.first_due)}.
            Mensalidades já pagas e débitos anteriores conservam o valor.
          </p>
          {f.stage === 'offered' ? (
            <p>
              Seu preço continua igual até o aceite e a confirmação da mudança. Você pode cancelar a
              renovação abaixo ou regularizar pendências em Faturas da plataforma.
            </p>
          ) : (
            <p>
              Aceite registrado em {new Date(f.accepted_at!).toLocaleString('pt-BR')}.{' '}
              {f.stage === 'processed'
                ? 'Alteração confirmada pelo provedor.'
                : f.stage === 'waiting'
                  ? 'A atualização ocorrerá a partir da vigência.'
                  : 'Confira a situação antes de pagar. Se houver divergência, solicite revisão.'}
            </p>
          )}
          {f.can_accept ? (
            <button
              className="secondary"
              onClick={() => {
                check(false)
                show(f)
              }}
            >
              Revisar reajuste
            </button>
          ) : (
            f.stage === 'offered' && (
              <p>Aceite disponível após confirmar a contratação e conciliar a assinatura.</p>
            )
          )}
        </>
      )}
      {data.notices.length > 0 && (
        <details>
          <summary>
            Avisos de reajuste · {unread} {unread === 1 ? 'não lido' : 'não lidos'}
          </summary>
          <Feedback error={error} />
          {data.notices.map((n) => (
            <article className="priceRow" key={n.id}>
              <strong>
                {n.withdrawn
                  ? 'Reajuste cancelado'
                  : n.ended
                    ? 'Contrato anterior'
                    : 'Reajuste do plano'}{' '}
                · {n.read_at ? 'Lido' : 'Não lido'}
              </strong>
              <small>
                Versão {n.version} · {new Date(n.delivered_at).toLocaleString('pt-BR')}
              </small>
              <p>
                De {money(n.old_cents)} para {money(n.cents)} em {date(n.starts)}.{' '}
                {n.withdrawn
                  ? 'Esta alteração ficou sem efeito.'
                  : 'Primeiro vencimento previsto no aviso em ' + date(n.first_due) + '.'}
              </p>
              {!n.read_at && (
                <button className="secondary" disabled={pending} onClick={() => mark(n.id)}>
                  Marcar como lido
                </button>
              )}
            </article>
          ))}
        </details>
      )}
      {offer && (
        <Modal
          title="Confirmar reajuste"
          subtitle={'Plano mensal · Versão ' + offer.version}
          pending={accept.pending}
          close={() => show(null)}
        >
          <form onSubmit={accept.submit}>
            <p>
              A mensalidade passa de {money(offer.old_cents)} para {money(offer.cents)}. Vigência em{' '}
              {date(offer.starts)}, com primeiro vencimento elegível em {date(offer.first_due)}.
            </p>
            <p>
              {a.method === 'CREDIT_CARD'
                ? 'O cartão cadastrado no Asaas poderá ser debitado automaticamente.'
                : 'Cada fatura exige seu pagamento.'}{' '}
              Mensalidades liquidadas e períodos anteriores permanecem inalterados.
            </p>
            <label className="teamConsent">
              <input
                type="checkbox"
                required
                checked={consent}
                onChange={(e) => check(e.target.checked)}
              />
              Aceito a nova mensalidade de {money(offer.cents)} e a renovação nesse valor.
            </label>
            <Feedback error={accept.error} />
            <div className="actions">
              <button type="button" disabled={accept.pending} onClick={() => show(null)}>
                Voltar
              </button>
              <button className="primary" disabled={!consent || accept.pending}>
                {accept.pending ? 'Registrando…' : 'Aceitar reajuste'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  )
}

function WithdrawPrice({
  version,
  done,
  close,
}: {
  version: number
  done: () => void
  close: () => void
}) {
  const form = useForm('admin/price/withdraw', done, 'POST', { version })
  return (
    <Modal
      title="Cancelar reajuste"
      subtitle={'Versão ' + version + ' · Os contratos permanecem com os preços anteriores.'}
      pending={form.pending}
      close={close}
    >
      <form onSubmit={form.submit}>
        {form.field('reason', 'Motivo do cancelamento')}
        <Feedback error={form.error} />
        <div className="actions">
          <button type="button" disabled={form.pending} onClick={close}>
            Voltar
          </button>
          <button className="primary" disabled={form.pending}>
            Confirmar retirada
          </button>
        </div>
      </form>
    </Modal>
  )
}

function PlanEditor({ data, done }: { data: Finance; done: (msg: string) => void }) {
  const [editing, open] = useState(false)
  const [version, remember] = useState(0)
  const [cancel, setCancel] = useState<number>()
  const future = data.history?.find((p) => p.starts && p.starts > data.today && !p.withdrawn)
  const initial = version === 0
  const form = useForm(
    initial ? 'admin/price' : 'admin/price/schedule',
    () => {
      open(false)
      done(initial ? 'Preço salvo para novas contratações.' : 'Reajuste programado.')
    },
    initial ? 'PUT' : 'POST',
    { version },
  )
  return (
    <section className="card offer">
      <div className="row billHead">
        <div>
          <h2>Plano mensal Psique</h2>
          <p>
            Preço vigente para novas contratações. Contratos em andamento exigem aceite do titular.
          </p>
        </div>
        <button
          className="secondary"
          disabled={!!future}
          onClick={() => {
            remember(data.price?.version ?? 0)
            open(true)
          }}
        >
          {data.price ? 'Programar reajuste' : 'Definir preço'}
        </button>
      </div>
      <strong className="planPrice">
        {data.price ? money(data.price.cents) + ' / mês' : 'Preço não configurado'}
      </strong>
      {future && (
        <div className="priceRow">
          <strong>
            {money(future.cents)} por mês a partir de {date(future.starts!)}
          </strong>
          <p>
            Aviso com {future.notice} dias de antecedência. Intervalo de {future.cadence} dias entre
            avisos.
          </p>
          <button className="secondary" onClick={() => setCancel(future.version)}>
            Cancelar reajuste
          </button>
        </div>
      )}
      {cancel && (
        <WithdrawPrice
          version={cancel}
          close={() => setCancel(undefined)}
          done={() => {
            setCancel(undefined)
            done('Reajuste cancelado.')
          }}
        />
      )}
      {data.history?.length ? (
        <details>
          <summary>Histórico de preços</summary>
          {data.history.map((p) => (
            <div key={p.version} className="priceRow">
              <strong>
                Versão {p.version} · {money(p.cents)}
              </strong>
              <p>
                {new Date(p.effective_at).toLocaleString('pt-BR')} · {p.author}
              </p>
              <p>{p.reason}</p>
              {p.starts && (
                <small>
                  Programada em {new Date(p.created_at!).toLocaleString('pt-BR')} para{' '}
                  {date(p.starts)} · Aviso {p.notice} dias antes, a cada {p.cadence} dias.
                </small>
              )}
              {p.withdrawn && (
                <p>
                  Cancelada em {new Date(p.withdrawn).toLocaleString('pt-BR')} por {p.cancelled_by}{' '}
                  · {p.cancel_reason}
                </p>
              )}
            </div>
          ))}
        </details>
      ) : null}
      {editing && (
        <Modal
          title={initial ? 'Preço do plano mensal' : 'Programar reajuste'}
          subtitle={
            initial
              ? 'Vigência imediata para novas contratações'
              : 'Escolha uma data futura que respeite a antecedência do aviso.'
          }
          pending={form.pending}
          close={() => open(false)}
        >
          <form noValidate onSubmit={form.submit}>
            {form.field('amount', 'Mensalidade (R$)', {
              inputMode: 'decimal',
              placeholder: '0,00',
            })}
            {!initial && (
              <>
                {form.field('starts', 'Início da vigência', { type: 'date', min: data.today })}
                <div className="pair">
                  {form.field('notice', 'Antecedência (dias)', {
                    defaultValue: 30,
                    inputMode: 'numeric',
                  })}
                  {form.field('cadence', 'Intervalo (dias)', {
                    defaultValue: 7,
                    inputMode: 'numeric',
                  })}
                </div>
              </>
            )}
            {form.field('reason', 'Motivo da alteração')}
            <p>
              O site e Minha Assinatura mostram o preço a partir da vigência. O histórico registra
              seu nome e o motivo.
            </p>
            <Feedback error={form.error} />
            <div className="actions">
              <button type="button" disabled={form.pending} onClick={() => open(false)}>
                Cancelar
              </button>
              <button className="primary" disabled={form.pending}>
                {form.pending ? 'Salvando…' : initial ? 'Salvar preço' : 'Confirmar programação'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  )
}

function Order({
  offer,
  close,
  finish,
}: {
  offer: Finance
  close: () => void
  finish: (result: { confirmed: boolean; rejected?: boolean; ticket?: string }) => void
}) {
  const [method, choose] = useState<keyof typeof methods>(offer.directPix ? 'PIX' : 'BOLETO')
  const [accepted, accept] = useState(false)
  const [cnpj, setCnpj] = useState(false)
  const [payerName, setPayerName] = useState(offer.payerDefaults?.name ?? '')
  const [documentValue, setDocumentValue] = useState('')
  const [touched, setTouched] = useState(false)
  const size = cnpj ? 14 : 11
  const complete = documentValue.length === size
  const valid = complete && validTaxId(documentValue)
  const kind = cnpj ? 'CNPJ' : 'CPF'
  const form = useForm('subscription/order', finish, 'POST', {
    ...offer.price,
    previous: offer.accounts[0].ticket ?? undefined,
    due: offer.today,
    method,
    consent: accepted ? 'monthly-v1' : undefined,
  })
  return (
    <Modal
      title="Contratar plano mensal"
      subtitle={offer.accounts[0].name}
      close={close}
      pending={form.pending}
    >
      <form
        autoComplete="off"
        onSubmit={(event) => {
          if (!valid) {
            event.preventDefault()
            setTouched(true)
            return
          }
          return form.submit(event)
        }}
      >
        <div className="billPlan">
          <div>
            <small>Mensalidade</small>
            <strong>{money(offer.price!.cents)}</strong>
          </div>
          <div>
            <small>Primeiro vencimento</small>
            <strong>{date(offer.today)}</strong>
          </div>
        </div>
        <label>
          Forma de pagamento
          <select
            value={method}
            disabled={form.pending}
            onChange={(e) => {
              choose(e.target.value as keyof typeof methods)
              accept(false)
            }}
          >
            {offer.directPix && <option value="PIX">Pix</option>}
            <option value="BOLETO">Boleto</option>
            {offer.card && <option value="CREDIT_CARD">Cartão de crédito</option>}
          </select>
        </label>
        {method === 'CREDIT_CARD' ? (
          <p>
            Informe o cartão somente no checkout do Asaas. A primeira cobrança pode ocorrer ao
            concluir o checkout. As próximas tentativas de pagamento serão automáticas.
          </p>
        ) : method === 'BOLETO' && !offer.directPix ? (
          <p>
            Ao confirmar, você irá para a fatura do Asaas. O método contratado é boleto; a opção Pix
            não está confirmada nesta conta. Não há débito automático.
          </p>
        ) : (
          <p>
            Ao confirmar, você irá para a fatura do Asaas. Pague por {methods[method]} a cada mês.
          </p>
        )}
        {form.field('payer_name', 'Nome civil ou razão social do pagador', {
          value: payerName,
          onChange: (event) => {
            setPayerName(event.target.value)
            accept(false)
          },
        })}
        {form.field('payer_email', 'E-mail do pagador', {
          type: 'email',
          defaultValue: offer.payerDefaults?.email ?? '',
        })}
        {form.field('payer_phone', 'Telefone do pagador (opcional)', {
          type: 'tel',
          required: false,
        })}
        <div className="orderDocument">
          <div>
            <label htmlFor="document-kind">Tipo</label>
            <select
              id="document-kind"
              disabled={form.pending}
              value={kind}
              onChange={(event) => {
                setCnpj(event.target.value === 'CNPJ')
                setPayerName(event.target.value === 'CNPJ' ? '' : (offer.payerDefaults?.name ?? ''))
                accept(false)
                setDocumentValue('')
                setTouched(false)
                form.clearFieldError('document')
              }}
            >
              <option>CPF</option>
              <option>CNPJ</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="document">{kind} do pagador</label>
            <input
              key={kind}
              name="document"
              id="document"
              required
              disabled={form.pending}
              autoComplete="off"
              inputMode={cnpj ? 'text' : 'numeric'}
              maxLength={cnpj ? 18 : 14}
              placeholder={cnpj ? '00.000.000/0000-00' : '000.000.000-00'}
              aria-invalid={(!valid && (complete || touched)) || !!form.errors.document}
              aria-describedby="document-error"
              onChange={(event) => {
                const input = event.currentTarget
                maskDocument(input, event.nativeEvent, cnpj ? formatCnpj : formatCpf)
                setDocumentValue(input.value.replace(/[.\/-]/g, ''))
                form.clearFieldError('document')
              }}
              onBlur={() => setTouched(true)}
            />
            <small id="document-error" className="error" aria-live="polite">
              {form.errors.document?.[0] ??
                (!valid &&
                  (complete || touched) &&
                  (complete
                    ? 'Confira os dígitos do ' + kind + '.'
                    : cnpj
                      ? 'Informe os 14 caracteres do CNPJ.'
                      : 'Informe os 11 números do CPF.'))}
            </small>
          </div>
        </div>
        <p>
          Confira se o nome legal corresponde ao documento do pagador. O documento é enviado ao
          Asaas; o Psique não guarda o número.
        </p>
        {offer.accounts[0].trial?.state === 'active' && (
          <p className="notice">
            A confirmação do primeiro pagamento encerra a avaliação gratuita. Os dias restantes não
            são somados ao plano.
          </p>
        )}
        <label className="teamConsent">
          <input
            required
            type="checkbox"
            disabled={form.pending}
            checked={accepted}
            onChange={(e) => accept(e.target.checked)}
          />
          Confirmo a contratação mensal de {money(offer.price!.cents)} por {methods[method]}, com
          primeiro vencimento em {date(offer.today)} e renovação mensal.
        </label>
        <Feedback error={form.error} />
        <div className="actions">
          <button type="button" disabled={form.pending} onClick={close}>
            Cancelar
          </button>
          <button
            className="primary"
            disabled={!valid || !payerName.trim() || !accepted || form.pending}
          >
            {form.pending ? 'Solicitando…' : 'Confirmar contratação'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

function Offer({ data, open }: { data: Finance; open: () => void }) {
  const active = data.accounts[0].trial?.state === 'active'
  return (
    <div className="offerInfo">
      {data.price && <strong className="planPrice">{money(data.price.cents)} / mês</strong>}
      {(!data.price || !data.enabled) && (
        <>
          <h3>Contratação indisponível</h3>
          <p>
            {data.price
              ? 'A integração de pagamento ainda não está disponível.'
              : 'O preço do plano ainda não foi definido.'}
          </p>
        </>
      )}
      {data.price && data.enabled && (
        <>
          {active && (
            <p>
              Você pode contratar agora. A avaliação termina quando o primeiro pagamento for
              confirmado.
            </p>
          )}
          <p>
            Primeiro vencimento em {date(data.today)}. Pix e boleto exigem pagamento a cada mês.{' '}
            {data.card
              ? 'Cartão recorrente somente no checkout do Asaas.'
              : 'Checkout de cartão indisponível.'}
          </p>
          <button className="primary" onClick={open}>
            Contratar plano
          </button>
        </>
      )}
    </div>
  )
}
type Decision = { account: Membership; day: string; admin: boolean }
function EndDialog({
  decision,
  close,
  done,
}: {
  decision: Decision
  close: () => void
  done: () => void
}) {
  const { account: a, day, admin } = decision
  const [agree, check] = useState(false)
  const checkout = a.cancellable === 'checkout'
  const terminal =
    admin &&
    a.stop_kind === 'checkout' &&
    a.stopping === 'review' &&
    a.phase === 'confirming' &&
    ['EXPIRED', 'CANCELED'].includes(a.checkout_state ?? '')
  const form = useForm(
    admin ? resource(a) + '/review' : 'subscription/cancel',
    done,
    'POST',
    admin
      ? { ticket: a.ticket, decision: terminal && agree ? 'verified_terminal' : 'recheck' }
      : {
          ticket: a.ticket,
          kind: a.cancellable,
          cutoff: day,
          until: a.paid_until,
          balance: a.balance,
          consent: 'stop-v1',
        },
  )
  return (
    <Modal
      title={admin ? 'Revisar contratação' : checkout ? 'Encerrar checkout' : 'Cancelar renovação'}
      subtitle={a.name}
      close={close}
      pending={form.pending}
    >
      <form onSubmit={form.submit}>
        {admin ? (
          <>
            <p>
              Referência no Asaas · <span className="providerReference">{a.review_reference}</span>
            </p>
            {a.review_checkout && (
              <p>
                Checkout · <span className="providerReference">{a.review_checkout}</span>
              </p>
            )}
            {a.review && (
              <p>
                Última revisão em {new Date(a.review.date).toLocaleString('pt-BR')} ·{' '}
                {a.review.note}
              </p>
            )}
            <p>
              Confira o estado no Asaas. Registre apenas o resultado da análise, sem dados pessoais,
              cartão ou credenciais.
            </p>
            {form.field('reason', 'Motivo da revisão')}
            {terminal && (
              <label className="teamConsent">
                <input type="checkbox" checked={agree} onChange={(e) => check(e.target.checked)} />
                Conferi este checkout no Asaas. Está encerrado, sem pagamento ou assinatura
                vinculada. Autorizar novo aceite após a verificação automática.
              </label>
            )}
          </>
        ) : (
          <>
            {checkout ? (
              <p>
                O link deixará de funcionar no Psique. Uma nova contratação só ficará disponível
                depois da confirmação de que o checkout foi encerrado sem pagamento.
              </p>
            ) : (
              <>
                <div className="billPlan">
                  <div>
                    <small>Data de corte</small>
                    <strong>{date(day)}</strong>
                  </div>
                  <div>
                    <small>Em aberto até o corte</small>
                    <strong>{money(a.balance)}</strong>
                  </div>
                </div>
                <p>
                  {a.paid_until
                    ? 'O último período pago termina no início de ' + date(a.paid_until) + '.'
                    : 'Nenhum período pago confirmado.'}{' '}
                  Pendências anteriores podem restringir novos cadastros e agendamentos. O portal e
                  os atendimentos existentes continuam disponíveis.
                </p>
                <p>
                  Mensalidades devidas até a data de corte permanecem em aberto. Vamos conferir as
                  cobranças futuras no Asaas. Uma cobrança em processamento pode ser concluída. Não
                  há reembolso automático.
                </p>
              </>
            )}
            <label className="teamConsent">
              <input
                type="checkbox"
                required
                checked={agree}
                onChange={(e) => check(e.target.checked)}
              />
              {checkout
                ? 'Quero encerrar este checkout.'
                : 'Quero interromper a renovação mensal e manter as obrigações já assumidas.'}
            </label>
          </>
        )}
        <Feedback error={form.error} />
        <div className="actions">
          <button type="button" disabled={form.pending} onClick={close}>
            Voltar
          </button>
          <button className="primary" disabled={form.pending || (!admin && !agree)}>
            {form.pending
              ? 'Registrando…'
              : admin
                ? 'Registrar revisão'
                : checkout
                  ? 'Confirmar encerramento'
                  : 'Confirmar cancelamento'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
function Renewal({ data, reload }: { data: Finance; reload: () => void }) {
  const a = data.accounts[0]
  const scheduled = a.renewal
  const today = a.billing_today ?? data.today
  const [open, show] = useState(false)
  const [id] = useState(() => crypto.randomUUID())
  const [method, choose] = useState<keyof typeof methods>(
    a.method === 'PIX' && data.directPix ? 'PIX' :
      a.method === 'CREDIT_CARD' && data.card ? 'CREDIT_CARD' : 'BOLETO',
  )
  const [accepted, accept] = useState(false)
  const notify = useToast()
  const form = useForm(
    scheduled ? 'subscription/renewal/cancel' : 'subscription/renewal',
    () => {
      show(false)
      notify(scheduled ? 'Agendamento cancelado.' : 'Reativação agendada.')
      reload()
    },
    'POST',
    scheduled ? { id: scheduled.id } : {
      id, ticket: a.ticket, method, due: a.paid_until, ...data.price,
      consent: accepted ? 'renew-monthly-v1' : undefined,
    },
  )
  const start = useForm('subscription/renewal/start', reload, 'POST', { id: scheduled?.id })
  function toggle(visible: boolean) {
    accept(false)
    show(visible)
  }
  if (scheduled) {
    const late = scheduled.due < today
    const card = scheduled.method === 'CREDIT_CARD'
    return (
      <div className="offerInfo">
        <h3>{late ? 'Reativação não concluída' : 'Próxima mensalidade'}</h3>
        <p>{money(scheduled.cents)} por mês · {methods[scheduled.method]} · Primeiro vencimento em {date(scheduled.due)}.</p>
        {late ? (
          <p>O prazo passou sem emissão. Cancele o agendamento e confira a nova proposta.</p>
        ) : card ? (
          <p>Volte no vencimento para concluir o pagamento no checkout do Asaas.</p>
        ) : (
          <p>A fatura será solicitada no vencimento. Pague cada mensalidade no Asaas.</p>
        )}
        {scheduled.retrying && !late && <p role="status">Aguardando conferência da assinatura anterior.</p>}
        {scheduled.due === today && data.enabled && (
          <form onSubmit={start.submit}>
            <Feedback error={start.error} />
            <button className="primary" disabled={start.pending || form.pending}>
              {card ? 'Solicitar checkout do Asaas' : 'Verificar emissão'}
            </button>
          </form>
        )}
        <button className="secondary" disabled={start.pending} onClick={() => toggle(true)}>Cancelar agendamento</button>
        {open && (
          <Modal title="Cancelar agendamento?" subtitle={a.name} close={() => toggle(false)} pending={form.pending}>
            <form onSubmit={form.submit}>
              <p>O período já pago será preservado. A nova assinatura não será iniciada.</p>
              <Feedback error={form.error} />
              <div className="actions">
                <button type="button" onClick={() => toggle(false)} disabled={form.pending}>Voltar</button>
                <button className="primary" disabled={form.pending}>Confirmar cancelamento</button>
              </div>
            </form>
          </Modal>
        )}
      </div>
    )
  }
  if (!a.paid_until || a.paid_until <= today || a.stop_kind !== 'subscription' ||
      a.stopping !== 'stopped' || a.failed || !data.price) return null
  const due = date(a.paid_until)
  return (
    <div className="offerInfo">
      <p>Se reativar agora, o novo ciclo começa em <strong>{due}</strong>. Nenhuma cobrança hoje.</p>
      <button className="primary" onClick={() => toggle(true)}>Reativar assinatura</button>
      {open && (
        <Modal title="Reativar assinatura" subtitle={a.name} close={() => toggle(false)} pending={form.pending}>
          <form onSubmit={form.submit}>
            <div className="billPlan">
              <div><small>Mensalidade</small><strong>{money(data.price.cents)}</strong></div>
              <div><small>Primeiro vencimento</small><strong>{due}</strong></div>
            </div>
            <p>Você mantém o período pago. A nova assinatura começa em {due} com o mesmo pagador{a.payer_name ? ' · ' + a.payer_name : ''}.</p>
            <label>Forma de pagamento
              <select value={method} disabled={form.pending} onChange={(e) => {
                choose(e.target.value as keyof typeof methods)
                accept(false)
              }}>
                <option value="BOLETO">Boleto</option>
                {data.directPix && <option value="PIX">Pix</option>}
                {data.card && <option value="CREDIT_CARD">Cartão de crédito</option>}
              </select>
            </label>
            {method === 'CREDIT_CARD' ? (
              <p>Volte em {due} para informar o cartão no checkout do Asaas. Depois da confirmação, as cobranças serão automáticas.</p>
            ) : (
              <p>A primeira fatura será solicitada em {due}. Pague por {methods[method]} a cada mês, sem débito automático. Pagamentos avulsos não renovam o plano.</p>
            )}
            {a.can_schedule ? (
              <label className="teamConsent">
                <input type="checkbox" required checked={accepted} disabled={form.pending} onChange={e => accept(e.target.checked)} />
                Aceito a assinatura mensal de {money(data.price.cents)} a partir de {due}.
              </label>
            ) : <p role="status">A confirmação depende da conexão com o Asaas da assinatura anterior.</p>}
            <Feedback error={form.error} />
            <div className="actions">
              <button type="button" disabled={form.pending} onClick={() => toggle(false)}>Voltar</button>
              <button className="primary" disabled={!a.can_schedule || !accepted || form.pending}>
                {form.pending ? 'Agendando…' : 'Agendar reativação'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  )
}

function EndStatus({ account: a }: { account: Membership }) {
  if (a.stop_kind === 'checkout' && a.phase === 'linked')
    return (
      <p>O checkout originou uma assinatura. Confira as faturas antes de cancelar a renovação.</p>
    )
  if (a.stopping !== 'stopped')
    return (
      <p role="status">
        Solicitação registrada em {date(a.cutoff!)}. O encerramento aguarda conferência no Asaas.
        Ainda podem ocorrer cobranças. Atualize a situação antes de prosseguir.
      </p>
    )
  if (a.stop_kind === 'checkout')
    return <p>Checkout encerrado sem pagamento. Para continuar, confirme uma nova contratação.</p>
  if (a.renewal) return <p>A renovação anterior foi cancelada em {date(a.cutoff!)}. O histórico de pagamentos foi preservado.</p>
  return (
    <>
      <p>
        Renovação cancelada com corte em {date(a.cutoff!)}.{' '}
        {a.paid_until
          ? 'O último período pago termina no início de ' + date(a.paid_until) + '.'
          : 'Nenhum período pago vigente.'}
      </p>
      {a.balance > 0 && <p>Pendências até o cancelamento · {money(a.balance)}. Quitá-las não reativa o plano.</p>}
    </>
  )
}
function OrderStatus({
  account: a,
  refresh,
  waiting,
  enabled,
}: {
  account: Membership
  refresh: () => void
  waiting: boolean
  enabled: boolean
}) {
  const expired = ['EXPIRED', 'CANCELED'].includes(a.checkout_state ?? '')
  const current = a.invoices.filter((i) => !i.previous)
  const pending = a.initial_invoice && canPay(a.initial_invoice) ? a.initial_invoice : current.find((i) => i.initial && canPay(i))
  return (
    <div className="offerInfo">
      {a.method && <p>Forma de pagamento · {methods[a.method]}</p>}
      {a.payer_name && (
        <p>
          Pagador · {a.payer_name} ({a.payer_type})
        </p>
      )}
      {a.stopping ? (
        <EndStatus account={a} />
      ) : a.checkout ? (
        <>
          <p>
            Conclua no Asaas até {new Date(a.checkout_expires!).toLocaleString('pt-BR')}. O acesso
            depende da confirmação da fatura.
          </p>
          <a className="button primary" href={'/api/subscription/checkout/' + a.checkout}>
            Abrir checkout do Asaas <ExternalLink />
          </a>
        </>
      ) : a.phase === 'rejected' ? (
        <p>
          O Asaas cadastrou o pagador, mas recusou a contratação. Nenhuma fatura foi gerada.
          {a.method === 'PIX'
            ? ' Escolha outro meio em uma nova contratação; Pix não foi aceito.'
            : ' Consulte o suporte antes de tentar novamente.'}
        </p>
      ) : a.status && a.status !== 'ACTIVE' ? (
        <p>Recorrência encerrada ou inativa. Confira as pendências abaixo.</p>
      ) : a.converted ? (
        <p>Primeira mensalidade confirmada.</p>
      ) : pending && !a.failed ? (
        <a className="button primary" href={invoicePath(pending)}>
          Pagar no Asaas <ExternalLink />
        </a>
      ) : (a.current_has_other ?? current.some((i) => i.state === 'other')) ? (
        <p>
          Pagamento sem confirmação vigente. Confira o histórico e solicite revisão antes de
          prosseguir.
        </p>
      ) : expired ? (
        <p>
          Checkout expirado ou cancelado. Confira o estado da assinatura antes de solicitar uma nova
          contratação ao suporte.
        </p>
      ) : (
        a.method && (
          <p>
            {a.failed
              ? 'A solicitação aguarda conciliação. Não repita a contratação.'
              : a.method === 'CREDIT_CARD'
                ? 'Aguardando confirmação da assinatura e do pagamento pelo Asaas.'
                : 'Aguardando a primeira fatura do Asaas. Atualize a situação em alguns instantes.'}
          </p>
        )
      )}
      {enabled && a.phase !== 'rejected' && (
        <button className="secondary" disabled={waiting} onClick={refresh}>
          <RefreshCw />
          {waiting ? 'Atualizando…' : 'Atualizar situação'}
        </button>
      )}
    </div>
  )
}
function State({ account: a }: { account: Membership }) {
  const text = a.renewal ? 'Reativação programada' : a.stopping
    ? a.stopping === 'stopped'
      ? 'Encerrada'
      : a.stop_kind === 'checkout' && a.phase === 'linked'
        ? 'Conferir assinatura'
        : 'Encerramento pendente'
    : a.method && a.status === 'ACTIVE' && !a.converted
      ? 'Pagamento não confirmado'
      : a.status
        ? status[a.status]
        : a.trial?.state === 'active'
          ? 'Em avaliação'
          : a.phase === 'rejected'
            ? 'Recusada'
            : a.phase
              ? 'Em confirmação'
              : 'Sem assinatura'
  return (
    <div className="subscriptionState">
      <span
        className={
          'badge' +
          (a.status === 'ACTIVE' && a.stop_kind !== 'subscription' && (!a.method || a.converted)
            ? ''
            : ' off')
        }
      >
        {text}
      </span>
      {a.billing_blocked && <span className="badge cancelled">Novas entradas restritas</span>}
      {!a.billing_blocked && a.grace_until && <span className="badge off">Em carência</span>}
      {!a.active && <small>Suspensão manual</small>}
      {a.failed && (
        <small role="alert">
          {a.phase === 'rejected'
            ? 'Contratação recusada pelo Asaas.'
            : 'Conciliação pendente. Confira o Asaas antes de prosseguir.'}
        </small>
      )}
    </div>
  )
}
function SummaryCard({ title, value, tone = '' }: { title: string; value: string; tone?: string }) {
  return (
    <div className={'card indicator ' + tone}>
      <h2>{title}</h2>
      <strong>{value}</strong>
    </div>
  )
}
function Invoices({ admin, revision }: { admin:boolean; revision:number }) {
  const list=useListPage<'all'|Bill['state']>('all')
  const [search,searchFor]=useState('')
  const {data,error}=useData<BillingInvoicePage>('subscription/history?'+list.query,revision,true)
  const shown=data?.items??[]
  const sum=(state:Bill['state'])=>money(data?.totals[state]??0)
  return (
    <>
      <div className="row billHead">
        <div>
          <h2>Faturas da plataforma</h2>
          <p>Histórico de mensalidades do Psique.</p>
        </div>
        <div className="agendaTabs" role="group" aria-label="Filtrar faturas">
          {([['all','Todas'],['paid','Recebidas'],['open','Pendentes'],['late','Vencidas'],['review','Em revisão'],['removed','Canceladas'],['other','Outras']] as const).map(([key,text])=>(
          <button key={key} aria-pressed={list.filter===key} onClick={()=>list.apply(list.search,key)}>{text}</button>))}
        </div>
      </div>
      {admin&&<form className="adminListControls" onSubmit={e=>{e.preventDefault();list.apply(search,list.filter)}}>
        <label className="field">Buscar consultório nas faturas<input type="search" value={search} maxLength={254} onChange={e=>searchFor(e.target.value)} placeholder="Nome, e-mail ou CRP"/></label>
        <button className="secondary">Buscar faturas</button>
      </form>}
      {!data ? <Load error={error}/> : <>
      <p>Totais de todo o histórico, independentemente do filtro e da página. Recebidas: {data.counts.paid} · Pendentes: {data.counts.open} · Vencidas: {data.counts.late} · Em revisão: {data.counts.review} · Canceladas: {data.counts.removed} · Outras: {data.counts.other}.</p>
      <div className="indicators billTotals">
        <SummaryCard title="Recebido" value={sum('paid')} tone="paid" />
        <SummaryCard title="Pendente" value={sum('open')} tone="pending" />
        <SummaryCard title="Vencido" value={sum('late')} tone="overdue" />
      </div>
      <section className="card billTable">
        {!shown.length ? (
          <p className="empty">
            Nenhuma fatura {list.filter === 'all' ? 'até o momento' : 'neste filtro'}.
          </p>
        ) : (
          <table aria-label="Faturas da plataforma">
            <thead>
              <tr>
                <th>{admin ? 'Consultório' : 'Referência'}</th>
                <th>Vencimento</th>
                <th>Valor</th>
                <th>Situação</th>
                {!admin && <th>Ações</th>}
              </tr>
            </thead>
            <tbody>
              {shown.map((i) => (
                <tr key={i.id}>
                  <td>
                    <strong>{admin ? i.person : 'Mensalidade Psique'}</strong>
                    {i.previous && <small>Contrato anterior</small>}
                    {i.contracted_method && (
                      <small>
                        Contratado: {methods[i.contracted_method]}
                        {i.settlement_method && i.settlement_method !== i.contracted_method
                          ? ' · Liquidado via ' + methods[i.settlement_method]
                          : ''}
                      </small>
                    )}
                    {admin && i.crp && <small>CRP {i.crp}</small>}
                  </td>
                  <td data-label="Vencimento">{date(i.due)}</td>
                  <td data-label="Valor">{money(i.cents)}</td>
                  <td>
                    <span
                      className={
                        'badge ' +
                        (i.state === 'paid' ? '' : i.state === 'late' ? 'cancelled' : 'off')
                      }
                    >
                      {i.state === 'other' && i.refund_state ? ({partial:'Estorno parcial',full:'Estornada',pending:'Estorno pendente'})[i.refund_state] : label[i.state]}
                    </span>
                    {(i.refunded_cents??0)>0 && <small>Devolução comprovada: {money(i.refunded_cents!)}.</small>}
                    {i.refund_pending && <small>Estorno ainda em análise.</small>}
                    {i.review_reason && <small>{reviewReason[i.review_reason]} Confira no Asaas e atualize a situação.</small>}
                    {i.recorded_state && <small>Último registro confirmado: {label[i.recorded_state]}.</small>}
                  </td>
                  {!admin && (
                    <td>
                      {canPay(i) ? (
                        <a
                          className="button secondary"
                          target="_blank"
                          rel="noreferrer"
                          href={invoicePath(i)}
                        >
                          <ExternalLink />
                          Abrir fatura
                        </a>
                      ) : i.state === 'paid' && i.viewable ? (
                        <a
                          className="button secondary"
                          target="_blank"
                          rel="noreferrer"
                          href={invoicePath(i) + '/paid'}
                        >
                          <ExternalLink />
                          Ver fatura paga
                        </a>
                      ) : i.state === 'open' || i.state === 'late' ? (
                        <small>Link indisponível</small>
                      ) : null}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <ListNavigation page={list.page} cursor={data.next_cursor} next={list.next} previous={list.previous}/></>}
    </>
  )
}

export function Billing({
  admin,
  onNotice,
  onAccount,
}: {
  admin: boolean
  onNotice?: () => void
  onAccount?: (a: Membership) => void
}) {
  const [version, reload] = useState(0)
  const list=useListPage<'all'|'active'|'inactive'|'restricted'>('all')
  const { data, setData, error } = useData<Finance>(admin?'subscription?'+list.query:'subscription', version, true)
  useEffect(() => {
    if (data?.accounts[0] && !admin) {
      onAccount?.(data.accounts[0])
      onNotice?.()
    }
  }, [data])
  const [editingPolicy, editPolicy] = useState<BillingPolicy>()
  const [decision, decide] = useState<Decision>()
  const [order, select] = useState<Finance>()
  const [payment, setPayment] = useState<{ ticket: string; until: number }>()
  // Só o aceite nesta tela inicia a navegação. Voltar do Asaas não reabre a fatura.
  useEffect(() => {
    const account = data?.accounts[0]
    if (!payment || !account || account.ticket !== payment.ticket) return
    if (
      account.failed ||
      account.stopping ||
      account.status !== 'ACTIVE' ||
      account.method === 'CREDIT_CARD' ||
      Date.now() >= payment.until ||
      document.hidden
    ) {
      setPayment(undefined)
      return
    }
    const first = account.initial_invoice ?? account.invoices.find((i) => i.initial && !i.previous)
    if (first && (canPay(first) || first.state !== 'open')) {
      setPayment(undefined)
      if (canPay(first)) window.location.assign(invoicePath(first))
      return
    }
    // A emissão pode chegar pelo webhook depois da assinatura. Só releia o painel.
    let active = true
    const timer = window.setTimeout(async () => {
      try {
        const updated = await api<Finance>('subscription')
        if (active) setData(updated)
      } catch {
        if (active) setPayment(undefined)
      }
    }, 2000)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [payment, data, setData])
  const [working, busy] = useState(false)
  const [failure, fail] = useState('')
  const notify = useToast()
  function finish(confirmed: boolean) {
    select(undefined)
    fail('')
    notify(
      confirmed
        ? 'Assinatura conciliada com o Asaas.'
        : 'Confira a situação da assinatura antes de prosseguir.',
      confirmed ? 'success' : 'info',
    )
    reload((v) => v + 1)
  }
  async function sync(a: Membership) {
    busy(true)
    fail('')
    try {
      const result = await api<{ confirmed: boolean }>(
        admin ? resource(a) + '/sync' : 'subscription/sync',
        {},
      )
      if (admin) finish(result.confirmed)
      else {
        if (result.confirmed) notify('Situação atualizada.')
        else notify('Aguardando conciliação do Asaas.', 'info')
        reload((v) => v + 1)
      }
    } catch (e) {
      fail(message(e))
    } finally {
      busy(false)
    }
  }
  if (!data) return <Load error={error} />
  const a = data.accounts[0]
  return (
    <>
      {decision && (
        <EndDialog
          decision={decision}
          close={() => decide(undefined)}
          done={() => {
            decide(undefined)
            notify(
              admin
                ? 'Revisão registrada. Confira a situação atual.'
                : 'Pedido registrado. Confira a situação abaixo.',
            )
            reload((v) => v + 1)
          }}
        />
      )}
      {order && (
        <Order
          offer={order}
          close={() => select(undefined)}
          finish={({ confirmed, rejected, ticket }) => {
            select(undefined)
            if (rejected)
              notify('Contratação recusada pelo Asaas. Nenhuma fatura foi gerada.', 'info')
            else if (confirmed && ticket) {
              setPayment({ ticket, until: Date.now() + 12000 })
              notify('Assinatura criada. Aguardando a fatura do Asaas.', 'info')
            } else notify('Aguardando confirmação do Asaas. Confira a situação abaixo.', 'info')
            reload((v) => v + 1)
          }}
        />
      )}
      <Feedback error={failure || error} />
      {data.sandbox && (
        <p className="notice">Ambiente de testes do Asaas. Use apenas dados fictícios.</p>
      )}
      {!data.enabled && (
        <p className="notice">
          O Asaas da plataforma ainda não está configurado. Criação e pagamento indisponíveis.
        </p>
      )}
      {admin ? (
        <>
          <div className="indicators billTotals">
            <SummaryCard title="MRR" value={money(data.mrr ?? 0)} />
            <SummaryCard
              title="Assinaturas ativas"
              value={String(data.totals?.active??0)}
            />
            <SummaryCard
              title="Com restrições"
              value={String(data.totals?.restricted??0)}
            />
          </div>
          <PlanEditor
            data={data}
            done={(msg) => {
              notify(msg)
              reload((v) => v + 1)
            }}
          />
          {data.policy && (
            <section className="card row billHead">
              <div>
                <h2>Carência da assinatura</h2>
                <p>
                  {data.policy.grace_days} {data.policy.grace_days === 1 ? 'dia' : 'dias'} ·
                  Reincidência a partir de {data.policy.threshold}{' '}
                  {data.policy.threshold === 1 ? 'atraso' : 'atrasos'} em {data.policy.cycles}{' '}
                  {data.policy.cycles === 1 ? 'ciclo' : 'ciclos'}.
                </p>
                <p>
                  {data.policy.reduced_days === null
                    ? 'Sem redução para reincidentes.'
                    : 'Carência de ' +
                      data.policy.reduced_days +
                      (data.policy.reduced_days === 1 ? ' dia' : ' dias') +
                      ' para reincidentes.'}{' '}
                  {data.policy.starts_on &&
                    'Vigência a partir de ' + date(data.policy.starts_on) + '.'}
                </p>
              </div>
              <button className="secondary" onClick={() => editPolicy(data.policy)}>
                Editar carência
              </button>
              {editingPolicy && (
                <PolicyDialog
                  rule={editingPolicy}
                  close={() => editPolicy(undefined)}
                  saved={() => {
                    editPolicy(undefined)
                    notify('Regra salva para vencimentos a partir de amanhã.')
                    reload((v) => v + 1)
                  }}
                />
              )}
            </section>
          )}
          <section className="card billTable">
            <div className="sectionTitle">
              <h2>Assinaturas mensais</h2>
              <p>
                O MRR soma assinaturas ativas, inclusive em atraso. Novos contratos entram após a
                primeira mensalidade confirmada.
              </p>
            </div>
            <ListControls list={list} label="consultório na assinatura" filters={ [['all','Todas'],['active','Ativas'],['inactive','Sem assinatura ativa'],['restricted','Com restrições']] }/>
            {data.accounts.length === 0 ? (
              <p className="empty">As assinaturas dos consultórios aparecerão aqui.</p>
            ) : (
              <table aria-label="Assinaturas mensais">
                <thead>
                  <tr>
                    <th>Profissional</th>
                    <th>Mensalidade</th>
                    <th>Assinatura</th>
                    <th>Ação</th>
                  </tr>
                </thead>
                <tbody>
                  {data.accounts.map((a) => (
                    <tr key={a.psychologist_id}>
                      <td>
                        <strong>{a.name}</strong>
                        <small>
                          {a.crp && 'CRP ' + a.crp + ' · '}
                          Plano mensal Psique
                        </small>
                      </td>
                      <td data-label="Mensalidade">
                        {a.cents ? money(a.cents) : '—'}
                        {!a.stopping && a.next_due && (
                          <small>Vencimento em {date(a.next_due)}</small>
                        )}
                        {a.anchor && <small>Primeiro vencimento · {date(a.anchor)}</small>}
                      </td>
                      <td>
                        <State account={a} />
                        {a.adjustment && (
                          <small>
                            Reajuste v{a.adjustment.version} · {rateLabels[a.adjustment.stage]} ·{' '}
                            {date(a.adjustment.first_due)}
                          </small>
                        )}
                        {a.phase && (
                          <small>
                            {a.recurring ? 'Reincidente · ' : ''}
                            {a.late_count}{' '}
                            {a.late_count === 1 ? 'ciclo com atraso' : 'ciclos com atraso'}
                          </small>
                        )}
                      </td>
                      <td>
                        {!a.phase || a.phase === 'rejected' ? (
                          <small>Contratação pelo titular</small>
                        ) : (
                          <button
                            className="secondary"
                            disabled={working || !data.enabled}
                            onClick={() => sync(a)}
                          >
                            <RefreshCw />
                            Conciliar
                          </button>
                        )}
                        {data.enabled &&
                          a.review_reference &&
                          a.ticket &&
                          (a.failed ||
                            a.stopping === 'review' ||
                            a.phase === 'confirming' ||
                            a.review) && (
                            <button
                              className="secondary"
                              disabled={working}
                              onClick={() => decide({ account: a, day: data.today, admin })}
                            >
                              Revisar
                            </button>
                          )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <ListNavigation page={list.page} cursor={data.accounts_cursor} next={list.next} previous={list.previous}/>
          </section>
        </>
      ) : (
        a && (
          <>
            <AdjustmentCard
              data={data}
              done={(msg) => {
                notify(msg)
                reload((v) => v + 1)
              }}
            />
            <section className="card">
              <div className="sectionTitle row billHead">
                <div className="person">
                  <span className="icon">
                    <CreditCard />
                  </span>
                  <div>
                    <h2>Plano mensal Psique</h2>
                    <p>Assinatura mensal do Psique</p>
                  </div>
                </div>
                <State account={a} />
              </div>
              <div className="integrationBody">
                {a.phase ? (
                  <div className="billPlan">
                    <div>
                      <small>Mensalidade</small>
                      <strong>{money(a.cents!)}</strong>
                    </div>
                    {!a.stopping && a.phase !== 'rejected' && a.next_due && (
                      <div>
                        <small>Vencimento do plano</small>
                        <strong>{date(a.next_due)}</strong>
                      </div>
                    )}
                  </div>
                ) : (
                  <Offer data={data} open={() => select(data)} />
                )}
                {a.phase && (
                  <OrderStatus
                    account={a}
                    enabled={data.enabled}
                    waiting={working}
                    refresh={() => void sync(a)}
                  />
                )}
                {a.cancellable && data.enabled && (
                  <div className="offerInfo">
                    {a.cancellable === 'subscription' && (
                      <p>
                        Para trocar o meio de pagamento, cancele a renovação e agende a reativação
                        para o fim do período pago. A troca direta de cartão está indisponível.
                        Nunca informe o cartão ao Psique.
                      </p>
                    )}
                    <button
                      className="secondary"
                      disabled={working}
                      onClick={() => decide({ account: a, day: data.today, admin })}
                    >
                      {a.cancellable === 'subscription'
                        ? 'Cancelar renovação'
                        : 'Encerrar checkout'}
                    </button>
                  </div>
                )}
                {(a.renewal || a.stopping === 'stopped') && (
                  <Renewal key={a.renewal?.id ?? [a.ticket, a.paid_until, data.price?.version, data.enabled].join('/')} data={data} reload={() => reload(v => v + 1)} />
                )}
                {a.renewable && (
                  <>
                    <h3>Nova contratação</h3>
                    <Offer data={data} open={() => select(data)} />
                  </>
                )}
                {a.synced_at && (
                  <small>
                    Última atualização em{' '}
                    {new Date(a.synced_at).toLocaleString('pt-BR', {
                      dateStyle: 'short',
                      timeStyle: 'short',
                    })}
                    .
                  </small>
                )}
              </div>
            </section>
          </>
        )
      )}
      <Invoices admin={admin} revision={version} />
    </>
  )
}

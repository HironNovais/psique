import { receiptLabels } from '../server/payment-options.ts'
import { modeLabels } from '../server/patient-options.ts'
import { formatCpf, formatCnpj } from './document-mask.ts'
import { validTaxId } from '../server/tax-id.ts'
import { useToast } from './toast.tsx'
import { useState, useEffect } from 'react'
import { Plus, QrCode, Barcode, CreditCard } from 'lucide-react'
import { usePages } from './paging.ts'
import type { Charge, ChargeList, ClinicCharge, ChargeChoice, ChargeDashboard, Page } from '../contracts.ts'
type ChargeSearch = {query:string;selected?:string;searching:boolean;matches:{id:string}[];more:boolean;status:string}
import {
  api,
  Feedback,
  Load,
  message,
  Modal,
  useData,
  useForm,
  chargeFragment,
  localMail,
} from './common.tsx'

export const money = (cents: number) =>
  (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const day = (value: string) => value.slice(0, 10).split('-').reverse().join('/')
const session = (value: string) => day(value) + ' · ' + value.slice(11)
export const unpaid = (item: Charge) => item.state === 'open' || item.state === 'late'
export const total = (items: Charge[]) => money(items.reduce((sum, c) => sum + c.cents, 0))
const states = {
  confirmed: 'Confirmado',
  review: 'Em revisão',
  stopping: 'Retirada pendente',
  refunded: 'Estornado',
  dispute: 'Em análise',
  paid: 'Recebido',
  open: 'Pendente',
  late: 'Vencido',
  cancelled: 'Cancelado',
  confirming: 'Em verificação',
}
const filters = ['paid', 'open', 'late'] as const
function Status({ state, portal = false }: { state: Charge['state']; portal?: boolean }) {
  const color =
    state === 'paid'
      ? ''
      : state === 'late' || (state === 'open' && portal)
        ? 'cancelled'
        : state === 'cancelled'
          ? 'scheduled'
          : 'off'
  return (
    <span className={'badge ' + color}>{portal && state === 'paid' ? 'Pago' : states[state]}</span>
  )
}

type Result = {
  state?: Charge['state']
  hosted?: boolean
  queued?: boolean
  pending?: boolean
  paid?: boolean
  manual?: boolean
}
function NewCharge({
  hosted,
  data,
  close,
  saved,
  search,
}: {
  hosted: boolean
  data: ChargeList
  search: ChargeSearch
  close: () => void
  saved: (res: Result) => void
}) {
  const [query,searchFor]=useState(search.query)
  const choices=usePages<ChargeChoice,Page<ChargeChoice>>('charges/choices/page',{search:query,patient_id:search.selected,limit:25})
  const available=choices.data?.items??[]
  const [selected,select]=useState<string>()
  const item=available.find(c=>c.appointment_id===selected)??available[0]

  const manual = !data.simulation && !hosted
  const [approved, approve] = useState(false)
  const form = useForm<Result>(
    hosted ? 'receiver/charges' : manual ? 'charges/manual' : 'charges',
    saved,
    'POST',
    {
      ...(hosted ? { ...data.receiver, contact_revision: item?.contact_revision } : {}),
      appointment_id: item?.appointment_id,
      patient_id: item?.patient_id,
      revision: item?.revision,
    },
  )
  return (
    <Modal
      title={hosted ? 'Fatura Asaas' : manual ? 'Lançamento manual' : 'Nova cobrança'}
      subtitle={
        hosted
          ? data.receiver?.environment === 'sandbox'
            ? 'Sandbox · Sem pagamento real.'
            : 'Produção · O valor será cobrado na conta do consultório.'
          : manual
            ? 'Registre um valor a receber ou já recebido fora do Psique. O paciente verá o lançamento no extrato.'
            : 'Simulação local · Sem envio externo ou movimentação de dinheiro.'
      }
      close={close}
      pending={form.pending}
    >
      {!search.selected && <div className="field">
        <label htmlFor="charge-appointment-search">Buscar paciente para cobrar</label>
        <input id="charge-appointment-search" type="search" value={query} onChange={e=>{searchFor(e.target.value);select(undefined);approve(false)}} />
      </div>}
      <Feedback error={choices.error}/>
      {!choices.data ? <Load error={choices.error}/> : !available.length ? (
        <div className="bookingHelp">
          <p>Nenhuma consulta disponível para cobrar.</p>
          <a href="/painel/agenda">Ver agenda</a>
        </div>
      ) : (
        <form
          onSubmit={form.submit}
          noValidate
          onChange={(e) => {
            if (hosted && e.target.getAttribute('name') !== 'consent') approve(false)
          }}
        >
          <div className="field">
            <label htmlFor="appointment">Paciente e consulta</label>
            <select
              id="appointment"
              value={item?.appointment_id ?? ''}
              onChange={(e) => select(e.target.value)}
            >
              {!item && <option value="">Selecione outra consulta</option>}
              {available.map((c) => (
                <option key={c.appointment_id} value={c.appointment_id}>
                  {c.name} · {session(c.session)}{c.professional_name && ' · ' + c.professional_name}
                </option>
              ))}
            </select>
            {choices.data.next_cursor && <button type="button" className="secondary" disabled={choices.pending} onClick={choices.next}>
              {choices.pending?'Buscando…':'Mais consultas'}
            </button>}
            {item && (
              <small>
                {item.name} · {session(item.session)}{item.professional_name && ' · ' + item.professional_name}
              </small>
            )}
          </div>
          <div className="pair">
            <div key={item?.appointment_id}>
              {form.field('amount', 'Valor (R$)', {
                inputMode: 'decimal',
                defaultValue:
                  item?.fee_cents == null
                    ? ''
                    : (item.fee_cents / 100).toFixed(2).replace('.', ','),
              })}
            </div>
            {form.field('due', 'Vencimento', {
              type: 'date',
              min: manual ? undefined : data.today,
              defaultValue: data.today,
            })}
          </div>
          {form.field('method', 'Forma de pagamento', {
            choices: (
              <>
                <option value="pix">Pix</option>
                <option value="boleto">Boleto</option>
                <option value="card">Cartão</option>
                {manual && (
                  <>
                    <option value="cash">Dinheiro</option>
                    <option value="bank_transfer">Transferência</option>
                  </>
                )}
              </>
            ),
          })}
          {hosted ? (
            <>
              <div className="pair" key={item?.appointment_id}>
                {form.field('payer', 'Nome do pagador', {
                  autoComplete: 'off',
                  maxLength: 100,
                  placeholder: 'Nome civil ou razão social',
                })}
                <div className="field">
                  <label htmlFor="receiver-document">CPF ou CNPJ do pagador</label>
                  <input
                    id="receiver-document"
                    name="document"
                    maxLength={20}
                    autoComplete="off"
                    required
                    aria-invalid={!!form.errors.document}
                    aria-describedby="receiver-document-error"
                    onBlur={(event) => {
                      const input = event.currentTarget
                      const raw = input.value
                        .trim()
                        .replace(/[.\/-]/g, '')
                        .toUpperCase()
                      if (validTaxId(raw))
                        input.value = raw.length === 11 ? formatCpf(raw) : formatCnpj(raw)
                    }}
                    onChange={() => form.clearFieldError('document')}
                  />
                  <small className="error" id="receiver-document-error" aria-live="polite">
                    {form.errors.document?.[0]}
                  </small>
                </div>
              </div>
              <small>
                Informe o nome civil ou a razão social correspondente ao documento. O pagador pode
                ser outra pessoa. Confira se pode compartilhar esses dados com o Asaas e a fatura
                hospedada com o paciente. Cartão somente no Asaas; boleto pode oferecer Pix apenas
                quando a conta do Asaas permitir.
              </small>
              <label className="invoiceConsent">
                <input
                  type="checkbox"
                  name="consent"
                  checked={approved}
                  onChange={(e) => approve(e.target.checked)}
                  value="issue-and-share-v1"
                />
                Conferi o pagador, a consulta e o valor. Tenho autorização para emitir no Asaas e
                compartilhar a fatura, inclusive dados do pagador, com este paciente.
              </label>
              {form.errors.consent && <span className="error">Confirme para emitir a fatura.</span>}
            </>
          ) : manual ? (
            <>
              {form.field('state', 'Situação', {
                choices: (
                  <>
                    <option value="open">A receber</option>
                    <option value="paid">Já recebi o valor integral</option>
                  </>
                ),
              })}
              <small>O registro é definitivo. Não gera boleto, link ou transação no Asaas.</small>
            </>
          ) : (
            <small>
              O paciente com portal ativo receberá o link do extrato na caixa local privada.
              A simulação de pagamento por cartão dispensa os dados do cartão.
            </small>
          )}
          <Feedback error={form.error} />
          <div className="actions">
            <button type="button" className="secondary" onClick={close} disabled={form.pending}>
              Cancelar
            </button>
            <button className="primary" disabled={!item || form.pending}>
              {form.pending
                ? 'Salvando…'
                : hosted
                  ? 'Emitir fatura'
                  : manual
                    ? 'Salvar lançamento'
                    : 'Gerar cobrança'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  )
}

function ManualHistory({
  item,
  close,
  saved,
}: {
  item: ClinicCharge
  close: () => void
  saved: (res: Result) => void
}) {
  const form = useForm<Result>('charges/' + item.id + '/receive', saved, 'POST', {
    cents: item.cents,
    consent: 'received',
  })
  return (
    <Modal
      title="Registro manual"
      subtitle={item.name + ' · ' + session(item.session)}
      pending={form.pending}
      close={close}
    >
      <form onSubmit={form.submit}>
        <h2>
          {money(item.cents)} · {receiptLabels[item.method]}
        </h2>
        <p>Vencimento em {day(item.due)}</p>
        {item.history.map((h) => (
          <div className="bookingHelp" key={h.state}>
            <b>{h.state === 'paid' ? 'Recebimento registrado' : 'Valor a receber'}</b>
            <p>
              {h.author} · {new Date(h.at).toLocaleString('pt-BR')}
            </p>
          </div>
        ))}
        {unpaid(item) && (
          <p>
            Confirme somente se já recebeu o valor integral. A baixa é definitiva e não movimenta
            dinheiro.
          </p>
        )}
        <Feedback error={form.error} />
        <div className="actions">
          <button type="button" className="secondary" onClick={close} disabled={form.pending}>
            Voltar
          </button>
          {unpaid(item) && (
            <button className="primary" disabled={form.pending}>
              Confirmar recebimento
            </button>
          )}
        </div>
      </form>
    </Modal>
  )
}
function Sharing({
  item,
  close,
  saved,
}: {
  item: ClinicCharge
  close: () => void
  saved: () => void
}) {
  const form = useForm('receiver/charges/' + item.id + '/share', saved, 'POST', {
    contact_revision: item.contact_revision,
  })
  return (
    <Modal
      title="Compartilhar fatura"
      subtitle={item.name + ' · ' + session(item.session)}
      pending={form.pending}
      close={close}
    >
      <form onSubmit={form.submit}>
        <h2>
          {money(item.cents)} · {receiptLabels[item.method]}
        </h2>
        <p>
          Confira o cadastro atual do paciente e os dados da fatura no Asaas. O compartilhamento
          permite abrir a fatura original no portal enquanto disponível.
        </p>
        <label className="invoiceConsent">
          <input type="checkbox" required name="consent" value="share-v1" />
          Tenho autorização para compartilhar a fatura e os dados do pagador com este paciente.
        </label>
        <Feedback error={form.error} />
        <div className="actions">
          <button type="button" className="secondary" onClick={close} disabled={form.pending}>
            Voltar
          </button>
          <button className="primary" disabled={form.pending}>
            Confirmar autorização
          </button>
        </div>
      </form>
    </Modal>
  )
}
export type ChargeFeed = { data?: ChargeDashboard; error: string }
export function Charges({
  revision,
  search,
  refresh,
}: {
  revision: number
  search: ChargeSearch
  refresh: () => void
}) {
  const [filter,setFilter]=useState<(typeof filters)[number]>()
  const feed=usePages<ClinicCharge,ChargeList>('charges/page',{filter:filter??'all',search:search.query,patient_id:search.selected,limit:50},revision,true)
  const {data,error}=feed
  const [detail, show] = useState<ClinicCharge>()
  const [withdrawal, setWithdrawal] = useState<ClinicCharge>()
  const [creating, create] = useState<false | 'hosted' | 'default'>(false)
  const [pending, setPending] = useState('')
  const [failure, fail] = useState('')
  const notify = useToast()
  function saved(result: Result, action?: 'read' | 'withdraw' | 'resend') {
    show(undefined)
    setWithdrawal(undefined)
    create(false)
    if (creating) setFilter(undefined)
    fail('')
    if (action === 'withdraw' && result.state === 'cancelled') {
      notify('Retirada confirmada. Emita outra fatura se necessário. O histórico foi preservado.')
    } else if (result.pending) {
      notify(
        action === 'withdraw'
          ? 'Retirada pendente. Concilie antes de emitir outra fatura.'
          : result.hosted
            ? 'Confirmação pendente. Confira a conta e os dados do pagador no Asaas. Use Conciliar ou Retomar; não emita outra fatura enquanto houver dúvida.'
            : 'Aguardando confirmação. Use Conciliar para consultar a reserva sem gerar outra cobrança.',
        'info',
      )
    } else if (action === 'resend' && result.state === 'late' && !result.queued) {
      fail('O aviso não foi enviado. O Asaas não confirmou que esta fatura ainda pode ser paga.')
    } else if (result.hosted) {
      notify(
        !result.queued
          ? 'Situação consultada no Asaas.'
          : localMail
            ? 'Fatura verificada. Aviso do extrato registrado na fila local.'
            : 'Fatura verificada. Aviso do extrato na fila de e-mail.',
      )
    } else if (result.manual) {
      notify(result.paid ? 'Recebimento manual registrado.' : 'Lançamento manual registrado.')
    } else {
      notify(
        result.paid
          ? 'Pagamento simulado confirmado.'
          : result.queued
            ? 'Link do extrato registrado para entrega na caixa local privada.'
            : 'Cobrança simulada registrada. Confira a ativação do portal antes de enviar o link.',
      )
    }
    refresh()
  }
  async function act(item: ClinicCharge, action: 'read' | 'withdraw' | 'resend' = 'resend') {
    if (pending) return
    setPending(item.id)
    try {
      const result = await api<Result>(
        (item.source === 'asaas' ? 'receiver/' : '') +
          'charges/' +
          item.id +
          (action === 'withdraw'
            ? '/withdraw'
            : item.resume
              ? '/resume'
              : action === 'read' || item.state === 'confirming'
                ? '/reconcile'
                : '/resend'),
        action === 'withdraw' ? { confirm: 'withdraw' } : {},
      )
      saved(result, action)
    } catch (e) {
      fail(message(e))
    } finally {
      setPending('')
    }
  }
  const rows = data?.items ?? []
  return (
    <>
      {withdrawal && (
        <Modal
          title="Retirar fatura"
          subtitle={withdrawal.name}
          pending={!!pending}
          close={() => setWithdrawal(undefined)}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void act(withdrawal, 'withdraw')
            }}
          >
            <p>
              O histórico fica no extrato. Só emita outra fatura após a retirada ser confirmada. Se
              já houve pagamento, não haverá substituição.
            </p>
            <Feedback error={failure} />
            <div className="actions">
              <button
                type="button"
                className="secondary"
                disabled={!!pending}
                onClick={() => setWithdrawal(undefined)}
              >
                Voltar
              </button>
              <button type="submit" className="primary" disabled={!!pending}>
                Confirmar retirada
              </button>
            </div>
          </form>
        </Modal>
      )}
      <div className="row billHead chargeHead">
        <div>
          <h2>Controle Financeiro</h2>
          <p>
            {data?.simulation
              ? 'Simulação local · Cobranças de consultas sem pagamentos reais.'
              : data?.receiver
                ? 'Registros manuais e Asaas · ' +
                  (data.receiver.environment === 'sandbox' ? 'Sandbox' : 'Produção')
                : 'Registros manuais · Emissão Asaas indisponível.'}
          </p>
        </div>
        <div className="agendaTabs" role="group" aria-label="Filtrar cobranças">
          {[undefined, ...filters].map((f) => (
            <button key={f ?? 'all'} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {f ? states[f] : 'Todos'}
            </button>
          ))}
        </div>
        {data?.receiver && (
          <button className="primary" onClick={() => create('hosted')}>
            <Plus />
            Fatura Asaas
          </button>
        )}
        <button
          disabled={!data}
          className={data?.receiver ? 'secondary' : 'primary'}
          onClick={() => create('default')}
        >
          <Plus />
          {data?.simulation ? 'Nova cobrança' : 'Novo lançamento'}
        </button>
      </div>
      <Feedback error={failure || error} />
      <section
        className="indicators billTotals chargeTotals"
        aria-label={
          search.searching
            ? 'Totais da busca'
            : data?.simulation
              ? 'Totais simulados'
              : 'Totais do consultório'
        }
      >
        {filters.map((f) => (
          <div
            key={f}
            className={'card indicator ' + { paid: 'paid', open: 'pending', late: 'overdue' }[f]}
          >
            <h2>{states[f]}</h2>
            <strong>{data ? money(data.totals[f].cents) : '—'}</strong>
          </div>
        ))}
      </section>
      <section className="card billTable charges">
        {!data ? <Load error={error}/> : !rows.length ? (
          <p className="empty">{filter ? 'Nenhuma cobrança nesta seleção.' : search.searching && search.status ? search.status : search.searching && (search.selected || (!search.more && search.matches.length===1)) ? 'Paciente sem cobranças.' : search.searching ? 'Nenhuma cobrança para os pacientes encontrados.' : 'Nenhuma cobrança nesta seleção.'}</p>
        ) : (
          <table aria-label="Cobranças de consultas">
            <thead>
              <tr>
                {['Paciente', 'Referência', 'Vencimento', 'Valor', 'Status', 'Ações'].map((t) => (
                  <th key={t}>{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id}>
                  <td>
                    <b>{c.name}</b>
                    {c.professional_name && <small>{c.professional_name}</small>}
                  </td>
                  <td>
                    Sessão · {day(c.session)}
                    <small>
                      {c.session.slice(11)} · {receiptLabels[c.method]}
                      {c.settlement_method && c.settlement_method !== c.method
                        ? ' · Liquidado via ' + receiptLabels[c.settlement_method]
                        : ''}
                      {c.source === 'asaas'
                        ? c.environment === 'sandbox'
                          ? ' · Sandbox'
                          : ' · Asaas'
                        : c.source === 'manual'
                          ? ' · Manual'
                          : ''}
                    </small>
                      {(c.refunded_cents??0)>0 && <small>Devolução comprovada: {money(c.refunded_cents!)}.</small>}
                      {c.refund_pending && <small>Estorno em análise.</small>}
                  </td>
                  <td data-label="Vencimento">{day(c.due)}</td>
                  <td data-label="Valor">
                    <b>{money(c.cents)}</b>
                  </td>
                  <td>
                    <Status state={c.state} />
                  </td>
                  <td>
                    {c.source === 'asaas' ? (
                      !c.connected ? (
                        <small>Confira Integrações</small>
                      ) : (
                        <div className="invoiceActions">
                          {c.state === 'late' && (
                            <small className="invoiceHint">
                              O Asaas confere se a fatura vencida ainda aceita pagamento. Se não
                              aceitar, retire a anterior antes de emitir outra.
                            </small>
                          )}
                          {!c.shared && (unpaid(c) || c.resume) && (
                            <button
                              className="secondary"
                              disabled={!!pending}
                              onClick={() => show(c)}
                            >
                              Compartilhar fatura
                            </button>
                          )}
                          {c.shared && !c.activated && unpaid(c) && (
                            <small>Ative o portal para enviar</small>
                          )}
                          {c.shared && c.activated && unpaid(c) && (
                            <button
                              className="secondary"
                              disabled={!!pending}
                              onClick={() => act(c)}
                            >
                              Reenviar link
                            </button>
                          )}
                          {(unpaid(c) || c.state === 'review') && (
                            <button
                              className="secondary"
                              disabled={!!pending}
                              onClick={() => {
                                fail('')
                                setWithdrawal(c)
                              }}
                            >
                              Retirar fatura
                            </button>
                          )}
                          {(!c.resume || c.shared) && (
                            <button
                              className="secondary"
                              disabled={!!pending}
                              onClick={() => act(c, 'read')}
                            >
                              {pending === c.id
                                ? 'Aguarde…'
                                : c.resume
                                  ? 'Retomar emissão'
                                  : 'Conciliar'}
                            </button>
                          )}
                        </div>
                      )
                    ) : c.source === 'manual' ? (
                      <button className="secondary" onClick={() => show(c)}>
                        {unpaid(c) ? 'Dar baixa' : 'Histórico'}
                      </button>
                    ) : unpaid(c) && !c.activated ? (
                      <small>Aguardando ativação do portal</small>
                    ) : unpaid(c) || c.state === 'confirming' ? (
                      <button className="secondary" disabled={!!pending} onClick={() => act(c)}>
                        {pending === c.id
                          ? 'Aguarde…'
                          : c.state === 'confirming'
                            ? 'Conciliar'
                            : c.sent
                              ? 'Reenviar link (' + c.sent + '×)'
                              : 'Enviar link'}
                      </button>
                    ) : (
                      <small>Sem ações</small>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {data?.next_cursor && <button type="button" className="secondary" disabled={feed.pending} onClick={feed.next}>
          {feed.pending?'Buscando…':'Mais cobranças'}
        </button>}
        {data && <button type="button" className="secondary" disabled={feed.pending} onClick={feed.refresh}>Atualizar cobranças</button>}
      </section>
      {detail?.source === 'asaas' && (
        <Sharing
          item={detail}
          close={() => show(undefined)}
          saved={() => {
            show(undefined)
            fail('')
            notify('Autorização registrada para o cadastro atual.')
            refresh()
          }}
        />
      )}
      {detail?.source === 'manual' && (
        <ManualHistory item={detail} close={() => show(undefined)} saved={saved} />
      )}
      {creating && data && (
        <NewCharge
          hosted={creating === 'hosted'}
          data={data}
          search={search}
          saved={saved}
          close={() => create(false)}
        />
      )}
    </>
  )
}

function Checkout({ id, close, paid }: { id: string; close: () => void; paid: () => void }) {
  const path = 'portal/charges/' + id
  const { data, error } = useData<Charge>(path)
  const form = useForm(path + '/simulate', paid)
  return (
    <Modal
      title={data?.method === 'card' ? 'Checkout simulado' : 'Segunda via'}
      subtitle="Simulação local · Sem valor para pagamento real."
      pending={form.pending}
      close={close}
    >
      {!data ? (
        <div className="bookingHelp">
          <Load error={error} />
        </div>
      ) : (
        <form onSubmit={form.submit}>
          <div>
            <h2>
              {receiptLabels[data.method]} · {money(data.cents)}
            </h2>
            {data.office_name && (
              <p>
                {data.office_name}
                {data.professional && data.professional !== data.office_name && ' · ' + data.professional}
              </p>
            )}
            <p>Sessão de {session(data.session)} {data.zone && '(' + data.zone + ')'}</p>
            <p>Vencimento em {day(data.due)}</p>
          </div>
          <div className="notice">
            {data.method === 'card'
              ? 'O checkout hospedado ainda não está conectado. Nenhum dado de cartão será solicitado.'
              : 'Referência fictícia de ' +
                receiptLabels[data.method] +
                ' · TESTE-' +
                id.slice(0, 8).toUpperCase()}
          </div>
          <Feedback error={form.error} />
          <div className="actions">
            <button type="button" className="secondary" disabled={form.pending} onClick={close}>
              Voltar
            </button>
            <button className="primary" disabled={form.pending}>
              {form.pending ? 'Simulando…' : 'Simular pagamento'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  )
}

export function Statement({
  charges,
  paid,
  simulation,
  hasAsaas, loading, pager,
}: {
  charges: Charge[]
  paid: () => void
  simulation: boolean
  hasAsaas?:boolean
  loading?:boolean
  pager?:React.ReactNode
}) {
  const [selected, select] = useState(() => chargeFragment().slice('#simulacao-'.length))
  useEffect(() => {
    if (chargeFragment()) history.replaceState(null, '', location.pathname)
  }, [])
  return (
    <>
      <div className="portalTitle">
        <h1>Financeiro</h1>
        <p>
          {simulation
            ? 'Extrato e segunda via · Simulação local, sem pagamentos reais.'
            : hasAsaas ?? charges.some((c) => c.source === 'asaas')
              ? 'Faturas no Asaas e registros manuais do consultório.'
              : 'Extrato manual · Combine o pagamento diretamente com o consultório.'}
        </p>
      </div>
      <section className="card billTable statement">
        {loading ? <p role="status">Carregando extrato…</p> : !charges.length ? (
          <p className="empty">Nenhuma cobrança no extrato.</p>
        ) : (
          <table aria-label="Extrato de cobranças">
            <thead>
              <tr>
                {['Descrição', 'Vencimento', 'Valor', 'Status', 'Ação'].map((t) => (
                  <th key={t}>{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {charges.map((c) => {
                const Icon =
                  c.method === 'pix' ? QrCode : c.method === 'boleto' ? Barcode : CreditCard
                return (
                  <tr key={c.id}>
                    <td>
                      <b>Sessão · {day(c.session)}</b>
                      {c.office_name && (
                        <small className="portalPayee">
                          {c.office_name}
                          {c.professional && c.professional !== c.office_name && ' · ' + c.professional}
                        </small>
                      )}
                      <small>
                        {c.session.slice(11)}{c.zone && ' (' + c.zone + ')'} · {modeLabels[c.mode]} · {receiptLabels[c.method]}
                        {c.settlement_method && c.settlement_method !== c.method
                          ? ' · Liquidado via ' + receiptLabels[c.settlement_method]
                          : ''}
                        {c.source === 'asaas'
                          ? c.environment === 'sandbox'
                            ? ' · Sandbox'
                            : ' · Asaas'
                          : ''}
                      </small>
                        {(c.refunded_cents??0)>0 && <small>Devolução comprovada: {money(c.refunded_cents!)}.</small>}
                        {c.refund_pending && <small>Estorno em análise.</small>}
                    </td>
                    <td data-label="Vencimento">{day(c.due)}</td>
                    <td data-label="Valor">
                      <b>{money(c.cents)}</b>
                    </td>
                    <td>
                      <Status state={c.state} portal />
                    </td>
                    <td>
                      {c.source === 'manual' ? (
                        <small>Registro manual</small>
                      ) : c.source === 'asaas' ? (
                        c.shared && unpaid(c) ? (
                          <a
                            className="button primary"
                            href={'/api/portal/invoices/' + c.id}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            <Icon />
                            Pagar no Asaas · {receiptLabels[c.method]}
                          </a>
                        ) : (
                          <small className="invoiceHint">
                            {unpaid(c) ? 'Solicite acesso ao consultório.' : 'Sem ações'}
                          </small>
                        )
                      ) : unpaid(c) ? (
                        <button className="primary" onClick={() => select(c.id)}>
                          <Icon />
                          {c.method === 'card' ? 'Checkout simulado' : '2ª via ' + receiptLabels[c.method]}
                        </button>
                      ) : (
                        <small>Sem ações</small>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </section>
      {pager}
      {simulation && selected && <Checkout id={selected} close={() => select('')} paid={paid} />}
    </>
  )
}

import { useState, useEffect } from 'react'
import { Plus, QrCode, Barcode, CreditCard } from 'lucide-react'
import type { Charge, ChargeList, ClinicCharge } from '../contracts.ts'
import { api, Feedback, Load, message, Modal, useData, useForm, chargeFragment } from './common.tsx'

export const money = (cents: number) =>
  (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const day = (value: string) => value.slice(0, 10).split('-').reverse().join('/')
const session = (value: string) => day(value) + ' · ' + value.slice(11)
export const unpaid = (item: Charge) => item.state === 'open' || item.state === 'late'
export const total = (items: Charge[]) => money(items.reduce((sum, c) => sum + c.cents, 0))
const states = {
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

type Result = { pending: boolean; paid?: boolean }
function NewCharge({
  data,
  close,
  saved,
}: {
  data: ChargeList
  close: () => void
  saved: (res: Result) => void
}) {
  const [selected, select] = useState(data.choices[0]?.appointment_id)
  const item = data.choices.find((c) => c.appointment_id === selected)
  const form = useForm<Result>('charges', saved, 'POST', {
    appointment_id: selected,
    patient_id: item?.patient_id,
    revision: item?.revision,
  })
  return (
    <Modal
      title="Nova cobrança"
      subtitle="Simulação local · Sem envio externo ou movimentação de dinheiro."
      close={close}
      pending={form.pending}
    >
      {!data.choices.length ? (
        <div className="bookingHelp">
          <p>Nenhuma consulta disponível para cobrar.</p>
          <a href="/painel/agenda">Ver agenda</a>
        </div>
      ) : (
        <form onSubmit={form.submit} noValidate>
          <div className="field">
            <label htmlFor="appointment">Paciente e consulta</label>
            <select
              id="appointment"
              value={item ? selected : ''}
              onChange={(e) => select(e.target.value)}
            >
              {!item && <option value="">Selecione outra consulta</option>}
              {data.choices.map((c) => (
                <option key={c.appointment_id} value={c.appointment_id}>
                  {c.name} · {session(c.session)}
                </option>
              ))}
            </select>
            {item && (
              <small>
                {item.name} · {session(item.session)}
              </small>
            )}
          </div>
          <div className="pair">
            <div key={selected}>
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
              min: data.today,
              defaultValue: data.today,
            })}
          </div>
          {form.field('method', 'Forma de pagamento', {
            choices: (
              <>
                <option>Pix</option>
                <option>Boleto</option>
                <option>Cartão</option>
              </>
            ),
          })}
          <small>
            O link do extrato ficará na caixa local privada. O checkout de cartão é simulado e não
            solicita dados.
          </small>
          <Feedback error={form.error} />
          <div className="actions">
            <button type="button" className="secondary" onClick={close} disabled={form.pending}>
              Cancelar
            </button>
            <button className="primary" disabled={!item || form.pending}>
              {form.pending ? 'Gerando…' : 'Gerar cobrança'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  )
}

export type ChargeFeed = { data?: ChargeList; error: string }
export function Charges({
  feed,
  query,
  refresh,
}: {
  feed: ChargeFeed
  query: string
  refresh: () => void
}) {
  const { data, error } = feed
  const [filter, setFilter] = useState<Charge['state']>()
  const [creating, create] = useState(false)
  const [pending, setPending] = useState('')
  const [failure, fail] = useState('')
  const [notice, notify] = useState('')
  function saved(result: Result) {
    create(false)
    if (creating) setFilter(undefined)
    fail('')
    notify(
      result.pending
        ? 'Aguardando confirmação. Use Conciliar para consultar a reserva sem gerar outra cobrança.'
        : result.paid
          ? 'Pagamento simulado confirmado.'
          : 'Link do extrato registrado para entrega na caixa local privada.',
    )
    refresh()
  }
  async function act(item: ClinicCharge) {
    if (pending) return
    setPending(item.id)
    notify('')
    try {
      saved(
        await api<Result>(
          'charges/' + item.id + (item.state === 'confirming' ? '/reconcile' : '/resend'),
          {},
        ),
      )
    } catch (e) {
      fail(message(e))
    } finally {
      setPending('')
    }
  }
  if (!data) return <Load error={error} />
  if (!data.simulation)
    return (
      <section className="card integration">
        <div className="sectionTitle">
          <h2>Controle Financeiro</h2>
          <p>Cobranças de pacientes indisponíveis.</p>
        </div>
        <div className="integrationBody">
          <p>
            O simulador local está desativado. O recebimento pelo Asaas ainda não está disponível.
          </p>
        </div>
      </section>
    )
  const rows = data.items.filter(
    (c) =>
      (!filter || c.state === filter) &&
      c.name.toLocaleLowerCase('pt-BR').includes(query.trim().toLocaleLowerCase('pt-BR')),
  )
  return (
    <>
      <div className="row billHead chargeHead">
        <div>
          <h2>Controle Financeiro</h2>
          <p>Simulação local · Cobranças de consultas sem pagamentos reais.</p>
        </div>
        <div className="agendaTabs" role="group" aria-label="Filtrar cobranças">
          {[undefined, ...filters].map((f) => (
            <button key={f ?? 'all'} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {f ? states[f] : 'Todos'}
            </button>
          ))}
        </div>
        <button className="primary" onClick={() => create(true)}>
          <Plus />
          Nova cobrança
        </button>
      </div>
      <Feedback error={failure || error} />
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <section className="indicators billTotals chargeTotals" aria-label="Totais simulados">
        {filters.map((f) => (
          <div
            key={f}
            className={'card indicator ' + { paid: 'paid', open: 'pending', late: 'overdue' }[f]}
          >
            <h2>{states[f]}</h2>
            <strong>{total(data.items.filter((c) => c.state === f))}</strong>
          </div>
        ))}
      </section>
      <section className="card billTable charges">
        {!rows.length ? (
          <p className="empty">Nenhuma cobrança nesta seleção.</p>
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
                  </td>
                  <td>
                    Sessão · {day(c.session)}
                    <small>
                      {c.session.slice(11)} · {c.method}
                    </small>
                  </td>
                  <td data-label="Vencimento">{day(c.due)}</td>
                  <td data-label="Valor">
                    <b>{money(c.cents)}</b>
                  </td>
                  <td>
                    <Status state={c.state} />
                  </td>
                  <td>
                    {unpaid(c) || c.state === 'confirming' ? (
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
      </section>
      {creating && <NewCharge data={data} saved={saved} close={() => create(false)} />}
    </>
  )
}

function Checkout({ id, close, paid }: { id: string; close: () => void; paid: () => void }) {
  const path = 'portal/charges/' + id
  const { data, error } = useData<Charge>(path)
  const form = useForm(path + '/simulate', paid)
  return (
    <Modal
      title={data?.method === 'Cartão' ? 'Checkout simulado' : 'Segunda via'}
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
              {data.method} · {money(data.cents)}
            </h2>
            <p>Sessão de {session(data.session)}</p>
            <p>Vencimento em {day(data.due)}</p>
          </div>
          <div className="notice">
            {data.method === 'Cartão'
              ? 'O checkout hospedado ainda não está conectado. Nenhum dado de cartão será solicitado.'
              : 'Referência fictícia de ' +
                data.method +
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
}: {
  charges: Charge[]
  paid: () => void
  simulation: boolean
}) {
  const [selected, select] = useState(() => chargeFragment().slice('#simulacao-'.length))
  useEffect(() => {
    if (chargeFragment()) history.replaceState(null, '', location.pathname)
  }, [])
  if (!simulation)
    return (
      <>
        <div className="portalTitle">
          <h1>Financeiro</h1>
          <p>Extrato de cobranças e pagamentos</p>
        </div>
        <p className="card empty">
          Financeiro indisponível. Nenhum pagamento pode ser feito pelo portal.
        </p>
      </>
    )
  return (
    <>
      <div className="portalTitle">
        <h1>Financeiro</h1>
        <p>Extrato e segunda via · Simulação local, sem pagamentos reais.</p>
      </div>
      <section className="card billTable statement">
        {!charges.length ? (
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
                const Icon = { Pix: QrCode, Boleto: Barcode, Cartão: CreditCard }[c.method]
                return (
                  <tr key={c.id}>
                    <td>
                      <b>Sessão · {day(c.session)}</b>
                      <small>
                        {c.session.slice(11)} · {c.mode} · {c.method}
                      </small>
                    </td>
                    <td data-label="Vencimento">{day(c.due)}</td>
                    <td data-label="Valor">
                      <b>{money(c.cents)}</b>
                    </td>
                    <td>
                      <Status state={c.state} portal />
                    </td>
                    <td>
                      {unpaid(c) ? (
                        <button className="primary" onClick={() => select(c.id)}>
                          <Icon />
                          {c.method === 'Cartão' ? 'Checkout simulado' : '2ª via ' + c.method}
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
      {selected && <Checkout id={selected} close={() => select('')} paid={paid} />}
    </>
  )
}

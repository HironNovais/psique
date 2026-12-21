import { useState } from 'react'
import { AlertCircle, CreditCard, ExternalLink, RefreshCw } from 'lucide-react'
import type { Membership, Bill, Finance } from '../contracts.ts'
import { api, Feedback, Load, message, Modal, useData, useForm } from './common.tsx'

const money = (amount: number) =>
  (amount / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const date = (iso: string) => iso.split('-').reverse().join('/')
const label = { paid: 'Recebida', open: 'Pendente', late: 'Vencida', other: 'Outras' }
const status = { ACTIVE: 'Ativa', INACTIVE: 'Inativa', DELETED: 'Removida', EXPIRED: 'Expirada' }
const resource = (person: Membership) => 'admin/subscriptions/' + person.psychologist_id

function Order({
  person,
  today,
  close,
  finish,
}: {
  person: Membership
  today: string
  close: () => void
  finish: (confirmed: boolean) => void
}) {
  const retry = person.phase === 'rejected'
  const form = useForm<{ confirmed: boolean }>(
    resource(person),
    (result) => finish(result.confirmed),
    'POST',
    retry ? { retry: true } : {},
  )
  return (
    <Modal
      title="Criar assinatura"
      subtitle={person.name + ' · ' + person.plan}
      close={close}
      pending={form.pending}
    >
      <form noValidate autoComplete="off" onSubmit={form.submit}>
        {retry ? (
          <p>
            O titular já está cadastrado no Asaas. Revise o valor e a data para solicitar a
            assinatura novamente.
          </p>
        ) : (
          <>
            {form.field('document', 'CPF ou CNPJ do titular', {
              autoComplete: 'off',
              inputMode: 'numeric',
            })}
            <p>
              O documento é enviado ao Asaas para cadastrar o titular e não fica salvo no Psique.
            </p>
          </>
        )}
        {form.field('amount', 'Mensalidade (R$)', {
          placeholder: '0,00',
          inputMode: 'decimal',
          defaultValue: person.cents ? (person.cents / 100).toFixed(2).replace('.', ',') : '',
        })}
        {form.field('due', 'Primeiro vencimento', { type: 'date', min: today })}
        <div className="notice">
          <CreditCard />
          Esta ação solicita uma assinatura mensal no Asaas. O profissional paga pela fatura em
          Minha Assinatura.
        </div>
        <Feedback error={form.error} />
        <div className="actions">
          <button type="button" disabled={form.pending} onClick={close}>
            Cancelar
          </button>
          <button disabled={form.pending} className="primary">
            {form.pending ? 'Solicitando…' : 'Confirmar assinatura'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

function State({ account: a }: { account: Membership }) {
  const text = a.status
    ? status[a.status]
    : a.phase === 'rejected'
      ? 'Recusada'
      : a.phase
        ? 'Em confirmação'
        : 'Sem assinatura'
  return (
    <div className="subscriptionState">
      <span className={'badge' + (a.status === 'ACTIVE' ? '' : ' off')}>{text}</span>
      {a.billing_blocked && <span className="badge cancelled">Clínica bloqueada</span>}
      {!a.active && <small>Suspensão manual</small>}
      {a.failed && (
        <small role="alert">
          {a.phase === 'rejected'
            ? 'Confira os dados do plano.'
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
function Invoices({ accounts, admin }: { accounts: Membership[]; admin: boolean }) {
  const [filter, choose] = useState<'all' | Bill['state']>('all')
  const bills = accounts
    .flatMap((a) => a.invoices.map((i) => ({ ...i, person: a.name, crp: a.crp })))
    .sort((a, b) => b.due.localeCompare(a.due))
  const shown = bills.filter((i) => filter === 'all' || filter === i.state)
  const sum = (state: Bill['state']) =>
    money(bills.reduce((total, i) => total + (i.state === state ? i.cents : 0), 0))
  return (
    <>
      <div className="row billHead">
        <div>
          <h2>Faturas da plataforma</h2>
          <p>Histórico de mensalidades do Psique.</p>
        </div>
        <div className="agendaTabs" role="group" aria-label="Filtrar faturas">
          {(['all', 'paid', 'open', 'late'] as const).map((key, index) => (
            <button key={key} aria-pressed={filter === key} onClick={() => choose(key)}>
              {['Todas', 'Recebidas', 'Pendentes', 'Vencidas'][index]}
            </button>
          ))}
        </div>
      </div>
      <div className="indicators billTotals">
        <SummaryCard title="Recebido" value={sum('paid')} tone="paid" />
        <SummaryCard title="Pendente" value={sum('open')} tone="pending" />
        <SummaryCard title="Vencido" value={sum('late')} tone="overdue" />
      </div>
      <section className="card billTable">
        {!shown.length ? (
          <p className="empty">
            Nenhuma fatura {filter === 'all' ? 'até o momento' : 'neste filtro'}.
          </p>
        ) : (
          <table aria-label="Faturas da plataforma">
            <thead>
              <tr>
                <th>{admin ? 'Psicólogo' : 'Referência'}</th>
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
                    {admin && <small>CRP {i.crp}</small>}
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
                      {label[i.state]}
                    </span>
                  </td>
                  {!admin && (
                    <td>
                      {i.payable ? (
                        <a
                          className="button secondary"
                          target="_blank"
                          rel="noreferrer"
                          href={'/api/subscription/invoices/' + i.id}
                        >
                          <ExternalLink />
                          Abrir fatura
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
    </>
  )
}

export function Billing({ admin }: { admin: boolean }) {
  const [version, reload] = useState(0)
  const { data, error } = useData<Finance>('subscription', version, true)
  const [order, select] = useState<Membership>()
  const [working, busy] = useState(false)
  const [failure, fail] = useState('')
  const [notice, notify] = useState('')
  function finish(confirmed: boolean) {
    select(undefined)
    fail('')
    notify(
      confirmed
        ? 'Assinatura conciliada com o Asaas.'
        : 'Confira a situação da assinatura antes de prosseguir.',
    )
    reload((v) => v + 1)
  }
  async function sync(a: Membership) {
    busy(true)
    notify('')
    fail('')
    try {
      const result = await api<{ confirmed: boolean }>(resource(a) + '/sync', {})
      finish(result.confirmed)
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
      {order && (
        <Order person={order} today={data.today} close={() => select(undefined)} finish={finish} />
      )}
      {notice && (
        <p role="status" className="notice">
          {notice}
        </p>
      )}
      <Feedback error={failure || error} />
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
              value={String(data.accounts.filter((a) => a.status === 'ACTIVE').length)}
            />
            <SummaryCard
              title="Clínicas bloqueadas"
              value={String(data.accounts.filter((a) => a.billing_blocked).length)}
            />
          </div>
          <section className="card billTable">
            <div className="sectionTitle">
              <h2>Assinaturas mensais</h2>
              <p>
                O MRR soma as mensalidades das assinaturas ativas, inclusive as que têm faturas em
                atraso.
              </p>
            </div>
            {data.accounts.length === 0 ? (
              <p className="empty">Cadastre um psicólogo para criar a primeira assinatura.</p>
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
                          CRP {a.crp} · {a.plan}
                        </small>
                      </td>
                      <td data-label="Mensalidade">
                        {a.cents ? money(a.cents) : '—'}
                        {a.next_due && <small>Vencimento em {date(a.next_due)}</small>}
                      </td>
                      <td>
                        <State account={a} />
                      </td>
                      <td>
                        {!a.phase || a.phase === 'rejected' ? (
                          <button
                            className="secondary"
                            disabled={!a.active || !data.enabled || working}
                            onClick={() => select(a)}
                          >
                            Criar assinatura
                          </button>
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
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      ) : (
        a && (
          <>
            {a.billing_blocked && (
              <div role="alert" className="notice billWarning">
                <AlertCircle />
                Acesso clínico bloqueado. Regularize todas as faturas vencidas. Após a confirmação
                do Asaas, entre novamente no Psique.
              </div>
            )}
            <section className="card">
              <div className="sectionTitle row billHead">
                <div className="person">
                  <span className="icon">
                    <CreditCard />
                  </span>
                  <div>
                    <h2>{a.plan}</h2>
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
                    {a.next_due && (
                      <div>
                        <small>Vencimento do plano</small>
                        <strong>{date(a.next_due)}</strong>
                      </div>
                    )}
                  </div>
                ) : (
                  <p>O administrador ainda não criou sua assinatura.</p>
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
      <Invoices accounts={data.accounts} admin={admin} />
    </>
  )
}

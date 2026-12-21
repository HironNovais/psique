import { useState } from 'react'
import { CreditCard, ExternalLink, RefreshCw } from 'lucide-react'
import type { BillingPolicy, Membership, Bill, Finance } from '../contracts.ts'
import { api, Feedback, Load, message, Modal, useData, useForm } from './common.tsx'

const money = (amount: number) =>
  (amount / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const date = (iso: string) => iso.split('-').reverse().join('/')
const label = { paid: 'Recebida', open: 'Pendente', late: 'Vencida', other: 'Outras' }
const status = { ACTIVE: 'Ativa', INACTIVE: 'Inativa', DELETED: 'Removida', EXPIRED: 'Expirada' }
const resource = (person: Membership) => 'admin/subscriptions/' + person.psychologist_id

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
    : a.trial?.state === 'active'
      ? 'Em avaliação'
      : a.phase === 'rejected'
        ? 'Recusada'
        : a.phase
          ? 'Em confirmação'
          : 'Sem assinatura'
  return (
    <div className="subscriptionState">
      <span className={'badge' + (a.status === 'ACTIVE' ? '' : ' off')}>{text}</span>
      {a.billing_blocked && <span className="badge cancelled">Novas entradas restritas</span>}
      {!a.billing_blocked && a.grace_until && <span className="badge off">Em carência</span>}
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
  const [editingPolicy, editPolicy] = useState<BillingPolicy>()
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
              title="Com restrições"
              value={String(data.accounts.filter((a) => a.billing_blocked).length)}
            />
          </div>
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
                          {a.crp && 'CRP ' + a.crp + ' · '}
                          {a.plan}
                        </small>
                      </td>
                      <td data-label="Mensalidade">
                        {a.cents ? money(a.cents) : '—'}
                        {a.next_due && <small>Vencimento em {date(a.next_due)}</small>}
                        {a.anchor && <small>Primeiro vencimento · {date(a.anchor)}</small>}
                      </td>
                      <td>
                        <State account={a} />
                        {a.phase && (
                          <small>
                            {a.recurring ? 'Reincidente · ' : ''}
                            {a.late_count}{' '}
                            {a.late_count === 1 ? 'ciclo com atraso' : 'ciclos com atraso'}
                          </small>
                        )}
                      </td>
                      <td>
                        {a.trial && !a.phase ? (
                          <small>Contratação indisponível</small>
                        ) : !a.phase || a.phase === 'rejected' ? (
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
                ) : a.trial ? (
                  <div>
                    <h3>Contratação indisponível</h3>
                    <p>
                      O valor mensal e o pagamento ainda não estão disponíveis. Nenhuma cobrança
                      será feita automaticamente.
                    </p>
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

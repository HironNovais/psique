import { ExportButton } from './export.tsx'
import { PatientReminders } from './preferences.tsx'
import { Statement, unpaid, total } from './charges.tsx'
import { useRef, useState } from 'react'
import {
  BadgeCheck,
  CalendarClock,
  CalendarDays,
  CheckCheck,
  CircleCheck,
  Clock,
  LayoutDashboard,
  LogOut,
  MapPin,
  Menu,
  Receipt,
  UserCircle,
  Video,
  X,
} from 'lucide-react'
import type { PortalSession as Session, PortalData } from '../contracts.ts'
import {
  api,
  Brand,
  Feedback,
  initials,
  Load,
  message,
  Modal,
  useData,
  useForm,
} from './common.tsx'

const paths = [
  ['/portal', 'Visão Geral', LayoutDashboard],
  ['/portal/sessoes', 'Minhas Sessões', CalendarDays],
  ['/portal/financeiro', 'Financeiro', Receipt],
  ['/portal/perfil', 'Meu Perfil', UserCircle],
] as const
const numeric = (date: string) => date.split('-').reverse().join('/')
function dateText(value: string, part: 'short' | 'month' | 'full' = 'full') {
  const dt = new Date(value + 'T12:00Z')
  const format = (opts: Intl.DateTimeFormatOptions) =>
    dt
      .toLocaleDateString('pt-BR', { timeZone: 'UTC', ...opts })
      .replace('-feira', '')
      .replace('.', '')
  const month = format({ month: 'short' })
  const day = format({ weekday: 'long' })
  if (part === 'month') return month
  if (part === 'short') return value.slice(-2) + ' ' + month
  return day[0].toUpperCase() + day.slice(1) + ', ' + format({ day: 'numeric', month: 'long' })
}
const status = (s: Session) =>
  s.status === 'completed'
    ? 'Realizada'
    : s.status === 'cancelled'
      ? 'Cancelada'
      : s.ended
        ? 'A confirmar'
        : s.started
          ? 'Em andamento'
          : 'Agendada'
function Call({ item }: { item: Session }) {
  if (item.mode !== 'Online') return null
  if (item.call_access === 'open')
    return (
      <a
        className="button primary joinMeeting"
        target="_blank"
        rel="noreferrer"
        href={'/api/portal/appointments/' + item.id + '/call'}
      >
        <Video />
        Entrar na Chamada
      </a>
    )
  return (
    <span className="callNotice">
      {item.call_access === 'early'
        ? 'A chamada será liberada perto do horário.'
        : item.call_access === 'closed'
          ? 'Acesso encerrado.'
          : 'Chamada ainda indisponível.'}
    </span>
  )
}
function Response({ item }: { item: Session }) {
  if (item.request_status === 'pending' && item.requested_date)
    return (
      <p>
        Pedido para {numeric(item.requested_date)} às {item.requested_time} em análise. O horário
        original continua válido.
      </p>
    )
  if (item.request_status === 'declined') return <p>Pedido recusado. Horário original mantido.</p>
  if (item.request_status === 'rescheduled') return <p>Reagendada pelo consultório.</p>
  return null
}
type Open = (s: Session) => void
function Overview({
  data,
  next,
  done,
  open,
}: {
  data: PortalData
  next?: Session
  done: number
  open: Open
}) {
  const due = data.charges.filter(unpaid)
  const upcoming = data.items.find((s) => s.status === 'scheduled' && !s.ended)
  const canRequest =
    data.professional_active && next && !next.started && next.request_status !== 'pending'
  const activity = [
    ...data.items.filter((s) => s.status === 'scheduled' && !s.ended),
    ...data.items.filter((s) => s.status !== 'scheduled' || s.ended).reverse(),
  ].slice(0, 3)
  return (
    <>
      <div className="welcome row">
        <div>
          <span className="eyebrow">{dateText(data.today)}</span>
          <h1>Olá, {data.name}</h1>
          <p>
            Acompanhamento com <strong>{data.professional}</strong>
            {data.crp && ' · CRP ' + data.crp}
          </p>
        </div>
        {canRequest && (
          <button className="card" onClick={() => open(next)}>
            <CalendarClock />
            Solicitar Reagendamento
          </button>
        )}
      </div>
      <section className="nextSession">
        <div>
          <span>
            <CircleCheck size={14} />
            {next?.ended
              ? 'Acesso à sessão'
              : next?.started
                ? 'Sessão em andamento'
                : 'Próxima Sessão'}
          </span>
          <h2>{next ? dateText(next.date) + ' · ' + next.time : 'Nenhuma sessão agendada'}</h2>
          {next ? (
            <>
              <div className="sessionMeta">
                <span>
                  <Clock size={16} />
                  {next.duration} minutos
                </span>
                <span>
                  {next.mode === 'Online' ? <Video size={16} /> : <MapPin size={16} />}
                  {next.mode} · {data.zone}
                </span>
              </div>
              <Response item={next} />
            </>
          ) : (
            <p>Assim que o consultório marcar uma sessão, ela aparecerá aqui.</p>
          )}
        </div>
        {next && (
          <div className="nextActions">
            <Call item={next} />
            {canRequest && <button onClick={() => open(next)}>Reagendar</button>}
          </div>
        )}
      </section>
      <section className="portalStats" aria-label="Resumo">
        <div className="card">
          <div className="row">
            <h2>Próxima sessão</h2>
            <span className="icon">
              <CalendarDays />
            </span>
          </div>
          <strong>
            {upcoming ? dateText(upcoming.date, 'short') + ' · ' + upcoming.time : 'Sem horário'}
          </strong>
          <small>
            {upcoming ? status(upcoming) + ' · ' + upcoming.mode : 'Aguardando agendamento'}
          </small>
        </div>
        <div className="card">
          <div className="row">
            <h2>Pendências financeiras</h2>
            <span className="icon">
              <Receipt />
            </span>
          </div>
          <strong>{total(due)}</strong>
          <small>
            {data.simulation ? (
              <>
                {due.length} em aberto · <a href="/portal/financeiro">Ver extrato simulado</a>
              </>
            ) : (
              <>
                {due.length} em aberto · <a href="/portal/financeiro">Ver extrato</a>
              </>
            )}
          </small>
        </div>
        <div className="card">
          <div className="row">
            <h2>Sessões realizadas</h2>
            <span className="icon">
              <CheckCheck />
            </span>
          </div>
          <strong>{done === 1 ? '1 sessão' : done + ' sessões'}</strong>
          <small>Desde o início do acompanhamento</small>
        </div>
      </section>
      <section className="card activities">
        <div className="row">
          <h2>Resumo de Atividades</h2>
          <a href="/portal/sessoes">Ver todas as sessões</a>
        </div>
        {!activity.length && <p className="empty">Nenhuma sessão registrada.</p>}
        {activity.map((item) => (
          <div className="row" key={item.id}>
            <div className="person">
              <span className="icon">
                <CalendarDays />
              </span>
              <div>
                <strong>
                  Sessão · {numeric(item.date)} às {item.time}
                </strong>
                <p>
                  {item.mode} · {item.duration} minutos
                </p>
                <Response item={item} />
              </div>
            </div>
            <span className={'badge ' + item.status}>{status(item)}</span>
          </div>
        ))}
      </section>
    </>
  )
}

function Sessions({ data, open }: { data: PortalData; open: Open }) {
  const [filter, choose] = useState('A Realizar')
  const groups: Record<string, Session[]> = {
    'A Realizar': data.items.filter((s) => s.status === 'scheduled' && !s.ended),
    Realizadas: data.items.filter((s) => s.status === 'completed').reverse(),
    Canceladas: data.items.filter((s) => s.status === 'cancelled').reverse(),
    Anteriores: data.items.filter((s) => s.status === 'scheduled' && s.ended).reverse(),
  }
  return (
    <>
      <div className="portalTitle row">
        <div>
          <h1>Minhas Sessões</h1>
          <p>Histórico e próximas sessões. Horários em {data.zone}.</p>
        </div>
        <div className="agendaTabs" role="group" aria-label="Filtrar sessões">
          {Object.entries(groups).map(([key, items]) =>
            items.length || key === filter || key === 'A Realizar' || key === 'Realizadas' ? (
              <button key={key} aria-pressed={key === filter} onClick={() => choose(key)}>
                {key} ({items.length})
              </button>
            ) : null,
          )}
        </div>
      </div>
      <section className="appointmentList" aria-label={filter}>
        {!groups[filter].length && <p className="empty card">Nenhuma sessão nesta categoria.</p>}
        {groups[filter].map((s) => (
          <article className="card session" key={s.id}>
            <div className="sessionInfo">
              <time dateTime={s.date + 'T' + s.time}>
                <small>{dateText(s.date, 'month')}</small>
                {s.date.slice(-2)}
              </time>
              <div>
                <div className="sessionName">
                  <h3>Sessão de Psicoterapia</h3>
                  <span className={'badge ' + s.status}>{status(s)}</span>
                </div>
                <p>
                  {numeric(s.date)} · {s.time} – {s.end_time} · {s.mode}
                </p>
                <Response item={s} />
              </div>
            </div>
            {s.status === 'scheduled' && (!s.ended || s.call_access === 'open') && (
              <div className="sessionActions">
                <Call item={s} />
                {data.professional_active && !s.started && s.request_status !== 'pending' && (
                  <button className="secondary" onClick={() => open(s)}>
                    Reagendar
                  </button>
                )}
              </div>
            )}
          </article>
        ))}
      </section>
    </>
  )
}

function Profile({ data, update }: { data: PortalData; update: (reminders: boolean) => void }) {
  return (
    <>
      <div className="portalTitle">
        <h1>Meu Perfil</h1>
        <p>Seus dados cadastrais no consultório.</p>
      </div>
      <section className="card portalProfile">
        <div className="row">
          <div className="person">
            <span className="avatar">{initials(data.name)}</span>
            <div>
              <h2>{data.name}</h2>
              <p>
                <BadgeCheck size={14} />
                E-mail confirmado
              </p>
            </div>
          </div>
          <span>Cadastro por {data.professional}</span>
        </div>
        <div className="pair">
          {[
            ['Nome completo', data.name],
            ['E-mail de acesso', data.email],
            ['Frequência', data.frequency],
            ...(data.crp ? [['CRP do profissional', data.crp]] : []),
          ].map(([label, value]) => (
            <div key={label}>
              <label>
                {label}
                <input value={value} readOnly />
              </label>
            </div>
          ))}
        </div>
        <p>Para corrigir seus dados, entre em contato com o consultório.</p>
        <PatientReminders
          enabled={data.reminders}
          minutes={data.reminder_minutes}
          allowed={data.office_reminders}
          update={update}
        />
        <div className="profileDownload">
          <ExportButton personal />
        </div>
      </section>
    </>
  )
}

function RequestDialog({
  item,
  data,
  close,
  saved,
}: {
  item: Session
  data: PortalData
  close: () => void
  saved: () => void
}) {
  const [zone] = useState(data.zone)
  const form = useForm('portal/appointments/' + item.id + '/request', saved, 'POST', {
    revision: item.revision,
    expected_zone: zone,
  })
  return (
    <Modal
      title="Solicitar Reagendamento"
      subtitle={'Sessão de ' + numeric(item.date) + ' às ' + item.time}
      pending={form.pending}
      close={close}
    >
      <form onSubmit={form.submit} noValidate>
        <div className="pair">
          {form.field('date', 'Nova data sugerida', { type: 'date', min: data.today })}
          {form.field('time', 'Horário preferido', { type: 'time' })}
        </div>
        <div>
          <label htmlFor="note">Mensagem para o consultório (opcional)</label>
          <textarea
            name="note"
            id="note"
            rows={3}
            maxLength={300}
            placeholder="Informe sua preferência de horário."
          />
        </div>
        <p>Horários em {zone}. A sessão atual continua marcada até a confirmação do consultório.</p>
        <Feedback error={form.error} />
        <div className="actions">
          <button type="button" disabled={form.pending} onClick={close}>
            Cancelar
          </button>
          <button className="primary" disabled={form.pending}>
            {form.pending ? 'Enviando…' : 'Enviar solicitação'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function Portal() {
  const drawer = useRef<HTMLDialogElement>(null)
  const [revision, refresh] = useState(0)
  const { data, error, setData } = useData<PortalData>('portal/me', revision, true)
  const [request, open] = useState<Session>()
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState('')
  async function logout() {
    try {
      await api('portal/logout', {})
      location.replace('/portal/entrar')
    } catch (e) {
      setFailure(message(e))
    }
  }
  if (!data)
    return (
      <main className="center">
        <Load error={error} />
      </main>
    )
  const pending = data.items.filter((s) => s.status === 'scheduled' && !s.ended)
  const done = data.items.filter((s) => s.status === 'completed').length
  const outstanding = data.charges.filter(unpaid).length
  const sidebar = (mobile: boolean) => (
    <div className="sidebar">
      <div className="row">
        <Brand appearance={data.appearance} subtitle="Área do Paciente" />
        {mobile && (
          <button aria-label="Fechar menu" onClick={() => drawer.current?.close()}>
            <X />
          </button>
        )}
      </div>
      <nav>
        <h3>Navegação</h3>
        {paths.map(([url, title, Icon]) => (
          <a
            key={url}
            className="button"
            aria-current={location.pathname === url ? 'page' : undefined}
            href={url}
          >
            <Icon />
            {title}
            {url === '/portal/financeiro' && outstanding > 0 && (
              <span className="counter billWarning">{outstanding}</span>
            )}
            {url === '/portal/sessoes' && <span className="counter">{pending.length}</span>}
          </a>
        ))}
      </nav>
      <div className="profile">
        <Feedback error={failure} />
        <button className="secondary" onClick={logout}>
          <LogOut />
          Sair
        </button>
        <div className="person">
          <span className="avatar">{initials(data.name)}</span>
          <div>
            <strong>{data.name}</strong>
            <small>Paciente · {data.professional}</small>
          </div>
        </div>
      </div>
    </div>
  )
  return (
    <div className="public portal layout" data-palette={data.appearance?.palette}>
      <aside>{sidebar(false)}</aside>
      <dialog
        ref={drawer}
        className="drawer"
        aria-label="Navegação"
        onClick={(e) => {
          if (e.target === drawer.current) drawer.current.close()
        }}
      >
        {sidebar(true)}
      </dialog>
      <div className="page">
        <header className="portalBar">
          <button
            className="mobile"
            aria-label="Abrir menu"
            onClick={() => drawer.current?.showModal()}
          >
            <Menu />
          </button>
          <strong>{data.appearance?.title || 'Psique'} · Portal do Paciente</strong>
          <span className="avatar">{initials(data.name)}</span>
        </header>
        <main>
          <Feedback error={error} />
          {!data.professional_active && (
            <p role="status" className="notice">
              Profissional indisponível. Entre em contato com o consultório para confirmar os
              próximos atendimentos.
            </p>
          )}
          {notice && (
            <p className="notice" role="status">
              {notice}
            </p>
          )}
          {location.pathname === '/portal/perfil' ? (
            <Profile data={data} update={(reminders) => setData((p) => p && { ...p, reminders })} />
          ) : location.pathname === '/portal/financeiro' ? (
            <Statement
              simulation={data.simulation}
              charges={data.charges}
              paid={() => {
                setNotice('Pagamento simulado registrado. Nenhum valor foi transferido.')
                refresh((n) => n + 1)
              }}
            />
          ) : location.pathname === '/portal/sessoes' ? (
            <Sessions data={data} open={open} />
          ) : (
            <Overview
              data={data}
              next={
                pending.find((s) => s.started || s.call_access === 'open') ??
                data.items.find((s) => s.call_access === 'open') ??
                pending[0]
              }
              done={done}
              open={open}
            />
          )}
          {data.professional_active && request && (
            <RequestDialog
              item={request}
              data={data}
              close={() => open(undefined)}
              saved={() => {
                open(undefined)
                setNotice('Solicitação enviada. Aguarde a resposta do consultório.')
                refresh((n) => n + 1)
              }}
            />
          )}
        </main>
      </div>
    </div>
  )
}

import { modeLabels } from '../server/patient-options.ts'
import {ReportProfile} from './verification.tsx'
import { useToast } from './toast.tsx'
import { ExportButton } from './export.tsx'
import { PatientReminders } from './preferences.tsx'
import { PortalRecord } from './patient-record.tsx'
import { Statement, unpaid, total } from './charges.tsx'
import { useEffect, useRef, useState } from 'react'
import {
  Bell,
  CalendarClock,
  CalendarDays,
  CheckCheck,
  CircleCheck,
  Clock,
  LayoutDashboard,
  LogOut,
  MapPin,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Receipt,
  UserCircle,
  Video,
  Wallet,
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
  if (item.mode !== 'online') return null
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
function Balance({ data }: { data: PortalData }) {
  const due = data.charges.filter(unpaid)
  const late = due.filter((item) => item.state === 'late').length
  const reviewing = data.charges.some((item) =>
    ['review', 'confirming', 'stopping', 'dispute'].includes(item.state),
  )
  return (
    <section className={'card portalMetric portalBalance '+(due.length?'portalMetricOwing':'')}>
      <div className="row metricHeading">
        <h2>{due.length ? 'Pendências financeiras' : 'Financeiro'}</h2>
        <span className="icon"><Wallet size={18} /></span>
      </div>
      <strong className="metricValue">{due.length ? total(due) : reviewing ? 'Em análise' : 'Tudo em dia!'}</strong>
      {due.length > 0 && <p>{due.length === 1 ? '1 cobrança em aberto' : due.length + ' cobranças em aberto'}{late > 0 && (late === 1 ? ' · 1 vencida' : ' · ' + late + ' vencidas')}</p>}
      {reviewing && <p>Há cobranças em análise. Confira o extrato.</p>}
      <a href="/portal/financeiro">{data.simulation ? 'Ver extrato simulado' : 'Ver extrato'} <span aria-hidden="true">→</span></a>
    </section>
  )
}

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
  const canRequest =
    data.professional_active && next && !next.started && next.request_status !== 'pending'
  const activity = [
    ...data.items.filter((s) => s.status === 'scheduled' && !s.ended),
    ...data.items.filter((s) => s.status !== 'scheduled' || s.ended).reverse(),
  ]
    .filter((s) => s.id !== next?.id)
    .slice(0, 3)
  return (
    <>
      <div className="portalGreeting row">
        <div>
          <span className="eyebrow">{dateText(data.today)}</span>
          <h1>Olá, {data.name.trim()}</h1>
          <p>Acompanhamento com <strong>{data.professional}</strong>{data.crp && <> · CRP {data.crp}</>}</p>
          <ReportProfile/>
        </div>
        {canRequest && <button onClick={() => open(next)} className="greetingRequest">
          <CalendarClock size={18}/> Solicitar Reagendamento
        </button>}
      </div>
      <div className="portalHome">
        <section className="nextSession">
          {next ? (
            <div className="card sessionHighlight">
              <div className="sessionHighlightInfo">
                <span className="sessionFlag"><CircleCheck size={14}/>{next.ended ? 'Acesso à sessão' : next.started ? 'Sessão em andamento' : 'Próxima sessão agendada'}</span>
                <h3>{dateText(next.date)} · {next.time}</h3>
                <div className="sessionMeta">
                  <span><Clock size={16} />{next.duration} minutos</span>
                  <span>{next.mode === 'online' ? <Video size={16} /> : <MapPin size={16} />}{modeLabels[next.mode]} · {data.zone}</span>
                </div>
                <Response item={next} />
              </div>
              {(next.mode === 'online' || canRequest) && (
                <div className="nextActions">
                  <Call item={next} />
                  {canRequest && <button onClick={() => open(next)}><CalendarClock /> Reagendar</button>}
                </div>
              )}
            </div>
          ) : (
            <div className="card sessionEmpty">
              <span className="icon"><CalendarDays /></span>
              <h3>Nenhuma sessão agendada</h3>
              <p>As próximas sessões com {data.professional} aparecerão aqui.</p>
            </div>
          )}
        </section>
        <div className="portalMetrics">
          <section className="card portalMetric">
            <div className="row metricHeading"><h2>Próxima sessão</h2><span className="icon"><CalendarDays /></span></div>
            <strong className="metricValue">{next ? dateText(next.date,'short')+' · '+next.time : 'Sem agendamento'}</strong>
            {next && <p>{status(next)} · {modeLabels[next.mode]}</p>}
            <a href="/portal/sessoes">Ver agenda completa <span aria-hidden="true">→</span></a>
          </section>
          <Balance data={data}/>
          <section className="card portalMetric">
            <div className="row metricHeading"><h2>Sessões realizadas</h2><span className="icon metricDone"><CheckCheck /></span></div>
            <strong className="metricValue">{done === 1 ? '1 sessão' : done + ' sessões'}</strong>
            <a href="/portal/sessoes#realizadas">Ver histórico <span aria-hidden="true">→</span></a>
          </section>
        </div>
        {activity.length > 0 && (
          <section className="portalStats">
            <div className="card activities">
              <div className="row activityHeading"><h2>Resumo de atividades</h2><a href="/portal/sessoes">Ver todas as sessões →</a></div>
              {activity.map((item) => (
                <div className="row" key={item.id}>
                  <div className="person">
                    <span className="icon">
                      <CalendarDays />
                    </span>
                    <div>
                      <strong>
                        {numeric(item.date)} às {item.time}
                      </strong>
                      <p>
                        {modeLabels[item.mode]} · {item.duration} minutos
                      </p>
                      <Response item={item} />
                    </div>
                  </div>
                  <span className={'badge ' + item.status}>{status(item)}</span>
                </div>
              ))}
            </div>
          </section>
        )}
        <section className="homeTools">
          <div className="row homeHeading">
            <h2>
              <LayoutDashboard size={18} />
              Acesso rápido
            </h2>
          </div>
          <div className="homeLinks">
            <a className="card" href="/portal/sessoes#realizadas">
              <span className="icon">
                <CheckCheck />
              </span>
              <strong>Histórico de sessões</strong>
              <small>{done === 1 ? '1 sessão realizada' : done + ' sessões realizadas'}</small>
            </a>
            <a className="card" href="/portal/perfil#lembretes">
              <span className="icon">
                <Bell />
              </span>
              <strong>Lembretes por e-mail</strong>
              <small>
                {!data.office_reminders
                  ? 'Pausados pelo consultório'
                  : data.reminders
                    ? 'Ativados'
                    : 'Desativados'}
              </small>
            </a>
          </div>
        </section>
        <section className="card profileShortcut">
          <h2>Precisa mudar algo?</h2>
          <p>Mantenha seu telefone e endereço atualizados para facilitar o contato com o consultório.</p>
          <a className="button" href="/portal/perfil">Meus dados</a>
        </section>
      </div>
    </>
  )
}

function Sessions({ data, open }: { data: PortalData; open: Open }) {
  const [filter, choose] = useState(location.hash === '#realizadas' ? 'Realizadas' : 'A Realizar')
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
                  {numeric(s.date)} · {s.time} – {s.end_time} · {modeLabels[s.mode]}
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

function Profile({
  data,
  update,
  rename,
}: {
  data: PortalData
  update: (reminders: boolean) => void
  rename: (name: string) => void
}) {
  const preferences = useRef<HTMLElement>(null)
  useEffect(() => {
    if (location.hash === '#lembretes') preferences.current?.focus()
  }, [])
  return (
    <>
      <div className="portalTitle">
        <h1>Meu Perfil</h1>
        <p>Seus dados cadastrais no consultório.</p>
      </div>
      <section className="card">
        <PortalRecord data={data} update={rename} />
      </section>
      <section
        className="card portalProfile"
        id="lembretes"
        ref={preferences}
        tabIndex={-1}
        aria-label="Lembretes e exportação"
      >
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
  const [collapsed, collapse] = useState(false)
  const [revision, refresh] = useState(0)
  const { data, error, setData } = useData<PortalData>('portal/me', revision, true)
  const [request, open] = useState<Session>()
  const notify = useToast()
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
      <aside id="portalNavigation" hidden={collapsed}>
        {sidebar(false)}
      </aside>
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
            className="portalToggle"
            aria-label={collapsed ? 'Expandir menu' : 'Recolher menu'}
            aria-expanded={!collapsed}
            aria-controls="portalNavigation"
            onClick={() => collapse(!collapsed)}
          >
            {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
          </button>
          <button
            className="mobile"
            aria-label="Abrir menu"
            onClick={() => drawer.current?.showModal()}
          >
            <Menu />
          </button>
          <strong>{data.appearance?.title || 'Psique'} · Portal do Paciente</strong>
          <a
            className="button reminderLink"
            href="/portal/perfil#lembretes"
            aria-label="Preferências de lembretes"
            title="Preferências de lembretes"
          >
            <Bell />
          </a>
          <a className="person portalAccount" href="/portal/perfil" aria-label="Abrir meus dados">
            <div>
              {data.name}
              <small>Paciente</small>
            </div>
            <span className="avatar">{initials(data.name)}</span>
          </a>
        </header>
        <main>
          <Feedback error={error} />
          {!data.professional_active && (
            <p role="status" className="notice">
              Profissional indisponível. Entre em contato com o consultório para confirmar os
              próximos atendimentos.
            </p>
          )}
          {location.pathname === '/portal/perfil' ? (
            <Profile
              data={data}
              update={(reminders) => setData((p) => p && { ...p, reminders })}
              rename={(name) => setData((p) => p && { ...p, name })}
            />
          ) : location.pathname === '/portal/financeiro' ? (
            <Statement
              simulation={data.simulation}
              charges={data.charges}
              paid={() => {
                notify('Pagamento simulado registrado. Nenhum valor foi transferido.')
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
                notify('Solicitação enviada. Aguarde a resposta do consultório.')
                refresh((n) => n + 1)
              }}
            />
          )}
        </main>
      </div>
    </div>
  )
}

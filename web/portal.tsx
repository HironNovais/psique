import { modeLabels } from '../server/patient-options.ts'
import { ReportProfile } from './verification.tsx'
import { useToast } from './toast.tsx'
import { ExportButton } from './export.tsx'
import { PatientReminders } from './preferences.tsx'
import { Offices, Professionals } from './portal-network.tsx'
import { PatientAccount, PortalRecord } from './patient-record.tsx'
import { Statement, money } from './charges.tsx'
import { usePages } from './paging.ts'
import { ListPager } from './list-pager.tsx'
import { useEffect, useRef, useState } from 'react'
import {
  Activity,
  Building2,
  Search,
  Stethoscope,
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
  Sparkles,
  UserCircle,
  Video,
  Wallet,
  X,
} from 'lucide-react'
import type {
  PortalSession as Session,
  PortalSummary,
  PortalOffice,
  PortalSessionFilter,
  CountedPage,
  Charge,
} from '../contracts.ts'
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
  ['/portal/consultorios', 'Meus consultórios', Building2],
  ['/portal/profissionais', 'Meus profissionais', Stethoscope],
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
function Balance({ data }: { data: PortalSummary }) {
  const { outstanding: due, cents, late, reviewing } = data.finance
  return (
    <section className="card portalBalance">
      <div className="row homeHeading">
        <h2>
          <Wallet size={18} />
          Financeiro
        </h2>
        <a href="/portal/financeiro">{data.simulation ? 'Ver extrato simulado' : 'Ver extrato'}</a>
      </div>
      {due ? (
        <div className="balanceStatus owing">
          <strong>{money(cents)}</strong>
          <span>
            {due === 1 ? '1 cobrança em aberto' : due + ' cobranças em aberto'}
            {late > 0 && (late === 1 ? ' · 1 vencida' : ' · ' + late + ' vencidas')}
          </span>
        </div>
      ) : (
        !reviewing && (
          <div className="balanceStatus">
            <CircleCheck size={22} />
            <strong>Tudo em dia!</strong>
          </div>
        )
      )}
      {reviewing && (
        <p className="balanceStatus reviewing">Há cobranças em análise. Confira o extrato.</p>
      )}
    </section>
  )
}

function SessionProvider({ item }: { item: Session }) {
  return (
    <div className="sessionProvider">
      <strong>{item.professional}</strong>
      {item.office_name !== item.professional && <span>{item.office_name}</span>}
      {item.professional_active === false && (
        <small>Profissional indisponível. Confirme o atendimento com o consultório.</small>
      )}
    </div>
  )
}

function Overview({
  data,
  next,
  done,
  open,
}: {
  data: PortalSummary
  next?: Session
  done: number
  open: Open
}) {
  const canRequest =
    next && next.professional_active !== false && !next.started && next.request_status !== 'pending'
  const activity = data.activity
  const single = data.offices.length === 1 ? data.offices[0] : undefined
  return (
    <>
      <div className="welcome">
        <span className="eyebrow">
          <Sparkles size={15} />
          Boas-vindas ao seu portal
        </span>
        <h1>Olá, {data.name.trim().split(/\s+/)[0]}</h1>
        {single && (
          <div className="careProvider">
            <UserCircle size={18} />
            <span>Profissional responsável</span>
            <strong>{single.professional}</strong>
            {single.crp && <span>CRP {single.crp}</span>}
          </div>
        )}
        <p>{dateText(data.today)}</p>
        {single && <ReportProfile portalOffice={single.office_id} />}
      </div>
      <div className="portalHome">
        <section className="nextSession">
          <div className="row homeHeading">
            <h2>
              <CalendarDays size={19} />
              {next?.ended
                ? 'Acesso à sessão'
                : next?.started
                  ? 'Sessão em andamento'
                  : 'Próxima sessão'}
            </h2>
            <a href="/portal/sessoes">Ver agenda completa</a>
          </div>
          {next ? (
            <div className="card sessionHighlight">
              <h3>
                {dateText(next.date)} · {next.time}
              </h3>
              <SessionProvider item={next} />
              <div className="sessionMeta">
                <span>
                  <Clock size={16} />
                  {next.duration} minutos
                </span>
                <span>
                  {next.mode === 'online' ? <Video size={16} /> : <MapPin size={16} />}
                  {modeLabels[next.mode]} · {next.zone ?? data.zone}
                </span>
              </div>
              <Response item={next} />
              {(next.mode === 'online' || canRequest) && (
                <div className="nextActions">
                  <Call item={next} />
                  {canRequest && (
                    <button onClick={() => open(next)}>
                      <CalendarClock />
                      Reagendar
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="card sessionEmpty">
              <span className="icon">
                <CalendarDays />
              </span>
              <h3>Nenhuma sessão agendada</h3>
              <p>
                {data.offices.length
                  ? 'As próximas sessões dos seus consultórios aparecerão aqui.'
                  : 'Aceite um convite de um consultório para acompanhar sua agenda.'}
              </p>
            </div>
          )}
        </section>
        <div className="homeSummary">
          <Balance data={data} />
          <section className="card profileShortcut">
            <h2>Seu perfil</h2>
            <p>
              {data.offices.length
                ? 'Mantenha seu telefone e endereço atualizados em cada consultório.'
                : 'Gerencie a senha da sua conta pessoal.'}
            </p>
            <a className="button" href="/portal/perfil">
              Meus dados
            </a>
          </section>
        </div>
        {activity.length > 0 && (
          <section className="portalStats">
            <div className="row homeHeading">
              <h2>
                <Activity size={19} />
                Resumo de atividades
              </h2>
            </div>
            <div className="card activities">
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
                      <SessionProvider item={item} />
                      <p>
                        {modeLabels[item.mode]} · {item.duration} minutos · {item.zone ?? data.zone}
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
            {data.offices.length > 0 && (
              <a className="card" href="/portal/perfil#lembretes">
                <span className="icon">
                  <Bell />
                </span>
                <strong>Lembretes por e-mail</strong>
                <small>
                  {!single
                    ? 'Configurar por consultório'
                    : !single.office_reminders
                      ? 'Pausados pelo consultório'
                      : single.reminders
                        ? 'Ativados'
                        : 'Desativados'}
                </small>
              </a>
            )}
            <a className="card" href="/portal/consultorios">
              <span className="icon">
                <Building2 />
              </span>
              <strong>Meus consultórios</strong>
              <small>Conheça as equipes</small>
            </a>
            <a className="card" href="/portal/profissionais">
              <span className="icon">
                <Stethoscope />
              </span>
              <strong>Meus profissionais</strong>
              <small>Veja quem já atendeu você</small>
            </a>
          </div>
        </section>
      </div>
    </>
  )
}

function Sessions({ data, open, revision }: { data: PortalSummary; open: Open; revision: number }) {
  const [filter, choose] = useState<PortalSessionFilter>(
    location.hash === '#realizadas' ? 'completed' : 'upcoming',
  )
  const labels: Record<PortalSessionFilter, string> = {
    upcoming: 'A Realizar',
    completed: 'Realizadas',
    cancelled: 'Canceladas',
    previous: 'Anteriores',
  }
  const listing = usePages<Session, CountedPage<Session>>(
    'portal/sessions/page',
    { filter, limit: 50 },
    revision,
    true,
  )
  const groups = Object.entries(labels) as [PortalSessionFilter, string][]
  return (
    <>
      <div className="portalTitle row">
        <div>
          <h1>Minhas Sessões</h1>
          <p>Histórico e próximas sessões no horário de cada consultório.</p>
        </div>
        <div className="agendaTabs" role="group" aria-label="Filtrar sessões">
          {groups.map(([key, label]) =>
            data.counts[key] || key === filter || key === 'upcoming' || key === 'completed' ? (
              <button key={key} aria-pressed={key === filter} onClick={() => choose(key)}>
                {label} ({data.counts[key]})
              </button>
            ) : null,
          )}
        </div>
      </div>
      <section className="appointmentList" aria-label={labels[filter]}>
        {listing.data?.total === 0 && <p className="empty card">Nenhuma sessão nesta categoria.</p>}
        {listing.data?.items.map((s) => (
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
                  {numeric(s.date)} · {s.time} – {s.end_time} · {modeLabels[s.mode]} ·{' '}
                  {s.zone ?? data.zone}
                </p>
                <SessionProvider item={s} />
                <Response item={s} />
              </div>
            </div>
            {s.status === 'scheduled' && (!s.ended || s.call_access === 'open') && (
              <div className="sessionActions">
                <Call item={s} />
                {s.professional_active !== false &&
                  !s.started &&
                  s.request_status !== 'pending' && (
                    <button className="secondary" onClick={() => open(s)}>
                      Reagendar
                    </button>
                  )}
              </div>
            )}
          </article>
        ))}
      </section>
      <ListPager
        size={listing.data?.items.length ?? 0}
        total={listing.data?.total}
        matching={listing.data?.matching}
        pending={listing.pending}
        error={listing.error}
        more={!!listing.data?.next_cursor}
        refresh={listing.refresh}
        next={listing.next}
      />
    </>
  )
}

function Finance({
  data,
  revision,
  paid,
}: {
  data: PortalSummary
  revision: number
  paid: () => void
}) {
  const finance = usePages<Charge, CountedPage<Charge>>(
    'portal/statement/page',
    { limit: 50 },
    revision,
    true,
  )
  return (
    <Statement
      simulation={data.simulation}
      charges={finance.data?.items ?? []}
      hasAsaas={data.finance.asaas}
      loading={finance.pending && !finance.data}
      pager={
        <ListPager
          size={finance.data?.items.length ?? 0}
          total={finance.data?.total}
          matching={finance.data?.matching}
          pending={finance.pending}
          error={finance.error}
          more={!!finance.data?.next_cursor}
          refresh={finance.refresh}
          next={finance.next}
        />
      }
      paid={paid}
    />
  )
}

function Profile({
  data,
  update,
}: {
  data: PortalSummary
  update: (id: string, patch: Partial<Pick<PortalOffice, 'reminders' | 'name'>>) => void
}) {
  const [selection, select] = useState(data.offices[0]?.office_id)
  const office = data.offices.find((o) => o.office_id === selection)
  const preferences = useRef<HTMLElement>(null)
  useEffect(() => {
    if (location.hash === '#lembretes') preferences.current?.focus()
  }, [])
  return (
    <>
      <div className="portalTitle">
        <h1>Meu Perfil</h1>
        <p>
          {data.offices.length
            ? 'Cada consultório mantém sua própria ficha. A senha é a mesma para toda a sua conta.'
            : 'Gerencie sua conta pessoal.'}
        </p>
      </div>
      {data.offices.length > 0 && (
        <div className="card profileScope">
          {data.offices.length === 1 && office ? (
            <div className="person">
              <Building2 size={18} />
              <strong>{office.office_name}</strong>
            </div>
          ) : (
            <div className="field">
              <label htmlFor="my-office">Ficha do consultório</label>
              <select
                id="my-office"
                value={office?.office_id ?? ''}
                onChange={(event) => select(event.target.value)}
              >
                {!office && <option value="">Escolha um consultório</option>}
                {data.offices.map((o) => (
                  <option key={o.office_id} value={o.office_id}>
                    {o.office_name}
                    {o.professional !== o.office_name && ' · ' + o.professional}
                  </option>
                ))}
              </select>
            </div>
          )}
          {office && <small>Cadastro, lembretes e exportação de {office.office_name}</small>}
          {office && data.offices.length > 1 && (
            <ReportProfile key={office.office_id} portalOffice={office.office_id} />
          )}
        </div>
      )}
      {office ? (
        <div key={office.office_id} className="officeProfile">
          <section className="card">
            <PortalRecord data={office} update={(name) => update(office.office_id, { name })} />
          </section>
          <section
            className="card portalProfile"
            id="lembretes"
            ref={preferences}
            tabIndex={-1}
            aria-label="Lembretes e exportação"
          >
            <PatientReminders
              officeId={office.office_id}
              enabled={office.reminders}
              minutes={office.reminder_minutes}
              allowed={office.office_reminders}
              update={(reminders) => update(office.office_id, { reminders })}
            />
            <div className="profileDownload">
              <ExportButton personal portalOffice={office} />
            </div>
          </section>
        </div>
      ) : (
        <section className="card portalProfile">
          <PatientAccount email={data.email} />
        </section>
      )}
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
  data: PortalSummary
  close: () => void
  saved: () => void
}) {
  const [zone] = useState(item.zone ?? data.zone)
  const today = data.offices.find((o) => o.office_id === item.office_id)?.today ?? data.today
  const form = useForm('portal/appointments/' + item.id + '/request', saved, 'POST', {
    revision: item.revision,
    expected_zone: zone,
  })
  return (
    <Modal
      title="Solicitar Reagendamento"
      subtitle={[
        item.office_name,
        item.professional !== item.office_name && item.professional,
        numeric(item.date) + ' às ' + item.time,
      ]
        .filter(Boolean)
        .join(' · ')}
      pending={form.pending}
      close={close}
    >
      <form onSubmit={form.submit} noValidate>
        <div className="pair">
          {form.field('date', 'Nova data sugerida', { type: 'date', min: today })}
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
  const tabs = useRef<BroadcastChannel | null>(null)
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return
    const channel = new BroadcastChannel('psique-portal')
    tabs.current = channel
    channel.onmessage = ({ data }) => {
      if (data === 'login') location.replace('/portal')
      if (data === 'logout') location.replace('/portal/entrar')
    }
    return () => {
      tabs.current = null
      channel.close()
    }
  }, [])
  const [collapsed, collapse] = useState(false)
  const [revision, refresh] = useState(0)
  const { data, error, setData } = useData<PortalSummary>('portal/summary', revision, true)
  const [request, open] = useState<Session>()
  const notify = useToast()
  const [failure, setFailure] = useState('')
  const [leaving, setLeaving] = useState(false)
  async function logout() {
    if (leaving) return
    setLeaving(true)
    setFailure('')
    try {
      await api('portal/logout', {})
    } catch (e) {
      setFailure(message(e))
      setLeaving(false)
      return
    }
    // As abas compartilham o cookie. Sinalize a saída só após a confirmação
    // do servidor, sem transmitir dados do paciente ou do consultório.
    tabs.current?.postMessage('logout')
    location.replace('/portal/entrar')
  }
  if (!data)
    return (
      <main className="center">
        <Load error={error} />
      </main>
    )
  const onlyOffice = data.offices.length === 1 ? data.offices[0] : undefined
  const pending = data.counts.upcoming
  const done = data.counts.completed
  const outstanding = data.finance.outstanding
  const sidebar = (mobile: boolean) => (
    <div className="sidebar">
      <div className="row">
        <Brand appearance={onlyOffice?.appearance} subtitle="Área do Paciente" />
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
            {url === '/portal/sessoes' && <span className="counter">{pending}</span>}
          </a>
        ))}
        <a className="button" href="/psicologos">
          <Search />
          Encontrar psicólogos
        </a>
      </nav>
      <div className="profile">
        <Feedback error={failure} />
        <button className="secondary" disabled={leaving} onClick={logout}>
          <LogOut />
          {leaving ? 'Saindo…' : 'Sair'}
        </button>
        <div className="person">
          <span className="avatar">{initials(data.name)}</span>
          <div>
            <strong>{data.name}</strong>
            <small>Conta pessoal</small>
          </div>
        </div>
      </div>
    </div>
  )
  return (
    <div className="public portal layout" data-palette={onlyOffice?.appearance?.palette}>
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
          <div className="currentOffice">
            <small>Área do paciente</small>
            <strong>
              {onlyOffice?.office_name ??
                (data.offices.length ? data.offices.length + ' consultórios' : 'Conta pessoal')}
            </strong>
          </div>
          {data.offices.length > 0 && (
            <a
              className="button reminderLink"
              href="/portal/perfil#lembretes"
              aria-label="Preferências de lembretes"
              title="Preferências de lembretes"
            >
              <Bell />
            </a>
          )}
          <a className="person portalAccount" href="/portal/perfil" aria-label="Abrir meus dados">
            <div>
              {data.name}
              <small>Paciente</small>
            </div>
            <span className="avatar">{initials(data.name)}</span>
          </a>
        </header>
        {/* Mudou o conjunto de autorizações. Descarte páginas e formulários da seleção anterior. */}
        <main key={JSON.stringify([data.email, data.offices.map((o) => o.office_id).sort()])}>
          <Feedback error={error} />
          {onlyOffice && !onlyOffice.professional_active && (
            <p role="status" className="notice">
              Profissional indisponível. Entre em contato com o consultório para confirmar os
              próximos atendimentos.
            </p>
          )}
          {location.pathname === '/portal/consultorios' ? (
            <Offices offices={data.offices} />
          ) : location.pathname === '/portal/profissionais' ? (
            <Professionals offices={data.offices} />
          ) : location.pathname === '/portal/perfil' ? (
            <Profile
              data={data}
              update={(id, patch) =>
                setData(
                  (previous) =>
                    previous && {
                      ...previous,
                      offices: previous.offices.map((o) =>
                        o.office_id === id ? { ...o, ...patch } : o,
                      ),
                    },
                )
              }
            />
          ) : location.pathname === '/portal/financeiro' ? (
            <Finance
              data={data}
              revision={revision}
              paid={() => {
                notify('Pagamento simulado registrado. Nenhum valor foi transferido.')
                refresh((n) => n + 1)
              }}
            />
          ) : location.pathname === '/portal/sessoes' ? (
            <Sessions data={data} open={open} revision={revision} />
          ) : (
            <Overview data={data} next={data.next ?? undefined} done={done} open={open} />
          )}
          {request &&
            request.professional_active !== false &&
            data.offices.some((o) => o.office_id === request.office_id) && (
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

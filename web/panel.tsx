import { useListPage, ListControls, ListNavigation } from './admin-list-page.tsx'
import { RuntimeHealthPanel } from './runtime-health.tsx'
import { useToast } from './toast.tsx'
import { Notifications, type Inbox as NotificationFeed } from './notifications.tsx'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Bell,
  Inbox,
  Settings2,
  LogOut,
  Menu,
  MessageCircle,
  ShieldCheck,
  UserRound,
  UserPlus,
  Users,
  X,
  LayoutDashboard,
  CalendarClock,
  Wallet,
  CreditCard,
  Plug,
  Plus,
  CalendarDays,
} from 'lucide-react'
import {
  api,
  Brand,
  Feedback,
  Load,
  Modal,
  message,
  useData,
  scopedPage,
  scopeSuffix,
  selected,
  useForm,
  initials,
  localMail,
} from './common.tsx'
import type { Profile, Contact, LeadReview, Account, AdminDirectoryPage } from '../contracts.ts'

import { Charges } from './charges.tsx'
import { Billing } from './billing.tsx'
import { SignupReviews, TrialNotice, trialText } from './signup.tsx'
import { Team } from './team.tsx'
import { Integrations, MeetingDialog } from './google.tsx'
import { ProfessionalReviews } from './verification.tsx'
import { MyProfile } from './profile.tsx'
import { DirectoryInbox } from './directory-settings.tsx'
import { Preferences } from './preferences.tsx'
import { Settings } from './settings.tsx'
import { usePages } from './paging.ts'
import { ListPager } from './list-pager.tsx'
import type { CountedPage, LeadFilter, PatientListFilter } from '../contracts.ts'
import { Overview, Patients } from './clinic.tsx'
import { PatientDialog } from './patient-record.tsx'
import { PatientSearch, usePatientSearch } from './patient-search.tsx'
import { Agenda, BookingDialog, agendaFilterCode, type ScheduleAction, type Filter } from './agenda.tsx'
import type { Patient, Summary, CalendarData, AgendaPage, Appointment, ChargeDashboard } from '../contracts.ts'

const navigation = [
  { title: 'Visão Geral', path: '/painel', icon: LayoutDashboard },
  { title: 'Pacientes', path: '/painel/pacientes', icon: Users },
  { title: 'Agenda Clínica', path: '/painel/agenda', icon: CalendarDays },
  { title: 'Cobranças', path: '/painel/cobrancas', icon: Wallet },
  { title: 'Disponibilidade', path: '/painel/disponibilidade', icon: CalendarClock },
  { title: 'Contatos', path: '/painel/contatos', icon: Inbox },
  { title: 'Minha Assinatura', path: '/painel/assinatura', icon: CreditCard },
  { title: 'Notificações', path: '/painel/notificacoes', icon: Bell },
  { title: 'Equipe', path: '/painel/equipe', icon: Users },
  { title: 'Meu Perfil', path: '/painel/perfil', icon: UserRound },
  { title: 'Configurações', path: '/painel/configuracoes', icon: Settings2 },
  { title: 'Integrações', path: '/painel/integracoes', icon: Plug },
]
type Directory = {
  zone: string
  choices: { id: string; name: string; active: boolean; self: boolean; can_admit: boolean }[]
  restricted: boolean
}
function accessible(profile: Profile, title: string) {
  return (
    profile.role !== 'staff' ||
    ['Pacientes', 'Agenda Clínica', 'Contatos', 'Meu Perfil'].includes(title) ||
    (profile.membership_role === 'professional' &&
      ['Disponibilidade', 'Integrações'].includes(title))
  )
}
function scopedPath(profile: Profile, path: string) {
  if (
    ![
      '/painel/pacientes',
      '/painel/agenda',
      '/painel/disponibilidade',
      '/painel/contatos',
    ].includes(path)
  )
    return path
  if (profile.membership_role === 'professional') return path + '?professional_id=self'
  return path + scopeSuffix
}
const billingPage = location.pathname === '/painel/assinatura'
const profilePage = location.pathname === '/painel/perfil'
const section = navigation.find((n) => n.path === location.pathname) ?? navigation[0]

const teamLabels = {
  secretary: 'Secretaria',
  manager: 'Gestão',
  professional: 'Profissional',
  owner: 'Proprietário',
}
const accountsPath = 'admin/psychologists'

function Sidebar({
  profile,
  count,
  contacts,
  outstanding,
  unread,
  sessions,
  close,
}: {
  profile: Profile
  count?: number
  contacts?: number
  unread?: number
  outstanding?: number
  sessions?: number
  close?: () => void
}) {
  const admin = profile.role === 'admin'
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  async function logout() {
    setPending(true)
    try {
      await api('logout', {})
      location.replace('/entrar')
    } catch (e) {
      setError(message(e))
      setPending(false)
    }
  }
  return (
    <div className="sidebar">
      <div className="row">
        <Brand
          appearance={profile.appearance}
          subtitle={admin ? 'Super Admin' : 'Painel Clínico'}
        />
        {close && (
          <button aria-label="Fechar menu" onClick={close}>
            <X size={20} />
          </button>
        )}
      </div>
      <nav>
        <h3>Menu</h3>
        {admin ? (
          <>
            <a
              className="button"
              aria-current={billingPage || profilePage ? undefined : 'page'}
              href="/painel"
            >
              <Users />
              Consultórios
            </a>
            <a
              className="button"
              aria-current={billingPage ? 'page' : undefined}
              href="/painel/assinatura"
            >
              <CreditCard />
              Assinaturas e faturas
            </a>
            <a
              className="button"
              href="/painel/perfil"
              aria-current={profilePage ? 'page' : undefined}
            >
              <UserRound />
              Meu Perfil
            </a>
          </>
        ) : (
          <>
            {navigation
              .filter((item) => accessible(profile, item.title))
              .map(({ title, path, icon: Icon }) => (
                <a
                  key={path}
                  className="button"
                  aria-current={
                    (
                      accessible(profile, section.title)
                        ? path === section.path
                        : title === 'Contatos'
                    )
                      ? 'page'
                      : undefined
                  }
                  href={scopedPath(profile, path)}
                >
                  <Icon />
                  {title === 'Agenda Clínica' ? 'Agenda' : title}
                  {title === 'Agenda Clínica' && sessions !== undefined && (
                    <span title="Sessões na semana" className="counter">
                      {sessions}
                    </span>
                  )}
                  {title === 'Cobranças' && !!outstanding && (
                    <span className="counter outstanding">{outstanding}</span>
                  )}
                  {title === 'Notificações' && !!unread && (
                    <span className="counter" aria-label={unread + ' não lidas'}>
                      {unread}
                    </span>
                  )}
                  {title === 'Pacientes' && count !== undefined && (
                    <span className="counter">{count}</span>
                  )}
                  {title === 'Contatos' && contacts !== undefined && (
                    <span title="Contatos recebidos" className="counter">
                      {contacts}
                    </span>
                  )}
                </a>
              ))}
          </>
        )}
      </nav>
      <div className="profile">
        <Feedback error={error} />
        <button className="secondary" onClick={logout} disabled={pending}>
          <LogOut />
          {pending ? 'Saindo…' : 'Sair'}
        </button>
        <div className="person">
          <span className="avatar">{initials(profile.name)}</span>
          <div>
            <strong>{profile.name}</strong>
            <small>
              {admin
                ? 'Administração'
                : profile.role === 'staff' && profile.membership_role
                  ? teamLabels[profile.membership_role] + ' · ' + profile.organization_name
                  : (profile.crp ? 'CRP ' + profile.crp + ' · ' : '') + 'Plano mensal Psique'}
            </small>
          </div>
        </div>
      </div>
    </div>
  )
}

function NewAccount({ close, save }: { close: () => void; save: (account: Account) => void }) {
  const { field, pending, submit, error } = useForm<Account>(accountsPath, save)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  return (
    <dialog
      aria-labelledby="new-title"
      ref={dialog}
      onCancel={(e) => {
        if (pending) e.preventDefault()
      }}
      onClose={close}
    >
      <div className="row sectionTitle">
        <div>
          <h2 id="new-title">Novo psicólogo</h2>
          <p>Cadastro do consultório e ativação pelo próprio profissional.</p>
        </div>
        <button disabled={pending} aria-label="Fechar" onClick={() => dialog.current?.close()}>
          <X />
        </button>
      </div>
      <form noValidate onSubmit={submit} autoComplete="off">
        {field('name', 'Nome completo')}
        {field('email', 'E-mail profissional', { type: 'email' })}
        <div className="pair">
          {field('crp', 'CRP', { placeholder: '12/12345' })}
          {field('plan', 'Plano', {choices: <option value="monthly">Plano mensal Psique</option>})}
        </div>
        {field('active', 'Situação', {
          choices: (
            <>
              <option value="active">Ativo</option>
              <option value="suspended">Suspenso</option>
            </>
          ),
        })}
        <div className="notice">
          <ShieldCheck />O profissional recebe um link privado para definir a própria senha e
          confirmar o e-mail. Se estiver suspenso, o link é enviado ao ativar. A divulgação e novas
          consultas dependem da revisão de registro e identidade.
        </div>
        <Feedback error={error} />
        <div className="actions">
          <button type="button" disabled={pending} onClick={() => dialog.current?.close()}>
            Cancelar
          </button>
          <button className="primary" disabled={pending}>
            {pending ? 'Salvando…' : 'Cadastrar'}
          </button>
        </div>
      </form>
    </dialog>
  )
}

function Records({
  title,
  columns,
  children,
}: {
  title: string
  columns: string[]
  children: ReactNode
}) {
  return (
    <section className="card">
      <h2 className="sectionTitle">{title}</h2>
      {children ? (
        <table>
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      ) : (
        <p className="empty">Nenhum registro até o momento.</p>
      )}
    </section>
  )
}

function ContactTime({ value }: { value: string }) {
  return (
    <time dateTime={value}>
      {new Date(value).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}
    </time>
  )
}

function Channels({ person }: { person: Pick<Contact, 'email' | 'phone'> }) {
  return (
    <>
      {person.email && (
        <div>
          <bdi>{person.email}</bdi>
        </div>
      )}
      {person.phone && (
        <div>
          <bdi>{person.phone}</bdi>
        </div>
      )}
    </>
  )
}

function ContactMessage({ text }: { text: string }) {
  const [expanded, expand] = useState(false)
  const preview = Array.from(text.split('\n', 4).join('\n')).slice(0, 100).join('')
  const long = preview !== text
  return (
    <>
      <bdi className="contactMessage">{long && !expanded ? preview + '…' : text}</bdi>
      {long && (
        <button
          type="button"
          className="messageToggle"
          aria-expanded={expanded}
          onClick={() => expand(!expanded)}
        >
          {expanded ? 'Ver menos' : 'Ver mais'}
        </button>
      )}
    </>
  )
}

function ReviewDialog({
  review,
  close,
  saved,
}: {
  review: LeadReview
  close: () => void
  saved: () => void
}) {
  const form = useForm('leads/reviews/' + review.id, saved)
  return (
    <Modal
      title="Revisar contato"
      subtitle="Compare os dados da época do envio."
      close={close}
      pending={form.pending}
    >
      <form onSubmit={form.submit} className="leadComparison">
        <div className="leadSnapshot">
          <h3>Novo envio</h3>
          <strong>
            <bdi>{review.name}</bdi>
          </strong>
          <Channels person={review} />
          {review.message && <bdi className="contactMessage">{review.message}</bdi>}
        </div>
        <div>
          <h3>Contatos encontrados</h3>
          {review.candidates.map((person) => (
            <div className="leadCandidate" key={person.id}>
              <strong>
                <bdi>{person.name}</bdi>
              </strong>
              <Channels person={person} />
            </div>
          ))}
        </div>
        <p>Confirmar arquiva o envio sem alterar os contatos.</p>
        <Feedback error={form.error} />
        <button className="primary" disabled={form.pending}>
          {form.pending ? 'Salvando…' : 'Manter separados'}
        </button>
      </form>
    </Modal>
  )
}

function Contacts({
  version,
  readOnly = false,
  convert,
  disabled,
}: {
  version: number
  readOnly?: boolean
  convert?: (contact: Contact) => void
  disabled?: boolean
}) {
  const [search,setSearch]=useState('')
  const [filter,setFilter]=useState<LeadFilter>('all')
  const [reviewSearch,setReviewSearch]=useState('')
  const [revision, refresh] = useState(0)
  const feed=usePages<Contact,CountedPage<Contact>>('leads/page',{search,filter,limit:50},version,true)
  const reviews=usePages<LeadReview,CountedPage<LeadReview>>(readOnly ? null : 'leads/reviews/page',{search:reviewSearch,limit:25},revision,true)
  const [active, select] = useState<LeadReview>()
  const notify = useToast()
  const data=feed.data?.items??[]
  const hadReviews=useRef(false)
  if(reviews.data?.total)hadReviews.current=true
  const filters: [LeadFilter,string][] = convert ? [['all','Todos'],['converted','Convertidos'],['unconverted','A converter'],['legacy_review','Histórico ambíguo']] : [['all','Todos'],['legacy_review','Histórico ambíguo']]
  return (
    <>
      {!readOnly && (hadReviews.current || reviewSearch || reviews.error) ? (
        <section className="card">
          <div className="sectionTitle">
            <h2>Revisão de contatos</h2>
            <p>Os dados recebidos correspondem a mais de um contato ou há dúvidas no histórico.</p>
            <label className="field">Buscar revisão por nome, e-mail ou telefone <input value={reviewSearch} onChange={e=>setReviewSearch(e.target.value)}/></label>
          </div>
          {reviews.data?.items.map((r) => (
            <div className="row leadReview" key={r.id}>
              <div id={'review-' + r.id}>
                <strong>
                  <bdi>{r.name}</bdi>
                </strong>
                <small>
                  Recebido em <ContactTime value={r.received_at} />
                </small>
              </div>
              <button
                className="secondary"
                aria-describedby={'review-' + r.id}
                onClick={() => select(r)}
              >
                Revisar
              </button>
            </div>
          ))}
          {reviews.data?.matching===0&&<p className="empty">Nenhuma revisão encontrada.</p>}
          <ListPager size={reviews.data?.items.length??0} total={reviews.data?.total} matching={reviews.data?.matching} more={!!reviews.data?.next_cursor} pending={reviews.pending} error={reviews.error} next={reviews.next} refresh={reviews.refresh}/>
        </section>
      ) : null}
      <div className="card">
        <label className="field">Buscar contato por nome, e-mail ou telefone <input value={search} onChange={e=>setSearch(e.target.value)}/></label>
        <div className="agendaTabs" role="group" aria-label="Filtrar contatos">
          {filters.map(([code,label])=><button key={code} aria-pressed={filter===code} onClick={()=>setFilter(code)}>{label}</button>)}
        </div>
      </div>
      <Records
        title="Contatos recebidos"
        columns={['Nome', 'E-mail e telefone', 'Mensagem', 'Último contato', 'Ações']}
      >
        {data.length > 0 &&
          data.map((c) => (
            <tr key={c.id}>
              <td>
                <strong>
                  <bdi>{c.name}</bdi>
                </strong>
                {c.legacy_review && (
                  <small>
                    <span className="badge off">Histórico ambíguo</span>
                  </small>
                )}
              </td>
              <td className="contactChannels">
                <Channels person={c} />
              </td>
              <td data-label="Mensagem">
                {c.message ? <ContactMessage key={c.message} text={c.message} /> : '—'}
              </td>
              <td data-label="Último contato">
                <ContactTime value={c.last_contact_at} />
              </td>
              <td>
                <div className="contactActions">
                  {c.phone && /^\+[1-9]\d{1,14}$/.test(c.phone) ? (
                    <a
                      className="button whatsapp"
                      href={'https://wa.me/' + c.phone.slice(1)}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={'Abrir WhatsApp de ' + c.name}
                    >
                      <MessageCircle />
                      WhatsApp
                    </a>
                  ) : (
                    <small>Sem telefone</small>
                  )}
                  {convert &&
                    (c.converted ? (
                      <span className="badge">Paciente cadastrado</span>
                    ) : (
                      <button
                        className="secondary"
                        disabled={disabled}
                        onClick={() => convert(c)}
                        aria-label={'Converter ' + c.name + ' em paciente'}
                      >
                        <UserPlus />
                        Criar paciente
                      </button>
                    ))}
                </div>
              </td>
            </tr>
          ))}
      </Records>
      <ListPager size={data.length} total={feed.data?.total} matching={feed.data?.matching} more={!!feed.data?.next_cursor} pending={feed.pending} error={feed.error} next={feed.next} refresh={feed.refresh}/>
      {active && (
        <ReviewDialog
          review={active}
          close={() => select(undefined)}
          saved={() => {
            select(undefined)
            notify('Revisão registrada. Os contatos continuam separados.')
            refresh((n) => n + 1)
          }}
        />
      )}
    </>
  )
}

function Admin({ creating, close }: { creating: boolean; close: () => void }) {
  const list=useListPage<'all'|'active'|'suspended'|'restricted'>('all')
  const [revision,reload]=useState(0)
  const {data,error}=useData<AdminDirectoryPage>(accountsPath+'?'+list.query,revision)
  const notify = useToast()
  const [failure, setFailure] = useState('')
  const [pending, setPending] = useState('')
  function saved(account: Account) {
    list.reset(); reload(v=>v+1)
    close()
    setFailure('')
    notify('Cadastro de ' + account.name + ' confirmado.')
  }
  async function toggle(account: Account) {
    setPending(account.psychologist_id)
    setFailure('')
    try {
      const updated = await api<Account>(
        accountsPath + '/' + account.psychologist_id,
        { active: !account.active },
        'PATCH',
      )
      list.reset(); reload(v=>v+1)
      notify('Conta de ' + updated.name + (updated.active ? ' ativada.' : ' suspensa.'))
    } catch (e) {
      setFailure(message(e))
    } finally {
      setPending('')
    }
  }
  return (
    <>
      {creating && <NewAccount close={close} save={saved} />}
      <Feedback error={failure} />
      <SignupReviews />
      <ProfessionalReviews />
      <RuntimeHealthPanel />
      <section className="card adminDirectoryFilter">
        <ListControls list={list} label="consultório" filters={ [['all','Todos'],['active','Ativos'],['suspended','Suspensos'],['restricted','Com restrições']] }/>
        {data&&<p>Total: {data.totals.all} · Ativos: {data.totals.active} · Suspensos: {data.totals.suspended} · Com restrições: {data.totals.restricted}</p>}
      </section>
      {!data ? <Load error={error}/> : <>
      <Records
        title="Lista de consultórios"
        columns={['Consultório', 'CRP', 'Plano', 'Situação', 'Ação']}
      >
        {data.items.length > 0 &&
          data.items.map((a) => (
            <tr key={a.psychologist_id}>
              <td>
                <div className="person">
                  <span className="avatar">{initials(a.name)}</span>
                  <div>
                    <strong>{a.name}</strong>
                    <small>{a.email}</small>
                  </div>
                </div>
              </td>
              <td data-label="CRP">{a.crp ?? '—'}</td>
              <td data-label="Plano">
                {'Plano mensal Psique'}
                {a.plan!=='monthly' && a.plan!=='Mensal' && <small>Rótulo legado: {a.plan}</small>}
                {a.trial && <small>{trialText(a.trial)}</small>}
              </td>
              <td>
                <span className={a.active ? 'badge' : 'badge off'}>
                  {a.active ? 'Ativo' : 'Suspenso'}
                </span>
                {a.activation_pending && <small>Primeiro acesso pendente</small>}
                {a.billing_blocked && a.trial?.state !== 'expired' && (
                  <small>Restrição de novos cadastros por atraso</small>
                )}
              </td>
              <td>
                <button disabled={!!pending} className="secondary" onClick={() => toggle(a)}>
                  {pending === a.psychologist_id ? 'Salvando…' : a.active ? 'Suspender' : 'Ativar'}
                </button>
              </td>
            </tr>
          ))}
      </Records>
      <ListNavigation page={list.page} cursor={data.next_cursor} next={list.next} previous={list.previous}/></>}
    </>
  )
}

export function Panel() {
  const { data: profile, error, setData: updateProfile } = useData<Profile>('me')
  const [inboxRevision, refreshInbox] = useState(0)
  const inbox = useData<NotificationFeed>(
    profile?.membership_role === 'owner' ? 'notifications?count=1' : null,
    inboxRevision,
    true,
  )
  const staff = profile?.role === 'staff'
  const coordinator = staff && profile.membership_role !== 'professional'
  const clinical =
    !!profile &&
    profile.role !== 'admin' &&
    scopedPage &&
    accessible(profile, section.title) &&
    !(staff && section.title === 'Contatos')
  useEffect(() => {
    if (clinical && staff && !coordinator && !selected)
      location.replace(section.path + '?professional_id=self')
  }, [clinical, staff, coordinator])
  const staffPage = staff && accessible(profile, section.title) && section.title !== 'Contatos'
  const staffContactsPage = staff && !staffPage
  const directory = useData<Directory>(
    clinical ||
      (staffContactsPage && !coordinator) ||
      (!!profile && profile.role === 'psychologist' && location.pathname === '/painel')
      ? 'care'
      : null,
    0,
    true,
  )
  const selectedProfessional = directory.data?.choices.find((p) =>
    !staffContactsPage && selected && selected !== 'self'
      ? p.id === selected
      : p.self && !coordinator,
  )
  const readOnly = clinical && !selectedProfessional?.active
  const restricted = profile?.billing_blocked || !!directory.data?.restricted
  const verificationRestricted =
    (clinical ||
      (staffContactsPage && !coordinator) ||
      (!!profile && profile.role === 'psychologist' && location.pathname === '/painel')) &&
    selectedProfessional?.can_admit !== true
  const creationRestricted = restricted || verificationRestricted
  const clinicalRecord=profile?.activity==='psychology' && (profile.membership_role==='owner'||profile.membership_role==='professional') && selectedProfessional?.self===true && selectedProfessional.active && selectedProfessional.can_admit
  const professional = clinical
    ? !!selectedProfessional && (!staff || !!selected)
    : profile?.role === 'psychologist'
  const onContacts = staff
    ? !staffPage
    : profile?.role === 'psychologist' && section.title === 'Contatos'
  const summary = useData<Summary>(professional ? 'summary' : null, 0, (!staff && !onContacts) || section.title === 'Disponibilidade')
  const [leadRevision,refreshLeads]=useState(0)
  const staffContacts = useData<Pick<Summary, 'contacts'>>(
    staffPage || onContacts ? 'leads?count=1' : null,
    0,
    true,
  )
  const myDirectory = profile?.activity === 'psychology' &&
    (profile.membership_role === 'owner' || profile.membership_role === 'professional')
  const personal = useData<{total:number}>(myDirectory ? 'directory/requests/count' : null, 0, true)
  const general = staffContacts.data?.contacts ?? summary.data?.contacts
  const contacts = general === undefined ? general : general + (personal.data?.total ?? 0)
  const onAgenda = section.path === '/painel/agenda'
  const [action, open] = useState<ScheduleAction>()
  const [filter, setFilter] = useState<Filter>('Hoje')
  const [revision, refresh] = useState(0)
  const [chargeRevision, refreshCharges] = useState(0)
  const onCharges = section.title === 'Cobranças'
  const search = usePatientSearch(
    professional ? (onCharges ? 'charges/patients/page' : onAgenda ? 'appointments/patients/page' : null) : null,
    onAgenda || onCharges,
  )
  const { query } = search
  const charges = useData<ChargeDashboard>(
    professional && (onCharges || section.title === 'Visão Geral') ? 'charges/summary' : null,
    revision + chargeRevision,
    true,
  )
  const outstanding = charges.data ? charges.data.totals.open.count + charges.data.totals.late.count : summary.data?.outstanding
  const weeklySchedule = useData<CalendarData>(professional ? 'appointments/week' : null,revision,true)
  const agendaSchedule = usePages<Appointment,AgendaPage>(professional && onAgenda ? 'appointments/page' : null,
    {filter:agendaFilterCode[filter],search:search.query,patient_id:search.selected,limit:50},revision,true)
  const schedule = onAgenda ? agendaSchedule : weeklySchedule
  const sessions = weeklySchedule.data?.items.filter(
    (item) => item.this_week && item.status !== 'cancelled',
  ).length
  const showPatients =
    section.title === 'Pacientes' || (!onCharges && !onAgenda && query.trim() !== '')
  const [patientFilter,filterPatients]=useState<PatientListFilter>('all')
  const [listingRevision,refreshListing]=useState(0)
  const listing = usePages<Patient,CountedPage<Patient>>(professional && showPatients ? 'patients/page' : null,{search:query,filter:patientFilter,limit:50},listingRevision,true)
  const [editing, setEditing] = useState<Patient>()
  const [contact, convert] = useState<Contact>()
  const notify = useToast()
  const drawer = useRef<HTMLDialogElement>(null)
  const add = useRef<HTMLButtonElement>(null)
  const [creating, setCreating] = useState(false)
  useEffect(() => {
    if (!profile) return
    const check = () =>
      api<Profile>('me')
        .then((next) => {
          if (
            next.organization_id !== profile.organization_id ||
            next.membership_role !== profile.membership_role ||
            next.simulation !== profile.simulation
          )
            location.reload()
          else if (
            JSON.stringify(next.appearance) !== JSON.stringify(profile.appearance) ||
            next.billing_blocked !== profile.billing_blocked ||
            next.trial?.state !== profile.trial?.state ||
            next.grace_until !== profile.grace_until
          )
            updateProfile(next)
        })
        .catch(() => {})
    const timer = setInterval(check, 60000)
    window.addEventListener('focus', check)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', check)
    }
  }, [profile])
  if (!profile)
    return (
      <main className="center">
        <Load error={error} />
      </main>
    )
  const admin = profile.role === 'admin'
  const finance = !staff && billingPage
  const title = profilePage
    ? 'Meu Perfil'
    : staff && !staffPage
      ? 'Contatos'
      : finance
        ? admin
          ? 'Assinaturas e faturas'
          : 'Minha Assinatura'
        : admin
          ? 'Consultórios'
          : section.title
  const subtitle =
    staff && staffPage
      ? profile.organization_name + ' · ' + teamLabels[profile.membership_role!]
      : staff
        ? profile.organization_name +
          ' · ' +
          (profile.membership_role === 'professional' ? 'Somente leitura' : 'Recebimento e revisão')
        : {
            'Visão Geral':
              new Date(
                (schedule.data?.today ?? new Date().toISOString().slice(0, 10)) + 'T12:00Z',
              ).toLocaleDateString('pt-BR', {
                weekday: 'long',
                day: 'numeric',
                month: 'long',
                timeZone: 'UTC',
              }) + ' · Cadastro de pacientes controlado internamente',
            'Agenda Clínica': 'Sessões de hoje, próximas consultas e histórico realizado',
            Pacientes: 'Cadastro interno do consultório',
            Cobranças: 'Controle de recebimentos, pendências e cobranças',
            Contatos: 'Solicitações enviadas pelo formulário público.',
            Notificações: 'Avisos sobre avaliação, mensalidades e mudanças no plano.',
            'Minha Assinatura': 'Acompanhe seu plano e suas faturas do Psique.',
            'Assinaturas e faturas': 'Receita recorrente e pagamentos dos profissionais.',
            Equipe: 'Gerencie as funções e os acessos da sua equipe.',
            'Meu Perfil': 'Dados pessoais, profissionais e segurança da sua conta.',
            Configurações: 'Identidade, portal e comunicações do consultório.',
            Integrações: 'Gerencie as conexões do consultório.',
            Disponibilidade: 'Horários e valores padrão para o atendimento.',
          }[title]
  function changed(person: Patient, action: 'create' | 'update' | 'delete') {
    refreshListing(n=>n+1)
    if (!staff) void api<Summary>('summary').then(value=>summary.setData(value)).catch(()=>{})
    if (contact) {
      refreshLeads(n=>n+1)
      convert(undefined)
    }
    if (action === 'update') refresh((n) => n + 1)
    search.change('')
    notify(
      { create: 'Cadastro confirmado', update: 'Dados atualizados', delete: 'Cadastro excluído' }[
        action
      ] +
        ' · ' +
        person.name,
    )
    setCreating(false)
    setEditing(undefined)
  }
  return (
    <div className="layout" data-palette={profile.appearance?.palette}>
      <aside>
        <Sidebar
          profile={profile}
          count={summary.data?.patients}
          contacts={contacts}
          sessions={sessions}
          outstanding={outstanding}
          unread={inbox.data?.unread}
        />
      </aside>
      <dialog
        className="drawer"
        ref={drawer}
        aria-label="Menu"
        onClick={(e) => {
          if (e.target === drawer.current) drawer.current.close()
        }}
      >
        <Sidebar
          profile={profile}
          count={summary.data?.patients}
          contacts={contacts}
          sessions={sessions}
          outstanding={outstanding}
          unread={inbox.data?.unread}
          close={() => drawer.current?.close()}
        />
      </dialog>
      <div className="page">
        <header>
          <div className="top">
            <div className="heading">
              <button
                className="mobile"
                aria-label="Abrir menu"
                onClick={() => drawer.current?.showModal()}
              >
                <Menu size={20} />
              </button>
              <div>
                <h1>{title}</h1>
                <p>
                  {admin && !finance && !profilePage
                    ? 'Gerencie o acesso dos profissionais ao Psique.'
                    : subtitle}
                </p>
              </div>
            </div>
            {(staff && !staffPage) ||
            readOnly ||
            (staff && title === 'Integrações') ||
            title === 'Meu Perfil' ||
            title === 'Configurações' ||
            title === 'Equipe' ||
            title === 'Notificações' ||
            (admin && finance) ? null : admin ? (
              <button ref={add} className="primary" onClick={() => setCreating(true)}>
                <UserPlus />
                Novo psicólogo
              </button>
            ) : (
              <div className="clinicalActions">
                {(title === 'Visão Geral' || title === 'Pacientes' || onCharges || onAgenda) && (
                  <PatientSearch search={search} />
                )}
                {!coordinator && (
                  <button
                    ref={add}
                    className="secondary"
                    disabled={
                      creationRestricted || !summary.data || (showPatients && !listing.data)
                    }
                    onClick={() => setCreating(true)}
                  >
                    <UserPlus />
                    Novo paciente
                  </button>
                )}
                <button
                  className="primary"
                  disabled={creationRestricted || !schedule.data || !summary.data}
                  onClick={() => open({ type: 'new' })}
                >
                  <Plus />
                  Novo Agendamento
                </button>
              </div>
            )}
          </div>
        </header>
        <main>
          {selectedProfessional && !selectedProfessional.can_admit && (
            <p className="notice">
              Novas admissões e consultas para {selectedProfessional.name} aguardam revisão do
              registro e da identidade. Atendimentos e pagamentos existentes continuam disponíveis.{' '}
              {selectedProfessional.self ? (
                <a href="/painel/perfil">Conferir Meu Perfil</a>
              ) : (
                'Procure o profissional responsável.'
              )}
            </p>
          )}
          {profile.profile_incomplete && !profilePage && location.pathname === '/painel' && (
            <section className="card profilePrompt">
              <div>
                <h2>Complete seu perfil</h2>
                <p>Confira seus dados e as opções de segurança da sua conta.</p>
              </div>
              <a className="button secondary" href="/painel/perfil">
                Abrir Meu Perfil
              </a>
            </section>
          )}
          {onContacts && myDirectory && (
              <DirectoryInbox />
            )}
          {profilePage ? (
            <MyProfile />
          ) : staff && !staffPage ? (
            <Contacts
              version={leadRevision}
              readOnly={profile.membership_role === 'professional'}
              convert={coordinator ? undefined : convert}
              disabled={creationRestricted || !selectedProfessional?.active}
            />
          ) : admin && finance ? (
            <Billing admin />
          ) : admin ? (
            <Admin
              creating={creating}
              close={() => {
                setCreating(false)
                add.current?.focus()
              }}
            />
          ) : (
            <>
              {clinical &&
                directory.data &&
                (staff || directory.data.choices.length > 1 || !!selected) && (
                  <section className="card careScope">
                    {staff && !coordinator ? (
                      <strong>Profissional · {selectedProfessional?.name}</strong>
                    ) : (
                      <label>
                        Profissional responsável
                        <select
                          value={selectedProfessional?.id ?? ''}
                          onChange={(event) => {
                            const choice = directory.data?.choices.find(
                              (p) => p.id === event.target.value,
                            )
                            if (choice)
                              location.assign(
                                section.path + (choice.self ? '' : '?professional_id=' + choice.id),
                              )
                          }}
                        >
                          <option disabled value="">
                            Escolha um profissional
                          </option>
                          {directory.data.choices.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                              {directory.data!.choices.some(
                                (other) => other.id !== p.id && other.name === p.name,
                              )
                                ? ' · ' + p.id.slice(0, 8)
                                : ''}
                              {p.self ? ' · Você' : ''}
                              {p.active ? '' : ' · Inativo'}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <p>
                      {!selectedProfessional
                        ? 'Selecione quem atende para consultar os registros.'
                        : readOnly
                          ? 'Vínculo inativo. Disponível apenas para consulta.'
                          : coordinator
                            ? 'Coordenação de horários e contatos.'
                            : selectedProfessional.self
                              ? 'Seus pacientes e horários.'
                              : 'Os novos registros ficarão com este profissional.'}
                    </p>
                  </section>
                )}
              {clinical && staff && restricted && (
                <p className="notice">
                  Novos pacientes e consultas estão temporariamente indisponíveis. Procure o
                  titular.
                </p>
              )}
              {profile.trial && profile.trial.state !== 'converted' && (
                <TrialNotice trial={profile.trial} finance={finance} />
              )}
              {((profile.billing_blocked && profile.trial?.state !== 'expired') ||
                profile.grace_until) && (
                <div
                  className={profile.billing_blocked ? 'notice billWarning' : 'notice'}
                  role="status"
                >
                  <div>
                    {profile.billing_blocked
                      ? (profile.grace_until
                          ? 'Assinatura em atraso. '
                          : 'Assinatura sem confirmação vigente. ') +
                        'Novos pacientes, agendamentos e contatos estão suspensos. Os atendimentos existentes e o portal continuam disponíveis.'
                      : 'Mensalidade vencida. Acesso integral até ' +
                        profile.grace_until?.split('-').reverse().join('/') +
                        '. Regularize para continuar recebendo novos pacientes, agendamentos e contatos.'}{' '}
                    {finance ? (
                      'Confira as faturas abaixo.'
                    ) : (
                      <a href="/painel/assinatura">Regularizar assinatura</a>
                    )}
                  </div>
                </div>
              )}
              {schedule.data && schedule.error && (
                <Feedback error={'Não foi possível atualizar a agenda. ' + schedule.error} />
              )}
              {title === 'Notificações' ? (
                <Notifications feed={inbox} recheckCount={()=>refreshInbox(n=>n+1)} />
              ) : finance ? (
                <Billing
                  onNotice={() => refreshInbox((n) => n + 1)}
                  admin={false}
                  onAccount={(a) =>
                    updateProfile((p) =>
                      p && p.organization_id === a.psychologist_id
                        ? {
                            ...p,
                            trial: a.trial,
                            billing_blocked: a.billing_blocked,
                            grace_until: a.grace_until,
                          }
                        : p,
                    )
                  }
                />
              ) : title === 'Cobranças' ? (
                <Charges
                  revision={revision + chargeRevision}
                  search={search}
                  refresh={() => refreshCharges((n) => n + 1)}
                />
              ) : title === 'Configurações' ? (
                <Preferences
                  apply={(appearance) => updateProfile((p) => p && { ...p, appearance })}
                />
              ) : title === 'Integrações' ? (
                <Integrations personalOnly={staff} simulation={profile.simulation} />
              ) : title === 'Equipe' ? (
                <Team />
              ) : title === 'Contatos' ? (
                <Contacts
                  version={leadRevision}
                  convert={convert}
                  disabled={creationRestricted || readOnly || !summary.data}
                />
              ) : clinical && !directory.data ? (
                <Load error={directory.error} />
              ) : clinical && !selectedProfessional ? (
                selected || !coordinator ? (
                  <Feedback error="Profissional indisponível." />
                ) : null
              ) : !summary.data ? (
                <Load error={summary.error} />
              ) : showPatients ? (
                (
                  <Patients
                    clinicalRecord={clinicalRecord}
                    limited={staff}
                    coordinator={coordinator}
                    readOnly={readOnly}
                    items={listing.data?.items??[]}
                    total={listing.data?.total}
                    matching={listing.data?.matching}
                    more={!!listing.data?.next_cursor}
                    pending={listing.pending}
                    error={listing.error}
                    next={listing.next}
                    refresh={listing.refresh}
                    filter={patientFilter}
                    changeFilter={filterPatients}
                    invited={(person) => {
                      refreshListing(n=>n+1)
                      if (!staff) void api<Summary>('summary').then(value=>summary.setData(value)).catch(()=>{})
                      notify(
                        (person.access !== 'inactive' ? 'Convite substituído' : 'Convite gerado') +
                          ' para ' +
                          person.email +
                          (localMail
                            ? '. A entrega fica na fila local privada.'
                            : '. O envio por e-mail foi solicitado.'),
                      )
                    }}
                    create={creationRestricted ? undefined : () => setCreating(true)}
                    edit={setEditing}
                    remove={(person) => changed(person, 'delete')}
                  />
                )
              ) : title === 'Disponibilidade' ? (
                readOnly ? (
                  <p className="notice">Agenda inativa.</p>
                ) : (
                  <Settings
                    key={selectedProfessional?.id ?? 'self'}
                    zone={directory.data!.zone}
                    limited={staff}
                    data={summary.data.availability}
                    reload={async () => {
                      const [currentSummary, currentDirectory] = await Promise.all([
                        api<Summary>('summary'), api<Directory>('care'),
                      ])
                      summary.setData(currentSummary)
                      directory.setData(currentDirectory)
                      return { data: currentSummary.availability, zone: currentDirectory.zone }
                    }}
                    saved={(availability, zone) => {
                      directory.setData((d) => d && { ...d, zone })
                      refresh((n) => n + 1)
                      summary.setData((s) => s && { ...s, availability })
                      notify('Disponibilidade salva.')
                    }}
                  />
                )
              ) : onAgenda ? (
                <Agenda
                  clinicalRecord={clinicalRecord}
                  restricted={creationRestricted}
                  coordinator={coordinator}
                  personal={!clinical || selectedProfessional?.self}
                  readOnly={readOnly}
                  calendar={agendaSchedule.data ?? {today:weeklySchedule.data?.today ?? '',zone:directory.data?.zone ?? '',items:[],next_cursor:null}}
                  loading={!agendaSchedule.data && agendaSchedule.pending}
                  error={!agendaSchedule.data ? agendaSchedule.error : ''}
                  canOpen={!!agendaSchedule.data}
                  next={agendaSchedule.next}
                  refresh={agendaSchedule.refresh}
                  pending={agendaSchedule.pending}
                  open={open}
                  filter={filter}
                  setFilter={setFilter}
                  search={search}
                />
              ) : !schedule.data ? (
                <Load error={schedule.error}/>
              ) : (
                <Overview
                  charges={charges}
                  data={summary.data}
                  calendar={schedule.data}
                  open={open}
                />
              )}
              {action?.type === 'call' ? (
                <MeetingDialog
                  item={action.item}
                  close={() => open(undefined)}
                  saved={(text) => {
                    open(undefined)
                    notify(text)
                    refresh((n) => n + 1)
                  }}
                />
              ) : (
                action &&
                summary.data &&
                schedule.data && (
                  <BookingDialog
                    coordinator={coordinator}
                    responsible={selectedProfessional?.name}
                    action={action}
                    calendar={schedule.data}
                    summary={summary.data}
                    close={() => open(undefined)}
                    saved={(message, target) => {
                      open(undefined)
                      setFilter(target)
                      search.change('')
                      notify(message)
                      refresh((n) => n + 1)
                    }}
                  />
                )
              )}
            </>
          )}
          {!admin && (creating || editing || contact) && (
            <PatientDialog
              contact={contact}
              limited={staff}
              responsible={selectedProfessional?.name}
              person={editing}
              defaultFee={summary.data?.availability?.fee_cents}
              close={() => {
                convert(undefined)
                setEditing(undefined)
                setCreating(false)
              }}
              saved={(person) => changed(person, editing ? 'update' : 'create')}
            />
          )}
        </main>
      </div>
    </div>
  )
}

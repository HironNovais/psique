import { ListPager } from './list-pager.tsx'
import type { PatientListFilter } from '../contracts.ts'
import { frequencyLabels } from '../server/patient-options.ts'
import { useState } from 'react'
import { ExportButton } from './export.tsx'
import { CareTeam } from './care-team.tsx'
import {
  CalendarCheck,
  ClipboardList,
  MessageCircle,
  Users,
  Clock,
  Wallet,
  UserPlus,
  Pencil,
  Trash2,
  ArrowRight,
} from 'lucide-react'
import type { Patient, Summary, CalendarData } from '../contracts.ts'
import {
  api,
  message,
  Feedback,
  useForm,
  initials,
  Modal,
  localMail,
  scopeSuffix,
} from './common.tsx'

import { SessionCard, type ScheduleAction } from './agenda.tsx'

import { money, type ChargeFeed } from './charges.tsx'

export function Overview({
  data,
  charges,
  calendar,
  open,
}: {
  data: Summary
  charges: ChargeFeed
  calendar: CalendarData
  open: (action: ScheduleAction) => void
}) {
  const due = charges.data?.preview
  const outstanding=charges.data && charges.data.totals.open.count + charges.data.totals.late.count
  const week = calendar.items.filter((item) => item.this_week && item.status !== 'cancelled')
  const today = week.filter((item) => item.date === calendar.today)
  const completed = week.filter((item) => item.status === 'completed').length
  const scheduled = week.length - completed
  const schedule = data.availability
  const cards = [
    {
      title: 'Sessões na semana',
      icon: CalendarCheck,
      value: week.length,
      hint: `${completed} ${completed === 1 ? 'realizada' : 'realizadas'} · ${scheduled} ${scheduled === 1 ? 'agendada' : 'agendadas'}`,
      path: 'agenda',
    },
    {
      title: 'Pacientes',
      icon: Users,
      value: data.patients,
      hint: 'Cadastros internos',
      path: 'pacientes',
    },
    {
      title: 'Receita a receber',
      icon: Wallet,
      value: charges.data && money(charges.data.totals.open.cents + charges.data.totals.late.cents),
      hint: outstanding !== undefined
        ? outstanding + (charges.data?.simulation ? ' em aberto · Simulação' : ' em aberto')
        : charges.data
          ? 'Indisponível'
          : '—',
      path: 'cobrancas',
    },
    {
      title: 'Duração da sessão',
      icon: Clock,
      value: schedule && schedule.duration + ' min',
      hint: schedule?.fee_cents != null ? 'Valor padrão de ' + money(schedule.fee_cents) : 'Configurar duração',
      path: 'disponibilidade',
    },
  ]
  return (
    <>
      <section className="indicators" aria-label="Resumo do consultório">
        {cards.map(({ title, icon: Icon, value, hint, path }) => (
          <a className="card indicator" href={'/painel/' + path} key={title}>
            <div className="row">
              <h2>{title}</h2>
              <span className="icon">
                <Icon />
              </span>
            </div>
            <strong>{value ?? '—'}</strong>
            <small>{hint}</small>
          </a>
        ))}
      </section>
      <div className="overview">
        <section className="card">
          <div className="sectionTitle row">
            <div>
              <h2>Agenda de Hoje</h2>
              <p>
                {today.length === 1 ? '1 sessão' : today.length + ' sessões'} · {calendar.zone}
              </p>
            </div>
            <a href="/painel/agenda">
              Ver agenda completa <ArrowRight size={14} />
            </a>
          </div>
          {today.length ? (
            today.map((item) => <SessionCard key={item.id} item={item} open={open} compact />)
          ) : (
            <p className="empty">Nenhuma sessão para hoje.</p>
          )}
        </section>
        <section className="card">
          <div className="sectionTitle">
            <h2>Pendências Financeiras</h2>
            <p>Cobranças de consultas</p>
          </div>
          <Feedback error={charges.error} />
          {due?.length === 0 && <p className="empty">Nenhuma cobrança em aberto.</p>}
          {due?.slice(0, 4).map((c) => (
            <div className="row compact dueRow" key={c.id}>
              <div>
                <b>{c.name}</b>
                <small>
                  {c.state === 'late' ? 'Vencido' : 'Pendente'} ·{' '}
                  {c.due.split('-').reverse().join('/')}
                </small>
              </div>
              <b>{money(c.cents)}</b>
            </div>
          ))}
          <a className="compact" href="/painel/cobrancas">
            {charges.data?.simulation ? 'Ver cobranças simuladas' : 'Ver lançamentos'}{' '}
            <ArrowRight size={14} />
          </a>
        </section>
      </div>
    </>
  )
}

function DeletePatient({
  person,
  close,
  remove,
}: {
  person: Patient
  close: () => void
  remove: (person: Patient) => void
}) {
  const form = useForm(
    'patients/' + person.id,
    () => {
      remove(person)
      close()
    },
    'DELETE',
  )
  return (
    <Modal
      title="Excluir paciente?"
      subtitle="Esta ação não pode ser desfeita."
      close={close}
      pending={form.pending}
    >
      <form onSubmit={form.submit}>
        <div className="person">
          <span className="icon">
            <Trash2 />
          </span>
          <div>
            <strong>{person.name}</strong>
            <small>{person.email}</small>
          </div>
        </div>
        <Feedback error={form.error} />
        <div className="actions">
          <button type="button" disabled={form.pending} onClick={close}>
            Cancelar
          </button>
          <button className="danger" disabled={form.pending}>
            {form.pending ? 'Excluindo…' : 'Confirmar exclusão'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function Patients({
  clinicalRecord,
  limited,
  coordinator,
  readOnly,
  items,
  filter,
  changeFilter,
  total,
  matching,
  more,
  pending,
  error,
  next,
  refresh,
  create,
  edit,
  remove,
  invited,
}: {
  clinicalRecord?:boolean
  limited?: boolean
  coordinator?: boolean
  readOnly?: boolean
  invited: (person: Patient) => void
  items: Patient[]
  filter: PatientListFilter
  changeFilter: (value:PatientListFilter)=>void
  total?:number
  matching?:number
  more:boolean
  pending:boolean
  error:string
  next:()=>void
  refresh:()=>void
  create?: () => void
  edit: (person: Patient) => void
  remove: (person: Patient) => void
}) {
  const [deleting, setDeleting] = useState<Patient>()
  const [team, editTeam] = useState<Patient>()

  const [sending, setSending] = useState('')
  const [failure, setFailure] = useState('')
  async function send(person: Patient) {
    setSending(person.id)
    setFailure('')
    try {
      await api('patients/' + person.id + '/invite', { expected_email: person.email })
      invited(person)
    } catch (e) {
      setFailure(message(e))
    } finally {
      setSending('')
    }
  }
  const inviteButton = (person: Patient) =>
    !person.additional_care &&
    !limited &&
    !readOnly &&
    person.access !== 'active' && (
      <button className="invite" disabled={!!sending} onClick={() => send(person)}>
        {sending === person.id
          ? 'Gerando…'
          : person.access !== 'inactive'
            ? 'Reenviar convite'
            : 'Enviar convite'}
      </button>
    )
  const whatsapp = (person: Patient, label = false) =>
    !person.additional_care &&
    !coordinator &&
    !readOnly &&
    person.has_mobile && (
      <a
        className="button whatsapp"
        title="Abrir WhatsApp"
        aria-label={'Abrir WhatsApp de ' + person.name}
        href={'/api/patients/' + person.id + '/whatsapp' + scopeSuffix}
        target="_blank"
        rel="noopener noreferrer"
      >
        <MessageCircle />
        {label && 'WhatsApp'}
      </a>
    )
  const rows=items
  return (
    <>
      <div className="row patientHeading">
        <div>
          <h2>Pacientes</h2>
          <p>
            {readOnly
              ? 'Histórico preservado.'
              : coordinator
                ? 'Dados de contato para agendamento.'
                : limited
                  ? 'Pacientes sob sua responsabilidade.'
                  : !localMail
                    ? 'Convide o paciente pelo e-mail de acesso ao portal.'
                    : 'Convites ficam na caixa local privada. Nenhum e-mail real é enviado.'}
          </p>
        </div>
        {!limited && (
          <div
            className="agendaTabs patientFilters"
            role="group"
            aria-label="Filtrar acesso ao portal"
          >
            {([['all','Todos'],['active','Ativo'],['pending','Aguardando ativação']] as const).map(([code,label]) => (
              <button key={code} aria-pressed={code === filter} onClick={() => changeFilter(code)}>
                {label}
              </button>
            ))}
          </div>
        )}
        {!coordinator && <ExportButton limited={limited} />}
        {!readOnly && !coordinator && (
          <button className="primary" disabled={!create} onClick={create}>
            <UserPlus />
            Cadastrar paciente
          </button>
        )}
      </div>
      <Feedback error={failure} />
      <section
        className={
          'card patientTable' + (coordinator ? ' contactOnly' : limited ? ' limitedPatients' : '')
        }
        aria-label="Lista de pacientes"
        tabIndex={0}
      >
        {!rows.length ? (
          <p className="empty">
            {pending && total===undefined ? 'Buscando pacientes…' : error && total===undefined ? 'Não foi possível carregar os pacientes.' : total ? 'Nenhum paciente encontrado.' : 'Nenhum paciente cadastrado.'}
          </p>
        ) : (
          <table aria-label="Pacientes cadastrados">
            <thead>
              <tr>
                <th>Paciente</th>
                {!coordinator && <th>Frequência</th>}
                {!limited && (
                  <>
                    <th>Valor da sessão</th>
                    <th>Portal</th>
                  </>
                )}
                {!coordinator && <th>Ações</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((person) => (
                <tr key={person.id}>
                  <td>
                    <div className="person">
                      <span className="avatar">{initials(person.name)}</span>
                      <div>
                        <strong>{person.name}</strong>
                        <small>{person.email}</small>
                        {person.additional_care && <small>Atendimento compartilhado</small>}
                        {!limited && (
                          <button className="teamLink" aria-label={'Equipe de atendimento de ' + person.name}
                            onClick={() => editTeam(person)}><Users />Equipe de atendimento</button>
                        )}
                        {whatsapp(person, true)}
                        {inviteButton(person)}
                      </div>
                    </div>
                  </td>
                  {!coordinator && <td data-label="Frequência">{frequencyLabels[person.frequency]}</td>}
                  {!limited && (
                    <>
                      <td data-label="Valor da sessão">
                        {person.fee_cents === null ? (
                          'Não informado'
                        ) : (
                          <strong>{money(person.fee_cents)}</strong>
                        )}
                      </td>
                      <td data-label="Portal">
                        <span className={person.access === 'active' ? 'badge' : 'badge off'}>
                          {
                            {
                              active: 'Ativado',
                              invited: 'Convite gerado',
                              inactive: 'Sem acesso',
                              expired: 'Convite expirado',
                              revoked: 'Convite revogado',
                            }[person.access]
                          }
                        </span>
                        {inviteButton(person)}
                      </td>
                    </>
                  )}
                  {!coordinator && (
                    <td>
                      <div className="actions">
                        {whatsapp(person)}
                        {(!limited || !person.additional_care) && <ExportButton person={person} limited={limited} />}
                        {clinicalRecord && <a className="button secondary" href={'/painel/prontuario?paciente='+encodeURIComponent(person.id)} title="Prontuário psicológico" aria-label={'Abrir prontuário de '+person.name}><ClipboardList/></a>}
                        {!readOnly && !person.additional_care && (
                          <button
                            className="secondary"
                            title="Editar"
                            aria-label={'Editar ' + person.name}
                            onClick={() => edit(person)}
                          >
                            <Pencil />
                          </button>
                        )}
                        {!limited && !readOnly && !person.additional_care && (
                          <button
                            className="error"
                            title="Excluir"
                            aria-label={'Excluir ' + person.name}
                            onClick={() => setDeleting(person)}
                          >
                            <Trash2 />
                          </button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <ListPager size={rows.length} total={total} matching={matching} more={more} pending={pending} error={error} next={next} refresh={refresh}/>
      {team && <CareTeam person={team} close={() => editTeam(undefined)} refresh={refresh} />}
      {deleting && (
        <DeletePatient person={deleting} close={() => setDeleting(undefined)} remove={remove} />
      )}
    </>
  )
}

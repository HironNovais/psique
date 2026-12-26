import { modeLabels } from '../server/patient-options.ts'
import { useEffect, useRef, useState } from 'react'
import { CalendarClock, Plus, ClipboardList } from 'lucide-react'
import { BookingTimes } from './booking-times.tsx'
import type { PatientFilter } from './patient-search.tsx'
import type { Appointment, CalendarData, AgendaFilter, AgendaPage, PatientChoice, Page, Summary } from '../contracts.ts'
import { usePages } from './paging.ts'
import { meetingLabels } from './google.tsx'
import { Feedback, Load, Modal, useForm } from './common.tsx'

export type Filter =
  'Hoje' | 'Próximas' | 'Realizadas' | 'Canceladas' | 'Anteriores' | 'Solicitações' | 'Revisar'
export const agendaFilterCode: Record<Filter,AgendaFilter> = { Hoje:'today', Próximas:'upcoming', Realizadas:'completed', Canceladas:'cancelled', Anteriores:'past', Solicitações:'requests', Revisar:'review' }
export type ScheduleAction =
  | { type: 'call'; item: Appointment }
  | { type: 'new' }
  | { type: 'move' | 'declined' | 'completed' | 'cancelled'; item: Appointment }
type Open = (action: ScheduleAction) => void

const dateLabel = (date: string) => date.split('-').reverse().join('/')
const labels = { scheduled: 'Agendada', completed: 'Realizada', cancelled: 'Cancelada' }

function category(item: Appointment, today: string): Filter {
  if (item.status === 'completed') return 'Realizadas'
  if (item.status === 'cancelled') return 'Canceladas'
  if (item.date < today) return 'Anteriores'
  return item.date === today ? 'Hoje' : 'Próximas'
}

import { scopeSuffix } from './common.tsx'
type Permissions = { coordinator?: boolean; personal?: boolean; readOnly?: boolean; clinicalRecord?:boolean }
export function SessionCard({
  item,
  open,
  compact = false,
  clinicalRecord,
  coordinator,
  personal = true,
  readOnly,
}: {
  item: Appointment
  open: Open
  compact?: boolean
} & Permissions) {
  const scheduled = item.status === 'scheduled'
  return (
    <article className={compact ? 'session compact' : 'session card'}>
      <div className="sessionInfo">
        <time dateTime={item.date + 'T' + item.time}>
          {!compact && <small>{dateLabel(item.date)}</small>}
          {item.time}
        </time>
        <div>
          <div className="sessionName">
            <h3>{item.patient}</h3>
            {(!compact || !scheduled) && (
              <span className={'badge ' + item.status}>{labels[item.status]}</span>
            )}
          </div>
          <p>
            {modeLabels[item.mode]} · {item.duration} min
          </p>
          {scheduled && personal && item.mode === 'online' && !item.ended && (
            <p>{meetingLabels[item.conference]}</p>
          )}
          {item.review && <p className="reviewWarning">Revisar horário · {item.review}</p>}
          {item.request_status === 'pending' && item.requested_date && (
            <div className="requested">
              <strong>Reagendamento solicitado</strong>
              <p>
                {dateLabel(item.requested_date)} às {item.requested_time}
              </p>
              {!compact && item.request_note && <p>{item.request_note}</p>}
            </div>
          )}
        </div>
      </div>
      {((scheduled && !readOnly) || clinicalRecord) && (
        <div className="sessionActions">
          {clinicalRecord && <a className="button secondary" href={'/painel/prontuario?paciente='+encodeURIComponent(item.patient_id)+'&consulta='+encodeURIComponent(item.id)+'&origem=agenda'}><ClipboardList/>Prontuário</a>}
          {scheduled && !readOnly && <>
          {personal && item.mode === 'online' && !item.ended && (
            <button className="secondary" onClick={() => open({ type: 'call', item })}>
              Google Meet
            </button>
          )}
          {personal && item.call_access === 'open' && (
            <a
              className="button primary"
              href={'/api/appointments/' + item.id + '/call' + scopeSuffix}
              target="_blank"
              rel="noreferrer"
            >
              Entrar na Chamada
            </a>
          )}
          {!compact && (
            <button className="error" onClick={() => open({ type: 'cancelled', item })}>
              Cancelar
            </button>
          )}
          {item.request_status === 'pending' && (
            <button className="secondary" onClick={() => open({ type: 'declined', item })}>
              Manter horário
            </button>
          )}
          <button className="secondary" onClick={() => open({ type: 'move', item })}>
            Reagendar
          </button>
          {!coordinator && item.ended && (
            <button className="primary" onClick={() => open({ type: 'completed', item })}>
              Marcar como realizada
            </button>
          )}
          </>}
        </div>
      )}
    </article>
  )
}

export function Agenda({
  clinicalRecord,
  restricted,
  coordinator,
  personal,
  readOnly,
  calendar,
  open,
  filter,
  setFilter,
  search,
  next,
  refresh,
  pending,
  loading,
  error,
  canOpen,
}: {
  calendar: AgendaPage
  open: Open
  filter: Filter
  restricted: boolean
  setFilter: (value: Filter) => void
  search: PatientFilter
  next: () => void
  refresh: () => void
  pending: boolean
  loading: boolean
  error: string
  canOpen: boolean
} & Permissions) {
  const tabs: Filter[] = coordinator
    ? ['Hoje','Próximas','Anteriores','Solicitações','Revisar']
    : ['Hoje','Próximas','Realizadas','Canceladas','Anteriores','Solicitações','Revisar']
  // O servidor aplica papel, categoria e pesquisa antes de paginar. Nunca
  // filtrar a página parcial nem deduzir presença de abas dos registros visíveis.
  const items = calendar.items
  return (
    <>
      <div className="agendaHeading row">
        <div>
          <h2>Agenda Clínica</h2>
          <p>Horários em {calendar.zone}</p>
        </div>
        <div className="sessionActions">
          <div className="agendaTabs" role="group" aria-label="Filtrar consultas">
            {tabs.map((tab) => (
              <button key={tab} aria-pressed={filter === tab} onClick={() => setFilter(tab)}>
                {tab}
              </button>
            ))}
          </div>
          {!readOnly && (
            <button className="primary" disabled={restricted || !canOpen} onClick={() => open({ type: 'new' })}>
              <Plus />
              Novo Agendamento
            </button>
          )}
        </div>
      </div>
      <section aria-label={'Consultas · ' + filter} className="appointmentList">
        {loading ? <p className="card empty" role="status">Buscando consultas…</p> : error ? <Feedback error={error}/> : items.length === 0 ? (
          <p className="card empty">
            {search.status || 'Nenhuma sessão nesta categoria.'}
          </p>
        ) : (
          items.map((item) => (
            <SessionCard
              key={item.id}
              item={item}
              open={open}
              coordinator={coordinator}
              personal={personal}
              readOnly={readOnly}
              clinicalRecord={clinicalRecord}
            />
          ))
        )}
      </section>
      <div className="actions">
        <button className="secondary" disabled={pending} onClick={refresh}>Atualizar lista</button>
        {calendar.next_cursor && <button className="primary" disabled={pending} onClick={next}>
          {pending ? 'Carregando…' : 'Carregar mais consultas'}
        </button>}
      </div>
    </>
  )
}

type DialogProps = {
  coordinator?: boolean
  responsible?: string
  action: Exclude<ScheduleAction, { type: 'call' }>
  calendar: CalendarData
  summary: Summary
  close: () => void
  saved: (message: string, target: Filter) => void
}

export function BookingDialog({
  coordinator,
  responsible,
  action,
  calendar,
  summary,
  close,
  saved,
}: DialogProps) {
  const item = action.type === 'new' ? undefined : action.item
  const editing = action.type === 'move'
  const settingTime = editing || action.type === 'new'
  const declining = action.type === 'declined'
  const cancelling = action.type === 'cancelled'
  const schedule = summary.availability
  const [date, chooseDate] = useState(item?.requested_date ?? item?.date ?? calendar.today)
  const [time, chooseTime] = useState(item?.requested_time ?? item?.time ?? '')
  const [duration, setDuration] = useState(String(item?.duration ?? schedule?.duration ?? ''))
  const [weeks, repeat] = useState(0)
  const [count, setCount] = useState('4')
  // O formulário é vinculado à configuração que o profissional viu ao abrir.
  const [expected] = useState({
    expected_zone: calendar.zone,
    rules_version: schedule?.rules_version,
  })
  const [patientQuery, setPatientQuery]=useState('')
  const [searched, markSearched]=useState(false)
  const patients = usePages<PatientChoice,Page<PatientChoice>>(
    !item && schedule ? 'appointments/patients/page' : null,
    {search:patientQuery,active_only:false,limit:25},0,false,
  )
  const [patientId, selectPatient] = useState('')
  const patient = patients.data?.items.find((person) => person.id === patientId)
  const title = declining
    ? 'Manter horário original?'
    : settingTime
      ? editing
        ? 'Reagendar consulta'
        : 'Novo Agendamento'
      : cancelling
        ? 'Cancelar consulta?'
        : 'Marcar como realizada?'
  const method = !item ? 'POST' : editing ? 'PUT' : 'PATCH'
  const extra = !item
    ? { ...expected, ...(weeks ? { repeat: { weeks, count: Number(count) } } : {}) }
    : settingTime
      ? { ...expected, revision: item.revision }
      : { revision: item.revision, status: action.type }
  const { field, submit, error, pending, errors } = useForm(
    'appointments' + (item ? '/' + item.id : ''),
    (_, submitted) => {
      if (settingTime) {
        const date = String(submitted.date)
        saved(
          (weeks
            ? count + ' consultas agendadas. Primeira sessão'
            : editing
              ? 'Consulta reagendada'
              : 'Consulta agendada') +
            ' para ' +
            dateLabel(date) +
            ' às ' +
            submitted.time +
            '.',
          date === calendar.today ? 'Hoje' : 'Próximas',
        )
      } else if (declining && item)
        saved('Pedido recusado. Horário original mantido.', category(item, calendar.today))
      else if (cancelling)
        saved(
          'Consulta cancelada. O registro permanece no histórico.',
          coordinator ? 'Hoje' : 'Canceladas',
        )
      else saved('Consulta marcada como realizada.', 'Realizadas')
    },
    method,
    extra,
  )

  const alert = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (error && !Object.keys(errors).length) alert.current?.scrollIntoView({ block: 'nearest' })
  }, [error, errors])
  const controls = (
    <>
      {error && (
        <div ref={alert}>
          <Feedback error={error} />
        </div>
      )}
      <div className="actions">
        <button type="button" onClick={close} disabled={pending}>
          {settingTime ? 'Cancelar' : 'Voltar'}
        </button>
        <button className={cancelling ? 'danger' : 'primary'} disabled={pending}>
          {pending
            ? 'Salvando…'
            : settingTime
              ? editing
                ? 'Salvar novo horário'
                : 'Confirmar sessão'
              : cancelling
                ? 'Confirmar cancelamento'
                : declining
                  ? 'Confirmar recusa'
                  : 'Confirmar realização'}
        </button>
      </div>
    </>
  )
  return (
    <Modal
      title={title}
      subtitle={'Horários em ' + expected.expected_zone}
      close={close}
      pending={pending}
    >
      {!settingTime && item ? (
        <form onSubmit={submit}>
          <div>
            <strong>{item.patient}</strong>
            {item.request_status === 'pending' && (
              <p>
                O formulário traz o horário sugerido pelo paciente. Horário atual em{' '}
                {dateLabel(item.date)} às {item.time}.
              </p>
            )}
            <p>
              {dateLabel(item.date)} às {item.time} · {item.duration} min · {modeLabels[item.mode]}
            </p>
          </div>
          <p>
            {declining
              ? 'O paciente verá no portal que a solicitação foi recusada.'
              : cancelling
                ? 'O horário ficará livre e a consulta continuará no histórico.'
                : 'Esta confirmação encerra a consulta e impede novas alterações.'}
          </p>
          {controls}
        </form>
      ) : !schedule ? (
        <div className="bookingHelp">
          {coordinator ? (
            <p>Peça ao profissional que configure os horários antes de agendar.</p>
          ) : (
            <>
              <p>Configure os dias e horários de atendimento antes de agendar.</p>
              <a className="button primary" href={'/painel/disponibilidade' + scopeSuffix}>
                <CalendarClock />
                Configurar disponibilidade
              </a>
            </>
          )}
        </div>
      ) : !item && !patients.data && !searched ? (
        <div className="bookingHelp">
          <Load error={patients.error} />
        </div>
      ) : !item && !patients.data?.items.length && !searched ? (
        <div className="bookingHelp">
          <p>Nenhum paciente nesta agenda.</p>
          {coordinator ? (
            <p>Peça ao titular que inclua o profissional na equipe de atendimento do paciente.</p>
          ) : (
            <>
              <p>
                Cadastre o paciente ou inclua o profissional na equipe de atendimento em Pacientes.
                O acesso ao portal é opcional.
              </p>
              <a className="button primary" href={'/painel/pacientes' + scopeSuffix}>
                Ir para Pacientes
              </a>
            </>
          )}
        </div>
      ) : (
        <form className="bookingForm" onSubmit={submit} noValidate>
          <div className="bookingLayout">
            <div className="bookingFields">
              {responsible && (
                <p>
                  Profissional · <strong>{responsible}</strong>
                </p>
              )}
              {item ? (
                <div>
                  <small>Paciente</small>
                  <strong>{item.patient}</strong>
                  {item.request_status === 'pending' && (
                    <p>
                      O formulário traz o horário sugerido pelo paciente. Horário atual em{' '}
                      {dateLabel(item.date)} às {item.time}.
                    </p>
                  )}
                </div>
              ) : (
                <div>
                  <div className="field">
                    <label htmlFor="bookingPatientSearch">Buscar paciente pelo nome ou e-mail</label>
                    <input id="bookingPatientSearch" value={patientQuery} onChange={e=>{markSearched(true);setPatientQuery(e.target.value);selectPatient('')}} />
                  </div>
                  {field('patient_id', 'Paciente', {
                    value: patient?.id ?? '',
                    onChange: (e) => selectPatient(e.target.value),
                    choices: (
                      <>
                        <option value="">Escolha um paciente</option>
                        {patients.data?.items.map((person) => (
                          <option key={person.id} value={person.id}>
                            {person.name} · {person.email}
                          </option>
                        ))}
                      </>
                    ),
                  })}
                  {patients.data?.next_cursor && <button type="button" className="secondary" disabled={patients.pending} onClick={patients.next}>Mais pacientes</button>}
                  <Feedback error={patients.error}/>
                  <small>
                    {patient ? patient.email : patients.pending ? 'Buscando pacientes…' : patients.data?.items.length===0 ? 'Nenhum paciente encontrado.' : 'É possível agendar antes da ativação do portal.'}
                  </small>
                </div>
              )}
              <div className="pair">
                {field('date', 'Data', {
                  type: 'date',
                  min: calendar.today,
                  value: date,
                  onChange: (e) => chooseDate(e.target.value),
                })}
                {field('time', 'Horário', {
                  type: 'time',
                  value: time,
                  onChange: (e) => chooseTime(e.target.value),
                })}
              </div>
              <div className="pair">
                {field('duration', 'Duração (minutos)', {
                  value: duration,
                  onChange: (e) => setDuration(e.target.value),
                  inputMode: 'numeric',
                })}
                {field('mode', 'Modalidade', {
                  defaultValue: item?.mode,
                  choices: (
                    <>
                      <option value="online">Online</option>
                      <option value="in_person">Presencial</option>
                    </>
                  ),
                })}
              </div>
              {!item && (
                <div className="pair">
                  <label>
                    Repetição
                    <select value={weeks} onChange={(e) => repeat(Number(e.target.value))}>
                      <option value="0">Não repetir</option>
                      <option value="1">Semanal</option>
                      <option value="2">Quinzenal</option>
                    </select>
                  </label>
                  {weeks > 0 && (
                    <label>
                      Total de sessões
                      <input
                        type="number"
                        min="2"
                        max="52"
                        value={count}
                        onChange={(e) => setCount(e.target.value)}
                      />
                    </label>
                  )}
                </div>
              )}
              {!!weeks && (
                <p>
                  De 2 a 52 sessões, incluindo a primeira. Se houver conflito, nenhuma será
                  reservada.
                </p>
              )}
              {errors.repeat && <p className="error">Informe de 2 a 52 sessões.</p>}
            </div>
            <BookingTimes
              today={calendar.today}
              date={date}
              time={time}
              duration={Number(duration)}
              gap={schedule.gap}
              weeks={weeks}
              count={Number(count)}
              item={item}
              patientId={patient?.id}
              zone={expected.expected_zone}
              version={expected.rules_version ?? schedule.rules_version}
              error={error}
              onDate={(day) => {
                if (date !== day) chooseTime('')
                chooseDate(day)
              }}
              onTime={chooseTime}
            />
          </div>
          {controls}
        </form>
      )}
    </Modal>
  )
}

import { useState } from 'react'
import {
  CalendarCheck,
  Users,
  Clock,
  Wallet,
  UserPlus,
  Pencil,
  Trash2,
  ShieldCheck,
  ArrowRight,
} from 'lucide-react'
import type { Availability, Patient, Summary, CalendarData } from '../contracts.ts'
import { api, message, Feedback, useForm, initials, Modal } from './common.tsx'

import { SessionCard, type ScheduleAction } from './agenda.tsx'

import { money, unpaid, total, type ChargeFeed } from './charges.tsx'
const inputFee = (cents?: number | null) =>
  cents == null ? '' : (cents / 100).toFixed(2).replace('.', ',')
const weekdays = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo']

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
  const due = charges.data?.simulation ? charges.data.items.filter(unpaid) : undefined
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
      value: due && total(due),
      hint: due ? due.length + ' em aberto · Simulação' : charges.data ? 'Indisponível' : '—',
      path: 'cobrancas',
    },
    {
      title: 'Duração da sessão',
      icon: Clock,
      value: schedule && schedule.duration + ' min',
      hint: schedule ? 'Valor padrão de ' + money(schedule.fee_cents) : 'Configurar duração',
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
            {charges.data?.simulation ? 'Ver cobranças simuladas' : 'Cobranças indisponíveis'}{' '}
            <ArrowRight size={14} />
          </a>
        </section>
      </div>
    </>
  )
}

export function PatientDialog({
  person,
  defaultFee,
  limited,
  responsible,
  saved,
  close,
}: {
  person?: Patient
  limited?: boolean
  responsible?: string
  defaultFee?: number
  saved: (person: Patient) => void
  close: () => void
}) {
  const { field, submit, pending, error } = useForm<Patient>(
    person ? 'patients/' + person.id : 'patients',
    saved,
    person ? 'PUT' : 'POST',
  )
  return (
    <Modal
      title={person ? 'Editar paciente' : 'Novo paciente'}
      subtitle={responsible ? 'Profissional · ' + responsible : 'Cadastro interno do consultório'}
      close={close}
      pending={pending}
    >
      <form noValidate autoComplete="off" onSubmit={submit}>
        {field('name', 'Nome completo', { defaultValue: person?.name })}
        {(!person || !limited) &&
          field('email', 'E-mail', { type: 'email', defaultValue: person?.email })}
        <div className="pair">
          {!limited &&
            field('fee', 'Valor da sessão (R$)', {
              inputMode: 'decimal',
              placeholder: 'Opcional',
              required: false,
              defaultValue: inputFee(person ? person.fee_cents : defaultFee),
            })}
          {field('frequency', 'Frequência', {
            defaultValue: person?.frequency,
            choices: (
              <>
                <option>Semanal</option>
                <option>Quinzenal</option>
                <option>Avulsa</option>
              </>
            ),
          })}
        </div>
        <div className="notice">
          <ShieldCheck />
          {limited
            ? 'O titular gerencia o e-mail e o acesso ao portal.'
            : person
              ? 'Alterar o e-mail encerra o acesso ao portal e exige um novo convite.'
              : 'Depois de cadastrar, envie o convite pela lista de pacientes.'}
        </div>
        <Feedback error={error} />
        <div className="actions">
          <button type="button" disabled={pending} onClick={close}>
            Cancelar
          </button>
          <button className="primary" disabled={pending}>
            {pending ? 'Salvando…' : person ? 'Salvar alterações' : 'Cadastrar'}
          </button>
        </div>
      </form>
    </Modal>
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
  limited,
  coordinator,
  readOnly,
  items,
  query,
  create,
  edit,
  remove,
  invited,
}: {
  limited?: boolean
  coordinator?: boolean
  readOnly?: boolean
  invited: (person: Patient) => void
  items: Patient[]
  query: string
  create?: () => void
  edit: (person: Patient) => void
  remove: (person: Patient) => void
}) {
  const [access, setAccess] = useState('Todos')
  const [deleting, setDeleting] = useState<Patient>()

  const [sending, setSending] = useState('')
  const [failure, setFailure] = useState('')
  async function send(person: Patient) {
    setSending(person.id)
    setFailure('')
    try {
      await api('patients/' + person.id + '/invite', {})
      invited(person)
    } catch (e) {
      setFailure(message(e))
    } finally {
      setSending('')
    }
  }
  const inviteButton = (person: Patient) =>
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
  const rows = items.filter(
    (person) =>
      (access === 'Todos' ||
        (access === 'Ativo'
          ? person.access === 'active'
          : person.access !== 'active' && person.access !== 'inactive')) &&
      (person.name + ' ' + person.email).toLowerCase().includes(query.trim().toLowerCase()),
  )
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
                  : 'Convites ficam na caixa local privada. Nenhum e-mail real é enviado.'}
          </p>
        </div>
        {!limited && (
          <div
            className="agendaTabs patientFilters"
            role="group"
            aria-label="Filtrar acesso ao portal"
          >
            {['Todos', 'Ativo', 'Aguardando ativação'].map((label) => (
              <button key={label} aria-pressed={label === access} onClick={() => setAccess(label)}>
                {label}
              </button>
            ))}
          </div>
        )}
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
            {items.length ? 'Nenhum paciente encontrado.' : 'Nenhum paciente cadastrado.'}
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
                {!coordinator && !readOnly && <th>Ações</th>}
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
                        {inviteButton(person)}
                      </div>
                    </div>
                  </td>
                  {!coordinator && <td data-label="Frequência">{person.frequency}</td>}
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
                  {!coordinator && !readOnly && (
                    <td>
                      <div className="actions">
                        <button
                          className="secondary"
                          title="Editar"
                          aria-label={'Editar ' + person.name}
                          onClick={() => edit(person)}
                        >
                          <Pencil />
                        </button>
                        {!limited && (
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
      {deleting && (
        <DeletePatient person={deleting} close={() => setDeleting(undefined)} remove={remove} />
      )}
    </>
  )
}

export function Settings({
  limited,
  data,
  saved,
}: {
  limited?: boolean
  data: Availability | null
  saved: (value: Availability) => void
}) {
  const [days, setDays] = useState(data?.days ?? [])
  const { field, submit, pending, error, errors } = useForm<Availability>(
    'availability',
    saved,
    'PUT',
    { days },
  )
  return (
    <section className="card schedule">
      <div className="sectionTitle">
        <h2>Horários de atendimento</h2>
        <p>Um intervalo por dia, igual para os dias selecionados.</p>
      </div>
      <form noValidate onSubmit={submit}>
        <fieldset>
          <legend>Dias da semana</legend>
          <div className="weekdays">
            {weekdays.map((day, index) => (
              <label key={day}>
                <input
                  type="checkbox"
                  checked={days.includes(index + 1)}
                  aria-invalid={!!errors.days}
                  onChange={(e) =>
                    setDays(
                      e.target.checked ? [...days, index + 1] : days.filter((d) => d !== index + 1),
                    )
                  }
                />
                {day}
              </label>
            ))}
          </div>
          {errors.days && <small className="error">{errors.days[0]}</small>}
        </fieldset>
        <div className="pair">
          {field('starts_at', 'Início', { type: 'time', defaultValue: data?.starts_at })}
          {field('ends_at', 'Fim', { type: 'time', defaultValue: data?.ends_at })}
        </div>
        <div className="pair">
          {field('duration', 'Duração (minutos)', {
            inputMode: 'numeric',
            defaultValue: data?.duration,
          })}
          {!limited &&
            field('fee', 'Valor padrão (R$)', {
              inputMode: 'decimal',
              defaultValue: inputFee(data?.fee_cents),
            })}
        </div>
        {!limited && (
          <p>
            O valor padrão preenche novos cadastros de pacientes. Alterá-lo preserva os valores já
            registrados.
          </p>
        )}
        <Feedback error={error} />
        <div className="actions">
          <button className="primary" disabled={pending}>
            {pending ? 'Salvando…' : 'Salvar disponibilidade'}
          </button>
        </div>
      </form>
    </section>
  )
}

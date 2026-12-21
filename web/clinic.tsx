import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  CalendarCheck,
  Users,
  Clock,
  Inbox,
  CalendarDays,
  Wallet,
  UserPlus,
  Pencil,
  Trash2,
  X,
  ShieldCheck,
  ArrowRight,
} from 'lucide-react'
import type { Availability, Patient, Summary } from '../contracts.ts'
import { Feedback, useForm, initials } from './common.tsx'

const money = (cents: number) =>
  (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const inputFee = (cents?: number | null) =>
  cents == null ? '' : (cents / 100).toFixed(2).replace('.', ',')
const weekdays = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo']

export function Overview({ data }: { data: Summary }) {
  const schedule = data.availability
  const cards = [
    {
      title: 'Pacientes',
      icon: Users,
      value: data.patients,
      hint: 'Cadastros internos',
      path: 'pacientes',
    },
    {
      title: 'Contatos',
      icon: Inbox,
      value: data.contacts,
      hint: 'Solicitações recebidas',
      path: 'contatos',
    },
    {
      title: 'Dias de atendimento',
      icon: CalendarCheck,
      value: schedule?.days.length,
      hint: schedule ? schedule.starts_at + ' às ' + schedule.ends_at : 'Configurar dias',
      path: 'disponibilidade',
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
              <p>Sessões do dia</p>
            </div>
            <a href="/painel/disponibilidade">
              Disponibilidade <ArrowRight size={14} />
            </a>
          </div>
          <div className="unavailableBody">
            <CalendarDays />
            <p>A agenda ainda não está disponível.</p>
          </div>
        </section>
        <section className="card">
          <div className="sectionTitle">
            <h2>Pendências Financeiras</h2>
            <p>Cobranças de consultas</p>
          </div>
          <div className="unavailableBody">
            <Wallet />
            <p>As cobranças ainda não estão disponíveis.</p>
          </div>
        </section>
      </div>
    </>
  )
}

function Modal({
  title,
  subtitle,
  close,
  pending,
  children,
}: {
  title: string
  subtitle: string
  close: () => void
  pending: boolean
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const previous = document.activeElement
    dialog.current?.showModal()
    return () => {
      if (previous instanceof HTMLElement) previous.focus()
    }
  }, [])
  return (
    <dialog
      ref={dialog}
      aria-labelledby="modal-title"
      onCancel={(e) => {
        if (pending) e.preventDefault()
      }}
      onClose={close}
    >
      <div className="sectionTitle row">
        <div>
          <h2 id="modal-title">{title}</h2>
          <p>{subtitle}</p>
        </div>
        <button aria-label="Fechar" disabled={pending} onClick={close}>
          <X />
        </button>
      </div>
      {children}
    </dialog>
  )
}

export function PatientDialog({
  person,
  defaultFee,
  saved,
  close,
}: {
  person?: Patient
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
      subtitle="Cadastro interno do consultório"
      close={close}
      pending={pending}
    >
      <form noValidate autoComplete="off" onSubmit={submit}>
        {field('name', 'Nome completo', { defaultValue: person?.name })}
        {field('email', 'E-mail', { type: 'email', defaultValue: person?.email })}
        <div className="pair">
          {field('fee', 'Valor da sessão (R$)', {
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
          Salvar os dados não cria acesso ao portal. O envio de convites ainda está indisponível.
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
  items,
  query,
  create,
  edit,
  remove,
}: {
  items: Patient[]
  query: string
  create: () => void
  edit: (person: Patient) => void
  remove: (person: Patient) => void
}) {
  const [deleting, setDeleting] = useState<Patient>()

  const rows = items.filter((person) =>
    (person.name + ' ' + person.email).toLowerCase().includes(query.trim().toLowerCase()),
  )
  return (
    <>
      <div className="row patientHeading">
        <div>
          <h2>Pacientes</h2>
          <p>
            O cadastro é feito pelo psicólogo. O envio e o reenvio de convites ainda estão
            indisponíveis.
          </p>
        </div>
        <button className="primary" onClick={create}>
          <UserPlus />
          Cadastrar paciente
        </button>
      </div>
      <section className="card patientTable" aria-label="Lista de pacientes" tabIndex={0}>
        {!rows.length ? (
          <p className="empty">
            {items.length
              ? 'Nenhum paciente encontrado.'
              : 'Nenhum paciente cadastrado. Use Novo paciente para começar.'}
          </p>
        ) : (
          <table aria-label="Pacientes cadastrados">
            <thead>
              <tr>
                <th>Paciente</th>
                <th>Frequência</th>
                <th>Valor da sessão</th>
                <th>Portal</th>
                <th>Ações</th>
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
                      </div>
                    </div>
                  </td>
                  <td data-label="Frequência">{person.frequency}</td>
                  <td data-label="Valor da sessão">
                    {person.fee_cents === null ? (
                      'Não informado'
                    ) : (
                      <strong>{money(person.fee_cents)}</strong>
                    )}
                  </td>
                  <td data-label="Portal">
                    <span className="badge off">Sem acesso</span>
                  </td>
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
                      <button
                        className="error"
                        title="Excluir"
                        aria-label={'Excluir ' + person.name}
                        onClick={() => setDeleting(person)}
                      >
                        <Trash2 />
                      </button>
                    </div>
                  </td>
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
  data,
  saved,
}: {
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
          {field('fee', 'Valor padrão (R$)', {
            inputMode: 'decimal',
            defaultValue: inputFee(data?.fee_cents),
          })}
        </div>
        <p>
          O valor padrão preenche novos cadastros de pacientes. Alterá-lo preserva os valores já
          registrados.
        </p>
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

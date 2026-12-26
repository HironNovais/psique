import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { Appointment } from '../contracts.ts'
import { api, message } from './common.tsx'

type Slot = { date: string; time: string }
type Props = Slot & {
  today: string
  duration: number
  gap: number
  weeks: number
  count: number
  item?: Appointment
  patientId?: string
  zone: string
  version: number
  error: string
  onDate: (date: string) => void
  onTime: (time: string) => void
}

// A data já é civil no fuso do consultório. Evite o fuso do navegador na navegação.
const days = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom']
const civil = (date: string) => new Date(date + 'T12:00:00Z')
function shift(date: string, offset: number) {
  const day = civil(date)
  day.setUTCDate(day.getUTCDate() + offset)
  return day.toISOString().slice(0, 10)
}
const monday = (date: string) => shift(date, 1 - (civil(date).getUTCDay() || 7))
const month = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' })

export function BookingTimes({
  today,
  date,
  time,
  duration,
  gap,
  weeks,
  count,
  item,
  patientId,
  zone,
  version,
  error,
  onDate,
  onTime,
}: Props) {
  const anchor = monday(/^\d{4}-\d{2}-\d{2}$/.test(date) ? date : today)
  const [week, browse] = useState(anchor)
  useEffect(() => browse(anchor), [anchor, date])
  const [revision, refresh] = useState(0)
  const [result, setResult] = useState<{ key: string; slots?: Slot[]; issue?: string }>()
  const invalid =
    !Number.isInteger(duration) || duration < 1 || duration > 1440
      ? 'Informe uma duração válida.'
      : weeks && (!Number.isInteger(count) || count < 2 || count > 52)
        ? 'Informe de 2 a 52 sessões.'
        : ''
  const id = item?.id
  const key = [week, duration, weeks, count, zone, version, id, patientId, revision].join('/')
  useEffect(() => {
    const update = () => refresh((n) => n + 1)
    window.addEventListener('focus', update)
    return () => window.removeEventListener('focus', update)
  }, [])
  useEffect(() => {
    if (invalid) return
    let live = true
    const timer = setTimeout(async () => {
      try {
        const slots = await api<Slot[]>('appointments/slots', {
          date: week,
          duration,
          appointment_id: id,
          patient_id: id ? undefined : patientId,
          expected_zone: zone,
          rules_version: version,
          repeat: weeks ? { weeks, count } : undefined,
        })
        if (live) setResult({ key, slots })
      } catch (e) {
        if (live) setResult({ key, issue: message(e) })
      }
    }, 120)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [key, week, duration, weeks, count, zone, version, id, patientId, invalid, error])
  const current = result?.key === key ? result : undefined
  const slots = current?.slots?.filter((s) => s.date === date)
  const last = shift(week, 6)
  return (
    <section className="bookingTimes" aria-label="Horários livres">
      <div>
        <strong>Horários livres{weeks ? ' para toda a série' : ''}</strong>
        <small>Intervalo de {gap} min após cada sessão</small>
      </div>
      <div className="weekBrowse">
        <button
          type="button"
          aria-label="Semana anterior"
          disabled={week <= monday(today)}
          onClick={() => browse(shift(week, -7))}
        >
          <ChevronLeft />
        </button>
        <strong>
          {week.slice(5, 7) !== last.slice(5, 7)
            ? week.slice(8) +
              '/' +
              week.slice(5, 7) +
              ' – ' +
              last.slice(8) +
              '/' +
              last.slice(5, 7) +
              '/' +
              last.slice(0, 4)
            : month.format(civil(week))}
        </strong>
        <button
          type="button"
          aria-label="Próxima semana"
          disabled={week >= '9999-12-20'}
          onClick={() => browse(shift(week, 7))}
        >
          <ChevronRight />
        </button>
      </div>
      <div className="weekDays">
        {days.map((label, i) => {
          const day = shift(week, i)
          const enabled = current?.slots?.some((s) => s.date === day)
          return (
            <button
              key={day}
              type="button"
              disabled={!enabled}
              aria-label={label + ' ' + day.split('-').reverse().join('/')}
              aria-pressed={day === date}
              onClick={() => onDate(day)}
            >
              <span>{label}</span>
              {day.slice(8)}
            </button>
          )
        })}
      </div>
      <div aria-live="polite">
        {invalid ? (
          <p>{invalid}</p>
        ) : current?.issue ? (
          <>
            <p>{current.issue}</p>
            <button type="button" onClick={() => refresh((n) => n + 1)}>
              Tentar novamente
            </button>
          </>
        ) : !slots ? (
          <p>Buscando horários…</p>
        ) : !current?.slots?.length ? (
          <p>Sem horários livres nesta semana. Consulte a próxima.</p>
        ) : !slots.length ? (
          <p>Selecione um dos dias disponíveis para ver os horários.</p>
        ) : (
          <div className="freeTimes">
            {slots.map((s) => (
              <button
                key={s.time}
                type="button"
                aria-pressed={time === s.time}
                onClick={() => onTime(s.time)}
              >
                {s.time}
              </button>
            ))}
          </div>
        )}
      </div>
      <small>Escolha um horário ou digite outro no campo Horário.</small>
    </section>
  )
}

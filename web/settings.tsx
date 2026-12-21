import { useState } from 'react'
import { CalendarClock, Plus, Trash2 } from 'lucide-react'
import type { Period, Exception, Availability } from '../contracts.ts'
import { useForm, Feedback, scopeSuffix } from './common.tsx'

const weekdays = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo']
function Periods({ periods, change }: { periods: Period[]; change: (p: Period[]) => void }) {
  return (
    <>
      {periods.map((item, i) => (
        <div className="period" key={i}>
          {(['start', 'end'] as const).map((side) => (
            <label key={side}>
              {side === 'start' ? 'Início' : 'Fim'}
              <input
                type="time"
                required
                value={item[side]}
                onChange={(e) =>
                  change(periods.map((p, j) => (i === j ? { ...p, [side]: e.target.value } : p)))
                }
              />
            </label>
          ))}
          <button
            type="button"
            className="secondary"
            aria-label={'Remover período ' + (i + 1)}
            onClick={() => change(periods.filter((_, j) => i !== j))}
          >
            <Trash2 size={16} />
          </button>
        </div>
      ))}
      {periods.length < 12 && (
        <button
          className="addPeriod"
          type="button"
          onClick={() => change([...periods, { start: '', end: '' }])}
        >
          <Plus size={15} />
          {periods.length ? 'Adicionar período' : 'Abrir horário especial'}
        </button>
      )}
    </>
  )
}
export function Settings({
  limited,
  data,
  zone,
  saved,
}: {
  limited: boolean
  data: Availability | null
  zone: string
  saved: (value: Availability, zone: string) => void
}) {
  const [weekly, setWeekly] = useState<Record<string, Period[]>>(data?.weekly ?? {})
  const [exceptions, setExceptions] = useState<Exception[]>(data?.exceptions ?? [])
  const [initialZone] = useState(zone)
  const [chosen, choose] = useState(zone)
  const { field, submit, error, errors, pending } = useForm<Availability>(
    'availability',
    (value) => saved(value, chosen),
    'PUT',
    {
      weekly,
      exceptions,
      expected_zone: initialZone,
      rules_version: data?.rules_version ?? 0,
      ...(!limited ? { zone: chosen } : {}),
    },
  )
  const update = (i: number, patch: Partial<Exception>) =>
    setExceptions(exceptions.map((v, j) => (i === j ? { ...v, ...patch } : v)))
  const updateDay = (day: number, windows: Period[]) => setWeekly({ ...weekly, [day]: windows })
  return (
    <section className="card schedule">
      <div className="sectionTitle">
        <h2>Horários de atendimento</h2>
        <p>Separe os períodos para reservar pausas. Dias sem horários ficam fechados.</p>
      </div>
      <form noValidate onSubmit={submit}>
        <div className="pair">
          {field('duration', 'Duração (minutos)', {
            inputMode: 'numeric',
            defaultValue: data?.duration,
          })}
          {field('gap', 'Intervalo após a sessão (min)', {
            inputMode: 'numeric',
            defaultValue: data?.gap ?? 0,
          })}
        </div>
        <p>A sessão e o intervalo precisam caber no mesmo período.</p>
        {limited ? (
          <p>Fuso do consultório · {initialZone}</p>
        ) : (
          <>
            <div className="pair">
              {field('fee', 'Valor padrão (R$)', {
                inputMode: 'decimal',
                defaultValue:
                  data?.fee_cents == null
                    ? ''
                    : (data.fee_cents / 100).toFixed(2).replace('.', ','),
              })}
              <label>
                Fuso do consultório
                <select value={chosen} onChange={(e) => choose(e.target.value)}>
                  {[...new Set([initialZone, 'UTC', ...Intl.supportedValuesOf('timeZone')])].map(
                    (z) => (
                      <option key={z}>{z}</option>
                    ),
                  )}
                </select>
              </label>
            </div>
            {chosen !== initialZone && (
              <p className="notice">
                O novo fuso vale para toda a equipe e o portal. Consultas já marcadas mantêm o
                instante e passam a aparecer no novo horário local.
              </p>
            )}
            <p>O valor sugerido em novos cadastros preserva os valores já registrados.</p>
          </>
        )}
        <fieldset>
          <legend>Dias de atendimento</legend>
          <div className="weekdays">
            {weekdays.map((day, i) => (
              <label key={day}>
                <input
                  type="checkbox"
                  checked={!!weekly[i + 1]?.length}
                  onChange={(e) =>
                    updateDay(i + 1, e.target.checked ? [{ start: '09:00', end: '15:00' }] : [])
                  }
                />
                {day}
              </label>
            ))}
          </div>
        </fieldset>
        {!Object.values(weekly).some((w) => w.length > 0) && (
          <p className="notice">
            <CalendarClock />
            Semana fechada. Só os horários especiais ficam disponíveis.
          </p>
        )}
        {weekdays.map((day, i) =>
          weekly[i + 1]?.length ? (
            <fieldset key={day} className="dayPeriods">
              <legend>{day}</legend>
              <Periods periods={weekly[i + 1]} change={(v) => updateDay(i + 1, v)} />
            </fieldset>
          ) : null,
        )}
        <div className="hoursExceptions">
          <h2>Exceções por data</h2>
          <p>Substituem os horários da semana. Para feriados ou férias, deixe o período fechado.</p>
          {exceptions.map((x, i) => (
            <fieldset className="dayPeriods" key={i}>
              <legend>
                Exceção {i + 1} · {x.windows.length ? 'Horário especial' : 'Fechado'}
              </legend>
              <div className="pair">
                <label>
                  De
                  <input
                    type="date"
                    value={x.from}
                    onChange={(e) =>
                      update(i, { from: e.target.value, to: x.to || e.target.value })
                    }
                  />
                </label>
                <label>
                  Até
                  <input
                    type="date"
                    value={x.to}
                    onChange={(e) => update(i, { to: e.target.value })}
                  />
                </label>
              </div>
              <Periods periods={x.windows} change={(windows) => update(i, { windows })} />
              <button
                type="button"
                className="error"
                onClick={() => setExceptions(exceptions.filter((_, j) => i !== j))}
              >
                Excluir exceção
              </button>
            </fieldset>
          ))}
          {exceptions.length < 120 && (
            <button
              type="button"
              className="secondary"
              onClick={() => setExceptions([...exceptions, { from: '', to: '', windows: [] }])}
            >
              <Plus />
              Adicionar exceção
            </button>
          )}
        </div>
        <p>
          Alterar os horários preserva as reservas. Confira os conflitos em{' '}
          <a href={'/painel/agenda' + scopeSuffix}>Agenda</a>.
        </p>
        <Feedback
          error={errors.weekly?.[0] || errors.exceptions?.[0] || errors.zone?.[0] || error}
        />
        <div className="actions">
          <button className="primary" disabled={pending}>
            {pending ? 'Salvando…' : 'Salvar disponibilidade'}
          </button>
        </div>
      </form>
    </section>
  )
}

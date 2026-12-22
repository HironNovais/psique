import { useState } from 'react'
import { ArrowDown, CalendarClock, Plus, Trash2 } from 'lucide-react'
import type { Period, Exception, Availability } from '../contracts.ts'
import { useForm, Feedback, scopeSuffix, message } from './common.tsx'

const weekdays = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo']
const maxPeriods = 12
type PeriodEdit = (target: Period[]) => Period[]

function Periods({
  periods,
  change,
  fullDay,
}: {
  periods: Period[]
  change: (edit: PeriodEdit) => void
  fullDay?: string
}) {
  // Dias já salvos podem ter menos períodos. Complete só as posições que faltam.
  const align = (target: Period[], count: number) =>
    target.concat(periods.slice(target.length, count))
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
                onChange={(e) => {
                  const value = e.target.value
                  change((target) =>
                    align(target, i).toSpliced(i, 1, {
                      ...(target[i] ?? item),
                      [side]: value,
                    }),
                  )
                }}
              />
            </label>
          ))}
          <button
            type="button"
            className="secondary"
            aria-label={'Remover período ' + (i + 1)}
            onClick={() => change((target) => target.toSpliced(i, 1))}
          >
            <Trash2 size={16} />
          </button>
        </div>
      ))}
      {fullDay ? (
        <p>
          {fullDay} já tem {maxPeriods} períodos. Remova um antes de adicionar outro.
        </p>
      ) : (
        periods.length < maxPeriods && (
          <button
            className="addPeriod"
            type="button"
            onClick={() =>
              change((target) =>
                align(target, periods.length).toSpliced(periods.length, 0, { start: '', end: '' }),
              )
            }
          >
            <Plus size={15} />
            {periods.length ? 'Adicionar período' : 'Abrir horário especial'}
          </button>
        )
      )}
    </>
  )
}
type Snapshot = { data: Availability | null; zone: string }
type SettingsProps = Snapshot & {
  limited: boolean
  saved: (value: Availability, zone: string) => void
  reload: () => Promise<Snapshot>
}
export function Settings({ limited, data, zone, saved, reload }: SettingsProps) {
  const [opened, open] = useState({ data, zone, generation: 0 })
  const [reloading, setReloading] = useState(false)
  const [reloadError, setReloadError] = useState('')
  const stale = (data?.rules_version ?? 0) !== (opened.data?.rules_version ?? 0) || zone !== opened.zone
  async function discardAndReload() {
    if (reloading) return
    setReloading(true)
    setReloadError('')
    try {
      const current = await reload()
      open((before) => ({ ...current, generation: before.generation + 1 }))
    } catch (error) {
      setReloadError(message(error))
    } finally {
      setReloading(false)
    }
  }
  return (
    <AvailabilityEditor
      key={opened.generation}
      limited={limited}
      data={opened.data}
      zone={opened.zone}
      stale={stale}
      reloading={reloading}
      reloadError={reloadError}
      reload={discardAndReload}
      saved={(value, savedZone) => {
        open((before) => ({ data: value, zone: savedZone, generation: before.generation + 1 }))
        setReloadError('')
        saved(value, savedZone)
      }}
    />
  )
}
function AvailabilityEditor({
  limited,
  data,
  zone,
  stale,
  reloading,
  reloadError,
  reload,
  saved,
}: Omit<SettingsProps, 'reload'> & { stale: boolean; reloading: boolean; reloadError: string; reload: () => Promise<void> }) {
  const [weekly, setWeekly] = useState<Record<string, Period[]>>(data?.weekly ?? {})
  const [exceptions, setExceptions] = useState<Exception[]>(data?.exceptions ?? [])
  const [initialZone] = useState(zone)
  const [initialVersion] = useState(data?.rules_version ?? 0)
  const [chosen, choose] = useState(zone)
  const { field, submit, error, errors, pending } = useForm<Availability>(
    'availability',
    (value) => saved(value, chosen),
    'PUT',
    {
      weekly,
      exceptions,
      expected_zone: initialZone,
      rules_version: initialVersion,
      ...(!limited ? { zone: chosen } : {}),
    },
  )
  const update = (i: number, patch: Partial<Exception>) =>
    setExceptions(exceptions.map((v, j) => (i === j ? { ...v, ...patch } : v)))
  function toggleDay(day: number, checked: boolean) {
    const previous = weekdays
      .slice(0, day - 1)
      .map((_, i) => weekly[i + 1])
      .findLast((p) => p?.length)
    setWeekly({ ...weekly, [day]: checked ? (previous ?? [{ start: '09:00', end: '15:00' }]) : [] })
  }
  function changeFrom(day: number, edit: PeriodEdit) {
    setWeekly((current) => {
      const next = { ...current }
      for (let d = day; d <= weekdays.length; d++) {
        if (current[d]?.length) next[d] = edit(current[d])
      }
      return next
    })
  }
  return (
    <section className="card schedule">
      <div className="sectionTitle">
        <h2>Horários de atendimento</h2>
        <p>Separe os períodos para reservar pausas. Dias sem horários ficam fechados.</p>
      </div>
      {stale && (
        <p className="notice" role="alert">
          A disponibilidade ou o fuso mudou enquanto esta tela estava aberta. Seu rascunho foi preservado.
          Confira suas alterações antes de descartar e carregar a versão atual.
        </p>
      )}
      <form noValidate onSubmit={(event) => {
        if (stale || reloading) { event.preventDefault(); return }
        void submit(event)
      }}>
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
                  onChange={(e) => toggleDay(i + 1, e.target.checked)}
                />
                {day}
              </label>
            ))}
          </div>
        </fieldset>
        {Object.values(weekly).some((w) => w.length > 0) ? (
          <p className="notice" id="weekly-help">
            <ArrowDown size={18} aria-hidden="true" />
            Preencha de cima para baixo. Ao editar um horário, adicionar ou excluir um período, a
            mudança se repete nos dias marcados abaixo.
          </p>
        ) : (
          <p className="notice">
            <CalendarClock />
            Semana fechada. Só os horários especiais ficam disponíveis.
          </p>
        )}
        {weekdays.map((day, i) =>
          weekly[i + 1]?.length ? (
            <fieldset key={day} className="dayPeriods" aria-describedby="weekly-help">
              <legend>{day}</legend>
              <Periods
                periods={weekly[i + 1]}
                fullDay={weekdays.find((_, j) => j >= i && weekly[j + 1]?.length === maxPeriods)}
                change={(edit) => changeFrom(i + 1, edit)}
              />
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
              <Periods
                periods={x.windows}
                change={(edit) => update(i, { windows: edit(x.windows) })}
              />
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
        <Feedback error={reloadError} />
        <div className="actions">
          <button type="button" className="secondary" disabled={pending || reloading} onClick={() => void reload()}>
            {reloading ? 'Carregando versão atual…' : 'Descartar rascunho e recarregar'}
          </button>
          <button className="primary" disabled={pending || stale || reloading}>
            {pending ? 'Salvando…' : 'Salvar disponibilidade'}
          </button>
        </div>
      </form>
    </section>
  )
}

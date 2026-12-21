import { useState, useRef } from 'react'
import {
  ArrowUpRight,
  CalendarClock,
  CreditCard,
  Plug,
  Wallet,
  RotateCcw,
  Check,
  Mail,
} from 'lucide-react'
import type { Appearance, OfficeSettings } from '../contracts.ts'
import { api, Brand, Feedback, Load, message, useData, localMail } from './common.tsx'

const colors = { lilac: 'Lilás', ocean: 'Oceano', forest: 'Floresta' }
const palettes = Object.keys(colors) as Appearance['palette'][]
const links = [
  ['Disponibilidade', 'disponibilidade', CalendarClock],
  ['Integrações', 'integracoes', Plug],
  ['Cobranças', 'cobrancas', Wallet],
  ['Minha Assinatura', 'assinatura', CreditCard],
] as const

export function Preferences({ apply }: { apply: (brand: Appearance) => void }) {
  const { data, error, setData } = useData<OfficeSettings>('settings')
  if (!data) return <Load error={error} />
  return (
    <Editor
      current={data}
      saved={(next) => {
        setData(next)
        apply({ title: next.title, palette: next.palette, logo: next.logo })
      }}
    />
  )
}

type Upload = { type: string; content: string }
function Editor({
  current,
  saved,
}: {
  current: OfficeSettings
  saved: (data: OfficeSettings) => void
}) {
  const [title, name] = useState(current.title)
  const [palette, choose] = useState(current.palette)
  const [portal, share] = useState(current.portal_brand)
  const [reminders, toggle] = useState(current.reminders)
  const [minutes, setMinutes] = useState(current.minutes?.toString() ?? '')
  const [upload, setUpload] = useState<Upload | null>()
  const [logo, preview] = useState(current.logo)
  const [busy, wait] = useState('')
  const [error, fail] = useState('')
  const [notice, notify] = useState('')
  const [imageError, rejectImage] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const appearance = { title: title.trim(), palette, logo }
  const nameIssue =
    title.trim() && !/^[\p{L}\p{M}\p{N} &'’.,()\-]+$/u.test(title.trim())
      ? 'Use letras, números e pontuação simples.'
      : ''
  const timeIssue =
    minutes && (!/^[1-9]\d{0,4}$/.test(minutes) || Number(minutes) > 10080)
      ? 'Informe de 1 a 10080 minutos ou deixe em branco.'
      : ''
  function remove() {
    if (file.current) file.current.value = ''
    setUpload(null)
    rejectImage('')
    preview(null)
    fail('')
    notify('')
  }
  async function select(image?: File) {
    if (!image) return
    rejectImage('')
    fail('')
    notify('')
    wait('Verificando imagem…')
    try {
      if (
        !['image/png', 'image/jpeg', 'image/webp'].includes(image.type) ||
        image.size > 524288 ||
        !image.size
      ) {
        rejectImage('Escolha PNG, JPEG ou WebP de até 512 KiB.')
        return
      }
      const content = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result).split(',')[1])
        reader.onerror = reject
        reader.readAsDataURL(image)
      })
      const data = { type: image.type, content }
      const result = await api<{ logo: string }>('settings/preview', data)
      setUpload(data)
      preview(result.logo)
    } catch (e) {
      rejectImage(message(e))
    } finally {
      if (file.current) file.current.value = ''
      wait('')
    }
  }
  async function submit() {
    if (busy || nameIssue || timeIssue) return
    wait('Salvando…')
    fail('')
    notify('')
    try {
      const result = await api<OfficeSettings>(
        'settings',
        {
          title,
          logo: upload,
          palette,
          portal_brand: portal,
          reminders,
          minutes: minutes ? Number(minutes) : null,
          revision: current.revision,
        },
        'PUT',
      )
      saved(result)
      setUpload(undefined)
      name(result.title)
      preview(result.logo)
      notify('Configurações salvas.')
    } catch (e) {
      fail(message(e))
    } finally {
      wait('')
    }
  }
  return (
    <form
      className="practiceForm"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
      onChange={() => notify('')}
    >
      <fieldset disabled={!!busy} className="practiceFields">
        <section className="card practiceCard">
          <h2>Identidade do consultório</h2>
          <p>
            O nome de exibição e a marca aparecem no painel e no formulário de contato público. Os
            dados profissionais e o CRP permanecem iguais.
          </p>
          <label>
            Nome de exibição
            <input
              maxLength={60}
              value={title}
              placeholder="Psique"
              onChange={(e) => name(e.target.value)}
              aria-invalid={!!nameIssue}
            />
          </label>
          <Feedback error={nameIssue} />
          <label>
            Logotipo
            <input
              type="file"
              ref={file}
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => void select(e.target.files?.[0])}
            />
          </label>
          <p>
            PNG, JPEG ou WebP estático de até 512 KiB e 2048 × 2048 px. Envie apenas imagens
            próprias para divulgação pública.
          </p>
          <Feedback error={imageError} />
          {logo && (
            <button type="button" className="secondary" onClick={remove}>
              Remover logotipo
            </button>
          )}
          <fieldset className="palettes">
            <legend>Paleta de cores</legend>
            {palettes.map((id) => (
              <button
                type="button"
                key={id}
                data-palette={id}
                aria-pressed={palette === id}
                onClick={() => {
                  choose(id)
                  notify('')
                }}
              >
                <span>{palette === id && <Check />}</span>
                {colors[id]}
              </button>
            ))}
          </fieldset>
          <label className="preference">
            <input type="checkbox" checked={portal} onChange={(e) => share(e.target.checked)} />
            Usar esta identidade no portal do paciente
          </label>
          <button
            type="button"
            onClick={() => {
              remove()
              name('')
              choose('lilac')
              share(true)
            }}
          >
            <RotateCcw />
            Restaurar aparência padrão
          </button>
        </section>
        <section className="card practiceCard">
          <h2>Comunicações</h2>
          <p>
            <Mail /> E-mail ·{' '}
            {localMail
              ? 'Caixa local privada. Nenhum envio externo.'
              : 'Os lembretes usam o e-mail de acesso ao portal.'}
          </p>
          <label className="preference">
            <input type="checkbox" checked={reminders} onChange={(e) => toggle(e.target.checked)} />
            Lembrar pacientes das consultas por e-mail
          </label>
          <label>
            Antecedência em minutos
            <input
              type="text"
              inputMode="numeric"
              value={minutes}
              placeholder={String(current.default_minutes)}
              aria-invalid={!!timeIssue}
              onChange={(e) => setMinutes(e.target.value)}
            />
          </label>
          <Feedback error={timeIssue} />
          <p>
            De 1 a 10080 minutos. Deixe em branco para usar o padrão do sistema (
            {current.default_minutes} min).
          </p>
          <p>
            Cada paciente pode desativar os próprios lembretes. Convites, recuperação de senha e
            avisos necessários continuam ativos.
          </p>
        </section>
        <Feedback error={error} />
        {notice && (
          <p role="status" className="success">
            {notice}
          </p>
        )}
        <div className="actions">
          <button className="primary" disabled={!!nameIssue || !!timeIssue}>
            {busy || 'Salvar configurações'}
          </button>
        </div>
      </fieldset>
      <div className="practiceSide">
        <section className="card practiceCard">
          <h2>Prévia</h2>
          <div className="brandPreview" data-palette={palette}>
            <Brand appearance={appearance} subtitle="Painel Clínico" preview />
          </div>
          <div className="brandPreview" data-palette={portal ? palette : 'lilac'}>
            <Brand
              appearance={portal ? appearance : undefined}
              subtitle="Área do Paciente"
              preview
            />
            <div className="previewSession">
              <CalendarClock /> Próxima sessão
            </div>
          </div>
          <p>Confira a aparência antes de salvar.</p>
        </section>
        <section className="card practiceCard">
          <h2>Outras configurações</h2>
          {links.map(([label, path, Icon]) => (
            <a className="button secondary" key={path} href={'/painel/' + path}>
              <Icon />
              {label}
              <ArrowUpRight />
            </a>
          ))}
        </section>
      </div>
    </form>
  )
}

export function PatientReminders({
  enabled,
  minutes,
  allowed,
  update,
}: {
  enabled: boolean
  minutes: number
  allowed: boolean
  update: (value: boolean) => void
}) {
  const [draft, edit] = useState<boolean>()
  const value = draft ?? enabled
  const lead = minutes % 60 === 0 ? minutes / 60 + 'h' : minutes + ' min'
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [notice, notify] = useState('')
  async function save() {
    wait(true)
    fail('')
    notify('')
    try {
      const result = await api<{ reminders: boolean }>(
        'portal/reminders',
        { reminders: value },
        'PUT',
      )
      update(result.reminders)
      edit(undefined)
      notify('Preferência salva.')
    } catch (e) {
      fail(message(e))
    } finally {
      wait(false)
    }
  }
  return (
    <form
      className="patientPrefs"
      onSubmit={(e) => {
        e.preventDefault()
        if (value !== enabled && !busy) void save()
      }}
    >
      <div>
        <label className="preference">
          <input
            type="checkbox"
            checked={value}
            disabled={busy}
            onChange={(e) => {
              edit(e.target.checked)
              notify('')
              fail('')
            }}
          />
          Receber lembretes de sessão por e-mail ({lead} antes)
        </label>
        <button className="primary" disabled={busy || value === enabled}>
          {busy ? 'Salvando…' : 'Salvar alterações'}
        </button>
      </div>
      <p>
        {localMail && 'Caixa local privada, sem envio externo. '}Os avisos de acesso à conta
        continuam ativos.
      </p>
      {!allowed && (
        <p>O consultório pausou os lembretes. Sua escolha será mantida quando voltarem.</p>
      )}
      <Feedback error={error} />
      {notice && <p role="status">{notice}</p>}
    </form>
  )
}

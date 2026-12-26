import {
  lazy,
  Suspense,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  Check,
  ChevronDown,
  Eye,
  EyeOff,
  ExternalLink,
  Globe2,
  Inbox,
  MapPin,
  MessageCircle,
  Plus,
  Search,
  Trash2,
  Video,
  X,
} from 'lucide-react'
import {
  directoryLabels,
  durations,
  publicationIssues,
  ufs,
  type DirectoryDraft,
  type DirectorySettings,
  type Option,
  type PublicEntry,
} from '../directory-contract.ts'
import { api, Feedback, Load, message, useData } from './common.tsx'
import { usePages } from './paging.ts'
import { useToast } from './toast.tsx'
import './directory-settings.css'

const Preview = lazy(async () => ({ default: (await import('./discovery.tsx')).PublicProfile }))

function Dialog({
  title,
  close,
  children,
  preview = false,
}: {
  title: string
  close: () => void
  children: ReactNode
  preview?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    const previous = document.activeElement
    const dialog = ref.current!
    dialog.showModal()
    return () => {
      dialog.close()
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus()
    }
  }, [])
  return (
    <dialog
      ref={ref}
      className={preview ? 'directoryPreview' : 'directoryPicker'}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target !== e.currentTarget) return
        const box = e.currentTarget.getBoundingClientRect()
        if (
          e.clientX < box.left ||
          e.clientX > box.right ||
          e.clientY < box.top ||
          e.clientY > box.bottom
        )
          close()
      }}
      aria-labelledby={id}
    >
      <div className="dpBar">
        <h2 id={id}>{title}</h2>
        <button type="button" aria-label="Fechar" onClick={close}>
          <X size={18} />
        </button>
      </div>
      {children}
    </dialog>
  )
}

const options = (labels: Record<string, string>): Option[] =>
  Object.entries(labels).map(([code, label]) => ({ code, label }))
const simplify = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()

// Uma seleção só altera o rascunho ao confirmar. Fechar com Escape descarta a escolha.
function Picker({
  label,
  values,
  items,
  onChange,
  multiple = false,
  disabled = false,
  placeholder = 'Selecionar',
  error,
}: {
  label: string
  values: string[]
  items: Option[]
  onChange: (values: string[]) => void
  multiple?: boolean
  disabled?: boolean
  placeholder?: string
  error?: string
}) {
  const id = useId()
  const [draft, edit] = useState<string[]>()
  const [query, search] = useState('')
  const filtered = items.filter((item) => simplify(item.label).includes(simplify(query)))
  const labels = items.filter((item) => values.includes(item.code)).map((item) => item.label)
  const summary =
    labels.length > 2
      ? labels.slice(0, 2).join(', ') + ' +' + (labels.length - 2)
      : labels.join(', ')
  function close() {
    edit(undefined)
    search('')
  }
  return (
    <div className="dpPickerField">
      <span id={id}>{label}</span>
      <button
        type="button"
        className="dpTrigger"
        aria-haspopup="dialog"
        aria-expanded={!!draft}
        disabled={disabled}
        aria-labelledby={id}
        aria-invalid={!!error}
        aria-describedby={id + '-value' + (error ? ' ' + id + '-error' : '')}
        onClick={() => edit(values)}
      >
        <span id={id + '-value'}>{summary || placeholder}</span>
        <ChevronDown size={16} />
      </button>
      {error && (
        <small className="error" id={id + '-error'}>
          {error}
        </small>
      )}
      {draft && (
        <Dialog title={label} close={close}>
          {items.length > 7 && (
            <label className="dpFind">
              <Search size={16} />
              <input
                type="search"
                placeholder="Buscar opção"
                aria-label={'Buscar em ' + label}
                value={query}
                onChange={(e) => search(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.preventDefault()
                }}
              />
            </label>
          )}
          <div className="dpOptions" role="group" aria-label={label}>
            {!filtered.length && <p>Nenhuma opção encontrada.</p>}
            {filtered.map(({ code, label }) => {
              const checked = draft.includes(code)
              return multiple ? (
                <label key={code} className="dpChoice">
                  <input
                    type="checkbox"
                    value={code}
                    checked={checked}
                    disabled={!checked && draft.length >= 10}
                    onChange={() =>
                      edit(checked ? draft.filter((x) => x !== code) : [...draft, code])
                    }
                  />
                  {label}
                </label>
              ) : (
                <button
                  key={code}
                  type="button"
                  aria-pressed={checked}
                  onClick={() => {
                    onChange([code])
                    close()
                  }}
                >
                  {label}
                  {checked && <Check size={17} />}
                </button>
              )
            })}
          </div>
          {multiple && (
            <div className="dpBar">
              <button type="button" disabled={!draft.length} onClick={() => edit([])}>
                Limpar
              </button>
              <span aria-live="polite">{draft.length} de 10</span>
              <button
                type="button"
                className="primary"
                onClick={() => {
                  onChange(draft)
                  close()
                }}
              >
                Concluir seleção
              </button>
            </div>
          )}
        </Dialog>
      )}
    </div>
  )
}

const catalogFields = [
  ['approaches', 'Abordagens'],
  ['audiences', 'Público atendido'],
  ['topics', 'Temas de interesse'],
  ['languages', 'Idiomas'],
] as const

const asOptions = (values: (string | number)[], suffix = '') =>
  values.map((value) => ({ code: String(value), label: value + suffix }))

type Action = 'draft' | 'publish' | 'hide'
type Issues = Record<string, string>

export function DirectorySettingsPanel({
  photo,
  profileRevision,
}: {
  photo: string | null
  profileRevision: number
}) {
  const [reload, setReload] = useState(0)
  const feed = useData<DirectorySettings>('directory/me', reload)
  const retry = () => setReload((n) => n + 1)
  return (
    <section id="perfil-publico" className="card directoryEditor" aria-label="Perfil público">
      {feed.data ? (
        <Editor initial={feed.data} photo={photo} profileRevision={profileRevision} retry={retry} />
      ) : (
        <>
          <h2>Perfil público</h2>
          <Load error={feed.error} />
          {feed.error && (
            <button type="button" className="secondary" onClick={retry}>
              Tentar novamente
            </button>
          )}
        </>
      )}
    </section>
  )
}

function Editor({
  initial,
  photo,
  profileRevision,
  retry,
}: {
  initial: DirectorySettings
  photo: string | null
  profileRevision: number
  retry: () => void
}) {
  const [current, setCurrent] = useState(initial)
  const [draft, setDraft] = useState(initial.draft)
  const [uf, setUf] = useState(initial.preview.location?.uf ?? '')
  const [open, expand] = useState(false)
  const [preview, showPreview] = useState(false)
  const [consent, authorize] = useState(false)
  const [busy, setBusy] = useState<Action>()
  const [error, showError] = useState('')
  const [issues, setIssues] = useState<Issues>({})
  const [refreshCity, requestCities] = useState(0)
  const notify = useToast()
  const form = useRef<HTMLFormElement>(null)
  const problem = useRef<HTMLParagraphElement>(null)
  const inPerson = draft.modes.includes('in_person')
  const cityList = useData<Option[]>(inPerson && uf ? 'directory/cities/' + uf : null, refreshCity)
  const city = cityList.data?.find((c) => c.code === draft.city_code)
  const stale = profileRevision !== current.profile_revision
  const changed = JSON.stringify(current.draft) !== JSON.stringify(draft)
  const mayPublish = !stale && !current.blockers.length
  useEffect(() => {
    if (!changed) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [changed])
  const { city_code, district, show_photo, ...publicFields } = draft
  const view: PublicEntry = {
    ...current.preview,
    ...publicFields,
    photo: show_photo ? photo : null,
    location:
      inPerson && city ? { city: city.label, city_code, uf, district: district.trim() } : null,
  }

  function patch(values: Partial<DirectoryDraft>) {
    setDraft((old) => ({ ...old, ...values }))
    setIssues((old) => Object.fromEntries(Object.entries(old).filter(([key]) => !(key in values))))
    showError('')
    authorize(false)
  }
  function fail(fields: Issues, details: string) {
    setIssues(fields)
    showError(details)
  }
  useLayoutEffect(() => {
    if (!error || busy) return
    const first = Array.from(form.current?.querySelectorAll<HTMLElement>('[data-dp]') ?? []).find(
      (el) => issues[el.dataset.dp!],
    )
    const target =
      first?.querySelector<HTMLElement>(':is(button,textarea,input):not(:disabled)') ??
      problem.current
    target?.focus()
  }, [issues, error, busy])
  function check(privateDraft = false) {
    const all = publicationIssues(draft)
    const fields: Issues = privateDraft ? {} : all
    if (privateDraft && draft.education.length && all.education) fields.education = all.education
    if (privateDraft && draft.district && all.district) fields.district = all.district
    const courses = draft.education.map((c) => JSON.stringify([c.level, c.title.trim(), c.year]))
    if (new Set(courses).size !== courses.length) fields.education = 'Remova a formação repetida.'
    if (!privateDraft && inPerson && !city)
      fields.city_code = 'Selecione o estado e o município de atendimento.'
    if (show_photo && (!photo || !current.has_photo))
      fields.show_photo = 'Salve a foto nos dados pessoais antes de divulgá-la.'
    if (Object.keys(fields).length) {
      fail(fields, 'Confira os campos destacados antes de continuar.')
      return false
    }
    setIssues({})
    showError('')
    return true
  }
  async function save(action: Action) {
    if (busy) return
    if (stale && action !== 'hide') return
    if (action === 'publish' && (!consent || !mayPublish)) return
    if (action !== 'hide' && !check(action === 'draft')) return
    setBusy(action)
    showError('')
    setIssues({})
    try {
      const result = await api<DirectorySettings>(
        'directory/me',
        {
          action,
          revision: current.revision,
          profile_revision: current.profile_revision,
          membership_revision: current.membership_revision,
          draft: action === 'hide' ? undefined : draft,
        },
        'PUT',
      )
      setCurrent(result)
      if (action !== 'hide' || !changed) {
        setDraft(result.draft)
        setUf(result.preview.location?.uf ?? '')
      } else setDraft((old) => ({ ...old, show_photo: false, show_clinic: false }))
      authorize(false)
      notify(
        action === 'hide'
          ? 'Perfil retirado da busca.'
          : action === 'publish' && result.published
            ? 'Perfil publicado.'
            : 'Rascunho salvo. Seu perfil está privado.',
      )
    } catch (e) {
      authorize(false)
      const fields = (e as { fields?: Record<string, string[]> })?.fields ?? {}
      fail(
        Object.fromEntries(Object.entries(fields).map(([key, errors]) => [key, errors[0]])),
        message(e),
      )
    } finally {
      setBusy(undefined)
    }
  }
  const education = (index: number, entry: Partial<DirectoryDraft['education'][number]>) => {
    patch({
      education: draft.education.map((item, i) => (i === index ? { ...item, ...entry } : item)),
    })
  }
  const alert = (name: string) =>
    issues[name] ? <small className="error">{issues[name]}</small> : null
  return (
    <>
      <div className="dpBar">
        <h2>
          <Globe2 size={19} />
          Perfil público
        </h2>
        <span className={'badge' + (current.published ? '' : ' off')}>
          {current.published ? 'Publicado' : current.authorized ? 'Fora da busca' : 'Privado'}
        </span>
      </div>
      <p>
        Escolha como aparecer na busca de psicólogos. Solicitações chegam à sua caixa pessoal em{' '}
        <a href="/painel/contatos">Contatos</a>.
      </p>
      <div className="dpButtons">
        <button
          type="button"
          className="secondary"
          disabled={!!busy}
          aria-expanded={open}
          aria-controls="editar-perfil-publico"
          onClick={() => expand(!open)}
        >
          {open ? 'Recolher edição' : 'Editar perfil público'}
          <ChevronDown size={16} />
        </button>
        {current.published && (
          <a
            className="button"
            href={'/psicologos/' + current.preview.slug}
            target="_blank"
            rel="noopener noreferrer"
          >
            Abrir perfil <ExternalLink size={16} />
          </a>
        )}
        {current.authorized && (
          <button
            type="button"
            className="secondary"
            disabled={!!busy}
            onClick={() => save('hide')}
          >
            <EyeOff size={16} />
            {busy === 'hide' ? 'Retirando…' : 'Retirar da busca'}
          </button>
        )}
      </div>
      {current.authorized && !current.published && (
        <p>A exibição está suspensa. Para cancelar a autorização, use “Retirar da busca”.</p>
      )}
      {changed && (
        <p role="status">
          Alterações pendentes. Salve ou descarte o rascunho antes de salvar outra seção.
          <button
            type="button"
            className="secondary"
            disabled={!!busy}
            onClick={() => {
              setDraft(current.draft)
              setUf(current.preview.location?.uf ?? '')
              authorize(false)
              setIssues({})
              showError('')
            }}
          >
            Descartar alterações
          </button>
        </p>
      )}
      {stale && (
        <p className="notice">
          Seus dados pessoais mudaram. Recarregue a página para conferir os dados atuais antes de
          publicar.
        </p>
      )}
      {error && (
        <p className="error" role="alert" tabIndex={-1} ref={problem}>
          {error}
        </p>
      )}
      {(error || stale) && (
        <button
          type="button"
          className="secondary"
          disabled={!!busy}
          onClick={stale ? () => location.reload() : retry}
        >
          {changed ? 'Descartar alterações e recarregar' : 'Recarregar perfil público'}
        </button>
      )}
      <form
        ref={form}
        id="editar-perfil-publico"
        data-pending={changed || !!busy}
        hidden={!open}
        onSubmit={(e) => e.preventDefault()}
        noValidate
      >
        <fieldset className="dpForm" disabled={!!busy}>
          <legend>Apresentação</legend>
          <div className="dpIdentity">
            {show_photo && photo && !stale && (
              <img src={photo} width="52" height="52" alt="Foto selecionada para publicação" />
            )}
            <div>
              <strong>
                {current.preview.name || 'Nome público pendente'} · CRP{' '}
                {current.preview.crp || 'pendente'}
              </strong>
              <p>
                Áreas declaradas ·{' '}
                {current.preview.areas.map((a) => a.label).join(', ') || 'Nenhuma selecionada'}
              </p>
              <p>Para alterar nome, CRP, áreas ou foto, salve os dados pessoais e profissionais.</p>
            </div>
          </div>
          <div data-dp="show_photo">
            <label className="dpChoice">
              <input
                type="checkbox"
                disabled={!current.has_photo || !photo || stale}
                checked={show_photo && !stale && !!photo}
                onChange={(e) => patch({ show_photo: e.target.checked })}
              />
              Exibir a foto do meu perfil na busca
            </label>
            {alert('show_photo')}
          </div>
          <label className="dpChoice">
            <input
              type="checkbox"
              checked={!!draft.show_clinic}
              onChange={(e) => patch({ show_clinic: e.target.checked })}
            />
            Quero aparecer na equipe pública do consultório e mostrar o link dele no meu perfil
          </label>
          <div data-dp="about">
            <Picker
              label="Sobre mim"
              values={[draft.about]}
              items={options(directoryLabels.about)}
              onChange={([about]) => patch({ about })}
              error={issues.about}
            />
            <small>
              Selecione a apresentação que descreve seu atendimento. Confira o texto na prévia.
            </small>
          </div>
          <div data-dp="work">
            <Picker
              label="Como trabalho (opcional)"
              values={[draft.work || 'omit']}
              items={[
                { code: 'omit', label: 'Não exibir texto complementar' },
                ...options(directoryLabels.work),
              ]}
              onChange={([work]) => patch({ work: work === 'omit' ? '' : work })}
              error={issues.work}
            />
          </div>
          <div className="dpGrid">
            {catalogFields.map(([key, label]) => (
              <div key={key} data-dp={key}>
                <Picker
                  multiple
                  label={label}
                  values={draft[key]}
                  items={options(directoryLabels[key])}
                  onChange={(values) => patch({ [key]: values })}
                  error={issues[key]}
                />
              </div>
            ))}
          </div>
        </fieldset>
        <fieldset className="dpForm" disabled={!!busy}>
          <legend>Atendimento</legend>
          <div className="dpGrid">
            <div data-dp="modes">
              <span className="dpLabel">Modalidades oferecidas</span>
              <div className="dpModes">
                {options(directoryLabels.modes).map(({ code, label }) => {
                  const checked = draft.modes.includes(code)
                  return (
                    <label key={code} className="dpChoice">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          const modes = e.target.checked
                            ? [...draft.modes, code]
                            : draft.modes.filter((m) => m !== code)
                          if (!modes.includes('in_person')) {
                            setUf('')
                            patch({ modes, city_code: '', district: '' })
                          } else patch({ modes })
                        }}
                      />
                      {code === 'online' ? <Video size={15} /> : <MapPin size={15} />}
                      {label}
                    </label>
                  )
                })}
              </div>
              {alert('modes')}
            </div>
            <div data-dp="duration">
              <Picker
                label="Duração da sessão"
                items={asOptions(durations, ' minutos')}
                values={[String(draft.duration)]}
                error={issues.duration}
                onChange={([value]) => patch({ duration: Number(value) })}
              />
            </div>
          </div>
          <p>Atendimento particular. As modalidades marcadas aparecem juntas no perfil.</p>
          {inPerson && (
            <>
              <div className="dpGrid dpLocation" data-dp="city_code">
                <Picker
                  label="Estado"
                  items={asOptions(ufs)}
                  values={[uf]}
                  onChange={([value]) => {
                    if (uf !== value) {
                      setUf(value)
                      patch({ city_code: '', district: '' })
                    }
                  }}
                />
                <div>
                  <Picker
                    label="Município"
                    items={cityList.data ?? []}
                    disabled={!cityList.data?.length}
                    placeholder={
                      !uf
                        ? 'Escolha o estado'
                        : cityList.error
                          ? 'Lista indisponível'
                          : !cityList.data
                            ? 'Carregando…'
                            : !cityList.data.length
                              ? 'Sem municípios'
                              : 'Selecionar'
                    }
                    values={[city_code]}
                    error={issues.city_code}
                    onChange={([code]) => {
                      if (code !== city_code) patch({ city_code: code, district: '' })
                    }}
                  />
                  {cityList.error && (
                    <>
                      <Feedback error={cityList.error} />
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => requestCities((n) => n + 1)}
                      >
                        Recarregar municípios
                      </button>
                    </>
                  )}
                </div>
                <label data-dp="district">
                  Bairro
                  <input
                    type="text"
                    maxLength={80}
                    value={draft.district}
                    disabled={!city}
                    autoComplete="off"
                    aria-invalid={!!issues.district}
                    onChange={(e) => patch({ district: e.target.value })}
                  />
                  {alert('district')}
                </label>
              </div>
              <p>
                Informe apenas o bairro. Combine o endereço completo diretamente com o paciente.
              </p>
            </>
          )}
        </fieldset>
        <fieldset className="dpForm" data-dp="education" disabled={!!busy}>
          <legend>Formação</legend>
          {draft.education.map((entry, index) => (
            <div
              className="dpEducation"
              key={index}
              role="group"
              aria-label={'Formação ' + (index + 1)}
            >
              <Picker
                label="Nível da formação"
                items={options(directoryLabels.education)}
                values={[entry.level]}
                onChange={([level]) =>
                  education(index, {
                    level,
                    title: level === 'degree' ? 'psychology' : entry.title,
                  })
                }
              />
              <Picker
                label="Curso ou formação"
                items={options(directoryLabels.courses).filter(
                  (c) => entry.level !== 'degree' || c.code === 'psychology',
                )}
                values={[entry.title]}
                disabled={entry.level === 'degree'}
                onChange={([title]) => education(index, { title })}
              />
              <label>
                Ano de conclusão
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={4}
                  value={entry.year || ''}
                  placeholder="AAAA"
                  onChange={(e) =>
                    education(index, { year: Number(e.target.value.replace(/\D/g, '')) })
                  }
                />
              </label>
              <button
                type="button"
                className="dpRemove"
                aria-label={'Remover formação ' + (index + 1)}
                onClick={() => patch({ education: draft.education.filter((_, i) => i !== index) })}
              >
                <Trash2 size={17} />
              </button>
            </div>
          ))}
          {alert('education')}
          {draft.education.length < 8 && (
            <button
              type="button"
              className="secondary dpAdd"
              onClick={() =>
                patch({
                  education: [
                    ...draft.education,
                    { level: 'degree', title: 'psychology', year: 0 },
                  ],
                })
              }
            >
              <Plus size={16} />
              Adicionar formação
            </button>
          )}
        </fieldset>
        <div className="dpConsent">
          {!!current.blockers.length && (
            <div className="dpBlockers">
              <strong>Antes de publicar</strong>
              <ul>
                {current.blockers.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
              <button
                type="button"
                className="secondary"
                disabled={busy !== undefined || changed}
                onClick={retry}
              >
                Atualizar situação
              </button>
            </div>
          )}
          {current.authorized && (
            <p>
              Salvar como rascunho retira o perfil da busca. Para divulgar as alterações, confira a
              prévia e publique novamente.
            </p>
          )}
          <label className="dpChoice">
            <input
              type="checkbox"
              checked={consent}
              disabled={!mayPublish || !!busy}
              onChange={(e) => authorize(e.target.checked)}
            />
            Autorizo a publicação deste perfil na busca de psicólogos.
          </label>
          <div className="dpButtons">
            <button
              type="button"
              disabled={!!busy || stale}
              className="secondary"
              onClick={() => save('draft')}
            >
              {busy === 'draft' ? 'Salvando…' : 'Salvar rascunho'}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={!!busy || stale}
              onClick={() => {
                if (!current.preview.name?.trim())
                  fail({}, 'Informe seu nome público nos dados pessoais antes de abrir a prévia.')
                else if (check()) showPreview(true)
              }}
            >
              <Eye size={16} />
              Ver prévia
            </button>
            <button
              type="button"
              className="primary"
              disabled={!!busy || !consent || !mayPublish}
              onClick={() => save('publish')}
            >
              {busy === 'publish' ? 'Publicando…' : 'Publicar perfil'}
            </button>
          </div>
        </div>
      </form>
      {preview && !stale && (
        <Dialog preview title="Prévia do perfil" close={() => showPreview(false)}>
          <Suspense fallback={<p role="status">Carregando prévia…</p>}>
            <Preview profile={view} preview={true} />
          </Suspense>
        </Dialog>
      )}
    </>
  )
}

type Inquiry = {
  id: string
  name: string
  phone: string
  email: string | null
  reasons: string[]
  received_at: string
  review_channels: boolean
  status: 'open' | 'contacted'
  revision: number
}
type InquiryPage = { items: Inquiry[]; total: number; next_cursor: string | null }

export function DirectoryInbox() {
  const inbox = usePages<Inquiry, InquiryPage>('directory/requests/page', { limit: 10 }, 0, true)
  const [updating, setUpdating] = useState('')
  const [error, setError] = useState('')
  const notify = useToast()
  async function change(item: Inquiry) {
    if (updating) return
    const status = item.status === 'open' ? 'contacted' : 'open'
    setUpdating(item.id)
    setError('')
    try {
      await api('directory/requests/' + item.id, { status, revision: item.revision }, 'PUT')
      inbox.mutate((current) => ({
        ...current,
        items: current.items.map((row) =>
          row.id === item.id && row.revision === item.revision
            ? { ...row, status, revision: row.revision + 1 }
            : row,
        ),
      }))
      notify(status === 'contacted' ? 'Contato registrado.' : 'Solicitação reaberta.')
    } catch (e) {
      setError(message(e))
    } finally {
      setUpdating('')
    }
  }
  const waiting = inbox.pending || !!updating
  return (
    <section className="card directoryInbox" aria-label="Solicitações do meu perfil">
      <div className="dpBar">
        <h2>
          <Inbox size={19} />
          Solicitações do meu perfil
        </h2>
        <button
          type="button"
          className="secondary"
          disabled={waiting}
          onClick={() => {
            setError('')
            inbox.refresh()
          }}
        >
          Atualizar solicitações
        </button>
      </div>
      <p>Apenas você recebe os pedidos enviados pelo seu perfil público.</p>
      <Feedback error={inbox.error || error} />
      {!inbox.error && inbox.data && (
        <>
          {inbox.data.items.map((item) => (
            <article key={item.id}>
              <div>
                <strong>
                  <bdi>{item.name}</bdi>
                </strong>
                <small>
                  Recebida em{' '}
                  <time dateTime={item.received_at}>
                    {new Date(item.received_at).toLocaleString('pt-BR', {
                      dateStyle: 'short',
                      timeStyle: 'short',
                    })}
                  </time>
                </small>
                <p>{item.reasons.map((key) => directoryLabels.reasons[key]).join(' · ')}</p>
              </div>
              <div>
                <bdi>{item.phone}</bdi>
                {item.review_channels && (
                  <small>Contato compartilhado. Confirme a identidade antes de responder.</small>
                )}
                {item.email && (
                  <small>
                    <bdi>{item.email}</bdi>
                  </small>
                )}
              </div>
              <span className={item.status === 'open' ? 'badge off' : 'badge'}>
                {item.status === 'open' ? 'Em aberto' : 'Contatado'}
              </span>
              <div className="dpButtons">
                {/^\+[1-9]\d{1,14}$/.test(item.phone) && (
                  <a
                    className="button whatsapp"
                    href={'https://wa.me/' + item.phone.slice(1)}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={'Abrir WhatsApp da solicitação de ' + item.name}
                  >
                    <MessageCircle /> WhatsApp
                  </a>
                )}
                <button
                  type="button"
                  disabled={waiting}
                  className="secondary"
                  onClick={() => change(item)}
                >
                  {updating === item.id
                    ? 'Salvando…'
                    : item.status === 'open'
                      ? 'Marcar como contatado'
                      : 'Reabrir solicitação'}
                </button>
              </div>
            </article>
          ))}
          <p role="status">
            {inbox.data.total
              ? inbox.data.items.length + ' de ' + inbox.data.total + ' solicitações'
              : 'Nenhuma solicitação recebida pelo seu perfil até agora.'}
          </p>
          {inbox.data.next_cursor && (
            <button type="button" className="secondary" disabled={waiting} onClick={inbox.next}>
              Ver mais solicitações
            </button>
          )}
        </>
      )}
      {inbox.pending && <p role="status">Buscando solicitações…</p>}
    </section>
  )
}

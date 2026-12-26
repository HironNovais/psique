import {
  useEffect,
  useLayoutEffect,
  useState,
  useRef,
  useId,
  type ReactNode,
  type MouseEvent,
} from 'react'
import {
  Search,
  SearchX,
  UserRound,
  Building2,
  Video,
  ChevronDown,
  ChevronLeft,
  MessageCircle,
  X,
  CircleCheck,
  LayoutGrid,
  Rows3,
  SlidersHorizontal,
  Mail,
  BookOpen,
  Languages,
  UsersRound,
  GraduationCap,
  Heart,
  MapPin,
  BadgeCheck,
  Share2,
  Copy,
  Clock3,
  Send,
  Stethoscope,
  CircleHelp,
  type LucideIcon,
} from 'lucide-react'
import {
  directoryLabels,
  type PublicEntry,
  type Option,
  type Place,
} from '../directory-contract.ts'
import { api, message, initials, useData, useForm } from './common.tsx'
import { useToast } from './toast.tsx'
import './discovery.css'

type Facets = { areas: Option[]; locations: Place[] }
type Results = { items: PublicEntry[]; total: number }
const titles = {
  ufs: 'Estado',
  cities: 'Cidade',
  districts: 'Bairro',
  modes: 'Modalidade',
  areas: 'Área de atuação',
  approaches: 'Abordagem',
  topics: 'Temas de interesse',
  audiences: 'Público atendido',
  languages: 'Idioma',
}
type Group = keyof typeof titles
type Query = Partial<Record<Group, string[]>> & { q?: string; favorites?: string[] }
type Menu = 'location' | 'filters' | 'areas' | 'approaches' | 'modes' | 'access'
const groups: Record<Exclude<Menu, 'access'>, Group[]> = {
  location: ['ufs', 'cities', 'districts'],
  filters: ['areas', 'approaches', 'topics', 'audiences', 'languages', 'modes'],
  areas: ['areas'],
  approaches: ['approaches'],
  modes: ['modes'],
}
const directory = '/psicologos'
const href = (p: PublicEntry) => directory + '/' + p.slug
const slugFromUrl = () => location.pathname.slice(directory.length + 1)
const byLabel = (a: Option, b: Option) => a.label.localeCompare(b.label, 'pt-BR')
const choices = (labels: Record<string, string>) =>
  Object.entries(labels).map(([code, label]) => ({ code, label }))
const normalize = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
const labels = (group: keyof typeof directoryLabels, values: string[]) =>
  values.map((v) => directoryLabels[group][v]).join(', ')
const locationLabel = (place: Place) =>
  [place.district, place.city + ', ' + place.uf].filter(Boolean).join(' · ')
const resultCount = (n: number) => n + ' ' + (n === 1 ? 'resultado' : 'resultados')
const cityLabel = (place: Place) => place.city + ' · ' + place.uf
const states: Record<string, string> = {
  AC: 'Acre',
  AL: 'Alagoas',
  AP: 'Amapá',
  AM: 'Amazonas',
  BA: 'Bahia',
  CE: 'Ceará',
  DF: 'Distrito Federal',
  ES: 'Espírito Santo',
  GO: 'Goiás',
  MA: 'Maranhão',
  MT: 'Mato Grosso',
  MS: 'Mato Grosso do Sul',
  MG: 'Minas Gerais',
  PA: 'Pará',
  PB: 'Paraíba',
  PR: 'Paraná',
  PE: 'Pernambuco',
  PI: 'Piauí',
  RJ: 'Rio de Janeiro',
  RN: 'Rio Grande do Norte',
  RS: 'Rio Grande do Sul',
  RO: 'Rondônia',
  RR: 'Roraima',
  SC: 'Santa Catarina',
  SP: 'São Paulo',
  SE: 'Sergipe',
  TO: 'Tocantins',
}

function options(group: Group, facets: Facets, q: Query): Option[] {
  if (group === 'areas') return facets.areas
  const places = facets.locations
  if (group === 'ufs')
    return Array.from(new Set(places.map((l) => l.uf)), (code) => ({
      code,
      label: states[code] + ' (' + code + ')',
    })).sort(byLabel)
  const withinState = places.filter((l) => !q.ufs?.length || q.ufs.includes(l.uf))
  if (group === 'cities')
    return choices(Object.fromEntries(withinState.map((l) => [l.city_code, cityLabel(l)]))).sort(
      byLabel,
    )
  if (group === 'districts') {
    const districts = withinState
      .filter((l) => !q.cities?.length || q.cities.includes(l.city_code))
      .map((l) => l.district)
      .filter(Boolean)
    return Array.from(new Set(districts), (code) => ({ code, label: code })).sort(byLabel)
  }
  return choices(directoryLabels[group])
}

function choose(query: Query, group: Group, value: string, facets: Facets) {
  const next = { ...query }
  const values = new Set(next[group] || [])
  if (!values.delete(value)) values.add(value)
  next[group] = [...values]
  // Um município fora da UF ou bairro fora da cidade não pode ficar selecionado.
  const dependents: Group[] =
    group === 'ufs' ? ['cities', 'districts'] : group === 'cities' ? ['districts'] : []
  for (const k of dependents) {
    const valid = new Set(options(k, facets, next).map((o) => o.code))
    next[k] = next[k]?.filter((v) => valid.has(v))
  }
  return next
}

function useSmall(width: number) {
  const query = '(max-width:' + width + 'px)'
  const [small, set] = useState(() => matchMedia(query).matches)
  useEffect(() => {
    const media = matchMedia(query)
    const resize = () => set(media.matches)
    media.addEventListener('change', resize)
    return () => media.removeEventListener('change', resize)
  }, [query])
  return small
}

// Mantém buscas e favoritos apenas em memória, fora do endereço e do histórico.
function useSearch(query: Query, refresh: number, countOnly = false, paused = false) {
  const body = JSON.stringify({ ...query, q: query.q?.trim() || undefined })
  const key = body + '-' + refresh
  const [result, setResult] = useState<{ key: string; data?: Results; error?: string }>({ key: '' })
  const [page, setPage] = useState({ key, offset: 0 })
  const offset = page.key === key ? page.offset : 0
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    if (paused) {
      // Uma nova visita deve recarregar também as páginas anteriores, mesmo após uma retirada.
      setResult({ key: '' })
      if (offset) setPage({ key, offset: 0 })
      return
    }
    // Ao limpar um filtro, não reutilize o deslocamento de uma busca anterior.
    if (page.key !== key) {
      setPage({ key, offset: 0 })
      return
    }
    let current = true
    const params: Query = JSON.parse(body)
    const timer = setTimeout(
      async () => {
        if (params.favorites?.length === 0) {
          setResult({ key, data: { items: [], total: 0 } })
          setLoading(false)
          return
        }
        setLoading(true)
        try {
          const data = await api<Results>('directory/search', {
            ...params,
            offset,
            limit: countOnly ? 1 : 6,
          })
          if (current)
            setResult((prev) => {
              if (!offset || prev.key !== key || !prev.data) return { key, data }
              const merged = new Map(
                [...prev.data.items.slice(0, offset), ...data.items].map((p) => [p.slug, p]),
              )
              return { key, data: { items: [...merged.values()], total: data.total } }
            })
        } catch (e) {
          if (current)
            setResult((prev) => ({
              key,
              error: message(e),
              data: prev.key === key ? prev.data : undefined,
            }))
        } finally {
          if (current) setLoading(false)
        }
      },
      offset ? 0 : 200,
    )
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [body, key, offset, countOnly, page, paused])
  useEffect(() => {
    if (paused || countOnly) return
    const refreshPage = () => setPage({ key, offset: 0 })
    window.addEventListener('focus', refreshPage)
    return () => window.removeEventListener('focus', refreshPage)
  }, [key, paused, countOnly])
  const { data, error } = result.key === key ? result : { data: undefined, error: undefined }
  return {
    data,
    error,
    loading: loading || (!data && !error),
    more: () => setPage({ key, offset: error ? offset : offset + 6 }),
    offset,
  }
}

type LayerProps = {
  title: string
  kind: string
  close: () => void
  children: ReactNode
  anchor?: HTMLElement
  pending?: boolean
}
function Layer({ title, kind, close, children, anchor, pending }: LayerProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useLayoutEffect(() => {
    const el = ref.current!
    const previous = document.activeElement
    el.showModal()
    function place() {
      if (!anchor) return
      const viewport = window.visualViewport
      const height = viewport?.height ?? innerHeight
      if (innerWidth <= 640) {
        el.style.maxHeight = Math.min(height - 12, 640) + 'px'
        el.style.left = '0'
        el.style.top = 'auto'
        el.style.bottom = Math.max(0, innerHeight - height - (viewport?.offsetTop ?? 0)) + 'px'
        return
      }
      const r = anchor.getBoundingClientRect()
      el.style.maxHeight = Math.min(height - 24, 552) + 'px'
      const w = el.offsetWidth,
        h = el.offsetHeight
      const available = height - r.bottom - 20
      const above = available < h && r.top >= h + 20
      const y = above
        ? r.top - h - 8
        : available >= Math.min(h, 310)
          ? r.bottom + 8
          : height - h - 12
      if (!above && available >= 310 && available < h) el.style.maxHeight = available + 'px'
      el.style.bottom = 'auto'
      el.style.left =
        Math.max(
          12,
          Math.min(innerWidth - w - 12, r.left + w > innerWidth - 12 ? r.right - w : r.left),
        ) + 'px'
      el.style.top = Math.max(12, y) + 'px'
    }
    place()
    const observer = new ResizeObserver(place)
    if (anchor) observer.observe(el)
    window.addEventListener('resize', place)
    window.visualViewport?.addEventListener('resize', place)
    const focusInput = innerWidth > 640 && el.querySelector<HTMLInputElement>('input[type=search]')
    if (focusInput) focusInput.focus({ preventScroll: true })
    else el.querySelector('h2')?.focus({ preventScroll: true })
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      window.visualViewport?.removeEventListener('resize', place)
      el.close()
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus({ preventScroll: true })
    }
  }, [anchor])
  const cancel = (
    <button
      type="button"
      className={anchor ? 'iconbtn' : 'iconbtn xclose'}
      disabled={pending}
      onClick={close}
      aria-label={anchor ? 'Fechar menu' : 'Fechar'}
    >
      <X size={20} />
    </button>
  )
  return (
    <dialog
      ref={ref}
      className={anchor ? 'choose pick-' + kind : kind}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault()
        if (!pending) close()
      }}
      onClick={(e) => {
        if (e.target !== e.currentTarget || pending) return
        const r = e.currentTarget.getBoundingClientRect()
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
          close()
      }}
    >
      <div className={anchor ? 'picktop between' : ''}>
        <h2 id={titleId} tabIndex={-1}>
          {title}
        </h2>
        {cancel}
      </div>
      {children}
    </dialog>
  )
}
function CheckList({
  list,
  selected,
  toggle,
  label,
}: {
  list: Option[]
  selected: string[]
  toggle: (code: string) => void
  label: string
}) {
  return (
    <div className="picklist" role="group" aria-label={label}>
      {list.map((o) => (
        <label key={o.code} className="pickrow">
          <input
            type="checkbox"
            checked={selected.includes(o.code)}
            onChange={() => toggle(o.code)}
          />
          <span>{o.label}</span>
        </label>
      ))}
    </div>
  )
}

type MenuProps = {
  kind: Exclude<Menu, 'access'>
  anchor: HTMLElement
  query: Query
  facets: Facets
  apply: (q: Query) => void
  close: () => void
}
function FilterMenu({ kind, anchor, query, facets, apply, close }: MenuProps) {
  const [draft, setDraft] = useState(query)
  const [search, setSearch] = useState('')
  const keys = groups[kind]
  const limits: Partial<Record<Group, number>> = { cities: 100, districts: 60, areas: 40 }
  const exceeded = keys.find((k) => (draft[k]?.length || 0) > (limits[k] ?? Infinity))
  const { data, error } = useSearch(draft, 0, true, !!exceeded)
  const sections = keys.map((k) => {
    const list = options(k, facets, draft).filter((o) =>
      normalize(o.label + ' ' + titles[k]).includes(normalize(search)),
    )
    const count = draft[k]?.length || 0
    const heading = (
      <>
        {titles[k]}
        {count > 0 && <span className="picktotal">{count}</span>}
      </>
    )
    const checklist = (
      <CheckList
        label={titles[k]}
        list={list}
        selected={draft[k] || []}
        toggle={(code) => setDraft(choose(draft, k, code, facets))}
      />
    )
    if (!list.length) return null
    if (kind === 'filters')
      return (
        <details key={k} open={Boolean(search) || k === 'areas' || Boolean(count)}>
          <summary>
            {heading}
            <ChevronDown size={17} />
          </summary>
          {checklist}
        </details>
      )
    return (
      <section key={k}>
        {kind === 'location' && <h3>{heading}</h3>}
        {checklist}
      </section>
    )
  })
  return (
    <Layer
      title={kind === 'filters' ? 'Filtros' : kind === 'location' ? 'Localização' : titles[kind]}
      kind={kind}
      anchor={anchor}
      close={close}
    >
      {(keys.length > 1 || options(keys[0], facets, draft).length > 6) && (
        <label className="pickfind">
          <Search size={18} />
          <input
            aria-label="Buscar opção"
            type="search"
            maxLength={90}
            placeholder={kind === 'location' ? 'Buscar local' : 'Buscar opção'}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
      )}
      <div className="pickscroll">
        {sections.some(Boolean) ? (
          sections
        ) : (
          <p className="picknone">
            {search ? 'Nenhuma opção encontrada.' : 'Nenhuma opção disponível.'}
          </p>
        )}
      </div>
      <div className="pickfoot between">
        <button
          type="button"
          className="link"
          disabled={!search && !keys.some((k) => draft[k]?.length)}
          onClick={() => {
            const next = { ...draft }
            for (const k of keys) delete next[k]
            setDraft(next)
            setSearch('')
          }}
        >
          Limpar
        </button>
        {exceeded ? (
          <span role="alert" className="error">
            {titles[exceeded]} admite até {limits[exceeded]} opções.
          </span>
        ) : (
          <button
            type="button"
            className="btn small"
            aria-live="polite"
            onClick={() => apply(draft)}
          >
            {data ? 'Ver ' + resultCount(data.total) : error ? 'Aplicar filtros' : 'Ver resultados'}
          </button>
        )}
      </div>
    </Layer>
  )
}

function Face({ p }: { p: PublicEntry }) {
  const [failed, fail] = useState('')
  return p.photo && p.photo !== failed ? (
    <img
      className="photo"
      src={p.photo}
      width="88"
      height="88"
      alt={'Foto de ' + p.name}
      loading="lazy"
      onError={() => fail(p.photo || '')}
    />
  ) : (
    <span aria-hidden="true" className="photo monogram">
      {p.name.trim() ? initials(p.name.trim()) : <UserRound />}
    </span>
  )
}

const reportCategories = {
  registry: 'Registro profissional',
  identity: 'Identidade',
  presentation: 'Apresentação indevida',
  other: 'Outro',
}

function maskPhone(value: string) {
  const raw = value.replace(/\D/g, '')
  const n = (raw.length > 11 && raw.startsWith('55') ? raw.slice(2) : raw).slice(0, 11)
  if (n.length < 3) return n
  return '(' + n.slice(0, 2) + ') ' + n.slice(2, 7) + (n.length > 7 ? '-' + n.slice(7) : '')
}

type ActionProps = { profile: PublicEntry; close: () => void }

function RequestDialog({ profile: p, close, report = false }: ActionProps & { report?: boolean }) {
  const [done, setDone] = useState(false)
  const [submission, nextSubmission] = useState(() => crypto.randomUUID())
  const [reasons, select] = useState<string[]>([])
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState('')
  const [picker, open] = useState<HTMLElement>()
  const [draft, setDraft] = useState<string[]>([])
  const form = useForm(
    'directory/profiles/' + p.slug + (report ? '/report' : '/contact'),
    () => setDone(true),
    'POST',
    report
      ? {}
      : {
          email: email.trim() || undefined,
          phone: '+55' + phone.replace(/\D/g, ''),
          submission_id: submission,
          revision: p.revision,
          reasons,
        },
  )
  const issue = form.errors.reasons?.[0]
  if (done)
    return (
      <Layer kind="done" title={report ? 'Relato recebido' : 'Solicitação enviada'} close={close}>
        <div className="halo">
          <CircleCheck size={28} />
        </div>
        <p className="subtitle" role="status">
          {report
            ? 'Seu relato foi encaminhado para análise.'
            : 'Combine o horário diretamente com ' + p.name + ' pelo WhatsApp.'}
        </p>
        {!report && (
          <div className="summary">
            <Line icon={UserRound}>{p.name}</Line>
            <Line icon={MessageCircle}>{labels('reasons', reasons)}</Line>
          </div>
        )}
        <button className="btn wide" onClick={close}>
          Concluir
        </button>
      </Layer>
    )
  return (
    <Layer
      kind="request-form"
      title={report ? 'Denunciar perfil' : 'Solicitar contato'}
      close={close}
      pending={form.pending}
    >
      <div className="whowith">
        <Face p={p} />
        <div>
          <h3>{p.name}</h3>
          <p>Psicologia · CRP {p.crp}</p>
        </div>
      </div>
      <form
        id="contact"
        onSubmit={form.submit}
        onChange={() => nextSubmission(crypto.randomUUID())}
        noValidate
      >
        <fieldset disabled={form.pending}>
          {report ? (
            <div className="entry">
              <fieldset>
                <legend>Motivo</legend>
                {choices(reportCategories).map((o) => (
                  <label key={o.code} className="report-option">
                    <input
                      type="radio"
                      required
                      name="category"
                      value={o.code}
                      aria-invalid={!!form.errors.category}
                      onChange={() => form.clearFieldError('category')}
                    />
                    {o.label}
                  </label>
                ))}
                {form.errors.category && <small className="error">Escolha um motivo.</small>}
              </fieldset>
              {form.field('detail', 'Breve relato (opcional)', { maxLength: 200, required: false })}
              <small>Evite informações clínicas, documentos e dados de terceiros.</small>
            </div>
          ) : (
            <>
              <div className="entry">
                {form.field('name', 'Nome completo', {
                  maxLength: 100,
                  autoComplete: 'name',
                  placeholder: 'Seu nome e sobrenome',
                  onChange: () => form.clearFieldError('name'),
                })}
              </div>
              <div className="double">
                <div className="entry">
                  {form.field('phone', 'WhatsApp', {
                    value: phone,
                    autoComplete: 'tel-national',
                    placeholder: '(00) 00000-0000',
                    type: 'tel',
                    maxLength: 20,
                    onChange: (e) => {
                      setPhone(maskPhone(e.target.value))
                      form.clearFieldError('phone')
                    },
                  })}
                </div>
                <div className="entry">
                  {form.field('email', 'E-mail (opcional)', {
                    value: email,
                    autoComplete: 'email',
                    placeholder: 'voce@exemplo.com',
                    type: 'email',
                    maxLength: 254,
                    required: false,
                    onChange: (e) => {
                      setEmail(e.target.value)
                      form.clearFieldError('email')
                    },
                  })}
                </div>
              </div>
              <div className="entry">
                <label htmlFor="reason">Motivo do contato</label>
                <button
                  type="button"
                  id="reason"
                  className={'reasonfield' + (reasons.length ? ' on' : '')}
                  aria-haspopup="dialog"
                  aria-expanded={!!picker}
                  aria-invalid={!!issue}
                  aria-describedby={issue ? 'reasons-error' : undefined}
                  onClick={(e) => {
                    setDraft(reasons)
                    open(e.currentTarget)
                  }}
                >
                  <span>{labels('reasons', reasons) || 'Selecione um ou mais motivos'}</span>
                  <ChevronDown size={18} />
                </button>
                {issue && (
                  <small id="reasons-error" className="error">
                    {issue}
                  </small>
                )}
              </div>
              <p className="under">
                Ao enviar, você autoriza {p.name} a usar estes dados para responder ao seu pedido.
              </p>
            </>
          )}
        </fieldset>
        {form.error && (
          <p className="error" role="alert">
            {form.error}
          </p>
        )}
        <div className="between ends">
          <button type="button" className="link" onClick={close} disabled={form.pending}>
            Cancelar
          </button>
          <button type="submit" className="btn" disabled={form.pending}>
            <Send size={17} />
            {form.pending ? 'Enviando…' : report ? 'Enviar relato' : 'Solicitar contato'}
          </button>
        </div>
      </form>
      {picker && (
        <Layer
          anchor={picker}
          close={() => open(undefined)}
          kind="reason"
          title="Motivos do contato"
        >
          <div className="pickscroll">
            <CheckList
              label="Motivos"
              list={choices(directoryLabels.reasons)}
              selected={draft}
              toggle={(code) =>
                setDraft(draft.includes(code) ? draft.filter((v) => v !== code) : [...draft, code])
              }
            />
          </div>
          <div className="pickfoot between">
            <button
              type="button"
              className="link"
              disabled={!draft.length}
              onClick={() => setDraft([])}
            >
              Limpar
            </button>
            <button
              type="button"
              className="btn small"
              onClick={() => {
                nextSubmission(crypto.randomUUID())
                select(draft)
                open(undefined)
                form.clearFieldError('reasons')
              }}
            >
              Aplicar
            </button>
          </div>
        </Layer>
      )}
    </Layer>
  )
}

function Share({ profile: p, close }: ActionProps) {
  const link = location.origin + href(p)
  const [status, setStatus] = useState('')
  const field = useRef<HTMLInputElement>(null)
  return (
    <Layer title="Compartilhar perfil" kind="share" close={close}>
      <p className="subtitle">
        {p.name} · CRP {p.crp}
      </p>
      <div className="entry">
        <label htmlFor="profile-link">Link do perfil</label>
        <input ref={field} id="profile-link" readOnly value={link} />
      </div>
      <button
        className="btn wide"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(link)
            setStatus('Link copiado.')
          } catch {
            field.current?.select()
            setStatus('Selecione e copie o endereço acima.')
          }
        }}
      >
        <Copy size={17} />
        Copiar link
      </button>
      <p className="under" role="status">
        {status}
      </p>
    </Layer>
  )
}

function Help({ close }: { close: () => void }) {
  return (
    <Layer title="Como funciona?" kind="help" close={close}>
      <div className="steps">
        <Fact icon={Search} title="Encontre um profissional">
          Busque por nome, área de atuação ou tema. Combine localização, modalidade e abordagem.
        </Fact>
        <Fact icon={Heart} title="Compare os perfis">
          Guarde os favoritos até fechar ou atualizar a página.
        </Fact>
        <Fact icon={MessageCircle} title="Solicite contato">
          Deixe seu WhatsApp e combine o primeiro horário diretamente com o profissional.
        </Fact>
        <Fact icon={Mail} title="Ative seu acesso">
          Após o cadastro, você recebe um convite por e-mail para criar sua senha e acompanhar
          consultas e pagamentos.
        </Fact>
      </div>
      <button className="btn wide" onClick={close}>
        Entendi
      </button>
    </Layer>
  )
}

function Line({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <div className="line">
      <Icon size={18} />
      <span>{children}</span>
    </div>
  )
}
function Fact({
  icon: Icon,
  title,
  children,
}: {
  icon: LucideIcon
  title: string
  children: ReactNode
}) {
  return (
    <div className="fact">
      <Icon size={21} />
      <div>
        <strong>{title}</strong>
        <p>{children}</p>
      </div>
    </div>
  )
}
function Topics({ values }: { values: string[] }) {
  return (
    <div className="tags">
      {values.map((code) => (
        <span key={code} className="tag">
          {directoryLabels.topics[code]}
        </span>
      ))}
    </div>
  )
}
function Verified() {
  const label = 'Identidade e registro profissional conferidos'
  return (
    <span className="verified" role="img" title={label} aria-label={label}>
      <BadgeCheck size={22} />
    </span>
  )
}

type EntryActions = {
  saved: boolean
  favorite: () => void
  contact: () => void
}
function Favorite({
  p,
  actions,
  full = false,
}: {
  p: PublicEntry
  actions: EntryActions
  full?: boolean
}) {
  const text = actions.saved ? 'Remover dos favoritos' : 'Adicionar aos favoritos'
  return (
    <button
      type="button"
      className={(full ? 'outline fullfav' : 'iconbtn fav') + (actions.saved ? ' saved' : '')}
      title={text}
      aria-label={text + ' · ' + p.name}
      aria-pressed={actions.saved}
      onClick={actions.favorite}
    >
      <Heart size={full ? 19 : 22} />
      {full && <span>{actions.saved ? 'Salvo' : 'Favoritar'}</span>}
    </button>
  )
}
function ContactButton({ p, actions }: { p: PublicEntry; actions: EntryActions }) {
  return (
    <button
      type="button"
      className="btn"
      aria-label={'Solicitar contato com ' + p.name}
      onClick={actions.contact}
    >
      <MessageCircle size={18} />
      Solicitar contato
    </button>
  )
}

type ProfileProps = { profile: PublicEntry } & (
  | { preview: true }
  | { preview: false; actions: EntryActions; back: () => void; favorites: boolean }
)

export function PublicProfile(props: ProfileProps) {
  const { profile: p, preview } = props
  const [overlay, setOverlay] = useState<'share' | 'report'>()
  const online = p.modes.includes('online')
  const location = p.modes.includes('in_person') ? p.location : null
  const title = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    if (preview) return
    document.title = p.name + ' · Psicologia | Caminos'
    title.current?.focus({ preventScroll: true })
  }, [preview, p.name])
  const details = (
    <div className="wrap detail">
      {!preview && (
        <div className="pnav between">
          <button className="trail" onClick={props.back}>
            <ChevronLeft size={20} />
            {props.favorites ? 'Voltar aos favoritos' : 'Voltar à busca'}
          </button>
          <div className="row">
            <Favorite p={p} actions={props.actions} full />
            <button
              className="outline"
              aria-label="Compartilhar perfil"
              onClick={() => setOverlay('share')}
            >
              <Share2 size={18} />
              <span>Compartilhar</span>
            </button>
          </div>
        </div>
      )}
      <div className="panel banner">
        <div className="backdrop" />
        <div className="idblock">
          <Face p={p} />
          <div className="abouthead">
            <div className="identity">
              <h1 tabIndex={-1} ref={title}>
                {p.name}
              </h1>
              {!preview && <Verified />}
            </div>
            <p>
              Psicologia <span className="middot">·</span> CRP {p.crp}
            </p>
            {!preview && p.clinic && (
              <a className="clinicProfileLink" href={'/consultorios/' + p.clinic.slug}>
                {p.clinic.title} · Conhecer a equipe
              </a>
            )}
            {location ? (
              <Line icon={MapPin}>{locationLabel(location)}</Line>
            ) : (
              online && <Line icon={Video}>Atendimento online</Line>
            )}
          </div>
        </div>
      </div>
      <div className="profilegrid">
        <div className="about panel">
          <section>
            <h2>Sobre mim</h2>
            <p>{directoryLabels.about[p.about]}</p>
            {p.work && <p>{directoryLabels.work[p.work]}</p>}
            <Topics values={p.topics} />
          </section>
          <section>
            <h2>Como trabalho</h2>
            <div className="facts">
              <Fact icon={BookOpen} title="Abordagem">
                {labels('approaches', p.approaches)}
              </Fact>
              <Fact icon={UsersRound} title="Público atendido">
                {labels('audiences', p.audiences)}
              </Fact>
              <Fact icon={GraduationCap} title="Áreas de atuação declaradas">
                {p.areas.map((a) => a.label).join(', ')}
              </Fact>
              <Fact icon={Languages} title="Idiomas">
                {labels('languages', p.languages)}
              </Fact>
            </div>
          </section>
          {p.education.length > 0 && (
            <section>
              <h2>Formação declarada</h2>
              <ul className="edu">
                {[...p.education]
                  .sort((a, b) => b.year - a.year)
                  .map((item, j) => (
                    <li key={j}>
                      <strong>{directoryLabels.courses[item.title]}</strong>
                      <p>
                        {directoryLabels.education[item.level]} · {item.year}
                      </p>
                    </li>
                  ))}
              </ul>
            </section>
          )}
        </div>
        <aside className="panel booking">
          <h2>Atendimento</h2>
          <div className="place">
            {location && (
              <Fact icon={Building2} title="Presencial">
                {locationLabel(location)}
              </Fact>
            )}
            {online && (
              <Fact icon={Video} title="Online">
                Consulta por vídeo. Acesse o link da sessão no portal do paciente.
              </Fact>
            )}
          </div>
          {!preview && (
            <>
              <ContactButton p={p} actions={props.actions} />
              <p className="under">
                Combine horário e valor diretamente com {p.name.split(' ')[0]}.
              </p>
            </>
          )}
          <div className="duration">
            <Line icon={Clock3}>Sessões de {p.duration} minutos</Line>
            {p.payment === 'private' && <Line icon={UserRound}>Atendimento particular</Line>}
          </div>
        </aside>
      </div>
      {!preview && (
        <>
          <button className="report-profile" onClick={() => setOverlay('report')}>
            Denunciar perfil
          </button>
          <div className="stickymobile">
            <ContactButton p={p} actions={props.actions} />
          </div>
          {overlay === 'share' && <Share profile={p} close={() => setOverlay(undefined)} />}
          {overlay === 'report' && (
            <RequestDialog profile={p} close={() => setOverlay(undefined)} report />
          )}
        </>
      )}
    </div>
  )
  return preview ? <div className="discovery preview">{details}</div> : details
}

function Card({
  p,
  list,
  actions,
  open,
}: {
  p: PublicEntry
  list: boolean
  actions: EntryActions
  open: (e: MouseEvent<HTMLAnchorElement>) => void
}) {
  const approach = directoryLabels.approaches[p.approaches[0]]
  const compact = approach?.match(/\(([A-Z]+)\)$/)?.[1] || approach
  const inPerson = p.modes.includes('in_person')
  const online = p.modes.includes('online')
  return (
    <article className="card">
      <div className="headline">
        <a href={href(p)} onClick={open} className="piclink" tabIndex={-1} aria-hidden="true">
          <Face p={p} />
        </a>
        <div className="bio">
          <div className="identity">
            <h3>
              <a href={href(p)} onClick={open}>
                {p.name}
              </a>
            </h3>
            <Verified />
          </div>
          <div className="role">Psicologia{!list && compact && ' · ' + compact}</div>
          <div className="reg">CRP {p.crp}</div>
        </div>
        <Favorite p={p} actions={actions} />
      </div>
      <Topics values={p.topics.slice(0, 3)} />
      <div className="cardinfo">
        <Line icon={online ? Video : Building2}>
          {online && inPerson ? 'Online e presencial' : online ? 'Online' : 'Presencial'}
        </Line>
        {inPerson && p.location && (
          <Line icon={MapPin}>
            {p.location.city}, {p.location.uf}
          </Line>
        )}
        {list && compact && <Line icon={BookOpen}>{compact}</Line>}
      </div>
      <div className="actions">
        <a className="linkbtn" href={href(p)} onClick={open} aria-label={'Ver perfil de ' + p.name}>
          Ver perfil
        </a>
        <ContactButton p={p} actions={actions} />
      </div>
    </article>
  )
}

type Interaction = (p: PublicEntry) => EntryActions
type LinkHandler = (e: MouseEvent<HTMLAnchorElement>) => void
function ProfilePage({
  slug,
  favorites,
  back,
  actions,
}: {
  slug: string
  favorites: boolean
  back: () => void
  actions: Interaction
}) {
  const valid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(slug)
  const { data, error } = useData<PublicEntry>(valid ? 'directory/profiles/' + slug : null, 0, true)
  useEffect(() => {
    if (error) document.title = 'Perfil indisponível | Caminos'
  }, [error])
  if (error || !valid)
    return (
      <div className="wrap empty">
        <h1>Perfil indisponível</h1>
        <button className="btn" onClick={back}>
          Voltar à busca
        </button>
      </div>
    )
  if (!data)
    return (
      <p className="picknone" role="status">
        Carregando perfil…
      </p>
    )
  return (
    <PublicProfile
      profile={data}
      preview={false}
      favorites={favorites}
      back={back}
      actions={actions(data)}
    />
  )
}

type SearchProps = {
  saved: string[]
  favorites: boolean
  all: () => void
  actions: Interaction
  open: LinkHandler
  hidden: boolean
}
function DirectorySearch({ saved, favorites, actions, open, hidden, all }: SearchProps) {
  const [filters, setFilters] = useState<Query>({})
  const [revision, retry] = useState(0)
  const [picker, pick] = useState<{ kind: Exclude<Menu, 'access'>; anchor: HTMLElement }>()
  const [asList, setList] = useState(false)
  const narrow = useSmall(850)
  const mobile = useSmall(720)
  const list = asList && !mobile
  const { data: facets, error: failed } = useData<Facets>(
    hidden ? null : 'directory/options',
    revision,
    true,
  )
  const query: Query = favorites ? { ...filters, favorites: saved } : filters
  const { data, error, loading, more, offset } = useSearch(query, revision, false, hidden)
  const count = useRef<HTMLHeadingElement>(null)
  function showResults() {
    count.current?.focus({ preventScroll: true })
    count.current?.scrollIntoView({ block: 'start' })
  }
  function menu(kind: Exclude<Menu, 'access'>) {
    return {
      'aria-expanded': picker?.kind === kind,
      'aria-haspopup': 'dialog' as const,
      onClick: (e: MouseEvent<HTMLButtonElement>) => pick({ kind, anchor: e.currentTarget }),
    }
  }
  const chips = (Object.keys(titles) as Group[]).flatMap((k) => {
    if (!filters[k]?.length) return []
    const labels = new Map(
      options(k, facets || { areas: [], locations: [] }, filters).map((o) => [o.code, o.label]),
    )
    return filters[k].map((code) => ({ k, code, label: labels.get(code) || code }))
  })
  const summary = (group: 'location' | 'modes', fallback: string) => {
    const pills = chips.filter(({ k }) => groups[group].includes(k)).map((p) => p.label)
    return (
      <span id={group === 'location' ? 'locText' : 'modeText'} className={pills.length ? 'on' : ''}>
        {pills.join(', ') || fallback}
      </span>
    )
  }
  const active = !!(filters.q || chips.length)
  const total = data?.total || 0
  const clear = () => {
    setFilters({})
    if (favorites) all()
  }
  return (
    <div id="directory" hidden={hidden}>
      <section className="hero" aria-labelledby="heroTitle">
        <div className="art" aria-hidden="true" />
        <div className="wrap intro">
          <h1 id="heroTitle">
            Encontre seu <em>psicólogo</em>
          </h1>
          <p>Conheça profissionais e escolha com quem conversar.</p>
        </div>
      </section>
      <div className="wrap searcharea">
        <form
          id="search"
          role="search"
          aria-label="Buscar profissionais"
          onSubmit={(e) => {
            e.preventDefault()
            showResults()
          }}
        >
          <div className="query section">
            <span className="ficon">
              <Search size={23} />
            </span>
            <div className="field">
              <label htmlFor="q">Nome ou área de atuação</label>
              <input
                type="search"
                id="q"
                autoComplete="off"
                maxLength={80}
                placeholder="Ex. ansiedade, TCC ou Mariana"
                value={filters.q || ''}
                onChange={(e) => setFilters({ ...filters, q: e.target.value || undefined })}
              />
            </div>
          </div>
          <div className="loc section">
            <button type="button" className="locbutton" {...menu('location')}>
              <span className="ficon">
                <MapPin size={23} />
              </span>
              <span className="field">
                <strong>Localização</strong>
                {summary('location', 'Cidade ou UF')}
              </span>
              <span className="chev">
                <ChevronDown size={18} />
              </span>
            </button>
          </div>
          <div className="mode section">
            <button type="button" className="locbutton" {...menu('modes')}>
              <span className="ficon">
                <Video size={23} />
              </span>
              <span className="field">
                <strong>Modalidade</strong>
                {summary('modes', mobile ? 'Todas' : 'Todas as modalidades')}
              </span>
              <span className="chev">
                <ChevronDown size={18} />
              </span>
            </button>
          </div>
          <button className="btn find" type="submit">
            <Search size={21} />
            Buscar
          </button>
        </form>
      </div>
      <section className="wrap results" aria-labelledby="count">
        <div className="toolbar">
          <h2 tabIndex={-1} id="count" ref={count} aria-live="polite">
            {favorites
              ? 'Favoritos'
              : data
                ? total === 1
                  ? '1 psicólogo'
                  : total + ' psicólogos'
                : 'Psicólogos'}
          </h2>
          <div className="tools">
            {(['areas', 'approaches'] as const).map((k) => (
              <button
                key={k}
                type="button"
                className={'outline barfilter' + (filters[k]?.length ? ' on' : '')}
                {...menu(k)}
              >
                {titles[k]}
                <ChevronDown size={17} />
              </button>
            ))}
            <button type="button" className="outline filters" {...menu('filters')}>
              <SlidersHorizontal size={18} />
              {narrow ? 'Filtros' : 'Mais filtros'}
            </button>
            <div className="viewtoggle" role="group" aria-label="Visualização">
              <button
                aria-label="Exibir em grade"
                aria-pressed={!list}
                onClick={() => setList(false)}
              >
                <LayoutGrid size={18} />
              </button>
              <button
                aria-label="Exibir em lista"
                aria-pressed={list}
                onClick={() => setList(true)}
              >
                <Rows3 size={19} />
              </button>
            </div>
          </div>
        </div>
        <div className="applied">
          {filters.q?.trim() && (
            <button
              className="chip"
              aria-label="Remover busca por texto"
              onClick={() => setFilters({ ...filters, q: undefined })}
            >
              <span>{filters.q}</span>
              <X size={15} />
            </button>
          )}
          {chips.map(({ k, code, label }) => (
            <button
              className="chip"
              key={k + code}
              aria-label={'Remover ' + label}
              onClick={() =>
                setFilters(choose(filters, k, code, facets || { areas: [], locations: [] }))
              }
            >
              <span>{label}</span>
              <X size={15} />
            </button>
          ))}
          {active && (
            <button className="link" onClick={() => setFilters({})}>
              Limpar filtros
            </button>
          )}
        </div>
        {failed && (
          <p role="alert">
            {failed}{' '}
            <button className="link" onClick={() => retry(revision + 1)}>
              Recarregar filtros
            </button>
          </p>
        )}
        <div className={list ? 'cards list' : 'cards'} aria-busy={loading}>
          {data?.items.map((p) => (
            <Card key={p.slug} p={p} list={list} actions={actions(p)} open={open} />
          ))}
          {data && !total && (
            <div className="empty">
              <span className="halo">
                <SearchX size={26} />
              </span>
              <h3>
                {favorites && !saved.length
                  ? 'Nenhum favorito ainda'
                  : active
                    ? 'Nenhum profissional encontrado'
                    : 'Nenhum perfil disponível'}
              </h3>
              <p>
                {favorites && !saved.length
                  ? 'Use o coração nos perfis para guardar seus favoritos.'
                  : active
                    ? 'Experimente outros filtros ou pesquise por nome.'
                    : 'Volte em outro momento para conhecer os profissionais.'}
              </p>
              {(active || favorites) && (
                <button className="outline" onClick={clear}>
                  Ver todos os profissionais
                </button>
              )}
            </div>
          )}
        </div>
        <div id="bottom">
          {loading ? (
            <p role="status">Buscando profissionais…</p>
          ) : error ? (
            <p role="alert">
              {error}{' '}
              <button className="link" onClick={more}>
                Tentar novamente
              </button>
            </p>
          ) : (
            offset + 6 < total && (
              <button className="outline" onClick={more}>
                Ver mais profissionais
                <ChevronDown size={18} />
              </button>
            )
          )}
        </div>
      </section>
      {picker &&
        !hidden &&
        (facets ? (
          <FilterMenu
            {...picker}
            query={query}
            facets={facets}
            close={() => pick(undefined)}
            apply={({ favorites: _, ...next }) => {
              setFilters(next)
              pick(undefined)
            }}
          />
        ) : (
          <Layer title="Filtros" {...picker} close={() => pick(undefined)}>
            <p className="picknone" role="status">
              {failed || 'Buscando opções…'}
            </p>
            {failed && (
              <button className="link" onClick={() => retry(revision + 1)}>
                Tentar novamente
              </button>
            )}
          </Layer>
        ))}
    </div>
  )
}

function internal(e: MouseEvent<HTMLAnchorElement>) {
  if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return false
  e.preventDefault()
  return true
}

export default function Discovery() {
  const [slug, navigate] = useState(slugFromUrl)
  const [saved, save] = useState<string[]>([])
  const [favorites, filterSaved] = useState(false)
  const [contact, setContact] = useState<PublicEntry>()
  const [access, login] = useState<HTMLElement>()
  const [info, help] = useState(false)
  const notify = useToast()
  const previous = useRef<{ scroll: number; anchor: HTMLElement }>(undefined)
  useEffect(() => {
    const pop = () => {
      setContact(undefined)
      login(undefined)
      help(false)
      navigate(slugFromUrl())
    }
    window.addEventListener('popstate', pop)
    return () => window.removeEventListener('popstate', pop)
  }, [])
  useLayoutEffect(() => {
    document.title = slug ? 'Perfil profissional | Caminos' : 'Encontre seu psicólogo | Caminos'
    if (!slug && previous.current) {
      previous.current.anchor.focus({ preventScroll: true })
      window.scrollTo(0, previous.current.scroll)
    } else window.scrollTo(0, 0)
  }, [slug])
  const actions: Interaction = (p) => ({
    saved: saved.includes(p.slug),
    contact: () => setContact(p),
    favorite: () => {
      if (saved.includes(p.slug)) save(saved.filter((v) => v !== p.slug))
      else if (saved.length < 100) save([...saved, p.slug])
      else notify('Você já salvou 100 perfis. Remova um para adicionar outro.', 'info')
    },
  })
  const open: LinkHandler = (e) => {
    if (!internal(e)) return
    previous.current = { scroll: window.scrollY, anchor: e.currentTarget }
    history.pushState({ fromSearch: true }, '', e.currentTarget.href)
    navigate(slugFromUrl())
  }
  function back() {
    if (history.state?.fromSearch) history.back()
    else {
      history.pushState(null, '', directory)
      navigate('')
    }
  }
  function home(onlyFavorites = false) {
    previous.current = undefined
    filterSaved(onlyFavorites)
    if (slug) back()
    else window.scrollTo(0, 0)
  }
  const restart: LinkHandler = (e) => {
    if (internal(e)) home()
  }
  return (
    <div className="discovery">
      <a className="skip" href="#conteudo">
        Ir para o conteúdo
      </a>
      <header className="bar">
        <div className="wrap navrow">
          <a
            className="brand"
            href={directory}
            onClick={restart}
            aria-label="Caminos, página inicial"
          >
            <svg viewBox="0 0 45 42" width="43" height="40" fill="none" aria-hidden="true">
              <path
                d="M22.4 39C12 37 1 28 1.6 14.6c.1-2.3 1.4-3.1 3.5-2.6C15.6 14.7 24.9 23.3 22.4 39Z"
                fill="#ad98ff"
              />
              <path
                d="M22.4 39C33 37 43.8 28 43.3 14.6c-.1-2.3-1.5-3.1-3.6-2.6C29 14.7 20.5 23.7 22.4 39Z"
                fill="#7c5cfa"
              />
              <path
                d="M22.4 39C14 34.4 10.6 26.3 11.5 18.1c.2-1.6 1.4-2.1 2.8-1.1 5.2 3.9 8.9 11.8 8.1 22Z"
                fill="#8261f6"
              />
              <path
                d="M22.4 39c8.2-5 11.9-13.3 11-20.9-.2-1.7-1.3-2.1-2.8-1.1-5.5 4.4-9 11.8-8.2 22Z"
                fill="#5737d6"
              />
              <circle cx="22.4" cy="9.5" r="6.2" fill="#7c5cfa" />
            </svg>
            Caminos
          </a>
          <nav aria-label="Navegação principal">
            <a className={!slug && !favorites ? 'active' : ''} href={directory} onClick={restart}>
              Encontrar psicólogos
            </a>
            <button onClick={() => help(true)}>Como funciona</button>
          </nav>
          <div className="navend">
            <button
              aria-label="Favoritos"
              className="navfav"
              onClick={() => home(!favorites)}
              aria-pressed={favorites}
            >
              <Heart size={20} />
              <span className="favtitle">Favoritos</span>
              {saved.length > 0 && <span className="num">{saved.length}</span>}
            </button>
            <button
              className="btn accessbtn"
              type="button"
              onClick={(e) => login(e.currentTarget)}
              aria-expanded={!!access}
              aria-haspopup="dialog"
            >
              Acessar
              <ChevronDown size={17} />
            </button>
            <button
              className="mobhelp iconbtn"
              aria-label="Como funciona"
              onClick={() => help(true)}
            >
              <CircleHelp size={22} />
            </button>
          </div>
        </div>
      </header>
      <main id="conteudo" tabIndex={-1}>
        <DirectorySearch
          saved={saved}
          favorites={favorites}
          actions={actions}
          open={open}
          hidden={!!slug}
          all={() => filterSaved(false)}
        />
        {slug && (
          <ProfilePage key={slug} slug={slug} favorites={favorites} back={back} actions={actions} />
        )}
      </main>
      <footer>
        <div className="wrap between">
          <span>Caminos · Psicologia</span>
          <button onClick={() => help(true)}>Como funciona</button>
        </div>
      </footer>
      {access && (
        <Layer kind="access" anchor={access} title="Acessar" close={() => login(undefined)}>
          <div className="pickscroll">
            <a className="way" href="/portal/entrar">
              <UserRound />
              <span>
                <strong>Sou paciente</strong>
                <small>Consultas e pagamentos</small>
              </span>
            </a>
            <a className="way" href="/entrar">
              <Stethoscope />
              <span>
                <strong>Sou profissional</strong>
                <small>Agenda e gestão do consultório</small>
              </span>
            </a>
          </div>
        </Layer>
      )}
      {info && <Help close={() => help(false)} />}
      {contact && <RequestDialog profile={contact} close={() => setContact(undefined)} />}
    </div>
  )
}

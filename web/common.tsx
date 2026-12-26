import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type SubmitEvent,
  type ReactNode,
} from 'react'
import type { Appearance } from '../contracts.ts'
import { Leaf, X } from 'lucide-react'

export const localMail = document.documentElement.dataset.mail !== 'remote'
export function useLinkToken() {
  const [token] = useState(() => location.hash.slice(1))
  useEffect(() => {
    history.replaceState(null, '', location.pathname)
    const followReplacement = () => {
      if (location.hash) location.reload()
    }
    window.addEventListener('hashchange', followReplacement)
    return () => window.removeEventListener('hashchange', followReplacement)
  }, [])
  return token
}

export function chargeFragment() {
  return /^#simulacao-[a-f0-9-]{36}$/.test(location.hash) ? location.hash : ''
}
type Errors = Record<string, string[]>
class RequestError extends Error {
  fields: Errors = {}
  code?:string
  requestId?:string
}
// Mantido apenas em memória, separado entre painel e portal.
export const scopedPage = [
  '/painel/pacientes',
  '/painel/contatos',
  '/painel/agenda',
  '/painel/disponibilidade',
].includes(location.pathname)
export const selected = scopedPage
  ? new URLSearchParams(location.search).get('professional_id')
  : null
export const scopeSuffix = selected ? '?professional_id=' + encodeURIComponent(selected) : ''
if (/^\/(painel|portal)(\/|$)/.test(location.pathname))
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) location.reload()
  })
const contexts = new Map<string, string>()
async function request(
  path: string,
  body?: object,
  method = body ? 'POST' : 'GET',
  officeId?: string,
): Promise<Response> {
  if (/^(patients|appointments|availability|summary)(\/|$)/.test(path)) path += scopeSuffix
  if (/^google(\/|$)/.test(path)) path += '?professional_id=self'
  const area = path.startsWith('portal/') ? 'portal' : 'staff'
  const context = contexts.get(area)
  const response = await fetch('/api/' + path, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json', 'X-Psique': '1' } : {}),
      ...(context ? { 'X-Psique-Context': context } : {}),
      ...(area === 'portal' && officeId ? { 'X-Psique-Office': officeId } : {}),
    },
    body: JSON.stringify(body),
  })
  if (response.headers.get('X-Psique-Refresh') === '1') {
    location.replace(location.pathname)
    throw new Error('Sessão alterada.')
  }
  const active = response.headers.get('X-Psique-Context')
  if (response.ok && active) contexts.set(area, active)
  if (response.status === 401 && location.pathname.startsWith('/painel'))
    location.replace(
      location.pathname === '/painel/assinatura'
        ? '/entrar?destino=assinatura'
        : '/entrar?expirada',
    )
  if (
    response.status === 401 &&
    (path === 'portal/me' || path === 'portal/summary' || path === 'portal/sessions/page' || path === 'portal/statement/page' ||
      path === 'portal/profile' ||
      path === 'portal/password' ||
      path === 'portal/reminders' ||
      path === 'portal/export' ||
      path.startsWith('portal/appointments/') ||
      path.startsWith('portal/charges/'))
  )
    location.replace(
      location.pathname === '/portal/financeiro'
        ? '/portal/entrar?destino=financeiro' + chargeFragment()
        : location.pathname === '/portal/sessoes'
          ? '/portal/entrar?destino=sessoes'
          : '/portal/entrar?expirada',
    )
  if (!response.ok) {
    const data = await response.json()
    const error = new RequestError(data.message)
    error.fields = data.fields ?? {}
    error.code = typeof data.code==='string'?data.code:undefined
    error.requestId = typeof data.request_id==='string'?data.request_id:undefined
    throw error
  }
  return response
}
export async function api<T>(path: string, body?: object, method?: string, officeId?: string): Promise<T> {
  return (await request(path, body, method, officeId)).json()
}
export async function downloadExport(
  scope: 'office' | 'practice' | 'patient' | 'self',
  password: string,
  patient_id?: string,
  officeId?: string,
) {
  const response = await request(scope === 'self' ? 'portal/export' : 'export', {
    scope,
    password,
    patient_id,
    confirm: 'export-v1',
  }, 'POST', officeId)
  const name = 'psique-' + scope + '-v1.json'
  if (response.headers.get('content-disposition') !== 'attachment; filename="' + name + '"')
    throw new Error()
  const file = await response.blob()
  if (!file.size) throw new Error()
  const link = document.createElement('a')
  link.href = URL.createObjectURL(file)
  link.download = name
  try {
    link.click()
  } finally {
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
}
export function message(error: unknown) {
  return error instanceof RequestError ? error.message : 'Falha na conexão. Tente novamente.'
}
export function useData<T>(path: string | null, revision = 0, autoRefresh = false, officeId?: string) {
  const [data, setData] = useState<T>()
  const [error, setError] = useState('')
  useEffect(() => {
    setError('')
    setData(undefined)
    if (!path) return
    let live = true
    let pending = false
    async function reload() {
      if (pending || !path) return
      pending = true
      try {
        const result = await api<T>(path, undefined, 'GET', officeId)
        if (live) {
          setData(result)
          setError('')
        }
      } catch (e) {
        if (live) setError(message(e))
      } finally {
        pending = false
      }
    }
    void reload()
    const timer = autoRefresh
      ? setInterval(() => {
          if (!document.hidden) void reload()
        }, 60000)
      : undefined
    if (autoRefresh) window.addEventListener('focus', reload)
    return () => {
      live = false
      clearInterval(timer)
      window.removeEventListener('focus', reload)
    }
  }, [path, revision, autoRefresh, officeId])
  return { data, setData, error }
}

export function useForm<T>(
  path: string,
  success: (result: T, submitted: Record<string, FormDataEntryValue>) => void,
  method = 'POST',
  extra: object = {},
  errorMessage?: (error: RequestError) => string,
  officeId?: string,
) {
  const [errors, setErrors] = useState<Errors>({})
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const errorForm=useRef<HTMLFormElement|null>(null)
  // O foco depende do DOM já confirmado pelo React, não de um frame que pode
  // ocorrer antes da atualização de aria-invalid ou enquanto está desabilitado.
  useLayoutEffect(()=>{
    if(pending || !errorForm.current)return
    const form=errorForm.current
    errorForm.current=null
    if(form.isConnected)form.querySelector<HTMLElement>('[aria-invalid=true]:not(:disabled)')?.focus()
  },[errors,pending])
  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    const form = event.currentTarget
    errorForm.current=null
    const data = Object.fromEntries(new FormData(form))
    setPending(true)
    setErrors({})
    setError('')
    try {
      success(await api<T>(path, { ...data, ...extra }, method, officeId), data)
    } catch (e) {
      setError(e instanceof RequestError && errorMessage ? errorMessage(e) : message(e))
      if (e instanceof RequestError) {
        errorForm.current=form
        setErrors(e.fields)
      }
    } finally {
      setPending(false)
    }
  }
  function field(
    name: string,
    label: string,
    options: {
      type?: string
      placeholder?: string
      autoComplete?: string
      autoFocus?: boolean
      choices?: ReactNode
      required?: boolean
      min?: string
      max?: string
      maxLength?: number
      readOnly?: boolean
      defaultValue?: string | number
      value?: string
      onChange?: (event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => void
      inputMode?: 'decimal' | 'numeric'
    } = {},
  ) {
    const { choices, ...attrs } = options
    const issue = errors[name]?.[0]
    const props = {
      name,
      id: name,
      required: true,
      'aria-invalid': !!issue,
      'aria-describedby': issue ? name + '-error' : undefined,
    }
    return (
      <div className="field">
        <label htmlFor={name}>{label}</label>
        {choices ? (
          <select {...props} {...attrs}>
            {choices}
          </select>
        ) : (
          <input {...props} {...attrs} />
        )}
        {issue && (
          <small id={name + '-error'} className="error">
            {issue}
          </small>
        )}
      </div>
    )
  }
  function clearFieldError(name: string) {
    if (!errors[name]) return
    const remaining = { ...errors }
    delete remaining[name]
    setErrors(remaining)
    if (!Object.keys(remaining).length) setError('')
  }
  return { submit, field, pending, error, errors, clearFieldError }
}

export function Brand({
  subtitle,
  appearance,
  preview,
}: {
  subtitle?: string
  appearance?: Appearance | null
  preview?: boolean
}) {
  const content = (
    <>
      {appearance?.logo ? (
        <img
          className="officeLogo"
          width="36"
          height="36"
          alt=""
          src={'data:image/webp;base64,' + appearance.logo}
        />
      ) : (
        <span className="logo">
          <Leaf size={18} />
        </span>
      )}
      <span>
        {appearance?.title || 'Psique'}
        {subtitle && <small>{subtitle}</small>}
      </span>
    </>
  )
  return preview ? (
    <div className="brand">{content}</div>
  ) : (
    <a href="/" className="brand">
      {content}
    </a>
  )
}
export function Load({ error }: { error: string }) {
  return error ? (
    <div role="alert" className="error">
      {error} <button onClick={() => location.reload()}>Recarregar</button>
    </div>
  ) : (
    <p role="status">Carregando…</p>
  )
}
export function Feedback({ error }: { error: string }) {
  return error ? (
    <p className="error" role="alert">
      {error}
    </p>
  ) : null
}

export function initials(name: string) {
  const parts = name.split(/\s+/)
  return (parts[0][0] + (parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : '')).toUpperCase()
}

export function Modal({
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

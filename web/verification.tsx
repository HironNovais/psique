import { useState } from 'react'
import { api, useData, useForm, Load, Feedback, message } from './common.tsx'
import { useToast } from './toast.tsx'
const source = 'https://cadastro.cfp.org.br/pesquisa-cn.html'
const labels: Record<string, string> = {
  not_sent: 'Não enviada',
  pending: 'Pendente',
  decided: 'Analisada',
  review_required: 'Nova revisão necessária',
  active: 'Registro ativo',
  inactive: 'Registro inativo',
  divergent: 'Dados divergentes',
  confirmed: 'Identidade conferida',
  unchecked: 'Não consultada',
  available: 'Disponível',
  unavailable: 'Indisponível temporariamente',
  matched: 'Registro e identidade conferidos',
  registry_mismatch: 'Divergência de registro',
  identity_mismatch: 'Divergência de identidade',
  identity_pending: 'Identidade pendente',
  source_unavailable: 'Fonte temporariamente indisponível',
  review_requested: 'Revisão necessária',
}
type Status = {
  version: number
  identity_revision: number
  membership_revision: number
  state: string
  registry: string
  identity: string
  source_state: string
  reason: string | null
  email_confirmed: boolean
  can_admit: boolean
  registry_conflict: boolean
  requested_at: string | null
  reviewed_at: string | null
  crp: string | null
}
type Review = Status & {
  professional_id: string
  organization_id: string
  legal_name: string
  display_name: string
  active: boolean
}
const snap = (d: Status) => ({
  version: d.version,
  identity_revision: d.identity_revision,
  membership_revision: d.membership_revision,
})
const at = (value: string | null) => (value ? new Date(value).toLocaleString('pt-BR') : '—')
function Info({ data: d }: { data: Status }) {
  return (
    <>
      <dl className="verificationInfo">
        <dt>E-mail</dt>
        <dd>{d.email_confirmed ? 'Confirmado' : 'Pendente'}</dd>
        <dt>Registro profissional</dt>
        <dd>{labels[d.registry]}</dd>
        <dt>Identidade</dt>
        <dd>{labels[d.identity]}</dd>
        <dt>Fonte oficial</dt>
        <dd>{labels[d.source_state]}</dd>
        <dt>Solicitada em</dt>
        <dd>{at(d.requested_at)}</dd>
        <dt>Última revisão</dt>
        <dd>
          {at(d.reviewed_at)}
          {d.reviewed_at ? ' · Super Admin' : ''}
        </dd>
      </dl>
      {d.reason && <p>{labels[d.reason] ?? d.reason}</p>}
      {d.registry_conflict && (
        <p className="notice">Registro em conflito com outro cadastro. Procure a administração.</p>
      )}
    </>
  )
}
export function Verification() {
  const [rev, refresh] = useState(0),
    feed = useData<Status>('profile/verification', rev, true),
    notify = useToast(),
    d = feed.data
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  async function submit() {
    if (!d || busy) return
    setBusy(true)
    setError('')
    try {
      await api('profile/verification', snap(d))
      notify('Revisão solicitada.')
      refresh((r) => r + 1)
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="card personalProfile">
      <h2>Verificação profissional</h2>
      <p>
        Registro e identidade são conferidos separadamente pela administração. O cadastro público do
        CFP não comprova sozinho a identidade.
      </p>
      {!d ? (
        <Load error={feed.error} />
      ) : (
        <>
          <p className="notice">
            {d.can_admit
              ? 'Registro e identidade conferidos.'
              : labels[d.state] + ' · Novas admissões e consultas aguardam regularização.'}
          </p>
          <Info data={d} />
          <p>
            Confira seu registro no{' '}
            <a href={source} target="_blank" rel="noreferrer">
              Cadastro Nacional do CFP
            </a>
            . Não envie documentos ou dados pessoais por este formulário. A administração orientará
            a conferência de identidade.
          </p>
          <Feedback error={error} />
          <button
            className="primary"
            type="button"
            disabled={
              busy || d.state === 'pending' || !d.email_confirmed || !d.crp || d.registry_conflict
            }
            onClick={submit}
          >
            {busy
              ? 'Enviando…'
              : d.state === 'pending'
                ? 'Em análise'
                : d.state === 'not_sent'
                  ? 'Solicitar verificação'
                  : 'Solicitar nova revisão'}
          </button>
        </>
      )}
    </section>
  )
}
function Decision({ d, refresh }: { d: Review; refresh: () => void }) {
  const notify = useToast(),
    f = useForm(
      'admin/professional-verifications/' + d.professional_id + '/review',
      () => {
        notify('Revisão registrada.')
        refresh()
      },
      'POST',
      snap(d),
    )
  return (
    <section className="card personalProfile">
      <h3>{d.legal_name}</h3>
      <p>
        {d.display_name} · CRP {d.crp} · {labels[d.state]}
      </p>
      <Info data={d} />
      <p>
        <a href={source} target="_blank" rel="noreferrer">
          Consultar CPF/CRP/nome no cadastro oficial do CFP
        </a>
        . Confira região, nome civil, inscrição e situação. A conferência de identidade usa o
        procedimento seguro autorizado; não copie páginas ou documentos. Se a fonte estiver
        indisponível, mantenha resultados válidos anteriores.
      </p>
      {d.version > 0 && d.active && d.state !== 'review_required' && (
        <form noValidate onSubmit={f.submit}>
          {f.field('source_state', 'Situação da fonte', {
            choices: (
              <>
                <option value="available">Consulta disponível</option>
                <option value="unavailable">Indisponível temporariamente</option>
              </>
            ),
            defaultValue: 'available',
          })}
          {f.field('registry', 'Resultado do registro', {
            choices: (
              <>
                <option value="pending">Pendente</option>
                <option value="active">Ativo e compatível</option>
                <option value="inactive">Inativo</option>
                <option value="divergent">Divergente</option>
              </>
            ),
            defaultValue: d.registry,
          })}
          {f.field('identity', 'Resultado da identidade', {
            choices: (
              <>
                <option value="pending">Pendente</option>
                <option value="confirmed">Conferida pelo canal autorizado</option>
                <option value="divergent">Divergente</option>
              </>
            ),
            defaultValue: d.identity,
          })}
          {f.field('password', 'Senha atual', {
            type: 'password',
            autoComplete: 'current-password',
          })}
          {f.field('factor', 'Código de dois fatores (se ativado)', {
            required: false,
            autoComplete: 'one-time-code',
          })}
          <Feedback error={f.error} />
          <button className="primary" disabled={f.pending}>
            Registrar decisão
          </button>
        </form>
      )}
    </section>
  )
}
type Report = {
  id: string
  display_name: string
  crp: string | null
  category: string
  detail: string
  source: string
  created_at: string
  handled_at: string | null
}
const reportLabels: Record<string, string> = {
  registry: 'Registro profissional',
  identity: 'Identidade',
  presentation: 'Apresentação indevida',
  other: 'Outro',
}
function Reports() {
  const [rev, refresh] = useState(0),
    feed = useData<Report[]>('admin/professional-reports?state=pending', rev),
    [error, setError] = useState(''),
    [pending, setPending] = useState('')
  async function handled(id: string) {
    setPending(id)
    setError('')
    try {
      await api('admin/professional-reports/' + id + '/handle', {})
      refresh((r) => r + 1)
    } catch (e) {
      setError(message(e))
    } finally {
      setPending('')
    }
  }
  return (
    <section className="card personalProfile">
      <h2>Denúncias de perfil</h2>
      <p>Analise o relato. Uma denúncia não suspende automaticamente o profissional.</p>
      <Feedback error={error} />
      {!feed.data ? (
        <Load error={feed.error} />
      ) : !feed.data.length ? (
        <p>Nenhum relato pendente.</p>
      ) : (
        feed.data.map((r) => (
          <div className="notice" key={r.id}>
            <strong>
              {r.display_name}
              {r.crp ? ' · ' + r.crp : ''}
            </strong>
            <p>
              {reportLabels[r.category]} · {at(r.created_at)}
            </p>
            {r.detail && <p>{r.detail}</p>}
            <button className="secondary" disabled={!!pending} onClick={() => void handled(r.id)}>
              Marcar analisada
            </button>
          </div>
        ))
      )}
    </section>
  )
}
export function ProfessionalReviews() {
  const [filter, setFilter] = useState('pending'),
    [page, setPage] = useState(0),
    [rev, refresh] = useState(0),
    feed = useData<Review[]>(
      'admin/professional-verifications?state=' + filter + '&page=' + page,
      rev,
    ),
    reload = () => refresh((r) => r + 1)
  return (
    <div className="profileCards">
      <section className="card personalProfile">
        <h2>Revisão de registro e identidade</h2>
        <p>
          Confira o registro separadamente da identidade. Não há validação automática pelo conselho.
        </p>
        <div className="field">
          <label htmlFor="verification-state">Situação da revisão</label>
          <select
            id="verification-state"
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value)
              setPage(0)
            }}
          >
            {['pending', 'review_required', 'not_sent', 'decided', 'unavailable', 'all'].map(
              (s) => (
                <option key={s} value={s}>
                  {labels[s] ?? 'Todos'}
                </option>
              ),
            )}
          </select>
        </div>
        {!feed.data ? (
          <Load error={feed.error} />
        ) : !feed.data.length ? (
          <p>Nenhum perfil nesta situação.</p>
        ) : (
          feed.data.map((d) => (
            <Decision key={d.professional_id + ':' + d.version} d={d} refresh={reload} />
          ))
        )}
        <button
          type="button"
          className="secondary"
          disabled={page === 0}
          onClick={() => setPage((p) => p - 1)}
        >
          Anterior
        </button>
        <button
          type="button"
          className="secondary"
          disabled={(feed.data?.length ?? 0) < 40}
          onClick={() => setPage((p) => p + 1)}
        >
          Próxima
        </button>
      </section>
      <Reports />
    </div>
  )
}
export function ReportProfile({ office, portalOffice, professionalId }: {
  office?: string
  portalOffice?: string
  professionalId?: string
}) {
  const [open, setOpen] = useState(false),
    [done, complete] = useState(false),
    f = useForm(
      office ? 'professional-reports' : 'portal/professional-reports',
      () => complete(true),
      'POST',
      office ? { psychologist_id: office } : { professional_id: professionalId },
      undefined,
      portalOffice,
    )
  return (
    <div className="reportProfile">
      <button
        type="button"
        className="reportLink"
        onClick={() => {
          setOpen(!open)
          complete(false)
        }}
      >
        {open ? 'Fechar denúncia' : 'Denunciar perfil'}
      </button>
      {open &&
        (done ? (
          <p role="status">Relato recebido para análise independente.</p>
        ) : (
          <form noValidate onSubmit={f.submit}>
            {f.field('category', 'Motivo', {
              choices: Object.entries(reportLabels).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              )),
            })}
            {f.field('detail', 'Relato mínimo (opcional)', { maxLength: 200, required: false })}
            <small>
              Não inclua informações clínicas, CPF, documentos ou dados de terceiros. Este canal não
              é para urgências.
            </small>
            <Feedback error={f.error} />
            <button className="primary" disabled={f.pending}>
              Enviar relato
            </button>
          </form>
        ))}
    </div>
  )
}

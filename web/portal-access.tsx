import { useEffect, useState } from 'react'
import { useToast } from './toast.tsx'
import { MailCheck, LockKeyhole } from 'lucide-react'
import type { Professional, LinkDetails } from '../contracts.ts'
import {
  useLinkToken,
  api,
  chargeFragment,
  Brand,
  Feedback,
  Load,
  message,
  useData,
  useForm,
  localMail,
} from './common.tsx'

function RecoverySent() {
  return (
    <p role="status">
      {localMail
        ? 'Se houver acesso ativo, o link ficará na caixa local privada. Nenhum e-mail real será enviado.'
        : 'Se houver acesso ativo, confira seu e-mail para redefinir a senha.'}
    </p>
  )
}

// Só esta jornada antiga consulta o diretório de consultórios. A lista é pública
// e não revela quais estabelecimentos atendem o dono de um endereço de e-mail.
function LegacyAccess({ recover }: { recover: boolean }) {
  const [done, setDone] = useState(false)
  const [mismatch, setMismatch] = useState(false)
  const offices = useData<Professional[]>('portal/professionals')
  const form = useForm(recover ? 'portal/password/request' : 'portal/import', () => setDone(true))
  return (
    <>
      <div>
        <h1>{recover ? 'Recuperar senha antiga' : 'Integrar acesso antigo'}</h1>
        {!done && (
          <p>
            {recover
              ? 'Escolha o consultório em que usava essa senha.'
              : 'Se você usava uma senha por consultório, confirme seu acesso a cada um. Só os consultórios que você confirmar aparecerão juntos.'}
          </p>
        )}
      </div>
      {done ? (
        recover ? (
          <RecoverySent />
        ) : (
          <>
            <p role="status">
              Acesso integrado. Entre com sua senha pessoal ou integre outro consultório usando a
              mesma senha pessoal.
            </p>
            <a href="/portal/entrar?antigo">Integrar outro consultório</a>
          </>
        )
      ) : !offices.data ? (
        <Load error={offices.error} />
      ) : (
        <form
          noValidate
          onSubmit={(event) => {
            if (!recover) {
              const input = event.currentTarget.querySelector<HTMLInputElement>('#confirm-personal')
              const password = new FormData(event.currentTarget).get('password')
              if (!input || input.value !== password) {
                event.preventDefault()
                setMismatch(true)
                input?.focus()
                return
              }
            }
            setMismatch(false)
            void form.submit(event)
          }}
        >
          {form.field('psychologist_id', 'Consultório', {
            choices: (
              <>
                <option value="">Selecione o consultório</option>
                {offices.data.map((o) => (
                  <option key={o.psychologist_id} value={o.psychologist_id}>
                    {o.name}
                    {o.crp && ' · CRP ' + o.crp}
                  </option>
                ))}
              </>
            ),
          })}
          {form.field('email', 'E-mail de acesso', { type: 'email', autoComplete: 'username' })}
          {!recover && (
            <>
              {form.field('old_password', 'Senha antiga do consultório', {
                type: 'password',
                autoComplete: 'current-password',
              })}
              <p>
                Já tem uma conta pessoal? Use a mesma senha em todas as integrações. Se ainda não
                tem, crie uma senha com pelo menos 12 caracteres.
              </p>
              {form.field('password', 'Senha da conta pessoal', {
                type: 'password',
                autoComplete: 'new-password',
              })}
              <div className="field">
                <label htmlFor="confirm-personal">Confirmar senha pessoal</label>
                <input
                  id="confirm-personal"
                  type="password"
                  autoComplete="new-password"
                  required
                  aria-invalid={mismatch}
                  aria-describedby={mismatch ? 'confirm-personal-error' : undefined}
                  onChange={() => setMismatch(false)}
                />
                {mismatch && (
                  <small id="confirm-personal-error" className="error">
                    As senhas precisam ser iguais.
                  </small>
                )}
              </div>
            </>
          )}
          <Feedback error={form.error} />
          <button className="primary" disabled={form.pending}>
            {form.pending ? 'Aguarde…' : recover ? 'Solicitar link' : 'Confirmar integração'}
          </button>
        </form>
      )}
      {!done && !recover && <a href="/portal/recuperar?antigo">Esqueci a senha antiga</a>}
      <a href="/portal/entrar">Voltar ao login</a>
    </>
  )
}

export function PortalLogin({ recover = false }: { recover?: boolean }) {
  const [done, setDone] = useState(false)
  const form = useForm(recover ? 'portal/password/request' : 'portal/login', () => {
    if (recover) return setDone(true)
    // Outra aba pode ainda exibir dados do login anterior deste navegador.
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel('psique-portal')
      channel.postMessage('login')
      channel.close()
    }
    location.replace(
      chargeFragment() || location.search === '?destino=financeiro'
        ? '/portal/financeiro' + chargeFragment()
        : location.search === '?destino=sessoes'
          ? '/portal/sessoes'
          : '/portal',
    )
  })
  return (
    <main className="center public">
      <div className="card login">
        <Brand subtitle="Área do Paciente" />
        {new URLSearchParams(location.search).has('antigo') ? (
          <LegacyAccess recover={recover} />
        ) : (
          <>
            <div>
              <h1>{recover ? 'Recuperar senha' : 'Portal do Paciente'}</h1>
              {!done && (
                <p>
                  {recover
                    ? 'Informe o e-mail da sua conta pessoal para receber o link de recuperação.'
                    : 'Entre para acompanhar suas sessões e cobranças de todos os consultórios.'}
                </p>
              )}
            </div>
            {(location.search === '?expirada' || location.search.startsWith('?destino=')) && (
              <p role="status" className="notice">
                <LockKeyhole />
                {location.search === '?expirada'
                  ? 'Sessão encerrada. Entre novamente.'
                  : 'Entre para continuar.'}
              </p>
            )}
            {done ? (
              <RecoverySent />
            ) : (
              <form noValidate onSubmit={form.submit}>
                {form.field('email', 'E-mail de acesso', {
                  type: 'email',
                  autoComplete: 'username',
                })}
                {!recover &&
                  form.field('password', 'Senha', {
                    type: 'password',
                    autoComplete: 'current-password',
                  })}
                <Feedback error={form.error} />
                <button className="primary" disabled={form.pending}>
                  {form.pending ? 'Aguarde…' : recover ? 'Solicitar link' : 'Entrar'}
                </button>
              </form>
            )}
            {recover ? (
              <a href="/portal/entrar">Voltar ao login</a>
            ) : (
              <>
                <a href="/portal/recuperar">Esqueci minha senha</a>
                <a href="/portal/entrar?antigo">Integrar acesso antigo</a>
                <small>Primeiro acesso? Abra o convite enviado pelo consultório.</small>
              </>
            )}
          </>
        )}
        <a href="/">Voltar ao início</a>
      </div>
    </main>
  )
}

export function PortalLink({ reset = false }: { reset?: boolean }) {
  const notify = useToast()
  const token = useLinkToken()
  const [details, setDetails] = useState<LinkDetails>()
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const [currentPassword, setCurrentPassword] = useState('')
  const endpoint = reset ? 'portal/password/reset' : 'portal/activate'
  const existing = !reset && details?.has_account
  const legacyReset = reset && !!details?.office_name
  useEffect(() => {
    if (!/^[0-9a-f]{64}$/.test(token)) {
      setError('Link incompleto. Solicite outro link.')
      return
    }
    api<LinkDetails>(endpoint + '/check', { token })
      .then(setDetails)
      .catch((e) => setError(message(e)))
  }, [endpoint, token])
  const form = useForm(
    endpoint,
    () => {
      setCurrentPassword('')
      setDone(true)
      notify(reset ? 'Senha alterada.' : existing ? 'Convite aceito.' : 'Conta ativada.')
    },
    'POST',
    existing ? { token, confirmation: currentPassword } : { token },
  )
  return (
    <main className="center public">
      <div className="login card activation">
        <div>
          <span className="icon">
            <MailCheck size={24} />
          </span>
          <span className="eyebrow">{reset ? 'Recuperação de senha' : 'Convite do Psique'}</span>
          <h1>
            {done
              ? existing
                ? 'Consultório adicionado'
                : legacyReset
                  ? 'Senha antiga redefinida'
                  : 'Entre com a nova senha'
              : reset
                ? 'Redefina sua senha'
                : existing
                  ? 'Confirme o convite'
                  : 'Crie sua senha de acesso'}
          </h1>
          {details && !done && !reset && (
            <p>
              <strong>{details.office_name}</strong> convidou você para acompanhar seus atendimentos
              com <strong>{details.professional}</strong>.{' '}
              {existing
                ? 'Ao aceitar, as sessões e cobranças deste consultório aparecerão na sua conta pessoal.'
                : 'A mesma conta poderá ser usada em outros consultórios que convidarem você.'}
            </p>
          )}
          {legacyReset && (
            <p>
              Esta senha dá acesso à ficha em <strong>{details?.office_name}</strong>. Use-a para
              integrar esse consultório à sua conta pessoal.
            </p>
          )}
          {done && existing && (
            <p>Entre novamente para ver seus atendimentos em {details?.office_name}.</p>
          )}
        </div>
        {done ? (
          <a
            className="button primary"
            href={legacyReset ? '/portal/entrar?antigo' : '/portal/entrar'}
          >
            {legacyReset ? 'Integrar acesso antigo' : 'Entrar no portal'}
          </a>
        ) : !details ? (
          <>
            {error ? <Feedback error={error} /> : <Load error="" />}
            {error && <a href="/portal/entrar">Voltar ao login</a>}
          </>
        ) : (
          <>
            <form noValidate onSubmit={form.submit}>
              <div>
                <label htmlFor="access-email">Seu e-mail</label>
                <input
                  id="access-email"
                  type="email"
                  value={details.email}
                  readOnly
                  autoComplete="username"
                />
              </div>
              {existing ? (
                form.field('password', 'Senha da sua conta', {
                  type: 'password',
                  autoComplete: 'current-password',
                  value: currentPassword,
                  onChange: (e) => setCurrentPassword(e.target.value),
                  readOnly: form.pending,
                })
              ) : (
                <>
                  {form.field('password', 'Nova senha', {
                    type: 'password',
                    autoComplete: 'new-password',
                    placeholder: 'Mínimo de 12 caracteres',
                  })}
                  {form.field('confirmation', 'Confirmar senha', {
                    type: 'password',
                    autoComplete: 'new-password',
                  })}
                </>
              )}
              <Feedback error={form.error} />
              <button className="primary" disabled={form.pending}>
                {form.pending
                  ? 'Aguarde…'
                  : reset
                    ? 'Salvar nova senha'
                    : existing
                      ? 'Aceitar convite'
                      : 'Ativar minha conta'}
              </button>
            </form>
            {existing && (
              <a href="/portal/recuperar" target="_blank" rel="noreferrer">
                Esqueci minha senha
              </a>
            )}
            {!reset && <a href="/portal/entrar">Voltar sem aceitar</a>}
          </>
        )}
      </div>
    </main>
  )
}

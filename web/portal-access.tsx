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

export function PortalLogin({ recover = false }: { recover?: boolean }) {
  const [done, setDone] = useState(false)
  const directory = useData<Professional[]>('portal/professionals')
  const form = useForm(recover ? 'portal/password/request' : 'portal/login', () => {
    if (recover) setDone(true)
    else
      location.replace(
        chargeFragment() || location.search === '?destino=financeiro'
          ? '/portal/financeiro' + chargeFragment()
          : location.search === '?destino=sessoes'
            ? '/portal/sessoes'
            : '/portal',
      )
  })
  const query = new URLSearchParams(location.search)
  const switching = !recover && query.has('trocar')
  const chosen = switching ? '' : query.get('consultorio')
  return (
    <main className="center public">
      <div className="card login">
        <Brand subtitle="Área do Paciente" />
        <div>
          <h1>{recover ? 'Recuperar senha' : switching ? 'Trocar consultório' : 'Portal do Paciente'}</h1>
          {!done && (
            <p>
              {recover
                ? 'Escolha o consultório em que deseja redefinir sua senha.'
                : 'Escolha o consultório que deseja acessar. Use a senha que você definiu ao aceitar o convite desse consultório.'}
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
          <p role="status">
            {localMail
              ? 'Se houver acesso ativo neste consultório, o link ficará na caixa local privada. Nenhum e-mail real será enviado.'
              : 'Se houver acesso ativo neste consultório, confira seu e-mail para redefinir a senha.'}
          </p>
        ) : !directory.data ? (
          <Load error={directory.error} />
        ) : !directory.data.length ? (
          <p>Nenhum consultório disponível.</p>
        ) : (
          <form noValidate onSubmit={form.submit}>
            {form.field('psychologist_id', 'Consultório', {
              defaultValue: chosen ?? '',
              choices: (
                <>
                  <option value="">Escolha um consultório</option>
                  {directory.data.map((person) => (
                    <option key={person.psychologist_id} value={person.psychologist_id}>
                      {person.name}
                      {person.crp && ' · CRP ' + person.crp}
                    </option>
                  ))}
                </>
              ),
            })}
            {form.field('email', 'E-mail de acesso', { type: 'email', autoComplete: 'username' })}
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
          <a href="/portal/recuperar">Esqueci minha senha</a>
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
  const endpoint = reset ? 'portal/password/reset' : 'portal/activate'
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
      setDone(true)
      notify(reset ? 'Senha alterada.' : 'Conta ativada.')
    },
    'POST',
    { token },
  )
  return (
    <main className="center public">
      <div className="login card activation">
        <div>
          <span className="icon">
            <MailCheck size={24} />
          </span>
          <span className="eyebrow">
            {reset ? 'Recuperação de senha' : details ? 'Convite confirmado' : 'Convite do Psique'}
          </span>
          <h1>
            {done
              ? 'Entre com a nova senha'
              : reset
                ? 'Redefina sua senha'
                : 'Crie sua senha de acesso'}
          </h1>
          {details && !done && (
            <p>
              Seu cadastro no Psique está vinculado a <strong>{details.professional}</strong>.
              Defina sua senha para acessar suas sessões.
            </p>
          )}
        </div>
        {done && details ? (
          <a
            className="button primary"
            href={'/portal/entrar?consultorio=' + details.psychologist_id}
          >
            Entrar no portal
          </a>
        ) : !details ? (
          <>
            {error ? <Feedback error={error} /> : <Load error="" />}
            {error && <a href="/portal/entrar">Voltar ao login</a>}
          </>
        ) : (
          <form noValidate onSubmit={form.submit}>
            <div>
              <label htmlFor="access-email">Seu e-mail</label>
              <input id="access-email" type="email" value={details.email} readOnly />
            </div>
            {form.field('password', 'Nova senha', {
              type: 'password',
              autoComplete: 'new-password',
              placeholder: 'Mínimo de 12 caracteres',
            })}
            {form.field('confirmation', 'Confirmar senha', {
              type: 'password',
              autoComplete: 'new-password',
            })}
            <Feedback error={form.error} />
            <button className="primary" disabled={form.pending}>
              {form.pending ? 'Aguarde…' : reset ? 'Salvar nova senha' : 'Ativar minha conta'}
            </button>
          </form>
        )}
        <p>
          O cadastro do paciente é feito pelo consultório. Para receber um novo convite, fale com o
          consultório.
        </p>
      </div>
    </main>
  )
}

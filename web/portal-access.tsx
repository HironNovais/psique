import { useEffect, useState } from 'react'
import { MailCheck, LockKeyhole } from 'lucide-react'
import type { Professional, LinkDetails } from '../contracts.ts'
import { api, chargeFragment, Brand, Feedback, Load, message, useData, useForm } from './common.tsx'

export function PortalLogin({ recover = false }: { recover?: boolean }) {
  const [done, setDone] = useState(false)
  const directory = useData<Professional[]>('portal/professionals')
  const form = useForm(recover ? 'portal/password/request' : 'portal/login', () => {
    if (recover) setDone(true)
    else location.replace(chargeFragment() ? '/portal/financeiro' + chargeFragment() : '/portal')
  })
  const chosen = new URLSearchParams(location.search).get('consultorio')
  return (
    <main className="center public">
      <div className="card login">
        <Brand subtitle="Área do Paciente" />
        <div>
          <h1>{recover ? 'Recuperar senha' : 'Portal do Paciente'}</h1>
          <p>Selecione o profissional que fez seu cadastro.</p>
        </div>
        {location.search === '?expirada' && (
          <p role="status" className="notice">
            <LockKeyhole />
            Sessão encerrada. Entre novamente.
          </p>
        )}
        {done ? (
          <p role="status">
            Se houver acesso ativo neste consultório, o link ficará na caixa local privada. Nenhum
            e-mail real será enviado.
          </p>
        ) : !directory.data ? (
          <Load error={directory.error} />
        ) : !directory.data.length ? (
          <p>Nenhum consultório disponível.</p>
        ) : (
          <form noValidate onSubmit={form.submit}>
            {form.field('psychologist_id', 'Psicólogo', {
              defaultValue: chosen ?? '',
              choices: (
                <>
                  <option value="">Escolha um profissional</option>
                  {directory.data.map((person) => (
                    <option key={person.psychologist_id} value={person.psychologist_id}>
                      {person.name} · CRP {person.crp}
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
  const [token] = useState(() => location.hash.slice(1))
  const [details, setDetails] = useState<LinkDetails>()
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const endpoint = reset ? 'portal/password/reset' : 'portal/activate'
  useEffect(() => {
    const followReplacement = () => {
      if (location.hash) location.reload()
    }
    window.addEventListener('hashchange', followReplacement)
    return () => window.removeEventListener('hashchange', followReplacement)
  }, [])
  useEffect(() => {
    history.replaceState(null, '', location.pathname)
    if (!/^[0-9a-f]{64}$/.test(token)) {
      setError('Link incompleto. Solicite outro link.')
      return
    }
    api<LinkDetails>(endpoint + '/check', { token })
      .then(setDetails)
      .catch((e) => setError(message(e)))
  }, [endpoint, token])
  const form = useForm(endpoint, () => setDone(true), 'POST', { token })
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
          <h1>{reset ? 'Redefina sua senha' : 'Crie sua senha de acesso'}</h1>
          {details && !done && (
            <p>
              Seu cadastro no Psique está vinculado a <strong>{details.professional}</strong>.
              Defina sua senha para acessar suas sessões.
            </p>
          )}
        </div>
        {done && details ? (
          <>
            <p role="status">
              {reset ? 'Senha alterada.' : 'Conta ativada.'} Entre com a nova senha.
            </p>
            <a
              className="button primary"
              href={'/portal/entrar?consultorio=' + details.psychologist_id}
            >
              Entrar no portal
            </a>
          </>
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
          O cadastro no Psique é feito exclusivamente pelo seu psicólogo. Para receber um novo
          convite, fale com o consultório.
        </p>
      </div>
    </main>
  )
}

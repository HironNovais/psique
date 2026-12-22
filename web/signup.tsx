import { usePages } from './paging.ts'
import type { Page } from '../contracts.ts'
import { useToast } from './toast.tsx'
import { useEffect, useState } from 'react'
import { ShieldCheck, ArrowRight, MailCheck } from 'lucide-react'
import type { SignupCheck, SignupInfo, SignupReview, Trial } from '../contracts.ts'
import {
  api,
  Brand,
  Feedback,
  Load,
  Modal,
  message,
  useData,
  useForm,
  useLinkToken,
  localMail,
} from './common.tsx'

export function Signup() {
  const { data, error } = useData<SignupInfo>('signup')
  const [sent, setSent] = useState(0)
  const [email, setEmail] = useState('')
  const [remaining, count] = useState(0)
  const form = useForm('signup/request', (_, values) => {
    setEmail(String(values.email))
    count(data!.cooldown)
    setSent(Date.now())
  })
  useEffect(() => {
    if (!sent || !data) return
    const interval = setInterval(() => {
      const n = Math.max(0, data.cooldown - Math.floor((Date.now() - sent) / 1000))
      count(n)
      if (!n) clearInterval(interval)
    }, 1000)
    return () => clearInterval(interval)
  }, [sent, data])
  return (
    <main className="center public">
      <section className="card signupCard">
        <Brand />
        {!data ? (
          <Load error={error} />
        ) : (
          <>
            <div>
              <h1>{sent ? 'Confira seu e-mail' : 'Crie seu consultório'}</h1>
              {sent ? (
                <p role="status">
                  {localMail ? (
                    <>
                      Confira a caixa local de mensagens para {email}. Nenhum e-mail real será
                      enviado.
                    </>
                  ) : (
                    <>Procure a confirmação em {email}.</>
                  )}{' '}
                  Use o último link recebido.
                </p>
              ) : (
                <p>
                  Comece com {data.days} dias grátis, sem cartão. Você define a senha depois de
                  confirmar seu e-mail.
                </p>
              )}
            </div>
            <form noValidate onSubmit={form.submit}>
              {sent ? (
                <>
                  <input type="hidden" name="email" value={email} />
                  <p>
                    O link vale por {data.hours} h. Um novo envio substitui o link anterior. Há um
                    limite de cinco envios em 24 horas.
                  </p>
                </>
              ) : (
                form.field('email', 'E-mail profissional', { type: 'email', autoComplete: 'email' })
              )}
              <Feedback error={form.error} />
              <button className="primary" disabled={!!remaining || form.pending}>
                {form.pending
                  ? 'Aguarde…'
                  : sent
                    ? remaining
                      ? 'Reenviar em ' + remaining + ' s'
                      : 'Reenviar link'
                    : 'Receber link de confirmação'}
                <ArrowRight />
              </button>
              {sent ? (
                <button
                  type="button"
                  disabled={form.pending}
                  onClick={() => {
                    setSent(0)
                    count(0)
                  }}
                >
                  Usar outro e-mail
                </button>
              ) : (
                <p className="notice">
                  <MailCheck />
                  {localMail
                    ? 'A confirmação ficará na caixa local de mensagens.'
                    : 'Confirme o endereço pelo link no e-mail.'}{' '}
                  Já faz parte de uma equipe? Use o convite do titular.
                </p>
              )}
            </form>
          </>
        )}
        <a href="/entrar">Já tenho conta profissional</a>
        <a href="/portal/entrar">Sou paciente</a>
      </section>
    </main>
  )
}

export function ActivateSignup() {
  const notify = useToast()
  const token = useLinkToken()
  const [info, show] = useState<SignupCheck>()
  const [error, fail] = useState('')
  const [activity, select] = useState('')
  const [done, finish] = useState<'activated' | 'review'>()
  useEffect(() => {
    api<SignupCheck>('signup/check', { token })
      .then(show)
      .catch((e) => fail(message(e)))
  }, [token])
  const form = useForm<{ result: 'activated' | 'review' }>(
    'signup/activate',
    (response) => {
      finish(response.result)
      if (response.result === 'activated') notify('Consultório criado')
    },
    'POST',
    { token, days: info?.days },
  )
  return (
    <main className="center public">
      <section className="card signupCard">
        <Brand />
        {done ? (
          <>
            <div role="status">
              <h1>{done === 'activated' ? 'Acesse seu consultório' : 'Cadastro em revisão'}</h1>
              <p>
                {done === 'activated'
                  ? 'Entre com seu e-mail e a senha que acabou de criar.'
                  : 'Não foi possível ativar automaticamente. A equipe administrativa poderá revisar sua solicitação. As contas existentes foram preservadas.'}
              </p>
            </div>
            <a className="button primary" href="/entrar">
              Entrar na área profissional
            </a>
          </>
        ) : !info ? (
          <>
            <Feedback error={error} />
            {error ? <a href="/cadastro">Solicitar novo link</a> : <Load error="" />}
          </>
        ) : (
          <>
            <div>
              <span className="siteLabel">
                <MailCheck />
                {info.email}
              </span>
              <h1>Configure seu consultório</h1>
              <p>Ao ativar, você confirma este e-mail e se torna titular do consultório.</p>
            </div>
            <form
              onSubmit={form.submit}
              onChange={(e) => {
                if (e.target instanceof HTMLSelectElement) select(e.target.value)
              }}
            >
              {form.field('name', 'Seu nome completo', { autoComplete: 'name' })}
              {form.field('organization', 'Nome público do consultório', {
                autoComplete: 'organization',
              })}
              <div className={activity === 'psychology' ? 'pair' : ''}>
                {form.field('activity', 'Atividade', {
                  choices: (
                    <>
                      <option value="">Selecione a atividade</option>
                      <option value="psychology">Psicologia</option>
                      <option value="other">Outra atividade</option>
                    </>
                  ),
                })}
                {activity === 'psychology' &&
                  form.field('crp', 'CRP público', { placeholder: '12/12345' })}
              </div>
              {form.field('document', 'CPF ou CNPJ do responsável', {
                autoComplete: 'off',
                placeholder: 'Ex. 12.ABC.345/01DE-35',
              })}
              <div className="pair">
                {form.field('password', 'Criar senha', {
                  type: 'password',
                  autoComplete: 'new-password',
                  placeholder: 'Mínimo de 12 caracteres',
                })}
                {form.field('confirmation', 'Confirmar senha', {
                  type: 'password',
                  autoComplete: 'new-password',
                })}
              </div>
              <label className="teamConsent">
                <input type="checkbox" name="consent" value="yes" required />
                Autorizo o uso do CPF ou CNPJ para impedir avaliações repetidas. O Psique guarda um
                código de verificação e descarta o número.
              </label>
              {info.exception && (
                <label className="teamConsent">
                  <input type="checkbox" name="without_trial" value="yes" />
                  Solicito a ativação excepcional já autorizada, sem nova avaliação e com novas
                  entradas restritas até a contratação.
                </label>
              )}
              <div className="notice">
                <ShieldCheck />A primeira avaliação dura {info.days} dias. Sem cartão ou cobrança
                automática. Depois, novas consultas, pacientes e contatos dependem da assinatura.
                Confira a proposta em Minha Assinatura.
              </div>
              <Feedback error={form.error} />
              <button disabled={form.pending} className="primary">
                {form.pending ? 'Aguarde…' : 'Ativar consultório'}
              </button>
            </form>
          </>
        )}
      </section>
    </main>
  )
}

const reasons = {
  identity: 'Identidade existente',
  registry: 'Registro profissional em uso',
  invite: 'Convite de equipe pendente',
  document: 'Avaliação anterior do responsável',
}
export function SignupReviews() {
  const queue = usePages<SignupReview,Page<SignupReview>>('admin/signup-reviews/page',{limit:50},0,true)
  const data = queue.data?.items ?? []
  const [selection, choose] = useState<{
    item: SignupReview
    decision: 'closed' | 'without_trial'
  }>()
  const notify = useToast()
  const form = useForm(
    'admin/signup-reviews/' + selection?.item.id,
    () => {
      if(selection)queue.mutate(previous=>({...previous,items:previous.items.filter(item=>item.id!==selection.item.id)}))
      choose(undefined)
      notify('Decisão registrada. Nenhum acesso foi criado.')
    },
    'POST',
    { decision: selection?.decision },
  )
  return (
    <>
      {(data.length > 0 || queue.data?.next_cursor || queue.error) && (
        <section className="card">
          <div className="sectionTitle">
            <h2>Cadastros em revisão</h2>
            <p>Verifique a identidade antes de decidir. Nenhum cadastro será mesclado.</p>
            <button className="secondary" type="button" disabled={queue.pending || !!selection} onClick={queue.refresh}>Atualizar análises</button>
            <Feedback error={queue.error} />
          </div>
          {data.map((item) => (
            <div className="reviewCase" key={item.id}>
              <div>
                <strong>
                  {item.name} · {item.organization}
                </strong>
                <small>{item.email}</small>
                <small>
                  {reasons[item.reason]} · {item.verified_at ? new Date(item.verified_at).toLocaleDateString('pt-BR') : 'Data não registrada'}
                </small>
              </div>
              <div className="actions">
                <button disabled={queue.pending || !!selection} onClick={() => choose({ item, decision: 'closed' })}>
                  Encerrar análise
                </button>
                {item.reason === 'document' && (
                  <button
                    className="secondary" disabled={queue.pending || !!selection}
                    onClick={() => choose({ item, decision: 'without_trial' })}
                  >
                    Autorizar sem avaliação
                  </button>
                )}
              </div>
            </div>
          ))}
          {!data.length && queue.data?.next_cursor && <p className="empty">Nenhuma análise carregada. Consulte os próximos cadastros.</p>}
          {queue.data?.next_cursor && <button type="button" className="secondary" disabled={queue.pending || !!selection} onClick={queue.next}>{queue.pending ? 'Carregando…' : 'Mais cadastros'}</button>}
        </section>
      )}
      {selection && (
        <Modal
          title="Revisar cadastro"
          subtitle={selection.item.email}
          pending={form.pending}
          close={() => choose(undefined)}
        >
          <form onSubmit={form.submit}>
            <p>
              {selection.decision === 'closed'
                ? 'A solicitação será encerrada. Nenhuma conta ou convite será alterado.'
                : 'Após conferir a legitimidade do caso, permita um novo cadastro com os mesmos dados, sem nova avaliação gratuita. Oriente a pessoa a solicitar outro link e aceitar a condição excepcional. O titular poderá consultar Minha Assinatura.'}
            </p>
            <Feedback error={form.error} />
            <button className="primary" disabled={form.pending}>
              Confirmar decisão
            </button>
          </form>
        </Modal>
      )}
    </>
  )
}

export function trialText(trial: Trial) {
  if (trial.state === 'converted') return 'Assinatura contratada'
  if (!trial.days) return 'Cadastro sem avaliação gratuita'
  return (
    (trial.state === 'active' ? 'Avaliação gratuita até ' : 'Avaliação encerrada em ') +
    new Date(trial.ends_at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) +
    ' (horário local)'
  )
}
export function TrialNotice({ trial, finance }: { trial: Trial; finance: boolean }) {
  return (
    <div className={'notice ' + (trial.state === 'expired' ? 'billWarning' : '')} role="status">
      <div>
        <strong>{trialText(trial)}</strong>
        {trial.state === 'expired' && (
          <p>
            Novos pacientes, agendamentos e contatos estão suspensos até a contratação. A agenda
            existente e o portal continuam disponíveis.
          </p>
        )}{' '}
        {!finance && <a href="/painel/assinatura">Ver plano e contratação</a>}
      </div>
    </div>
  )
}

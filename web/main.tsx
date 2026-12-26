import { ReportProfile } from './verification.tsx'
import { useState, useEffect, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { ToastProvider, useToast } from './toast.tsx'
import {
  ArrowRight,
  Leaf,
  CalendarDays,
  Users,
  Video,
  CircleCheck,
  HeartHandshake,
  LockKeyhole,
  LogIn,
  Mail,
  Send,
  ShieldCheck,
  UserRound,
} from 'lucide-react'
import { Signup, ActivateSignup } from './signup.tsx'
import type { Appearance, Professional, SignupInfo } from '../contracts.ts'
import { Brand, Feedback, Load, useData, useForm, localMail } from './common.tsx'
import { PortalLogin, PortalLink } from './portal-access.tsx'
import { GoogleReturn } from './google.tsx'
import { AcceptTeam } from './team.tsx'
import { ConfirmEmail } from './profile.tsx'
import '@fontsource/plus-jakarta-sans/latin-400.css'
import '@fontsource/plus-jakarta-sans/latin-500.css'
import '@fontsource/plus-jakarta-sans/latin-600.css'
import '@fontsource/plus-jakarta-sans/latin-700.css'
import './style.css'
import './portal.css'
import './site.css'
import './preferences.css'
import './patient-record.css'

function ContactForm() {
  const { data, error } = useData<Professional[]>('professionals')
  const notify = useToast()
  const [submission, reset] = useState(0)
  const [selection, select] = useState<string | null>(null)
  const requested = new URLSearchParams(location.search).get('consultorio')
  const office =
    data?.find((p) => p.psychologist_id === (selection ?? requested))?.psychologist_id ?? ''
  const visual = useData<{ appearance: Appearance | null }>(
    office ? 'professionals/' + office + '/appearance' : null,
  )
  const appearance = office ? visual.data?.appearance : null
  const form = useForm('leads', () => {
    reset((n) => n + 1)
    notify('Contato enviado.')
  })
  if (!data) return <Load error={error} />
  if (!data.length)
    return <p role="status">No momento, não há profissionais disponíveis para receber contatos.</p>
  return (
    <>
      <form
        key={submission}
        noValidate
        onSubmit={form.submit}
        data-palette={appearance?.palette}
        onChange={(e) => {
          if (e.target instanceof HTMLSelectElement) {
            visual.setData(undefined)
            select(e.target.value)
          }
        }}
      >
        {form.field('psychologist_id', 'Consultório', {
          defaultValue: office,
          choices: (
            <>
              <option value="">Escolha um consultório</option>
              {data.map((p) => (
                <option key={p.psychologist_id} value={p.psychologist_id}>
                  {p.name}
                  {p.crp && ' · CRP ' + p.crp}
                </option>
              ))}
            </>
          ),
        })}
        {appearance && (
          <div className="brandPreview">
            <Brand appearance={appearance} subtitle="Consultório selecionado" preview />
          </div>
        )}
        {form.field('name', 'Seu nome', {
          autoComplete: 'name',
          placeholder: 'Como podemos chamar você?',
        })}
        <p>Informe o e-mail, o telefone ou ambos.</p>
        {form.field('email', 'Seu e-mail', {
          required: false,
          type: 'email',
          autoComplete: 'email',
          placeholder: 'nome@exemplo.com',
        })}
        {form.field('phone', 'Telefone ou WhatsApp', {
          required: false,
          type: 'tel',
          autoComplete: 'tel',
          placeholder: '+55 (11) 99999-0001',
        })}
        <div className="field">
          <label htmlFor="message">Mensagem (opcional)</label>
          <textarea
            id="message"
            name="message"
            rows={3}
            maxLength={500}
            placeholder="Ex. Gostaria de saber se há horários à tarde."
            aria-describedby="message-help"
            aria-invalid={!!form.errors.message}
            onChange={() => form.clearFieldError('message')}
          />
          <small id="message-help" className={form.errors.message ? 'error' : undefined}>
            {form.errors.message?.[0] ?? 'Até 500 caracteres. Evite incluir informações de saúde.'}
          </small>
        </div>
        <div className="notice">
          <ShieldCheck />O contato vai apenas para o consultório escolhido. O envio não cria uma
          conta nem confirma uma consulta.
        </div>
        <Feedback error={form.error} />
        <button className="primary" disabled={form.pending}>
          <Send />
          {form.pending ? 'Enviando…' : 'Enviar contato'}
        </button>
      </form>
      {office && <ReportProfile office={office} key={office} />}
    </>
  )
}

function Landing() {
  const { data, error } = useData<SignupInfo>('signup')
  return (
    <div className="public site">
      <header>
        <div className="wrap row">
          <Brand />
          <div className="actions sectionLinks">
            <a href="#recursos">Funcionalidades</a>
            <a href="#plano">Plano</a>
            <a href="#contato">Solicitar contato</a>
          </div>
          <div className="actions publicActions">
            <a href="/portal/entrar" className="button">
              Área do paciente
            </a>
            <a href="/entrar" className="button secondary">
              <LogIn />
              Área profissional
            </a>
          </div>
        </div>
      </header>
      <main className="wrap">
        <section className="intro">
          <div>
            <span className="siteLabel">
              <Leaf />
              Psique para consultórios
            </span>
            <h1>
              Sua agenda em dia.
              <br />
              <span>Mais tempo para ouvir.</span>
            </h1>
            <p>
              Organize os horários, acompanhe seus pacientes e receba pedidos de reagendamento em um
              só lugar.
            </p>
            <div className="introActions">
              <a href="/psicologos" className="button secondary">Encontrar psicólogos</a>
              <a href="/cadastro" className="button primary">
                Criar meu consultório
                <ArrowRight />
              </a>
              {data && <small>{data.days} dias grátis · Sem cartão</small>}
            </div>
          </div>
          <div className="illustration" aria-hidden="true">
            <div className="paper">
              <div className="row">
                <span className="icon">
                  <CalendarDays />
                </span>
                <strong>Agenda clínica</strong>
              </div>
              <div className="week">
                {['S', 'T', 'Q', 'Q', 'S'].map((d, i) => (
                  <span key={i}>{d}</span>
                ))}
              </div>
              <div className="slot">
                <Video />
                <span>Consulta online</span>
                <CircleCheck />
              </div>
              <div className="slot">
                <Users />
                <span>Atendimento presencial</span>
                <CircleCheck />
              </div>
            </div>
            <div className="illustrationLeaf">
              <Leaf />
            </div>
          </div>
        </section>
        <section className="features" id="recursos" aria-label="Funcionalidades">
          <article className="card">
            <span className="icon">
              <CalendarDays />
            </span>
            <h2>Agenda clínica</h2>
            <p>Defina os dias de atendimento, a duração das sessões e os horários disponíveis.</p>
          </article>
          <article className="card">
            <span className="icon">
              <ShieldCheck />
            </span>
            <h2>Portal do paciente</h2>
            <p>
              Envie um convite para que cada paciente acompanhe as próprias sessões e solicite
              mudanças.
            </p>
          </article>
          <article className="card">
            <span className="icon">
              <Users />
            </span>
            <h2>Equipe do consultório</h2>
            <p>
              Convide colegas para acompanhar os contatos e defina quem pode revisar cadastros em
              conflito.
            </p>
          </article>
        </section>
        <section className="sitePlan" id="plano">
          <div>
            <h2>Um plano mensal por consultório</h2>
            <p>Sem tarifa por paciente ou por integrante da equipe.</p>
            {data ? (
              <p>
                Experimente por {data.days} dias sem cartão.{' '}
                {data.price ? (
                  <strong>
                    {(data.price.cents / 100).toLocaleString('pt-BR', {
                      style: 'currency',
                      currency: 'BRL',
                    })}{' '}
                    por mês. Você pode contratar durante a avaliação gratuita.
                  </strong>
                ) : (
                  'A contratação ainda está indisponível. O preço será informado antes de qualquer cobrança.'
                )}
              </p>
            ) : (
              <Load error={error} />
            )}
          </div>
          <a href="/cadastro" className="button">
            Começar avaliação
            <ArrowRight />
          </a>
        </section>
        <section className="landing" id="contato">
          <div className="hero">
            <div>
              <span className="siteLabel">
                <HeartHandshake />
                Para pacientes
              </span>
              <h2>Fale com um consultório</h2>
              <p>
                Escolha o consultório e deixe seu contato. A equipe poderá falar com você sobre o
                início do atendimento.
              </p>
            </div>
            <div className="card steps">
              <div>
                <span className="icon">
                  <UserRound />
                </span>
                <div>
                  <h3>Confira o destinatário</h3>
                  <p>Verifique o nome do consultório e o CRP, quando houver.</p>
                </div>
              </div>
              <div>
                <span className="icon">
                  <Mail />
                </span>
                <div>
                  <h3>Já recebeu um convite?</h3>
                  <p>
                    Use o link enviado pelo consultório para definir sua senha. Depois, acesse o{' '}
                    <a href="/portal/entrar">portal do paciente</a>.
                  </p>
                </div>
              </div>
            </div>
          </div>
          <div className="card contact">
            <h2>Solicitar contato</h2>
            <ContactForm />
          </div>
        </section>
      </main>
    </div>
  )
}

function Login() {
  const [verify, setVerify] = useState(false)
  const form = useForm(
    'login',
    () => location.replace(location.search === '?destino=assinatura' ? '/painel/assinatura' : '/painel'),
    'POST',
    {},
    ({ code, message }) => {
      if (code === 'factor_required') {
        setVerify(true)
        return ''
      }
      if (code === 'unauthenticated') setVerify(false)
      return message
    },
  )
  return (
    <main className="center public">
      <div className="card login">
        <Brand />
        <div>
          <h1>{verify ? 'Verificação em duas etapas' : 'Área profissional'}</h1>
          <p>
            {verify
              ? 'Use o código do aplicativo autenticador ou um código de recuperação.'
              : 'Acesso para profissionais, equipe e Super Admin.'}
          </p>
        </div>
        {!verify && (location.search === '?expirada' || location.search === '?destino=assinatura') && (
          <p role="status" className="notice">
            <LockKeyhole />
            {location.search === '?expirada'
              ? 'Sessão encerrada. Entre novamente.'
              : 'Entre para continuar.'}
          </p>
        )}
        <form noValidate={!verify} onSubmit={form.submit}>
          <div hidden={verify} className="loginCredentials">
            {form.field('email', 'E-mail', {
              type: 'email', autoComplete: 'username', readOnly: form.pending || verify,
            })}
            {form.field('password', 'Senha', {
              type: 'password', autoComplete: 'current-password', readOnly: form.pending || verify,
            })}
          </div>
          {verify && form.field('factor', 'Código de verificação', {
            autoFocus: true,
            autoComplete: 'one-time-code',
            maxLength: 40,
            readOnly: form.pending,
          })}
          <Feedback error={form.error} />
          <button className="primary" disabled={form.pending}>
            {form.pending ? 'Entrando…' : verify ? 'Confirmar código' : 'Entrar'}
            <ArrowRight />
          </button>
        </form>
        {verify ? (
          <a href={location.pathname + location.search}>Voltar ao login</a>
        ) : (
          <>
            <a href="/cadastro">Criar meu consultório</a>
            <a href="/recuperar">Esqueci minha senha</a>
            <a href="/">Voltar ao início</a>
          </>
        )}
      </div>
    </main>
  )
}

function Recovery({ reset = false }: { reset?: boolean }) {
  const notify = useToast()
  const [done, setDone] = useState(false)
  const [token] = useState(() => location.hash.slice(1))
  useEffect(() => {
    if (reset) history.replaceState(null, '', '/redefinir')
  }, [reset])
  const form = useForm(
    reset ? 'password/reset' : 'password/request',
    () => {
      setDone(true)
      if (reset) notify('Senha alterada.')
    },
    'POST',
    reset ? { token } : {},
  )
  const valid = /^[0-9a-f]{64}$/.test(token)
  return (
    <main className="center public">
      <div className="card login">
        <Brand />
        <h1>{reset ? 'Redefinir senha' : 'Recuperar senha'}</h1>
        {done ? (
          <p role="status">
            {reset
              ? 'Entre com a nova senha.'
              : !localMail
                ? 'Se a conta estiver ativa, confira seu e-mail para redefinir a senha.'
                : 'Se a conta estiver ativa, o link ficará na caixa de saída local. Nenhum e-mail real será enviado.'}
          </p>
        ) : reset && !valid ? (
          <p role="alert">Este link está incompleto. Solicite um novo link.</p>
        ) : (
          <form noValidate onSubmit={form.submit}>
            {reset
              ? form.field('password', 'Nova senha', {
                  type: 'password',
                  autoComplete: 'new-password',
                  placeholder: 'Mínimo de 12 caracteres',
                })
              : form.field('email', 'E-mail da conta', { type: 'email', autoComplete: 'email' })}
            {reset && (
              <p>
                Se este for seu primeiro acesso, definir a senha por este link também confirma o
                endereço cadastrado.
              </p>
            )}
            {reset &&
              form.field('factor', 'Código de dois fatores (se ativado)', {
                required: false,
                autoComplete: 'one-time-code',
                placeholder: 'Código do app ou de recuperação',
              })}
            <Feedback error={form.error} />
            <button disabled={form.pending} className="primary">
              {form.pending ? 'Aguarde…' : reset ? 'Salvar nova senha' : 'Solicitar link'}
            </button>
          </form>
        )}
        {reset && !done && <a href="/recuperar">Solicitar outro link</a>}
        <a href="/entrar">Voltar ao login</a>
      </div>
    </main>
  )
}

// Carregar somente o painel da jornada solicitada; nenhum módulo depende de CDN.
const Panel = lazy(() => import('./panel.tsx').then(m=>({default:m.Panel})))
const Portal = lazy(() => import('./portal.tsx').then(m=>({default:m.Portal})))
const ClinicalRecord = lazy(() => import('./clinical-record.tsx'))
function ClinicalRecordPage() {
  const {data:profile,error}=useData<import('../contracts.ts').Profile>('me')
  const params=new URLSearchParams(location.search)
  const patientId=params.get('paciente') ?? ''
  const appointmentId=params.get('consulta') ?? undefined
  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  const back=params.get('origem')==='agenda'?'/painel/agenda':'/painel/pacientes'
  if (!profile) return <main className="center"><Load error={error}/></main>
  if (!uuid.test(patientId)||(appointmentId&&!uuid.test(appointmentId))||profile.activity!=='psychology'||!['owner','professional'].includes(profile.membership_role??'')) return <main className="center"><div className="card login"><p role="alert">Prontuário indisponível.</p><a href="/painel">Voltar ao painel</a></div></main>
  return <ClinicalRecord patientId={patientId} appointmentId={appointmentId} onBack={()=>location.assign(back+(profile.membership_role==='professional'?'?professional_id=self':''))}/>
}
const PublicClinic = lazy(() => import('./clinic-profile.tsx'))
const Discovery = lazy(() => import('./discovery.tsx'))
const pages: Record<string, React.ReactNode> = {
  '/psicologos': <Discovery />,
  '/': <Landing />,
  '/cadastro': <Signup />,
  '/cadastro/confirmar': <ActivateSignup />,
  '/entrar': <Login />,
  '/recuperar': <Recovery />,
  '/redefinir': <Recovery reset />,
  '/portal/entrar': <PortalLogin />,
  '/portal/recuperar': <PortalLogin recover />,
  '/portal/ativar': <PortalLink />,
  '/portal/redefinir': <PortalLink reset />,
  '/portal': <Portal />,
  '/portal/consultorios': <Portal />,
  '/portal/profissionais': <Portal />,
  '/portal/perfil': <Portal />,
  '/portal/sessoes': <Portal />,
  '/portal/financeiro': <Portal />,
  '/painel': <Panel />,
  '/painel/perfil': <Panel />,
  '/confirmar-email': <ConfirmEmail />,
  '/painel/cobrancas': <Panel />,
  '/painel/assinatura': <Panel />,
  '/painel/notificacoes': <Panel />,
  '/painel/integracoes': <Panel />,
  '/painel/google/retorno': <GoogleReturn />,
  '/equipe/aceitar': <AcceptTeam />,
  '/painel/configuracoes': <Panel />,
  '/painel/equipe': <Panel />,
  '/painel/contatos': <Panel />,
  '/painel/agenda': <Panel />,
  '/painel/pacientes': <Panel />,
  '/painel/prontuario': <ClinicalRecordPage />,
  '/painel/disponibilidade': <Panel />,
}
createRoot(document.getElementById('root')!).render(
  <ToastProvider><Suspense fallback={<main className="public" role="status"><p>Carregando…</p></main>}>{location.pathname.startsWith('/consultorios/') ? <PublicClinic /> : location.pathname.startsWith('/psicologos/') ? <Discovery /> : pages[location.pathname]}</Suspense></ToastProvider>,
)

import { Verification } from './verification.tsx'
import { DirectorySettingsPanel } from './directory-settings.tsx'
import { useState, useRef, type ReactNode } from 'react'
import { ShieldCheck, UserRound, Building2, KeyRound, Mail, Smartphone, Camera } from 'lucide-react'
import { useForm, useLinkToken, useData, Load, Feedback, Brand } from './common.tsx'
import { useToast } from './toast.tsx'
type ProfileData = {
  name: string
  email: string
  email_verified_at: string | null
  phone: string | null
  photo: string | null
  profile_revision: number
  identity_revision: number
  display_name: string | null
  activity: string | null
  crp: string | null
  legacy_specialties: string | null
  specialty_codes: string[] | null
  specialty_options: {code:string;label:string;active:boolean;selected:boolean}[] | null
  totp_enabled: boolean
  recovery_remaining: number
  complete: boolean
  missing: string[]
  pending_email: { email: string; expires_at: string } | null
  organization: null | {
    name: string
    legal_name: string | null
    document_kind: string | null
    contact_email: string | null
    contact_phone: string | null
    professional_address: string | null
    professional_cep: string | null
    profile_revision: number
  }
}
type Session = { id: string; current: boolean; created_at: string | null; expires_at: string }
function Card({
  title,
  description,
  icon,
  children,
}: {
  title: string
  description: string
  icon: ReactNode
  children: ReactNode
}) {
  return (
    <section className="card personalProfile">
      <div className="sectionTitle">
        <h2>
          {icon} {title}
        </h2>
        <p>{description}</p>
      </div>
      {children}
    </section>
  )
}
function Reauth({
  form,
  required = true,
  enabled,
}: {
  form: ReturnType<typeof useForm<any>>
  required?: boolean
  enabled: boolean
}) {
  return (
    <>
      <label>
        Senha atual{required ? '' : ' (para alterações sensíveis de identidade ou dados profissionais)'}
        <input
          name="password"
          type="password"
          autoComplete="current-password"
          required={required}
        />
      </label>
      {form.errors.password?.[0] && <small className="error">{form.errors.password[0]}</small>}
      {enabled && (
        <label>
          Código de segurança ou recuperação
          <input name="factor" autoComplete="one-time-code" required={required} />
        </label>
      )}
      {form.errors.factor?.[0] && <small className="error">{form.errors.factor[0]}</small>}
    </>
  )
}
const date = (v: string) => new Date(v).toLocaleString('pt-BR')
function Personal({ data, refresh }: { data: ProfileData; refresh: () => void }) {
  const notify = useToast(),
    [specialtyCodes,setSpecialtyCodes] = useState(data.specialty_codes ?? []),
    [photo, setPhoto] = useState<string | undefined>(),
    [photoError, setPhotoError] = useState(''),
    [reading, setReading] = useState(false),
    file = useRef<HTMLInputElement>(null)
  const form = useForm(
    'profile',
    () => {
      notify('Perfil atualizado.')
      refresh()
    },
    'PUT',
    { revision: data.profile_revision, photo, specialty_codes: data.activity === 'psychology' ? specialtyCodes : undefined },
  )
  return (
    <Card
      title={data.activity ? "Dados pessoais e profissionais" : "Dados pessoais"}
      description={data.activity ? "Seu nome civil e contatos privados não são publicados. Confira como se apresenta no consultório." : "Seu nome civil e contatos privados não são publicados."}
      icon={<UserRound size={19} />}
    >
      <form noValidate onSubmit={form.submit}>
        {form.field('name', 'Nome civil', { defaultValue: data.name })}
        {form.field('phone', 'Telefone com DDD', {
          defaultValue: data.phone ?? '',
          type: 'tel',
          required: false,
          autoComplete: 'tel',
        })}
        <div className="recordPhoto">
          <input
            type="file"
            hidden
            ref={file}
            aria-label="Foto opcional"
            accept="image/png,image/jpeg,image/webp"
            onChange={(e) => {
              const f = e.target.files?.[0]
              setPhotoError('')
              if (!f) return
              if (
                !['image/png', 'image/jpeg', 'image/webp'].includes(f.type) ||
                f.size > 512 * 1024
              ) {
                setPhotoError('Escolha uma foto PNG, JPEG ou WebP de até 512 KiB.')
                return
              }
              setReading(true)
              const reader = new FileReader()
              reader.onload = () => {
                setPhoto(String(reader.result))
                setReading(false)
              }
              reader.onerror = () => {
                setPhotoError('Não foi possível ler a foto.')
                setReading(false)
              }
              reader.readAsDataURL(f)
            }}
          />
          <button
            type="button"
            className="photoButton"
            aria-label={
              (photo === undefined ? data.photo : photo) ? 'Alterar foto' : 'Adicionar foto'
            }
            onClick={() => file.current?.click()}
            disabled={reading}
          >
            {(photo === undefined ? data.photo : photo) ? (
              <img alt="" src={photo ?? data.photo!} />
            ) : (
              <UserRound size={29} />
            )}
            <span>
              <Camera size={14} />
            </span>
          </button>
          <div>
            <strong>{reading ? 'Lendo foto…' : 'Foto de perfil'}</strong>
            <small>Opcional · JPG, PNG ou WebP até 512 KiB</small>
            {(photo === undefined ? data.photo : photo) && (
              <button
                type="button"
                disabled={reading}
                onClick={() => {
                  setPhoto('')
                  setPhotoError('')
                  if (file.current) file.current.value = ''
                }}
              >
                Remover foto
              </button>
            )}
          </div>
        </div>
        <Feedback error={photoError || form.errors.photo?.[0]} />
        {data.activity && (
          <>
            <p>
              Atividade:{' '}
              <strong>{data.activity === 'psychology' ? 'Psicologia' : data.activity === 'other' ? 'Outra atividade' : 'Atividade legada não reconhecida; procure a administração'}</strong>.
              Solicite revisão administrativa para alterar a atividade.
            </p>
            {form.field('display_name', 'Nome público', {
              defaultValue: data.display_name ?? data.name,
            })}
            {data.activity === 'psychology' &&
              form.field('crp', 'CRP (região/número)', {
                defaultValue: data.crp ?? '',
                placeholder: '12/12345',
              })}
            {data.activity==='psychology' && <>
              <fieldset className="specialtyOptions">
                <legend>Áreas declaradas (opcional)</legend>
                {data.specialty_options?.map(c=><label key={c.code}><input type="checkbox" checked={specialtyCodes.includes(c.code)} onChange={e=>setSpecialtyCodes(prev=>e.target.checked?[...prev,c.code]:prev.filter(x=>x!==c.code))} disabled={!c.active && !specialtyCodes.includes(c.code)} /> {c.label}{!c.active?' (inativa)':''}</label>)}
                <Feedback error={form.errors.specialty_codes?.[0]} />
              </fieldset>
              <p>A declaração não constitui certificação profissional.</p>
            </>}
            {data.legacy_specialties && <p>Declaração anterior (legado, somente leitura): {data.legacy_specialties}</p>}
          </>
        )}
        <Reauth form={form} required={false} enabled={data.totp_enabled} />
        <Feedback error={form.error} />
        <button className="primary" disabled={form.pending || reading || !!photoError}>
          Salvar meu perfil
        </button>
      </form>
    </Card>
  )
}
function Organization({ data, refresh }: { data: ProfileData; refresh: () => void }) {
  const notify = useToast(),
    o = data.organization!
  const form = useForm(
    'profile/organization',
    () => {
      notify('Dados do consultório salvos.')
      refresh()
    },
    'PUT',
    { revision: o.profile_revision },
  )
  return (
    <Card
      title="Dados do consultório"
      description="Apenas o titular altera estes dados. Endereço profissional e contato não substituem os dados fiscais do pagador."
      icon={<Building2 size={19} />}
    >
      <form noValidate onSubmit={form.submit}>
        {form.field('name', 'Nome de exibição do consultório', { defaultValue: o.name })}
        {form.field('legal_name', 'Razão social ou nome legal (opcional)', {
          defaultValue: o.legal_name ?? '',
          required: false,
        })}
        {form.field('document', 'CPF/CNPJ do responsável (opcional)', {
          required: false,
          maxLength: 20,
          placeholder: o.document_kind
            ? o.document_kind + ' registrado · deixe em branco para manter'
            : 'Informe somente se pertinente',
        })}
        <p>
          O documento é protegido, não recuperável e não é divulgado. O cadastro da avaliação não é
          substituído.
        </p>
        {form.field('contact_email', 'E-mail de contato profissional (opcional)', {
          defaultValue: o.contact_email ?? '',
          type: 'email',
          required: false,
        })}
        {form.field('contact_phone', 'Telefone profissional (opcional)', {
          defaultValue: o.contact_phone ?? '',
          type: 'tel',
          required: false,
        })}
        {form.field('professional_address', 'Endereço profissional (opcional)', {
          defaultValue: o.professional_address ?? '',
          required: false,
        })}
        {form.field('professional_cep', 'CEP profissional (opcional)', {
          defaultValue: o.professional_cep ?? '',
          required: false,
          maxLength: 9,
        })}
        <Reauth form={form} enabled={data.totp_enabled} />
        <Feedback error={form.error} />
        <button className="primary" disabled={form.pending}>
          Salvar consultório
        </button>
      </form>
      <p>
        <a href="/painel/configuracoes">Personalizar a marca e o portal do consultório</a>
      </p>
    </Card>
  )
}
function Email({ data, refresh }: { data: ProfileData; refresh: () => void }) {
  const notify = useToast()
  const form = useForm<{ local: boolean }>('profile/email', (r) => {
    notify(r.local ? 'Link na caixa de saída local.' : 'Confira o endereço informado.')
    refresh()
  })
  return (
    <Card
      title="E-mail de acesso"
      description="O endereço atual continua válido até a confirmação do novo e-mail. Na confirmação, todas as sessões serão encerradas."
      icon={<Mail size={19} />}
    >
      <p>
        <strong>{data.email}</strong> ·{' '}
        {data.email_verified_at ? 'Confirmado' : 'Ainda não confirmado'}
      </p>
      {data.pending_email && (
        <p className="notice">
          Confirmação pendente para {data.pending_email.email} até{' '}
          {date(data.pending_email.expires_at)}.
        </p>
      )}
      <form noValidate onSubmit={form.submit}>
        {form.field('email', 'Novo e-mail ou confirmar o atual', {
          type: 'email',
          defaultValue: data.email,
        })}
        <Reauth form={form} enabled={data.totp_enabled} />
        <Feedback error={form.error} />
        <button className="primary" disabled={form.pending}>
          Enviar link de confirmação
        </button>
      </form>
    </Card>
  )
}
function Password({ data }: { data: ProfileData }) {
  const form = useForm('profile/password', () => location.replace('/entrar?expirada'))
  return (
    <Card
      title="Alterar senha"
      description="A troca de senha encerra todas as sessões. Use uma senha única e com pelo menos 12 caracteres."
      icon={<KeyRound size={19} />}
    >
      <form noValidate onSubmit={form.submit}>
        <Reauth form={form} enabled={data.totp_enabled} />
        {form.field('new_password', 'Nova senha', {
          type: 'password',
          autoComplete: 'new-password',
        })}
        {form.field('confirmation', 'Confirmar nova senha', {
          type: 'password',
          autoComplete: 'new-password',
        })}
        <Feedback error={form.error} />
        <button className="primary" disabled={form.pending}>
          Alterar senha
        </button>
      </form>
    </Card>
  )
}
function Sessions({ data }: { data: ProfileData }) {
  const [rev, refresh] = useState(0),
    feed = useData<Session[]>('profile/sessions', rev),
    form = useForm('profile/sessions/revoke', () => refresh((r) => r + 1))
  return (
    <Card
      title="Sessões ativas"
      description="Encerre sessões que você não reconhece. Para encerrar esta sessão, use Sair."
      icon={<Smartphone size={19} />}
    >
      {!feed.data ? (
        <Load error={feed.error} />
      ) : (
        <>
          {feed.data.map((s) => (
            <div className="row sessionProfile" key={s.id}>
              <div>
                <strong>{s.current ? 'Esta sessão' : 'Outra sessão'}</strong>
                <p>
                  {s.created_at ? 'Início: ' + date(s.created_at) : 'Sessão anterior'} · Expira:{' '}
                  {date(s.expires_at)}
                </p>
              </div>
            </div>
          ))}
          <form noValidate onSubmit={form.submit}>
            {form.field('id', 'Sessão a encerrar', {
              choices: (
                <>
                  <option value="others">Todas as outras sessões</option>
                  {feed.data
                    .filter((s) => !s.current)
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.created_at ? date(s.created_at) : 'Sessão anterior'} ({s.id.slice(0, 8)})
                      </option>
                    ))}
                </>
              ),
            })}
            <Reauth form={form} enabled={data.totp_enabled} />
            <Feedback error={form.error} />
            <button className="secondary" disabled={form.pending}>
              Encerrar acesso
            </button>
          </form>
        </>
      )}
    </Card>
  )
}
function TwoFactors({ data, refresh }: { data: ProfileData; refresh: () => void }) {
  const [secret, setup] = useState<{ secret: string; issuer: string; email: string }>(),
    [codes, saveCodes] = useState<string[]>()
  const begin = useForm<{ secret: string; issuer: string; email: string }>(
      'profile/totp/start',
      setup,
    ),
    confirm = useForm<{ enabled: boolean; codes: string[] }>('profile/totp/confirm', (r) => {
      saveCodes(r.codes)
      setup(undefined)
    }),
    disable = useForm('profile/totp/disable', () => location.replace('/entrar?expirada'))
  return (
    <Card
      title="Autenticação em dois fatores"
      description="Use um aplicativo autenticador compatível com TOTP. Não é necessário contratar SMS."
      icon={<ShieldCheck size={19} />}
    >
      {codes ? (
        <>
          <p role="status" className="notice">
            Ativação concluída. As outras sessões foram encerradas. Guarde estes códigos em local
            seguro: cada código funciona uma vez e não será mostrado novamente.
          </p>
          <ul className="recoveryCodes">
            {codes.map((c) => (
              <li key={c}>
                <code>{c}</code>
              </li>
            ))}
          </ul>
          <button
            className="primary"
            onClick={() => {
              saveCodes(undefined)
              refresh()
            }}
          >
            Já guardei meus códigos
          </button>
        </>
      ) : secret ? (
        <>
          <p>
            Adicione uma conta em seu autenticador, com o nome abaixo. Escolha código de seis
            dígitos, baseado no tempo, SHA-1 e período de 30 segundos.
          </p>
          <strong>
            {secret.issuer} · {secret.email}
          </strong>
          <p className="totpSecret">
            <code>{secret.secret}</code>
          </p>
          <form noValidate onSubmit={confirm.submit}>
            <Reauth form={confirm} enabled={false} />
            {confirm.field('code', 'Código do autenticador', {
              autoComplete: 'one-time-code',
              inputMode: 'numeric',
            })}
            <Feedback error={confirm.error} />
            <button className="primary" disabled={confirm.pending}>
              Confirmar ativação
            </button>
            <button type="button" className="secondary" onClick={() => setup(undefined)}>
              Cancelar
            </button>
          </form>
        </>
      ) : data.totp_enabled ? (
        <>
          <p className="notice">
            Ativo · {data.recovery_remaining} códigos de recuperação restantes.
          </p>
          <form noValidate onSubmit={disable.submit}>
            <Reauth form={disable} enabled />
            <Feedback error={disable.error} />
            <button className="secondary" disabled={disable.pending}>
              Desativar dois fatores
            </button>
          </form>
        </>
      ) : (
        <form noValidate onSubmit={begin.submit}>
          <p>Inativo. Ative para proteger sua conta com um segundo código.</p>
          <Reauth form={begin} enabled={false} />
          <Feedback error={begin.error} />
          <button className="primary" disabled={begin.pending}>
            Configurar dois fatores
          </button>
        </form>
      )}
    </Card>
  )
}
export function MyProfile() {
  const [rev, refresh] = useState(0),
    feed = useData<ProfileData>('profile', rev),
    after = () => refresh((r) => r + 1)
  if (!feed.data) return <Load error={feed.error} />
  const data = feed.data
  return (
    <div className="profileCards" onSubmitCapture={(event) => {
      const pending = event.currentTarget.querySelector('#editar-perfil-publico[data-pending="true"]')
      if (!pending || pending === event.target) return
      // Outra gravação desmonta o editor e descartaria a edição local.
      event.preventDefault()
      event.stopPropagation()
      pending.closest('section')?.querySelector<HTMLElement>('[role="status"]')?.scrollIntoView({ block: 'center' })
    }}>
      <p role="status" className="notice">
        {data.complete
          ? data.activity === 'psychology' ? 'Dados essenciais preenchidos. A verificação da identidade e do registro profissional é independente.' : 'Dados essenciais preenchidos.'
          : 'Complete os dados do perfil: ' + data.missing.join(', ') + '.'}
      </p>
      {data.activity === 'psychology' && (
        <DirectorySettingsPanel photo={data.photo} profileRevision={data.profile_revision} />
      )}
      <Personal key={data.profile_revision} data={data} refresh={after} />
      <Email key={data.pending_email?.expires_at ?? data.email} data={data} refresh={after} />
      {data.activity==='psychology' && <Verification key={data.identity_revision}/>}
      {data.organization && (
        <Organization key={data.organization.profile_revision} data={data} refresh={after} />
      )}
      <Password data={data} />
      <TwoFactors data={data} refresh={after} />
      <Sessions data={data} />
    </div>
  )
}
export function ConfirmEmail() {
  const token = useLinkToken(),
    [done, complete] = useState(false),
    form = useForm('profile/email/confirm', () => complete(true), 'POST', { token })
  return (
    <main className="center public">
      <div className="card login">
        <Brand />
        <h1>Confirmação de e-mail</h1>
        {done ? (
          <p role="status">Endereço confirmado. Entre novamente para acessar sua conta.</p>
        ) : /^[a-f0-9]{64}$/.test(token) ? (
          <form noValidate onSubmit={form.submit}>
            <p>
              Ao confirmar, o novo endereço passará a ser usado no login. As sessões existentes
              serão encerradas.
            </p>
            <Feedback error={form.error} />
            <button className="primary" disabled={form.pending}>
              Confirmar meu e-mail
            </button>
          </form>
        ) : (
          <p role="alert">Link incompleto. Solicite outro em Meu Perfil.</p>
        )}
        <a href="/entrar">Voltar ao login</a>
      </div>
    </main>
  )
}

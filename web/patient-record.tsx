import { frequencyLabels } from '../server/patient-options.ts'
import { validTaxId } from '../server/tax-id.ts'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  Camera,
  HeartPulse,
  KeyRound,
  Link2,
  Save,
  ShieldCheck,
  UserRound,
  Users,
} from 'lucide-react'
import { educationLabels, maritalLabels } from '../server/patient-options.ts'
import type { Contact, Patient, PatientRecord, PortalOffice } from '../contracts.ts'
import { Feedback, Load, Modal, useData, useForm } from './common.tsx'
import { useToast } from './toast.tsx'
import { formatCpf, maskDocument } from './document-mask.ts'

type DialogProps = {
  person?: Patient
  contact?: Contact
  limited?: boolean
  responsible?: string
  defaultFee?: number | null
  saved: (person: Patient) => void
  close: () => void
}
type PortalProps = {
  data: PortalOffice
  update: (name: string) => void
}
const sections = [
  ['Dados pessoais', UserRound],
  ['Família e trabalho', Users],
  ['Emergência', HeartPulse],
  ['Meu vínculo', Link2],
  ['Conta e senha', KeyRound],
] as const
const social = [
  'marital_status',
  'partner',
  'father',
  'mother',
  'education',
  'occupation',
  'workplace',
]
const emergency = ['emergency_name', 'emergency_phone', 'secondary_name', 'secondary_phone']
const inputFee = (cents?: number | null) =>
  cents == null ? '' : (cents / 100).toFixed(2).replace('.', ',')

export const formatPhone = (value = '') =>
  value.replace(/^(?:\+55)?(\d{2})(\d{4,5})(\d{4})$/, '($1) $2-$3')
const options = (values: Record<string, string>) => (
  <>
    <option value="">Selecione…</option>
    {Object.entries(values).map(([code, label]) => (
      <option key={code} value={code}>{label}</option>
    ))}
  </>
)

export function PatientDialog(props: DialogProps) {
  const { person, responsible, close } = props
  const detail = useData<Patient & PatientRecord>(person ? 'patients/' + person.id : null)
  const [busy, wait] = useState(false)
  return (
    <Modal
      title={person ? 'Editar paciente' : props.contact ? 'Converter em paciente' : 'Novo paciente'}
      subtitle={responsible ? 'Profissional · ' + responsible : 'Cadastro interno do consultório'}
      close={close}
      pending={busy}
    >
      {person && !detail.data ? (
        <div className="bookingHelp">
          <Load error={detail.error} />
        </div>
      ) : (
        <RecordEditor clinic={props} record={detail.data} wait={wait} />
      )}
    </Modal>
  )
}

export function PortalRecord(props: PortalProps) {
  const detail = useData<PatientRecord>('portal/profile', 0, false, props.data.office_id)
  const notify = useToast()
  if (!detail.data) return <Load error={detail.error} />
  return (
    <RecordEditor
      record={detail.data}
      portal={props.data}
      updated={(value) => {
        detail.setData(value)
        props.update(value.name)
        notify('Dados do perfil salvos.')
      }}
    />
  )
}

type EditorProps = {
  record?: PatientRecord & { fee_cents?: number | null }
  clinic?: DialogProps
  team?: {
    assignment: (field: ReturnType<typeof useForm>['field']) => ReactNode
    close: () => void
    saved: () => void
  }
  portal?: PortalOffice
  updated?: (record: PatientRecord) => void
  wait?: (busy: boolean) => void
}
export function RecordEditor({ record, clinic, team, portal, updated, wait }: EditorProps) {
  const [section, select] = useState(0)
  const [photo, setPhoto] = useState<string>()
  const [imageError, reject] = useState('')
  const [reading, read] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const fields = useRef<HTMLFormElement>(null)
  const contact = clinic?.contact
  const details: PatientRecord['registration'] = record?.registration ?? {
    mobile: contact?.phone ?? '',
  }
  const preview = photo ?? details.photo
  const isTeam = !!team
  const photoLabel = isTeam ? 'Foto do integrante' : 'Foto do paciente'
  const editing = !!record
  const cpfLocked = !!(record?.cpf_locked || details.cpf)
  const legacyCpf = cpfLocked && !(details.cpf && /^\d{11}$/.test(details.cpf) && validTaxId(details.cpf))
  const form = useForm<PatientRecord | Patient | { local: boolean }>(
    team
      ? 'team/invites'
      : portal
        ? 'portal/profile'
        : clinic?.person
          ? 'patients/' + clinic.person.id
          : contact && clinic?.limited
            ? 'patients?professional_id=self'
            : 'patients',
    (result) => {
      if ('local' in result) return team?.saved()
      if ('registration' in result) {
        updated?.(result)
        setPhoto(undefined)
      } else clinic?.saved(result)
    },
    editing ? 'PUT' : 'POST',
    {
      profile_revision: record?.profile_revision,
      photo,
      source_contact: contact && { id: contact.id, revision: contact.revision },
    },
    undefined,
    portal?.office_id,
  )
  const { field, errors, pending } = form
  useLayoutEffect(() => wait?.(pending || reading), [wait, pending, reading])
  useLayoutEffect(() => {
    const first = Object.keys(errors)[0]
    if (!first) return
    select(
      social.includes(first) || (isTeam && ['fee', 'frequency'].includes(first))
        ? 1
        : emergency.includes(first)
          ? 2
          : 0,
    )
    requestAnimationFrame(() => {
      if (first === 'photo')
        fields.current?.querySelector<HTMLButtonElement>('.photoButton')?.focus()
      else fields.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus()
    })
  }, [errors, isTeam])
  async function upload(image?: File) {
    if (!image) return
    form.clearFieldError('photo')
    reject('')
    read(true)
    try {
      if (
        !['image/png', 'image/jpeg', 'image/webp'].includes(image.type) ||
        image.size > 524288 ||
        !image.size
      )
        throw new Error()
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = reject
        reader.readAsDataURL(image)
      })
      const img = new Image()
      img.src = data
      await img.decode()
      if (img.width > 2048 || img.height > 2048) throw new Error()
      setPhoto(data)
    } catch {
      reject('Use PNG, JPEG ou WebP de até 512 KiB e 2048 × 2048 px.')
    } finally {
      read(false)
      if (file.current) file.current.value = ''
    }
  }
  const locked = pending || reading
  function text(key: keyof typeof details, label: string, placeholder?: string) {
    return field(key, label, { defaultValue: details[key], required: false, placeholder })
  }
  function phone(key: keyof typeof details, label: string) {
    return field(key, label, {
      defaultValue: formatPhone(details[key]),
      required: false,
      type: 'tel',
      placeholder: '(00) 00000-0000',
    })
  }
  const sessionFields = (clinic || team) && (
    <div className="pair">
      {!clinic?.limited &&
        field('fee', 'Valor da sessão (R$)', {
          inputMode: 'decimal',
          placeholder: 'Opcional',
          required: false,
          defaultValue: inputFee(record ? record.fee_cents : clinic?.defaultFee),
        })}
      {field('frequency', 'Frequência', {
        required: !team,
        defaultValue: record?.frequency,
        choices: (
          <>
            {team && <option value="">Não informada</option>}
            <option value="weekly">Semanal</option>
            <option value="biweekly">Quinzenal</option>
            <option value="single">Avulsa</option>
          </>
        ),
      })}
    </div>
  )
  return (
    <div className="patientEditor">
      <div className="recordNav" role="group" aria-label="Seções do cadastro">
        {sections.slice(0, team ? 2 : portal ? 5 : 3).map(([label, Icon], i) => (
          <button
            key={label}
            type="button"
            disabled={locked}
            aria-pressed={section === i}
            onClick={() => select(i)}
          >
            <Icon />
            {label}
          </button>
        ))}
      </div>
      <form
        ref={fields}
        className="recordForm"
        hidden={section > 2}
        onSubmit={form.submit}
        onChange={(event) => {
          const input = event.target
          if (input instanceof HTMLInputElement && input.name === 'cpf')
            maskDocument(input, event.nativeEvent)
          if (input instanceof HTMLInputElement || input instanceof HTMLSelectElement)
            form.clearFieldError(input.name)
        }}
        onBlur={(event) => {
          const input = event.target
          if (!(input instanceof HTMLInputElement)) return
          if (input.type === 'tel') input.value = formatPhone(input.value)
        }}
        noValidate
        autoComplete="off"
      >
        <fieldset disabled={locked} hidden={section !== 0}>
          <div className="recordPhoto">
            <input
              type="file"
              hidden
              ref={file}
              aria-label={photoLabel}
              accept="image/jpeg,image/png,image/webp"
              onChange={(e) => void upload(e.target.files?.[0])}
            />
            <button
              type="button"
              className="photoButton"
              aria-label={preview ? 'Alterar foto' : 'Adicionar foto'}
              onClick={() => file.current?.click()}
            >
              {preview ? <img alt="" src={preview} /> : <UserRound size={29} />}
              <span>
                <Camera size={14} />
              </span>
            </button>
            <div>
              <strong>{reading ? 'Lendo foto…' : photoLabel}</strong>
              <small>Opcional · JPG, PNG ou WebP até 512 KiB</small>
              {preview && (
                <button
                  type="button"
                  onClick={() => {
                    setPhoto('')
                    reject('')
                  }}
                >
                  Remover foto
                </button>
              )}
            </div>
          </div>
          <Feedback error={imageError || errors.photo?.[0] || ''} />
          <div className="pair">
            {field('name', 'Nome completo', { defaultValue: record?.name ?? contact?.name })}
            {portal || (clinic?.limited && editing) ? (
              <div className="field">
                <label htmlFor="loginEmail">E-mail de acesso</label>
                <input id="loginEmail" value={record?.email} readOnly />
              </div>
            ) : (
              field('email', team ? 'E-mail do integrante' : 'E-mail', {
                type: 'email',
                defaultValue: record?.email ?? contact?.email ?? '',
                placeholder: contact && !contact.email ? 'Informe o e-mail do paciente' : undefined,
              })
            )}
          </div>
          {team?.assignment(field)}
          <div className="pair">
            {cpfLocked ? (
              <div className="field">
                <label htmlFor="cpf">CPF</label>
                <input id="cpf" value={details.cpf && /^\d{11}$/.test(details.cpf) ? formatCpf(details.cpf) : (details.cpf || 'CPF legado — revisão necessária')} readOnly />
              </div>
            ) : field('cpf', 'CPF', {
              inputMode: 'numeric',
              maxLength: 14,
              placeholder: '000.000.000-00',
              required: false,
            })}
            {field('birth_date', 'Nascimento', {
              type: 'date',
              required: false,
              defaultValue: details.birth_date,
            })}
          </div>
          {!team && <p className="cpfHint">{legacyCpf ? 'CPF legado inválido, preservado para revisão. Os demais dados podem ser atualizados.' : 'O CPF fica bloqueado após o primeiro registro.'}</p>}
          <div className="pair">
            {phone('mobile', 'Celular / WhatsApp')}
            {phone('landline', 'Telefone fixo')}
          </div>
          {text(
            'address',
            'Endereço completo',
            'Rua, número, complemento, bairro, cidade, UF e CEP',
          )}
          {clinic && (
            <>
              {sessionFields}
              <div className="notice">
                <ShieldCheck />
                {contact
                  ? 'Confira os dados antes de cadastrar. O contato será mantido e o convite poderá ser enviado depois pelo titular.'
                  : clinic.limited
                    ? 'O titular gerencia o e-mail e o acesso ao portal.'
                    : editing
                      ? 'Alterar o e-mail encerra o acesso ao portal e exige um novo convite.'
                      : 'Nome e e-mail são suficientes para começar. Envie o convite pela lista de pacientes.'}
              </div>
            </>
          )}
        </fieldset>
        <fieldset disabled={locked} hidden={section !== 1}>
          <div>
            <h3>Família e trabalho</h3>
            <p>
              {team
                ? 'Todos os campos desta aba são opcionais.'
                : 'Preencha apenas os dados relevantes para o atendimento.'}
            </p>
          </div>
          <div className="pair">
            {field('marital_status', 'Estado civil', {
              required: false,
              defaultValue: details.marital_status,
              choices: options(maritalLabels),
            })}
            {text('partner', 'Cônjuge ou parceiro(a)')}
          </div>
          <div className="pair">
            {text('father', 'Nome do pai')}
            {text('mother', 'Nome da mãe')}
          </div>
          <div className="pair">
            {field('education', 'Escolaridade', {
              required: false,
              defaultValue: details.education,
              choices: options(educationLabels),
            })}
            {text('occupation', 'Profissão')}
          </div>
          {text('workplace', 'Local de trabalho ou escola')}
          {team && (
            <>
              <div>
                <h3>Atendimento</h3>
                <p>
                  O valor e a frequência são informativos. A agenda e as cobranças continuam iguais.
                </p>
              </div>
              {sessionFields}
            </>
          )}
        </fieldset>
        {!team && (
          <fieldset disabled={locked} hidden={section !== 2}>
            <div>
              <h3>Contatos de emergência</h3>
              <p>Para cada contato, informe o nome e o telefone com DDD.</p>
            </div>
            <div className="emergencyBlock">
              <strong>Contato principal</strong>
              <div className="pair">
                {text('emergency_name', 'Nome do contato principal')}
                {phone('emergency_phone', 'Telefone principal')}
              </div>
            </div>
            <div className="emergencyBlock">
              <strong>Contato secundário</strong>
              <div className="pair">
                {text('secondary_name', 'Nome do contato secundário')}
                {phone('secondary_phone', 'Telefone secundário')}
              </div>
            </div>
          </fieldset>
        )}
        <Feedback error={form.error} />
        <div className="actions">
          {(clinic || team) && (
            <button type="button" disabled={locked} onClick={team?.close ?? clinic?.close}>
              {team ? 'Voltar' : 'Cancelar'}
            </button>
          )}
          <button className="primary" disabled={locked}>
            <Save />
            {pending
              ? 'Salvando…'
              : team
                ? 'Gerar convite'
                : portal
                  ? 'Salvar perfil'
                  : editing
                    ? 'Salvar alterações'
                    : contact
                      ? 'Cadastrar paciente'
                      : 'Cadastrar'}
          </button>
        </div>
      </form>
      {portal && section === 3 && (
        <div className="recordPanel">
          <h3>Profissional responsável</h3>
          <div className="notice">
            <ShieldCheck />
            <div>
              <strong>{portal.professional}</strong>
              {portal.crp && <small>CRP {portal.crp}</small>}
              <small>Frequência · {frequencyLabels[portal.frequency]}</small>
            </div>
          </div>
          <p>{portal.office_name} definiu o responsável por esta ficha. Veja os demais atendimentos em <a href="/portal/profissionais">Meus profissionais</a>.</p>
        </div>
      )}
      {portal && section === 4 && <PatientAccount email={portal.email} />}
    </div>
  )
}

export function PatientAccount({ email }: { email: string }) {
  const notify = useToast()
  const [revision, reset] = useState(0)
  const form = useForm(
    'portal/password',
    () => {
      reset((n) => n + 1)
      notify('Senha atualizada. As outras sessões foram encerradas.')
    },
    'PUT',
  )
  return (
    <form key={revision} className="recordForm" onSubmit={form.submit} noValidate>
      <h3>Segurança da conta</h3>
      <div>
        <strong>{email}</strong>
        <small>Sua senha dá acesso a todos os consultórios que você aceitou nesta conta.</small>
      </div>
      {form.field('current', 'Senha atual', { type: 'password', autoComplete: 'current-password' })}
      <div className="pair">
        {form.field('password', 'Nova senha', {
          type: 'password',
          autoComplete: 'new-password',
          placeholder: 'Mínimo de 12 caracteres',
        })}
        {form.field('confirmation', 'Confirmar nova senha', {
          type: 'password',
          autoComplete: 'new-password',
        })}
      </div>
      <Feedback error={form.error} />
      <div className="actions">
        <button className="primary" disabled={form.pending}>
          Atualizar senha
        </button>
      </div>
    </form>
  )
}

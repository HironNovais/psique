import { frequencyLabels } from '../server/patient-options.ts'
import { educationLabels, maritalLabels } from '../server/patient-options.ts'
import { useToast } from './toast.tsx'
import { useEffect, useState } from 'react'
import { UserPlus, ShieldCheck } from 'lucide-react'
import type { TeamEntry, TeamList, TeamOffer, TeamRole, TeamRegistration } from '../contracts.ts'
import { RecordEditor, formatPhone } from './patient-record.tsx'
import { formatCpf } from './document-mask.ts'
import { money } from './charges.tsx'
import {
  useLinkToken,
  api,
  Brand,
  Feedback,
  Load,
  Modal,
  message,
  useData,
  useForm,
  initials,
  localMail,
} from './common.tsx'

const roles = { professional: 'Profissional', manager: 'Gestão', secretary: 'Secretaria' }
const states = {
  active: 'Ativo',
  revoked: 'Revogado',
  pending: 'Aguardando aceite',
  expired: 'Vencido',
}
const events = {
  invited: 'Convite criado',
  resent: 'Convite reenviado',
  cancelled: 'Convite cancelado',
  revoked: 'Acesso revogado',
  accepted: 'Convite aceito',
}
const date = (value: string) =>
  new Date(value).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })
function scope(role: TeamRole) {
  return role === 'professional'
    ? 'Gerencia os próprios pacientes, horários, agenda e Google Meet. Pode consultar os contatos do consultório.'
    : 'Coordena consultas em aberto e consulta nomes e e-mails de pacientes. Pode revisar contatos. Sem acesso a valores ou chamadas.'
}
function activityLabel(activity: string, crp: string | null) {
  return activity === 'psychology' ? 'Psicologia · CRP ' + crp : activity === 'other' ? 'Outra atividade' : 'Atividade legada não reconhecida'
}

type AssignmentProps = {
  field: ReturnType<typeof useForm>['field']
  person?: TeamEntry
}
function AssignmentFields({ field, person }: AssignmentProps) {
  const [role, setRole] = useState<TeamRole | ''>('')
  const [activity, setActivity] = useState('')
  return (
    <>
      {field('role', 'Função', {
        onChange: (e) => {
          setRole(e.target.value as TeamRole | '')
          setActivity('')
        },
        choices: (
          <>
            <option value="">Escolha uma função</option>
            {Object.entries(roles)
              .filter(([key]) => person?.state !== 'active' || person.role !== key)
              .map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
          </>
        ),
      })}
      {role === 'professional' &&
        (person?.activity ? (
          <>
            <input type="hidden" name="activity" value={person.activity} />
            {person.crp && <input type="hidden" name="crp" value={person.crp} />}
            <p>{activityLabel(person.activity, person.crp)}</p>
          </>
        ) : (
          <div className={activity === 'psychology' ? 'teamActivity' : ''}>
            {field('activity', 'Atividade', {
              onChange: (e) => setActivity(e.target.value),
              choices: (
                <>
                  <option value="">Escolha a atividade</option>
                  <option value="psychology">Psicologia</option>
                  <option value="other">Outra atividade</option>
                </>
              ),
            })}
            {activity === 'psychology' && field('crp', 'CRP', { placeholder: '00/00000' })}
          </div>
        ))}
      {role && (
        <p className="notice">
          <ShieldCheck />
          {scope(role)}
        </p>
      )}
    </>
  )
}

const queued = localMail
  ? 'Convite na fila local. Nenhum e-mail real será enviado.'
  : 'Convite na fila de e-mail.'

function InviteDialog({ close, done }: { close: () => void; done: (text: string) => void }) {
  const [busy, wait] = useState(false)
  return (
    <Modal
      title="Convidar integrante"
      subtitle={
        localMail ? 'Confirmação por link na caixa local.' : 'Confirmação por link no e-mail.'
      }
      pending={busy}
      close={close}
    >
      <RecordEditor
        wait={wait}
        team={{
          close,
          saved: () => done(queued),
          assignment: (field) => <AssignmentFields field={field} />,
        }}
      />
    </Modal>
  )
}

function TeamProfile({ person, close }: { person: TeamEntry; close: () => void }) {
  const { data, error } = useData<{ registration: TeamRegistration }>(
    'team/' + person.id + '/record',
  )
  const info = data?.registration
  const values = [
    ['E-mail', person.email],
    [person.role === 'professional' ? 'Atividade' : 'Atividade anterior (histórico)', person.activity && activityLabel(person.activity, person.crp)],
    ['CPF', formatCpf(info?.cpf)],
    ['Nascimento', info?.birth_date?.split('-').reverse().join('/')],
    ['Celular / WhatsApp', formatPhone(info?.mobile)],
    ['Telefone fixo', formatPhone(info?.landline)],
    ['Endereço completo', info?.address],
    ['Estado civil', info?.marital_status ? maritalLabels[info.marital_status] : undefined],
    ['Cônjuge ou parceiro(a)', info?.partner],
    ['Nome do pai', info?.father],
    ['Nome da mãe', info?.mother],
    ['Escolaridade', info?.education ? educationLabels[info.education] : undefined],
    ['Profissão', info?.occupation],
    ['Local de trabalho ou escola', info?.workplace],
    ['Valor da sessão', info?.fee_cents != null ? money(info.fee_cents) : undefined],
    ['Frequência', info?.frequency ? frequencyLabels[info.frequency] : undefined],
  ]
  return (
    <Modal
      title="Ficha do integrante"
      subtitle={roles[person.role] + ' · ' + states[person.state]}
      pending={false}
      close={close}
    >
      <div className="teamProfile">
        {!info ? (
          <Load error={error} />
        ) : (
          <>
            <div className="person">
              {info.photo ? (
                <img className="avatar" alt="Foto do integrante" src={info.photo} />
              ) : (
                <span className="avatar">{initials(person.name)}</span>
              )}
              <h3>{person.name}</h3>
            </div>
            <dl className="pair">
              {values.map(
                ([label, value]) =>
                  value && (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{value}</dd>
                    </div>
                  ),
              )}
            </dl>
          </>
        )}
      </div>
    </Modal>
  )
}

type Action = { kind: 'resend' | 'cancel' | 'revoke' | 'invite'; person: TeamEntry }
const actions = {
  resend: 'Reenviar convite',
  cancel: 'Cancelar convite',
  revoke: 'Revogar acesso',
  invite: 'Convidar novamente',
}
const confirm = {
  resend: 'Confirmar reenvio',
  cancel: 'Confirmar cancelamento',
  revoke: 'Confirmar revogação',
  invite: 'Gerar novo convite',
}
function TeamDialog({
  action,
  close,
  done,
}: {
  action: Action
  close: () => void
  done: (text: string) => void
}) {
  const { kind, person } = action
  const changing = kind === 'invite' && person.state === 'active'
  const path =
    'team/' +
    (kind === 'invite' || kind === 'revoke' ? 'members' : 'invites') +
    '/' +
    person.id +
    '/' +
    kind
  const form = useForm(
    path,
    () =>
      done(
        kind === 'revoke'
          ? 'Acesso revogado e sessões encerradas.'
          : kind === 'cancel'
            ? 'Convite cancelado.'
            : queued,
      ),
    'POST',
    { revision: person.revision },
  )
  return (
    <Modal
      title={changing ? 'Alterar função' : actions[kind]}
      subtitle={person.name + ' · ' + person.email}
      pending={form.pending}
      close={close}
    >
      <form className="teamForm" noValidate onSubmit={form.submit}>
        {changing && (
          <p className="notice">
            O acesso atual de {roles[person.role]} termina ao gerar o convite. Para voltar, o
            integrante terá de aceitar a nova função.
          </p>
        )}
        {kind === 'invite' && <AssignmentFields field={form.field} person={person} />}
        {kind === 'resend' && (
          <p>
            O link anterior perderá a validade. Um novo convite para {roles[person.role]}{' '}
            {localMail ? 'ficará na caixa local.' : 'entrará na fila de e-mail.'}
          </p>
        )}
        {kind === 'cancel' && (
          <p>O link deixará de funcionar. O cancelamento não restaura acessos anteriores.</p>
        )}
        {kind === 'revoke' && (
          <p>As sessões deste integrante serão encerradas. O histórico será mantido.</p>
        )}
        {(kind === 'revoke' || changing) && person?.role === 'professional' && (
          <p className="notice">
            Revise a agenda antes de continuar. Os pacientes continuam vinculados a esta pessoa. Com
            o vínculo inativo, o histórico fica em leitura e as chamadas ficam indisponíveis.
          </p>
        )}
        <Feedback error={form.error} />
        <div className="actions">
          <button type="button" disabled={form.pending} onClick={close}>
            Voltar
          </button>
          <button className="primary" disabled={form.pending}>
            {form.pending ? 'Aguarde…' : confirm[kind]}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function Team() {
  const [revision, refresh] = useState(0)
  const { data, error } = useData<TeamList>('team', revision, true)
  const notify = useToast()
  const [action, open] = useState<
    Action | { kind: 'create' } | { kind: 'profile'; person: TeamEntry }
  >()
  const close = () => open(undefined)
  function done(text: string) {
    close()
    notify(text)
    refresh((n) => n + 1)
  }
  if (!data) return <Load error={error} />
  const people = [...data.invites, ...data.members]
  return (
    <>
      <Feedback error={error} />
      <section className="card teamTable">
        <div className="sectionTitle row">
          <div>
            <h2>Integrantes</h2>
            <p>Convites e acessos ao consultório</p>
          </div>
          <button className="primary" onClick={() => open({ kind: 'create' })}>
            <UserPlus />
            Convidar integrante
          </button>
        </div>
        {!people.length ? (
          <p className="empty">Nenhum integrante convidado.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Integrante</th>
                <th>Função</th>
                <th>Situação</th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {people.map((person) => (
                <tr key={person.id}>
                  <td>
                    <div className="person">
                      <span className="avatar">{initials(person.name)}</span>
                      <div>
                        <strong>{person.name}</strong>
                        <small>{person.email}</small>
                        <button
                          className="teamProfileLink"
                          onClick={() => open({ kind: 'profile', person })}
                        >
                          Ver ficha
                        </button>
                      </div>
                    </div>
                  </td>
                  <td data-label="Função">
                    {roles[person.role]}
                    {person.role === 'professional' && person.activity && (
                      <small>{activityLabel(person.activity, person.crp)}</small>
                    )}
                  </td>
                  <td>
                    <span
                      className={
                        'badge ' +
                        (person.state === 'active'
                          ? ''
                          : person.state === 'pending'
                            ? 'scheduled'
                            : 'off')
                      }
                    >
                      {states[person.state]}
                    </span>
                    {person.expires_at && <small>Validade · {date(person.expires_at)}</small>}
                  </td>
                  <td>
                    <div className="actions">
                      {person.expires_at ? (
                        <>
                          <button
                            className="secondary"
                            onClick={() => open({ kind: 'resend', person })}
                          >
                            Reenviar
                          </button>
                          <button onClick={() => open({ kind: 'cancel', person })}>
                            Cancelar convite
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            className="secondary"
                            onClick={() => open({ kind: 'invite', person })}
                          >
                            {person.state === 'active' ? 'Alterar função' : 'Convidar novamente'}
                          </button>
                          {person.state === 'active' && (
                            <button onClick={() => open({ kind: 'revoke', person })}>
                              Revogar acesso
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {!!data.history.length && (
        <section className="card">
          <h2 className="sectionTitle">Atividade recente</h2>
          <table>
            <thead>
              <tr>
                <th>Integrante</th>
                <th>Função</th>
                <th>Evento</th>
                <th>Data e hora</th>
              </tr>
            </thead>
            <tbody>
              {data.history.map((log) => (
                <tr key={log.id}>
                  <td>
                    <strong>{log.name}</strong>
                  </td>
                  <td data-label="Função">{roles[log.role]}</td>
                  <td>{events[log.action]}</td>
                  <td>{date(log.occurred_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {action &&
        (action.kind === 'create' ? (
          <InviteDialog close={close} done={done} />
        ) : action.kind === 'profile' ? (
          <TeamProfile person={action.person} close={close} />
        ) : (
          <TeamDialog action={action} close={close} done={done} />
        ))}
    </>
  )
}

export function AcceptTeam() {
  const notify = useToast()
  const token = useLinkToken()
  const [offer, setOffer] = useState<TeamOffer>()
  const [error, setError] = useState('')
  const [accepted, finish] = useState(false)
  useEffect(() => {
    api<TeamOffer>('team/invites/check', { token })
      .then(setOffer)
      .catch((e) => setError(message(e)))
  }, [token])
  const form = useForm(
    'team/invites/accept',
    () => {
      finish(true)
      notify('Convite aceito.')
    },
    'POST',
    { token, role: offer?.role },
  )
  return (
    <main className="center public">
      <div className="card login">
        <Brand />
        <h1>Convite para a equipe</h1>
        {accepted ? (
          <p>Entre com seu e-mail e senha.</p>
        ) : !offer ? (
          <Load error={error} />
        ) : (
          <>
            <div>
              <h2>{offer.organization}</h2>
              <p>
                {offer.name} · {offer.email}
              </p>
              <p>Válido até {date(offer.expires_at)}</p>
            </div>
            <p className="notice">
              <ShieldCheck />
              {scope(offer.role)}
            </p>
            {offer.activity && <strong>{activityLabel(offer.activity, offer.crp)}</strong>}
            <form onSubmit={form.submit}>
              {offer.returning ? (
                <p>Sua senha permanece a mesma.</p>
              ) : (
                <>
                  {form.field('password', 'Criar senha', {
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
              <label className="teamConsent">
                <input name="consent" value="yes" type="checkbox" required />
                Confirmo meu e-mail e aceito a função de {roles[offer.role]} em {offer.organization}
                .
              </label>
              <Feedback error={form.error} />
              <button className="primary" disabled={form.pending}>
                {form.pending ? 'Aguarde…' : 'Aceitar convite'}
              </button>
            </form>
          </>
        )}
        <a href="/entrar">Entrar na área profissional</a>
      </div>
    </main>
  )
}

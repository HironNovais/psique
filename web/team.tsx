import { useEffect, useState } from 'react'
import { UserPlus, ShieldCheck } from 'lucide-react'
import type { TeamEntry, TeamList, TeamOffer, TeamRole } from '../contracts.ts'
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
  return activity === 'psychology' ? 'Psicologia · CRP ' + crp : 'Outra atividade'
}

type Action =
  | { kind: 'create'; person?: undefined }
  | { kind: 'resend' | 'cancel' | 'revoke' | 'invite'; person: TeamEntry }
const actions = {
  create: 'Convidar integrante',
  resend: 'Reenviar convite',
  cancel: 'Cancelar convite',
  revoke: 'Revogar acesso',
  invite: 'Convidar novamente',
}
const confirm = {
  create: 'Gerar convite',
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
  const [role, setRole] = useState<TeamRole | ''>('')
  const [activity, setActivity] = useState('')
  const changing = kind === 'invite' && person.state === 'active'
  const path = !person
    ? 'team/invites'
    : 'team/' +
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
            : !localMail
              ? 'Convite na fila de e-mail.'
              : 'Convite na fila local. Nenhum e-mail real será enviado.',
      ),
    'POST',
    person ? { revision: person.revision } : {},
  )
  return (
    <Modal
      title={changing ? 'Alterar função' : actions[kind]}
      subtitle={
        person
          ? person.name + ' · ' + person.email
          : localMail
            ? 'Confirmação por link na caixa local.'
            : 'Confirmação por link no e-mail.'
      }
      pending={form.pending}
      close={close}
    >
      <form
        className="teamForm"
        noValidate
        onSubmit={form.submit}
        onChange={(e) => {
          const el = e.target
          if (!(el instanceof HTMLSelectElement)) return
          if (el.name === 'role') {
            setRole(el.value as TeamRole)
            setActivity('')
          }
          if (el.name === 'activity') setActivity(el.value)
        }}
      >
        {kind === 'create' && (
          <>
            {form.field('name', 'Nome completo', { autoComplete: 'off' })}
            {form.field('email', 'E-mail do integrante', { type: 'email', autoComplete: 'off' })}
          </>
        )}
        {changing && (
          <p className="notice">
            O acesso atual de {roles[person.role]} termina ao gerar o convite. Para voltar, o
            integrante terá de aceitar a nova função.
          </p>
        )}
        {(kind === 'create' || kind === 'invite') && (
          <>
            {form.field('role', 'Função', {
              choices: (
                <>
                  <option value="">Escolha uma função</option>
                  {Object.entries(roles)
                    .filter(([key]) => !changing || person.role !== key)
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
                  {form.field('activity', 'Atividade', {
                    choices: (
                      <>
                        <option value="">Escolha a atividade</option>
                        <option value="psychology">Psicologia</option>
                        <option value="other">Outra atividade</option>
                      </>
                    ),
                  })}
                  {activity === 'psychology' &&
                    form.field('crp', 'CRP', { placeholder: '00/00000' })}
                </div>
              ))}
            {role && (
              <p className="notice">
                <ShieldCheck />
                {scope(role)}
              </p>
            )}
          </>
        )}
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
  const [notice, notify] = useState('')
  const [action, open] = useState<Action>()
  if (!data) return <Load error={error} />
  const people = [...data.invites, ...data.members]
  return (
    <>
      {notice && (
        <p role="status" className="notice">
          {notice}
        </p>
      )}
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
      {action && (
        <TeamDialog
          action={action}
          close={() => open(undefined)}
          done={(text) => {
            open(undefined)
            notify(text)
            refresh((n) => n + 1)
          }}
        />
      )}
    </>
  )
}

export function AcceptTeam() {
  const token = useLinkToken()
  const [offer, setOffer] = useState<TeamOffer>()
  const [error, setError] = useState('')
  const [accepted, finish] = useState(false)
  useEffect(() => {
    api<TeamOffer>('team/invites/check', { token })
      .then(setOffer)
      .catch((e) => setError(message(e)))
  }, [token])
  const form = useForm('team/invites/accept', () => finish(true), 'POST', {
    token,
    role: offer?.role,
  })
  return (
    <main className="center public">
      <div className="card login">
        <Brand />
        <h1>Convite para a equipe</h1>
        {accepted ? (
          <p role="status">Convite aceito. Entre com seu e-mail e senha.</p>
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

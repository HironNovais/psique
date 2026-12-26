import { useState } from 'react'
import { Check, UserRoundPlus } from 'lucide-react'
import type { Patient } from '../contracts.ts'
import { api, Feedback, Load, message, Modal, useData } from './common.tsx'
import './care-team.css'

type Member = {
  id: string
  name: string
  crp: string | null
  primary: boolean
  assigned: boolean
  eligible: boolean
  revision: number
}
type Roster = { team: Member[] }

export function CareTeam({
  person,
  close,
  refresh,
}: {
  person: Patient
  close: () => void
  refresh: () => void
}) {
  const path = 'care/patients/' + person.id + '/team'
  const { data, setData, error } = useData<Roster>(path)
  const [choice, select] = useState<Member>()
  const [pending, busy] = useState(false)
  const [failure, failed] = useState('')
  const [notice, notify] = useState('')

  async function apply(member: Member) {
    if (pending) return
    busy(true)
    failed('')
    try {
      setData(
        await api<Roster>(
          path,
          {
            professional_id: member.id,
            revision: member.revision,
            active: !member.assigned,
          },
          'PUT',
        ),
      )
      notify(
        member.name +
          (member.assigned
            ? ' saiu da equipe de atendimento.'
            : ' entrou na equipe de atendimento.'),
      )
      select(undefined)
      refresh()
    } catch (e) {
      failed(message(e))
    } finally {
      busy(false)
    }
  }

  return (
    <Modal title="Equipe de atendimento" subtitle={person.name} close={close} pending={pending}>
      <div className="careTeam">
        <p>Cada profissional tem sua própria agenda e seu prontuário individual.</p>
        {!data ? (
          <Load error={error} />
        ) : choice ? (
          <div className="careConfirm">
            <strong>
              {choice.assigned ? 'Remover ' : 'Incluir '}
              {choice.name}?
            </strong>
            <p>
              {choice.assigned
                ? 'O profissional perderá o acesso à ficha e ao prontuário. O histórico continuará preservado.'
                : 'O profissional verá o nome e o e-mail do paciente e poderá agendar consultas. Os registros clínicos dos demais profissionais continuam privados.'}
            </p>
            <Feedback error={failure} />
            <div className="actions">
              <button disabled={pending} className="secondary" onClick={() => select(undefined)}>
                Voltar
              </button>
              <button
                disabled={pending}
                className={choice.assigned ? 'danger' : 'primary'}
                onClick={() => apply(choice)}
              >
                {pending
                  ? 'Salvando…'
                  : choice.assigned
                    ? 'Confirmar remoção'
                    : 'Confirmar inclusão'}
              </button>
            </div>
          </div>
        ) : (
          <>
            {notice && <p role="status">{notice}</p>}
            <ul>
              {data.team.map((member) => (
                <li key={member.id}>
                  <div>
                    <b>{member.name}</b>
                    {member.crp && <small>CRP {member.crp}</small>}
                    <small>
                      {member.primary
                        ? 'Responsável principal'
                        : member.assigned
                          ? 'Equipe de atendimento'
                          : member.eligible
                            ? 'Disponível'
                            : 'Indisponível para novos atendimentos'}
                    </small>
                  </div>
                  {member.primary ? (
                    <Check aria-hidden="true" />
                  ) : (
                    (member.assigned || member.eligible) && (
                      <button
                        type="button"
                        className="secondary"
                        aria-label={(member.assigned ? 'Remover ' : 'Incluir ') + member.name}
                        onClick={() => {
                          select(member)
                          failed('')
                          notify('')
                        }}
                      >
                        {!member.assigned && <UserRoundPlus />}
                        {member.assigned ? 'Remover' : 'Incluir'}
                      </button>
                    )
                  )}
                </li>
              ))}
            </ul>
            {data.team.length === 1 && (
              <p>Para atender com mais profissionais, convide-os em Equipe.</p>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}

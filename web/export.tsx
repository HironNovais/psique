import { useState, type SubmitEvent } from 'react'
import { createPortal } from 'react-dom'
import { Download } from 'lucide-react'
import type { Patient } from '../contracts.ts'
import { downloadExport, Feedback, message, Modal } from './common.tsx'

export function ExportButton({
  personal,
  limited,
  person,
  portalOffice,
}: {
  portalOffice?: { office_id: string; office_name: string }
  personal?: boolean
  limited?: boolean
  person?: Patient
}) {
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const scope = personal ? 'self' : person ? 'patient' : limited ? 'practice' : 'office'
  const title = personal
    ? 'Baixar meus dados'
    : person
      ? 'Exportar dados de ' + person.name
      : limited
        ? 'Exportar meus pacientes'
        : 'Exportar consultório'
  const subtitle = personal
    ? portalOffice ? 'Apenas seus dados em ' + portalOffice.office_name + '.' : 'Apenas seus dados neste consultório.'
    : person
      ? person.name + ' · ' + person.email
      : limited
        ? 'Todos os pacientes sob sua responsabilidade.'
        : 'Todos os pacientes do consultório, inclusive de outros profissionais, independentemente dos filtros.'
  async function submit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault()
    if (pending) return
    const form = e.currentTarget
    const password = String(new FormData(form).get('password'))
    form.reset()
    setPending(true)
    setError('')
    try {
      await downloadExport(scope, password, person?.id, portalOffice?.office_id)
      setOpen(false)
    } catch (e) {
      setError(message(e))
    } finally {
      setPending(false)
    }
  }
  return (
    <>
      <button
        type="button"
        className="secondary"
        aria-label={title}
        title={title}
        onClick={() => {
          setError('')
          setOpen(true)
        }}
      >
        <Download size={16} />
        {!person && title}
      </button>
      {open &&
        createPortal(
          <Modal
            title={person ? 'Exportar paciente' : title}
            subtitle={subtitle}
            pending={pending}
            close={() => setOpen(false)}
          >
            <form onSubmit={submit}>
              <p>
                O arquivo JSON inclui cadastro, sessões e solicitações de reagendamento
                {limited ? '' : ' e o extrato financeiro'}. Guarde a cópia em um dispositivo
                privado.
              </p>
              <div className="field">
                <label htmlFor="export-password">Senha atual</label>
                <input
                  id="export-password"
                  type="password"
                  name="password"
                  required
                  autoComplete="current-password"
                  maxLength={128}
                  disabled={pending}
                />
              </div>
              <Feedback error={error} />
              <div className="actions">
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setOpen(false)}
                  disabled={pending}
                >
                  Cancelar
                </button>
                <button className="primary" disabled={pending}>
                  {pending ? 'Preparando…' : 'Confirmar e baixar'}
                </button>
              </div>
            </form>
          </Modal>,
          document.body,
        )}
    </>
  )
}

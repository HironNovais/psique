import { useState } from 'react'
import { ArrowUpRight, Building2 } from 'lucide-react'
import type { OfficeSettings } from '../contracts.ts'
import { clinicAbout, type ClinicSettings } from '../directory-contract.ts'
import { api, Feedback, message } from './common.tsx'
import { useToast } from './toast.tsx'
import './clinic-profile.css'

type Props = {
  profile: ClinicSettings
  brand: OfficeSettings
  pendingBrand: boolean
  onSave: (profile: ClinicSettings) => void
}
type Action = 'draft' | 'publish' | 'hide'

export function ClinicEditor({ profile, brand, pendingBrand, onSave }: Props) {
  const notify = useToast()
  const [about, select] = useState(profile.about)
  const [cover, preview] = useState(profile.cover)
  const [upload, setUpload] = useState<{ type: string; content: string } | null>()
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [consentRevision, setConsentRevision] = useState<number | null>(null)
  const consent = consentRevision === brand.revision
  const authorize = (checked: boolean) => setConsentRevision(checked ? brand.revision : null)
  const active = !!(profile.published && profile.team_count && brand.title)
  const canPublish = !!(brand.title && !pendingBrand && profile.team_count && about)
  async function pick(file: File) {
    if (busy) return
    authorize(false)
    fail('')
    if (
      !file.size ||
      file.size > 524288 ||
      !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)
    ) {
      fail('Escolha uma foto da clínica em PNG, JPEG ou WebP de até 512 KiB.')
      return
    }
    wait(true)
    try {
      const content = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result).split(',')[1])
        reader.onerror = reject
        reader.readAsDataURL(file)
      })
      const image = { type: file.type, content }
      const result = await api<{ cover: string }>('settings/clinic/preview', image)
      preview(result.cover)
      setUpload(image)
    } catch (e) {
      fail(message(e))
    } finally {
      wait(false)
    }
  }
  async function save(action: Action) {
    if (busy || (action === 'publish' && (!canPublish || !consent))) return
    wait(true)
    fail('')
    try {
      const result = await api<ClinicSettings>(
        'settings/clinic',
        action === 'hide'
          ? { action }
          : {
              action,
              revision: profile.revision,
              settings_revision: brand.revision,
              about,
              cover: upload,
            },
        'PUT',
      )
      onSave(result)
      if (action !== 'hide') {
        preview(result.cover)
        select(result.about)
        setUpload(undefined)
      }
      notify(
        action === 'publish'
          ? 'Página publicada.'
          : action === 'hide'
            ? 'Página retirada.'
            : 'Rascunho salvo.',
      )
    } catch (e) {
      fail(message(e))
    } finally {
      authorize(false)
      wait(false)
    }
  }
  return (
    <section className="card practiceCard clinicEditor" aria-label="Página pública do consultório">
      <div className="clinicEditorTitle">
        <h2>Página pública do consultório</h2>
        <span>{active ? 'Publicada' : profile.published ? 'Exibição suspensa' : 'Privada'}</span>
      </div>
      <p>
        A página mostra a marca do consultório e os perfis autorizados da equipe. Cada profissional
        decide se deseja aparecer em <a href="/painel/perfil">Meu perfil</a>.
      </p>
      {profile.published && (
        <div className="clinicActions">
          {active && (
            <a
              className="button"
              href={'/consultorios/' + profile.slug}
              target="_blank"
              rel="noopener noreferrer"
            >
              Abrir página <ArrowUpRight size={18} />
            </a>
          )}
          <button type="button" disabled={busy} onClick={() => save('hide')}>
            Retirar página do ar
          </button>
        </div>
      )}
      <div className="clinicEditorFields">
        <fieldset disabled={busy} className="practiceFields">
          <legend>Apresentação</legend>
          {Object.entries(clinicAbout).map(([key, label]) => (
            <label className="preference" key={key}>
              <input
                type="radio"
                name="clinic-intro"
                checked={about === key}
                onChange={() => {
                  select(key as keyof typeof clinicAbout)
                  authorize(false)
                }}
              />
              {label}
            </label>
          ))}
          <label>
            Foto de capa
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file) void pick(file)
              }}
            />
          </label>
          <p>
            Use uma imagem horizontal sem pacientes ou documentos visíveis. PNG, JPEG ou WebP
            estático de até 512 KiB e 2048 × 2048 px.
          </p>
          {cover && (
            <button
              type="button"
              onClick={() => {
                setUpload(null)
                preview(null)
                authorize(false)
                fail('')
              }}
            >
              Remover capa
            </button>
          )}
        </fieldset>
        <div className="clinicHero" data-palette={brand.palette}>
          {cover && (
            <img
              className="clinicCover"
              src={'data:image/webp;base64,' + cover}
              alt="Prévia da capa"
            />
          )}
          <div className="clinicIntro">
            {brand.logo ? (
              <img className="clinicLogo" alt="" src={'data:image/webp;base64,' + brand.logo} />
            ) : (
              <span className="clinicLogo">
                <Building2 size={24} />
              </span>
            )}
            <div>
              <h3>{brand.title || 'Nome do consultório'}</h3>
              {about && <p>{clinicAbout[about]}</p>}
              <small>
                {profile.team_count === 1
                  ? '1 perfil autorizado'
                  : profile.team_count + ' perfis autorizados'}
              </small>
            </div>
          </div>
        </div>
      </div>
      {(pendingBrand || !brand.title) && (
        <p>Salve o nome de exibição e a marca em Configurações antes de publicar.</p>
      )}
      {!profile.team_count && (
        <p>
          É preciso que pelo menos uma pessoa da equipe publique o perfil e marque a opção de
          aparecer no consultório.
        </p>
      )}
      {profile.published && (
        <p>Salvar como rascunho retira a página do ar. Os perfis individuais continuam na busca.</p>
      )}
      <label className="preference">
        <input
          type="checkbox"
          disabled={!canPublish || busy}
          checked={canPublish && consent}
          onChange={(e) => authorize(e.target.checked)}
        />
        Autorizo a publicação da marca, da apresentação e da capa do consultório.
      </label>
      <Feedback error={error} />
      <div className="clinicActions">
        <button type="button" disabled={busy} onClick={() => save('draft')}>
          Salvar rascunho
        </button>
        <button
          className="primary"
          type="button"
          disabled={busy || !consent || !canPublish}
          onClick={() => save('publish')}
        >
          Publicar página
        </button>
      </div>
    </section>
  )
}

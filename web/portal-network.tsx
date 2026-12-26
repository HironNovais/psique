import { ArrowLeft, Building2, ChevronRight, Search, Stethoscope } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { PortalOffice, PortalSession, CountedPage } from '../contracts.ts'
import { modeLabels } from '../server/patient-options.ts'
import { usePages } from './paging.ts'
import { ListPager } from './list-pager.tsx'
import { ClinicProfile } from './clinic-profile.tsx'
import { initials } from './common.tsx'
import { ReportProfile } from './verification.tsx'

const day = (iso: string) => iso.split('-').reverse().join('/')
const attended = (office: PortalOffice) => office.professionals.filter((p) => p.completed > 0)
const visits = (office: PortalOffice) =>
  attended(office).reduce((count, p) => count + p.completed, 0)
function lastVisit(office: PortalOffice) {
  return attended(office)
    .map((p) => p.last_date)
    .sort()
    .at(-1)
}

function ClinicImage({ office }: { office: PortalOffice }) {
  const logo = office.appearance?.logo
  return logo ? (
    <img
      className="networkLogo"
      alt=""
      src={'data:image/webp;base64,' + logo}
      width={54}
      height={54}
    />
  ) : (
    <span className="networkLogo">
      <Building2 aria-hidden="true" size={24} />
    </span>
  )
}

function ProfessionalAvatar({ person }: { person: PortalOffice['professionals'][number] }) {
  const [unavailable, setUnavailable] = useState<string>()
  const photo = person.photo
  if (!photo || unavailable === photo) {
    return (
      <span className="avatar" aria-hidden="true">
        {initials(person.name)}
      </span>
    )
  }
  return (
    <img
      className="avatar"
      width={48}
      height={48}
      loading="lazy"
      alt=""
      src={photo}
      onError={() => setUnavailable(photo)}
    />
  )
}

function CompletedSessions({ office, professional }: { office: string; professional: string }) {
  const list = usePages<PortalSession, CountedPage<PortalSession>>(
    'portal/sessions/page',
    {
      filter: 'completed',
      office_id: office,
      professional_id: professional,
      limit: 50,
    },
    0,
    true,
  )
  return (
    <div className="providerSessions">
      {list.data?.items.map((item) => (
        <div className="row" key={item.id}>
          <strong>
            {day(item.date)} · {item.time}
            {item.zone && ' (' + item.zone + ')'}
          </strong>
          <small>
            {modeLabels[item.mode]} · {item.duration} minutos
          </small>
        </div>
      ))}
      {list.data?.total === 0 && <p>Nenhuma sessão realizada.</p>}
      {(list.pending || list.error || list.data?.next_cursor) && (
        <ListPager
          size={list.data?.items.length ?? 0}
          total={list.data?.total}
          matching={list.data?.matching}
          pending={list.pending}
          error={list.error}
          more={!!list.data?.next_cursor}
          refresh={list.refresh}
          next={list.next}
        />
      )}
    </div>
  )
}

function History({ offices }: { offices: PortalOffice[] }) {
  const [expanded, expand] = useState<string>()
  const professionals = offices
    .flatMap((office) => attended(office).map((person) => ({ office, person })))
    .sort((a, b) => b.person.last_date.localeCompare(a.person.last_date))
  if (!professionals.length)
    return (
      <p className="card networkEmpty">
        Aqui aparecerão os profissionais com quem você já realizou sessões.
      </p>
    )
  return (
    <div className="networkHistory">
      {professionals.map(({ office, person }) => {
        const id = office.office_id + ':' + person.professional_id
        const open = expanded === id
        return (
          <article key={id} className="card providerCard">
            <div className="person">
              <ProfessionalAvatar person={person} />
              <div>
                <h3>{person.name}</h3>
                {person.crp && <small>CRP {person.crp}</small>}
                {office.office_name !== person.name && <small>{office.office_name}</small>}
              </div>
            </div>
            <div className="providerCount">
              <strong>
                {person.completed === 1
                  ? '1 sessão realizada'
                  : person.completed + ' sessões realizadas'}
              </strong>
              <small>Última em {day(person.last_date)}</small>
            </div>
            <div className="providerLinks">
              <button
                type="button"
                className="secondary"
                aria-expanded={open}
                onClick={() => expand(open ? undefined : id)}
              >
                {open ? 'Ocultar sessões' : 'Ver sessões'}
              </button>
              {person.slug && (
                <a
                  className="button secondary"
                  href={'/psicologos/' + encodeURIComponent(person.slug)}
                >
                  Ver perfil
                </a>
              )}
            </div>
            {open && (
              <div className="providerDetails">
                <CompletedSessions
                  office={office.office_id}
                  professional={person.professional_id}
                />
                <ReportProfile
                  portalOffice={office.office_id}
                  professionalId={person.professional_id}
                />
              </div>
            )}
          </article>
        )
      })}
    </div>
  )
}

function FindProfessionals() {
  return (
    <a href="/psicologos" className="button secondary">
      <Search size={17} />
      Encontrar psicólogos
    </a>
  )
}

export function Professionals({ offices }: { offices: PortalOffice[] }) {
  return (
    <>
      <div className="portalTitle row">
        <div>
          <h1>Meus profissionais</h1>
          <p>Seus atendimentos, do mais recente ao mais antigo.</p>
        </div>
        <FindProfessionals />
      </div>
      <History offices={offices} />
      <a className="networkLink" href="/portal/sessoes#realizadas">
        Ver histórico completo de sessões
      </a>
    </>
  )
}

function OfficeDetails({ office, back }: { office: PortalOffice; back: () => void }) {
  const previous = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    previous.current?.focus()
  }, [])
  const history = (
    <section className="officeHistory" aria-label="Histórico de profissionais">
      <h2>Quem já me atendeu</h2>
      <History offices={[office]} />
    </section>
  )
  return (
    <>
      <div className="portalTitle row">
        <button className="secondary" onClick={back} ref={previous}>
          <ArrowLeft size={18} />
          Meus consultórios
        </button>
      </div>
      {office.clinic_slug ? (
        <ClinicProfile slug={office.clinic_slug}>{history}</ClinicProfile>
      ) : (
        <>
          <div className="person">
            <ClinicImage office={office} />
            <div>
              <h1>{office.office_name}</h1>
              <p>Responsável pela ficha · {office.professional}</p>
            </div>
          </div>
          {history}
          <section className="card networkEmpty">
            <h2>Conheça a equipe</h2>
            <p>Este consultório ainda não publicou uma página de equipe.</p>
          </section>
        </>
      )}
    </>
  )
}

export function Offices({ offices }: { offices: PortalOffice[] }) {
  const [chosen, choose] = useState<string>()
  const selected = offices.find((o) => o.office_id === chosen)
  const previous = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (selected) return
    if (previous.current) {
      document.getElementById('clinic-' + previous.current)?.focus()
      previous.current = undefined
    }
  }, [selected])
  if (selected) return <OfficeDetails office={selected} back={() => choose(undefined)} />
  return (
    <>
      <div className="portalTitle row">
        <div>
          <h1>Meus consultórios</h1>
          <p>Abra um consultório para ver quem já atendeu você e conhecer a equipe.</p>
        </div>
        <FindProfessionals />
      </div>
      {offices.length === 0 ? (
        <p className="card networkEmpty">
          Nenhum consultório disponível. Aceite um convite para acompanhar seus atendimentos.
        </p>
      ) : (
        <div className="officeCards">
          {[...offices]
            .sort((a, b) => (lastVisit(b) ?? '').localeCompare(lastVisit(a) ?? ''))
            .map((office) => {
              const total = visits(office)
              const last = lastVisit(office)
              return (
                <button
                  id={'clinic-' + office.office_id}
                  key={office.office_id}
                  className="card officeCard"
                  aria-label={'Abrir ' + office.office_name}
                  onClick={() => {
                    previous.current = office.office_id
                    choose(office.office_id)
                  }}
                >
                  <ClinicImage office={office} />
                  <span className="officeDetails">
                    <strong>{office.office_name}</strong>
                    <small>
                      {last ? 'Última sessão em ' + day(last) : 'Ainda sem sessões realizadas'}
                    </small>
                    <small className="officeVisit">
                      <Stethoscope size={14} />
                      {total
                        ? (total === 1 ? '1 sessão' : total + ' sessões') +
                          ' · ' +
                          (attended(office).length === 1
                            ? '1 profissional'
                            : attended(office).length + ' profissionais')
                        : office.professional === office.office_name
                          ? 'Ficha ativa'
                          : office.professional}
                    </small>
                  </span>
                  <ChevronRight size={18} aria-hidden="true" />
                </button>
              )
            })}
        </div>
      )}
    </>
  )
}

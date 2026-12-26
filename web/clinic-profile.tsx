import { useEffect, useState, type ReactNode } from 'react'
import { ArrowUpRight, Building2, ChevronLeft, ChevronRight, MapPin, Video } from 'lucide-react'
import { clinicAbout, type PublicClinicPage } from '../directory-contract.ts'
import { initials, useData } from './common.tsx'
import './clinic-profile.css'

export default function PublicClinic() {
  const slug = location.pathname.split('/')[2] ?? ''
  return (
    <main className="clinicSite">
      <nav aria-label="Navegação do consultório">
        <a href="/">
          <Building2 size={22} /> Caminos
        </a>
        <a href="/psicologos">
          Encontrar psicólogos <ArrowUpRight size={17} />
        </a>
      </nav>
      <ClinicProfile slug={slug} standalone />
    </main>
  )
}

type Props = { slug: string; children?: ReactNode; standalone?: boolean }
export function ClinicProfile(props: Props) {
  return <Page key={props.slug} {...props} />
}

function Page({ slug, children, standalone }: Props) {
  const [page, turn] = useState(1)
  const valid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(slug)
  const { data, error } = useData<PublicClinicPage>(
    valid ? 'directory/clinics/' + slug + '?page=' + page : null,
    0,
    true,
  )
  useEffect(() => {
    if (standalone) document.title = (data?.title ?? 'Consultório') + ' · Caminos'
    if (data && data.page > data.pages) turn(data.pages)
  }, [standalone, data])
  if (error || !valid)
    return (
      <>
        <p className="clinicStatus" role="status">
          A página deste consultório está indisponível.
        </p>
        {children}
      </>
    )
  if (!data)
    return (
      <>
        <p className="clinicStatus" role="status">
          Carregando consultório…
        </p>
        {children}
      </>
    )
  const Title = standalone ? 'h1' : 'h2'
  return (
    <div className="clinicView">
      <div className="clinicHero" data-palette={data.palette}>
        {data.cover && (
          <img src={data.cover} className="clinicCover" alt={'Capa de ' + data.title} />
        )}
        <div className="clinicIntro">
          {data.logo ? (
            <img className="clinicLogo" alt="" src={'data:image/webp;base64,' + data.logo} />
          ) : (
            <span className="clinicLogo">
              <Building2 size={34} />
            </span>
          )}
          <div>
            <Title>{data.title}</Title>
            <p>{clinicAbout[data.about]}</p>
          </div>
        </div>
      </div>
      {children}
      <section
        className="clinicTeam"
        data-palette={data.palette}
        aria-label="Equipe do consultório"
      >
        <h2>Conheça nossa equipe</h2>
        <p>{data.total === 1 ? '1 perfil público' : data.total + ' perfis públicos'}</p>
        <div className="clinicPeople">
          {data.team.map((person) => (
            <Professional key={person.slug} person={person} />
          ))}
        </div>
        {data.pages > 1 && (
          <nav className="clinicPaging" aria-label="Páginas da equipe">
            <button
              type="button"
              aria-label="Página anterior"
              disabled={page === 1}
              onClick={() => turn(page - 1)}
            >
              <ChevronLeft size={18} />
            </button>
            <span aria-live="polite">
              Página {page} de {data.pages}
            </span>
            <button
              type="button"
              aria-label="Próxima página"
              disabled={page >= data.pages}
              onClick={() => turn(page + 1)}
            >
              <ChevronRight size={18} />
            </button>
          </nav>
        )}
      </section>
    </div>
  )
}

function Professional({ person }: { person: PublicClinicPage['team'][number] }) {
  const [failed, fail] = useState(false)
  const place = person.location
  return (
    <article className="clinicPerson">
      <div>
        {person.photo && !failed ? (
          <img
            src={person.photo}
            alt={'Foto de ' + person.name}
            loading="lazy"
            onError={() => fail(true)}
          />
        ) : (
          <span aria-hidden="true">{initials(person.name.trim())}</span>
        )}
        <div>
          <h3>{person.name}</h3>
          <small>Psicologia · CRP {person.crp}</small>
        </div>
      </div>
      <p>{person.areas.map((a) => a.label).join(' · ')}</p>
      <div className="clinicModes">
        {place && (
          <p>
            <MapPin size={16} />
            {place.district} · {place.city}, {place.uf}
          </p>
        )}
        {person.modes.includes('online') && (
          <p>
            <Video size={16} />
            Atendimento online
          </p>
        )}
      </div>
      <a href={'/psicologos/' + person.slug} aria-label={'Ver perfil de ' + person.name}>
        Ver perfil <ArrowUpRight size={17} />
      </a>
    </article>
  )
}

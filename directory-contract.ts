// Contrato compartilhado. A publicação é uma escolha separada do cadastro clínico.
export type Option = { code: string; label: string }
export type Place = { city: string; city_code: string; uf: string; district: string }
export type DirectoryDraft = {
  about: string
  work: string
  approaches: string[]
  topics: string[]
  audiences: string[]
  languages: string[]
  modes: string[]
  duration: number
  education: { level: string; title: string; year: number }[]
  payment: 'private'
  city_code: string
  district: string
  show_photo: boolean
  show_clinic?: boolean
}
export type PublicEntry = Omit<DirectoryDraft, 'city_code' | 'district' | 'show_photo' | 'show_clinic'> & {
  slug: string
  revision: number
  name: string
  crp: string
  photo: string | null
  areas: Option[]
  location: Place | null
  clinic?: { slug: string; title: string }
}
export const clinicAbout = {
  psychology: 'Atendimento psicológico para diferentes momentos da vida, em um espaço de acolhimento e escuta.',
  development: 'Acompanhamento para quem quer se conhecer melhor e desenvolver novas formas de lidar com o dia a dia.',
  support: 'Cuidado em saúde mental com atenção às relações, às mudanças e aos desafios de cada pessoa.',
  individual: 'Atendimento psicológico individual, respeitando a história, os objetivos e o tempo de cada pessoa.',
}
export type ClinicSettings = {
  slug: string | null
  revision: number
  settings_revision: number
  about: keyof typeof clinicAbout | ''
  cover: string | null
  published: boolean
  team_count: number
  personal: { name: string | null; photo: string | null; revision: number }
}
export type PublicClinicPage = {
  slug: string
  title: string
  logo: string | null
  palette: 'lilac' | 'ocean' | 'forest'
  about: keyof typeof clinicAbout
  cover: string | null
  team: Pick<PublicEntry, 'slug' | 'name' | 'areas' | 'crp' | 'location' | 'modes' | 'photo'>[]
  page: number
  pages: number
  total: number
}
export type DirectorySettings = {
  revision: number
  profile_revision: number
  membership_revision: number
  draft: DirectoryDraft
  preview: PublicEntry
  authorized: boolean
  published: boolean
  blockers: string[]
  has_photo: boolean
}
export const ufs =
  'AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO'.split(' ')
export const durations = [20, 25, 30, 35, 40, 45, 50, 55, 60, 75, 90, 120]
export const directoryLabels: Record<
  | 'approaches'
  | 'topics'
  | 'audiences'
  | 'languages'
  | 'modes'
  | 'education'
  | 'reasons'
  | 'about'
  | 'work'
  | 'courses',
  Record<string, string>
> = {
  about: {
    listening:
      'Ofereço um espaço de escuta para que você possa falar sobre o que está vivendo e sobre o que gostaria de mudar.',
    daily:
      'Trabalho com as questões do dia a dia e com a forma como elas afetam suas relações, escolhas e bem-estar.',
    change:
      'Acompanho pessoas em períodos de mudança, com atenção à história e ao momento de vida de cada uma.',
    development:
      'Meu trabalho se concentra no desenvolvimento e nas relações com a família, a escola e a comunidade.',
    relationships:
      'Acompanho questões ligadas à convivência, à comunicação e aos vínculos afetivos.',
    assessment:
      'Realizo avaliações psicológicas de acordo com a demanda e o contexto de cada pessoa.',
  },
  work: {
    goals:
      'Nas primeiras sessões, conversamos sobre o que motivou a procura e combinamos os objetivos do acompanhamento.',
    reflection:
      'Ao longo dos encontros, exploramos como experiências anteriores se relacionam com situações do presente.',
    routine:
      'Podemos combinar atividades entre as sessões para observar situações do cotidiano e experimentar novas formas de lidar com elas.',
    family:
      'Quando adequado, incluo momentos de orientação à família ou aos responsáveis no acompanhamento.',
  },
  courses: {
    psychology: 'Psicologia',
    clinical: 'Psicologia clínica',
    health: 'Psicologia da saúde',
    social: 'Psicologia social',
    education: 'Psicologia escolar e educacional',
    hospital: 'Psicologia hospitalar',
    development: 'Psicologia do desenvolvimento',
    cognitive: 'Psicologia cognitiva',
    evaluation: 'Avaliação psicológica',
    neuro: 'Neuropsicologia',
    child: 'Psicologia infantil',
    cbt: 'Terapia cognitivo-comportamental',
    psychoanalysis: 'Psicanálise',
    gestalt: 'Gestalt-terapia',
    systemic: 'Terapia sistêmica',
    family: 'Terapia de casal e família',
    humanistic: 'Psicologia humanista',
    behavior: 'Análise do comportamento',
    mindfulness: 'Atenção plena',
    act: 'Terapia de aceitação e compromisso',
    mental_health: 'Saúde mental',
    organization: 'Psicologia organizacional e do trabalho',
    neuroscience: 'Neurociências',
    sports: 'Psicologia do esporte',
    gerontology: 'Gerontologia',
    bereavement: 'Luto e perdas',
    trauma: 'Trauma psicológico',
    child_assessment: 'Avaliação cognitiva infantil',
  },
  approaches: {
    cbt: 'Terapia cognitivo-comportamental (TCC)',
    psychoanalysis: 'Psicanálise',
    gestalt: 'Gestalt-terapia',
    humanistic: 'Humanista',
    systemic: 'Sistêmica',
    act: 'Terapia de aceitação e compromisso (ACT)',
    analytical: 'Psicologia analítica',
    behavioral: 'Análise do comportamento',
    existential: 'Existencial',
    psychodynamic: 'Psicodinâmica',
    person_centered: 'Abordagem centrada na pessoa',
    schema: 'Terapia do esquema',
    dbt: 'Terapia comportamental dialética (DBT)',
    psychodrama: 'Psicodrama',
  },
  topics: {
    adolescence: 'Adolescência',
    anxiety: 'Ansiedade',
    learning: 'Aprendizagem',
    attention: 'Atenção',
    self_knowledge: 'Autoconhecimento',
    self_esteem: 'Autoestima',
    career: 'Carreira',
    communication: 'Comunicação',
    depression: 'Depressão',
    aging: 'Envelhecimento',
    choices: 'Escolhas',
    burnout: 'Esgotamento',
    stress: 'Estresse',
    family: 'Família',
    childhood: 'Infância',
    grief: 'Luto',
    parenting: 'Parentalidade',
    relationships: 'Relacionamentos',
    sleep: 'Sono',
    work: 'Trabalho',
    trauma: 'Trauma',
    emotions: 'Regulação emocional',
    sexuality: 'Sexualidade',
    changes: 'Mudanças de vida',
    assessment: 'Avaliação psicológica',
  },
  audiences: {
    children: 'Crianças',
    teens: 'Adolescentes',
    adults: 'Adultos',
    seniors: 'Idosos',
    couples: 'Casais',
    families: 'Famílias',
  },
  languages: {
    pt: 'Português',
    en: 'Inglês',
    es: 'Espanhol',
    de: 'Alemão',
    fr: 'Francês',
    it: 'Italiano',
    ja: 'Japonês',
    libras: 'Libras',
    zh: 'Mandarim',
    ar: 'Árabe',
    ko: 'Coreano',
  },
  modes: { online: 'Online', in_person: 'Presencial' },
  education: {
    degree: 'Graduação',
    postgraduate: 'Pós-graduação',
    masters: 'Mestrado',
    doctorate: 'Doutorado',
    course: 'Formação complementar',
    residency: 'Residência',
  },
  reasons: {
    first_visit: 'Iniciar acompanhamento',
    availability: 'Consultar disponibilidade',
    fees: 'Consultar valores',
    service_info: 'Conhecer o atendimento',
    other: 'Outro assunto',
  },
}
export function publicationIssues(
  d: DirectoryDraft,
  year = new Date().getFullYear(),
): Record<string, string> {
  const issues: Record<string, string> = {}
  if (!Object.hasOwn(directoryLabels.about, d.about)) issues.about = 'Escolha sua apresentação.'
  if (d.work && !Object.hasOwn(directoryLabels.work, d.work))
    issues.work = 'Confira o texto selecionado.'
  for (const k of ['approaches', 'topics', 'languages', 'audiences', 'modes'] as const) {
    if (!d[k].length) issues[k] = 'Marque pelo menos uma opção.'
    else if (
      d[k].length > 10 ||
      new Set(d[k]).size !== d[k].length ||
      d[k].some((v) => !Object.hasOwn(directoryLabels[k], v))
    )
      issues[k] = 'Confira as opções selecionadas (até 10).'
  }
  if (!durations.includes(d.duration)) issues.duration = 'Escolha uma duração.'
  if (d.modes.includes('in_person')) {
    if (!/^\d{7}$/.test(d.city_code)) issues.city_code = 'Selecione o município.'
    if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} .’\u0027-]{1,79}$/u.test(d.district.trim()))
      issues.district = 'Informe apenas o bairro, sem endereço completo.'
  } else if (d.city_code || d.district)
    issues.city_code = 'Remova a localização no atendimento exclusivamente online.'
  if (
    !d.education.length ||
    d.education.length > 8 ||
    d.education.some(
      (x) =>
        !Object.hasOwn(directoryLabels.education, x.level) ||
        !Object.hasOwn(directoryLabels.courses, x.title) ||
        (x.level === 'degree' && x.title !== 'psychology') ||
        !Number.isInteger(x.year) ||
        x.year < 1900 ||
        x.year > year,
    )
  )
    issues.education =
      'Complete a formação, o nível e o ano de conclusão. Inclua de 1 a 8 formações.'
  return issues
}

// Persist stable machine codes; Portuguese labels are presentation only.
export const maritalLabels = {
  single: 'Solteiro(a)',
  married: 'Casado(a)',
  stable_union: 'União estável',
  separated: 'Separado(a)',
  divorced: 'Divorciado(a)',
  widowed: 'Viúvo(a)',
  other: 'Outro',
} as const
export const educationLabels = {
  none: 'Sem escolaridade',
  elementary_incomplete: 'Fundamental incompleto',
  elementary_complete: 'Fundamental completo',
  secondary_incomplete: 'Médio incompleto',
  secondary_complete: 'Médio completo',
  technical: 'Técnico',
  higher_incomplete: 'Superior incompleto',
  higher_complete: 'Superior completo',
  postgraduate: 'Pós-graduação',
  masters: 'Mestrado',
  doctorate: 'Doutorado',
  other: 'Outro',
} as const
export const maritalStatuses = Object.keys(maritalLabels) as (keyof typeof maritalLabels)[]
export const educationLevels = Object.keys(educationLabels) as (keyof typeof educationLabels)[]

export const frequencyLabels = { weekly: 'Semanal', biweekly: 'Quinzenal', single: 'Avulsa' } as const
export const modeLabels = { online: 'Online', in_person: 'Presencial' } as const

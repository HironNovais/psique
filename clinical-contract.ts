import { z } from 'zod'

// Stable field codes from the approved compact reference; no user-defined keys.
export const clinicalDocuments = [
  { code: 'DECLARATION', label: 'Declaração' }, { code: 'REPORT', label: 'Relatório' },
  { code: 'ATTESTATION', label: 'Atestado' },
] as const
export type ClinicalDocument = typeof clinicalDocuments[number]['code']
export const clinicalChoices = {
  type: { INITIAL: 'Avaliação inicial', FOLLOW_UP: 'Acompanhamento', REASSESSMENT: 'Reavaliação', CLOSING: 'Encerramento' },
  mode: { IN_PERSON: 'Presencial', ONLINE: 'Online' },
  freq: { WEEKLY: 'Semanal', BIWEEKLY: 'Quinzenal', MONTHLY: 'Mensal', ON_DEMAND: 'Sob demanda' },
  quality: { POOR: 'Ruim', FAIR: 'Regular', GOOD: 'Boa', VERY_GOOD: 'Muito boa' },
  appetite: { REDUCED: 'Reduzido', USUAL: 'Habitual', INCREASED: 'Aumentado', VARIABLE: 'Variável' },
  mood: { STABLE: 'Estável', OSCILLATING: 'Oscilante', LOW: 'Rebaixado', ELEVATED: 'Elevado' },
  energy: { LOW: 'Baixa', MODERATE: 'Moderada', GOOD: 'Boa' },
  focus: { IMPAIRED: 'Prejudicada', VARIABLE: 'Variável', PRESERVED: 'Preservada' },
  engage: { ACTIVE: 'Ativa', PARTIAL: 'Parcial', RESERVED: 'Reservada' },
  theme: { SLEEP_ROUTINE: 'Sono e rotina', WORK: 'Trabalho', RELATIONSHIPS: 'Relações pessoais', SELF_CARE: 'Autocuidado', DEMAND_ASSESSMENT: 'Avaliação da demanda', GOAL_REVIEW: 'Revisão de objetivos' },
  intervention: { LISTENING: 'Escuta e acolhimento', PSYCHOEDUCATION: 'Psicoeducação', RECORD_REVIEW: 'Revisão de registros', ROUTINE_PLANNING: 'Planejamento de rotina', PROBLEM_SOLVING: 'Resolução de problemas', GOAL_REVIEW: 'Revisão de metas' },
  progress: { INITIAL: 'Avaliação inicial', IMPROVED: 'Melhora', STABLE: 'Estabilidade', WORSENED: 'Piora', NOT_ASSESSED: 'Ainda não avaliada' },
  work: { HYBRID: 'Híbrido', IN_PERSON: 'Presencial', REMOTE: 'Remoto', NOT_APPLICABLE: 'Não se aplica' },
  school: { ELEMENTARY: 'Fundamental', SECONDARY: 'Médio', HIGHER_INCOMPLETE: 'Superior incompleto', HIGHER_COMPLETE: 'Superior completo', POSTGRADUATE: 'Pós-graduação' },
  home: { FAMILY: 'Com familiares', ALONE: 'Sozinha', PARTNER: 'Com companheiro(a)', SHARED: 'Compartilhada' },
  support: { PRESENT: 'Presente', PARTIAL: 'Parcial', ABSENT: 'Ausente', NOT_ASSESSED: 'Não avaliada' },
  origin: { SPONTANEOUS: 'Espontânea', REFERRAL: 'Encaminhamento', RECOMMENDATION: 'Indicação' },
  onset: { UP_TO_MONTH: 'Até 1 mês', ONE_TO_THREE: '1 a 3 meses', THREE_TO_SIX: '3 a 6 meses', SIX_TO_TWELVE: '6 a 12 meses', OVER_YEAR: 'Mais de 1 ano' },
  before: { YES: 'Sim', NO: 'Não', NOT_INFORMED: 'Não informado' },
  follow: { NONE_REPORTED: 'Nenhum relatado', MEDICAL: 'Médico', NUTRITION: 'Nutrição', MULTIPROFESSIONAL: 'Multiprofissional', NOT_INFORMED: 'Não informado' },
  allergy: { NONE_REPORTED: 'Nenhuma relatada', REPORTED: 'Relatada', NOT_ASSESSED: 'Não avaliado' },
  med: { NONE_REPORTED: 'Não relatado', REPORTED: 'Uso relatado', NOT_ASSESSED: 'Não avaliado' },
  exercise: { NONE: 'Sem prática', ONE_TWO: '1 a 2 dias/semana', THREE_FOUR: '3 a 4 dias/semana', FIVE_SEVEN: '5 a 7 dias/semana' },
  coffee: { NONE: 'Não consome', OCCASIONAL: 'Ocasional', DAILY: 'Diária', NOT_INFORMED: 'Não informado' },
  adherence: { DONE: 'Realizado', PARTIAL: 'Parcialmente realizado', NOT_DONE: 'Não realizado', NOT_APPLICABLE: 'Não se aplica' },
  goalstate: { DEFINED: 'Definida', IN_PROGRESS: 'Em andamento', UNDER_REVIEW: 'Em revisão', ACHIEVED: 'Alcançada', SUSPENDED: 'Suspensa' },
  referral: { NONE: 'Sem encaminhamento', NUTRITION: 'Nutrição', PSYCHIATRY: 'Psiquiatria', MEDICAL: 'Clínica médica', OTHER_SERVICE: 'Outro serviço' },
  continue: { MAINTAIN: 'Manter acompanhamento', REASSESS: 'Reavaliar plano', END: 'Encerrar acompanhamento', PAUSE: 'Pausar' },
  outcome: { DISCHARGE: 'Alta', INTERRUPTION: 'Interrupção', TRANSFER: 'Transferência' },
} as const
export const occupationCatalog = [
  {id:'ANALYST_PROJECTS',label:'Analista de projetos'}, {id:'STUDENT',label:'Estudante'}, {id:'SELF_EMPLOYED',label:'Autônoma'}, {id:'UNEMPLOYED',label:'Sem ocupação atual'}, {id:'NOT_INFORMED',label:'Não informada'},
  {id:'ADMINISTRATION',label:'Administração e gestão'}, {id:'AGRICULTURE',label:'Agricultura e pesca'}, {id:'ART_CULTURE',label:'Arte, cultura e comunicação'}, {id:'COMMERCE',label:'Comércio e vendas'}, {id:'CONSTRUCTION',label:'Construção e manutenção'}, {id:'EDUCATION',label:'Educação'}, {id:'ENGINEERING',label:'Engenharia e arquitetura'}, {id:'FINANCE',label:'Finanças e contabilidade'}, {id:'HEALTH',label:'Saúde'}, {id:'DOMESTIC_CARE',label:'Trabalho doméstico e cuidado'}, {id:'INDUSTRY',label:'Indústria e produção'}, {id:'LAW_PUBLIC',label:'Direito e serviço público'}, {id:'LOGISTICS',label:'Logística e transporte'}, {id:'TECHNOLOGY',label:'Tecnologia e informática'}, {id:'SERVICES',label:'Serviços e atendimento'}, {id:'RETIRED',label:'Aposentada'}, {id:'OTHER',label:'Outra ocupação'},
] as const
const textKeys = ['report','response','agreed','demand','impact','background','allergyText','medText','daily','resources','goal','goal2','plan','indicator'] as const
const numericKeys = ['length','kg','cm','sleep','wake','stress','worry','rest','well'] as const
const dateKeys = ['nextdate','reviewdate'] as const
export type ClinicalValues = { [K in keyof typeof clinicalChoices]: keyof typeof clinicalChoices[K] | null } & { [K in typeof textKeys[number] | typeof dateKeys[number] | 'job']:string|null } & { [K in typeof numericKeys[number]]:number|null } & {doc:ClinicalDocument[]|null}
export type ClinicalKey = keyof ClinicalValues
export type ClinicalField = { key:ClinicalKey; label:string; span:number; kind:'choice'|'text'|'number'|'scale'|'date'|'documents'|'occupation'; options?:readonly {code:string,label:string}[]; unit?:string; min?:number; max?:number; integer?:boolean; limit?:number }
const choice = (key:keyof typeof clinicalChoices,label:string,span:number):ClinicalField=>({key,label,span,kind:'choice',options:Object.entries(clinicalChoices[key]).map(([code,label])=>({code,label}))})
const narrative = (key:typeof textKeys[number],label:string,span:number):ClinicalField=>({key,label,span,kind:'text',limit:key==='allergyText'||key==='medText'?1000:4000})
const numeric = (key:typeof numericKeys[number],label:string,span:number,unit:string,min:number,max:number,integer=false):ClinicalField=>({key,label,span,kind:'number',unit,min,max,integer})
const scale=(key:'stress'|'worry'|'rest'|'well',label:string):ClinicalField=>({key,label,span:3,kind:'scale',unit:'/ 10',min:0,max:10,integer:true})
const date=(key:typeof dateKeys[number],label:string):ClinicalField=>({key,label,span:4,kind:'date'})
export const clinicalGroups:readonly {tab:number;title:string;icon:string;aux?:string;fields:readonly ClinicalField[]}[]=[
  {tab:0,title:'Atendimento',icon:'cal',fields:[choice('type','Tipo de consulta',3),choice('mode','Modalidade',3),numeric('length','Duração',2,'min',1,480,true),choice('freq','Frequência',4)]},
  {tab:0,title:'Medidas e rotina',icon:'pulse',aux:'Relato do paciente · Opcional',fields:[numeric('kg','Peso',2,'kg',0.01,999),numeric('cm','Altura',2,'cm',0.01,300),numeric('sleep','Sono por noite',2,'h',0,24),numeric('wake','Despertares',2,'vezes',0,100,true),choice('quality','Qualidade do sono',2),choice('appetite','Apetite',2)]},
  {tab:0,title:'Percepção da semana',icon:'heart',aux:'Autoavaliação de 0 a 10',fields:[choice('mood','Humor',3),choice('energy','Energia',3),choice('focus','Concentração',3),choice('engage','Participação',3),scale('stress','Estresse'),scale('worry','Preocupação'),scale('rest','Descanso'),scale('well','Bem-estar')]},
  {tab:0,title:'Evolução da sessão',icon:'pen',fields:[choice('theme','Tema principal',4),choice('intervention','Intervenção principal',4),choice('progress','Evolução percebida',4),narrative('report','Relato do paciente',6),narrative('response','Intervenção e resposta',6),narrative('agreed','Combinado até a próxima sessão',12)]},
  {tab:1,title:'Identificação e contexto',icon:'user',fields:[{key:'job',label:'Ocupação',span:4,kind:'occupation'},choice('work','Regime de trabalho',4),choice('school','Escolaridade',4),choice('home','Moradia',4),choice('support','Rede de apoio',4),choice('origin','Origem da procura',4)]},
  {tab:1,title:'Demanda e história',icon:'book',aux:'Informações do acolhimento inicial',fields:[narrative('demand','Motivo da procura',6),narrative('impact','Impacto nas atividades',6),choice('onset','Início relatado',4),choice('before','Psicoterapia anterior',4),choice('follow','Outro acompanhamento',4),narrative('background','Contexto familiar e social relevante',12)]},
  {tab:1,title:'Saúde e hábitos relatados',icon:'pulse',fields:[choice('allergy','Alergias',3),choice('med','Uso de medicação',3),choice('exercise','Atividade física',3),choice('coffee','Cafeína',3),narrative('allergyText','Alergias relatadas',6),narrative('medText','Medicamentos em uso relatados',6),narrative('daily','Rotina e hábitos',6),narrative('resources','Recursos pessoais e interesses',6)]},
  {tab:2,title:'Objetivos do acompanhamento',icon:'goal',fields:[narrative('goal','Objetivo principal',6),narrative('goal2','Objetivo complementar',6),choice('adherence','Combinado anterior',6),choice('goalstate','Situação da meta principal',6)]},
  {tab:2,title:'Continuidade do cuidado',icon:'cal',fields:[date('nextdate','Retorno previsto'),choice('referral','Encaminhamento',4),choice('continue','Conduta',4),narrative('plan','Próxima sessão',6),narrative('indicator','Critério de acompanhamento',6),date('reviewdate','Revisão do plano'),choice('outcome','Motivo do encerramento',4),{key:'doc',label:'Documentos emitidos',span:8,kind:'documents',options:clinicalDocuments}]},
]
export const clinicalFields=clinicalGroups.flatMap(g=>g.fields)
export const clinicalContextKeys=clinicalGroups.filter(g=>g.tab===1).flatMap(g=>g.fields.map(f=>f.key))
export const clinicalGoalKeys=['goal','goal2'] as const
export const clinicalSessionKeys=clinicalFields.map(f=>f.key).filter(k=>!clinicalContextKeys.includes(k)&&!clinicalGoalKeys.some(x=>x===k))
export function emptyClinicalValues():ClinicalValues {return Object.fromEntries(clinicalFields.map(f=>[f.key,null])) as ClinicalValues}
const civilDate=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>{const d=new Date(v+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===v&&v.slice(0,4)!=='0000'},'Data inválida')
const fieldSchema=(f:ClinicalField):z.ZodType=>{
  if(f.kind==='choice')return z.enum(f.options!.map(o=>o.code) as [string,...string[]]).nullable()
  if(f.kind==='occupation')return z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/).nullable()
  if(f.kind==='documents')return z.array(z.enum(['DECLARATION','REPORT','ATTESTATION'])).max(3).refine(v=>new Set(v).size===v.length,'Documento duplicado').transform(v=>clinicalDocuments.map(d=>d.code).filter(d=>v.includes(d))).nullable()
  if(f.kind==='date')return civilDate.nullable()
  if(f.kind==='text')return z.string().max(f.limit!).refine(v=>!v.includes('\u0000'),'Texto inválido').nullable()
  return z.number().finite().min(f.min!).max(f.max!).refine(v=>f.integer?Number.isInteger(v):Math.abs(v*100-Math.round(v*100))<1e-7,'Precisão inválida').nullable()
}
export const clinicalValuesSchema=z.strictObject(Object.fromEntries(clinicalFields.map(f=>[f.key,fieldSchema(f)]))).superRefine((v,ctx)=>{for(const [p,child] of [['allergy','allergyText'],['med','medText'],['continue','outcome']] as const){if(v[p]!==(p==='continue'?'END':'REPORTED')&&v[child]!==null)ctx.addIssue({code:'custom',path:[child],message:'Campo não se aplica'})}}) as unknown as z.ZodType<ClinicalValues>
export const clinicalSaveSchema=z.strictObject({revision:z.number().int().min(0).max(2147483646),request_id:z.uuid(),version:z.string().regex(/^[a-f0-9]{64}$/),reviewed:z.boolean().optional(),values:clinicalValuesSchema})
export type ClinicalSave=z.infer<typeof clinicalSaveSchema>
export const clinicalAddendumSchema=z.strictObject({request_id:z.uuid(),reason:z.string().trim().min(1).max(1000).refine(s=>!s.includes('\u0000')),text:z.string().trim().min(1).max(4000).refine(s=>!s.includes('\u0000'))})
export function clinicalConsistencyErrors(v:ClinicalValues,date:string):Record<string,string>{const errors:Record<string,string>={};for(const k of dateKeys)if(v[k]&&v[k]!<date)errors[k]='Não pode anteceder a sessão.';return errors}
export function clinicalFinalErrors(v:ClinicalValues,date:string):Record<string,string>{const errors=clinicalConsistencyErrors(v,date);for(const k of ['type','mode','length','demand','goal','response','continue'] as const){if(v[k]===null||typeof v[k]==='string'&&!String(v[k]).trim())errors[k]='Obrigatório para finalizar.'}for(const [on,detail] of [['allergy','allergyText'],['med','medText']] as const)if(v[on]==='REPORTED'&&!v[detail]?.trim())errors[detail]='Obrigatório para finalizar.';if(v.type==='CLOSING'&&v.continue!=='END')errors.continue='Consulta de encerramento exige encerrar acompanhamento.';if(v.continue==='END'){if(!v.outcome)errors.outcome='Obrigatório para finalizar.';for(const k of dateKeys)if(v[k]&&v[k]!>date)errors[k]='Resolva a data futura antes de encerrar.'}return errors}
export type ClinicalAddendum={id:string;author:string;created_at:string;reason:string;text:string}
export type ClinicalVisit={id:string;date:string;time:string;instant:string;number:number|null;status:'DRAFT'|'FINALIZED'|'UNRECORDED'|'INELIGIBLE';revision:number;version:string;occurrence_version:string;appointment_revision:number;can_write:boolean;confirmation_pending:boolean;conflict_fields:ClinicalKey[];origin_values:ClinicalValues|null;job_label:string|null;author:string;professional_label?:string;values:ClinicalValues;context_initial_date:string|null;context_date:string|null;goal_date:string|null;finalized_at:string|null;addenda:ClinicalAddendum[]}
export type ClinicalSummary={id:string;date:string;time:string;instant:string;number:number|null;status:ClinicalVisit['status'];type:ClinicalValues['type'];measures:Pick<ClinicalValues,'kg'|'cm'|'sleep'|'wake'|'stress'|'well'>}
export type ClinicalRecordData={history:ClinicalSummary[];history_total:number;history_next:string|null;indicators:ClinicalSummary[];current_id:string|null;stamp:string;patient:{id:string;name:string;birth_date:string|null;number:string};professional:{id:string;name:string};zone:string;today:string;selected_id:string|null;visits:ClinicalVisit[];occupations:{id:string;label:string;active:boolean}[]}


const statusSchema=z.enum(['DRAFT','FINALIZED','UNRECORDED','INELIGIBLE'])
const clinicalKeySchema=z.enum(clinicalFields.map(f=>f.key) as [ClinicalKey,...ClinicalKey[]])
const dateValue=z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const timeValue=z.string().regex(/^\d{2}:\d{2}$/)
const stampValue=z.string().regex(/^[a-f0-9]{64}$/)
const addendumOutput=z.strictObject({id:z.uuid(),author:z.string(),created_at:z.iso.datetime(),reason:z.string(),text:z.string()})
export const clinicalVisitOutput=z.strictObject({
  id:z.uuid(),date:dateValue,time:timeValue,instant:z.iso.datetime(),number:z.int().positive().nullable(),status:statusSchema,
  revision:z.int().nonnegative(),version:stampValue,occurrence_version:stampValue,appointment_revision:z.int().positive(),
  can_write:z.boolean(),confirmation_pending:z.boolean(),conflict_fields:z.array(clinicalKeySchema),
  origin_values:clinicalValuesSchema.nullable(),job_label:z.string().nullable(),
  author:z.string(),professional_label:z.string(),values:clinicalValuesSchema,
  context_initial_date:dateValue.nullable(),context_date:dateValue.nullable(),goal_date:dateValue.nullable(),finalized_at:z.iso.datetime().nullable(),addenda:z.array(addendumOutput),
})
const clinicalSummaryOutput=z.strictObject({
  id:z.uuid(),date:dateValue,time:timeValue,instant:z.iso.datetime(),number:z.int().positive().nullable(),
  status:statusSchema,type:fieldSchema(clinicalFields.find(f=>f.key==='type')!),
  measures:z.strictObject(Object.fromEntries(['kg','cm','sleep','wake','stress','well'].map(k=>[k,fieldSchema(clinicalFields.find(f=>f.key===k)!)]))),
})
export const clinicalRecordOutput=z.strictObject({
  patient:z.strictObject({id:z.uuid(),name:z.string(),birth_date:dateValue.nullable(),number:z.string()}),
  professional:z.strictObject({id:z.uuid(),name:z.string()}),zone:z.string(),today:dateValue,
  selected_id:z.uuid().nullable(),current_id:z.uuid().nullable(),stamp:stampValue,
  visits:z.array(clinicalVisitOutput).max(1),history:z.array(clinicalSummaryOutput).max(50),
  history_total:z.int().nonnegative(),history_next:z.string().nullable(),indicators:z.array(clinicalSummaryOutput),
  occupations:z.array(z.strictObject({id:z.string(),label:z.string(),active:z.boolean()})),
})
export const clinicalStatusOutput=z.strictObject({stamp:stampValue})

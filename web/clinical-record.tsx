import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api, message } from './common.tsx'
import {
  clinicalGroups, clinicalValuesSchema, clinicalFinalErrors, clinicalConsistencyErrors, emptyClinicalValues, clinicalVisitOutput, clinicalRecordOutput, clinicalStatusOutput,
  type ClinicalValues, type ClinicalVisit, type ClinicalRecordData, type ClinicalSummary,
} from '../clinical-contract.ts'
import {fieldGroups,makeEditor,reconcileEditor,type Editor} from './clinical-editor.ts'
import './clinical-record.css'

type Key = keyof ClinicalValues
type Field = (typeof clinicalGroups)[number]['fields'][number]
type Data = ClinicalRecordData
type Status = 'saved' | 'changed' | 'saving' | 'error' | 'conflict'
type SaveTask = { id: string; version:string; reviewed:boolean; revision: number; request_id: string; values: ClinicalValues; finalize: boolean }
type AddTask = { id: string; request_id: string; reason: string; text: string }
const fields = clinicalGroups.flatMap(g => g.fields)
const measures = ['kg','cm','sleep','wake'] as const
const docTypes = {DECLARATION:'Declaração', REPORT:'Relatório', ATTESTATION:'Atestado'} as const
const docCodes = Object.keys(docTypes) as (keyof typeof docTypes)[]
const deps: Partial<Record<Key,[Key,string]>> = {
  allergyText: ['allergy','REPORTED'], medText: ['med','REPORTED'], outcome:['continue','END'],
}
const tabs = ['Sessão','Anamnese','Plano','Indicadores']
const icons:Record<string,string> = {
  brand:'M12 21C12 12 3 16 3 5c6 0 9 4 9 9M12 21c0-9 9-5 9-16-6 0-9 4-9 9M12 3v3',
  prev:'M15 6l-6 6 6 6',next:'M9 6l6 6-6 6',cmp:'M4 8h16l-4-4M20 16H4l4 4',
  lock:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3',pen:'M4 16 16 4l4 4L8 20l-5 1zM13 7l4 4',
  note:'M5 3h14v18H5zM9 8h6M9 12h6M9 16h4',pulse:'M2 12h5l3-8 4 16 3-8h5',
  user:'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM4 21v-2a8 6 0 0 1 16 0v2',
  goal:'M21 12a9 9 0 1 1-9-9M17 12a5 5 0 1 1-5-5M12 12l8-8m-3 0h3v3',
  chart:'M4 4v16h16M7 15l4-5 4 2 5-7',cal:'M3 5h18v16H3zM7 3v4m10-4v4M3 10h18M8 14h2m4 0h2',
  grid:'M4 5h16M4 10h16M4 15h16M4 20h16',space:'M4 4h16M4 12h16M4 20h16',
  moon:'M20 14A9 9 0 0 1 10 3a9 9 0 1 0 10 11z',check:'M4 13l5 5L20 6',
  book:'M12 6Q8 3 3 5v14q5-2 9 1 4-3 9-1V5q-5-2-9 1v14',
  heart:'M12 21 4 13C-2 6 7 0 12 7 17 0 26 6 20 13z',
}
function Icon({name}:{name:string}) { return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={icons[name]??icons.note}/></svg> }
function civil(date: string|null|undefined, short=false) { if(!date)return '—';const [y,m,d]=date.slice(0,10).split('-');return short?d+'/'+m:d+'/'+m+'/'+y }
function age(date: string|null|undefined,today:string) { if(!date)return null;const a=Number(today.slice(0,4))-Number(date.slice(0,4))-(today.slice(5)<date.slice(5)?1:0);return a>=0?a:null }
function labels(visit:ClinicalVisit,today:string,short=false) { return visit.date===today?'Hoje':civil(visit.date,short) }
function applies(values:ClinicalValues,key:Key) { const p=deps[key];return !p||values[p[0]]===p[1] }
function isMeasure(key:Key) { return (measures as readonly string[]).includes(key) }
function pretty(n:number) { return n.toLocaleString('pt-BR',{maximumFractionDigits:2}) }
function textValue(value: unknown) { return value==null?'':String(value) }
function empty(value:unknown) { return value===null||value===undefined||value==='' }
function options(field:Field,data:Data) {
  if(field.kind==='occupation')return data.occupations.map(o=>({code:o.id,label:o.label}))
  return field.options??[]
}
function format(values:ClinicalValues,field:Field,data:Data,jobLabel?:string|null):string {
  const k=field.key as Key,v=values[k]
  if(!applies(values,k))return 'Não se aplica'
  if(k==='doc')return v===null||v===undefined?'Sem registro':(v as string[]).length?(v as (keyof typeof docTypes)[]).map(code=>docTypes[code]??code).join(' · '):'Nenhum'
  if(empty(v))return 'Sem registro'
  if(field.kind==='date')return civil(String(v))
  if(field.kind==='number'||field.kind==='scale')return pretty(Number(v))+(field.unit?' '+(k==='wake'&&v===1?'vez':field.unit):'')
  if(field.kind==='occupation'&&jobLabel)return jobLabel
  if(field.kind==='choice'||field.kind==='occupation')return options(field,data).find(o=>o.code===v)?.label??'Sem registro'
  return String(v)
}
function sameValues(a:ClinicalValues,b:ClinicalValues) {
  return fields.every(f=>{const k=f.key as Key;return JSON.stringify(a[k])===JSON.stringify(b[k])})
}
function getErrorCode(e:unknown) { return e && typeof e==='object' && 'code' in e ? String(e.code) : '' }
function lostAccess(e:unknown) { return ['unauthenticated','forbidden','not_found'].includes(getErrorCode(e)) }
function editable(visit:ClinicalVisit|undefined) { return !!visit&&visit.can_write }
function numberValue(field:Field,raw:string):{value:number|null;error?:string} {
  if(!raw.trim())return {value:null}
  const valid=field.integer?/^\d{1,3}$/:/^\d{1,3}([.,]\d{1,2})?$/
  const n=Number(raw.replace(',','.'))
  if(!valid.test(raw.trim())||!Number.isFinite(n)||n<(field.min??0)||n>(field.max??999))return {value:null,error:field.integer?'Informe um número inteiro válido.':`Informe um valor ${field.min===0?'de 0':'positivo'} até ${field.max??999}.`}
  return {value:n}
}
function editorErrors(ed:Editor) {
  const errors:Record<string,string>={}
  for(const f of fields) { const k=f.key as Key,raw=ed.raw[k]; if(f.kind==='number'&&raw!==undefined){ const e=numberValue(f,raw).error;if(e)errors[k]=e } }
  const parsed=clinicalValuesSchema.safeParse(ed.values)
  if(!parsed.success)for(const issue of parsed.error.issues){const key=String(issue.path[0]??'');if(fields.some(f=>f.key===key))errors[key]='Valor inválido para este campo.'}
  return errors
}
function unsaved(ed:Editor|null) { return !!ed&&(ed.reviewed||!sameValues(ed.base,ed.values)||Object.keys(editorErrors(ed)).length>0) }
function fieldGroup(k:string) { return clinicalGroups.find(g=>g.fields.some(f=>f.key===k))?.tab??0 }

function MiniChart({visits,field,activeId,small=false}:{visits:ClinicalVisit[];field:Field;activeId:string|null;small?:boolean}) {
  const rows=visits.filter(v=>v.status==='DRAFT'||v.status==='FINALIZED').slice().reverse()
  const multiYear=new Set(rows.map(v=>v.date.slice(0,4))).size>1
  const points=rows.map((v,j)=>({v,j,y:typeof v.values[field.key as Key]==='number'?Number(v.values[field.key as Key]):null}))
  const values=points.flatMap(p=>p.y===null?[]:[p.y]),w=small?160:420,h=small?49:114
  const min=values.length?Math.min(...values):0,max=values.length?Math.max(...values):1
  const x=(j:number)=>rows.length===1?w/2:(small?6:25)+j*(w-(small?12:50))/Math.max(rows.length-1,1)
  const y=(v:number)=>(small?9:23)+(max-v)/(max-min||1)*(small?30:55)
  let path='',connected=false
  for(const p of points){if(p.y===null){connected=false;continue}path+=(connected?'L':'M')+x(p.j)+' '+y(p.y)+' ';connected=true}
  return <svg className={small?'cr-spark':undefined} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={field.label+' ao longo das consultas registradas, em ordem cronológica'}>
    {[0,.5,1].map(r=><path key={r} stroke="#e1dcef" strokeWidth="1" strokeDasharray="3 3" d={`M4 ${y(min+r*(max-min))}H${w-4}`}/>)}
    <path stroke="#7955ed" strokeWidth="2.2" d={path}/>
    {points.map(({v,j,y:val})=><g key={v.id}>
      {!small&&(rows.length<=10||j%Math.ceil(rows.length/10)===0||j===rows.length-1)&&<text x={x(j)} y="105" textAnchor="middle">{multiYear?v.date.slice(8)+'/'+v.date.slice(5,7)+'/'+v.date.slice(2,4):civil(v.date,true)}</text>}
      {val!==null&&<><circle cx={x(j)} cy={y(val)} r={v.id===activeId?4:3} stroke="#7751eb" fill={v.status==='DRAFT'?'#7751eb':'white'}/>{!small&&rows.length<=12&&<text x={x(j)} y={y(val)-10} textAnchor="middle">{pretty(val)}</text>}</>}
    </g>)}
    {!values.length&&<text x={w/2} y={small?26:55} textAnchor="middle" fill="#655e7b" stroke="none" fontSize="11">Sem medidas registradas</text>}
  </svg>
}

function CompareTable({old,current,data,onlyDiff}:{old:ClinicalVisit;current:ClinicalVisit;data:Data;onlyDiff:boolean}) {
  const short=old.date.slice(0,4)===current.date.slice(0,4)
  const groups=clinicalGroups.map(g=>({g,items:g.fields.filter(f=>applies(old.values,f.key as Key)||applies(current.values,f.key as Key)).map(f=>({f,a:format(old.values,f,data,old.job_label),b:format(current.values,f,data,current.job_label)})).filter(r=>!onlyDiff||r.a!==r.b)}))
  return <>
    <div className="cr-notice"><Icon name="cmp"/>{groups.reduce((n,g)=>n+g.items.length,0)} campos · Alterações destacadas em lilás. Cada coluna mostra o registro daquela data.</div>
    <table className="cr-compare-values"><thead><tr><th style={{width:'25%'}}>Campo</th><th>{civil(old.date,short)} · {old.time}</th><th>{labels(current,data.today,short)} · {current.time} {current.status==='DRAFT'?'· Rascunho':''}</th></tr></thead>
      <tbody>{groups.map(({g,items})=>items.length>0?<GroupRows key={g.title} title={g.title} rows={items}/>:null)}</tbody></table>
  </>
}
function GroupRows({title,rows}:{title:string;rows:{f:Field;a:string;b:string}[]}) {
  return <><tr><th colSpan={3}>{title}</th></tr>{rows.map(({f,a,b})=><tr key={f.key} className={a!==b?'cr-changed':undefined}><td>{f.label}</td><td>{a}</td><td>{b}</td></tr>)}</>
}

export default function ClinicalRecord(props:{patientId:string;appointmentId?:string;onBack?:()=>void}) {
  // Replacing the patient/appointment route discards the previous component's in-memory clinical data.
  return <ClinicalSession key={props.patientId+'|'+(props.appointmentId??'')} {...props}/>
}
function ClinicalSession({patientId,appointmentId,onBack}:{patientId:string;appointmentId?:string;onBack?:()=>void}) {
  const path='clinical-records/'+encodeURIComponent(patientId)
  const readPath=path+(appointmentId?'?appointment_id='+encodeURIComponent(appointmentId):'')
  const [data,setData]=useState<Data|null>(null)
  const [loadError,setLoadError]=useState('')
  const [selectedId,setSelectedState]=useState<string|null>(null)
  const selectedRef=useRef<string|null>(null)
  function setSelected(id:string|null){selectedRef.current=id;setSelectedState(id)}
  const [editor,setEditorState]=useState<Editor|null>(null)
  const editorRef=useRef<Editor|null>(null)
  const updateEditor=(e:Editor|null)=>{editorRef.current=e;setEditorState(e)}
  const live=useRef(true),loading=useRef(false),operation=useRef(false),dataRef=useRef<Data|null>(null),generation=useRef(0)
  const [status,setStatusState]=useState<Status>('saved')
  const statusRef=useRef<Status>('saved')
  function setStatus(value:Status){statusRef.current=value;setStatusState(value)}
  const [saveError,setSaveError]=useState('')
  const [validation,setValidation]=useState<Record<string,string>>({})
  const [focusKey,setFocusKey]=useState<string|null>(null)
  const taskRef=useRef<SaveTask|null>(null)
  const [retryTask,setRetryTask]=useState(false)
  const [conflictRemote,setRemoteState]=useState<ClinicalVisit|null>(null)
  const pendingReview=useRef<ClinicalVisit|null>(null)
  function setConflictRemote(value:ClinicalVisit|null){
    pendingReview.current=value
    setRemoteState(value)
  }
  const [conflictKeys,setConflictKeys]=useState<Key[]>([])
  const [reapplyKeys,setReapplyKeys]=useState<Key[]>([])
  const [occurrenceConflict,setOccurrenceConflict]=useState(false)
  const [detailRetry,setDetailRetry]=useState(0)
  const [reviewConflict,setReviewConflict]=useState(false)
  const [room,setRoom]=useState(false)
  const [tab,setTab]=useState(0),[compare,setCompare]=useState(false),[onlyDiff,setOnlyDiff]=useState(false)
  const [comparisonId,setComparisonId]=useState<string|null>(null)
  const compareButton=useRef<HTMLButtonElement>(null)
  const [tip,setTip]=useState<{key:Key;anchor:HTMLButtonElement;pinned:boolean}|null>(null)
  const tipRef=useRef<HTMLDivElement>(null)
  const [addOpen,setAddOpen]=useState(false),[addReason,setAddReason]=useState(''),[addText,setAddText]=useState(''),[addError,setAddError]=useState(''),[addBusy,setAddBusy]=useState(false)
  const addTask=useRef<AddTask|null>(null)
  const addDirty=useRef(false);addDirty.current=addOpen&&!!(addReason.trim()||addText.trim())
  function replaceData(d:Data|null) { dataRef.current=d;setData(d) }
  function clearSecretData(error='Prontuário indisponível.') {
    generation.current++;replaceData(null);updateEditor(null);taskRef.current=null;addTask.current=null;addDirty.current=false
    setSelected(null);setConflictRemote(null);setReviewConflict(false);setCompare(false);setTip(null);setAddOpen(false);setAddReason('');setAddText('');setLoadError(error);setRetryTask(false)
  }
  function setVisit(v:ClinicalVisit) {
    const d=dataRef.current
    if(d){
      const previous=d.history.find(r=>r.id===v.id)??d.indicators.find(r=>r.id===v.id)
      const update=(r:ClinicalSummary):ClinicalSummary=>r.id===v.id?{...r,status:v.status,number:v.number,type:v.values.type,measures:{kg:v.values.kg,cm:v.values.cm,sleep:v.values.sleep,wake:v.values.wake,stress:v.values.stress,well:v.values.well}}:r
      const indicators=d.indicators.map(update)
      if(previous&&['DRAFT','FINALIZED'].includes(v.status)&&!indicators.some(r=>r.id===v.id))indicators.push(update(previous))
      replaceData({...d,visits:[...d.visits.filter(old=>old.id!==v.id),v],history:d.history.map(update),indicators:indicators.sort((a,b)=>b.instant.localeCompare(a.instant)||b.id.localeCompare(a.id))})
    }
  }
  function prepare(visit:ClinicalVisit) {
    updateEditor(makeEditor(visit));setStatus('saved');setSaveError('');setValidation({});taskRef.current=null;setRetryTask(false);setConflictRemote(null);setReviewConflict(false)
    if(visit.conflict_fields.length) markConflict(makeEditor(visit),visit,visit.conflict_fields)
  }
  function markConflict(local:Editor,remote:ClinicalVisit,keys:Key[],base=local.base){
    const changedOccurrence=local.occurrence_version!==remote.occurrence_version
    const merged=reconcileEditor(local,remote,base)
    const actual=[...new Set([...keys,...merged.conflicts,...remote.conflict_fields])]
    const origin={...remote.values}
    if(remote.origin_values)for(const k of remote.conflict_fields)Object.assign(origin,{[k]:remote.origin_values[k]})
    const edits=fieldGroups.filter(g=>g.some(k=>JSON.stringify(merged.editor.values[k])!==JSON.stringify(origin[k])||k in local.raw)).flat()
    updateEditor({...merged.editor,base:origin,occurrence_version:local.occurrence_version})
    setOccurrenceConflict(changedOccurrence)
    // As opções de revisão continuam visíveis ao desmarcar um campo.
    setConflictRemote({...remote,values:origin})
    setConflictKeys([...new Set([...actual,...edits])])
    setReapplyKeys(edits)
    setStatus('conflict');setSaveError(changedOccurrence?'O horário ou a modalidade da consulta mudou. Abra a ocorrência atual sem transportar o texto anterior.':'As versões mudaram. Revise os campos indicados antes de continuar.')
    setRetryTask(false);taskRef.current=null
  }
  async function load(initial=false,force=false) {
    if(loading.current||operation.current)return
    loading.current=true
    const readGeneration=generation.current
    try {
      const before=dataRef.current
      if(!force&&!initial&&before&&!taskRef.current){
        const check=clinicalStatusOutput.parse(await api(path+'/status'))
        if(!live.current||generation.current!==readGeneration||operation.current)return
        if(check.stamp===before.stamp&&statusRef.current!=='conflict')return
      }
      const target=editorRef.current?.id??selectedRef.current
      const d=clinicalRecordOutput.parse(await api(initial||!target?readPath:path+'?appointment_id='+target)) as Data
      if(!live.current||generation.current!==readGeneration||operation.current)return
      setLoadError('')
      if(initial||!dataRef.current){
        replaceData(d);const v=d.visits.find(x=>x.id===d.selected_id)
        setSelected(v?.id??null);if(editable(v)||v?.confirmation_pending)prepare(v!)
      } else {
        const e=editorRef.current
        if(e) {
          const remote=d.visits.find(v=>v.id===e.id)
          if(!remote){clearSecretData();return}
          // If the response to a save was lost, retry that exact request ID before treating the server's revision as a new conflict.
          if(taskRef.current){replaceData({...d,visits:d.visits.map(v=>v.id===e.id?(dataRef.current?.visits.find(old=>old.id===e.id)??v):v)});return}
          if(statusRef.current==='conflict'){
            // Uma nova revisão pode mudar só um campo não disputado. Preservar
            // o conflito até a decisão explícita, mesmo ao receber foco.
            const reviewed=pendingReview.current
            if(!reviewed||remote.version!==reviewed.version||remote.can_write!==reviewed.can_write||
              remote.confirmation_pending!==reviewed.confirmation_pending){
              markConflict(e,remote,[])
              setReviewConflict(false)
            }
          }else if(remote.occurrence_version!==e.occurrence_version){
            if(unsaved(e))markConflict(e,remote,[])
            else if(editable(remote)||remote.confirmation_pending)prepare(remote)
            else updateEditor(null)
          }else if(remote.version!==e.version||remote.revision!==e.revision||remote.conflict_fields.length||!editable(remote)){
            if(remote.confirmation_pending){
              // Clock transition never discards local values or the stored draft.
              setSaveError('Horário previsto encerrado. Confirme a realização para continuar.')
              if(remote.version!==e.version)markConflict(e,remote,[])
            }else if(!editable(remote)){
              if(unsaved(e))markConflict(e,remote,[])
              else updateEditor(null)
            }else{
              const merged=reconcileEditor(e,remote)
              if(merged.conflicts.length||remote.conflict_fields.length)markConflict(e,remote,merged.conflicts)
              else {updateEditor(merged.editor);setStatus(unsaved(merged.editor)?'changed':'saved');setSaveError('')}
            }
          }else if(unsaved(e)){
            setStatus('changed');setSaveError('')
          }

        }
        replaceData(d)
      }
    } catch(e) {
      if(!live.current||generation.current!==readGeneration)return
      if(lostAccess(e))clearSecretData('Você não tem acesso a este prontuário.')
      else if(!dataRef.current)setLoadError(message(e))
      else {setSaveError('Não foi possível confirmar o acesso. Verifique sua conexão.')}
    } finally {loading.current=false}
  }
  useEffect(()=>{
    live.current=true;void load(true)
    const refresh=()=>{if(!document.hidden)void load(false)}
    const timer=window.setInterval(refresh,30000)
    window.addEventListener('focus',refresh)
    document.addEventListener('visibilitychange',refresh)
    const unload=(e:BeforeUnloadEvent)=>{if(unsaved(editorRef.current)||taskRef.current||addTask.current||addDirty.current){e.preventDefault();e.returnValue=''}}
    window.addEventListener('beforeunload',unload)
    return()=>{live.current=false;clearInterval(timer);window.removeEventListener('focus',refresh);document.removeEventListener('visibilitychange',refresh);window.removeEventListener('beforeunload',unload);editorRef.current=null;dataRef.current=null;taskRef.current=null;addTask.current=null}
  },[readPath])
  useLayoutEffect(()=>{
    if(!focusKey)return
    const el=document.getElementById('cr-'+focusKey)
    if(el){el.focus();el.scrollIntoView({block:'center'});setFocusKey(null)}
  },[tab,focusKey,selectedId,compare])

  function setField(k:Key,v:unknown,raw?:string) {
    const e=editorRef.current
    if(!e)return
    const next={...e.values,[k]:v} as ClinicalValues
    for(const [child,dependency] of Object.entries(deps)){
      const [parent,positive]=dependency
      if(k===parent&&v!==positive){
        if(!empty(e.values[child as Key])&&!window.confirm('A mudança removerá o detalhe deste rascunho. Continuar?'))return
        ;(next as Record<string,unknown>)[child]=null
      }
    }
    const r={...e.raw}
    if(raw!==undefined)r[k]=raw;else delete r[k]
    updateEditor({...e,values:next,raw:r})
    setValidation(prev=>{const n={...prev};delete n[k];for(const [child,dependency] of Object.entries(deps))if(k===dependency[0])delete n[child];return n})
    if(!operation.current&&statusRef.current!=='conflict'&&!taskRef.current){setStatus('changed');setSaveError('')}
  }
  function showErrors(errors:Record<string,string>,focus=true) {
    setValidation(errors)
    if(focus){const first=fields.find(f=>errors[f.key]);if(first){setSelected(editorRef.current?.id??selectedId);setTab(fieldGroup(first.key));setCompare(false);setFocusKey(first.key)}}
  }
  async function save(finalize=false,repeat=false) {
    const e=editorRef.current
    if(!e||operation.current||statusRef.current==='conflict'||!dataRef.current)return
    const visit=dataRef.current.visits.find(v=>v.id===e.id)
    if(!repeat&&!editable(visit))return
    let task=repeat?taskRef.current:null
    if(!task){
      if(taskRef.current)return
      const err=editorErrors(e)
      const v=dataRef.current.visits.find(v=>v.id===e.id)
      if(v)Object.assign(err,finalize?clinicalFinalErrors(e.values,v.date):clinicalConsistencyErrors(e.values,v.date))
      if(Object.keys(err).length){showErrors(err,finalize);setStatus('changed');return}
      if(!finalize&&!unsaved(e))return
      if(finalize&&!window.confirm('Finalizar esta evolução? O registro será protegido contra alterações e correções futuras exigirão um adendo.'))return
      task={id:e.id,revision:e.revision,version:e.version,reviewed:e.reviewed,request_id:crypto.randomUUID(),values:e.values,finalize}
      taskRef.current=task
    }
    const exactTask=task
    const mutationGeneration=++generation.current;operation.current=true;setStatus('saving');setSaveError('');setRetryTask(false)
    try {
      const result=clinicalVisitOutput.parse(await api(path+'/'+encodeURIComponent(task.id)+(task.finalize?'/finalize':''),{revision:task.revision,version:task.version,reviewed:task.reviewed,request_id:task.request_id,values:task.values},task.finalize?'POST':'PUT')) as ClinicalVisit
      if(!live.current||generation.current!==mutationGeneration)return
      taskRef.current=null;setVisit(result)
      const nowEd=editorRef.current
      if(result.status==='FINALIZED'){updateEditor(null);setStatus('saved');setValidation({})}
      else if(nowEd&&nowEd.id===result.id){
        const newer=!sameValues(nowEd.values,exactTask.values)||Object.keys(editorErrors(nowEd)).length>0
        const merge=reconcileEditor(nowEd,result,exactTask.values)
        if(merge.conflicts.length||result.conflict_fields.length||nowEd.occurrence_version!==result.occurrence_version)
          markConflict(nowEd,result,merge.conflicts,exactTask.values)
        else {updateEditor(newer?merge.editor:makeEditor(result));setStatus(newer?'changed':'saved');if(!newer)setValidation({})}
      }
    } catch(e) {
      if(!live.current||generation.current!==mutationGeneration)return
      if(lostAccess(e)){clearSecretData('Você não tem acesso a este prontuário.');return}
      const code=getErrorCode(e)
      if(code==='confirmation_pending'){taskRef.current=null;setRetryTask(false);setStatus('changed');setSaveError('Horário previsto encerrado. Confirme a realização para continuar.');operation.current=false;void load(false)}
      else if(code==='conflict'){taskRef.current=null;setStatus('conflict');setSaveError('A versão do servidor foi alterada. Revise antes de reaplicar.');setConflictRemote(null);setRetryTask(false)}
      else if(code==='validation') {
        taskRef.current=null;setStatus('error');setSaveError('Confira os campos indicados.')
        const errors:Record<string,string>={}
        if(e&&typeof e==='object'&&'fields' in e)for(const [key,value] of Object.entries(e.fields as Record<string,string[]>)){const k=key.replace(/^values\./,'');if(fields.some(f=>f.key===k))errors[k]=value[0]??'Campo inválido.'}
        showErrors(errors)
      } else {setStatus('error');setSaveError('Não foi possível confirmar o salvamento. Seu rascunho permanece nesta página.');setRetryTask(true)}
    } finally {operation.current=false;setDetailRetry(n=>n+1)}
  }
  useEffect(()=>{
    if(!editor||!unsaved(editor)||status!=='changed'||Object.keys(editorErrors(editor)).length)return
    const visit=dataRef.current?.visits.find(v=>v.id===editor.id)
    if(visit&&Object.keys(clinicalConsistencyErrors(editor.values,visit.date)).length)return
    const timer=window.setTimeout(()=>{void save()},700)
    return()=>clearTimeout(timer)
  },[editor,status])
  async function reviewRemote() {
    if(operation.current||loading.current)return
    const gen=++generation.current
    loading.current=true
    try {
      const target=editorRef.current?.id
      const d=clinicalRecordOutput.parse(await api(target?path+'?appointment_id='+target:readPath)) as Data
      if(!live.current||generation.current!==gen)return
      const local=editorRef.current,remote=d.visits.find(v=>v.id===local?.id)
      if(!remote||!local){clearSecretData();return}
      replaceData(d);markConflict(local,remote,[]);setReviewConflict(true)
    }catch(e){if(live.current&&generation.current===gen){if(lostAccess(e))clearSecretData();else setSaveError('Não foi possível carregar a versão do servidor. Tente novamente.')}}
    finally{loading.current=false}
  }
  function resolveConflict(keep:boolean) {
    const local=editorRef.current,remote=conflictRemote
    if(!local||!remote||pendingReview.current!==remote||statusRef.current!=='conflict')return
    if(keep&&(!editable(remote)||occurrenceConflict))return
    if(!keep&&!window.confirm('Descartar as alterações desta aba e usar a versão do servidor?'))return
    if(keep&&!window.confirm('Reaplicar somente os campos selecionados à versão revisada do servidor?'))return
    // Descartar uma releitura iniciada antes da decisão. A escrita continuará
    // sujeita à versão conferida pelo servidor na transação.
    generation.current++
    const values={...remote.values}
    if(keep)for(const k of reapplyKeys)Object.assign(values,{[k]:local.values[k]})
    taskRef.current=null;setRetryTask(false);setConflictRemote(null);setReviewConflict(false);setSaveError('');setValidation({})
    if(!editable(remote)&&!remote.confirmation_pending){updateEditor(null);setStatus('saved')}
    else if(!keep&&!remote.conflict_fields.length)prepare(remote)
    else{
      updateEditor({...makeEditor(remote),values,reviewed:true,raw:keep?Object.fromEntries(Object.entries(local.raw).filter(([k])=>reapplyKeys.includes(k as Key))):{}})
      setStatus('changed')
    }
  }
  async function confirmAttendance(v:ClinicalVisit){
    if(operation.current||!window.confirm('Confirma que este atendimento foi realizado?'))return
    generation.current++;operation.current=true
    try {await api('appointments/'+v.id,{status:'completed',revision:v.appointment_revision},'PATCH')}
    catch(e){if(lostAccess(e)){clearSecretData();return}setSaveError(message(e))}
    finally{operation.current=false}
    await load(false)
  }
  function clearAddenda(){setAddOpen(false);setAddReason('');setAddText('');setAddError('');addTask.current=null}
  async function appendAddendum(visit:ClinicalVisit) {
    if(operation.current)return
    if(!addTask.current){
      if(!addReason.trim()||!addText.trim()){setAddError('Informe a justificativa e o conteúdo do adendo.');return}
      addTask.current={id:visit.id,reason:addReason.trim(),text:addText.trim(),request_id:crypto.randomUUID()}
    }
    const task=addTask.current
    const addGeneration=++generation.current;operation.current=true;setAddBusy(true);setAddError('')
    try {
      const result=clinicalVisitOutput.parse(await api(path+'/'+encodeURIComponent(task.id)+'/addenda',{request_id:task.request_id,reason:task.reason,text:task.text},'POST')) as ClinicalVisit
      if(!live.current||generation.current!==addGeneration)return
      setVisit(result);clearAddenda()
    } catch(e){
      if(!live.current)return
      if(lostAccess(e)){clearSecretData();return}
      if(['validation','conflict'].includes(getErrorCode(e))){addTask.current=null;setAddError('Revise a justificativa e o conteúdo antes de tentar novamente.')}
      else setAddError('Não foi possível confirmar o adendo. Tente novamente sem duplicá-lo.')
    } finally{operation.current=false;setAddBusy(false);setDetailRetry(n=>n+1)}
  }
  // Summary projections power navigation and charts; only actual loaded details
  // may be rendered as a clinical form, compared as narratives or edited.
  const summaryView=(r:ClinicalSummary):ClinicalVisit=>({
    id:r.id,date:r.date,time:r.time,instant:r.instant,number:r.number,status:r.status,revision:0,version:'',occurrence_version:'',
    appointment_revision:0,can_write:false,confirmation_pending:false,conflict_fields:[],origin_values:null,job_label:null,
    author:'',values:{...emptyClinicalValues(),type:r.type,...r.measures},context_initial_date:null,context_date:null,goal_date:null,finalized_at:null,addenda:[],
  })
  const records=useMemo(()=>{
    if(!data)return []
    const rows=data.history.map(summaryView)
    const selected=data.visits.find(v=>v.id===selectedId)
    if(selected&&!rows.some(v=>v.id===selected.id))rows.push(selected)
    return rows.sort((a,b)=>b.instant.localeCompare(a.instant)||b.id.localeCompare(a.id))
  },[data,selectedId])
  const indicatorRecords=useMemo(()=>data?.indicators.map(summaryView)??[],[data])
  const selected=data?.visits.find(v=>v.id===selectedId)
  const currentId=editor?.id??data?.current_id??selectedId
  const current=data?.visits.find(v=>v.id===currentId)
  const isEditing=!!selected&&editor?.id===selected.id&&editable(selected)
  const displayJob=(visit:ClinicalVisit,values:ClinicalValues)=>values.job===visit.values.job?visit.job_label:data?.occupations.find(o=>o.id===values.job)?.label??null
  const shown=selected&&editor?.id===selected.id?{...selected,values:editor.values,job_label:displayJob(selected,editor.values)}:selected
  const comparisonCurrent=current&&editor?.id===current.id?{...current,values:editor.values,job_label:displayJob(current,editor.values),status:'DRAFT' as const}:current
  const previousRecords=comparisonCurrent?indicatorRecords.filter(r=>r.id!==comparisonCurrent.id&&(r.instant+r.id)<(comparisonCurrent.instant+comparisonCurrent.id)):[]
  const comparisonSummary=previousRecords.find(r=>r.id===comparisonId)??previousRecords[0]
  const comparisonOld=data?.visits.find(v=>v.id===comparisonSummary?.id)
  const [detailError,setDetailError]=useState('')
  const wanted=[selectedId,currentId,compare?comparisonSummary?.id:null].filter((id):id is string=>!!id)
  const desired=wanted.join('|')
  useEffect(()=>{
    if(!dataRef.current)return
    let active=true
    const gen=generation.current
    const ids=[...new Set(wanted)]
    const missing=ids.filter(id=>!dataRef.current?.visits.some(v=>v.id===id))
    if(!missing.length)return
    setDetailError('')
    void Promise.all(missing.map(async id=>clinicalVisitOutput.parse(await api(path+'/visits/'+id)) as ClinicalVisit)).then(visits=>{
      if(!active||!live.current||generation.current!==gen||!dataRef.current)return
      replaceData({...dataRef.current,visits:[...dataRef.current.visits.filter(v=>ids.includes(v.id)&&!visits.some(x=>x.id===v.id)),...visits]})
    }).catch(e=>{if(active&&live.current&&generation.current===gen){if(lostAccess(e))clearSecretData();else setDetailError('Não foi possível carregar a consulta. Tente novamente.')}})
    return ()=>{active=false}
  },[desired,data?.stamp,data?.visits.length,detailRetry])
  async function moreHistory(selectNext=false){
    const before=dataRef.current
    if(!before?.history_next||loading.current||operation.current)return
    loading.current=true
    const gen=generation.current
    try{
      const page=clinicalRecordOutput.parse(await api(path+'?cursor='+encodeURIComponent(before.history_next)+(selectedRef.current?'&appointment_id='+selectedRef.current:''))) as Data
      if(!live.current||generation.current!==gen||!dataRef.current)return
      if(page.stamp!==before.stamp){loading.current=false;await load(false,true);setDetailError('Histórico atualizado. Confira a lista.');return}
      const all=[...before.history,...page.history.filter(r=>!before.history.some(v=>v.id===r.id))]
      replaceData({...before,history:all,history_next:page.history_next,history_total:page.history_total})
      if(selectNext&&page.history[0])go(page.history[0].id)
    }catch(e){if(lostAccess(e))clearSecretData();else setDetailError(message(e))}
    finally{loading.current=false}
  }
  const selIndex=data?.history.some(r=>r.id===selectedId)?records.findIndex(r=>r.id===selectedId):-1
  function closeTip() { setTip(null) }
  useEffect(()=>{
    if(!tip)return
    function outside(e:PointerEvent){if(!tip?.anchor.contains(e.target as Node)&&!tipRef.current?.contains(e.target as Node))setTip(null)}
    const close=()=>setTip(null)
    window.addEventListener('scroll',close,true);window.addEventListener('resize',close)
    document.addEventListener('pointerdown',outside)
    return()=>{window.removeEventListener('scroll',close,true);window.removeEventListener('resize',close);document.removeEventListener('pointerdown',outside)}
  },[tip])
  useLayoutEffect(()=>{
    if(tip&&tipRef.current){
      const r=tip.anchor.getBoundingClientRect(),el=tipRef.current
      el.style.left=Math.max(10,Math.min(innerWidth-10-el.offsetWidth,r.right-el.offsetWidth))+'px'
      el.style.top=Math.max(6,Math.min(innerHeight-el.offsetHeight-6,r.top>el.offsetHeight+10?r.top-el.offsetHeight-7:r.bottom+7))+'px'
    }
  },[tip])
  function go(id:string|null){if(addBusy||addTask.current)return;if(addOpen&&(addText||addReason)&&!window.confirm('Sair do adendo não salvo?'))return;clearAddenda();closeTip();setSelected(id);setCompare(false);if(tab===3)setTab(0);window.scrollTo(0,0)}
  function closeComparison(){setCompare(false);setReviewConflict(false);requestAnimationFrame(()=>compareButton.current?.focus())}
  useEffect(()=>{
    function escape(e:KeyboardEvent){if(e.key!=='Escape')return;if(tip){e.preventDefault();setTip(null)}else if(compare){e.preventDefault();closeComparison()}else if(reviewConflict){setReviewConflict(false)}}
    document.addEventListener('keydown',escape);return()=>document.removeEventListener('keydown',escape)
  },[tip,compare,reviewConflict])
  function openEditor(v:ClinicalVisit) {
    if(operation.current||taskRef.current||status==='conflict')return
    if(unsaved(editorRef.current)){setSaveError('Salve o rascunho atual antes de abrir outra consulta.');return}
    prepare(v);setSelected(v.id);setTab(0);setCompare(false);closeTip()
  }
  function priorFor(key:Key,baseline:ClinicalVisit){return indicatorRecords.find(v=>v.id!==baseline.id&&(v.status==='FINALIZED'||v.status==='DRAFT')&&(v.instant+v.id)<(baseline.instant+baseline.id)&&!empty(v.values[key]))}
  function navigateBack(){
    if((unsaved(editorRef.current)||taskRef.current||addTask.current||addOpen&&(addReason||addText))&&!window.confirm('Há alterações não confirmadas. Sair da ficha?'))return
    if(onBack)onBack();else location.assign('/painel/pacientes')
  }

  function block(title:string,icon:string,aux?:string) {return <div className="cr-blockhead"><h3><Icon name={icon}/>{title}</h3><span className="cr-rule"/>{aux&&<small>{aux}</small>}</div>}
  function renderField(f:Field,visit:ClinicalVisit,span:number):ReactNode{
    const k=f.key as Key,v=visit.values[k],fieldId='cr-'+k
    if(!applies(visit.values,k))return null
    const prior=priorFor(k,visit),localError=isEditing&&editor?editorErrors(editor)[k]:undefined
    const consistency=isEditing&&editor?clinicalConsistencyErrors(editor.values,visit.date)[k]:undefined
    const error=validation[k]??localError??consistency
    const fclass='cr-field cr-s'+span+(f.kind==='text'?' cr-narr':f.kind==='choice'||f.kind==='occupation'||f.kind==='scale'?' cr-sel':'')
    if(isEditing&&k==='doc'){
      const selectedDocs=v as string[]|null
      return <div key={k} className={fclass+' cr-issued'} data-name={k}><span className="cr-lbl" id="cr-docLabel">Documentos emitidos</span><div className="cr-docs" role="group" aria-labelledby="cr-docLabel">
        <label className="cr-check"><input type="checkbox" checked={selectedDocs!==null&&selectedDocs.length===0} disabled={taskRef.current?.finalize} onChange={e=>setField(k,e.target.checked?[]:null)}/>Nenhum</label>
        {docCodes.map(c=><label className="cr-check" key={c}><input type="checkbox" disabled={taskRef.current?.finalize} checked={selectedDocs?.includes(c)??false} onChange={e=>{const set=new Set(selectedDocs??[]);if(e.target.checked)set.add(c);else set.delete(c);setField(k,set.size?docCodes.filter(code=>set.has(code)):null)}}/>{docTypes[c]}</label>)}
      </div><small className="cr-hint">{selectedDocs===null?'Sem registro':'Seleção múltipla'}</small>{error&&<small className="cr-hint cr-bad">{error}</small>}</div>
    }
    let control:ReactNode
    const disabled=!!taskRef.current?.finalize
    if(!isEditing){
      control=<><div className={'cr-readout '+(f.kind==='text'?'cr-txt ':'')+(empty(v)?'cr-empty':'')}>{format(visit.values,f,data!,visit.job_label)}</div>
      {comparisonCurrent&&comparisonCurrent.id!==visit.id&&(visit.status==='FINALIZED'||visit.status==='DRAFT')&&<button type="button" className="cr-cmp" aria-expanded={tip?.key===k} aria-describedby={tip?.key===k?'cr-bubble':undefined} aria-label={'Comparar com '+(comparisonCurrent.date===data?.today?'hoje':civil(comparisonCurrent.date))+' — '+f.label}
        onMouseEnter={e=>{if(!tip?.pinned)setTip({key:k,anchor:e.currentTarget,pinned:false})}}
        onMouseLeave={e=>{if(!tip?.pinned&&document.activeElement!==e.currentTarget)closeTip()}}
        onFocus={e=>{if(!tip?.pinned)setTip({key:k,anchor:e.currentTarget,pinned:false})}}
        onBlur={()=>{if(!tip?.pinned)closeTip()}}
        onClick={e=>{if(tip?.key===k&&tip.pinned)closeTip();else setTip({key:k,anchor:e.currentTarget,pinned:true})}}><Icon name="cmp"/></button>}</>
    } else if(f.kind==='text'){
      control=<textarea id={fieldId} data-field={k} value={textValue(v)} rows={deps[k]?2:span===12?2:3} maxLength={f.limit??4000} aria-required={!!deps[k]} disabled={disabled} placeholder={deps[k]?'Descreva o relato do paciente.':undefined} aria-invalid={!!error} aria-describedby={error?fieldId+'-error':undefined} onChange={e=>setField(k,e.target.value===''?null:e.target.value)}/>
    } else if(f.kind==='choice'||f.kind==='occupation'||f.kind==='scale'){
      const opts=f.kind==='scale'?Array.from({length:11},(_,i)=>({code:String(i),label:String(i)})):options(f,data!).filter(o=>f.kind!=='occupation'||o.code===v||data!.occupations.some(x=>x.id===o.code&&x.active))
      control=<select id={fieldId} data-field={k} value={textValue(v)} disabled={disabled} aria-required={!!deps[k]} aria-invalid={!!error} aria-describedby={error?fieldId+'-error':undefined} onChange={e=>setField(k,e.target.value===''?null:f.kind==='scale'?Number(e.target.value):e.target.value)}><option value="">Sem registro</option>{opts.map(o=><option key={o.code} value={o.code} disabled={f.kind==='occupation'&&!data!.occupations.some(x=>x.id===o.code&&x.active)}>{f.kind==='occupation'&&o.code===v&&visit.job_label?visit.job_label:o.label}{f.unit?' '+f.unit:''}</option>)}</select>
    } else {
      const numeric=f.kind==='number',raw=editor?.raw[k]??(numeric&&!empty(v)?String(v).replace('.',','):textValue(v))
      control=<div className={'cr-input'+(error?' cr-invalid':'')}><input id={fieldId} data-field={k} autoComplete="off" type={f.kind==='date'?'date':'text'} inputMode={numeric?(f.integer?'numeric':'decimal'):undefined} maxLength={numeric?7:undefined} placeholder={numeric?'—':undefined} value={raw} disabled={disabled} aria-invalid={!!error} aria-describedby={error?fieldId+'-error':undefined} onChange={e=>{const value=e.target.value;setField(k,numeric?numberValue(f,value).value:value||null,numeric?value:undefined)}}/>{f.unit&&<small>{k==='wake'&&v===1?'vez':f.unit}</small>}</div>
    }
    return <div key={k} className={fclass} data-name={k}>
      {isEditing?<label htmlFor={fieldId}>{f.label}</label>:<span className="cr-lbl">{f.label}</span>}
      <div className="cr-box">{control}</div>
      {isEditing&&isMeasure(k)&&prior&&<small className="cr-hint">Ant. {format(prior.values,f,data!)} · {civil(prior.date,true)}{prior.date===visit.date?' '+prior.time:''}</small>}
      {isEditing&&error&&<small className="cr-hint cr-bad" id={fieldId+'-error'} role="alert">{error}</small>}
      {isEditing&&!error&&deps[k]&&empty(v)&&<small className="cr-hint cr-bad">Obrigatório para finalizar.</small>}
    </div>
  }
  function renderTooltip(){
    if(!tip||!comparisonCurrent||!shown||!data)return null
    const f=fields.find(f=>f.key===tip.key)!
    const missing=isMeasure(tip.key)&&empty(comparisonCurrent.values[tip.key])
    const fallback=missing?priorFor(tip.key,comparisonCurrent):undefined
    const valueVisit=fallback??comparisonCurrent,value=valueVisit.values[tip.key],old=shown.values[tip.key]
    const delta=!empty(value)&&!empty(old)&&['number','scale'].includes(f.kind)?Math.round((Number(value)-Number(old))*100)/100:null
    return <div id="cr-bubble" ref={tipRef} role="tooltip">
      <small>{f.label} · {missing?(comparisonCurrent.date===data.today?'Sem registro hoje':'Sem registro em '+civil(comparisonCurrent.date)):labels(comparisonCurrent,data.today)+', '+civil(comparisonCurrent.date,true)+' · '+(comparisonCurrent.status==='DRAFT'?(editor?.id===comparisonCurrent.id&&unsaved(editor)?'Rascunho não salvo':'Rascunho'):'Registro')}</small>
      <b className={f.kind==='text'?'cr-long':undefined}>{format(valueVisit.values,f,data,valueVisit.job_label)}</b>
      {fallback&&<small>Último valor · {civil(fallback.date)} às {fallback.time} · Psicologia</small>}
      {isMeasure(tip.key)&&!empty(value)&&<><br/><small>Relato do paciente · {civil(valueVisit.date)} às {valueVisit.time}</small></>}
      {fieldGroup(tip.key)===1&&valueVisit.context_date&&<><br/><small>Anamnese vigente desde {civil(valueVisit.context_date)}</small></>}
      {['goal','goal2'].includes(tip.key)&&valueVisit.goal_date&&<><br/><small>Objetivo vigente desde {civil(valueVisit.goal_date)}</small></>}
      {delta!==null&&<em>{delta===0?'Sem mudança':(delta>0?'+':'')+pretty(delta)+' '+(f.kind==='scale'?'pontos':f.unit??'')+' desde '+civil(shown.date,true)}</em>}
    </div>
  }

  if(!data)return <div className="clinical-record"><div id="cr-app"><div className="cr-split cr-top"><div className="cr-brand"><Icon name="brand"/>Psique<span className="cr-crumb">Prontuário psicológico</span></div></div><main className="cr-empty-page"><p role={loadError?'alert':'status'}>{loadError||'Carregando prontuário…'}</p>{loadError&&<button type="button" onClick={()=>void load(true)}>Tentar novamente</button>}<button type="button" onClick={navigateBack}>Voltar</button></main></div></div>
  const patient=data.patient,years=age(patient.birth_date,data.today)
  const labelMode=!selected?'Sem consulta':isEditing?'Rascunho':selected.status==='FINALIZED'?'Somente leitura':selected.status==='DRAFT'?'Rascunho em leitura':selected.status==='INELIGIBLE'?'Indisponível':'Sem evolução'
  const historical=!!selected&&!isEditing
  const multiYear=new Set([...records,...indicatorRecords].map(v=>v.date.slice(0,4))).size>1||!!data.history_next
  const todayVisit=current?.date===data.today&&current.status!=='INELIGIBLE'?current:records.find(v=>v.date===data.today&&v.status!=='INELIGIBLE')
  const chartRows=indicatorRecords
  const sleepField=fields.find(f=>f.key==='sleep')!
  const statusText=status==='saving'?'Salvando…':status==='error'?'Falha ao salvar · Rascunho preservado nesta página':status==='conflict'?'Conflito de versão · Revisão necessária':editor&&unsaved(editor)?'Rascunho alterado':compare?'Comparação em modo de leitura':historical?(editor?'Histórico protegido · Rascunho atual preservado':'Histórico protegido'):editor?(records.find(v=>v.id===editor.id)?.status==='DRAFT'?'Rascunho salvo no servidor':'Rascunho · Ainda não registrado'):'Prontuário protegido'
  return <div className={'clinical-record'+(room?' cr-room':'')}>
    <div id="cr-app">
      <div className="cr-split cr-top">
        <div className="cr-brand"><Icon name="brand"/>Psique<span className="cr-crumb">Prontuário psicológico</span></div>
        <div className="cr-tools"><div className="cr-seg" aria-label="Densidade"><button type="button" id="cr-dense" aria-pressed={!room} onClick={()=>{setRoom(false);closeTip()}}><Icon name="grid"/>Compacto</button><button type="button" id="cr-room" aria-pressed={room} onClick={()=>{setRoom(true);closeTip()}}><Icon name="space"/>Confortável</button></div></div>
      </div>
      <main>
        <header>
          <div className="cr-identity"><span className="cr-avatar">{patient.name.trim().split(/\s+/).slice(0,2).map(n=>n[0]).join('').toUpperCase()}</span><div><div className="cr-patient"><h1>{patient.name}</h1><span id="cr-mode" className={'cr-pill'+(historical?' cr-historic':'')}><Icon name={historical?'lock':'pen'}/>{labelMode}</span></div><div className="cr-demog">{years!==null&&<span>{years} anos</span>}{patient.birth_date&&<span>{civil(patient.birth_date)}</span>}<span>Prontuário {patient.number}</span></div></div></div>
          <div className="cr-acts"><div className="cr-datebox"><button type="button" aria-label="Consulta anterior" title="Consulta anterior" disabled={selIndex<0||selIndex===records.length-1&&!data.history_next} onClick={()=>selIndex===records.length-1?void moreHistory(true):go(records[selIndex+1].id)}><Icon name="prev"/></button><strong id="cr-date">{selected?civil(selected.date):'Escolher consulta'}</strong><button type="button" aria-label="Próxima consulta" title="Próxima consulta" disabled={selIndex<=0} onClick={()=>go(records[selIndex-1].id)}><Icon name="next"/></button></div>
          <button type="button" id="cr-today" className="cr-light" disabled={!todayVisit||todayVisit.id===selectedId&&!compare&&tab!==3} onClick={()=>todayVisit&&go(todayVisit.id)}>Hoje</button>
          <button type="button" id="cr-compare" ref={compareButton} className={compare?'cr-on':undefined} disabled={!comparisonSummary||!comparisonCurrent} onClick={()=>{if(compare)closeComparison();else{setComparisonId(selected&&previousRecords.some(r=>r.id===selected.id)?selected.id:comparisonSummary?.id??null);setCompare(true);closeTip()}}}><Icon name="cmp"/>Comparar</button></div>
        </header>
        <div className="cr-layout">
          <aside><h3 className="cr-split">Histórico <span className="cr-badge">{data.history_total}</span></h3>
            <nav id="cr-timeline" aria-label="Consultas">{records.map(r=><button key={r.id} type="button" className="cr-visit" aria-current={r.id===selectedId} onClick={()=>go(r.id)}><i/><span>{labels(r,data.today,!multiYear)} <span className="cr-hour">· {r.time}</span><small>{r.status==='DRAFT'||r.id===editor?.id?'Psicologia · Rascunho':r.status==='INELIGIBLE'?'Indisponível':r.status==='UNRECORDED'?'Sem evolução':format(r.values,fields.find(f=>f.key==='type')!,data)}</small></span><span className="cr-counter">{r.number===null?'—':'#'+r.number}</span></button>)}{data.history_next&&<button type="button" className="cr-visit" onClick={()=>void moreHistory()}>Carregar consultas anteriores</button>}</nav>
            <select id="cr-mobileSelect" aria-label="Escolher atendimento" value={selectedId??''} onChange={e=>e.target.value==='more'?void moreHistory():go(e.target.value||null)}><option value="">Escolher consulta</option>{records.map(r=><option key={r.id} value={r.id}>{labels(r,data.today,!multiYear)} · {r.time} · Psicologia {r.number===null?'—':'#'+r.number}</option>)}{data.history_next&&<option value="more">Carregar consultas anteriores</option>}</select>
            <div className="cr-railchart"><div className="cr-split"><b>Sono</b><small>{current&&!empty(current.values.sleep)?format(current.values,sleepField,data)+' '+(current.date===data.today?'hoje':'· '+civil(current.date,true)):'Sem dado hoje'}</small></div><MiniChart visits={indicatorRecords} field={sleepField} activeId={selectedId} small/><button type="button" onClick={()=>{setTab(3);setCompare(false);closeTip()}}><Icon name="chart"/>Ver indicadores</button></div>
          </aside>
          <article>
            <nav className="cr-tabs" id="cr-tabs" aria-label="Seções do prontuário" hidden={compare||reviewConflict}>{tabs.map((label,n)=><button key={label} type="button" aria-pressed={tab===n} onClick={()=>{setTab(n);setCompare(false);closeTip();window.scrollTo(0,0)}}><Icon name={['note','book','goal','chart'][n]}/>{label}</button>)}</nav>
            {reviewConflict&&conflictRemote&&editor?<div id="cr-review"><div className="cr-comparehead"><h2>Revisar conflito de versão</h2><button type="button" onClick={()=>setReviewConflict(false)}>Voltar à ficha</button></div><p className="cr-notice">A primeira coluna contém a versão do servidor; a segunda, as alterações desta aba.</p><CompareTable old={conflictRemote} current={{...conflictRemote,values:editor.values,status:'DRAFT'}} data={data} onlyDiff/><div className="cr-flex cr-wrap">{fieldGroups.filter(g=>g.some(k=>reapplyKeys.includes(k)||conflictKeys.includes(k))).map(g=><label key={g[0]} className="cr-check"><input type="checkbox" checked={g.every(k=>reapplyKeys.includes(k))} onChange={e=>setReapplyKeys(old=>e.target.checked?[...new Set([...old,...g])]:old.filter(k=>!g.includes(k)))}/>{g.map(k=>fields.find(f=>f.key===k)?.label).join(" / ")}</label>)}</div><div className="cr-flex cr-wrap"><button type="button" onClick={()=>resolveConflict(false)}>Usar versão do servidor</button><button type="button" className="cr-primary" disabled={!editable(conflictRemote)||occurrenceConflict} onClick={()=>resolveConflict(true)}>Reaplicar meu rascunho</button></div></div>
            :compare&&comparisonSummary&&comparisonCurrent?<div id="cr-review"><div className="cr-comparehead"><h2>Comparar com {comparisonCurrent.date===data.today?'hoje':civil(comparisonCurrent.date)}</h2><button type="button" onClick={closeComparison}>Voltar à ficha</button></div><section className="cr-comparehead"><select aria-label="Atendimento de referência" value={comparisonSummary.id} onChange={e=>setComparisonId(e.target.value)}>{previousRecords.map(r=><option key={r.id} value={r.id}>{civil(r.date,!multiYear)} · {r.time} · Psicologia</option>)}</select><label className="cr-check"><input type="checkbox" checked={onlyDiff} onChange={e=>setOnlyDiff(e.target.checked)}/>Só diferenças</label></section>{comparisonOld?<CompareTable old={comparisonOld} current={comparisonCurrent} data={data} onlyDiff={onlyDiff}/>:<p className="cr-notice">{detailError||'Carregando comparação…'} {detailError&&<button type="button" onClick={()=>setDetailRetry(n=>n+1)}>Tentar novamente</button>}</p>}</div>
            :<div id="cr-detail">
              {tab===3?<><div className="cr-split cr-wrap"><h2>Evolução em Psicologia</h2><small>{chartRows.length} sessões registradas{chartRows.some(v=>v.status==='DRAFT')?' · Inclui rascunhos salvos':''}</small></div><div className="cr-charts">{([['sleep','Sono por noite (h)'],['kg','Peso relatado (kg)'],['stress','Estresse (0 a 10)'],['well','Bem-estar (0 a 10)']] as const).map(([key,title])=><div className="cr-plot" key={key}><p><b>{title}</b></p><MiniChart visits={indicatorRecords} field={fields.find(f=>f.key===key)!} activeId={selectedId}/></div>)}</div><section>{block('Histórico das medidas','note','Lacunas indicam ausência de registro')}<div className="cr-scroll"><table><thead><tr>{['Data','Peso','Altura','Sono','Estresse','Bem-estar'].map(l=><th key={l}>{l}</th>)}</tr></thead><tbody>{chartRows.map(v=><tr key={v.id}><td><button type="button" onClick={()=>{go(v.id);setTab(0)}}>{civil(v.date,!multiYear)} · {v.time}{v.status==='DRAFT'?' · Rascunho':''}</button></td>{(['kg','cm','sleep','stress','well'] as const).map(k=><td key={k}>{empty(v.values[k])?'—':format(v.values,fields.find(f=>f.key===k)!,data)}</td>)}</tr>)}</tbody></table></div></section></>
              :!shown?<p className="cr-notice">{selectedId?(detailError||'Carregando consulta…'):'Nenhuma consulta selecionada.'} {selectedId&&detailError&&<button type="button" onClick={()=>setDetailRetry(n=>n+1)}>Tentar novamente</button>} {records.length&&!selectedId?'Escolha um atendimento no histórico.':'Cadastre um atendimento para iniciar o registro.'}</p>
              :<>
                <div className="cr-sub"><Icon name="user"/><span className="cr-professional"><b>{shown.author||data.professional.name}</b> · {(shown.professional_label??'Psicologia').split(' · ')[0]}</span><span>· {civil(shown.date)} às {shown.time} · Sessão {shown.number===null?'—':String(shown.number).padStart(2,'0')}</span>{shown.professional_label?.includes(' · ')&&<span>· {shown.professional_label.split(' · ').slice(1).join(' · ')}</span>}</div>
                {historical&&<div className="cr-notice"><Icon name="cmp"/>{shown.confirmation_pending?'Horário previsto encerrado. Confirme a realização para retomar o rascunho.':shown.status==='INELIGIBLE'?'Esta consulta não admite registro de atendimento realizado.':shown.status==='UNRECORDED'?'Consulta ainda sem evolução registrada.':comparisonCurrent?.id!==shown.id?'Histórico em modo de leitura. Use ⇄ ao lado do campo para comparar com o atendimento atual.':'Registro em modo de leitura.'}{shown.finalized_at&&<> Finalizada em {timestamp(shown.finalized_at,data.zone)}.</>}</div>}
                {tab===1&&<div className="cr-notice"><Icon name="book"/>{shown.context_date?'Anamnese inicial de '+civil(shown.context_initial_date??shown.context_date)+' e atualizações registradas até '+civil(shown.context_date)+'.':'Anamnese ainda sem registro anterior.'}</div>}
                {shown.status!=='INELIGIBLE'&&clinicalGroups.filter(g=>g.tab===tab).map(g=>{
                  const conditional=g.fields.filter(f=>deps[f.key as Key]&&f.kind==='text'&&applies(shown.values,f.key as Key))
                  return <section key={g.title}>{block(g.title,g.icon,g.tab===2&&g.title==='Objetivos do acompanhamento'&&shown.goal_date?'Vigentes desde '+civil(shown.goal_date):g.aux)}<div className="cr-grid">{g.fields.map(f=>renderField(f,shown,conditional.length===1&&conditional[0]===f?12:f.span))}</div></section>
                })}
                {shown.status==='FINALIZED'&&tab===0&&<section className="cr-addenda">{block('Adendos','note')}
                  {!shown.addenda.length&&!addOpen&&<small>Nenhum adendo registrado.</small>}
                  {shown.addenda.map(a=><section key={a.id}><div className="cr-sub"><Icon name="user"/><b>{a.author}</b> · {timestamp(a.created_at,data.zone)}</div><span className="cr-lbl">Justificativa</span><div className="cr-readout cr-txt">{a.reason}</div><span className="cr-lbl">Adendo</span><div className="cr-readout cr-txt">{a.text}</div></section>)}
                  {addOpen&&<section><div className="cr-grid"><div className="cr-field cr-s12"><label htmlFor="cr-add-reason">Justificativa do adendo</label><textarea id="cr-add-reason" maxLength={1000} value={addReason} disabled={addBusy||!!addTask.current} onChange={e=>setAddReason(e.target.value)}/></div><div className="cr-field cr-s12"><label htmlFor="cr-add-text">Conteúdo do adendo</label><textarea id="cr-add-text" maxLength={4000} value={addText} disabled={addBusy||!!addTask.current} onChange={e=>setAddText(e.target.value)}/></div></div>{addError&&<p role="alert" className="cr-error">{addError}</p>}<div className="cr-flex cr-wrap"><button type="button" disabled={addBusy||!!addTask.current} onClick={clearAddenda}>Cancelar</button><button type="button" className="cr-primary" disabled={addBusy} onClick={()=>void appendAddendum(shown)}>{addBusy?'Registrando…':addTask.current?'Tentar novamente':'Registrar adendo'}</button></div></section>}
                </section>}
              </>}
            </div>}
          </article>
        </div>
        <footer><div id="cr-status" role="status"><Icon name={status==='saved'&&editor?'check':historical?'lock':'pen'}/>{statusText}</div>
          <div className="cr-footactions">
            {reviewConflict?null:compare?<button type="button" className="cr-primary" onClick={closeComparison}>Voltar à ficha</button>:<>
              {editor&&status==='conflict'&&<button type="button" onClick={()=>void reviewRemote()}>Revisar versão do servidor</button>}
              {retryTask&&<button type="button" onClick={()=>void save(false,true)}>Tentar novamente</button>}
              {isEditing&&status!=='conflict'&&!retryTask&&<><button type="button" disabled={status==='saving'||!unsaved(editor)} onClick={()=>void save()}>Salvar rascunho</button><button type="button" className="cr-primary" disabled={status==='saving'} onClick={()=>void save(true)}>Finalizar evolução</button></>}
              {shown?.confirmation_pending&&<button type="button" className="cr-primary" onClick={()=>void confirmAttendance(shown)}>Confirmar realização</button>}
              {shown&&!isEditing&&editable(shown)&&<button type="button" className="cr-primary" disabled={operation.current} onClick={()=>openEditor(shown)}>{shown.status==='DRAFT'?'Retomar rascunho':'Registrar evolução'}</button>}
              {shown?.status==='FINALIZED'&&!addOpen&&<button type="button" onClick={()=>{setTab(0);setAddOpen(true);requestAnimationFrame(()=>document.getElementById('cr-add-reason')?.focus())}}>Adicionar adendo</button>}
              {historical&&current&&current.id!==selectedId?<button type="button" onClick={()=>go(current.id)}>Voltar a {current.date===data.today?'hoje':civil(current.date,true)} <Icon name="next"/></button>:tab===3?<button type="button" onClick={()=>setTab(0)}>Voltar à sessão</button>:<button type="button" disabled={selIndex<0||selIndex===records.length-1&&!data.history_next} onClick={()=>selIndex===records.length-1?void moreHistory(true):go(records[selIndex+1].id)}><Icon name="prev"/>Consulta anterior</button>}
            </>}
          </div>
          {saveError&&<div role="alert" className="cr-error">{saveError}</div>}
        </footer>
      </main>
      <div className="cr-split cr-legend"><small>Registro clínico confidencial · Acesso exclusivo do profissional responsável.</small><button type="button" onClick={navigateBack}>Voltar ao painel</button></div>
    </div>
    {renderTooltip()}
  </div>
}
function timestamp(value:string,zone:string) { try{return new Intl.DateTimeFormat('pt-BR',{timeZone:zone,dateStyle:'short',timeStyle:'short'}).format(new Date(value))}catch{return civil(value)} }

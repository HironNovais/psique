import {clinicalFields, type ClinicalKey, type ClinicalValues, type ClinicalVisit} from '../clinical-contract.ts'

export type Editor = {id:string; revision:number; version:string; occurrence_version:string; reviewed:boolean; base:ClinicalValues; values:ClinicalValues; raw:Partial<Record<ClinicalKey,string>>}
const coupled:ClinicalKey[][]=[['allergy','allergyText'],['med','medText'],['continue','outcome'],['goal','goalstate']]
export const fieldGroups:ClinicalKey[][]=[...coupled,...clinicalFields.map(f=>f.key).filter(k=>!coupled.some(g=>g.includes(k))).map(k=>[k])]
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b)
export function makeEditor(v:ClinicalVisit):Editor {
  return {id:v.id,revision:v.revision,version:v.version,occurrence_version:v.occurrence_version,reviewed:false,base:v.values,values:v.values,raw:{}}
}
export function reconcileEditor(local:Editor,remote:ClinicalVisit,base=local.base) {
  const values={...remote.values},raw={...local.raw},conflicts:ClinicalKey[]=[]
  for(const group of fieldGroups){
    const changed=group.some(k=>!same(local.values[k],base[k])||k in local.raw)
    const incoming=group.some(k=>!same(remote.values[k],base[k]))
    if(changed){
      for(const k of group)Object.assign(values,{[k]:local.values[k]})
      if(incoming&&group.some(k=>!same(local.values[k],remote.values[k])))conflicts.push(...group)
    }else for(const k of group)delete raw[k]
  }
  return {editor:{...local,revision:remote.revision,version:remote.version,occurrence_version:remote.occurrence_version,base:remote.values,values,raw,reviewed:false},conflicts}
}

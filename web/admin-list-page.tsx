import './admin-list-page.css'
import { useState } from 'react'

export function useListPage<F extends string>(initial:F) {
  const [search,setSearch]=useState('')
  const [filter,setFilter]=useState<F>(initial)
  const [cursors,setCursors]=useState<string[]>([])
  function apply(nextSearch:string,nextFilter:F) {
    setSearch(nextSearch.trim()); setFilter(nextFilter); setCursors([])
  }
  function next(cursor:string){setCursors(old=>[...old,cursor])}
  function previous(){setCursors(old=>old.slice(0,-1))}
  function reset(){setCursors([])}
  const params=new URLSearchParams({filter})
  if(search)params.set('search',search)
  if(cursors.length)params.set('cursor',cursors.at(-1)!)
  return {search,filter,apply,next,previous,reset,query:params.toString(),page:cursors.length+1}
}
export function ListControls<F extends string>({list,filters,label,searchable=true}:{list:ReturnType<typeof useListPage<F>>,filters:readonly (readonly [F,string])[],label:string,searchable?:boolean}){
  const [draft,setDraft]=useState(list.search)
  const [choice,choose]=useState(list.filter)
  return <form className="adminListControls" onSubmit={e=>{e.preventDefault();list.apply(draft,choice)}}>
    {searchable&&<label className="field">Buscar {label}<input type="search" value={draft} maxLength={254} onChange={e=>setDraft(e.target.value)} placeholder="Nome, e-mail ou CRP"/></label>}
    <label className="field">Situação<select value={choice} onChange={e=>choose(e.target.value as F)}>{filters.map(([value,text])=><option key={value} value={value}>{text}</option>)}</select></label>
    <button type="submit" className="secondary">Aplicar filtros</button>
  </form>
}
export function ListNavigation({page,cursor,next,previous}:{page:number,cursor:string|null|undefined,next:(cursor:string)=>void,previous:()=>void}){
  return <div className="adminListNavigation" aria-label="Paginação">
    <small>Página {page}</small>
    <button type="button" className="secondary" disabled={page===1} onClick={previous}>Anterior</button>
    <button type="button" className="secondary" disabled={!cursor} onClick={()=>cursor&&next(cursor)}>Próxima</button>
  </div>
}

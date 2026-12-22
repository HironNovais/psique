import { useEffect, useRef, useState } from 'react'
import type { Page } from '../contracts.ts'
import { api, message } from './common.tsx'

type Person = { id: string }
type Result<T, P extends Page<T>> = {
  key: string
  data?: P
  pages: number
  pending: boolean
  error: string
}

// Uma nova pesquisa ou alteração local invalida respostas antigas. Atualizar a
// primeira página não fecha um formulário já aberto; histórico expandido só
// volta ao início por ação explícita, filtros ou gravação.
export function usePages<T extends Person, P extends Page<T>>(path: string|null, input: object, revision = 0, refreshFirst = false) {
  const query = JSON.stringify(input)
  const key = JSON.stringify([path,query,revision])
  const state = useRef<Result<T,P>>({key,pages:0,pending:false,error:''})
  const generation=useRef(0)
  const [view,setView]=useState(state.current)

  function update(result: Result<T,P>) {
    state.current=result
    setView(result)
  }
  async function fetchPage(next: boolean) {
    if (!path || state.current.key!==key || state.current.pending) return
    const saved = state.current
    const cursor = next ? saved.data?.next_cursor : undefined
    if (next && !cursor) return
    const requested = generation.current
    update({...saved,pending:true,error:''})
    try {
      const result=await api<P>(path,{...JSON.parse(query),cursor})
      if(generation.current!==requested || state.current.key!==key)return
      if(next && saved.data){
        const seen=new Set(saved.data.items.map(item=>item.id))
        const items=[...saved.data.items,...result.items.filter(item=>!seen.has(item.id))]
        update({key,data:{...result,items},pages:saved.pages+1,pending:false,error:''})
      }else{
        update({key,data:result,pages:1,pending:false,error:''})
      }
    }catch(error){
      if(generation.current!==requested || state.current.key!==key)return
      update({...saved,pending:false,error:message(error)})
    }
  }
  useEffect(()=>{
    generation.current++
    update({key,pages:0,pending:false,error:''})
    const initial=setTimeout(()=>void fetchPage(false),JSON.parse(query).search ? 120 : 0)
    const refresh=()=>{
      if(refreshFirst && state.current.key===key && state.current.pages<=1 && !document.hidden)
        void fetchPage(false)
    }
    const timer=refreshFirst?setInterval(refresh,60000):undefined
    if(refreshFirst)window.addEventListener('focus',refresh)
    return()=>{
      generation.current++
      clearTimeout(initial)
      clearInterval(timer)
      window.removeEventListener('focus',refresh)
    }
  },[key,refreshFirst])
  const current=view.key===key?view:undefined
  return {
    data:current?.data,
    pending:!!current?.pending || (!!path && !current?.data && !current?.error),
    error:current?.error??'',
    next:()=>void fetchPage(true),
    refresh:()=>void fetchPage(false),
    // Gravação confirmada atualiza os itens carregados sem perder a posição.
    // Invalida respostas iniciadas antes da gravação.
    mutate:(recipe:(current:P)=>P)=>{
      const saved=state.current
      if(saved.key!==key || !saved.data)return
      generation.current++
      update({...saved,data:recipe(saved.data),pending:false,error:''})
    },

  }
}

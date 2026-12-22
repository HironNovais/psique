import { Feedback } from './common.tsx'
export function ListPager({size,total,matching,more,pending,error,next,refresh}:{
  size:number; total?:number; matching?:number; more:boolean; pending:boolean; error?:string; next:()=>void; refresh:()=>void
}){
  return <>
    <Feedback error={error ?? ''}/>
    <p role="status" className="notice">
      {total===undefined ? (pending?'Buscando registros…':'Não foi possível obter a contagem. Atualize a lista.') :
        `${size} exibidos de ${matching} nesta seleção · ${total} no total`}
      {matching!==undefined&&size>matching ? ' · Os registros mudaram. Atualize a lista.' : ''}
    </p>
    <div className="actions">
      <button type="button" className="secondary" disabled={pending} onClick={refresh}>Atualizar lista</button>
      {more&&<button type="button" className="primary" disabled={pending} onClick={next}>{pending?'Carregando…':'Carregar mais'}</button>}
    </div>
  </>
}

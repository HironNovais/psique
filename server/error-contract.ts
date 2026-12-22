import type { FastifyInstance } from 'fastify'
import { apiError, apiErrorCode, type ApiErrorCode } from '../contracts.ts'

const categories: Record<number,ApiErrorCode> = {
  400:'validation', 401:'unauthenticated', 403:'forbidden', 404:'not_found',
  409:'conflict', 413:'payload_too_large', 415:'unsupported_media', 422:'provider_refused',
  429:'rate_limited', 502:'provider_unavailable', 503:'unavailable', 504:'provider_unavailable',
}
export function errorContract(app:FastifyInstance) {
  app.addHook('onRequest', async(req,reply)=>{ if(req.url.startsWith('/api/')) reply.header('X-Request-Id',req.id) })
  app.addHook('onSend',async(req,reply,payload)=>{
    if(!req.url.startsWith('/api/') || req.routeOptions.url==='/api/ready' || reply.statusCode<400 || typeof payload!=='string') return payload
    if(!String(reply.getHeader('content-type')??'').includes('application/json')) return payload
    let body:unknown
    try{body=JSON.parse(payload)}catch{return payload}
    if(!body || typeof body!=='object' || !('message' in body) || typeof body.message!=='string') return payload
    const source=body as Record<string,unknown>
    const fallback=categories[reply.statusCode]??(reply.statusCode>=500?'internal':'invalid_request')
    const selected=apiErrorCode.safeParse(source.code)
    const parsed=apiError.safeParse({
      message:reply.statusCode===404 && !req.routeOptions.url ? 'Recurso não encontrado.' : source.message,
      fields:source.fields,
      code:selected.success?selected.data:fallback,
      request_id:req.id,
    })
    if(!parsed.success)return JSON.stringify({message:'Não foi possível concluir. Tente novamente.',code:fallback,request_id:req.id})
    // Compatibilidade aditiva: preserve campos extras de uma resposta de erro
    // de operação que já esteja documentada, e somente acrescente metadados controlados.
    return JSON.stringify({...source,...parsed.data})
  })
}

import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, seedOffice, seedSession } from './fixture.ts'
import type { NotificationPage, Page, SignupReview } from '../contracts.ts'

test('Inbox paginado preserva ordem precisa, filtros globais, contador completo e leitura fora da primeira página',async(t)=>{
  const clock=()=>new Date('2032-06-01T12:00:00Z')
  const {app,db}=await fixture(t,false,clock)
  const a=await seedOffice(db,'inbox-a@example.test','01/991')
  const b=await seedOffice(db,'inbox-b@example.test','01/992')
  await seedSession(db,'inbox-token-a',a.id)
  await seedSession(db,'inbox-token-b',b.id)
  for(const [office,total] of [[a,127],[b,103]] as const){
    await db.query("INSERT INTO signup_requests(id,email,requested_at,expires_at,verified_at) VALUES($1,$2,'2031-12-01','2031-12-01','2031-12-01')",[office.id,office.id+'@example.test'])
    await db.query(`INSERT INTO organization_trials(organization_id,account_id,request_id,document_tag,started_at,ends_at,days,notice_days,consent_version)
      SELECT $1::uuid,$2::uuid,$2::uuid,$2::uuid::text,'2031-12-01','2031-12-01'::timestamptz+interval '180 days',180,array_agg(n),'test' FROM generate_series(0,$3::int-1)n`,
      [office.psychologist_id,office.id,total])
    await db.query(`INSERT INTO trial_events(organization_id,days_before,due_at)
      SELECT organization_id,n,ends_at-n*interval '24 hours' FROM organization_trials CROSS JOIN unnest(notice_days) n WHERE organization_id=$1`,[office.psychologist_id])
    // Muitos avisos com empate exato e datas diferentes apenas em microssegundos.
    await db.query(`INSERT INTO account_notices(organization_id,recipient,event,days_before,delivered_at,read_at)
      SELECT organization_id,$2,'trial',days_before,'2032-05-01 12:00:00'::timestamptz+(days_before%3)*interval '1 microsecond',
       CASE WHEN days_before%4=0 THEN '2032-05-01 14:00:00'::timestamptz END
      FROM trial_events WHERE organization_id=$1`,[office.psychologist_id,office.id])
  }
  const call=(path:string,payload?:object,token='inbox-token-a')=>app.inject({
    url:'/api/'+path,method:payload?'POST':'GET',payload,cookies:{psique:token},headers:{'x-psique':'1'},
  })
  const expected=async(org:string,filter:'all'|'read'|'unread')=>(await db.query(
    "SELECT id FROM account_notices WHERE organization_id=$1 AND ($2='all' OR ($2='read')=(read_at IS NOT NULL)) ORDER BY delivered_at DESC,id DESC",[org,filter]
  )).rows.map(r=>r.id)
  const all=await expected(a.psychologist_id,'all'),read=await expected(a.psychologist_id,'read'),unread=await expected(a.psychologist_id,'unread')
  assert.equal(all.length,127)
  const legacy=(await call('notifications')).json<NotificationPage>()
  assert.equal(legacy.items.length,50)
  assert.ok(legacy.next_cursor)
  assert.equal(legacy.unread,unread.length)
  assert.deepEqual((await call('notifications?count=1')).json(),{unread:unread.length})
  const walk=async(filter:'all'|'read'|'unread',want:string[])=>{
    let cursor:string|undefined
    const seen:string[]=[]
    for(let i=0;i<35;i++){
      const result=await call('notifications/page',{filter,limit:7,cursor})
      assert.equal(result.statusCode,200,result.body)
      const page=result.json<NotificationPage>()
      assert.equal(page.unread,unread.length)
      assert.ok(page.items.length<=7)
      seen.push(...page.items.map(x=>x.id))
      cursor=page.next_cursor??undefined
      if(!cursor)break
    }
    assert.deepEqual(seen,want,filter)
  }
  await walk('all',all);await walk('read',read);await walk('unread',unread)
  const first=(await call('notifications/page',{filter:'all',limit:9})).json<NotificationPage>()
  const cursor=first.next_cursor!
  assert.equal((await call('notifications/page',{filter:'read',limit:9,cursor})).statusCode,400)
  assert.equal((await call('notifications/page',{filter:'all',limit:9,cursor},'inbox-token-b')).statusCode,400)
  assert.equal((await call('notifications/page',{filter:'all',limit:9,cursor:cursor+'b'})).statusCode,400)
  assert.equal((await call('notifications/page',{filter:'all',limit:0})).statusCode,400)
  const other=await call('notifications/page',{filter:'all',limit:90},'inbox-token-b')
  assert.equal(other.statusCode,200)
  const otherIds=await expected(b.psychologist_id,'all')
  assert.deepEqual(other.json<NotificationPage>().items.map(x=>x.id),otherIds.slice(0,90))
  assert.equal((await call('notifications/read',{id:otherIds[0]})).statusCode,404)
  const old=all.slice(100).find(id=>unread.includes(id))!
  assert.ok(old)
  const marked=await call('notifications/read',{id:old})
  assert.equal(marked.statusCode,200,marked.body)
  assert.equal(marked.json().unread,unread.length-1)
  const repeated=await call('notifications/read',{id:old})
  assert.deepEqual(repeated.json(),marked.json())
  assert.deepEqual((await call('notifications?count=1')).json(),{unread:unread.length-1})
  assert.equal((await db.query('SELECT read_at IS NOT NULL AS read FROM account_notices WHERE id=$1',[old])).rows[0].read,true)
  assert.equal((await call('notifications?count=1',undefined,'inbox-token-b')).json().unread,(await expected(b.psychologist_id,'unread')).length)
})

test('Fila administrativa oferece continuação após 100, conserva legado e só aceita decisões por administrador',async(t)=>{
  const {app,db,admin}=await fixture(t)
  const a=await seedOffice(db,'review-tenant-a@example.test','01/993')
  const b=await seedOffice(db,'review-tenant-b@example.test','01/994')
  await seedSession(db,'review-owner-a',a.id)
  await seedSession(db,'review-owner-b',b.id)
  const login=()=>app.inject({method:'POST',url:'/api/login',payload:admin,headers:{'x-psique':'1'}})
  const root=(await login()).cookies[0].value
  const second=(await login()).cookies[0].value
  const call=(path:string,payload?:object,token=root)=>app.inject({url:'/api/admin/signup-reviews'+path,method:payload?'POST':'GET',payload,cookies:{psique:token},headers:{'x-psique':'1'}})
  await db.query(`WITH q AS (
    INSERT INTO signup_requests(id,email,requested_at,expires_at,verified_at)
    SELECT gen_random_uuid(),'pending-'||n||'@example.test','2030-01-01','2030-01-02',
      CASE WHEN n%11<>0 THEN '2030-01-01'::timestamptz+(n%3)*interval '1 microsecond' END
    FROM generate_series(1,135)n RETURNING id,email
   )
   INSERT INTO signup_reviews(request_id,name,organization,activity,document_tag,reason)
   SELECT id,'Pessoa fictícia','Organização fictícia','other','opaque-tag','document' FROM q`)
  const sorted=(await db.query("SELECT r.id FROM signup_reviews r JOIN signup_requests q ON q.id=r.request_id WHERE r.decision IS NULL ORDER BY coalesce(q.verified_at,'infinity'::timestamptz),r.id")).rows.map(x=>x.id)
  assert.equal(sorted.length,135)
  const legacy=await call('')
  assert.equal(legacy.json().length,100)
  const legacyCursor=legacy.headers['x-psique-next-cursor']
  assert.equal(typeof legacyCursor,'string')
  const remaining=await call('/page',{limit:100,cursor:legacyCursor})
  assert.equal(remaining.statusCode,200,remaining.body)
  assert.deepEqual(remaining.json<Page<SignupReview>>().items.map(x=>x.id),sorted.slice(100))
  assert.equal((await call('/page',{limit:12},'review-owner-a')).statusCode,403)
  assert.equal((await call('/page',{limit:12},'review-owner-b')).statusCode,403)
  let cursor:string|undefined, ids:string[]=[]
  for(let i=0;i<15;i++){
    const res=await call('/page',{limit:12,cursor})
    assert.equal(res.statusCode,200,res.body)
    const page=res.json<Page<SignupReview>>()
    assert.doesNotMatch(res.body,/opaque-tag|document_tag|token_hash|password_hash/)
    if(i===0){
      assert.equal((await call('/page',{limit:12,cursor:page.next_cursor},second)).statusCode,400)
      assert.equal((await call('/page',{limit:13,cursor:page.next_cursor})).statusCode,400)
    }
    ids.push(...page.items.map(x=>x.id));cursor=page.next_cursor??undefined
    if(!cursor)break
  }
  assert.deepEqual(ids,sorted)
  const later=sorted[120]
  assert.equal((await call('/'+later,{decision:'closed'},'review-owner-b')).statusCode,403)
  assert.equal((await call('/'+later,{decision:'closed'})).statusCode,200)
  assert.equal((await call('/'+later,{decision:'closed'})).statusCode,409)
  assert.equal((await db.query('SELECT decision FROM signup_reviews WHERE id=$1',[later])).rows[0].decision,'closed')
  const after=(await db.query('SELECT count(*)::int n FROM signup_reviews WHERE decision IS NULL')).rows[0].n
  assert.equal(after,134)
})

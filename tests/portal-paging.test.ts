import assert from 'node:assert/strict'
import test from 'node:test'
import {fixture,seedOffice} from './fixture.ts'
import {tokenHash} from '../server/auth.ts'
test('Portal paginado mantém totais de sessões, saldo e isolamento acima de 100 registros',async t=>{
 const {app,db}=await fixture(t,false,()=>new Date('2032-03-01T12:00Z'))
 const owner=await seedOffice(db,'portal-pages@example.test','12/4510'),other=await seedOffice(db,'portal-other@example.test','12/4511')
 async function patient(org:string,email:string,token:string){
  const id=(await db.query("INSERT INTO patients(psychologist_id,name,email,frequency,portal_password) VALUES($1,'Pessoa fictícia',$2,'weekly','x') RETURNING id",[org,email])).rows[0].id
  await db.query("INSERT INTO patient_sessions VALUES($1,$2,$3,0,0,now()+interval '1 hour')",[tokenHash(token),org,id])
  return id
 }
 const org=owner.psychologist_id,id=await patient(org,'p@example.test','portal-a')
 await patient(org,'q@example.test','portal-q')
 await patient(other.psychologist_id,'r@example.test','portal-r')
 const {rows}=await db.query(`INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode,status)
   SELECT $1,$2,'2031-01-01 12:00:00.123456Z','2031-01-01 13:00:00Z','in_person','completed' FROM generate_series(1,120)n RETURNING id`,[org,id])
 await db.query(`INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode,status) VALUES
 ($1,$2,'2032-03-02 12:00Z','2032-03-02 13:00Z','online','scheduled'),
 ($1,$2,'2032-03-03 12:00Z','2032-03-03 13:00Z','online','scheduled'),
 ($1,$2,'2032-05-01 12:00Z','2032-05-01 13:00Z','online','cancelled'),
 ($1,$2,'2031-01-02 12:00Z','2031-01-02 13:00Z','online','scheduled')`,[org,id])
 await db.query(`INSERT INTO patient_charges(psychologist_id,patient_id,appointment_id,source,method,cents,due,state,reference)
 SELECT $1,$2,ap.id,'manual','pix',10000,'2032-03-10',CASE WHEN row_number() OVER(ORDER BY ap.id)<=60 THEN 'paid' ELSE 'open' END,'manual-b-'||gen_random_uuid()::text
 FROM appointments ap WHERE ap.id=ANY($3::uuid[])`,[org,id,rows.map(r=>r.id)])
 const call=(url:string,token='portal-a',payload?:object)=>app.inject({url:'/api/portal/'+url,method:payload?'POST':'GET',payload,headers:{'x-psique':'1'},cookies:{psique_patient:token}})
 const res=await call('summary');assert.equal(res.statusCode,200,res.body)
 const data=res.json()
 assert.deepEqual(data.counts,{upcoming:2,completed:120,cancelled:1,previous:1})
 assert.equal(data.next.date,'2032-03-02');assert.equal(data.activity.length,3)
 assert.equal(data.finance.total,120);assert.equal(data.finance.outstanding,60);assert.equal(data.finance.cents,600000)
 assert.equal('items' in data,false);assert.equal('charges' in data,false)
 assert.equal((await call('me')).statusCode,409)
 for(const [endpoint,filter] of [['sessions/page','completed'],['statement/page',undefined]] as const){
   let next:string|undefined,ids=new Set<string>()
   for(let i=0;i<20;i++){
     const first=await call(endpoint,'portal-a',{cursor:next,limit:17,...(filter?{filter}:{})})
     assert.equal(first.statusCode,200,first.body)
     const page=first.json();assert.equal(page.total,120);assert.ok(page.items.length<=17)
     for(const item of page.items){assert.ok(!ids.has(item.id));ids.add(item.id)}
     if(i===0){assert.equal((await call(endpoint,'portal-q',{cursor:page.next_cursor,limit:17,...(filter?{filter}:{})})).statusCode,400);assert.equal((await call(endpoint,'portal-r',{cursor:page.next_cursor,limit:17,...(filter?{filter}:{})})).statusCode,400)}
     next=page.next_cursor;if(!next)break
   }
   assert.equal(ids.size,120)
 }
 assert.equal((await call('summary','portal-q')).json().finance.total,0)
 await db.query('UPDATE patients SET portal_version=portal_version+1 WHERE id=$1',[id])
 assert.equal((await call('summary')).statusCode,401)
 assert.equal((await call('sessions/page','portal-a',{filter:'completed'})).statusCode,401)
 assert.equal((await call('statement/page','portal-a',{})).statusCode,401)
})

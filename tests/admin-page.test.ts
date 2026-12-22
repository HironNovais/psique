import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, seedOffice, seedSession, seedMember } from './fixture.ts'
import { fakePlatform } from './platform-fake.ts'

test('Admin: páginas de consultórios, assinaturas e faturas com totais globais exatos; titular só o próprio histórico',async t=>{
  const {app,db,admin}=await fixture(t,false,()=>new Date('2032-03-01T12:00Z'))
  const root=(await app.inject({url:'/api/login',method:'POST',payload:admin,headers:{'x-psique':'1'}})).cookies[0].value
  const owners=[]
  for(let i=0;i<112;i++){
    const n=String(i).padStart(3,'0')
    owners.push(await seedOffice(db,'office'+n+'@example.test', '12/'+String(20000+i),'Clínica '+n))
  }
  const a=owners[0], b=owners[111]
  await db.query("UPDATE organizations SET billing_blocked=true WHERE id=ANY($1::uuid[])",[[a.psychologist_id,b.psychologist_id]])
  for(let i=0;i<112;i++){
    const org=owners[i].psychologist_id
    await db.query("INSERT INTO platform_subscriptions(psychologist_id,environment,customer_id,subscription_id,cents,first_due,phase,status) VALUES($1,'sandbox',$2,$3,$4,'2020-01-01','linked','ACTIVE')",[org,'cus_page'+i,'sub_page'+i,10000+i])
    await db.query("INSERT INTO platform_invoices(psychologist_id,subscription_id,payment_id,cents,due,status,financial_verified) VALUES($1,$2,$3,$4,'2032-02-01',$5,true)",[org,'sub_page'+i,'pay_page'+i,10000+i,i%2?'OVERDUE':'RECEIVED'])
  }
  // One owner's history alone exceeds the page limit; same due-date ties cross boundaries.
  await db.query("INSERT INTO platform_invoices(psychologist_id,subscription_id,payment_id,cents,due,status,financial_verified) SELECT $1,'sub_page0','pay_old'||n,1000,'2029-01-01'::date+n,'PENDING',true FROM generate_series(1,120) n",[a.psychologist_id])
  await seedSession(db,'owner-a',a.id);await seedSession(db,'owner-b',b.id)
  const staff=await seedMember(db,a.psychologist_id,'professional','page-staff@example.test','password example')
  await seedSession(db,'staff',staff.id)
  const read=(path:string,token=root)=>app.inject({url:'/api/'+path,cookies:{psique:token},headers:{'x-psique':'1'}})
  const unique=(rows:{id:string}[])=>new Set(rows.map(r=>r.id)).size
  async function all(path:string,field:'items'|'accounts',cursorField:'next_cursor'|'accounts_cursor',token=root){
    let cursor:string|null=null,rows:any[]=[]
    do {
      const glue=path.includes('?')?'&':'?'
      const reply=await read(path+glue+'limit=25'+(cursor?'&cursor='+encodeURIComponent(cursor):''),token)
      assert.equal(reply.statusCode,200,reply.body)
      const body=reply.json()
      assert.ok(body[field].length<=25)
      rows.push(...body[field]);cursor=body[cursorField]
    } while(cursor)
    return rows
  }
  const directory=await read('admin/psychologists?limit=5')
  assert.equal(directory.statusCode,200,directory.body)
  assert.equal(directory.json().totals.all,112)
  assert.equal(directory.json().totals.restricted,2)
  const offices=await all('admin/psychologists','items','next_cursor')
  assert.equal(new Set(offices.map(r=>r.psychologist_id)).size,112)
  const match=await read('admin/psychologists?search=clinica%20111')
  assert.equal(match.json().items[0].psychologist_id,b.psychologist_id)
  assert.equal(match.json().totals.all,112)
  assert.equal((await read('admin/psychologists?search=other&cursor='+directory.json().next_cursor)).statusCode,400)
  assert.equal((await read('admin/psychologists','owner-a')).statusCode,403)
  const sub=await read('subscription?limit=5&search=clinica%20111')
  assert.equal(sub.statusCode,200,sub.body)
  const summary=sub.json()
  assert.equal(summary.accounts.length,1)
  assert.equal(summary.accounts[0].psychologist_id,b.psychologist_id)
  assert.equal(summary.mrr,1120000+111*112/2)
  assert.deepEqual(summary.totals,{all:112,active:112,inactive:0,restricted:2})
  assert.equal(new Set((await all('subscription','accounts','accounts_cursor')).map(r=>r.psychologist_id)).size,112)
  const one=await read('subscription/history?limit=5')
  assert.equal(one.statusCode,200,one.body)
  assert.equal(one.json().counts.open,120)
  assert.equal(one.json().counts.paid,56)
  assert.equal(one.json().counts.late,56)
  assert.equal(one.json().totals.open,120000)
  assert.equal(one.json().totals.paid,560000+2*(55*56/2))
  assert.equal(one.json().totals.late,560000+56+2*(55*56/2))
  const history=await all('subscription/history','items','next_cursor')
  assert.equal(history.length,232)
  assert.equal(unique(history),232)
  const late=await all('subscription/history?filter=late','items','next_cursor')
  assert.equal(late.length,56)
  assert.ok(late.every(r=>r.state==='late'))
  const only=await all('subscription/history?search=clinica%20111','items','next_cursor')
  assert.equal(only.length,1)
  assert.equal((await read('subscription/history?filter=paid&cursor='+one.json().next_cursor)).statusCode,400)
  assert.equal((await read('subscription/history?cursor='+one.json().next_cursor,'owner-a')).statusCode,400)
  assert.equal((await read('subscription/history','staff')).statusCode,403)
  const mine=await all('subscription/history','items','next_cursor','owner-a')
  assert.equal(mine.length,121)
  assert.equal(unique(mine),121)
  assert.ok(mine.every(r=>r.person==='Clínica 000'))
  assert.equal((await read('subscription/history','owner-b')).json().items.length,1)
  assert.equal((await read('subscription?search=clinica','owner-a')).statusCode,400)
  assert.equal((await read('subscription/history?search=clinica','owner-a')).statusCode,400)
  const owner=(await read('subscription','owner-a')).json().accounts[0]
  assert.equal(owner.invoices.length,50)
  assert.equal(owner.invoices_truncated,true)
})


test('Titular mantém ação da primeira fatura mesmo fora das 50 faturas mais recentes',async t=>{
  const fake=fakePlatform()
  const {app,db,admin}=await fixture(t,false,()=>new Date('2032-01-31T12:00Z'),null,fake.provider)
  const a=await seedOffice(db,'first-page@example.test','11/444')
  await seedSession(db,'first-page-owner',a.id)
  const root=(await app.inject({url:'/api/login',method:'POST',payload:admin,headers:{'x-psique':'1'}})).cookies[0].value
  const call=(path:string,token:string,payload?:object,method='POST')=>app.inject({url:'/api/'+path,method:payload?method as 'POST'|'PUT':'GET',payload,cookies:{psique:token},headers:{'x-psique':'1'}})
  assert.equal((await call('admin/price',root,{version:0,amount:'92',reason:'Teste mensal'},'PUT')).statusCode,200)
  const bought=await call('subscription/order','first-page-owner',{method:'BOLETO',document:'12345678909',due:'2032-01-31',version:1,cents:9200,payer_name:'Pagador Exemplo',payer_email:'payer@example.test',consent:'monthly-v1'})
  assert.ok([200,201,202].includes(bought.statusCode),bought.body)
  const before=(await call('subscription','first-page-owner')).json().accounts[0]
  assert.ok(before.initial_invoice?.payable)
  const id=before.initial_invoice.id
  const {rows:[sub]}=await db.query('SELECT subscription_id FROM platform_subscriptions WHERE psychologist_id=$1',[a.psychologist_id])
  await db.query("INSERT INTO platform_invoices(psychologist_id,subscription_id,payment_id,cents,due,status,financial_verified) SELECT $1,$2,'pay-page-later'||n,9200,('2032-01-31'::date+n*interval '1 month')::date,'PENDING',true FROM generate_series(1,55) n",[a.psychologist_id,sub.subscription_id])
  const after=(await call('subscription','first-page-owner')).json().accounts[0]
  assert.equal(after.invoices.length,50)
  assert.equal(after.invoices.some((bill:{id:string})=>bill.id===id),false)
  assert.equal(after.initial_invoice.id,id)
  assert.equal(after.initial_invoice.payable,true)
  const first=(await call('subscription/history','first-page-owner')).json()
  assert.equal(first.items.length,50)
  assert.equal(first.next_cursor!==null,true)
  const next=(await call('subscription/history?cursor='+first.next_cursor,'first-page-owner')).json()
  assert.ok(next.items.some((bill:{id:string})=>bill.id===id))
})

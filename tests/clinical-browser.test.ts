import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { chromium, type Page } from 'playwright'
import { fixture, seedOffice, seedSession } from './fixture.ts'
import { clinicalFields, emptyClinicalValues, type ClinicalValues, type ClinicalVisit } from '../clinical-contract.ts'

const evidence='private/prontuario-comparacao'
const reference=pathToFileURL(resolve('docs/design/prontuario-psique-compacto.html')).href
const dimensions=[[320,900],[390,900],[768,900],[1024,900],[1366,768],[1366,900],[1440,768],[1440,900]] as const
const tabs=['Sessão','Anamnese','Plano','Indicadores']
async function capture(page:Page,name:string){
  const size=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}))
  assert.ok(size.scroll<=size.width+1,`${name} transborda: ${size.scroll}/${size.width}`)
  // A captura de página inteira pode redimensionar a tela e fechar a comparação.
  const comparison = name.endsWith('-comparador-campo')
  const bubble = page.getByRole('tooltip')
  if (comparison) {
    await bubble.waitFor({ timeout: 5000 })
    assert.match(await bubble.innerText(), /72.*kg/, name)
    assert.ok(await bubble.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const front = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight &&
        !!front && el.contains(front)
    }), name + ' fora da tela ou coberto')
  }
  await page.screenshot({path:`${evidence}/${name}.png`,fullPage:!comparison,animations:'disabled'})
  if (comparison) assert.ok(await bubble.isVisible(), name + ' desapareceu durante a captura')
}
function valuesFromReference(r:Record<string,unknown>):ClinicalValues{
  const v=emptyClinicalValues() as Record<string,unknown>
  for(const f of clinicalFields){
    const x=r[f.key]
    if(x===null||x===undefined||x==='')continue
    if(f.kind==='choice')v[f.key]=f.options?.find(o=>o.label===x)?.code??null
    else if(f.kind==='occupation')v[f.key]='ANALYST_PROJECTS'
    else if(f.kind==='number'||f.kind==='scale')v[f.key]=Number(x)
    else v[f.key]=x
  }
  return v as ClinicalValues
}

test('Prontuário individual integrado reproduz quatro abas e comparação do protótipo nas oito resoluções',async t=>{
  await mkdir(evidence,{recursive:true})
  const now=new Date('2026-12-23T14:00:00Z')
  const {app,db}=await fixture(t,true,()=>now)
  const office=await seedOffice(db,'livia-visual@example.test','12/4512','Lívia Costa')
  const token=randomUUID();await seedSession(db,token,office.id)
  const patient=(await db.query("INSERT INTO patients(psychologist_id,name,email,frequency,registration) VALUES($1,'Ana Martins','ana-visual@example.test','weekly',$2) RETURNING id",[office.psychologist_id,{birth_date:'1994-05-14'}])).rows[0].id
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});t.after(()=>browser.close())
  const ref=await browser.newPage({viewport:{width:1440,height:900},locale:'pt-BR'});await ref.goto(reference)
  // The approved static model is read in tests only. Production neither imports nor serves its script.
  const base=await ref.evaluate(()=>JSON.parse(JSON.stringify(eval('base'))) as Record<string,unknown>[])
  const url=await app.listen({host:'127.0.0.1',port:0})
  const ids:string[]=[]
  for(let i=base.length-1;i>=0;i--){
    const r=base[i], [day,month]=String(r.day).split('/')
    const date=`2026-${month}-${day}`,start=new Date(date+'T13:30:00Z'),end=new Date(start.getTime()+Number(r.length)*60000)
    const appointment=(await db.query("INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode,status) VALUES($1,$2,$3,$4,$5,$6) RETURNING id",[office.psychologist_id,patient,start,end,r.mode==='Online'?'online':'in_person',i===0?'scheduled':'completed'])).rows[0].id
    ids.unshift(appointment);const values=valuesFromReference(r)
    const read=await app.inject({url:`/api/clinical-records/${patient}?appointment_id=${appointment}`,cookies:{psique:token}});assert.equal(read.statusCode,200);const version=read.json().visits.find((v:ClinicalVisit)=>v.id===appointment).version
    const response=await app.inject({method:i===0?'PUT':'POST',url:`/api/clinical-records/${patient}/${appointment}${i===0?'':'/finalize'}`,cookies:{psique:token},headers:{'x-psique':'1'},payload:{revision:0,version,request_id:randomUUID(),values}})
    assert.equal(response.statusCode,200,`Registro de teste ${date}: ${response.body.slice(0,250)}`)
  }
  const entry=`${url}/painel/prontuario?paciente=${patient}&consulta=${ids[0]}&origem=agenda`
  for(const [width,height] of dimensions){
    const dimension=height===900?String(width):width+'x'+height
    await ref.setViewportSize({width,height});await ref.reload()
    const page=await browser.newPage({viewport:{width,height},locale:'pt-BR'});await page.context().addCookies([{url,name:'psique',value:token}]);await page.goto(entry)
    await page.getByRole('heading',{name:'Ana Martins',exact:true}).waitFor()
    for(const tab of tabs){await ref.getByRole('button',{name:tab,exact:true}).click();await page.getByRole('button',{name:tab,exact:true}).click();if(tab==='Indicadores'){assert.equal(await page.locator('.cr-scroll table').evaluate(t=>getComputedStyle(t).display),'table');assert.equal(await page.locator('.cr-scroll thead').evaluate(t=>getComputedStyle(t).display),'table-header-group');assert.equal(await page.locator('.cr-scroll tbody tr').first().evaluate(t=>getComputedStyle(t).display),'table-row');assert.equal(await page.locator('.cr-scroll tbody tr td').first().evaluate(t=>getComputedStyle(t).display),'table-cell')}await capture(ref,`ref-${dimension}-${tab}`);await capture(page,`app-${dimension}-${tab}`)}
    await ref.getByRole('button',{name:'Sessão',exact:true}).click();await page.getByRole('button',{name:'Sessão',exact:true}).click()
    const metrics=(p:Page,sel:string)=>p.locator(sel).evaluate(el=>{const cs=getComputedStyle(el);return {height:Math.round(el.getBoundingClientRect().height),padding:cs.paddingLeft}})
    assert.deepEqual(await metrics(page,'[data-name=kg] .cr-input'),await metrics(ref,'#kg >> xpath=..'),dimension+' compacto')
    if(width<=900){
      assert.equal(await page.getByLabel('Escolher atendimento').isVisible(),true,'histórico móvel acessível')
      if(width===390){
        await ref.getByLabel('Escolher atendimento').selectOption('1');await page.getByLabel('Escolher atendimento').selectOption(ids[1]);
        await ref.getByRole('button',{name:'Sessão',exact:true}).click();await page.getByRole('button',{name:'Sessão',exact:true}).click();await capture(ref,'ref-390-historico');await capture(page,'app-390-historico');
        await ref.getByRole('button',{name:'Comparar com hoje — Peso',exact:true}).click();await page.getByRole('button',{name:/Comparar com hoje.+Peso/}).click();await page.getByRole('tooltip').waitFor();await capture(ref,'ref-390-comparador-campo');await capture(page,'app-390-comparador-campo');await ref.keyboard.press('Escape');await page.keyboard.press('Escape');await ref.getByRole('button',{name:'Comparar',exact:true}).click();await page.getByRole('button',{name:'Comparar',exact:true}).click();await capture(ref,'ref-390-lado-a-lado');await capture(page,'app-390-lado-a-lado');await page.locator('#cr-review').getByRole('button',{name:'Voltar à ficha',exact:true}).click();await page.getByRole('button',{name:'Hoje',exact:true}).click();await ref.locator('#review').getByRole('button',{name:'Voltar à ficha',exact:true}).click();await ref.getByRole('button',{name:'Hoje',exact:true}).click();
      }
    }
    await ref.getByRole('button',{name:'Confortável',exact:true}).click();await ref.getByRole('button',{name:'Sessão',exact:true}).click()
    await page.getByRole('button',{name:'Confortável',exact:true}).click();await page.getByRole('button',{name:'Sessão',exact:true}).click()
    assert.deepEqual(await metrics(page,'[data-name=kg] .cr-input'),await metrics(ref,'#kg >> xpath=..'),dimension+' confortável')
    await capture(ref,`ref-${dimension}-confortavel`);await capture(page,`app-${dimension}-confortavel`)
    await page.close()
  }
  // Both supported entry points point to the exact same patient/consultation.
  const page=await browser.newPage({viewport:{width:1440,height:900},locale:'pt-BR'});page.setDefaultTimeout(10000);await page.context().addCookies([{url,name:'psique',value:token}]);await page.goto(url+'/painel/pacientes')
  await page.getByRole('link',{name:'Abrir prontuário de Ana Martins'}).click();await page.getByRole('heading',{name:'Ana Martins',exact:true}).waitFor();assert.match(page.url(),/painel\/prontuario/)
  await page.goto(url+'/painel/agenda');await page.getByRole('link',{name:'Prontuário',exact:true}).first().click();await page.getByRole('heading',{name:'Ana Martins',exact:true}).waitFor();assert.ok(page.url().includes(ids[0]))
  const get=async()=>{const r=await app.inject({url:`/api/clinical-records/${patient}`,cookies:{psique:token}});assert.equal(r.statusCode,200);return r.json().visits as ClinicalVisit[]}
  let failing=true, firstRequest:string|undefined, secondRequest:string|undefined
  await page.route('**/api/clinical-records/'+patient+'/'+ids[0],async route=>{if(route.request().method()!=='PUT')return route.continue();const id=route.request().postDataJSON().request_id;if(failing){failing=false;firstRequest=id;await route.abort('failed')}else{secondRequest=id;await route.continue()}})
  await page.locator('[data-field=kg]').fill('72,0')
  await page.getByRole('button',{name:'Tentar novamente',exact:true}).waitFor();await page.getByRole('button',{name:'Tentar novamente',exact:true}).click()
  for(let i=0;i<20;i++){if((await get())[0].values.kg===72&&secondRequest)break;await new Promise(r=>setTimeout(r,200));if(i===19)assert.fail('Repetição do rascunho não persistiu')}
  assert.equal(firstRequest,secondRequest,'tentativa após falha reutiliza a chave');await page.unroute('**/api/clinical-records/'+patient+'/'+ids[0])
  // Pares adicionais: exatamente as operações do modelo visual, sem editar o arquivo.
  await ref.reload();await ref.locator('#kg').fill('72,0');await ref.locator('#timeline').getByRole('button').nth(1).click();await ref.getByRole('button',{name:'Comparar com hoje — Peso',exact:true}).click();await capture(ref,'ref-1440-comparador-campo');await ref.keyboard.press('Escape');await ref.getByRole('button',{name:'Comparar',exact:true}).click();await ref.getByLabel('Só diferenças').check();await capture(ref,'ref-1440-lado-a-lado');await ref.locator('#review').getByRole('button',{name:'Voltar à ficha',exact:true}).click();await ref.getByRole('button',{name:'Hoje',exact:true}).click();await ref.getByRole('button',{name:'Anamnese',exact:true}).click();await ref.locator('#allergy').selectOption('Relatada');await ref.locator('#allergyText').fill('Relato sintético de alergia a látex');await ref.locator('#med').selectOption('Uso relatado');await ref.locator('#medText').fill('Relato sintético de medicação');await capture(ref,'ref-1440-condicionais');await ref.getByRole('button',{name:'Plano',exact:true}).click();for(const label of ['Declaração','Relatório','Atestado'])await ref.getByRole('checkbox',{name:label,exact:true}).check();await capture(ref,'ref-1440-documentos');await ref.locator('#continue').selectOption('Encerrar acompanhamento');await ref.locator('#outcome').selectOption('Alta');await capture(ref,'ref-1440-encerramento')

  // Preserve local draft while navigating history even before server acknowledgement.
  await page.locator('#cr-timeline').getByRole('button').nth(1).click()
  await page.getByRole('button',{name:/Comparar com hoje.+Peso/}).click();await page.getByRole('tooltip').waitFor();assert.match(await page.getByRole('tooltip').innerText(),/72.*kg/);await capture(page,'app-1440-comparador-campo')
  await page.keyboard.press('Escape');await page.getByRole('button',{name:'Comparar',exact:true}).click();await page.getByLabel('Só diferenças').check();await capture(page,'app-1440-lado-a-lado');await page.locator('#cr-review').getByRole('button',{name:'Voltar à ficha',exact:true}).click()
  await page.getByRole('button',{name:'Hoje',exact:true}).click();assert.equal(Number((await page.locator('[data-field=kg]').inputValue()).replace(',','.')),72)
  await page.getByRole('button',{name:'Anamnese',exact:true}).click();await page.locator('[data-field=allergy]').selectOption('REPORTED');await page.locator('[data-field=allergyText]').fill('Relato sintético de alergia a látex');await page.locator('[data-field=med]').selectOption('REPORTED');await page.locator('[data-field=medText]').fill('Relato sintético de medicação');await capture(page,'app-1440-condicionais')
  page.once('dialog',d=>d.dismiss());await page.locator('[data-field=allergy]').selectOption('NONE_REPORTED');assert.equal(await page.locator('[data-field=allergy]').inputValue(),'REPORTED');assert.match(await page.locator('[data-field=allergyText]').inputValue(),/látex/)
  await page.getByRole('button',{name:'Plano',exact:true}).click();for(const label of ['Declaração','Relatório','Atestado'])await page.getByRole('checkbox',{name:label,exact:true}).check();await capture(page,'app-1440-documentos')
  await page.getByRole('checkbox',{name:'Nenhum',exact:true}).check();for(const label of ['Declaração','Relatório','Atestado'])assert.equal(await page.getByRole('checkbox',{name:label,exact:true}).isChecked(),false)
  for(const label of ['Declaração','Relatório','Atestado'])await page.getByRole('checkbox',{name:label,exact:true}).check()
  await page.locator('[data-field=continue]').selectOption('END');await page.locator('[data-field=outcome]').selectOption('DISCHARGE');await capture(page,'app-1440-encerramento')
  await page.locator('[data-field=nextdate]').fill('');await page.locator('[data-field=reviewdate]').fill('')
  // Ensure edits were actually persisted, not only reflected in client memory.
  const save=page.getByRole('button',{name:'Salvar rascunho',exact:true});if(await save.isEnabled())await save.click()
  for(let i=0;i<30;i++){const v=(await get())[0];if(v.values.doc?.length===3&&v.values.kg===72&&v.values.continue==='END'&&v.values.nextdate===null&&v.values.reviewdate===null)break;await new Promise(r=>setTimeout(r,300));if(i===29)assert.fail('Rascunho não persistiu')}
  await page.reload();await page.getByRole('heading',{name:'Ana Martins',exact:true}).waitFor();await page.getByRole('button',{name:'Plano',exact:true}).click();assert.equal(await page.getByRole('checkbox',{name:'Atestado',exact:true}).isChecked(),true)
  page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'Finalizar evolução',exact:true}).click();
  // Finalization confirmation can be native or inline; no assumption about provider.
  for(let i=0;i<30;i++){const v=(await get())[0];if(v.status==='FINALIZED')break;await new Promise(r=>setTimeout(r,300));if(i===29)assert.fail('Finalização não persistiu')}
  await page.getByRole('button',{name:'Sessão',exact:true}).click();const add=page.getByRole('button',{name:/Adicionar adendo|Novo adendo/});await add.click();await page.getByLabel('Justificativa do adendo').fill('Correção fictícia');await page.getByLabel('Conteúdo do adendo').fill('Complemento sintético');const adendaURL='**/api/clinical-records/'+patient+'/'+ids[0]+'/addenda'
  let lostId='',retryId=''
  await page.route(adendaURL,async route=>{
    const key=route.request().postDataJSON().request_id
    if(!lostId){lostId=key;const accepted=await route.fetch();assert.equal(accepted.status(),200);assert.equal((await accepted.json()).addenda.length,1);await route.abort('failed')}
    else{retryId=key;await route.continue()}
  })
  await page.getByRole('button',{name:'Registrar adendo',exact:true}).click()
  await page.getByText('Não foi possível confirmar o adendo. Tente novamente sem duplicá-lo.',{exact:true}).waitFor()
  assert.equal((await get())[0].addenda.length,1)
  const [ack]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/addenda')&&r.request().method()==='POST'&&r.status()===200),page.getByRole('button',{name:'Tentar novamente',exact:true}).click()])
  assert.equal((await ack.json()).addenda.length,1);assert.equal(lostId,retryId)
  await page.getByText('Complemento sintético',{exact:true}).waitFor()
  assert.equal((await get())[0].addenda.length,1)
  assert.equal((await db.query('SELECT count(*)::int AS n FROM clinical_addenda WHERE appointment_id=$1',[ids[0]])).rows[0].n,1)
  await page.reload();await page.getByText('Complemento sintético',{exact:true}).waitFor();assert.equal(await page.getByText('Complemento sintético',{exact:true}).count(),1)
  await page.unroute(adendaURL)
  await page.close();await ref.close()
})

test('Prontuário em duas abas: edição concorrente não sobrescreve, permite revisar e limpa dados ao perder vínculo',async t=>{
 const now=new Date('2032-03-03T18:00:00Z');const {app,db}=await fixture(t,true,()=>now)
 const office=await seedOffice(db,'duas-abas@example.test','12/4513','Profissional fictício');const token=randomUUID();await seedSession(db,token,office.id)
 const patient=(await db.query("INSERT INTO patients(psychologist_id,name,email,frequency) VALUES($1,'Paciente confidencial fictício','p@example.test','weekly') RETURNING id",[office.psychologist_id])).rows[0].id
 const visit=(await db.query("INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode,status) VALUES($1,$2,'2032-03-03 16:00Z','2032-03-03 16:50Z','online','completed') RETURNING id",[office.psychologist_id,patient])).rows[0].id
 const url=await app.listen({host:'127.0.0.1',port:0});const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});t.after(()=>browser.close());const context=await browser.newContext({viewport:{width:1440,height:900},locale:'pt-BR'});await context.addCookies([{url,name:'psique',value:token}]);const a=await context.newPage(),b=await context.newPage();const link=url+'/painel/prontuario?paciente='+patient+'&consulta='+visit
 await Promise.all([a.goto(link),b.goto(link)]);await Promise.all([a.locator('[data-field=sleep]').waitFor(),b.locator('[data-field=sleep]').waitFor()]);
 let release!:()=>void,arrived!:()=>void;const barrier=new Promise<void>(r=>release=r),seen=new Promise<void>(r=>arrived=r);
 await b.route('**/api/clinical-records/'+patient+'/'+visit,async route=>{if(route.request().method()==='PUT'){arrived();await barrier}await route.continue()});await b.locator('[data-field=sleep]').fill('6');await seen
 await a.locator('[data-field=sleep]').fill('7');const get=async()=>{const r=await app.inject({url:'/api/clinical-records/'+patient,cookies:{psique:token}});assert.equal(r.statusCode,200);return r.json().visits[0] as ClinicalVisit}
 for(let i=0;i<30;i++){if((await get()).values.sleep===7)break;await new Promise(r=>setTimeout(r,150));if(i===29)assert.fail('Primeira aba não salvou')}
 release();await b.getByRole('button',{name:'Revisar versão do servidor'}).waitFor();assert.equal((await get()).values.sleep,7);await b.getByRole('button',{name:'Revisar versão do servidor'}).click();await b.getByRole('heading',{name:'Revisar conflito de versão'}).waitFor()
 // Ainda não houve decisão. Outra gravação do peso não pode autorizar o sono em conflito.
 const endpoint='/api/clinical-records/'+patient
 const savedWeight=a.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith(endpoint+'/'+visit))
 await a.locator('[data-field=kg]').fill('72')
 assert.equal((await savedWeight).status(),200)
 const revision=(await get()).revision
 let writes=0
 b.on('request',r=>{if(r.method()==='PUT'&&r.url().endsWith(endpoint+'/'+visit))writes++})
 const refreshed=b.waitForResponse(r=>r.url().endsWith(endpoint+'?appointment_id='+visit))
 await b.evaluate(()=>window.dispatchEvent(new Event('focus')))
 assert.equal((await refreshed).status(),200)
 // Aguardar a janela do debounce, conferindo também a revisão persistida.
 await b.waitForTimeout(1200)
 const after=await get()
 assert.deepEqual([writes,after.revision,after.values.sleep,after.values.kg],[0,revision,7,72])
 const review=b.getByRole('button',{name:'Revisar versão do servidor'})
 await review.click()
 await b.getByRole('heading',{name:'Revisar conflito de versão'}).waitFor()
 const sleepChoice=b.getByRole('checkbox',{name:'Sono por noite'})
 await sleepChoice.uncheck()
 assert.equal(await sleepChoice.count(),1,'o campo deve continuar disponível após desmarcar')
 await sleepChoice.check()
 assert.equal(await sleepChoice.isChecked(),true)
 b.once('dialog',d=>d.accept())
 await b.getByRole('button',{name:'Usar versão do servidor'}).click()
 assert.equal(await b.locator('[data-field=sleep]').inputValue(),'7')
 assert.equal(await b.locator('[data-field=kg]').inputValue(),'72')

 // Revocation invalidates the current session; focus forces the clinical API to recheck.
 await db.query('UPDATE accounts SET active=false WHERE id=$1',[office.id]);await b.evaluate(()=>window.dispatchEvent(new Event('focus')));await b.waitForURL(/\/entrar/);assert.equal(await b.getByRole('heading',{name:'Paciente confidencial fictício'}).count(),0)
 await context.close()
})

test('Prontuário preserva edição e origem atual após outra consulta e término do horário',async t=>{
 let now=new Date('2032-03-03T18:00:00Z')
 const {app,db}=await fixture(t,true,()=>now)
 const office=await seedOffice(db,'origens-browser@example.test','12/4514','Profissional fictício');const cookie=randomUUID();await seedSession(db,cookie,office.id)
 const p=(await db.query("INSERT INTO patients(psychologist_id,name,email,frequency,portal_password) VALUES($1,'Paciente fictício','origem@example.test','weekly','fixture') RETURNING id",[office.psychologist_id])).rows[0].id
 const ap=async(start:string,state:string)=>(await db.query("INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode,status) VALUES($1,$2,$3::timestamptz,$3::timestamptz+interval '50 minutes','in_person',$4) RETURNING id",[office.psychologist_id,p,start,state])).rows[0].id
 const first=await ap('2032-03-01T12:00Z','completed'),previous=await ap('2032-03-03T12:00Z','completed'),current=await ap('2032-03-03T17:30Z','scheduled')
 const route='/api/clinical-records/'+p
 const get=async(id:string)=>{const r=await app.inject({url:route+'?appointment_id='+id,cookies:{psique:cookie}});assert.equal(r.statusCode,200);return r.json().visits[0] as ClinicalVisit}
 const write=async(id:string,values:ClinicalValues,finalize:boolean)=>{const v=await get(id);const r=await app.inject({method:finalize?'POST':'PUT',url:route+'/'+id+(finalize?'/finalize':''),cookies:{psique:cookie},headers:{'x-psique':'1'},payload:{values,revision:v.revision,version:v.version,request_id:randomUUID()}});assert.equal(r.statusCode,200,r.body)}
 const base={...emptyClinicalValues(),type:'INITIAL',mode:'IN_PERSON',length:50,demand:'Relato fictício',goal:'Objetivo fictício',response:'Evolução fictícia',continue:'MAINTAIN',allergy:'NONE_REPORTED'} as ClinicalValues
 await write(first,base,true)
 const url=await app.listen({host:'127.0.0.1',port:0})
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});t.after(()=>browser.close())
 const page=await browser.newPage({viewport:{width:1366,height:768}});await page.context().addCookies([{url,name:'psique',value:cookie}]);await page.goto(url+'/painel/prontuario?paciente='+p+'&consulta='+current)
 await page.getByRole('heading',{name:'Paciente fictício'}).waitFor()
 await page.getByRole('button',{name:'Anamnese',exact:true}).click();assert.equal(await page.locator('[data-field=allergy]').inputValue(),'NONE_REPORTED')
 await write(previous,{...base,allergy:'REPORTED',allergyText:'Látex'},true)
 const refreshed=page.waitForResponse(r=>r.url().includes(route+'?appointment_id='+current)&&r.status()===200)
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await refreshed
 await page.locator('[data-field=allergyText]').waitFor();assert.equal(await page.locator('[data-field=allergyText]').inputValue(),'Látex')
 await page.getByRole('button',{name:'Sessão',exact:true}).click()
 const saving=page.waitForResponse(r=>r.url().endsWith(route+'/'+current)&&r.request().method()==='PUT'&&r.status()===200)
 await page.locator('[data-field=sleep]').fill('0');await saving
 assert.equal((await get(current)).values.allergyText,'Látex');assert.equal((await get(current)).values.sleep,0)
 let abort=true
 await page.route('**'+route+'/'+current,async r=>{if(r.request().method()==='PUT'&&abort){abort=false;await r.abort('failed')}else await r.continue()})
 await page.locator('[data-field=sleep]').fill('6')
 await page.getByRole('button',{name:'Tentar novamente',exact:true}).waitFor()
 now=new Date('2032-03-03T18:21:00Z')
 await page.getByRole('button',{name:'Tentar novamente',exact:true}).click()
 await page.getByRole('button',{name:'Confirmar realização',exact:true}).waitFor()
 assert.equal((await get(current)).values.sleep,0,'não confirmar automaticamente')
 page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'Confirmar realização',exact:true}).click()
 await page.locator('[data-field=sleep]').waitFor()
 assert.equal(await page.locator('[data-field=sleep]').inputValue(),'6')
 for(let n=0;n<20;n++){if((await get(current)).values.sleep===6)break;await new Promise(r=>setTimeout(r,200));if(n===19)assert.fail('Rascunho não retomado')}
 assert.equal((await get(current)).values.allergyText,'Látex')
 await page.reload();await page.locator('[data-field=sleep]').waitFor();assert.equal(await page.locator('[data-field=sleep]').inputValue(),'6')
})

test('Edição não persistida não viaja automaticamente com uma consulta reagendada',async t=>{
 let now=new Date('2032-03-03T18:00:00Z');const {app,db}=await fixture(t,true,()=>now)
 const office=await seedOffice(db,'mudanca-browser@example.test','12/4515','Profissional fictício');const cookie=randomUUID();await seedSession(db,cookie,office.id)
 const patient=(await db.query("INSERT INTO patients(psychologist_id,name,email,frequency,portal_password) VALUES($1,'Paciente fictício','moved@example.test','weekly','fixture') RETURNING id",[office.psychologist_id])).rows[0].id
 const id=(await db.query("INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode,status) VALUES($1,$2,'2032-03-03T17:30Z','2032-03-03T18:20Z','in_person','scheduled') RETURNING id",[office.psychologist_id,patient])).rows[0].id
 const call=(method:'GET'|'PUT',url:string,payload?:object)=>app.inject({method,url:'/api/'+url,payload,cookies:{psique:cookie},headers:{'x-psique':'1'}})
 assert.equal((await call('PUT','availability',{days:[1,2,3,4,5],starts_at:'08:00',ends_at:'18:00',duration:'50',fee:'25'})).statusCode,200)
 const url=await app.listen({host:'127.0.0.1',port:0})
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});t.after(()=>browser.close())
 const page=await browser.newPage({viewport:{width:1366,height:768}});await page.context().addCookies([{url,name:'psique',value:cookie}]);await page.goto(url+'/painel/prontuario?paciente='+patient+'&consulta='+id)
 const input=page.locator('[data-field=report]');await input.waitFor()
 const endpoint='**/api/clinical-records/'+patient+'/'+id
 let fail=true
 await page.route(endpoint,async route=>{if(route.request().method()==='PUT'&&fail){fail=false;await route.abort('failed')}else await route.continue()})
 await input.fill('Relato antigo não confirmado')
 await page.getByRole('button',{name:'Tentar novamente',exact:true}).waitFor()
 assert.equal((await call('PUT','appointments/'+id,{date:'2032-03-04',time:'08:00',mode:'in_person',revision:1})).statusCode,200)
 now=new Date('2032-03-04T11:10:00Z')
 await page.getByRole('button',{name:'Tentar novamente',exact:true}).click()
 await page.getByRole('button',{name:'Revisar versão do servidor'}).click()
 const reapply=page.getByRole('button',{name:'Reaplicar meu rascunho'})
 await reapply.waitFor();assert.equal(await reapply.isEnabled(),false)
 assert.equal((await db.query('SELECT count(*)::int n FROM clinical_evolutions WHERE id=$1',[id])).rows[0].n,0)
 page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'Usar versão do servidor'}).click()
 await input.waitFor();assert.equal(await input.inputValue(),'')
})

test('Repetição após resposta perdida conserva a alteração posterior e a alergia trazida de outra sessão', async (t) => {
  const { app, db } = await fixture(t, true, () => new Date('2032-03-03T18:00Z'))
  const office = await seedOffice(db, 'draft-retry@example.test', '12/4155', 'Profissional fictício')
  const token = randomUUID()
  await seedSession(db, token, office.id)
  const patient = (
    await db.query(
      "INSERT INTO patients(psychologist_id,name,email,frequency) VALUES($1,'Paciente de teste','retry@example.test','weekly') RETURNING id",
      [office.psychologist_id],
    )
  ).rows[0].id
  const visit = async (hour: string) =>
    (
      await db.query(
        "INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode,status) VALUES($1,$2,$3,$3::timestamptz+interval '50 minutes','in_person','completed') RETURNING id",
        [office.psychologist_id, patient, '2032-03-03T' + hour + ':00Z'],
      )
    ).rows[0].id
  const morning = await visit('12'),
    current = await visit('14')
  const path = '/api/clinical-records/' + patient
  const read = async (id: string) => {
    const r = await app.inject({ url: path + '?appointment_id=' + id, cookies: { psique: token } })
    assert.equal(r.statusCode, 200)
    return r.json().visits.find((v: ClinicalVisit) => v.id === id) as ClinicalVisit
  }
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, locale: 'pt-BR' })
  await page.context().addCookies([{ url, name: 'psique', value: token }])
  await page.goto(url + '/painel/prontuario?paciente=' + patient + '&consulta=' + current)
  const routeUrl = '**' + path + '/' + current
  let lost = ''
  await page.route(
    routeUrl,
    async (route) => {
      lost = route.request().postDataJSON().request_id
      const stored = await route.fetch()
      assert.equal(stored.status(), 200)
      await route.abort('failed')
    },
    { times: 1 },
  )
  await page.locator('[data-field=sleep]').fill('6')
  const retry = page.getByRole('button', { name: 'Tentar novamente' })
  await retry.waitFor()
  assert.equal((await read(current)).values.sleep, 6)
  const prior = await read(morning)
  const finalized = await app.inject({
    method: 'POST',
    url: path + '/' + morning + '/finalize',
    headers: { 'x-psique': '1' },
    cookies: { psique: token },
    payload: {
      request_id: randomUUID(),
      revision: 0,
      version: prior.version,
      values: {
        ...prior.values,
        type: 'INITIAL',
        demand: 'Teste',
        response: 'Exemplo',
        goal: 'Objetivo',
        continue: 'MAINTAIN',
        allergy: 'REPORTED',
        allergyText: 'Exemplo sintético',
      },
    },
  })
  assert.equal(finalized.statusCode, 200)
  await page.locator('[data-field=sleep]').fill('7')
  const replay = page.waitForResponse(
    (r) => r.url() === url + path + '/' + current && r.request().postDataJSON().request_id === lost,
  )
  const updated = page.waitForResponse(
    (r) => r.url() === url + path + '/' + current && r.request().postDataJSON().request_id !== lost,
  )
  await retry.click()
  const confirmed = await replay
  assert.equal(confirmed.status(), 200)
  assert.equal((await confirmed.json()).revision, 1)
  assert.equal((await updated).status(), 200)
  const stored = await read(current)
  assert.deepEqual(
    [stored.revision, stored.values.sleep, stored.values.allergy, stored.values.allergyText],
    [2, 7, 'REPORTED', 'Exemplo sintético'],
  )
  await page.reload()
  await page.getByRole('button', { name: 'Anamnese', exact: true }).click()
  assert.equal(await page.locator('[data-field=allergyText]').inputValue(), 'Exemplo sintético')
})

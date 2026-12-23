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
const dimensions=[320,390,768,1024,1366,1440]
const tabs=['Sessão','Anamnese','Plano','Indicadores']
async function capture(page:Page,name:string){
  const size=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}))
  assert.ok(size.scroll<=size.width+1,`${name} transborda: ${size.scroll}/${size.width}`)
  await page.screenshot({path:`${evidence}/${name}.png`,fullPage:true,animations:'disabled'})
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

test('Prontuário individual integrado reproduz quatro abas e comparação do protótipo nas seis larguras',async t=>{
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
    const response=await app.inject({method:i===0?'PUT':'POST',url:`/api/clinical-records/${patient}/${appointment}${i===0?'':'/finalize'}`,cookies:{psique:token},headers:{'x-psique':'1'},payload:{revision:0,request_id:randomUUID(),values}})
    assert.equal(response.statusCode,200,`Registro de teste ${date}: ${response.body.slice(0,250)}`)
  }
  const entry=`${url}/painel/prontuario?paciente=${patient}&consulta=${ids[0]}&origem=agenda`
  for(const width of dimensions){
    await ref.setViewportSize({width,height:900});await ref.reload()
    const page=await browser.newPage({viewport:{width,height:900},locale:'pt-BR'});await page.context().addCookies([{url,name:'psique',value:token}]);await page.goto(entry)
    await page.getByRole('heading',{name:'Ana Martins',exact:true}).waitFor()
    for(const tab of tabs){await ref.getByRole('button',{name:tab,exact:true}).click();await page.getByRole('button',{name:tab,exact:true}).click();if(tab==='Indicadores'){assert.equal(await page.locator('.cr-scroll table').evaluate(t=>getComputedStyle(t).display),'table');assert.equal(await page.locator('.cr-scroll thead').evaluate(t=>getComputedStyle(t).display),'table-header-group');assert.equal(await page.locator('.cr-scroll tbody tr').first().evaluate(t=>getComputedStyle(t).display),'table-row');assert.equal(await page.locator('.cr-scroll tbody tr td').first().evaluate(t=>getComputedStyle(t).display),'table-cell')}await capture(ref,`ref-${width}-${tab}`);await capture(page,`app-${width}-${tab}`)}
    if(width<=900){
      assert.equal(await page.getByLabel('Escolher atendimento').isVisible(),true,'histórico móvel acessível')
      if(width===390){
        await ref.getByLabel('Escolher atendimento').selectOption('1');await page.getByLabel('Escolher atendimento').selectOption(ids[1]);
        await ref.getByRole('button',{name:'Sessão',exact:true}).click();await page.getByRole('button',{name:'Sessão',exact:true}).click();await capture(ref,'ref-390-historico');await capture(page,'app-390-historico');
        await ref.getByRole('button',{name:'Comparar com hoje — Peso',exact:true}).click();await page.getByRole('button',{name:/Comparar com hoje.+Peso/}).click();await page.getByRole('tooltip').waitFor();await capture(ref,'ref-390-comparador-campo');await capture(page,'app-390-comparador-campo');await ref.keyboard.press('Escape');await page.keyboard.press('Escape');await ref.getByRole('button',{name:'Comparar',exact:true}).click();await page.getByRole('button',{name:'Comparar',exact:true}).click();await capture(ref,'ref-390-lado-a-lado');await capture(page,'app-390-lado-a-lado');await page.locator('#cr-review').getByRole('button',{name:'Voltar à ficha',exact:true}).click();await page.getByRole('button',{name:'Hoje',exact:true}).click();
      }
    }
    await page.getByRole('button',{name:'Confortável',exact:true}).click();await page.getByRole('button',{name:'Sessão',exact:true}).click();await capture(page,`app-${width}-confortavel`)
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
  await page.getByRole('button',{name:'Sessão',exact:true}).click();const add=page.getByRole('button',{name:/Adicionar adendo|Novo adendo/});await add.click();await page.getByLabel('Justificativa do adendo').fill('Correção fictícia');await page.getByLabel('Conteúdo do adendo').fill('Complemento sintético');await page.getByRole('button',{name:'Registrar adendo',exact:true}).click();await page.getByText('Complemento sintético',{exact:true}).waitFor();assert.equal((await get())[0].addenda.length,1)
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
 release();await b.getByRole('button',{name:'Revisar versão do servidor'}).waitFor();assert.equal((await get()).values.sleep,7);await b.getByRole('button',{name:'Revisar versão do servidor'}).click();await b.getByRole('heading',{name:'Revisar conflito de versão'}).waitFor();b.once('dialog',d=>d.accept());await b.getByRole('button',{name:'Usar versão do servidor'}).click();assert.equal(await b.locator('[data-field=sleep]').inputValue(),'7');
 // Revocation invalidates the current session; focus forces the clinical API to recheck.
 await db.query('UPDATE accounts SET active=false WHERE id=$1',[office.id]);await b.evaluate(()=>window.dispatchEvent(new Event('focus')));await b.waitForURL(/\/entrar/);assert.equal(await b.getByRole('heading',{name:'Paciente confidencial fictício'}).count(),0)
 await context.close()
})

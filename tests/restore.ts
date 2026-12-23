import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes, randomUUID } from 'node:crypto'
import { bootstrap } from '../server/db.ts'
import { emptyClinicalValues, type ClinicalRecordData } from '../clinical-contract.ts'
import { sealBackup, openBackup } from '../server/backup-envelope.ts'
import { cp, mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Pool } from 'pg'
import { totpCode } from '../server/security.ts'

test('Backup pareado, chaves, reinicialização, trial e uso único após pg_restore', async () => {
  const base = new URL(process.env.DATABASE_URL ?? '')
  assert.ok(
    ['postgresql:', 'postgres:'].includes(base.protocol) &&
      ['localhost', '127.0.0.1'].includes(base.hostname) &&
      !base.search &&
      !base.hash,
    'Use PostgreSQL local isolado, sem parâmetros.',
  )
  const root = await mkdtemp(join(tmpdir(), 'psique-restore-'))
  const admin = new Pool({ connectionString: base.href })
  const dbs = new Map<string, Pool>()
  const script = resolve('server/start.ts')
  const password = randomBytes(24).toString('hex')
  let stop: (() => Promise<void>) | undefined
  async function provision() {
    const db = 'restore_' + randomBytes(12).toString('hex')
    await admin.query('CREATE DATABASE ' + db)
    const url = new URL('/' + db, base).href
    const pool = new Pool({ connectionString: url })
    dbs.set(db, pool)
    const cwd = join(root, db)
    await mkdir(cwd)
    await cp('dist', join(cwd, 'dist'), { recursive: true })
    const env = { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', DATABASE_URL: url }
    const outbox = join(cwd, 'private/outbox')
    const key = join(outbox, '.mail-key')
    return {
      pool,
      cwd,
      env,
      outbox,
      key,
      tool(name: string, args: string[]) {
        const result = spawnSync(name, args, {
          timeout: 30000,
          env: {
            PATH: process.env.PATH,
            PGHOST: base.hostname,
            PGPORT: base.port || '5432',
            PGUSER: decodeURIComponent(base.username),
            PGPASSWORD: decodeURIComponent(base.password),
            PGDATABASE: db,
          },
        })
        assert.equal(result.status, 0, name + ' falhou. Verifique versão e PATH.')
      },
      async token(email: string) {
        for (const file of await readdir(outbox)) {
          if (!file.endsWith('.json')) continue
          const item = JSON.parse(await readFile(join(outbox, file), 'utf8'))
          if (item.email === email) return item.path.split('#')[1] as string
        }
        throw new Error('Aviso local ausente')
      },
      check(ok: boolean, extra: Record<string, string> = {}) {
        const result = spawnSync(process.execPath, ok ? [script, '--check'] : [script], {
          cwd,
          env: { ...env, ...extra },
          timeout: 20000,
        })
        assert.equal(result.status, ok ? 0 : 1)
        if (!ok) assert.ok(result.stderr.includes('Identidade da instalação não confirmada'))
      },
      async start() {
        assert.ok(!stop)
        const child = spawn(process.execPath, [script], {
          cwd,
          env,
          stdio: ['ignore', 'pipe', 'ignore'],
        })
        const exited = once(child, 'exit')
        stop = async () => {
          child.kill('SIGTERM')
          await exited
          stop = undefined
        }
        const timer = setTimeout(() => child.kill('SIGKILL'), 20000)
        let url = ''
        for await (const data of child.stdout.iterator({ destroyOnReturn: false })) {
          url += data.toString()
          if (url.includes('\n')) break
        }
        clearTimeout(timer)
        assert.match(url, /^Psique em http:\/\/127\.0\.0\.1:\d+\s*$/)
        const api = url.trim().split(' ')[2] + '/api/'
        const ready = async (ok = true) => {
          const r = await fetch(api + 'ready')
          assert.equal(r.status, ok ? 200 : 503)
          assert.deepEqual(await r.json(), { ready: ok })
        }
        await ready()
        const post = async (path: string, payload: object, status = 200, cookie = '') => {
          const r = await fetch(api + path, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-psique': '1', cookie },
            body: JSON.stringify(payload),
          })
          assert.equal(r.status, status, path)
          return r
        }
        const get = async (path:string,cookie:string) => {const r=await fetch(api+path,{headers:{cookie}});assert.equal(r.status,200,path);return r}
        return { post, get, ready, close: stop }
      },
    }
  }
  const owner = 'titular@example.test',
    patient = 'cliente@example.test'
  const details = {
    name: 'Pessoa Exemplo',
    organization: 'Consultório Central',
    document: '12345678909',
    activity: 'psychology',
    crp: '11/908',
    consent: 'yes',
    days: 30,
    password,
    confirmation: password,
  }
  const snapshot = async (db: Pool) =>
    JSON.stringify(
      (
        await db.query(
          'SELECT organization_id,document_tag,started_at,ends_at,s.fingerprint,m.fingerprint AS mail FROM organization_trials,signup_key s,mail_identity m',
        )
      ).rows,
    )
  try {
    const source = await provision(),
      target = await provision()
    const app = await source.start()
    await app.post('signup/request', { email: owner }, 202)
    const first = await app.post('signup/activate', {
      ...details,
      token: await source.token(owner),
    })
    assert.equal((await first.json()).result, 'activated')
    const login = await app.post('login', { email: owner, password })
    const cookie = login.headers.get('set-cookie')!.split(';')[0]
    const {
      rows: [p],
    } = await source.pool.query(
      "INSERT INTO patients(psychologist_id,name,email,frequency) SELECT id,'Cliente Exemplo',$1,'weekly' FROM organizations RETURNING id",
      [patient],
    )
    await app.post('patients/' + p.id + '/invite', { expected_email: patient }, 202, cookie)
    // Aprovação sintética de fixture, sem acesso ao CFP ou credenciais reais.
    await bootstrap(source.pool,'restore-reviewer@example.test',password)
    await source.pool.query(`INSERT INTO professional_verifications(organization_id,professional_id,identity_revision,membership_revision,requested_at,registry,identity,source_state,state,reviewed_at,reviewed_by,reason)
      SELECT m.organization_id,m.account_id,a.identity_revision,m.revision,now(),'active','confirmed','available','decided',now(),(SELECT id FROM accounts WHERE role='admin'),'matched'
      FROM memberships m JOIN accounts a ON a.id=m.account_id WHERE a.email=$1`,[owner])
    const appointment=(await source.pool.query(`INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode,status)
      SELECT psychologist_id,id,now()-interval '2 days',now()-interval '2 days'+interval '50 minutes','in_person','completed' FROM patients WHERE id=$1 RETURNING id`,[p.id])).rows[0].id
    const clinicalPath='clinical-records/'+p.id+'/'+appointment
    const clinicalValues={...emptyClinicalValues(),type:'INITIAL',mode:'IN_PERSON',length:50,demand:'Demanda fictícia de restauração',goal:'Objetivo fictício',response:'Narrativa clínica sintética restaurável',continue:'MAINTAIN',wake:0,doc:[]}
    const clinicalRead=await (await app.get('clinical-records/'+p.id+'?appointment_id='+appointment,cookie)).json() as ClinicalRecordData
    const finalized=await app.post(clinicalPath+'/finalize',{request_id:randomUUID(),revision:0,version:clinicalRead.visits.find(v=>v.id===appointment)!.version,values:clinicalValues},200,cookie)
    const clinicalBefore=await finalized.json()
    assert.equal(clinicalBefore.status,'FINALIZED');assert.equal(clinicalBefore.values.response,clinicalValues.response)
    await app.post(clinicalPath+'/addenda',{request_id:randomUUID(),reason:'Teste de guarda',text:'Adendo fictício restaurável'},200,cookie)
    const encrypted=(await source.pool.query('SELECT response FROM clinical_evolutions WHERE id=$1',[appointment])).rows[0].response as Buffer
    assert.ok(Buffer.isBuffer(encrypted)&&!encrypted.includes(Buffer.from(clinicalValues.response)))

    // Dados sintéticos: o segundo fator e seus códigos dependem da mesma chave de instalação.
    const started = await (await app.post('profile/totp/start', { password }, 200, cookie)).json()
    const factors = await (
      await app.post(
        'profile/totp/confirm',
        { password, code: totpCode(started.secret, new Date()) },
        200,
        cookie,
      )
    ).json()
    assert.equal(factors.codes.length, 10)
    await app.close()
    const prior = await snapshot(source.pool)
    const file = join(root, 'backup.dump')
    source.tool('pg_dump', ['-Fc', '--no-owner', '-f', file])
    const backupKey=randomBytes(32), protectedDb=join(root,'backup.dump.enc'), secretArchive=join(root,'outbox.tar'), protectedOutbox=join(root,'outbox.tar.enc')
    // Encrypt both parts with a distinct offline key; never place this key in the archive.
    const tar=spawnSync('tar',['-cf',secretArchive,'-C',source.cwd,'private/outbox']);assert.equal(tar.status,0)
    await sealBackup(file,protectedDb,backupKey);await sealBackup(secretArchive,protectedOutbox,backupKey);await rm(file);await rm(secretArchive)
    await assert.rejects(openBackup(protectedDb,file,randomBytes(32)));await assert.rejects(stat(file),{code:'ENOENT'})
    const corrupt=join(root,'corrupt.enc'),tampered=await readFile(protectedOutbox);tampered[tampered.length-1]^=1;await writeFile(corrupt,tampered,{mode:0o600})
    await assert.rejects(openBackup(corrupt,secretArchive,backupKey));await assert.rejects(stat(secretArchive),{code:'ENOENT'})
    await openBackup(protectedDb,file,backupKey);await openBackup(protectedOutbox,secretArchive,backupKey)
    assert.equal((await stat(file)).mode&0o777,0o600);assert.equal((await stat(secretArchive)).mode&0o777,0o600)
    const extracted=join(root,'outbox-extracted');await mkdir(extracted);assert.equal(spawnSync('tar',['-xf',secretArchive,'-C',extracted]).status,0)
    await cp(join(extracted,'private/outbox'),join(root,'outbox'),{recursive:true});await rm(extracted,{recursive:true,force:true});await rm(secretArchive);backupKey.fill(0)
    target.tool('pg_restore', [
      '-d',
      [...dbs.keys()][1],
      '--no-owner',
      '--no-privileges',
      '--exit-on-error',
      file,
    ])
    await rm(file)
    target.check(false)
    await assert.rejects(stat(target.key), { code: 'ENOENT' })
    await cp(join(root, 'outbox'), target.outbox, { recursive: true })
    const original = await readFile(target.key)
    assert.equal((await stat(target.key)).mode & 0o777, 0o600)
    await writeFile(target.key, randomBytes(32))
    target.check(false)
    await writeFile(target.key, original)
    target.check(false, { SIGNUP_HMAC_KEY: randomBytes(32).toString('hex') })
    target.check(true)
    for (let n = 0; n < 2; n++) {
      const restored = await target.start()
      assert.ok((await snapshot(target.pool)) === prior)
      const restoredLogin = await restored.post(
        'login',
        { email: owner, password, factor: factors.codes[n] },
        200,
      )
      assert.ok(restoredLogin.headers.get('set-cookie'))
      const restoredCookie=restoredLogin.headers.get('set-cookie')!.split(';')[0]
      const restoredRecord=await (await restored.get('clinical-records/'+p.id,restoredCookie)).json() as ClinicalRecordData
      const clinical=restoredRecord.visits.find(v=>v.id===appointment)!
      assert.equal(clinical.status,'FINALIZED');assert.equal(clinical.values.response,clinicalValues.response);assert.equal(clinical.values.wake,0);assert.deepEqual(clinical.values.doc,[])
      assert.equal(clinical.addenda[0].text,'Adendo fictício restaurável');assert.equal(clinical.finalized_at,clinicalBefore.finalized_at)
      assert.deepEqual((await target.pool.query('SELECT response FROM clinical_evolutions WHERE id=$1',[appointment])).rows[0].response,encrypted)

      await restored.post('login', { email: owner, password, factor: factors.codes[n] }, 401)
      const count = (
        await target.pool.query('SELECT count(*)::int AS n FROM account_recovery_codes')
      ).rows[0].n
      assert.equal(count, 9 - n)

      const activation = { token: await target.token(patient), password, confirmation: password }
      await restored.post('portal/activate', activation, n === 0 ? 200 : 400)
      if (n === 1) {
        for (const [email, document, result] of [
          ['repetido@example.test', details.document, 'review'],
          ['novo@example.test', '12.ABC.345/01DE-35', 'activated'],
        ]) {
          await restored.post('signup/request', { email }, 202)
          const res = await restored.post('signup/activate', {
            ...details,
            activity: 'other',
            crp: undefined,
            document,
            token: await target.token(email),
          })
          assert.equal((await res.json()).result, result)
        }
        assert.equal((await target.pool.query('SELECT FROM organization_trials')).rowCount, 2)
        await target.pool.query('ALTER TABLE mail_outbox RENAME TO unavailable_queue')
        await restored.ready(false)
        await target.pool.query('ALTER TABLE unavailable_queue RENAME TO mail_outbox')
        await restored.ready()
      }
      await restored.close()
    }
  } finally {
    await stop?.()
    for (const [name, pool] of dbs) {
      await pool.end()
      await admin.query('DROP DATABASE ' + name)
    }
    await admin.end()
    await rm(root, { recursive: true, force: true })
  }
})

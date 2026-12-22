import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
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
        return { post, ready, close: stop }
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
      "INSERT INTO patients(psychologist_id,name,email,frequency) SELECT id,'Cliente Exemplo',$1,'Semanal' FROM organizations RETURNING id",
      [patient],
    )
    await app.post('patients/' + p.id + '/invite', { expected_email: patient }, 202, cookie)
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
    await cp(source.outbox, join(root, 'outbox'), { recursive: true })
    target.tool('pg_restore', [
      '-d',
      [...dbs.keys()][1],
      '--no-owner',
      '--no-privileges',
      '--exit-on-error',
      file,
    ])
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

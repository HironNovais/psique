import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  RuntimeHealth,
  runtimeHealthReport,
} from "../server/runtime-health.ts";
import { transaction } from "../server/owner-access.ts";
import { NotPublished } from "../server/mail-dispatch.ts";
import { fixture, seedOffice, seedSession } from "./fixture.ts";
import type { RuntimeHealthReport } from "../contracts.ts";

test("Heartbeat distingue ciclo ativo, concluído, falha, atraso, desligado e parada, sem guardar erro sensível", async () => {
  let time = new Date("2030-01-01T12:00:00Z");
  const monitor = new RuntimeHealth(
    { mail: true, billing: true, calendar: false, receiver: false },
    () => time,
  );
  const states = () =>
    Object.fromEntries(monitor.snapshot().map((x) => [x.worker, x.state]));
  assert.deepEqual(states(), {
    mail: "not_started",
    billing: "not_started",
    calendar: "disabled",
    receiver: "disabled",
  });
  assert.throws(() => monitor.start("calendar"));
  const cycle = monitor.start("mail");
  assert.equal(states().mail, "scheduled");
  assert.throws(() => monitor.start("mail"));
  let release!: () => void;
  const pending = cycle.run(
    () =>
      new Promise<void>((done) => {
        release = done;
      }),
  );
  assert.equal(states().mail, "running");
  time = new Date(+time + 16 * 60000);
  assert.equal(states().mail, "stale");
  release();
  await pending;
  assert.equal(states().mail, "cycle_ok");
  const completed = monitor
    .snapshot()
    .find((x) => x.worker === "mail")!.last_success_at;
  await assert.rejects(
    cycle.run(async () => {
      throw new Error("private-secret@example.test");
    }),
  );
  assert.equal(states().mail, "degraded");
  const degraded = monitor.snapshot().find((x) => x.worker === "mail")!;
  assert.equal(degraded.consecutive_failures, 1);
  assert.equal(degraded.last_success_at, completed);
  assert.doesNotMatch(JSON.stringify(degraded), /private-secret/);
  await cycle.run(async () => {});
  assert.equal(states().mail, "cycle_ok");
  time = new Date(+time + 61000);
  assert.equal(states().mail, "stale");
  cycle.stop();
  assert.equal(states().mail, "stopped");
});

test("Diagnóstico é exclusivo do Super Admin e agrega filas reais sem expor dados/identificadores", async (t) => {
  const { app, db, admin } = await fixture(t);
  const a = await seedOffice(
    db,
    "health-a@example.test",
    "01/831",
    "Consultório fictício A",
  );
  const b = await seedOffice(
    db,
    "health-b@example.test",
    "01/832",
    "Consultório fictício B",
  );
  await seedSession(db, "health-owner-a", a.id);
  await seedSession(db, "health-owner-b", b.id);
  const login = await app.inject({
    method: "POST",
    url: "/api/login",
    headers: { "x-psique": "1" },
    payload: admin,
  });
  assert.equal(login.statusCode, 200, login.body);
  const token = login.cookies[0].value;
  const get = (cookie?: string, url = "/api/admin/runtime-health") =>
    app.inject({ url, cookies: cookie ? { psique: cookie } : {} });
  assert.equal((await get()).statusCode, 401);
  assert.equal((await get("health-owner-a")).statusCode, 403);
  assert.equal((await get("health-owner-b")).statusCode, 403);
  assert.equal(
    (
      await get(
        token,
        "/api/admin/runtime-health?organization_id=" + a.psychologist_id,
      )
    ).statusCode,
    400,
  );
  const empty = await get(token);
  assert.equal(empty.statusCode, 200, empty.body);
  const report = empty.json<RuntimeHealthReport>();
  assert.equal(report.heartbeat_scope, "instance");
  assert.equal(report.queue_scope, "installation");
  assert.ok(report.pool && report.pool.total >= 1 && report.pool.idle >= 0 && report.pool.waiting >= 0);
  assert.equal(report.queues.length, 4);
  assert.ok(
    report.queues.every(
      (q) => q.waiting === 0 && q.due === 0 && q.oldest_due_seconds === null,
    ),
  );
  // Dados sintéticos de duas organizações. Nenhum acesso autenticado externo.
  await db.query(
    `INSERT INTO mail_outbox(kind,account_id,state,retry_at,created_at) VALUES
   ('account_reset',$1,'pending',now()-interval '10 minutes',now()-interval '20 minutes'),
   ('account_reset',$2,'pending',now()+interval '10 minutes',now()),
   ('account_reset',$2,'uncertain','infinity',now()),
   ('account_reset',$2,'failed','infinity',now())`,
    [a.id, b.id],
  );
  await db.query(
    `INSERT INTO platform_subscriptions(psychologist_id,environment,customer_id,subscription_id,cents,first_due,phase,status,retry_at,failed)
    VALUES($1,'sandbox','cus_health','sub_health',3000,'2030-01-01','linked','ACTIVE',now()-interval '20 minutes',true)`,
    [a.psychologist_id],
  );
  await db.query(
    `INSERT INTO platform_events(event_id,psychologist_id,subscription_id,kind,received_at)
    VALUES('event_health',$1,'sub_health','PAYMENT_OVERDUE',now()-interval '30 minutes')`,
    [a.psychologist_id],
  );
  const patient = (
    await db.query(
      "INSERT INTO patients(psychologist_id,name,email,frequency) VALUES($1,'Paciente fictício','health-patient@example.test','weekly') RETURNING id",
      [b.psychologist_id],
    )
  ).rows[0].id;
  const appointment = (
    await db.query(
      "INSERT INTO appointments(psychologist_id,patient_id,starts_at,ends_at,mode) VALUES($1,$2,now()+interval '2 hours',now()+interval '3 hours','online') RETURNING id,starts_at",
      [b.psychologist_id, patient],
    )
  ).rows[0];
  await db.query(
    "INSERT INTO calendar_events(psychologist_id,appointment_id,state,next_try) VALUES($1,$2,'queued',now()-interval '5 minutes')",
    [b.psychologist_id, appointment.id],
  );
  await db.query(
    "INSERT INTO receiver_platforms(environment,wallet,key_check) VALUES('sandbox','fake-platform-wallet','fake-key')",
  );
  await db.query(
    "INSERT INTO receiver_accounts(organization_id,environment,wallet,holder_tag,version,state,checked_at) VALUES($1,'sandbox','fake-receiver-wallet','fake-holder',1,'revoked',now())",
    [b.psychologist_id],
  );
  const charge = (
    await db.query(
      "INSERT INTO patient_charges(psychologist_id,patient_id,appointment_id,reference,method,cents,due,state,source) VALUES($1,$2,$3,$4,'pix',8000,'2030-01-01','review','asaas') RETURNING id",
      [b.psychologist_id, patient, appointment.id, "psique-b-" + randomUUID()],
    )
  ).rows[0].id;
  await transaction(db, async (tx) => {
    const customer = (
      await tx.query(
        "INSERT INTO receiver_customers(organization_id,environment,wallet,reference,creator_charge_id,created_at) VALUES($1,'sandbox','fake-receiver-wallet','fake-payer',$2,now()) RETURNING id",
        [b.psychologist_id, charge],
      )
    ).rows[0].id;
    await tx.query(
      "INSERT INTO receiver_orders(organization_id,environment,wallet,charge_id,patient_id,actor,version,reserved_at,payer_tag,starts_at,mode,retry_at,customer_binding_id) VALUES($1,'sandbox','fake-receiver-wallet',$2,$3,$4,1,now(),'fake-payer',$5,'online',now()-interval '7 minutes',$6)",
      [
        b.psychologist_id,
        charge,
        patient,
        b.id,
        appointment.starts_at,
        customer,
      ],
    );
  });
  const result = await get(token);
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.headers["cache-control"], "no-store");
  const counts = Object.fromEntries(
    result.json<RuntimeHealthReport>().queues.map((q) => [q.worker, q]),
  );
  assert.deepEqual(
    [
      counts.mail.waiting,
      counts.mail.due,
      counts.mail.review,
      counts.mail.failed,
      counts.mail.blocked,
    ],
    [3, 1, 1, 1, 1],
  );
  assert.deepEqual(
    [
      counts.billing.waiting,
      counts.billing.due,
      counts.billing.failed,
      counts.billing.blocked,
      counts.billing.pending_events,
    ],
    [1, 1, 1, 1, 1],
  );
  assert.deepEqual(
    [counts.calendar.waiting, counts.calendar.due, counts.calendar.blocked],
    [1, 1, 1],
  );
  assert.deepEqual(
    [
      counts.receiver.waiting,
      counts.receiver.due,
      counts.receiver.review,
      counts.receiver.blocked,
    ],
    [1, 1, 1, 1],
  );
  for (const queue of Object.values(counts))
    assert.ok((queue.oldest_due_seconds ?? 0) > 250, queue.worker);
  for (const forbidden of [
    a.id,
    b.id,
    a.psychologist_id,
    b.psychologist_id,
    patient,
    charge,
    "health-a@",
    "health-b@",
    "health-patient@",
    "fake-receiver-wallet",
    "cus_health",
    "sub_health",
  ])
    assert.ok(!result.body.includes(forbidden), forbidden);
  assert.deepEqual((await app.inject({ url: "/api/ready" })).json(), {
    ready: true,
  });
  await db.query(
    "UPDATE accounts SET session_version=session_version+1 WHERE role='admin'",
  );
  assert.equal((await get(token)).statusCode, 401);
});

test("Ciclo real do worker e fila persistem a falha da entrega simulada sem afetar prontidão local", async (t) => {
  let attempted = 0;
  const route = "a".repeat(64);
  const { app, db, admin, mail } = await fixture(
    t,
    false,
    undefined,
    null,
    null,
    undefined,
    {
      delivery: () => ({
        route,
        channel: "zeptomail",
        idempotent: true,
        publish: async () => {
          attempted++;
          throw new NotPublished(false);
        },
      }),
    },
  );
  const login = await app.inject({
    method: "POST",
    url: "/api/login",
    headers: { "x-psique": "1" },
    payload: admin,
  });
  assert.equal(login.statusCode, 200);
  const token = login.cookies[0].value;
  const posted = await app.inject({
    method: "POST",
    url: "/api/signup/request",
    headers: { "x-psique": "1" },
    payload: { email: "health-fake@example.test" },
  });
  assert.equal(posted.statusCode, 202, posted.body);
  const monitor = app.getDecorator<RuntimeHealth>("runtimeHealth");
  const stop = mail.start(monitor.start("mail"));
  t.after(stop);
  const until = Date.now() + 5000;
  while (
    monitor.snapshot().find((w) => w.worker === "mail")?.state !== "cycle_ok" &&
    Date.now() < until
  )
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(attempted, 1);
  const before = await app.inject({
    url: "/api/admin/runtime-health",
    cookies: { psique: token },
  });
  assert.equal(before.statusCode, 200, before.body);
  const state = before.json<RuntimeHealthReport>();
  assert.equal(
    state.workers.find((w) => w.worker === "mail")?.state,
    "cycle_ok",
  );
  assert.equal(state.queues.find((w) => w.worker === "mail")?.failed, 1);
  assert.equal(
    (
      await db.query(
        "SELECT count(*)::int n FROM mail_outbox WHERE state='failed'",
      )
    ).rows[0].n,
    1,
  );
  assert.deepEqual((await app.inject({ url: "/api/ready" })).json(), {
    ready: true,
  });
  stop();
  // Reinício de instância: heartbeat transitório, falha durável ainda visível.
  const fresh = new RuntimeHealth({
    mail: true,
    billing: false,
    calendar: false,
    receiver: false,
  });
  const restored = await transaction(db, (tx) =>
    runtimeHealthReport(tx, fresh, {
      mailRoute: route,
      billing: null,
      calendar: false,
      receiver: null,
    }),
  );
  assert.equal(
    restored.workers.find((w) => w.worker === "mail")?.state,
    "not_started",
  );
  assert.equal(restored.queues.find((w) => w.worker === "mail")?.failed, 1);
});

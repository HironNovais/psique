/* Usa apenas esquemas descartáveis, sem CREATE ROLE/BASE adicional. */
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  database,
  initialize,
  assertSchemaReady,
  prepareLocalSchema,
} from "../server/db.ts";
import { createApp } from "../server/app.ts";
import { localDelivery } from "../server/mail.ts";

async function isolated(t: TestContext) {
  const schema = "migration_test_" + randomBytes(8).toString("hex");
  const db = database("-c search_path=" + schema);
  await db.query("CREATE SCHEMA " + schema);
  t.after(async () => {
    try {
      await db.query("DROP SCHEMA " + schema + " CASCADE");
    } finally {
      await db.end();
    }
  });
  return { db, schema };
}

test("Migrações têm executor único por esquema e runtime não executa DDL", async (t) => {
  const { db } = await isolated(t);
  const { db: other } = await isolated(t);
  await assert.rejects(prepareLocalSchema(db, true));
  const before = await db.query(
    "SELECT to_regclass('psique_schema_migrations') AS ledger",
  );
  assert.equal(
    before.rows[0].ledger,
    null,
    "modo estrito não cria schema/ledger",
  );
  await Promise.all([
    prepareLocalSchema(db, false),
    prepareLocalSchema(db, false),
    prepareLocalSchema(other, false),
  ]);
  const ledger = async () =>
    (
      await db.query(
        "SELECT version,sha256,applied_at FROM psique_schema_migrations ORDER BY version",
      )
    ).rows;
  const saved = await ledger();
  assert.ok(saved.length >= 1);
  assert.equal(saved[0].version, 1);
  assert.deepEqual(
    (
      await other.query(
        "SELECT version,sha256 FROM psique_schema_migrations ORDER BY version",
      )
    ).rows,
    saved.map(({ version, sha256 }) => ({ version, sha256 })),
  );
  const blocker = await db.connect();
  try {
    await blocker.query("BEGIN");
    await blocker.query("SELECT * FROM accounts LIMIT 0");
    // Não dependemos de limiar pequeno de desempenho. A prova é concluir
    // ANTES de liberar o lock que DDL antigo precisava, em prazo generoso.
    let rejectAt: ReturnType<typeof setTimeout> | undefined;
    const timer = new Promise<never>((_, reject) => {
      rejectAt = setTimeout(
        () => reject(new Error("Runtime tentou bloquear DDL")),
        3000,
      );
    });
    try {
      await Promise.race([prepareLocalSchema(db, true), timer]);
    } finally {
      clearTimeout(rejectAt);
    }
  } finally {
    try {
      await blocker.query("ROLLBACK");
    } finally {
      blocker.release();
    }
  }
  await initialize(db);
  assert.deepEqual(
    await ledger(),
    saved,
    "retomada não regrava versão nem data",
  );
});

test("Checksum alterado, versão futura, ledger vazio e manifesto incompleto não se tornam atualizações automáticas", async (t) => {
  const { db } = await isolated(t);
  await initialize(db);
  const { rows: saved } = await db.query(
    "SELECT version,sha256 FROM psique_schema_migrations ORDER BY version",
  );
  const mutate = () =>
    db.query(
      "UPDATE psique_schema_migrations SET sha256=repeat('a',64) WHERE version=1",
    );
  await assert.rejects(mutate(), { code: "23514" });
  await assert.rejects(db.query("DELETE FROM psique_schema_migrations"), {
    code: "23514",
  });
  await assert.rejects(db.query("TRUNCATE psique_schema_migrations"), {
    code: "23514",
  });
  // Somente TESTE em owner/DB descartável, simulando corrupção privilegiada.
  // Nunca desativar trigger ou editar checksum em dados reais.
  const corrupt = async (sql: string, values: unknown[] = []) => {
    await db.query(
      "ALTER TABLE psique_schema_migrations DISABLE TRIGGER psique_protect_schema_migrations",
    );
    try {
      await db.query(sql, values);
    } finally {
      await db.query(
        "ALTER TABLE psique_schema_migrations ENABLE TRIGGER psique_protect_schema_migrations",
      );
    }
  };
  await corrupt(
    "UPDATE psique_schema_migrations SET sha256=repeat('a',64) WHERE version=1",
  );
  await assert.rejects(assertSchemaReady(db));
  await assert.rejects(prepareLocalSchema(db, false));
  await assert.rejects(initialize(db));
  assert.equal(
    (
      await db.query(
        "SELECT sha256 FROM psique_schema_migrations WHERE version=1",
      )
    ).rows[0].sha256,
    "a".repeat(64),
  );
  await corrupt(
    "UPDATE psique_schema_migrations SET sha256=$1 WHERE version=1",
    [saved[0].sha256],
  );
  await db.query(
    "INSERT INTO psique_schema_migrations(version,sha256) VALUES($1,repeat('b',64))",
    [saved.length + 1],
  );
  await assert.rejects(prepareLocalSchema(db, false));
  await corrupt("DELETE FROM psique_schema_migrations WHERE version=$1", [
    saved.length + 1,
  ]);
  const outbox = await mkdtemp(join(tmpdir(), "psique-ready-"));
  t.after(() => rm(outbox, { recursive: true, force: true }));
  const app = await createApp(
    db,
    false,
    { key: randomBytes(32), delivery: localDelivery(outbox) },
    undefined,
    undefined,
    null,
    null,
  );
  t.after(() => app.close());
  const ready = async (ok: boolean) => {
    const r = await app.inject({ url: "/api/ready" });
    assert.equal(r.statusCode, ok ? 200 : 503);
    assert.deepEqual(r.json(), { ready: ok });
  };
  await ready(true);
  await db.query("ALTER TABLE appointments RENAME TO unavailable_appointments");
  await ready(false);
  await assert.rejects(prepareLocalSchema(db, false));
  await assert.rejects(initialize(db));
  await db.query("ALTER TABLE unavailable_appointments RENAME TO appointments");
  await ready(true);
  await db.query("ALTER TABLE professional_profiles DISABLE TRIGGER classification_domain");
  await ready(false);
  await assert.rejects(initialize(db));
  await db.query("ALTER TABLE professional_profiles ENABLE TRIGGER classification_domain");
  await ready(true);
  // Vazio é inválido: sua criação/primeira migration são atômicas.
  await corrupt("DELETE FROM psique_schema_migrations");
  await ready(false);
  await assert.rejects(initialize(db));
});

test("Baseline reconhece legado e falha no meio sem confirmar DDL ou perder dados", async (t) => {
  const { db } = await isolated(t);
  const sql = await readFile(
    new URL("../server/schema.sql", import.meta.url),
    "utf8",
  );
  await db.query(sql.split("-- Organizações e vínculos.")[0]);
  const id = "00000000-0000-4000-8000-000000000001";
  await db.query(
    "INSERT INTO accounts(role,email,name,password_hash,active,psychologist_id,crp,plan) VALUES('psychologist','legacy@example.test','Fictício','x',true,$1,'11/7777','Teste')",
    [id],
  );
  await initialize(db);
  const snapshot = () =>
    db.query(
      "SELECT o.id,o.name,m.role FROM organizations o JOIN memberships m ON m.organization_id=o.id",
    );
  const prior = (await snapshot()).rows;
  assert.deepEqual(prior, [{ id, name: "Fictício", role: "owner" }]);
  await initialize(db);
  assert.deepEqual((await snapshot()).rows, prior);

  const { db: foreign, schema: foreignSchema } = await isolated(t);
  await foreign.query(
    "CREATE TABLE unrelated(value text); INSERT INTO unrelated VALUES('preserve')",
  );
  await assert.rejects(initialize(foreign));
  assert.equal(
    (
      await foreign.query("SELECT to_regclass($1) ledger", [
        foreignSchema + ".psique_schema_migrations",
      ])
    ).rows[0].ledger,
    null,
  );
  assert.equal(
    (await foreign.query("SELECT value FROM unrelated")).rows[0].value,
    "preserve",
  );
  const { db: broken, schema } = await isolated(t);
  // Legado reconhecível pelos anchors, mas inviável: falta PK em accounts.
  // O erro acontece DURANTE baseline, após criação proposta do ledger.
  await broken.query(
    "CREATE TABLE accounts(id uuid,psychologist_id uuid,role text,email text,password_hash text); INSERT INTO accounts(email) VALUES('preserve@example.test')",
  );
  await assert.rejects(initialize(broken));
  const state = (
    await broken.query(
      "SELECT to_regclass($1) AS ledger,to_regclass($2) AS sessions",
      [schema + ".psique_schema_migrations", schema + ".sessions"],
    )
  ).rows[0];
  assert.deepEqual(state, { ledger: null, sessions: null });
  assert.equal(
    (await broken.query("SELECT email FROM accounts")).rows[0].email,
    "preserve@example.test",
  );
});

import type { RuntimeHealth } from './runtime-health.ts'
import { platformPayerTag } from "./platform-payer.ts";
import {
  database,
  initialize,
  bootstrap,
  assertSchemaReady,
  prepareLocalSchema,
} from "./db.ts";
import { startCalendar } from "./calendar.ts";
import { googleFromEnv } from "./google.ts";
import { platformFromEnv } from "./asaas.ts";
import { startBilling } from "./billing.ts";
import { installation, checkEnvironment } from "./installation.ts";
import { type Mail } from "./mail.ts";
import { remoteDelivery } from "./zoho.ts";
import { createApp } from "./app.ts";

const migrate = process.argv.includes("--migrate");
const check = process.argv.includes("--check");
const boot = process.argv.includes("--bootstrap");
if (Number(migrate) + Number(check) + Number(boot) > 1)
  throw new Error("Escolha apenas uma operação.");

if (migrate) {
  // Processo exclusivo de migração. A URL pode usar um papel separado do
  // runtime; não necessita configurar provedores nem tocar a caixa/chaves.
  const db = database();
  try {
    await initialize(db);
    console.log("Migrações do Psique conferidas.");
  } finally {
    await db.end();
  }
} else {
  checkEnvironment(process.env);
  const strict = process.env.PSIQUE_REQUIRE_MIGRATED ?? "false";
  if (!["true", "false"].includes(strict))
    throw new Error("PSIQUE_REQUIRE_MIGRATED inválido.");
  if (
    (process.env.NODE_ENV === "production" ||
      process.env.ASAAS_PLATFORM_ENV === "production" ||
      process.env.ASAAS_RECEIVER_ENV === "production") &&
    strict !== "true"
  )
    throw new Error(
      "Produção exige PSIQUE_REQUIRE_MIGRATED=true e migração prévia.",
    );
  const delivery = remoteDelivery(process.env);
  const db = database(undefined, delivery?.route);
  try {
    if (check) await assertSchemaReady(db);
    else await prepareLocalSchema(db, strict === "true");
  } catch (e) {
    await db.end();
    throw e;
  }
  if (boot) {
    try {
      await bootstrap(db, process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD);
      console.log("Super Admin criado.");
    } finally {
      await db.end();
    }
  } else {
    const setup = await installation(
      db,
      "private/outbox",
      process.env.SIGNUP_HMAC_KEY,
      check,
    ).catch(async (e) => {
      await db.end();
      throw e;
    });
    if (delivery) setup.delivery = delivery;
    const app = await createApp(db, true, setup);
    if (check) {
      await app.ready();
      await app.close();
      await db.end();
      console.log(
        "Banco e identidade da instalação conferidos. Workers parados.",
      );
    } else {
      const url = await app.listen({
        host: process.env.HOST ?? "127.0.0.1",
        port: Number(process.env.PORT ?? 3000),
      });
      const sync = app.hasDecorator("runReceiver")
        ? app.getDecorator<() => Promise<void>>("runReceiver")
        : null;
      const health = app.getDecorator<RuntimeHealth>("runtimeHealth");
      const receiverCycle = sync ? health.start("receiver") : undefined;
      let receiverRunning = false;
      const timer = sync && receiverCycle
        ? setInterval(async () => {
            if (receiverRunning) return;
            receiverRunning = true;
            try {
              await receiverCycle.run(sync);
            } catch {
              console.error("Conciliação B pendente.");
            } finally {
              receiverRunning = false;
            }
          }, 15000)
        : undefined;
      const stopMail = app.getDecorator<Mail>("mail").start(health.start("mail"));
      const platform = platformFromEnv();
      const stopBilling = platform
        ? startBilling(db, platform, platformPayerTag(setup.key), health.start('billing'))
        : undefined;
      const google = googleFromEnv();
      const stop = google
        ? startCalendar(db, google, () => new Date(), health.start('calendar'))
        : undefined;
      console.log("Psique em", url);
      async function close() {
        clearInterval(timer);
        receiverCycle?.stop();
        stopMail();
        stopBilling?.();
        stop?.();
        await app.close();
        await db.end();
      }
      process.once("SIGINT", close);
      process.once("SIGTERM", close);
    }
  }
}

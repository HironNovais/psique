/* Baseline imutável. Novas versões acrescentam arquivos SQL numerados.
 * Hash LF canônico evita divergência de CRLF Windows. */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Pool, PoolClient } from "pg";

const versions = [
  {
    version: 1,
    path: "./schema.sql",
    sha256: "33473f04a2e1ad4483e9cfdee24f0671acc66cd6d00f17faafd34e06ca6aa3e1",
  },
  { version: 2, path: "./migrations/0002_lead_revision.sql", sha256: "d4cf8d6a972d227c67c1b5b94f2dde619a0d52f6730e06ff34e33c77d7645ae6" },
  { version: 3, path: "./migrations/0003_professional_classification.sql", sha256: "09d1af6b47b10628baf6aadd85ce428184cebc59ce9422557c8f4bffdba7d53f" },
  { version: 4, path: "./migrations/0004_professional_catalog_plan.sql", sha256: "0f02eee20de63c4bf4052aeb464b2bd9fda885dd8532127d8873bf08a004f9c8" },
  { version: 5, path: "./migrations/0005_registration_availability.sql", sha256: "6e8a93200e3d93768d7b720bc933c2b36f7884efe99267303f7def4751e0bdfe" },
  { version: 6, path: "./migrations/0006_appointment_codes.sql", sha256: "16239f04774421bc7f66f86a0c02e1060b6ee4590d4ebed8d694502d48c7c587" },
  { version: 7, path: "./migrations/0007_legacy_cpf.sql", sha256: "d9b22d0f35dcec96f9c84cb2c187dde4532ffe3f3946b7c024de90540d49208a" },
  {version:8,path:"./migrations/0008_payment_methods.sql",sha256:"4defb710a0f38d27bfba5aa71e634975c4890a48d5e411bd5b9fe701e663d7b6"},
  {version:9,path:"./migrations/0009_platform_refunds.sql",sha256:"8d60a648a7e684f1b551f5a4a986b20a5c723ca8bec0dddd1d8e356c7c1d0dc2"},
  {version:10,path:"./migrations/0010_tenant_integrity.sql",sha256:"94ad9a8c2843c45da87b72f9c7e4e60d502b4d5f30fd9e9bb2b98b9d0599e046"},
  {version:11,path:"./migrations/0011_appointment_overlap.sql",sha256:"4ab6e5d91fefef6b3395aafb02068c847c32016afd880a22011f0ca1a9102d8a"},
  {version:12,path:"./migrations/0012_platform_renewals.sql",sha256:"a6181bcae481c1f541f815e9f99d8fcde3851b71ff8841b1671afeb1baa69d84"},
  {version:13,path:"./migrations/0013_clinical_records.sql",sha256:"0142ac133b8e13b2f335fa03d910842feb1acfb5634df3035fb8f43c7219e4fb"},
  {version:14,path:"./migrations/0014_clinical_integrity.sql",sha256:"fbaef26f195e67caa2f85a591c9f1d352307b7e9c93b235ce119328cac48d032"},
  {version:15,path:"./migrations/0015_directory.sql",sha256:"acbfc42d70d07fc2494840d3af8a2b0b7e0123960b9efd8d781b0dc006a7fb11"},
  {version:16,path:"./migrations/0016_care_team.sql",sha256:"6becd792d6012d2c96c8adb372c797a025f7ba253c12c55b500e2c1599960a83"},
  {version:17,path:"./migrations/0017_patient_identity.sql",sha256:"0834c82aee13ae6ec71d7fbc7ec23e092a91deab66061155c3caa9d2c713b396"},
  {version:18,path:"./migrations/0018_clinic_profile.sql",sha256:"fb71a59c0b4af3e77ce2fa03c460dee9f45e726e6783ebd70f47deaeb994a9f5"},
] as const;

const tables = (
  "directory_cities directory_profiles directory_events directory_education directory_requests directory_submissions account_email_changes account_notices account_recovery_codes account_security_events accounts " +
  "clinical_occupations clinical_anamneses clinical_goal_versions clinical_evolutions clinical_addenda clinical_requests clinical_audit appointments availability billing_policies calendar_events checkout_events export_audit " +
  "google_connections google_identities google_oauth lead_events leads mail_identity mail_outbox " +
  "manual_receipts memberships office_preferences organization_trials organizations patient_charge_events " +
  "patient_professionals portal_accounts portal_session_access clinic_profiles clinic_profile_events patient_charges patient_preferences patient_sessions patients platform_acceptances platform_audit " +
  "platform_checkouts platform_conversions platform_customer_owners platform_events platform_initial_invoices " +
  "platform_invoices platform_notices platform_orders platform_payer_key platform_payers platform_prices " +
  "platform_rate_exceptions platform_rate_log platform_rate_runs platform_rates platform_renewals platform_schedules platform_stops " +
  "platform_subscriptions platform_withdrawals professional_profiles professional_specialty_catalog professional_specialties professional_reports professional_review_events " +
  "professional_verifications receiver_accounts receiver_customers receiver_events receiver_history receiver_hooks " +
  "receiver_log receiver_orders receiver_platforms receiver_sharing sessions signup_key signup_requests signup_reviews " +
  "simulated_payments team_audit team_invites trial_events"
).split(" ");
const views =
  "account_access clinics eligible_team_invites notice_invoices office_directory owner_inbox platform_periods verification_directory".split(
    " ",
  );
const functions = (
  "assign_primary_care require_patient_care detach_portal_account directory_history_guard clinical_guard_appointment clinical_guard_occurrence clinical_docs_valid clinical_immutable clinical_guard_evolution clinical_guard_addendum assert_scoped_record guard_platform_refund payment_code payment_label_v1 advance_lead_revision valid_crp validate_professional_classification legacy_plan_guard specialty_history_guard legacy_specialty_guard registration_labels registration_keys cpf_valid valid_civil_date registration_value_valid registration_public registration_export_v1 registration_mapped registration_guard availability_windows_valid availability_rules_valid frequency_label_v1 mode_label_v1 registration_merge assign_practitioner billing_restricted contract_cents crp_key current_conversion detach_professional " +
  "eligible_anchor enqueue_owner_notice guard_membership has_plan_access invalidate_identity invalidate_membership " +
  "invalidate_organization invoice_shared late_cycles monthly_anchor next_anchor pin_platform_customer_owner " +
  "preserve_platform_history preserve_platform_payer preserve_professional_review prevent_registry_alias price_offers " +
  "professional_can_admit protect_charge_source protect_customer_binding protect_order_customer_binding protect_receiver_order " +
  "slot_issue stop_changed_invoice track_patient_contact track_patient_profile trial_expired trial_status unique_local"
).split(" ");
const guards = [
  ["patients","assign_primary_care","assign_primary_care"],
  ["appointments","require_patient_care","require_patient_care"],
  ["patients","detach_portal_account","detach_portal_account"],
  ["clinic_profile_events","clinic_publication_guard","directory_history_guard"],
  ["appointments","clinical_appointment_guard","clinical_guard_appointment"],
  ["clinical_evolutions","clinical_occurrence_guard","clinical_guard_occurrence"],
  ["clinical_anamneses","clinical_anamneses_no_truncate","clinical_immutable"],
  ["directory_events","directory_history_guard","directory_history_guard"],
  ["clinical_goal_versions","clinical_goal_versions_no_truncate","clinical_immutable"],
  ["clinical_evolutions","clinical_evolutions_no_truncate","clinical_immutable"],
  ["clinical_addenda","clinical_addenda_no_truncate","clinical_immutable"],
  ["clinical_requests","clinical_requests_no_truncate","clinical_immutable"],
  ["clinical_audit","clinical_audit_no_truncate","clinical_immutable"],

  ["clinical_anamneses","clinical_anamneses_immutable","clinical_immutable"],
  ["clinical_goal_versions","clinical_goals_immutable","clinical_immutable"],
  ["clinical_addenda","clinical_addenda_immutable","clinical_immutable"],
  ["clinical_requests","clinical_requests_immutable","clinical_immutable"],
  ["clinical_audit","clinical_audit_immutable","clinical_immutable"],
  ["clinical_evolutions","clinical_evolution_guard","clinical_guard_evolution"],
  ["clinical_addenda","clinical_addendum_guard","clinical_guard_addendum"],
  ["export_audit","scoped_record","assert_scoped_record"],
  ["account_notices","scoped_record","assert_scoped_record"],
  ["platform_notices","scoped_record","assert_scoped_record"],
  ["platform_initial_invoices","scoped_record","assert_scoped_record"],
  ["receiver_history","scoped_record","assert_scoped_record"],
  ["receiver_sharing","scoped_record","assert_scoped_record"],
  ["team_audit","preserve_team_audit","preserve_platform_history"],
  ["account_security_events","preserve_account_security","preserve_platform_history"],

  ["platform_invoices","guard_platform_refund","guard_platform_refund"],
  ["accounts","identity_status","invalidate_identity"],
  ["memberships","membership_status","invalidate_membership"],
  ["organizations","organization_status","invalidate_organization"],
  ["memberships","guard_membership","guard_membership"],
  ["appointments","assign_owner","assign_practitioner"],
  ["patients","assign_owner","assign_practitioner"],
  ["availability","assign_owner","assign_practitioner"],
  ["patient_charges","keep_charge_source","protect_charge_source"],
  ["receiver_orders","preserve_receiver_order","protect_receiver_order"],
  ["appointments","withdraw_receiver_link","stop_changed_invoice"],
  ["receiver_history","protect_receiver_history","preserve_platform_history"],
  ["export_audit","preserve_export_audit","preserve_platform_history"],
  ["patients","track_patient_profile","track_patient_profile"],
  ["leads","advance_lead_revision","advance_lead_revision"],
  ["professional_profiles","classification_domain","validate_professional_classification"],
  ["signup_reviews","classification_domain","validate_professional_classification"],
  ["team_invites","classification_domain","validate_professional_classification"],
  ["organizations","legacy_plan_guard","legacy_plan_guard"],
  ["professional_profiles","legacy_specialty_guard","legacy_specialty_guard"],
  ["professional_specialties","specialty_history_guard","specialty_history_guard"],
  ["patients","registration_domain","registration_guard"],
  ["team_invites","registration_domain","registration_guard"],
  ["memberships","registration_domain","registration_guard"],
];
const relation = "psique_schema_migrations";
const protection = "psique_protect_schema_migrations";
const error = () =>
  new Error(
    "Versão do banco incompatível ou esquema incompleto. Confira o backup e a migração do Psique.",
  );

type Migration = { version: number; sha256: string; sql: string };
type Installed = { version: number; sha256: string };
type State = { schema: string; installed: Installed[] | null };
let loaded: Promise<Migration[]> | undefined;
function migrationPlan(): Promise<Migration[]> {
  return (loaded ??= Promise.all(
    versions.map(async (entry, i) => {
      if (entry.version !== i + 1) throw error();
      const sql = (
        await readFile(new URL(entry.path, import.meta.url), "utf8")
      ).replace(/\r\n/g, "\n");
      if (
        createHash("sha256").update(sql, "utf8").digest("hex") !== entry.sha256
      )
        throw error();
      return { ...entry, sql };
    }),
  ));
}
const ident = (s: string) => '"' + s.replaceAll('"', '""') + '"';
const ledger = (schema: string) => ident(schema) + "." + relation;
function validSchema(schema: string | null | undefined): schema is string {
  return (
    !!schema &&
    schema !== "pg_catalog" &&
    schema !== "information_schema" &&
    !schema.startsWith("pg_temp_")
  );
}
async function state(tx: PoolClient, plan: Migration[]): Promise<State> {
  const scopeProbe = {
    text: "SELECT current_schema() AS schema, current_setting('server_encoding') AS encoding, (SELECT c.relkind::text FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=current_schema() AND c.relname=$1) AS kind",
    values: [relation],
    query_timeout: 2000,
  };
  const {
    rows: [scope],
  } = await tx.query<{ schema: string | null; kind: string | null; encoding:string }>(
    scopeProbe,
  );
  if (scope?.encoding !== "UTF8") throw new Error("O Psique exige PostgreSQL com codificação UTF8. Preserve o backup e confira a instalação.");
  if (!validSchema(scope?.schema)) throw error();
  if (!scope.kind) return { schema: scope.schema, installed: null };
  if (scope.kind !== "r") throw error();
  const ledgerProbe = {
    text:
      "SELECT version,sha256 FROM " +
      ledger(scope.schema) +
      " ORDER BY version",
    query_timeout: 2000,
  };
  const { rows } = await tx.query<Installed>(ledgerProbe);
  // Aceitar apenas prefixo exato e não vazio: ledger vazio é inválido, pois sua criação e baseline são atômicos. Não sobrescrever registro nem adotar futuro.
  if (
    rows.length === 0 ||
    rows.length > plan.length ||
    rows.some(
      (row, i) =>
        row.version !== plan[i].version || row.sha256 !== plan[i].sha256,
    )
  )
    throw error();
  return { schema: scope.schema, installed: rows };
}
async function preflightLegacy(tx: PoolClient, schema: string) {
  const {
    rows: [r],
  } = await tx.query<{ nonempty: boolean; account: boolean; anchors: number }>(
    "WITH objects AS (SELECT c.oid,c.relname,c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname=ANY($2::text[])) " +
      "SELECT (EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relkind IN ('r','p','v','m','f','S','c')) OR EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1) OR EXISTS(SELECT FROM pg_type p JOIN pg_namespace n ON n.oid=p.typnamespace WHERE n.nspname=$1)) AS nonempty,coalesce(bool_or(relname='accounts' AND relkind='r'),false) AS account," +
      "(SELECT count(*)::int FROM pg_attribute a JOIN objects o ON o.oid=a.attrelid AND o.relname='accounts' WHERE a.attnum>0 AND NOT a.attisdropped AND " +
      "((a.attname IN ('id','psychologist_id') AND a.atttypid='uuid'::regtype) OR (a.attname IN ('role','email','password_hash') AND a.atttypid='text'::regtype))) AS anchors FROM objects",
    [schema, [...tables, ...views]],
  );
  // Banco novo sem objetos Psique, ou legado reconhecível. Não adotar
  // esquema parcial estranho ou outra aplicação apenas por nome de DB.
  if (r.nonempty && (!r.account || r.anchors !== 5)) throw error();
}
async function assertManifest(tx: PoolClient, schema: string) {
  const manifestProbe = {
    text:
      "SELECT NOT EXISTS (SELECT FROM unnest($2::text[]) expected(name) WHERE NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname=expected.name AND c.relkind IN ('r','p') AND has_table_privilege(c.oid,'SELECT'))) " +
      "AND NOT EXISTS (SELECT FROM unnest($3::text[]) expected(name) WHERE NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname=expected.name AND c.relkind='v' AND has_table_privilege(c.oid,'SELECT'))) " +
      "AND NOT EXISTS (SELECT FROM unnest($4::text[]) expected(name) WHERE NOT EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 AND p.proname=expected.name AND has_function_privilege(p.oid,'EXECUTE'))) AND EXISTS(SELECT FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace pn ON pn.oid=p.pronamespace WHERE n.nspname=$1 AND c.relname=$5 AND t.tgname=$6 AND t.tgenabled IN ('O','A') AND pn.nspname=$1 AND p.proname=$6) AS correct",
    values: [
      schema,
      [...tables, relation],
      views,
      functions,
      relation,
      protection,
    ],
    query_timeout: 2000,
  };
  const result = await tx.query<{ correct: boolean }>(manifestProbe);
  if (!result.rows[0]?.correct) throw error();
  const safeguardProbe = {
    text: "SELECT NOT EXISTS (SELECT FROM unnest($2::text[],$3::text[],$4::text[]) e(rel,trigger,fn) WHERE NOT EXISTS (SELECT FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace pn ON pn.oid=p.pronamespace WHERE n.nspname=$1 AND pn.nspname=$1 AND c.relname=e.rel AND t.tgname=e.trigger AND p.proname=e.fn AND t.tgenabled IN ('O','A'))) AS correct",
    values:[schema,...[0,1,2].map(i=>guards.map(g=>g[i]))],query_timeout:2000
  };
  const safeguards=await tx.query<{correct:boolean}>(safeguardProbe);
  if (!safeguards.rows[0]?.correct) throw error();
  const schedulingProbe = {
    text: "SELECT EXISTS(SELECT FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace JOIN pg_index i ON i.indexrelid=c.conindid WHERE n.nspname=$1 AND t.relname='appointments' AND c.conname='appointment_no_overlap' AND c.contype='x' AND c.convalidated AND i.indisvalid AND i.indisready AND i.indisexclusion AND c.conexclop=ARRAY['=(uuid,uuid)'::regoperator::oid,'=(uuid,uuid)'::regoperator::oid,'&&(anyrange,anyrange)'::regoperator::oid] AND c.conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid=t.oid AND attname='psychologist_id'),(SELECT attnum FROM pg_attribute WHERE attrelid=t.oid AND attname='professional_id'),0::smallint] AND pg_get_expr(i.indpred,t.oid)='(status = ''scheduled''::text)' AND pg_get_expr(i.indexprs,t.oid)='tstzrange(starts_at, ends_at, ''[)''::text)') AS correct",
    values: [schema], query_timeout: 2000
  };
  const scheduling=await tx.query<{ correct: boolean }>(schedulingProbe);
  if (!scheduling.rows[0]?.correct) throw error();
  const patientSchedule=await tx.query<{correct:boolean}>({
    ...schedulingProbe,
    text:schedulingProbe.text.replace("appointment_no_overlap","appointment_patient_no_overlap").replace("attname='professional_id'","attname='patient_id'"),
  });
  if (!patientSchedule.rows[0]?.correct) throw error();
}
async function readSnapshot<T>(
  db: Pool,
  work: (tx: PoolClient) => Promise<T>,
): Promise<T> {
  const tx = await db.connect();
  let poisoned: Error | undefined;
  const bounded = (text: string) => ({ text, query_timeout: 2000 });
  try {
    // Uma visão coerente da versão e manifesto, sem DDL/mutação/locks amplos.
    await tx.query(bounded("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"));
    await tx.query(
      bounded(
        "SET LOCAL statement_timeout='1500ms'; SET LOCAL lock_timeout='1200ms'",
      ),
    );
    const result = await work(tx);
    await tx.query(bounded("COMMIT"));
    return result;
  } catch (cause) {
    // Se for timeout da conexão, descartar o socket encerra a transação no
    // servidor e não deixa uma consulta pendente chegar ao próximo cliente.
    poisoned = cause instanceof Error ? cause : error();
    throw cause;
  } finally {
    tx.release(poisoned);
  }
}
export async function assertSchemaReady(db: Pool) {
  const plan = await migrationPlan();
  await readSnapshot(db, async (tx) => {
    const installed = await state(tx, plan);
    if (installed.installed?.length !== plan.length) throw error();
    await assertManifest(tx, installed.schema);
  });
}
export async function initialize(db: Pool) {
  const plan = await migrationPlan();
  const tx = await db.connect();
  let poisoned: Error | undefined;
  try {
    await tx.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await tx.query(
      "SET LOCAL lock_timeout='15s'; SET LOCAL statement_timeout='120s'",
    );
    const scope = await tx.query<{ schema: string | null }>(
      "SELECT current_schema() AS schema",
    );
    const schema = scope.rows[0]?.schema;
    if (!validSchema(schema)) throw error();
    // Evitar fallback de search_path/public ao executar o DDL; pg_catalog
    // permanece implicitamente acessível a funções incorporadas.
    await tx.query("SELECT set_config('search_path',quote_ident($1),true)", [
      schema,
    ]);
    await tx.query(
      "SELECT pg_advisory_xact_lock(hashtextextended(current_database()||':'||current_schema()||':psique-schema-v1',0))",
    );
    let installed = await state(tx, plan);
    if (!installed.installed) {
      await preflightLegacy(tx, schema);
      await tx.query(
        "CREATE TABLE " +
          ledger(schema) +
          " (version integer PRIMARY KEY CHECK(version>0),sha256 text NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),applied_at timestamptz NOT NULL DEFAULT clock_timestamp())",
      );
      const fn = ident(schema) + "." + protection;
      await tx.query(
        "CREATE FUNCTION " +
          fn +
          "() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Histórico de migração imutável' USING ERRCODE='23514'; END $$",
      );
      await tx.query(
        "CREATE TRIGGER " +
          protection +
          " BEFORE UPDATE OR DELETE OR TRUNCATE ON " +
          ledger(schema) +
          " FOR EACH STATEMENT EXECUTE FUNCTION " +
          fn +
          "()",
      );
      installed = { schema, installed: [] };
    }
    for (const entry of plan.slice(installed.installed?.length ?? 0)) {
      await tx.query(entry.sql);
      await tx.query(
        "INSERT INTO " + ledger(schema) + "(version,sha256) VALUES($1,$2)",
        [entry.version, entry.sha256],
      );
    }
    await assertManifest(tx, schema);
    await tx.query("COMMIT");
  } catch (cause) {
    try {
      await tx.query("ROLLBACK");
    } catch (rollback) {
      // Não devolver conexão possivelmente presa em transação.
      poisoned =
        rollback instanceof Error
          ? rollback
          : new Error("Rollback da migração falhou.");
    }
    throw cause;
  } finally {
    tx.release(poisoned);
  }
}
export async function prepareLocalSchema(db: Pool, requireMigrated: boolean) {
  const plan = await migrationPlan();
  const pending = await readSnapshot(db, async (tx) => {
    const installed = await state(tx, plan);
    // Nunca recapturar UNKNOWN/EDITED e tratá-lo como pendência migrável.
    return installed.installed?.length !== plan.length;
  });
  if (pending) {
    if (requireMigrated) throw error();
    await initialize(db);
  }
  await assertSchemaReady(db);
}

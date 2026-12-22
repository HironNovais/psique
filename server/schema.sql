CREATE TABLE IF NOT EXISTS accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role text NOT NULL CHECK (role IN ('admin','psychologist')),
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  name text NOT NULL,
  password_hash text NOT NULL,
  active boolean NOT NULL,
  session_version integer NOT NULL DEFAULT 0,
  psychologist_id uuid UNIQUE,
  crp text UNIQUE,
  plan text,
  CHECK (
    (role = 'admin' AND psychologist_id IS NULL AND crp IS NULL AND plan IS NULL) OR
    (role = 'psychologist' AND psychologist_id IS NOT NULL AND crp IS NOT NULL AND plan IS NOT NULL)
  )
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  version integer NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  psychologist_id uuid NOT NULL REFERENCES accounts(psychologist_id),
  name text NOT NULL,
  email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS leads_inbox ON leads (psychologist_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS single_admin ON accounts(role) WHERE role='admin';
ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS reset_hash text,
  ADD COLUMN IF NOT EXISTS reset_expires_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS reset_by_hash ON accounts(reset_hash) WHERE reset_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS patients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  psychologist_id uuid NOT NULL REFERENCES accounts(psychologist_id),
  name text NOT NULL,
  email text NOT NULL CHECK (lower(email) = email),
  frequency text NOT NULL CHECK (frequency IN ('Semanal','Quinzenal','Avulsa')),
  fee_cents integer CHECK (fee_cents >= 0),
  CONSTRAINT unique_patient_email UNIQUE (psychologist_id, email)
);

CREATE TABLE IF NOT EXISTS availability (
  psychologist_id uuid PRIMARY KEY REFERENCES accounts(psychologist_id),
  days smallint[] NOT NULL CHECK (cardinality(days) BETWEEN 1 AND 7),
  starts_at time NOT NULL,
  ends_at time NOT NULL,
  duration integer NOT NULL CHECK (duration > 0),
  fee_cents integer NOT NULL CHECK (fee_cents >= 0),
  CHECK (ends_at - starts_at >= duration * interval '1 minute')
);

CREATE UNIQUE INDEX IF NOT EXISTS patient_in_clinic ON patients(psychologist_id,id);

CREATE TABLE IF NOT EXISTS appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  psychologist_id uuid NOT NULL REFERENCES accounts(psychologist_id),
  patient_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  mode text NOT NULL CHECK (mode IN ('Online','Presencial')),
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','completed','cancelled')),
  revision integer NOT NULL DEFAULT 1,
  CHECK (ends_at > starts_at),
  CONSTRAINT appointment_patient FOREIGN KEY (psychologist_id,patient_id)
    REFERENCES patients(psychologist_id,id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS appointments_by_start ON appointments(psychologist_id,starts_at);
CREATE INDEX IF NOT EXISTS appointments_by_patient ON appointments(psychologist_id,patient_id);

ALTER TABLE accounts ADD COLUMN IF NOT EXISTS portal_version integer NOT NULL DEFAULT 0;
ALTER TABLE patients
  ADD COLUMN IF NOT EXISTS portal_password text,
  ADD COLUMN IF NOT EXISTS portal_version integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS link_hash text,
  ADD COLUMN IF NOT EXISTS link_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS link_clinic_version integer;

CREATE UNIQUE INDEX IF NOT EXISTS patient_link ON patients(link_hash) WHERE link_hash IS NOT NULL;
CREATE TABLE IF NOT EXISTS patient_sessions (
  token_hash text PRIMARY KEY,
  psychologist_id uuid NOT NULL,
  patient_id uuid NOT NULL,
  patient_version integer NOT NULL,
  clinic_version integer NOT NULL,
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (psychologist_id,patient_id) REFERENCES patients(psychologist_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS patient_sessions_by_patient ON patient_sessions(psychologist_id,patient_id);

ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS request_status text CHECK (request_status IN ('pending','declined','rescheduled')),
  ADD COLUMN IF NOT EXISTS requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS request_note text CHECK (length(request_note)<=300);

CREATE TABLE IF NOT EXISTS google_oauth (
  psychologist_id uuid PRIMARY KEY REFERENCES accounts(psychologist_id),
  state_hash text NOT NULL UNIQUE,
  session_hash text NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
  verifier text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS google_identities (
  psychologist_id uuid PRIMARY KEY REFERENCES accounts(psychologist_id),
  subject_hash text NOT NULL
);
CREATE TABLE IF NOT EXISTS google_connections (
  psychologist_id uuid PRIMARY KEY REFERENCES accounts(psychologist_id),
  refresh_cipher text,
  expires_at timestamptz
);

ALTER TABLE appointments ADD COLUMN IF NOT EXISTS manual_meet_url text;
CREATE UNIQUE INDEX IF NOT EXISTS appointment_in_clinic ON appointments(psychologist_id,id);
CREATE TABLE IF NOT EXISTS calendar_events (
  event_id text PRIMARY KEY DEFAULT replace(gen_random_uuid()::text,'-',''),
  psychologist_id uuid NOT NULL,
  appointment_id uuid NOT NULL,
  state text NOT NULL CHECK(state IN ('queued','pending','failed','ready','remove','remove_failed')),
  meet_url text,
  next_try timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  FOREIGN KEY(psychologist_id,appointment_id) REFERENCES appointments(psychologist_id,id),
  CHECK ((state='ready')=(meet_url IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS current_calendar_event ON calendar_events(psychologist_id,appointment_id)
  WHERE state NOT IN ('remove','remove_failed');
CREATE INDEX IF NOT EXISTS calendar_tasks ON calendar_events(next_try)
  WHERE state IN ('queued','pending','remove');

ALTER TABLE accounts ADD COLUMN IF NOT EXISTS billing_blocked boolean NOT NULL DEFAULT false;

-- Fluxo A. Apenas a assinatura do consultório junto à plataforma.
CREATE TABLE IF NOT EXISTS platform_subscriptions (
 psychologist_id uuid PRIMARY KEY REFERENCES accounts(psychologist_id),
 environment text NOT NULL CHECK (environment IN ('sandbox','production')),
 reference text NOT NULL UNIQUE DEFAULT ('psique-a-' || gen_random_uuid()::text),
 customer_id text UNIQUE,
 subscription_id text UNIQUE,
 cents integer NOT NULL CHECK (cents > 0),
 first_due date NOT NULL,
 next_due date,
 phase text NOT NULL CHECK (phase IN ('customer','prepared','confirming','rejected','linked')),
 status text CHECK (status IN ('ACTIVE','INACTIVE','EXPIRED','DELETED')),
 synced_at timestamptz,
 retry_at timestamptz NOT NULL DEFAULT now(),
 failed boolean NOT NULL DEFAULT false,
 UNIQUE (psychologist_id,subscription_id),
 CHECK ((phase='linked')=(subscription_id IS NOT NULL)),
 CHECK ((phase='customer')=(customer_id IS NULL))
);
CREATE TABLE IF NOT EXISTS platform_invoices (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 payment_id text UNIQUE NOT NULL,
 psychologist_id uuid NOT NULL,
 subscription_id text NOT NULL,
 cents integer NOT NULL CHECK (cents > 0),
 due date NOT NULL,
 status text NOT NULL,
 invoice_url text,
 FOREIGN KEY (psychologist_id,subscription_id)
 REFERENCES platform_subscriptions(psychologist_id,subscription_id)
);
CREATE INDEX IF NOT EXISTS platform_invoices_owner ON platform_invoices(psychologist_id,due);
CREATE TABLE IF NOT EXISTS platform_events (
 event_id text PRIMARY KEY,
 psychologist_id uuid NOT NULL,
 subscription_id text NOT NULL,
 kind text NOT NULL,
 received_at timestamptz NOT NULL DEFAULT now(),
 processed_at timestamptz,
 FOREIGN KEY (psychologist_id,subscription_id)
 REFERENCES platform_subscriptions(psychologist_id,subscription_id)
);
CREATE INDEX IF NOT EXISTS platform_events_pending ON platform_events(psychologist_id) WHERE processed_at IS NULL;

ALTER TABLE google_oauth ADD COLUMN IF NOT EXISTS claimed_at timestamptz;

-- Fluxo B: uma obrigação ativa por consulta, sem dependência da assinatura Psique.
CREATE UNIQUE INDEX IF NOT EXISTS appointment_recipient ON appointments(psychologist_id,patient_id,id);
CREATE TABLE IF NOT EXISTS patient_charges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  psychologist_id uuid NOT NULL,
  patient_id uuid NOT NULL,
  appointment_id uuid NOT NULL,
  reference text NOT NULL UNIQUE DEFAULT ('local-b-' || gen_random_uuid()::text),
  payment_id text UNIQUE,
  method text NOT NULL CHECK(method IN ('Pix','Boleto','Cartão')),
  cents integer NOT NULL CHECK(cents>0),
  due date NOT NULL,
  state text NOT NULL DEFAULT 'confirming' CHECK(state IN ('confirming','open','paid','late')),
  sent integer NOT NULL DEFAULT 0,
  UNIQUE(psychologist_id,patient_id,id),
  CHECK((state='confirming')=(payment_id IS NULL)),
  FOREIGN KEY(psychologist_id,patient_id,appointment_id) REFERENCES appointments(psychologist_id,patient_id,id)
);
CREATE TABLE IF NOT EXISTS patient_charge_events (
  event_id text PRIMARY KEY,
  psychologist_id uuid NOT NULL,
  patient_id uuid NOT NULL,
  charge_id uuid NOT NULL,
  kind text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(psychologist_id,patient_id,charge_id) REFERENCES patient_charges(psychologist_id,patient_id,id)
);

-- Estado canônico do simulador local. Nenhuma URL externa ou instrumento bancário.
CREATE TABLE IF NOT EXISTS simulated_payments (
  payment_id text PRIMARY KEY DEFAULT ('sim_b_'||gen_random_uuid()::text),
  reference text NOT NULL UNIQUE,
  psychologist_id uuid NOT NULL,
  patient_id uuid NOT NULL,
  appointment_id uuid NOT NULL,
  method text NOT NULL,
  cents integer NOT NULL CHECK(cents>0),
  due date NOT NULL,
  state text NOT NULL DEFAULT 'open' CHECK(state IN ('open','late','paid'))
);

-- A fila guarda apenas referências. Tokens são derivados fora do banco.
CREATE TABLE IF NOT EXISTS mail_outbox (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 kind text NOT NULL CHECK (kind IN ('account_reset','patient_invite','patient_reset','patient_charge','session_reminder')),
 psychologist_id uuid,
 patient_id uuid,
 account_id uuid REFERENCES accounts(id) ON DELETE CASCADE,
 appointment_id uuid,
 session_start timestamptz,
 charge_id uuid,
 resend boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 retry_at timestamptz NOT NULL DEFAULT '-infinity',
 attempts integer NOT NULL DEFAULT 0,
 state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sent','discarded')),
 CHECK ((kind='account_reset')=(account_id IS NOT NULL)),
 CHECK ((kind='account_reset')=(psychologist_id IS NULL)),
 CHECK ((kind='account_reset')=(patient_id IS NULL)),
 CHECK ((kind='session_reminder')=(appointment_id IS NOT NULL)),
 CHECK ((kind='session_reminder')=(session_start IS NOT NULL)),
 CHECK ((kind='patient_charge')=(charge_id IS NOT NULL)),
 CHECK (NOT resend OR kind='patient_charge'),
 FOREIGN KEY(psychologist_id,patient_id) REFERENCES patients(psychologist_id,id) ON DELETE CASCADE,
 FOREIGN KEY(psychologist_id,patient_id,appointment_id) REFERENCES appointments(psychologist_id,patient_id,id),
 FOREIGN KEY(psychologist_id,patient_id,charge_id) REFERENCES patient_charges(psychologist_id,patient_id,id)
);
CREATE UNIQUE INDEX IF NOT EXISTS mail_first_charge ON mail_outbox(psychologist_id,charge_id) WHERE NOT resend;
CREATE UNIQUE INDEX IF NOT EXISTS mail_session ON mail_outbox(psychologist_id,appointment_id,session_start);
CREATE INDEX IF NOT EXISTS mail_pending ON mail_outbox(retry_at,created_at) WHERE state='pending';
CREATE INDEX IF NOT EXISTS mail_appointments ON appointments(starts_at) WHERE status='scheduled';

-- As alterações de política alcançam apenas vencimentos posteriores ao dia da edição.
CREATE TABLE IF NOT EXISTS billing_policies (
  version integer PRIMARY KEY,
  starts_on date NOT NULL,
  grace_days integer NOT NULL CHECK (grace_days BETWEEN 0 AND 365),
  cycles integer NOT NULL CHECK (cycles BETWEEN 1 AND 120),
  threshold integer NOT NULL CHECK (threshold BETWEEN 1 AND cycles),
  reduced_days integer CHECK (reduced_days >= 0 AND reduced_days < grace_days),
  changed_by uuid REFERENCES accounts(id),
  changed_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO billing_policies(version,starts_on,grace_days,cycles,threshold)
VALUES(1,'-infinity',7,6,3) ON CONFLICT DO NOTHING;

ALTER TABLE platform_invoices
  ADD COLUMN IF NOT EXISTS paid_on date,
  ADD COLUMN IF NOT EXISTS seen_overdue boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS grace_days integer CHECK (grace_days BETWEEN 0 AND 365),
  ADD COLUMN IF NOT EXISTS financial_verified boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS integrity_review text,
  ADD COLUMN IF NOT EXISTS observed_status text;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS billing_grace_until date;

-- Preserva as dívidas legadas, sem alterar sessões ou estimar datas de baixa.
UPDATE platform_invoices SET seen_overdue=true, grace_days=7
WHERE status='OVERDUE' AND financial_verified AND grace_days IS NULL;
UPDATE accounts a SET billing_grace_until=d.deadline,billing_blocked=true
FROM (SELECT psychologist_id,min(due+grace_days) AS deadline FROM platform_invoices
      WHERE status='OVERDUE' AND financial_verified GROUP BY psychologist_id) d
WHERE a.role='psychologist' AND a.psychologist_id=d.psychologist_id AND a.billing_grace_until IS NULL;

-- O campo legado billing_blocked sinaliza dívida conciliada. A restrição é calculada
-- no dia civil da operação, sem depender de um worker executado à meia-noite.
CREATE OR REPLACE FUNCTION billing_restricted(debt boolean, deadline date, today date,
  expired_uncontracted_trial boolean DEFAULT false)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
 SELECT expired_uncontracted_trial OR (debt AND (deadline IS NULL OR deadline < today))
$$;

-- A identificação de contatos é local ao consultório. As linhas antigas ficam
-- preservadas, inclusive seus IDs, após a consolidação de duplicatas.
ALTER TABLE leads
  ALTER COLUMN email DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS phone text CHECK (phone ~ '^\+[1-9][0-9]{1,14}$'),
  ADD COLUMN IF NOT EXISTS last_contact_at timestamptz,
  ADD COLUMN IF NOT EXISTS legacy_review boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS lead_in_office ON leads(psychologist_id,id);
ALTER TABLE leads ADD COLUMN IF NOT EXISTS merged_into uuid;
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='leads'::regclass AND conname='lead_origin') THEN
   ALTER TABLE leads ADD CONSTRAINT lead_origin FOREIGN KEY(psychologist_id,merged_into)
      REFERENCES leads(psychologist_id,id);
 END IF;
END $$;

CREATE TABLE IF NOT EXISTS lead_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sequence bigint GENERATED ALWAYS AS IDENTITY,
  psychologist_id uuid NOT NULL,
  lead_id uuid,
  kind text NOT NULL CHECK (kind IN ('legacy','created','updated','conflict')),
  name text NOT NULL,
  email text,
  phone text,
  received_at timestamptz NOT NULL,
  candidates jsonb,
  reviewed_at timestamptz,
  FOREIGN KEY(psychologist_id,lead_id) REFERENCES leads(psychologist_id,id),
  CHECK ((kind='conflict')=(lead_id IS NULL)),
  CHECK ((kind='conflict')=(candidates IS NOT NULL)),
  CHECK (reviewed_at IS NULL OR kind='conflict')
);
ALTER TABLE lead_events ADD COLUMN IF NOT EXISTS message text CHECK (char_length(message) BETWEEN 1 AND 500);
CREATE INDEX IF NOT EXISTS lead_latest_message ON lead_events(psychologist_id,lead_id,sequence DESC)
  WHERE message IS NOT NULL AND lead_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS lead_legacy_once ON lead_events(psychologist_id,lead_id) WHERE kind='legacy';
CREATE INDEX IF NOT EXISTS lead_pending ON lead_events(psychologist_id,sequence DESC)
  WHERE kind='conflict' AND reviewed_at IS NULL;

-- No esquema anterior o único canal era e-mail. Um endereço compartilhado
-- por nomes diferentes não prova identidade. Não escolher entre eles.
INSERT INTO lead_events(psychologist_id,lead_id,kind,name,email,phone,received_at)
SELECT psychologist_id,id,'legacy',name,email,phone,created_at FROM leads
WHERE last_contact_at IS NULL ON CONFLICT DO NOTHING;
WITH original AS (
 SELECT *,lower(regexp_replace(email,'^[[:space:]]+|[[:space:]]+$','','g')) AS address,
    lower(btrim(name)) AS person FROM leads
 WHERE last_contact_at IS NULL
), groups AS (
 SELECT psychologist_id,address,
    (array_agg(id ORDER BY created_at,id))[1] AS first_id,
    (array_agg(name ORDER BY created_at DESC,id DESC))[1] AS latest_name,
    max(created_at) AS last_at,
    min(person)<>max(person) OR address IS NULL OR address NOT LIKE '_%@_%._%' AS ambiguous
 FROM original GROUP BY psychologist_id,address
)
UPDATE leads l SET email=o.address,legacy_review=g.ambiguous,
 merged_into=CASE WHEN NOT g.ambiguous AND o.id<>g.first_id THEN g.first_id END,
 name=CASE WHEN NOT g.ambiguous AND o.id=g.first_id THEN g.latest_name ELSE o.name END,
 last_contact_at=CASE WHEN NOT g.ambiguous AND o.id=g.first_id THEN g.last_at ELSE o.created_at END
FROM original o JOIN groups g ON g.psychologist_id=o.psychologist_id AND g.address IS NOT DISTINCT FROM o.address
WHERE l.psychologist_id=o.psychologist_id AND l.id=o.id;

ALTER TABLE leads ALTER COLUMN last_contact_at SET NOT NULL, ALTER COLUMN last_contact_at SET DEFAULT now();
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='leads'::regclass AND conname='lead_channel') THEN
   ALTER TABLE leads ADD CONSTRAINT lead_channel CHECK (
     legacy_review OR ((email IS NOT NULL OR phone IS NOT NULL)
     AND (email IS NULL OR (email=lower(btrim(email)) AND email<>''))));
 END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS lead_email ON leads(psychologist_id,email)
  WHERE merged_into IS NULL AND NOT legacy_review;
CREATE UNIQUE INDEX IF NOT EXISTS lead_phone ON leads(psychologist_id,phone)
  WHERE merged_into IS NULL AND NOT legacy_review;
CREATE INDEX IF NOT EXISTS lead_legacy_review ON leads(psychologist_id,email)
  WHERE legacy_review;

-- Organizações e vínculos. O UUID antigo do consultório torna-se a chave da
-- organização. Não renomear o campo externo nem reescrever os registros clínicos.
CREATE TABLE IF NOT EXISTS organizations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 name text NOT NULL,
 active boolean NOT NULL DEFAULT true,
 plan text NOT NULL,
 portal_version integer NOT NULL DEFAULT 0,
 billing_blocked boolean NOT NULL DEFAULT false,
 billing_grace_until date
);
CREATE UNIQUE INDEX IF NOT EXISTS account_kind ON accounts(id,role);

CREATE TABLE IF NOT EXISTS memberships (
 organization_id uuid NOT NULL REFERENCES organizations(id),
 account_id uuid NOT NULL UNIQUE,
 account_kind text NOT NULL DEFAULT 'member' CHECK (account_kind='member'),
 role text NOT NULL CHECK (role IN ('owner','professional','manager','secretary')),
 active boolean NOT NULL DEFAULT true,
 PRIMARY KEY(organization_id,account_id),
 FOREIGN KEY(account_id,account_kind) REFERENCES accounts(id,role)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_owner ON memberships(organization_id) WHERE role='owner';

CREATE TABLE IF NOT EXISTS professional_profiles (
 organization_id uuid NOT NULL,
 account_id uuid NOT NULL,
 display_name text NOT NULL,
 activity text NOT NULL CHECK (btrim(activity)<>''),
 crp text UNIQUE,
 PRIMARY KEY(organization_id,account_id),
 FOREIGN KEY(organization_id,account_id) REFERENCES memberships(organization_id,account_id),
 CHECK (activity=lower(btrim(activity)) AND
   ((activity='psychology' AND crp IS NOT NULL AND crp ~ '^[0-9]{2}/[0-9]{1,8}$')
    OR (activity<>'psychology' AND crp IS NULL)))
);
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS organization_id uuid;
-- As revisões anteriores não tinham autor registrado. Nunca atribuir autoria por inferência.
ALTER TABLE lead_events ADD COLUMN IF NOT EXISTS reviewed_by uuid;
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='lead_events'::regclass AND conname='reviewer_in_office') THEN
   ALTER TABLE lead_events ADD CONSTRAINT reviewer_in_office FOREIGN KEY(psychologist_id,reviewed_by)
     REFERENCES memberships(organization_id,account_id);
 END IF;
END $$;

-- A conversão de papel é o marcador da importação. Reaplicar não recria
-- vínculos revogados, não redefine permissões nem relê os campos antigos.
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='accounts'::regclass AND conname='identity_role') THEN
   ALTER TABLE accounts DROP CONSTRAINT accounts_role_check, DROP CONSTRAINT accounts_check;
   INSERT INTO organizations(id,name,active,plan,portal_version,billing_blocked,billing_grace_until)
   SELECT psychologist_id,name,active,plan,portal_version,billing_blocked,billing_grace_until
   FROM accounts WHERE role='psychologist';
   -- A suspensão legada pertence ao consultório. Identidades têm bloqueio próprio.
   UPDATE accounts SET role='member',active=true WHERE role='psychologist';
   ALTER TABLE accounts ADD CONSTRAINT identity_role CHECK (role IN ('admin','member'));
   INSERT INTO memberships(organization_id,account_id,role)
   SELECT psychologist_id,id,'owner' FROM accounts WHERE role='member';
   INSERT INTO professional_profiles(organization_id,account_id,display_name,activity,crp)
   SELECT psychologist_id,id,name,'psychology',crp FROM accounts WHERE role='member';
   UPDATE sessions s SET organization_id=m.organization_id FROM memberships m WHERE m.account_id=s.account_id;
   ALTER TABLE sessions ADD CONSTRAINT staff_session FOREIGN KEY(organization_id,account_id)
     REFERENCES memberships(organization_id,account_id) ON DELETE CASCADE;
 END IF;
END $$;

-- Substituir somente as FKs que usavam a conta como consultório. As FKs
-- compostas descendentes (paciente, agenda, cobrança, fila) mantêm os IDs.
DO $$ DECLARE link record;
BEGIN
 FOR link IN
  SELECT conrelid::regclass AS relation,conname
  FROM pg_constraint WHERE contype='f' AND confrelid='accounts'::regclass
    AND conrelid IN ('leads'::regclass,'lead_events'::regclass,'patients'::regclass,
     'availability'::regclass,'appointments'::regclass,'google_oauth'::regclass,
     'google_identities'::regclass,'google_connections'::regclass,'platform_subscriptions'::regclass)
    AND confkey=ARRAY[(SELECT attnum FROM pg_attribute
                       WHERE attrelid='accounts'::regclass AND attname='psychologist_id')]
 LOOP
   EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I FOREIGN KEY(psychologist_id) REFERENCES organizations(id)',
                  link.relation,link.conname,link.conname);
 END LOOP;
 -- O histórico também pode ser criado ao atualizar uma base já migrada.
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='lead_events'::regclass AND conname='lead_events_psychologist_id_fkey') THEN
   ALTER TABLE lead_events ADD CONSTRAINT lead_events_psychologist_id_fkey
     FOREIGN KEY(psychologist_id) REFERENCES organizations(id);
 END IF;
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='simulated_payments'::regclass AND conname='payment_recipient') THEN
   ALTER TABLE simulated_payments ADD CONSTRAINT payment_recipient
     FOREIGN KEY(psychologist_id,patient_id,appointment_id) REFERENCES appointments(psychologist_id,patient_id,id);
 END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS scoped_session ON sessions(organization_id,token_hash);
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='google_oauth'::regclass AND conname='oauth_session') THEN
   ALTER TABLE google_oauth ADD CONSTRAINT oauth_session FOREIGN KEY(psychologist_id,session_hash)
    REFERENCES sessions(organization_id,token_hash) ON DELETE CASCADE;
 END IF;
END $$;

-- Interface para as colunas históricas psychologist_id. Nenhum dado é copiado.
CREATE OR REPLACE VIEW clinics AS
 SELECT id AS psychologist_id,name,active,plan,portal_version,billing_blocked,billing_grace_until
 FROM organizations;
CREATE OR REPLACE VIEW office_directory AS
 SELECT c.*,p.crp,p.activity,a.email FROM clinics c
 JOIN memberships m ON m.organization_id=c.psychologist_id AND m.role='owner'
 JOIN accounts a ON a.id=m.account_id
 JOIN professional_profiles p USING(organization_id,account_id);

-- Uma identidade de equipe tem um único contexto nesta etapa. O administrador
-- não pode ser membro. Não existe seleção implícita entre várias organizações.
CREATE OR REPLACE VIEW account_access AS
 SELECT a.id,a.name,a.role,a.session_version,m.organization_id,m.role AS membership_role,
   p.crp,p.activity,o.name AS organization_name,o.plan,o.billing_blocked,o.billing_grace_until
 FROM accounts a LEFT JOIN memberships m ON m.account_id=a.id
 LEFT JOIN organizations o ON o.id=m.organization_id
 LEFT JOIN professional_profiles p ON p.organization_id=m.organization_id AND p.account_id=m.account_id AND m.role IN ('owner','professional')
 WHERE a.active AND (a.role='admin' OR (a.role='member' AND m.active AND o.active
  AND (m.role IN ('secretary','manager') OR p.account_id IS NOT NULL)));

CREATE OR REPLACE FUNCTION invalidate_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.active<>NEW.active THEN
   NEW.session_version:=OLD.session_version+1;
   NEW.reset_hash:=NULL;
   NEW.reset_expires_at:=NULL;
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER identity_status BEFORE UPDATE OF active ON accounts
 FOR EACH ROW EXECUTE FUNCTION invalidate_identity();

CREATE OR REPLACE FUNCTION invalidate_membership() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
   IF (OLD.account_id,OLD.organization_id) IS DISTINCT FROM (NEW.account_id,NEW.organization_id) THEN
     RAISE EXCEPTION 'Vínculo não pode trocar de identidade ou organização';
   END IF;
   IF (OLD.active,OLD.role) IS NOT DISTINCT FROM (NEW.active,NEW.role) THEN RETURN NEW; END IF;
 END IF;
 UPDATE accounts SET session_version=session_version+1,reset_hash=NULL,reset_expires_at=NULL
 WHERE id=OLD.account_id;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER membership_status BEFORE UPDATE OR DELETE ON memberships
 FOR EACH ROW EXECUTE FUNCTION invalidate_membership();

CREATE OR REPLACE FUNCTION invalidate_organization() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.active<>NEW.active THEN
   NEW.portal_version:=OLD.portal_version+1;
   UPDATE accounts SET session_version=session_version+1,reset_hash=NULL,reset_expires_at=NULL
   WHERE id IN (SELECT account_id FROM memberships WHERE organization_id=OLD.id);
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER organization_status BEFORE UPDATE OF active ON organizations
 FOR EACH ROW EXECUTE FUNCTION invalidate_organization();

-- Equipe: um único vínculo por identidade. Nenhuma senha é criada no convite.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS email_verified_at timestamptz;
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1;
CREATE OR REPLACE FUNCTION guard_membership() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.role='owner' AND (TG_OP='DELETE' OR NEW.role IS DISTINCT FROM OLD.role OR NOT NEW.active) THEN
   RAISE EXCEPTION 'A titularidade é permanente nesta versão' USING ERRCODE='23514';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 IF (NEW.role,NEW.active) IS DISTINCT FROM (OLD.role,OLD.active) THEN
   NEW.revision:=OLD.revision+1;
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER guard_membership BEFORE UPDATE OR DELETE ON memberships
 FOR EACH ROW EXECUTE FUNCTION guard_membership();

CREATE TABLE IF NOT EXISTS team_invites (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL,
 issuer_id uuid NOT NULL,
 issuer_version integer NOT NULL,
 target_id uuid,
 target_revision integer,
 email text NOT NULL CHECK (email=lower(btrim(email))),
 name text NOT NULL,
 role text NOT NULL CHECK (role IN ('professional','manager','secretary')),
 activity text CHECK (activity IN ('psychology','other')),
 crp text CHECK (crp ~ '^[0-9]{2}/[0-9]{1,8}$'),
 token_hash text UNIQUE,
 expires_at timestamptz NOT NULL,
 revision integer NOT NULL DEFAULT 1,
 state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','accepted','cancelled')),
 UNIQUE(organization_id,id),
 FOREIGN KEY(organization_id,issuer_id) REFERENCES memberships(organization_id,account_id),
 FOREIGN KEY(organization_id,target_id) REFERENCES memberships(organization_id,account_id),
 CHECK ((target_id IS NULL)=(target_revision IS NULL)),
 CHECK (issuer_id IS DISTINCT FROM target_id),
 CHECK ((state='pending')=(token_hash IS NOT NULL)),
 CHECK ((role='professional')=(activity IS NOT NULL)),
 CHECK ((activity IS NOT DISTINCT FROM 'psychology')=(crp IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS pending_team_email ON team_invites(organization_id,email)
 WHERE state='pending';
CREATE TABLE IF NOT EXISTS team_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 organization_id uuid NOT NULL,
 actor_id uuid NOT NULL,
 target_id uuid,
 invite_id uuid,
 action text NOT NULL CHECK (action IN ('invited','resent','cancelled','accepted','revoked')),
 role text NOT NULL CHECK(role IN ('professional','manager','secretary')),
 occurred_at timestamptz NOT NULL,
 FOREIGN KEY(organization_id,actor_id) REFERENCES memberships(organization_id,account_id),
 FOREIGN KEY(organization_id,target_id) REFERENCES memberships(organization_id,account_id),
 FOREIGN KEY(organization_id,invite_id) REFERENCES team_invites(organization_id,id)
);
CREATE INDEX IF NOT EXISTS team_audit_recent ON team_audit(organization_id,id DESC);

-- Convites de equipe referenciam apenas organização e convite. Mantém as
-- restrições de destinatário dos tipos anteriores, inclusive recuperação.
ALTER TABLE mail_outbox ADD COLUMN IF NOT EXISTS team_invite_id uuid;
DO $$ DECLARE rule record;
BEGIN
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='mail_outbox'::regclass AND conname='mail_team') THEN
   FOR rule IN SELECT conname FROM pg_constraint WHERE conrelid='mail_outbox'::regclass AND contype='c'
     AND (conname='mail_outbox_kind_check' OR (pg_get_constraintdef(oid) LIKE '%account_reset%'
         AND pg_get_constraintdef(oid) LIKE '%patient_id IS NULL%'))
   LOOP EXECUTE format('ALTER TABLE mail_outbox DROP CONSTRAINT %I',rule.conname); END LOOP;
   ALTER TABLE mail_outbox
     ADD CONSTRAINT mail_team FOREIGN KEY(psychologist_id,team_invite_id) REFERENCES team_invites(organization_id,id),
     ADD CONSTRAINT mail_valid_kind CHECK(kind IN ('team_invite','account_reset','patient_invite','patient_reset','patient_charge','session_reminder')),
     ADD CONSTRAINT mail_team_kind CHECK ((kind='team_invite')=(team_invite_id IS NOT NULL)),
     ADD CONSTRAINT mail_patient_kind CHECK ((kind IN ('team_invite','account_reset'))=(patient_id IS NULL));
 END IF;
END $$;

-- Atribuição inicial do legado ao titular. O UUID profissional é o da identidade no vínculo.
DO $$ DECLARE relation text;
BEGIN
 FOREACH relation IN ARRAY ARRAY['patients','appointments','availability'] LOOP
   IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid=relation::regclass AND attname='professional_id' AND NOT attisdropped) THEN
    EXECUTE format('ALTER TABLE %I ADD COLUMN professional_id uuid',relation);
    EXECUTE format('UPDATE %I t SET professional_id=m.account_id FROM memberships m
      WHERE m.organization_id=t.psychologist_id AND m.role=''owner''',relation);
    EXECUTE format('ALTER TABLE %I ALTER COLUMN professional_id SET NOT NULL,
      ADD FOREIGN KEY(psychologist_id,professional_id) REFERENCES professional_profiles(organization_id,account_id)',relation);
   END IF;
 END LOOP;
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='appointments'::regclass AND conname='assigned_patient') THEN
   ALTER TABLE patients ADD UNIQUE(psychologist_id,id,professional_id);
   ALTER TABLE appointments ADD CONSTRAINT assigned_patient FOREIGN KEY(psychologist_id,patient_id,professional_id)
    REFERENCES patients(psychologist_id,id,professional_id);
 END IF;
END $$;
ALTER TABLE team_invites ADD COLUMN IF NOT EXISTS registration jsonb NOT NULL DEFAULT '{}'
 CHECK (jsonb_typeof(registration)='object');
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS team_registration jsonb NOT NULL DEFAULT '{}'
 CHECK (jsonb_typeof(team_registration)='object');

-- Links perdem validade quando o emissor perde acesso. Reenvio renova
-- explicitamente a autorização com a sessão do titular atual.
CREATE OR REPLACE VIEW eligible_team_invites AS
 SELECT i.* FROM team_invites i
 JOIN memberships m ON m.organization_id=i.organization_id AND m.account_id=i.issuer_id
 JOIN accounts a ON a.id=i.issuer_id
 JOIN organizations o ON o.id=i.organization_id
 WHERE i.state='pending' AND a.active AND m.active AND m.role='owner' AND o.active
 AND a.session_version=i.issuer_version
 AND (i.target_id IS NULL OR EXISTS (
   SELECT FROM memberships t JOIN accounts b ON b.id=t.account_id
    WHERE t.organization_id=i.organization_id AND t.account_id=i.target_id
    AND t.role<>'owner' AND NOT t.active AND t.revision=i.target_revision AND b.active AND b.email=i.email
 ));

-- Cadastro do titular. Solicitar um link não cria usuário nem reserva um e-mail.
CREATE TABLE IF NOT EXISTS mail_identity (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 fingerprint text NOT NULL
);
CREATE TABLE IF NOT EXISTS signup_key (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 fingerprint text NOT NULL
);
CREATE TABLE IF NOT EXISTS signup_requests (
 id uuid PRIMARY KEY,
 email text NOT NULL CHECK(email=lower(btrim(email))),
 token_hash text UNIQUE,
 requested_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL,
 verified_at timestamptz,
 CHECK(verified_at IS NULL OR token_hash IS NULL)
);
CREATE INDEX IF NOT EXISTS signup_limit ON signup_requests(email,requested_at);
CREATE UNIQUE INDEX IF NOT EXISTS signup_current ON signup_requests(email) WHERE token_hash IS NOT NULL;

ALTER TABLE mail_outbox ADD COLUMN IF NOT EXISTS signup_id uuid;
DO $$ DECLARE rule record;
BEGIN
 IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='mail_outbox'::regclass AND conname='signup_mail') THEN
  FOR rule IN SELECT conname FROM pg_constraint WHERE conrelid='mail_outbox'::regclass AND contype='c'
   AND pg_get_constraintdef(oid) LIKE '%account_reset%' AND pg_get_constraintdef(oid) LIKE '%psychologist_id IS NULL%'
  LOOP EXECUTE format('ALTER TABLE mail_outbox DROP CONSTRAINT %I',rule.conname); END LOOP;
  ALTER TABLE mail_outbox DROP CONSTRAINT mail_valid_kind, DROP CONSTRAINT mail_patient_kind,
    ADD CONSTRAINT signup_mail FOREIGN KEY(signup_id) REFERENCES signup_requests(id),
    ADD CONSTRAINT mail_valid_kind CHECK(kind IN ('signup','team_invite','account_reset','patient_invite','patient_reset','patient_charge','session_reminder')),
    ADD CONSTRAINT mail_signup_kind CHECK ((kind='signup')=(signup_id IS NOT NULL) AND (signup_id IS NULL OR signup_id=id)),
    ADD CONSTRAINT mail_organization_kind CHECK ((kind IN ('signup','account_reset'))=(psychologist_id IS NULL)),
    ADD CONSTRAINT mail_patient_kind CHECK ((kind IN ('signup','team_invite','account_reset'))=(patient_id IS NULL));
 END IF;
END $$;

CREATE TABLE IF NOT EXISTS signup_reviews (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 request_id uuid UNIQUE NOT NULL REFERENCES signup_requests(id),
 name text NOT NULL, organization text NOT NULL,
 activity text NOT NULL, crp text,
 document_tag text NOT NULL,
 reason text NOT NULL CHECK(reason IN ('identity','invite','registry','document')),
 decision text CHECK(decision IN ('closed','without_trial')),
 decided_by uuid REFERENCES accounts(id),
 decided_at timestamptz,
 CHECK((decision IS NULL)=(decided_by IS NULL) AND (decision IS NULL)=(decided_at IS NULL)),
 CHECK(decision IS DISTINCT FROM 'without_trial' OR reason='document')
);
-- Ausência de linha indica consultório legado. Zero dias requer revisão explícita.
CREATE TABLE IF NOT EXISTS organization_trials (
 organization_id uuid PRIMARY KEY REFERENCES organizations(id),
 account_id uuid NOT NULL,
 request_id uuid NOT NULL UNIQUE REFERENCES signup_requests(id),
 review_id uuid UNIQUE REFERENCES signup_reviews(id),
 document_tag text NOT NULL,
 started_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
 days integer NOT NULL CHECK(days BETWEEN 0 AND 365),
 notice_days integer[] NOT NULL,
 consent_version text NOT NULL,
 FOREIGN KEY (organization_id,account_id) REFERENCES memberships(organization_id,account_id),
 CHECK((review_id IS NOT NULL)=(days=0)),
 CHECK(ends_at=started_at+days*interval '24 hours')
);
CREATE UNIQUE INDEX IF NOT EXISTS one_free_trial ON organization_trials(document_tag) WHERE days>0;
CREATE TABLE IF NOT EXISTS trial_events (
 organization_id uuid NOT NULL REFERENCES organization_trials(organization_id),
 days_before integer NOT NULL CHECK(days_before>=0),
 due_at timestamptz NOT NULL,
 PRIMARY KEY(organization_id,days_before)
);
CREATE INDEX IF NOT EXISTS trial_due ON trial_events(due_at);

-- Fluxo A. Versões do preço para novas adesões e aceites não são editáveis.
CREATE TABLE IF NOT EXISTS platform_prices (
 version integer PRIMARY KEY CHECK(version>0),
 cents integer NOT NULL CHECK(cents>0),
 effective_at timestamptz NOT NULL,
 changed_by uuid NOT NULL REFERENCES accounts(id),
 reason text NOT NULL CHECK(length(reason) BETWEEN 3 AND 200),
 UNIQUE(version,cents)
);
CREATE TABLE IF NOT EXISTS platform_orders (
 reference text PRIMARY KEY,
 psychologist_id uuid NOT NULL REFERENCES organizations(id),
 owner_id uuid NOT NULL,
 environment text NOT NULL CHECK(environment IN ('production','sandbox')),
 method text NOT NULL CHECK(method IN ('PIX','BOLETO','CREDIT_CARD')),
 version integer NOT NULL,
 cents integer NOT NULL,
 due date NOT NULL,
 accepted_at timestamptz NOT NULL,
 terms text NOT NULL CHECK(terms='monthly-v1'),
 FOREIGN KEY(version,cents) REFERENCES platform_prices(version,cents),
 FOREIGN KEY(psychologist_id,owner_id) REFERENCES memberships(organization_id,account_id),
 UNIQUE(psychologist_id,reference)
);
ALTER TABLE platform_orders ADD COLUMN IF NOT EXISTS payer_name text;
ALTER TABLE platform_orders ADD COLUMN IF NOT EXISTS payer_type text CHECK(payer_type IN ('CPF','CNPJ'));
CREATE TABLE IF NOT EXISTS platform_checkouts (
 reference text PRIMARY KEY REFERENCES platform_orders(reference),
 checkout_id uuid UNIQUE,
 link text,
 expires_at timestamptz NOT NULL,
 state text NOT NULL CHECK(state IN ('WAITING','ACTIVE','PAID','CANCELED','EXPIRED','REVIEW')),
 first_payment text UNIQUE,
 CHECK(link IS NULL OR checkout_id IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS checkout_events (
 event_id text PRIMARY KEY, reference text NOT NULL REFERENCES platform_checkouts(reference),
 checkout_id uuid NOT NULL, kind text NOT NULL, received_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS platform_payment_owner ON platform_invoices(psychologist_id,subscription_id,payment_id);
CREATE TABLE IF NOT EXISTS platform_initial_invoices (
 reference text PRIMARY KEY REFERENCES platform_orders(reference),
 payment_id text NOT NULL UNIQUE REFERENCES platform_invoices(payment_id)
);
CREATE TABLE IF NOT EXISTS platform_conversions (
 psychologist_id uuid PRIMARY KEY,
 reference text,
 subscription_id text NOT NULL,
 payment_id text NOT NULL UNIQUE,
 cents integer NOT NULL CHECK(cents>0),
 recorded_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(psychologist_id,reference) REFERENCES platform_orders(psychologist_id,reference),
 FOREIGN KEY(psychologist_id,subscription_id,payment_id) REFERENCES platform_invoices(psychologist_id,subscription_id,payment_id)
);
CREATE OR REPLACE FUNCTION preserve_platform_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'Histórico de contratação imutável' USING ERRCODE='23514';
END $$;
CREATE OR REPLACE TRIGGER preserve_price BEFORE UPDATE OR DELETE ON platform_prices FOR EACH ROW EXECUTE FUNCTION preserve_platform_history();
CREATE OR REPLACE TRIGGER preserve_order BEFORE UPDATE OR DELETE ON platform_orders FOR EACH ROW EXECUTE FUNCTION preserve_platform_history();
CREATE OR REPLACE TRIGGER preserve_conversion BEFORE UPDATE OR DELETE ON platform_conversions FOR EACH ROW EXECUTE FUNCTION preserve_platform_history();

-- Importar uma vez apenas conversões anteriores ao novo fluxo. A rota antiga
-- não permitia contratar em avaliação. Não inferir adesão de uma linha avulsa.
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='platform_orders'::regclass AND conname='order_after_legacy') THEN
   INSERT INTO platform_conversions(psychologist_id,subscription_id,payment_id,cents)
   SELECT DISTINCT ON(s.psychologist_id) s.psychologist_id,s.subscription_id,i.payment_id,i.cents
   FROM platform_subscriptions s JOIN platform_invoices i USING(psychologist_id,subscription_id)
   JOIN organization_trials t ON t.organization_id=s.psychologist_id
   WHERE s.phase='linked' AND s.status='ACTIVE' AND i.status IN ('RECEIVED','CONFIRMED','RECEIVED_IN_CASH')
    AND i.cents=s.cents AND i.due=s.first_due AND s.synced_at>=t.ends_at
   ORDER BY s.psychologist_id,i.payment_id;
   ALTER TABLE platform_orders ADD CONSTRAINT order_after_legacy CHECK(length(reference)>0);
 END IF;
END $$;

-- A referência identifica uma tentativa. A reserva exclusiva vale para a atual.
ALTER TABLE platform_subscriptions ADD COLUMN IF NOT EXISTS retired_at timestamptz,
 ADD COLUMN IF NOT EXISTS ticket uuid NOT NULL DEFAULT gen_random_uuid(),
 ADD COLUMN IF NOT EXISTS billing_zone text NOT NULL DEFAULT 'America/Sao_Paulo';
CREATE UNIQUE INDEX IF NOT EXISTS subscription_ticket ON platform_subscriptions(ticket);
CREATE UNIQUE INDEX IF NOT EXISTS one_current_subscription ON platform_subscriptions(psychologist_id) WHERE retired_at IS NULL;
DO $$ BEGIN
 IF EXISTS (SELECT FROM pg_constraint WHERE conrelid='platform_subscriptions'::regclass AND conname='platform_subscriptions_pkey') THEN
  ALTER TABLE platform_subscriptions DROP CONSTRAINT platform_subscriptions_pkey,
    ADD CONSTRAINT platform_attempt_key PRIMARY KEY(reference);
 END IF;
 IF EXISTS (SELECT FROM pg_constraint WHERE conrelid='platform_conversions'::regclass AND conname='platform_conversions_pkey') THEN
  ALTER TABLE platform_conversions DROP CONSTRAINT platform_conversions_pkey,
    ADD CONSTRAINT conversion_key PRIMARY KEY(psychologist_id,subscription_id);
 END IF;
END $$;
ALTER TABLE platform_checkouts ADD COLUMN IF NOT EXISTS verified boolean NOT NULL DEFAULT false;
UPDATE platform_checkouts SET verified=true WHERE link IS NOT NULL AND NOT verified;

CREATE TABLE IF NOT EXISTS platform_stops(
 reference text PRIMARY KEY REFERENCES platform_subscriptions(reference),
 kind text NOT NULL CHECK(kind IN ('checkout','subscription')),
 state text NOT NULL CHECK(state IN ('requested','review','stopped')),
 cutoff date NOT NULL,
 requested_at timestamptz NOT NULL,
 requested_by uuid NOT NULL REFERENCES accounts(id),
 verified_at timestamptz
);
CREATE TABLE IF NOT EXISTS platform_audit(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 reference text NOT NULL REFERENCES platform_subscriptions(reference),
 actor uuid REFERENCES accounts(id), action text NOT NULL,
 note text, payment_id text, recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS platform_audit_reference ON platform_audit(reference,id);
CREATE OR REPLACE TRIGGER preserve_audit BEFORE UPDATE OR DELETE ON platform_audit FOR EACH ROW EXECUTE FUNCTION preserve_platform_history();

-- Uma ocorrência por competência da assinatura mensal. A data de pagamento do
-- cliente prevalece sobre o crédito bancário e sobre notificações de atraso.
CREATE OR REPLACE FUNCTION late_cycles(owner_id uuid, before_day date, window_size integer)
RETURNS integer LANGUAGE sql STABLE AS $$
 SELECT count(*) FILTER (WHERE late)::integer FROM (
   SELECT date_trunc('month',due::timestamp) AS cycle,
     bool_or(status='OVERDUE' OR (status IN ('RECEIVED','RECEIVED_IN_CASH','CONFIRMED')
       AND coalesce(paid_on>due,seen_overdue))) AS late
   FROM platform_invoices
   WHERE psychologist_id=owner_id AND due<before_day AND status<>'DELETED' AND financial_verified
   AND NOT EXISTS(SELECT FROM platform_subscriptions sub JOIN platform_stops x USING(reference)
      WHERE sub.subscription_id=platform_invoices.subscription_id AND x.kind='subscription' AND platform_invoices.due>x.cutoff)
   GROUP BY cycle ORDER BY cycle DESC LIMIT window_size
 ) history
$$;

-- Cada período começa no dia-âncora (limitado ao último dia do mês).
CREATE OR REPLACE FUNCTION monthly_anchor(anchor date, month_of date, months integer)
RETURNS date LANGUAGE sql IMMUTABLE AS $$
 SELECT least((date_trunc('month',month_of::timestamp)+make_interval(months=>months))::date+extract(day from anchor)::int-1,
   (date_trunc('month',month_of::timestamp)+make_interval(months=>months+1))::date-1)
$$;
-- Mudanças de preço são aditivas. Nem um cancelamento edita a versão publicada.
CREATE TABLE IF NOT EXISTS platform_schedules (
 version integer PRIMARY KEY REFERENCES platform_prices(version),
 starts date NOT NULL,
 notice integer NOT NULL CHECK(notice BETWEEN 1 AND 365),
 cadence integer NOT NULL CHECK(cadence BETWEEN 1 AND 365),
 created_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS platform_withdrawals (
 version integer PRIMARY KEY REFERENCES platform_schedules(version),
 actor uuid NOT NULL REFERENCES accounts(id),
 reason text NOT NULL CHECK(length(reason) BETWEEN 3 AND 200),
 recorded_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS platform_acceptances (
 reference text NOT NULL REFERENCES platform_orders(reference),
 version integer NOT NULL REFERENCES platform_schedules(version),
 old_cents integer NOT NULL CHECK(old_cents>0),
 cents integer NOT NULL,
 first_due date NOT NULL,
 actor uuid NOT NULL REFERENCES accounts(id),
 accepted_at timestamptz NOT NULL,
 terms text NOT NULL CHECK(terms='adjust-v1'),
 FOREIGN KEY(version,cents) REFERENCES platform_prices(version,cents),
 PRIMARY KEY(reference,version)
);
-- Uma reserva durável por aceite. Na retomada só se lê o provedor.
CREATE TABLE IF NOT EXISTS platform_rate_runs (
 reference text NOT NULL, version integer NOT NULL,
 first_due date NOT NULL,
 targets jsonb NOT NULL,
 protected jsonb NOT NULL, next_due date NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(reference,version),
 FOREIGN KEY(reference,version) REFERENCES platform_acceptances
);
CREATE TABLE IF NOT EXISTS platform_rates (
 reference text NOT NULL, version integer NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(reference,version),
 FOREIGN KEY(reference,version) REFERENCES platform_rate_runs
);
CREATE TABLE IF NOT EXISTS platform_rate_exceptions (
 reference text NOT NULL, version integer NOT NULL, payment_id text NOT NULL,
 due date NOT NULL,
 PRIMARY KEY(reference,version,payment_id),
 FOREIGN KEY(reference,version) REFERENCES platform_rates
);
CREATE TABLE IF NOT EXISTS platform_rate_log (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 reference text NOT NULL, version integer NOT NULL,
 state text NOT NULL CHECK(state IN ('waiting','reserved','processed','review','failed')),
 recorded_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(reference,version) REFERENCES platform_acceptances
);
CREATE INDEX IF NOT EXISTS rate_by_attempt ON platform_rate_log(reference,version,id DESC);
CREATE TABLE IF NOT EXISTS platform_notices (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 reference text NOT NULL REFERENCES platform_orders(reference),
 version integer NOT NULL REFERENCES platform_schedules(version),
 recipient uuid NOT NULL REFERENCES accounts(id),
 event text NOT NULL,
 old_cents integer NOT NULL,
 first_due date NOT NULL,
 delivered_at timestamptz NOT NULL,
 read_at timestamptz,
 UNIQUE(reference,version,recipient,event)
);
DO $$ DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['platform_schedules','platform_withdrawals','platform_acceptances','platform_rate_runs','platform_rates','platform_rate_exceptions','platform_rate_log'] LOOP
 EXECUTE format('CREATE OR REPLACE TRIGGER preserve_history BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION preserve_platform_history()',t);
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION contract_cents(ref text, day_of date, payment text DEFAULT NULL)
RETURNS integer LANGUAGE sql STABLE AS $$
 SELECT coalesce((
  SELECT CASE WHEN EXISTS(SELECT FROM platform_rate_exceptions e WHERE e.reference=ref AND e.version=r.version
   AND e.payment_id=payment AND e.due=day_of) THEN a.old_cents ELSE a.cents END
  FROM platform_rates r JOIN platform_rate_runs b USING(reference,version)
  JOIN platform_acceptances a USING(reference,version)
  WHERE r.reference=ref AND b.first_due<=day_of ORDER BY r.version DESC LIMIT 1
 ),(SELECT cents FROM platform_orders WHERE reference=ref))
$$;

-- Dia civil já iniciado e primeira mensalidade ficam fora da alteração.
CREATE OR REPLACE FUNCTION next_anchor(anchor date, after_day date)
RETURNS date LANGUAGE sql IMMUTABLE AS $$
 SELECT monthly_anchor(anchor,after_day,CASE WHEN monthly_anchor(anchor,after_day,0)>after_day THEN 0 ELSE 1 END)
$$;

-- Se a competência já estiver liquidada, oferecer a primeira âncora livre.
CREATE OR REPLACE FUNCTION eligible_anchor(sub text,anchor date,after_day date)
RETURNS date LANGUAGE sql STABLE AS $$
 WITH RECURSIVE dates(d) AS (
 SELECT next_anchor(anchor,after_day)
 UNION ALL SELECT next_anchor(anchor,d) FROM dates
 WHERE EXISTS(SELECT FROM platform_invoices i WHERE i.subscription_id=sub AND i.due=d
 AND i.status IN ('CONFIRMED','RECEIVED','RECEIVED_IN_CASH')))
 SELECT max(d) FROM dates
$$;
CREATE OR REPLACE FUNCTION price_offers(as_of date)
RETURNS TABLE(reference text,version integer,old_cents integer,cents integer,starts date,first_due date,
 notice integer,cadence integer,stage text,accepted_at timestamptz)
LANGUAGE sql STABLE AS $$
 SELECT s.reference,p.version,coalesce(a.old_cents,s.cents),p.cents,d.starts,
 coalesce(b.first_due,a.first_due,eligible_anchor(s.subscription_id,s.first_due,greatest(d.starts,as_of,s.first_due,coalesce((SELECT max(rr.first_due) FROM platform_rate_runs rr WHERE rr.reference=s.reference),s.first_due)))),
 d.notice,d.cadence,coalesce(l.state,'offered'),a.accepted_at
 FROM platform_subscriptions s
 JOIN platform_orders o ON o.reference=s.reference AND o.psychologist_id=s.psychologist_id AND o.environment=s.environment
 JOIN platform_schedules d ON d.version>o.version
 JOIN platform_prices p ON p.version=d.version
 LEFT JOIN platform_acceptances a ON a.reference=s.reference AND a.version=d.version
 LEFT JOIN platform_rate_runs b ON b.reference=s.reference AND b.version=d.version
 LEFT JOIN LATERAL(SELECT state FROM platform_rate_log h WHERE h.reference=s.reference AND h.version=d.version ORDER BY h.id DESC LIMIT 1) l ON true
 WHERE s.retired_at IS NULL AND s.status='ACTIVE' AND s.phase='linked'
 AND NOT EXISTS(SELECT FROM platform_stops x WHERE x.reference=s.reference)
 AND NOT EXISTS(SELECT FROM platform_withdrawals w WHERE w.version=d.version)
 AND (a.reference IS NOT NULL OR (p.cents<>s.cents
  AND NOT EXISTS(SELECT FROM platform_schedules n WHERE n.version>d.version AND n.starts-n.notice<=as_of
     AND NOT EXISTS(SELECT FROM platform_withdrawals w WHERE w.version=n.version))
  AND NOT EXISTS(SELECT FROM platform_acceptances h WHERE h.reference=s.reference AND NOT EXISTS(SELECT FROM platform_withdrawals w WHERE w.version=h.version) AND (h.version>d.version OR
    NOT EXISTS(SELECT FROM platform_rate_log g WHERE g.reference=h.reference AND g.version=h.version AND g.state='processed')))))
$$;

CREATE OR REPLACE VIEW platform_periods AS
 SELECT s.reference,s.psychologist_id,i.payment_id,i.due,monthly_anchor(s.first_due,i.due,1) AS until_day
 FROM platform_subscriptions s JOIN platform_invoices i USING(psychologist_id,subscription_id)
 LEFT JOIN platform_orders o ON o.reference=s.reference
 LEFT JOIN platform_conversions v ON v.psychologist_id=s.psychologist_id AND v.subscription_id=s.subscription_id
 WHERE i.financial_verified AND (i.status IN ('RECEIVED','CONFIRMED') OR (o.reference IS NULL AND i.status='RECEIVED_IN_CASH'))
 AND i.due>=s.first_due AND i.due=monthly_anchor(s.first_due,i.due,0)
 AND ((o.reference IS NULL AND i.cents=coalesce(v.cents,s.cents)) OR
  (v.reference=s.reference AND i.cents=contract_cents(s.reference,i.due,i.payment_id) AND (i.payment_id=v.payment_id OR i.due>s.first_due)));

CREATE OR REPLACE FUNCTION has_plan_access(org uuid, instant timestamptz) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT FROM platform_subscriptions s JOIN platform_periods p ON p.reference=s.reference
 LEFT JOIN platform_stops x ON x.reference=s.reference
 LEFT JOIN platform_conversions v ON v.psychologist_id=s.psychologist_id AND v.subscription_id=s.subscription_id
 WHERE s.psychologist_id=org AND s.phase='linked' AND s.retired_at IS NULL
 AND (x.kind='subscription' OR (s.status='ACTIVE' AND v.payment_id IS NOT NULL))
 AND p.due<=(instant AT TIME ZONE s.billing_zone)::date
 AND (p.until_day>(instant AT TIME ZONE s.billing_zone)::date OR
   (x.kind IS DISTINCT FROM 'subscription' AND (v.payment_id=p.payment_id OR p.until_day=monthly_anchor(s.first_due,(instant AT TIME ZONE s.billing_zone)::date,0)) AND EXISTS(
     SELECT FROM platform_invoices f WHERE f.subscription_id=s.subscription_id AND f.financial_verified
      AND f.due=monthly_anchor(s.first_due,(instant AT TIME ZONE s.billing_zone)::date,0)
      AND f.cents=coalesce(contract_cents(s.reference,f.due,f.payment_id),s.cents) AND f.due<=(instant AT TIME ZONE s.billing_zone)::date
      AND (f.status='OVERDUE' OR (f.status='PENDING' AND f.due=(instant AT TIME ZONE s.billing_zone)::date))
   ))))
$$;
CREATE OR REPLACE FUNCTION current_conversion(org uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT has_plan_access(org,now())
$$;
CREATE OR REPLACE FUNCTION trial_status(org uuid, instant timestamptz)
RETURNS jsonb LANGUAGE sql STABLE AS $$
 -- A confirmação encerra a avaliação definitivamente, mesmo em caso de estorno.
 SELECT jsonb_build_object('ends_at',least(t.ends_at,c.converted_at),'days',t.days,'state',
 CASE WHEN has_plan_access(org,instant)
 THEN 'converted' WHEN c.converted_at IS NOT NULL OR instant>=t.ends_at THEN 'expired' ELSE 'active' END)
 FROM organization_trials t
 LEFT JOIN (SELECT min(recorded_at) AS converted_at FROM platform_conversions WHERE psychologist_id=org) c ON true
 WHERE t.organization_id=org
$$;
CREATE OR REPLACE FUNCTION trial_expired(org uuid, instant timestamptz)
RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT coalesce(trial_status(org,instant)->>'state'='expired',
   (EXISTS(SELECT FROM platform_conversions WHERE psychologist_id=org)
    OR EXISTS(SELECT FROM platform_stops JOIN platform_subscriptions USING(reference) WHERE psychologist_id=org AND kind='subscription'))
   AND NOT has_plan_access(org,instant))
$$;

-- Agenda por profissional. A instalação anterior tinha exatamente um Google
-- por organização, pertencente ao titular. Mantém o cifrado e todas as chaves.
DO $$ DECLARE relation text;
BEGIN
 IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='availability'::regclass AND conname='availability_scope') THEN
  ALTER TABLE availability DROP CONSTRAINT availability_pkey,
    ADD CONSTRAINT availability_scope PRIMARY KEY(psychologist_id,professional_id),
    ALTER COLUMN fee_cents DROP NOT NULL;
  FOREACH relation IN ARRAY ARRAY['google_connections','google_identities','google_oauth','calendar_events'] LOOP
   EXECUTE format('ALTER TABLE %I ADD COLUMN professional_id uuid',relation);
   EXECUTE format('UPDATE %I t SET professional_id=m.account_id FROM memberships m
      WHERE t.psychologist_id=m.organization_id AND m.role=''owner''',relation);
   EXECUTE format('ALTER TABLE %I ALTER COLUMN professional_id SET NOT NULL,
      ADD FOREIGN KEY(psychologist_id,professional_id) REFERENCES professional_profiles(organization_id,account_id)',relation);
   IF relation<>'calendar_events' THEN
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I, ADD PRIMARY KEY(psychologist_id,professional_id)',relation,relation||'_pkey');
   END IF;
  END LOOP;
  ALTER TABLE google_identities ADD UNIQUE(psychologist_id,subject_hash);
  ALTER TABLE sessions ADD UNIQUE(organization_id,account_id,token_hash);
  ALTER TABLE google_oauth ADD FOREIGN KEY(psychologist_id,professional_id,session_hash)
    REFERENCES sessions(organization_id,account_id,token_hash) ON DELETE CASCADE;
  ALTER TABLE appointments ADD UNIQUE(psychologist_id,professional_id,id);
  ALTER TABLE calendar_events ADD FOREIGN KEY(psychologist_id,professional_id,appointment_id)
    REFERENCES appointments(psychologist_id,professional_id,id);
 END IF;
END $$;
CREATE INDEX IF NOT EXISTS professional_schedule ON appointments(psychologist_id,professional_id,starts_at);

-- Sem transferência implícita de paciente ou de histórico. Uma atribuição
-- inicial sem ID explícito conserva a semântica das instalações anteriores.
CREATE OR REPLACE FUNCTION assign_practitioner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.psychologist_id IS DISTINCT FROM NEW.psychologist_id THEN
   RAISE EXCEPTION 'Vínculo inválido para o consultório' USING ERRCODE='23503';
 END IF;
 IF TG_OP='UPDATE' AND OLD.professional_id IS DISTINCT FROM NEW.professional_id THEN
   RAISE EXCEPTION 'Atribuição permanente' USING ERRCODE='23514';
 END IF;
 IF NEW.professional_id IS NULL THEN
   SELECT account_id INTO STRICT NEW.professional_id FROM memberships WHERE organization_id=NEW.psychologist_id AND role='owner';
 END IF;
 PERFORM FROM memberships m JOIN accounts a ON a.id=m.account_id
 WHERE m.organization_id=NEW.psychologist_id AND m.account_id=NEW.professional_id
 AND m.role IN ('owner','professional') AND m.active AND a.active FOR SHARE OF m,a;
 IF NOT FOUND THEN RAISE EXCEPTION 'Profissional indisponível' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER assign_owner BEFORE INSERT OR UPDATE OF psychologist_id,professional_id ON patients
 FOR EACH ROW EXECUTE FUNCTION assign_practitioner();
CREATE OR REPLACE TRIGGER assign_owner BEFORE INSERT OR UPDATE OF psychologist_id,professional_id ON availability
 FOR EACH ROW EXECUTE FUNCTION assign_practitioner();
CREATE OR REPLACE TRIGGER assign_owner BEFORE INSERT OR UPDATE OF psychologist_id,professional_id ON appointments
 FOR EACH ROW EXECUTE FUNCTION assign_practitioner();
DO $$ DECLARE relation text;
BEGIN
 FOREACH relation IN ARRAY ARRAY['google_connections','google_identities','google_oauth','calendar_events'] LOOP
  EXECUTE format('CREATE OR REPLACE TRIGGER assign_practitioner BEFORE INSERT OR UPDATE OF psychologist_id,professional_id ON %I
   FOR EACH ROW EXECUTE FUNCTION assign_practitioner()',relation);
 END LOOP;
END $$;

-- A saída da equipe nunca transfere a autorização. Preservar o identificador
-- estável e o histórico para uma reconexão explícita da mesma pessoa.
CREATE OR REPLACE FUNCTION detach_professional() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor uuid; tenant uuid;
BEGIN
 IF TG_TABLE_NAME='memberships' THEN actor:=OLD.account_id; tenant:=OLD.organization_id; ELSE actor:=OLD.id; END IF;
 DELETE FROM google_oauth WHERE professional_id=actor AND (tenant IS NULL OR psychologist_id=tenant);
 DELETE FROM google_connections WHERE professional_id=actor AND (tenant IS NULL OR psychologist_id=tenant);
 -- Preservar o histórico e exigir nova autorização pessoal para limpar eventos.
 UPDATE calendar_events SET state='remove',meet_url=NULL,next_try=now(),attempts=0
 WHERE professional_id=actor AND (tenant IS NULL OR psychologist_id=tenant) AND state NOT IN ('remove','remove_failed')
 AND EXISTS(SELECT FROM appointments ap WHERE ap.psychologist_id=calendar_events.psychologist_id
   AND ap.id=calendar_events.appointment_id AND ap.status='scheduled'
   AND (ap.manual_meet_url IS NULL OR ap.manual_meet_url IS DISTINCT FROM calendar_events.meet_url));
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER detach_member AFTER UPDATE OF active,role ON memberships
 FOR EACH ROW WHEN (OLD.role='professional' AND OLD.active AND (NOT NEW.active OR NEW.role<>OLD.role))
 EXECUTE FUNCTION detach_professional();
CREATE OR REPLACE TRIGGER detach_account AFTER UPDATE OF active ON accounts
 FOR EACH ROW WHEN (OLD.active AND NOT NEW.active) EXECUTE FUNCTION detach_professional();

-- Regras locais por profissional. Manter os campos antigos para atualizações
-- compatíveis enquanto o perfil ainda usa o intervalo comum.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS calendar_zone text;
ALTER TABLE availability
 ALTER COLUMN days DROP NOT NULL, ALTER COLUMN starts_at DROP NOT NULL, ALTER COLUMN ends_at DROP NOT NULL,
 ADD COLUMN IF NOT EXISTS weekly jsonb,
 ADD COLUMN IF NOT EXISTS exceptions jsonb NOT NULL DEFAULT '[]',
 ADD COLUMN IF NOT EXISTS gap integer NOT NULL DEFAULT 0 CHECK(gap BETWEEN 0 AND 1440),
 ADD COLUMN IF NOT EXISTS rules_version integer NOT NULL DEFAULT 1;
UPDATE availability a SET weekly=(
 SELECT jsonb_object_agg(d::text,jsonb_build_array(jsonb_build_object(
 'start',to_char(a.starts_at,'HH24:MI'),'end',to_char(a.ends_at,'HH24:MI'))))
 FROM unnest(a.days) d) WHERE weekly IS NULL AND days IS NOT NULL;

-- Há lacuna se a hora civil não volta ao valor original. Em uma dobra,
-- dois deslocamentos distintos antes/depois da transição produzem a mesma
-- hora. Testar os deslocamentos reais também cobre mudanças de meia hora.
CREATE OR REPLACE FUNCTION unique_local(wall timestamp, zone_name text)
RETURNS boolean LANGUAGE sql STABLE STRICT AS $$
 WITH offsets AS (
   SELECT DISTINCT (sample AT TIME ZONE zone_name)-(sample AT TIME ZONE 'UTC') AS delta
   FROM (VALUES ((wall AT TIME ZONE zone_name)-interval '36 hours'),
                (wall AT TIME ZONE zone_name),
                ((wall AT TIME ZONE zone_name)+interval '36 hours')) AS times(sample)
 )
 SELECT count(*)=1 FROM offsets WHERE ((wall-delta) AT TIME ZONE 'UTC') AT TIME ZONE zone_name=wall
$$;

CREATE OR REPLACE FUNCTION slot_issue(a availability, wall timestamp, minutes integer, zone_name text)
RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE
 windows jsonb;
 finish timestamp:=wall+make_interval(mins=>minutes);
 until_time timestamp:=finish+make_interval(mins=>a.gap);
 instant timestamptz:=wall AT TIME ZONE zone_name;
BEGIN
 IF a.weekly IS NULL THEN RETURN 'Configure a disponibilidade antes de agendar.'; END IF;
 IF wall::date<>until_time::date THEN RETURN 'A sessão e o intervalo devem terminar no mesmo dia.'; END IF;
 SELECT x->'windows' INTO windows FROM jsonb_array_elements(a.exceptions) x
 WHERE wall::date BETWEEN (x->>'from')::date AND (x->>'to')::date;
 windows:=coalesce(windows,a.weekly->(extract(isodow FROM wall)::int::text),'[]');
 IF jsonb_array_length(windows)=0 THEN RETURN 'Não há atendimento neste dia.'; END IF;
 IF NOT EXISTS(SELECT FROM jsonb_array_elements(windows) w WHERE wall::time >= (w->>'start')::time
    AND until_time::time <= (w->>'end')::time)
 THEN RETURN 'A sessão e o intervalo precisam caber no mesmo período disponível.'; END IF;
 IF NOT unique_local(wall,zone_name) OR NOT unique_local(finish,zone_name)
    OR (a.gap>0 AND NOT unique_local(until_time,zone_name))
    OR (instant+make_interval(mins=>minutes+a.gap)) AT TIME ZONE zone_name<>until_time
 THEN RETURN 'Horário inexistente, ambíguo ou com mudança de fuso durante a sessão ou o intervalo.'; END IF;
 RETURN NULL;
END $$;

-- Preferências de apresentação independentes do cadastro e da identidade clínica.
CREATE TABLE IF NOT EXISTS office_preferences (
 organization_id uuid PRIMARY KEY REFERENCES organizations(id),
 title text NOT NULL CHECK (char_length(title)<=60),
 palette text NOT NULL CHECK (palette IN ('lilac','ocean','forest')),
 portal_brand boolean NOT NULL,
 logo bytea CHECK (octet_length(logo) BETWEEN 1 AND 262144),
 reminders boolean NOT NULL,
 minutes integer CHECK (minutes BETWEEN 1 AND 10080),
 revision integer NOT NULL DEFAULT 1 CHECK (revision>0)
);
CREATE TABLE IF NOT EXISTS patient_preferences (
 psychologist_id uuid NOT NULL,
 patient_id uuid NOT NULL,
 reminders boolean NOT NULL,
 PRIMARY KEY(psychologist_id,patient_id),
 FOREIGN KEY(psychologist_id,patient_id) REFERENCES patients(psychologist_id,id) ON DELETE CASCADE
);

-- A central lê os reajustes diretamente na tabela de origem. Não há cópia,
-- alteração de read_at nem publicação retroativa de e-mail na migração.
CREATE TABLE IF NOT EXISTS account_notices (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL REFERENCES organizations(id),
 recipient uuid NOT NULL REFERENCES accounts(id),
 reference text REFERENCES platform_subscriptions(reference),
 event text NOT NULL CHECK(event IN ('trial','confirmed','ended','soon','due','late','settled')),
 days_before integer,
 payment_id text REFERENCES platform_invoices(payment_id),
 due date,
 cents integer CHECK(cents>0),
 delivered_at timestamptz NOT NULL,
 read_at timestamptz,
 FOREIGN KEY(organization_id,days_before) REFERENCES trial_events(organization_id,days_before),
 CHECK ((event='trial')=(days_before IS NOT NULL) AND (event='trial')=(reference IS NULL)),
 CHECK ((event IN ('soon','due','late','settled'))=(payment_id IS NOT NULL)
   AND (payment_id IS NULL)=(due IS NULL) AND (payment_id IS NULL)=(cents IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS once_per_notice ON account_notices
 (organization_id,recipient,reference,event,days_before,due) NULLS NOT DISTINCT;
CREATE INDEX IF NOT EXISTS notice_inbox ON account_notices(organization_id,recipient,delivered_at DESC);
CREATE INDEX IF NOT EXISTS price_inbox ON platform_notices(recipient,delivered_at DESC);

CREATE OR REPLACE VIEW owner_inbox AS
 SELECT n.id,n.organization_id,n.recipient,n.reference,s.environment,n.event,
 n.days_before,t.ends_at,n.payment_id,n.due,n.cents,n.delivered_at,n.read_at,
 NULL::integer AS version,NULL::integer AS old_cents,NULL::date AS starts,false AS withdrawn
 FROM account_notices n LEFT JOIN platform_subscriptions s ON s.reference=n.reference AND s.psychologist_id=n.organization_id
 LEFT JOIN organization_trials t ON n.event='trial' AND t.organization_id=n.organization_id
 WHERE n.reference IS NULL OR s.reference IS NOT NULL
 UNION ALL
 SELECT n.id,s.psychologist_id,n.recipient,n.reference,s.environment,n.event,
 NULL,NULL,NULL,n.first_due,p.cents,n.delivered_at,n.read_at,
 n.version,n.old_cents,d.starts,w.version IS NOT NULL
 FROM platform_notices n JOIN platform_subscriptions s USING(reference)
 JOIN platform_prices p USING(version) JOIN platform_schedules d USING(version)
 LEFT JOIN platform_withdrawals w USING(version);

ALTER TABLE mail_outbox ADD COLUMN IF NOT EXISTS notice_epoch integer,
 ADD COLUMN IF NOT EXISTS published_at timestamptz;
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='mail_outbox'::regclass AND conname='mail_notice_epoch') THEN
 ALTER TABLE mail_outbox DROP CONSTRAINT mail_valid_kind, DROP CONSTRAINT mail_patient_kind,
 DROP CONSTRAINT mail_outbox_state_check,
 ADD CONSTRAINT mail_valid_kind CHECK(kind IN ('signup','team_invite','account_reset','patient_invite','patient_reset','patient_charge','session_reminder','account_notice')),
 ADD CONSTRAINT mail_patient_kind CHECK ((kind IN ('signup','team_invite','account_reset','account_notice'))=(patient_id IS NULL)),
 ADD CONSTRAINT mail_notice_epoch CHECK ((kind='account_notice')=(notice_epoch IS NOT NULL)),
 ADD CONSTRAINT mail_status CHECK (state IN ('pending','sent','discarded') OR (state='uncertain' AND kind='account_notice'));
 END IF;
END $$;

CREATE OR REPLACE FUNCTION enqueue_owner_notice() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE org uuid;
BEGIN
 IF TG_TABLE_NAME='platform_notices' THEN
  SELECT psychologist_id INTO STRICT org FROM platform_subscriptions WHERE reference=NEW.reference;
 ELSE
  org:=NEW.organization_id;
  IF NEW.reference IS NOT NULL AND NOT EXISTS(
    SELECT FROM platform_subscriptions s WHERE s.reference=NEW.reference AND s.psychologist_id=org
    AND (NEW.payment_id IS NULL OR EXISTS(SELECT FROM platform_invoices i WHERE i.subscription_id=s.subscription_id
       AND i.payment_id=NEW.payment_id AND i.psychologist_id=org AND i.due=NEW.due AND i.cents=NEW.cents))
  ) THEN RAISE EXCEPTION 'Aviso sem vínculo com a assinatura'; END IF;
 END IF;
 INSERT INTO mail_outbox(id,kind,psychologist_id,notice_epoch,created_at)
 SELECT NEW.id,'account_notice',org,a.session_version,NEW.delivered_at FROM accounts a WHERE a.id=NEW.recipient;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER publish_owner_notice AFTER INSERT ON account_notices
 FOR EACH ROW EXECUTE FUNCTION enqueue_owner_notice();
CREATE OR REPLACE TRIGGER publish_price_notice AFTER INSERT ON platform_notices
 FOR EACH ROW EXECUTE FUNCTION enqueue_owner_notice();

-- Conservar dívida ausente da última leitura sem usá-la para publicar avisos.
ALTER TABLE platform_invoices ADD COLUMN IF NOT EXISTS notice_verified boolean;
CREATE OR REPLACE VIEW notice_invoices AS
 SELECT s.reference,s.environment,s.psychologist_id,i.payment_id,i.cents,i.due,i.status,i.seen_overdue
 FROM platform_invoices i JOIN platform_subscriptions s USING(psychologist_id,subscription_id)
 LEFT JOIN platform_stops x USING(reference)
 WHERE s.phase='linked' AND NOT s.failed AND i.notice_verified AND i.financial_verified AND i.integrity_review IS NULL
 AND i.cents=coalesce(contract_cents(s.reference,i.due,i.payment_id),s.cents)
 AND ((x.kind='subscription' AND i.due<=x.cutoff) OR (x.reference IS NULL AND s.status='ACTIVE'));

-- Fluxo B. Identidade fixada por ambiente, inclusive após a revogação local.
CREATE TABLE IF NOT EXISTS receiver_platforms (
 environment text PRIMARY KEY CHECK(environment IN ('sandbox','production')),
 wallet text NOT NULL,
 key_check text NOT NULL,
 UNIQUE(environment,wallet)
);
CREATE TABLE IF NOT EXISTS receiver_accounts (
 organization_id uuid NOT NULL REFERENCES organizations(id),
 environment text NOT NULL REFERENCES receiver_platforms(environment),
 wallet text NOT NULL,
 holder_tag text NOT NULL,
 version integer NOT NULL CHECK(version>0),
 state text NOT NULL CHECK(state IN ('connected','revoked','review')),
 sealed bytea,
 checked_at timestamptz NOT NULL,
 PRIMARY KEY(organization_id,environment),
 UNIQUE(environment,wallet),
 UNIQUE(organization_id,environment,wallet),
 CHECK((state='revoked')=(sealed IS NULL))
);
CREATE TABLE IF NOT EXISTS receiver_log (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 organization_id uuid NOT NULL,
 environment text NOT NULL CHECK(environment IN ('sandbox','production')),
 actor uuid NOT NULL,
 recorded_at timestamptz NOT NULL,
 action text NOT NULL CHECK(action IN ('connect','verify','rotate','revoke')),
 outcome text NOT NULL CHECK(outcome IN ('accepted','refused')),
 version integer NOT NULL,
 credential_tag text UNIQUE,
 hook_tag text UNIQUE,
 FOREIGN KEY(organization_id,actor) REFERENCES memberships(organization_id,account_id)
);
CREATE OR REPLACE TRIGGER protect_receiver_log BEFORE UPDATE OR DELETE ON receiver_log
 FOR EACH ROW EXECUTE FUNCTION preserve_platform_history();
CREATE OR REPLACE TRIGGER protect_receiver_platforms BEFORE UPDATE OR DELETE ON receiver_platforms
 FOR EACH ROW EXECUTE FUNCTION preserve_platform_history();

-- Registros legados vieram exclusivamente do simulador. O mesmo índice único
-- de consulta protege todos os meios, inclusive reservas ainda em confirmação.
ALTER TABLE patient_charges ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'simulation';
DO $$ DECLARE rule record; BEGIN
 IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='patient_charges'::regclass AND conname='charge_origin') THEN
 FOR rule IN SELECT conname FROM pg_constraint WHERE conrelid='patient_charges'::regclass AND contype='c'
 AND (pg_get_constraintdef(oid) LIKE '%payment_id IS NULL%' OR conname='patient_charges_method_check')
 LOOP EXECUTE format('ALTER TABLE patient_charges DROP CONSTRAINT %I',rule.conname); END LOOP;
 ALTER TABLE patient_charges ADD CONSTRAINT charge_origin CHECK(
 (source='manual' AND payment_id IS NULL AND state IN ('open','paid') AND sent=0
    AND reference LIKE 'manual-b-%' AND method IN ('Pix','Boleto','Cartão','Dinheiro','Transferência'))
 OR (source='simulation' AND (state='confirming')=(payment_id IS NULL)
    AND method IN ('Pix','Boleto','Cartão')));
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS manual_receipts (
 organization_id uuid NOT NULL,
 patient_id uuid NOT NULL,
 charge_id uuid NOT NULL,
 state text NOT NULL CHECK(state IN ('open','paid')),
 actor uuid NOT NULL,
 recorded_at timestamptz NOT NULL,
 cents integer NOT NULL CHECK(cents>0),
 method text NOT NULL,
 due date NOT NULL,
 PRIMARY KEY(organization_id,charge_id,state),
 FOREIGN KEY(organization_id,actor) REFERENCES memberships(organization_id,account_id),
 FOREIGN KEY(organization_id,patient_id,charge_id) REFERENCES patient_charges(psychologist_id,patient_id,id)
);
CREATE OR REPLACE TRIGGER protect_receipts BEFORE UPDATE OR DELETE ON manual_receipts
 FOR EACH ROW EXECUTE FUNCTION preserve_platform_history();
ALTER TABLE patient_charges ADD COLUMN IF NOT EXISTS retired_at timestamptz;
CREATE OR REPLACE FUNCTION protect_charge_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.source<>NEW.source OR (OLD.source='asaas' AND
 to_jsonb(OLD)-'state'-'sent'-'retired_at'<>to_jsonb(NEW)-'state'-'sent'-'retired_at'
 OR OLD.source='asaas' AND OLD.retired_at IS DISTINCT FROM NEW.retired_at AND
 (OLD.retired_at IS NOT NULL OR NEW.state<>'cancelled' OR NOT EXISTS (
 SELECT FROM receiver_orders o WHERE o.charge_id=OLD.id AND o.organization_id=OLD.psychologist_id
 AND ((o.issuing_at IS NULL AND o.stop_at IS NOT NULL) OR o.remote_state='DELETED')))) OR (OLD.source='manual' AND (OLD.state<>'open' OR NEW.state<>'paid'
 OR to_jsonb(OLD)-'state'<>to_jsonb(NEW)-'state')) THEN
 RAISE EXCEPTION 'Origem ou dados da cobrança imutáveis';
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER keep_charge_source BEFORE UPDATE ON patient_charges
 FOR EACH ROW EXECUTE FUNCTION protect_charge_source();

-- IDs externos só existem
-- no contexto completo da conta recebedora.
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='patient_charges'::regclass AND conname='receiver_states') THEN
 ALTER TABLE patient_charges DROP CONSTRAINT charge_origin, DROP CONSTRAINT patient_charges_state_check;
 ALTER TABLE patient_charges ADD CONSTRAINT receiver_states CHECK
 (state IN ('confirming','open','paid','late') OR
 (source='asaas' AND state IN ('review','stopping','cancelled','refunded','dispute','confirmed'))),
 ADD CONSTRAINT charge_origin CHECK(
 (source='manual' AND payment_id IS NULL AND state IN ('open','paid') AND sent=0
    AND reference LIKE 'manual-b-%' AND method IN ('Pix','Boleto','Cartão','Dinheiro','Transferência'))
 OR (source='simulation' AND (state='confirming')=(payment_id IS NULL)
    AND method IN ('Pix','Boleto','Cartão'))
 OR (source='asaas' AND payment_id IS NULL AND reference LIKE 'psique-b-%'
    AND method IN ('Pix','Boleto','Cartão')));
 END IF;
END $$;

CREATE TABLE IF NOT EXISTS receiver_hooks (
 organization_id uuid NOT NULL, environment text NOT NULL, wallet text NOT NULL,
 route uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(), remote_id text,
 provisioned integer, actor uuid NOT NULL, reserved_at timestamptz NOT NULL,
 PRIMARY KEY(organization_id,environment,wallet),
 FOREIGN KEY(organization_id,environment,wallet) REFERENCES receiver_accounts(organization_id,environment,wallet),
 FOREIGN KEY(organization_id,actor) REFERENCES memberships(organization_id,account_id)
);
CREATE TABLE IF NOT EXISTS receiver_orders (
 organization_id uuid NOT NULL, environment text NOT NULL, wallet text NOT NULL,
 charge_id uuid PRIMARY KEY, patient_id uuid NOT NULL, actor uuid NOT NULL,
 version integer NOT NULL, reserved_at timestamptz NOT NULL,
 payer_tag text NOT NULL, customer_id text, payment_id text,
 starts_at timestamptz NOT NULL, mode text NOT NULL,
 issuing_at timestamptz, stop_at timestamptz, delete_at timestamptz,
 remote_state text, retry_at timestamptz NOT NULL,
 UNIQUE(environment,wallet,customer_id), UNIQUE(environment,wallet,payment_id),
 UNIQUE(organization_id,environment,wallet,charge_id),
 FOREIGN KEY(organization_id,environment,wallet) REFERENCES receiver_accounts(organization_id,environment,wallet),
 FOREIGN KEY(organization_id,patient_id,charge_id) REFERENCES patient_charges(psychologist_id,patient_id,id),
 FOREIGN KEY(organization_id,actor) REFERENCES memberships(organization_id,account_id),
 CHECK(issuing_at IS NULL OR customer_id IS NOT NULL),
 CHECK(payment_id IS NULL OR issuing_at IS NOT NULL),
 CHECK(delete_at IS NULL OR (payment_id IS NOT NULL AND stop_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS receiver_due ON receiver_orders(environment,retry_at);
CREATE TABLE IF NOT EXISTS receiver_events (
 organization_id uuid NOT NULL, environment text NOT NULL, wallet text NOT NULL,
 event_id text NOT NULL, charge_id uuid NOT NULL, kind text NOT NULL, received_at timestamptz NOT NULL,
 PRIMARY KEY(environment,wallet,event_id),
 FOREIGN KEY(organization_id,environment,wallet,charge_id) REFERENCES receiver_orders(organization_id,environment,wallet,charge_id)
);
CREATE TABLE IF NOT EXISTS receiver_history (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, charge_id uuid NOT NULL REFERENCES receiver_orders(charge_id),
 action text NOT NULL, state text NOT NULL, recorded_at timestamptz NOT NULL, actor uuid
);
CREATE OR REPLACE TRIGGER protect_receiver_history BEFORE UPDATE OR DELETE ON receiver_history
 FOR EACH ROW EXECUTE FUNCTION preserve_platform_history();
CREATE OR REPLACE TRIGGER protect_receiver_events BEFORE UPDATE OR DELETE ON receiver_events
 FOR EACH ROW EXECUTE FUNCTION preserve_platform_history();

-- Uma emissão anterior não comprova autorização para o contato atual.
ALTER TABLE patients ADD COLUMN IF NOT EXISTS contact_revision integer NOT NULL DEFAULT 1;
ALTER TABLE mail_outbox ADD COLUMN IF NOT EXISTS contact_revision integer;
CREATE OR REPLACE FUNCTION track_patient_contact() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 NEW.contact_revision:=OLD.contact_revision+CASE WHEN (NEW.name,NEW.email) IS DISTINCT FROM (OLD.name,OLD.email) THEN 1 ELSE 0 END;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER track_patient_contact BEFORE UPDATE ON patients
 FOR EACH ROW EXECUTE FUNCTION track_patient_contact();
CREATE TABLE IF NOT EXISTS receiver_sharing (
 charge_id uuid NOT NULL REFERENCES receiver_orders(charge_id),
 contact_revision integer NOT NULL,
 actor uuid NOT NULL, recorded_at timestamptz NOT NULL,
 consent text NOT NULL CHECK(consent='share-v1'),
 PRIMARY KEY(charge_id,contact_revision)
);
CREATE OR REPLACE TRIGGER preserve_receiver_sharing BEFORE UPDATE OR DELETE ON receiver_sharing
 FOR EACH ROW EXECUTE FUNCTION preserve_platform_history();
CREATE OR REPLACE FUNCTION invoice_shared(charge uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT FROM receiver_sharing s JOIN receiver_orders o ON o.charge_id=s.charge_id
 JOIN patients p ON p.psychologist_id=o.organization_id AND p.id=o.patient_id
 WHERE s.charge_id=charge AND p.contact_revision=s.contact_revision)
$$;

-- A baixa ou a retirada confirmada nunca exclui a linha histórica.
ALTER TABLE patient_charges DROP CONSTRAINT IF EXISTS patient_charges_psychologist_id_appointment_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS one_unretired_charge_per_visit
 ON patient_charges(psychologist_id,appointment_id) WHERE retired_at IS NULL;

-- Troca de modalidade ou responsável pode mudar as condições originais.
-- Alteração apenas de horário preserva a cobrança e seu vencimento.
CREATE OR REPLACE FUNCTION stop_changed_invoice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status='cancelled' OR (OLD.mode,OLD.professional_id)
 IS DISTINCT FROM (NEW.mode,NEW.professional_id) THEN
 UPDATE receiver_orders o SET stop_at=clock_timestamp(),retry_at='-infinity'
 FROM patient_charges c WHERE c.psychologist_id=NEW.psychologist_id AND c.appointment_id=NEW.id
 AND o.organization_id=c.psychologist_id AND o.charge_id=c.id AND o.stop_at IS NULL
 AND c.retired_at IS NULL AND c.state IN ('confirming','review','open','late');
 UPDATE patient_charges SET state='stopping' WHERE psychologist_id=NEW.psychologist_id
 AND appointment_id=NEW.id AND source='asaas' AND state IN ('confirming','review','open','late');
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER withdraw_receiver_link AFTER UPDATE ON appointments
 FOR EACH ROW EXECUTE FUNCTION stop_changed_invoice();

-- Identidade da ordem e decisões já tomadas sobrevivem a rotação e reconexão.
CREATE OR REPLACE FUNCTION protect_receiver_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (OLD.organization_id,OLD.environment,OLD.wallet,OLD.charge_id,OLD.patient_id,OLD.actor,
     OLD.version,OLD.reserved_at,OLD.payer_tag,OLD.starts_at,OLD.mode)
 IS DISTINCT FROM (NEW.organization_id,NEW.environment,NEW.wallet,NEW.charge_id,NEW.patient_id,
     NEW.actor,NEW.version,NEW.reserved_at,NEW.payer_tag,NEW.starts_at,NEW.mode)
 OR (OLD.customer_id IS NOT NULL AND OLD.customer_id IS DISTINCT FROM NEW.customer_id)
 OR (OLD.payment_id IS NOT NULL AND OLD.payment_id IS DISTINCT FROM NEW.payment_id)
 OR (OLD.issuing_at IS NOT NULL AND OLD.issuing_at IS DISTINCT FROM NEW.issuing_at)
 OR (OLD.stop_at IS NOT NULL AND OLD.stop_at IS DISTINCT FROM NEW.stop_at)
 OR (OLD.delete_at IS NOT NULL AND OLD.delete_at IS DISTINCT FROM NEW.delete_at)
 THEN RAISE EXCEPTION 'Reserva de cobrança imutável'; END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER preserve_receiver_order BEFORE UPDATE ON receiver_orders
 FOR EACH ROW EXECUTE FUNCTION protect_receiver_order();

-- O destino é fixado pela conexão de escrita, inclusive nos avisos enfileirados
-- por gatilho. Nenhuma mensagem legada sai da caixa local na troca de transporte.
ALTER TABLE mail_outbox
 ADD COLUMN IF NOT EXISTS delivery_route text NOT NULL DEFAULT 'local',
 ADD COLUMN IF NOT EXISTS channel text,
 ADD COLUMN IF NOT EXISTS payload_tag text,
 ADD COLUMN IF NOT EXISTS reserved_at timestamptz,
 ADD COLUMN IF NOT EXISTS provider_request text,
 ADD COLUMN IF NOT EXISTS deduplicated boolean NOT NULL DEFAULT false;
ALTER TABLE mail_outbox ALTER COLUMN delivery_route SET DEFAULT
 coalesce(nullif(current_setting('psique.mail_route',true),''),'local');
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='mail_outbox'::regclass AND conname='mail_dispatch') THEN
  ALTER TABLE mail_outbox DROP CONSTRAINT mail_status,
   ADD CONSTRAINT mail_dispatch CHECK (state IN ('pending','sent','accepted','discarded','uncertain','failed')
    AND (state<>'accepted' OR (published_at IS NOT NULL AND channel IS NOT NULL AND channel<>'local' AND payload_tag IS NOT NULL))
    AND (NOT deduplicated OR state='accepted'));
  UPDATE mail_outbox SET retry_at='infinity' WHERE state='uncertain';
 END IF;
END $$;
CREATE INDEX IF NOT EXISTS mail_retry ON mail_outbox(delivery_route,retry_at,created_at)
 WHERE state IN ('pending','uncertain');

-- Apenas a autorização da cópia, sem arquivo, senha, sessão ou conteúdo.
CREATE TABLE IF NOT EXISTS export_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 organization_id uuid NOT NULL REFERENCES organizations(id),
 actor_id uuid NOT NULL,
 actor_role text NOT NULL CHECK(actor_role IN ('patient','owner','professional')),
 scope text NOT NULL CHECK(scope IN ('self','patient','office','practice')),
 patient_id uuid,
 authorized_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK ((scope IN ('patient','self'))=(patient_id IS NOT NULL)),
 CHECK ((actor_role='patient' AND scope='self' AND actor_id=patient_id)
     OR (actor_role='owner' AND scope IN ('office','patient'))
     OR (actor_role='professional' AND scope IN ('practice','patient')))
);
CREATE OR REPLACE TRIGGER preserve_export_audit BEFORE UPDATE OR DELETE ON export_audit
 FOR EACH ROW EXECUTE FUNCTION preserve_platform_history();

ALTER TABLE patients
 ADD COLUMN IF NOT EXISTS registration jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(registration)='object'),
 ADD COLUMN IF NOT EXISTS profile_revision integer NOT NULL DEFAULT 1,
 ADD COLUMN IF NOT EXISTS source_lead_id uuid;

CREATE UNIQUE INDEX IF NOT EXISTS patient_source_lead ON patients(psychologist_id,source_lead_id)
 WHERE source_lead_id IS NOT NULL;
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='patients'::regclass AND conname='patient_contact') THEN
   ALTER TABLE patients ADD CONSTRAINT patient_contact FOREIGN KEY(psychologist_id,source_lead_id)
     REFERENCES leads(psychologist_id,id);
 END IF;
END $$;

CREATE OR REPLACE FUNCTION track_patient_profile() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.registration ? 'cpf' AND NEW.registration->>'cpf' IS DISTINCT FROM OLD.registration->>'cpf' THEN
   RAISE EXCEPTION 'CPF já informado' USING ERRCODE='23514',CONSTRAINT='patient_cpf_locked';
 END IF;
 IF (NEW.name,NEW.email,NEW.frequency,NEW.fee_cents,NEW.registration)
   IS DISTINCT FROM (OLD.name,OLD.email,OLD.frequency,OLD.fee_cents,OLD.registration) THEN
   NEW.profile_revision:=OLD.profile_revision+1;
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER track_patient_profile BEFORE UPDATE OF name,email,frequency,fee_cents,registration ON patients
 FOR EACH ROW EXECUTE FUNCTION track_patient_profile();
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS phone text, ADD COLUMN IF NOT EXISTS photo text, ADD COLUMN IF NOT EXISTS profile_revision integer NOT NULL DEFAULT 1, ADD COLUMN IF NOT EXISTS identity_revision integer NOT NULL DEFAULT 1, ADD COLUMN IF NOT EXISTS totp_sealed text, ADD COLUMN IF NOT EXISTS totp_counter bigint, ADD COLUMN IF NOT EXISTS totp_pending text, ADD COLUMN IF NOT EXISTS totp_pending_expires_at timestamptz;
ALTER TABLE professional_profiles ADD COLUMN IF NOT EXISTS specialties text NOT NULL DEFAULT '';
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS legal_name text, ADD COLUMN IF NOT EXISTS document_tag text, ADD COLUMN IF NOT EXISTS document_kind text CHECK(document_kind IN ('CPF','CNPJ')), ADD COLUMN IF NOT EXISTS contact_email text, ADD COLUMN IF NOT EXISTS contact_phone text, ADD COLUMN IF NOT EXISTS professional_address text, ADD COLUMN IF NOT EXISTS professional_cep text, ADD COLUMN IF NOT EXISTS profile_revision integer NOT NULL DEFAULT 1;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS id uuid NOT NULL DEFAULT gen_random_uuid(), ADD COLUMN IF NOT EXISTS created_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS public_session_id ON sessions(id);
ALTER TABLE sessions ALTER COLUMN created_at SET DEFAULT clock_timestamp();
CREATE TABLE IF NOT EXISTS account_recovery_codes (account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,code_hash text NOT NULL,PRIMARY KEY(account_id,code_hash));
CREATE TABLE IF NOT EXISTS account_email_changes (account_id uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,job_id uuid NOT NULL UNIQUE,email text NOT NULL CHECK(email=lower(btrim(email))),previous_email text NOT NULL,version integer NOT NULL,token_hash text NOT NULL UNIQUE,expires_at timestamptz NOT NULL);
DO $$ DECLARE rule record;
BEGIN
 IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='mail_outbox'::regclass AND conname='mail_account_identity') THEN
  FOR rule IN SELECT conname FROM pg_constraint WHERE conrelid='mail_outbox'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%account_reset%' AND pg_get_constraintdef(oid) LIKE '%account_id IS NOT NULL%'
  LOOP EXECUTE format('ALTER TABLE mail_outbox DROP CONSTRAINT %I',rule.conname); END LOOP;
  ALTER TABLE mail_outbox DROP CONSTRAINT mail_valid_kind,DROP CONSTRAINT mail_organization_kind,DROP CONSTRAINT mail_patient_kind,
   ADD CONSTRAINT mail_valid_kind CHECK(kind IN ('signup','team_invite','account_reset','patient_invite','patient_reset','patient_charge','session_reminder','account_notice','account_email_change')),
   ADD CONSTRAINT mail_organization_kind CHECK ((kind IN ('signup','account_reset','account_email_change'))=(psychologist_id IS NULL)),
   ADD CONSTRAINT mail_patient_kind CHECK ((kind IN ('signup','team_invite','account_reset','account_notice','account_email_change'))=(patient_id IS NULL)),
   ADD CONSTRAINT mail_account_identity CHECK((kind IN ('account_reset','account_email_change'))=(account_id IS NOT NULL));
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS account_security_events (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,account_id uuid NOT NULL REFERENCES accounts(id),action text NOT NULL CHECK(action IN ('profile','organization','email_requested','email_confirmed','password','revoke_session','totp_enabled','totp_disabled','password_reset')),occurred_at timestamptz NOT NULL DEFAULT clock_timestamp());

-- Revisão profissional é por vínculo, não suspensão do consultório.
CREATE OR REPLACE FUNCTION crp_key(value text) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT split_part(value,'/',1)||'/'||coalesce(nullif(ltrim(split_part(value,'/',2),'0'),''),'0')
$$;
CREATE INDEX IF NOT EXISTS professional_crp_key_lookup ON professional_profiles(crp_key(crp)) WHERE crp IS NOT NULL;
CREATE OR REPLACE FUNCTION prevent_registry_alias() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  IF OLD.activity='psychology' AND NEW.activity<>'psychology' THEN
   RAISE EXCEPTION 'Atividade regulamentada não pode ser alterada para contornar revisão' USING ERRCODE='23514';
  END IF;
  IF OLD.crp IS NOT DISTINCT FROM NEW.crp THEN RETURN NEW; END IF;
 END IF;
 IF NEW.crp IS NOT NULL THEN
  PERFORM pg_advisory_xact_lock(hashtextextended(crp_key(NEW.crp),2));
  IF EXISTS(SELECT FROM professional_profiles p WHERE p.account_id<>NEW.account_id AND p.crp IS NOT NULL AND crp_key(p.crp)=crp_key(NEW.crp)) THEN
   RAISE EXCEPTION 'CRP já cadastrado' USING ERRCODE='23505',CONSTRAINT='professional_profiles_crp_key';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER professional_registry_alias BEFORE INSERT OR UPDATE OF crp,activity ON professional_profiles FOR EACH ROW EXECUTE FUNCTION prevent_registry_alias();
CREATE TABLE IF NOT EXISTS professional_verifications (
 organization_id uuid NOT NULL,
 professional_id uuid NOT NULL,
 identity_revision integer NOT NULL CHECK(identity_revision>0),
 membership_revision integer NOT NULL CHECK(membership_revision>0),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 requested_at timestamptz NOT NULL,
 registry text NOT NULL DEFAULT 'pending' CHECK(registry IN ('pending','active','inactive','divergent')),
 identity text NOT NULL DEFAULT 'pending' CHECK(identity IN ('pending','confirmed','divergent')),
 source_state text NOT NULL DEFAULT 'unchecked' CHECK(source_state IN ('unchecked','available','unavailable')),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','decided')),
 reviewed_at timestamptz,
 reviewed_by uuid REFERENCES accounts(id),
 reason text CHECK(reason IN ('matched','inactive','registry_mismatch','identity_mismatch','identity_pending','source_unavailable','review_requested','risk_confirmed')),
 PRIMARY KEY(organization_id,professional_id),
 FOREIGN KEY(organization_id,professional_id) REFERENCES professional_profiles(organization_id,account_id),
 CHECK ((reviewed_at IS NULL)=(reviewed_by IS NULL)),
 CHECK ((reviewed_at IS NULL)=(reason IS NULL)),
 CHECK (state<>'decided' OR reviewed_at IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS professional_review_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 organization_id uuid NOT NULL,
 professional_id uuid NOT NULL,
 version integer NOT NULL CHECK(version>0),
 identity_revision integer NOT NULL CHECK(identity_revision>0),
 membership_revision integer NOT NULL CHECK(membership_revision>0),
 actor_id uuid NOT NULL REFERENCES accounts(id),
 action text NOT NULL CHECK(action IN ('submitted','reviewed')),
 registry text NOT NULL CHECK(registry IN ('pending','active','inactive','divergent')),
 identity text NOT NULL CHECK(identity IN ('pending','confirmed','divergent')),
 source_state text NOT NULL CHECK(source_state IN ('unchecked','available','unavailable')),
 reason text,
 occurred_at timestamptz NOT NULL,
 UNIQUE(organization_id,professional_id,version),
 FOREIGN KEY(organization_id,professional_id) REFERENCES professional_profiles(organization_id,account_id)
);
CREATE OR REPLACE FUNCTION professional_can_admit(org uuid, target uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT coalesce((SELECT a.active AND m.active AND m.role IN ('owner','professional') AND
  (p.activity<>'psychology' OR (a.email_verified_at IS NOT NULL AND v.identity_revision=a.identity_revision AND v.membership_revision=m.revision AND v.registry='active' AND v.identity='confirmed' AND p.crp IS NOT NULL AND NOT EXISTS(SELECT FROM professional_profiles x WHERE x.account_id<>p.account_id AND x.crp IS NOT NULL AND crp_key(x.crp)=crp_key(p.crp))))
 FROM professional_profiles p JOIN memberships m USING(organization_id,account_id)
 JOIN accounts a ON a.id=p.account_id LEFT JOIN professional_verifications v ON v.organization_id=p.organization_id AND v.professional_id=p.account_id
 WHERE p.organization_id=org AND p.account_id=target),false)
$$;
CREATE OR REPLACE VIEW verification_directory AS
 SELECT p.organization_id,p.account_id AS professional_id,p.display_name,p.activity,p.crp,a.name AS legal_name,
  (a.email_verified_at IS NOT NULL) AS email_confirmed,a.identity_revision,m.revision AS membership_revision,
  (m.active AND a.active AND m.role IN ('owner','professional')) AS active,
  coalesce(v.version,0) AS version,v.requested_at,v.reviewed_at,v.reviewed_by,
  CASE WHEN v.professional_id IS NULL THEN 'not_sent' WHEN v.identity_revision<>a.identity_revision OR v.membership_revision<>m.revision THEN 'review_required' ELSE v.state END AS state,
  CASE WHEN v.identity_revision=a.identity_revision AND v.membership_revision=m.revision THEN v.registry ELSE 'pending' END AS registry,
  CASE WHEN v.identity_revision=a.identity_revision AND v.membership_revision=m.revision THEN v.identity ELSE 'pending' END AS identity,
  CASE WHEN v.identity_revision=a.identity_revision AND v.membership_revision=m.revision THEN v.source_state ELSE 'unchecked' END AS source_state,
  CASE WHEN v.identity_revision=a.identity_revision AND v.membership_revision=m.revision THEN v.reason END AS reason,
  EXISTS(SELECT FROM professional_profiles x WHERE x.account_id<>p.account_id AND x.crp IS NOT NULL AND crp_key(x.crp)=crp_key(p.crp)) AS registry_conflict,
  professional_can_admit(p.organization_id,p.account_id) AS can_admit
 FROM professional_profiles p JOIN memberships m USING(organization_id,account_id) JOIN accounts a ON a.id=p.account_id
 LEFT JOIN professional_verifications v ON v.organization_id=p.organization_id AND v.professional_id=p.account_id;
CREATE TABLE IF NOT EXISTS professional_reports (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid NOT NULL,professional_id uuid NOT NULL,
 source text NOT NULL CHECK(source IN ('public','patient')),category text NOT NULL CHECK(category IN ('registry','identity','presentation','other')),
 detail text NOT NULL DEFAULT '' CHECK(length(detail)<=200),report_day date NOT NULL, fingerprint text NOT NULL,
 created_at timestamptz NOT NULL,handled_at timestamptz,handled_by uuid REFERENCES accounts(id),
 FOREIGN KEY(organization_id,professional_id) REFERENCES professional_profiles(organization_id,account_id),
 UNIQUE(organization_id,professional_id,report_day,fingerprint), CHECK((handled_at IS NULL)=(handled_by IS NULL))
);
CREATE INDEX IF NOT EXISTS professional_reports_pending ON professional_reports(created_at DESC) WHERE handled_at IS NULL;
-- A decisão corrente pode evoluir, mas o registro de revisão não é regravado.
CREATE OR REPLACE FUNCTION preserve_professional_review() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'Histórico de revisão imutável' USING ERRCODE='23514';
END $$;
CREATE OR REPLACE TRIGGER preserve_professional_review_event BEFORE UPDATE OR DELETE ON professional_review_events
 FOR EACH ROW EXECUTE FUNCTION preserve_professional_review();

-- Cadastro administrativo não recebe senha definida por operador. Legados
-- mantêm o estado anterior; só novos cadastros administrativos ficam pendentes.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS activation_pending boolean NOT NULL DEFAULT false;

-- Identidade do cliente A é protegida e reaproveitada só na mesma organização/ambiente.
CREATE TABLE IF NOT EXISTS platform_customer_owners (
 environment text NOT NULL CHECK(environment IN ('sandbox','production')),
 customer_id text NOT NULL,
 organization_id uuid NOT NULL REFERENCES organizations(id),
 PRIMARY KEY(environment,customer_id), UNIQUE(environment,customer_id,organization_id)
);
INSERT INTO platform_customer_owners(environment,customer_id,organization_id)
 SELECT environment,customer_id,psychologist_id FROM platform_subscriptions WHERE customer_id IS NOT NULL ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS platform_payer_key (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), fingerprint text NOT NULL CHECK(fingerprint ~ '^[0-9a-f]{64}$')
);
CREATE TABLE IF NOT EXISTS platform_payers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid NOT NULL REFERENCES organizations(id),
 environment text NOT NULL CHECK(environment IN ('sandbox','production')),payer_tag text NOT NULL CHECK(payer_tag ~ '^[0-9a-f]{64}$'),
 remote_reference text NOT NULL UNIQUE,customer_id text,state text NOT NULL DEFAULT 'creating' CHECK(state IN ('creating','linked','refused')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), linked_at timestamptz,
 UNIQUE(organization_id,environment,payer_tag),UNIQUE(id,organization_id,environment),UNIQUE(environment,customer_id),
 FOREIGN KEY(environment,customer_id,organization_id) REFERENCES platform_customer_owners(environment,customer_id,organization_id),
 CHECK((state='linked')=(customer_id IS NOT NULL) AND (customer_id IS NULL)=(linked_at IS NULL))
);
ALTER TABLE platform_orders ADD COLUMN IF NOT EXISTS payer_id uuid;
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='platform_orders'::regclass AND conname='payer_scope') THEN
  ALTER TABLE platform_orders ADD CONSTRAINT payer_scope FOREIGN KEY(payer_id,psychologist_id,environment) REFERENCES platform_payers(id,organization_id,environment);
 END IF;
 IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='platform_subscriptions'::regclass AND conname='customer_owner_scope') THEN
  ALTER TABLE platform_subscriptions ADD CONSTRAINT customer_owner_scope FOREIGN KEY(environment,customer_id,psychologist_id) REFERENCES platform_customer_owners(environment,customer_id,organization_id);
 END IF;
END $$;
ALTER TABLE platform_subscriptions DROP CONSTRAINT IF EXISTS platform_subscriptions_customer_id_key;
CREATE OR REPLACE FUNCTION pin_platform_customer_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  IF (OLD.psychologist_id,OLD.environment,OLD.reference) IS DISTINCT FROM (NEW.psychologist_id,NEW.environment,NEW.reference) OR (OLD.customer_id IS NOT NULL AND OLD.customer_id IS DISTINCT FROM NEW.customer_id) THEN
   RAISE EXCEPTION 'Identidade financeira imutável' USING ERRCODE='23514';
  END IF;
 END IF;
 IF NEW.customer_id IS NULL THEN RETURN NEW; END IF;
 IF EXISTS(SELECT FROM platform_orders o WHERE o.reference=NEW.reference AND o.payer_id IS NOT NULL AND NOT EXISTS(SELECT FROM platform_payers m WHERE m.id=o.payer_id AND m.organization_id=NEW.psychologist_id AND m.environment=NEW.environment AND m.customer_id=NEW.customer_id AND m.state='linked')) THEN
  RAISE EXCEPTION 'Cliente da assinatura divergente' USING ERRCODE='23514';
 END IF;
 INSERT INTO platform_customer_owners(environment,customer_id,organization_id) VALUES(NEW.environment,NEW.customer_id,NEW.psychologist_id) ON CONFLICT DO NOTHING;
 IF NOT EXISTS(SELECT FROM platform_customer_owners x WHERE x.environment=NEW.environment AND x.customer_id=NEW.customer_id AND x.organization_id=NEW.psychologist_id) THEN
  RAISE EXCEPTION 'Cliente vinculado a outra organização' USING ERRCODE='23503';
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER platform_customer_owner BEFORE INSERT OR UPDATE OF customer_id,psychologist_id,environment,reference ON platform_subscriptions FOR EACH ROW EXECUTE FUNCTION pin_platform_customer_owner();
CREATE OR REPLACE FUNCTION preserve_platform_payer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Histórico de pagador imutável' USING ERRCODE='23514'; END IF;
 IF (OLD.id,OLD.organization_id,OLD.environment,OLD.payer_tag,OLD.remote_reference,OLD.created_at) IS DISTINCT FROM (NEW.id,NEW.organization_id,NEW.environment,NEW.payer_tag,NEW.remote_reference,NEW.created_at) OR (OLD.state='linked' AND (OLD.customer_id,OLD.state,OLD.linked_at) IS DISTINCT FROM (NEW.customer_id,NEW.state,NEW.linked_at)) THEN
  RAISE EXCEPTION 'Histórico de pagador imutável' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER platform_payer_immutable BEFORE UPDATE OR DELETE ON platform_payers FOR EACH ROW EXECUTE FUNCTION preserve_platform_payer();
CREATE OR REPLACE TRIGGER platform_customer_owner_immutable BEFORE UPDATE OR DELETE ON platform_customer_owners FOR EACH ROW EXECUTE FUNCTION preserve_platform_history();
CREATE OR REPLACE TRIGGER platform_payer_key_immutable BEFORE UPDATE OR DELETE ON platform_payer_key FOR EACH ROW EXECUTE FUNCTION preserve_platform_history();
-- Não reescrever a modalidade contratada quando o boleto foi liquidado por Pix.
ALTER TABLE platform_invoices ADD COLUMN IF NOT EXISTS settlement_method text CHECK(settlement_method IN ('PIX','BOLETO','CREDIT_CARD'));

-- Cliente Asaas B pertence à mesma conta recebedora, não à consulta.
CREATE TABLE IF NOT EXISTS receiver_customers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, environment text NOT NULL, wallet text NOT NULL,
 identity_tag text, reference text NOT NULL, customer_id text, creator_charge_id uuid NOT NULL UNIQUE, created_at timestamptz NOT NULL,
 post_reserved_at timestamptz, poster_charge_id uuid,
 UNIQUE(organization_id,environment,wallet,id), UNIQUE(organization_id,environment,wallet,id,customer_id),
 UNIQUE(organization_id,environment,wallet,identity_tag), UNIQUE(environment,wallet,customer_id), UNIQUE(environment,wallet,reference),
 FOREIGN KEY(organization_id,environment,wallet) REFERENCES receiver_accounts(organization_id,environment,wallet),
 FOREIGN KEY(organization_id,environment,wallet,creator_charge_id) REFERENCES receiver_orders(organization_id,environment,wallet,charge_id) DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(organization_id,environment,wallet,poster_charge_id) REFERENCES receiver_orders(organization_id,environment,wallet,charge_id) DEFERRABLE INITIALLY DEFERRED,
 CHECK((post_reserved_at IS NULL)=(poster_charge_id IS NULL))
);
ALTER TABLE receiver_orders ADD COLUMN IF NOT EXISTS customer_binding_id uuid, ADD COLUMN IF NOT EXISTS settlement_method text CHECK(settlement_method IN ('Pix','Cartão','Boleto'));
INSERT INTO receiver_customers(organization_id,environment,wallet,reference,customer_id,creator_charge_id,created_at,post_reserved_at,poster_charge_id)
 SELECT o.organization_id,o.environment,o.wallet,c.reference||'-payer',o.customer_id,o.charge_id,o.reserved_at,o.reserved_at,o.charge_id
 FROM receiver_orders o JOIN patient_charges c ON c.id=o.charge_id AND c.psychologist_id=o.organization_id
 WHERE o.customer_binding_id IS NULL ON CONFLICT(creator_charge_id) DO NOTHING;
UPDATE receiver_orders o SET customer_binding_id=r.id FROM receiver_customers r WHERE o.customer_binding_id IS NULL AND r.creator_charge_id=o.charge_id;
ALTER TABLE receiver_orders ALTER COLUMN customer_binding_id SET NOT NULL;
DO $$ DECLARE rule record; BEGIN
 IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='receiver_orders'::regclass AND conname='receiver_customer_binding') THEN
  FOR rule IN SELECT conname FROM pg_constraint WHERE conrelid='receiver_orders'::regclass AND contype='u' AND pg_get_constraintdef(oid)='UNIQUE (environment, wallet, customer_id)'
  LOOP EXECUTE format('ALTER TABLE receiver_orders DROP CONSTRAINT %I',rule.conname); END LOOP;
  ALTER TABLE receiver_orders ADD CONSTRAINT receiver_customer_binding FOREIGN KEY(organization_id,environment,wallet,customer_binding_id) REFERENCES receiver_customers(organization_id,environment,wallet,id),
   ADD CONSTRAINT receiver_customer_remote FOREIGN KEY(organization_id,environment,wallet,customer_binding_id,customer_id) REFERENCES receiver_customers(organization_id,environment,wallet,id,customer_id);
 END IF;
END $$;
CREATE OR REPLACE FUNCTION protect_customer_binding() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF (to_jsonb(OLD)-'customer_id'-'post_reserved_at'-'poster_charge_id') IS DISTINCT FROM (to_jsonb(NEW)-'customer_id'-'post_reserved_at'-'poster_charge_id') OR (OLD.customer_id IS NOT NULL AND OLD.customer_id IS DISTINCT FROM NEW.customer_id)
 OR (OLD.post_reserved_at IS NOT NULL AND (OLD.post_reserved_at,OLD.poster_charge_id) IS DISTINCT FROM (NEW.post_reserved_at,NEW.poster_charge_id))
 THEN RAISE EXCEPTION 'Vínculo de cliente imutável'; END IF; RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER receiver_customer_immutable BEFORE UPDATE ON receiver_customers FOR EACH ROW EXECUTE FUNCTION protect_customer_binding();
CREATE OR REPLACE FUNCTION protect_order_customer_binding() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF OLD.customer_binding_id IS DISTINCT FROM NEW.customer_binding_id OR (OLD.settlement_method IS NOT NULL AND OLD.settlement_method IS DISTINCT FROM NEW.settlement_method)
 THEN RAISE EXCEPTION 'Identidade ou método liquidado imutável'; END IF; RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER receiver_binding_immutable BEFORE UPDATE ON receiver_orders FOR EACH ROW EXECUTE FUNCTION protect_order_customer_binding();

-- Auditoria A: quarentena de observações financeiras sem apagar a cobrança original.
-- A primeira migração preserva situações legítimas; divergências legadas não
-- constituem prova de nova dívida, nova baixa ou permissão de pagar.
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='platform_invoices'::regclass AND conname='platform_invoice_review_reason') THEN
  UPDATE platform_invoices i SET financial_verified=false,integrity_review='competence',observed_status=i.status,invoice_url=NULL,notice_verified=false
   FROM platform_subscriptions s WHERE i.subscription_id=s.subscription_id AND (i.due<s.first_due OR i.due<>monthly_anchor(s.first_due,i.due,0));
  UPDATE platform_invoices i SET financial_verified=false,integrity_review='amount',observed_status=i.status,invoice_url=NULL,notice_verified=false
   FROM platform_subscriptions s JOIN platform_orders o USING(reference)
   WHERE i.subscription_id=s.subscription_id AND i.integrity_review IS NULL AND i.status IN ('PENDING','OVERDUE','RECEIVED','CONFIRMED','RECEIVED_IN_CASH')
   AND i.cents<>contract_cents(s.reference,i.due,i.payment_id);
  -- Legados sem aceite versionado podem ter parcelas históricas de valor
  -- diferente. Preservar baixas/dívidas já registradas, bloquear link e
  -- deixar a divergência para conferência, sem inferir preço anterior.
  UPDATE platform_invoices i SET financial_verified=financial_verified AND i.status<>'PENDING',
    integrity_review='amount',observed_status=i.status,invoice_url=NULL,notice_verified=false
   FROM platform_subscriptions s WHERE i.subscription_id=s.subscription_id AND i.integrity_review IS NULL
   AND NOT EXISTS(SELECT FROM platform_orders o WHERE o.reference=s.reference)
   AND i.status IN ('PENDING','OVERDUE','RECEIVED','CONFIRMED','RECEIVED_IN_CASH') AND i.cents<>s.cents;
  WITH duplicates AS (
   SELECT subscription_id,due,count(*) FILTER(WHERE status IN ('RECEIVED','CONFIRMED','RECEIVED_IN_CASH') AND financial_verified) AS known_paid
   FROM platform_invoices WHERE status NOT IN ('REFUNDED','DELETED') GROUP BY subscription_id,due HAVING count(*)>1
  )
  UPDATE platform_invoices i SET integrity_review='duplicate',observed_status=i.status,invoice_url=NULL,notice_verified=false,
    financial_verified=(i.financial_verified AND d.known_paid=1 AND i.status IN ('RECEIVED','CONFIRMED','RECEIVED_IN_CASH'))
  FROM duplicates d WHERE i.subscription_id=d.subscription_id AND i.due=d.due AND i.status NOT IN ('REFUNDED','DELETED') AND i.integrity_review IS NULL;
  UPDATE platform_subscriptions s SET failed=true,retry_at=clock_timestamp() WHERE EXISTS(SELECT FROM platform_invoices i WHERE i.subscription_id=s.subscription_id AND i.integrity_review IS NOT NULL);
  -- Não deixar dívida espúria previamente importada sustentar uma restrição.
  UPDATE organizations o SET billing_blocked=d.deadline IS NOT NULL,billing_grace_until=d.deadline
   FROM (SELECT x.psychologist_id,min(i.due+i.grace_days) FILTER(WHERE i.financial_verified AND i.status='OVERDUE'
      AND NOT EXISTS(SELECT FROM platform_subscriptions sub JOIN platform_stops st USING(reference) WHERE sub.subscription_id=i.subscription_id AND st.kind='subscription' AND i.due>st.cutoff)) AS deadline
    FROM (SELECT DISTINCT psychologist_id FROM platform_invoices WHERE integrity_review IS NOT NULL) x
    LEFT JOIN platform_invoices i USING(psychologist_id) GROUP BY x.psychologist_id) d WHERE o.id=d.psychologist_id;
  ALTER TABLE platform_invoices ADD CONSTRAINT platform_invoice_review_reason
    CHECK(integrity_review IN ('competence','amount','duplicate','state_conflict','unknown_status','missing')),
   ADD CONSTRAINT platform_invoice_observed_status CHECK(observed_status IS NULL OR observed_status ~ '^[A-Z_]{1,60}$'),
   ADD CONSTRAINT platform_invoice_review_safety CHECK(
    (financial_verified OR integrity_review IS NOT NULL)
    AND (integrity_review IS NULL OR (invoice_url IS NULL AND notice_verified IS NOT TRUE))
    AND (observed_status IS NULL OR integrity_review IS NOT NULL));
 END IF;
END $$;

-- No máximo uma obrigação financeira aceita por competência/assinatura.
-- Instrumentos recusados ou em revisão não são tratados como novas dívidas.
CREATE UNIQUE INDEX IF NOT EXISTS platform_verified_competence
 ON platform_invoices(subscription_id,due) WHERE financial_verified AND status NOT IN ('REFUNDED','DELETED');

-- B: uma negativa de validação com referência comprovadamente inexistente
-- encerra a autorização antiga, não altera a referência nem autoriza novo POST.
ALTER TABLE receiver_customers ADD COLUMN IF NOT EXISTS refused_at timestamptz;
ALTER TABLE receiver_orders ADD COLUMN IF NOT EXISTS payment_refused_at timestamptz;
-- Valor devolvido comprovado é separado do preço bruto da consulta. A
-- observação anterior não é apagada por uma resposta incompleta posterior.
ALTER TABLE receiver_orders ADD COLUMN IF NOT EXISTS refunded_cents integer NOT NULL DEFAULT 0 CHECK(refunded_cents>=0);
ALTER TABLE receiver_history ADD COLUMN IF NOT EXISTS refunded_cents integer CHECK(refunded_cents>=0);
ALTER TABLE receiver_orders ADD COLUMN IF NOT EXISTS refund_pending boolean NOT NULL DEFAULT false;
ALTER TABLE receiver_history ADD COLUMN IF NOT EXISTS refund_pending boolean;
DO $$ DECLARE rule record; BEGIN
 FOR rule IN SELECT conname FROM pg_constraint WHERE conrelid='receiver_customers'::regclass AND contype='u'
  AND pg_get_constraintdef(oid)='UNIQUE (organization_id, environment, wallet, identity_tag)'
 LOOP EXECUTE format('ALTER TABLE receiver_customers DROP CONSTRAINT %I',rule.conname); END LOOP;
 IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='receiver_customers'::regclass AND conname='receiver_customer_refusal_proof') THEN
  ALTER TABLE receiver_customers ADD CONSTRAINT receiver_customer_refusal_proof
   CHECK(refused_at IS NULL OR (post_reserved_at IS NOT NULL AND customer_id IS NULL));
 END IF;
 IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='receiver_orders'::regclass AND conname='receiver_payment_refusal_proof') THEN
  ALTER TABLE receiver_orders ADD CONSTRAINT receiver_payment_refusal_proof
   CHECK(payment_refused_at IS NULL OR (issuing_at IS NOT NULL AND stop_at IS NOT NULL));
 END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS receiver_live_customer_identity
 ON receiver_customers(organization_id,environment,wallet,identity_tag) WHERE refused_at IS NULL;
CREATE OR REPLACE FUNCTION protect_customer_binding() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF (to_jsonb(OLD)-'customer_id'-'post_reserved_at'-'poster_charge_id'-'refused_at') IS DISTINCT FROM (to_jsonb(NEW)-'customer_id'-'post_reserved_at'-'poster_charge_id'-'refused_at')
 OR (OLD.customer_id IS NOT NULL AND OLD.customer_id IS DISTINCT FROM NEW.customer_id)
 OR (OLD.post_reserved_at IS NOT NULL AND (OLD.post_reserved_at,OLD.poster_charge_id) IS DISTINCT FROM (NEW.post_reserved_at,NEW.poster_charge_id))
 OR (OLD.refused_at IS NOT NULL AND OLD.refused_at IS DISTINCT FROM NEW.refused_at)
 OR (NEW.refused_at IS NOT NULL AND OLD.refused_at IS NULL AND (OLD.customer_id IS NOT NULL OR OLD.post_reserved_at IS NULL))
 THEN RAISE EXCEPTION 'Vínculo de cliente imutável'; END IF; RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION protect_charge_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.source<>NEW.source OR (OLD.source='asaas' AND
 to_jsonb(OLD)-'state'-'sent'-'retired_at'<>to_jsonb(NEW)-'state'-'sent'-'retired_at'
 OR OLD.source='asaas' AND OLD.retired_at IS DISTINCT FROM NEW.retired_at AND
 (OLD.retired_at IS NOT NULL OR NEW.state<>'cancelled' OR NOT EXISTS (
 SELECT FROM receiver_orders o WHERE o.charge_id=OLD.id AND o.organization_id=OLD.psychologist_id
 AND ((o.issuing_at IS NULL AND o.stop_at IS NOT NULL) OR o.remote_state='DELETED'
      OR (o.payment_refused_at IS NOT NULL AND o.payment_id IS NULL AND o.stop_at IS NOT NULL))))) OR (OLD.source='manual' AND (OLD.state<>'open' OR NEW.state<>'paid'
 OR to_jsonb(OLD)-'state'<>to_jsonb(NEW)-'state')) THEN
 RAISE EXCEPTION 'Origem ou dados da cobrança imutáveis';
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION protect_order_customer_binding() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF OLD.customer_binding_id IS DISTINCT FROM NEW.customer_binding_id OR (OLD.settlement_method IS NOT NULL AND OLD.settlement_method IS DISTINCT FROM NEW.settlement_method)
 OR (OLD.payment_refused_at IS NOT NULL AND OLD.payment_refused_at IS DISTINCT FROM NEW.payment_refused_at)
 OR (NEW.payment_refused_at IS NOT NULL AND OLD.payment_refused_at IS NULL AND (OLD.payment_id IS NOT NULL OR OLD.issuing_at IS NULL OR NEW.payment_id IS NOT NULL))
 OR NEW.refunded_cents<OLD.refunded_cents
 OR (NEW.refunded_cents<>OLD.refunded_cents AND NOT EXISTS(SELECT FROM patient_charges c
    WHERE c.id=NEW.charge_id AND c.psychologist_id=NEW.organization_id AND NEW.refunded_cents<=c.cents))
 THEN RAISE EXCEPTION 'Identidade ou método liquidado imutável'; END IF; RETURN NEW;
END $$;

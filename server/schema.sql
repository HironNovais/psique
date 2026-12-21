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

-- Fluxo B: uma reserva por consulta, sem dependência do faturamento do Psique.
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
  UNIQUE(psychologist_id,appointment_id),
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
  ADD COLUMN IF NOT EXISTS grace_days integer CHECK (grace_days BETWEEN 0 AND 365);
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS billing_grace_until date;

-- Preserva as dívidas legadas, sem alterar sessões ou estimar datas de baixa.
UPDATE platform_invoices SET seen_overdue=true, grace_days=7
WHERE status='OVERDUE' AND grace_days IS NULL;
UPDATE accounts a SET billing_grace_until=d.deadline,billing_blocked=true
FROM (SELECT psychologist_id,min(due+grace_days) AS deadline FROM platform_invoices
      WHERE status='OVERDUE' GROUP BY psychologist_id) d
WHERE a.psychologist_id=d.psychologist_id AND a.billing_grace_until IS NULL;

-- O campo legado billing_blocked sinaliza dívida conciliada. A restrição é calculada
-- no dia civil da operação, sem depender de um worker executado à meia-noite.
CREATE OR REPLACE FUNCTION billing_restricted(debt boolean, deadline date, today date,
  expired_uncontracted_trial boolean DEFAULT false)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
 SELECT expired_uncontracted_trial OR (debt AND (deadline IS NULL OR deadline < today))
$$;

-- Uma ocorrência por competência da assinatura mensal. A data de pagamento do
-- cliente prevalece sobre o crédito bancário e sobre notificações de atraso.
CREATE OR REPLACE FUNCTION late_cycles(owner_id uuid, before_day date, window_size integer)
RETURNS integer LANGUAGE sql STABLE AS $$
 SELECT count(*) FILTER (WHERE late)::integer FROM (
   SELECT date_trunc('month',due::timestamp) AS cycle,
     bool_or(status='OVERDUE' OR (status IN ('RECEIVED','RECEIVED_IN_CASH','CONFIRMED')
       AND coalesce(paid_on>due,seen_overdue))) AS late
   FROM platform_invoices
   WHERE psychologist_id=owner_id AND due<before_day AND status<>'DELETED'
   GROUP BY cycle ORDER BY cycle DESC LIMIT window_size
 ) history
$$;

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

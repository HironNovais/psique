-- Uma identidade pessoal controla as credenciais. A ficha, seus contatos
-- e seu prontuário continuam pertencendo a uma única organização.
CREATE TABLE portal_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK(lower(email)=email),
  password_hash text NOT NULL,
  session_version integer NOT NULL DEFAULT 1,
  reset_hash text UNIQUE,
  reset_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(id,email),
  CHECK ((reset_hash IS NULL)=(reset_until IS NULL))
);
ALTER TABLE patients ADD COLUMN portal_account_id uuid,
 ADD CONSTRAINT portal_verified_email FOREIGN KEY(portal_account_id,email)
 REFERENCES portal_accounts(id,email);
CREATE UNIQUE INDEX patient_account_per_office ON patients(portal_account_id,psychologist_id) WHERE portal_account_id IS NOT NULL;

-- Uma única credencial previamente ativada pode ser promovida sem associação
-- adicional. Credenciais duplicadas ficam intactas até comprovação individual.
INSERT INTO portal_accounts(email,password_hash)
SELECT email,min(portal_password) FROM patients
WHERE portal_password IS NOT NULL GROUP BY email HAVING count(*)=1;
UPDATE patients p SET portal_account_id=u.id,portal_password='linked',
 link_hash=NULL,link_expires_at=NULL,link_clinic_version=NULL,portal_version=portal_version+1
FROM portal_accounts u WHERE u.email=p.email AND p.portal_password IS NOT NULL;
ALTER TABLE patients ADD CONSTRAINT linked_portal CHECK
 (portal_account_id IS NULL OR (portal_password IS NOT DISTINCT FROM 'linked'));
CREATE FUNCTION detach_portal_account() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.email IS DISTINCT FROM OLD.email OR NEW.portal_password IS NULL THEN
   NEW.portal_account_id:=NULL;
   NEW.portal_password:=NULL;
   NEW.link_hash:=NULL; NEW.link_expires_at:=NULL; NEW.link_clinic_version:=NULL;
   NEW.portal_version:=OLD.portal_version+1;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER detach_portal_account BEFORE UPDATE OF email,portal_password ON patients
 FOR EACH ROW WHEN (OLD.portal_password IS NOT NULL OR OLD.email IS DISTINCT FROM NEW.email) EXECUTE FUNCTION detach_portal_account();

-- A conta não depende da permanência de nenhuma ficha. Sessões antigas
-- continuam estritamente locais e nunca recebem os acessos de uma conta.
ALTER TABLE patient_sessions
 ALTER COLUMN psychologist_id DROP NOT NULL, ALTER COLUMN patient_id DROP NOT NULL,
 ALTER COLUMN patient_version DROP NOT NULL, ALTER COLUMN clinic_version DROP NOT NULL,
 ADD COLUMN portal_account_id uuid REFERENCES portal_accounts(id) ON DELETE CASCADE,
 ADD COLUMN account_version integer,
 ADD COLUMN linked_at_login boolean NOT NULL DEFAULT false,
 ADD CONSTRAINT valid_patient_session CHECK (
 (portal_account_id IS NOT NULL AND account_version IS NOT NULL AND psychologist_id IS NULL AND patient_id IS NULL AND patient_version IS NULL AND clinic_version IS NULL)
 OR (portal_account_id IS NULL AND account_version IS NULL AND psychologist_id IS NOT NULL AND patient_id IS NOT NULL AND patient_version IS NOT NULL AND clinic_version IS NOT NULL));
CREATE INDEX patient_session_account ON patient_sessions(portal_account_id);
CREATE TABLE portal_session_access (
 token_hash text NOT NULL REFERENCES patient_sessions(token_hash) ON DELETE CASCADE,
 psychologist_id uuid NOT NULL,
 patient_id uuid NOT NULL,
 patient_version integer NOT NULL,
 clinic_version integer NOT NULL,
 PRIMARY KEY(token_hash,psychologist_id),
 FOREIGN KEY(psychologist_id,patient_id) REFERENCES patients(psychologist_id,id) ON DELETE CASCADE
);
CREATE INDEX access_by_patient ON portal_session_access(psychologist_id,patient_id);

-- Recuperação pessoal não depende de uma clínica nem usa links legados.
ALTER TABLE mail_outbox DROP CONSTRAINT mail_valid_kind, DROP CONSTRAINT mail_organization_kind, DROP CONSTRAINT mail_patient_kind,
 ADD CONSTRAINT mail_valid_kind CHECK(kind IN ('signup','team_invite','account_reset','patient_invite','patient_reset','patient_charge','session_reminder','account_notice','account_email_change','portal_recovery')),
 ADD CONSTRAINT mail_organization_kind CHECK ((kind IN ('signup','account_reset','account_email_change','portal_recovery'))=(psychologist_id IS NULL)),
 ADD CONSTRAINT mail_patient_kind CHECK ((kind IN ('signup','team_invite','account_reset','account_notice','account_email_change','portal_recovery'))=(patient_id IS NULL));

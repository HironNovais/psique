-- Cada profissional decide separadamente se autoriza a divulgação na equipe.
-- Perfis antigos continuam privados nessa nova superfície.
ALTER TABLE directory_profiles ADD COLUMN show_clinic boolean NOT NULL DEFAULT false;
ALTER TABLE directory_events ADD COLUMN clinic_consent boolean NOT NULL DEFAULT false;

CREATE TABLE clinic_profiles (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id),
  slug uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  revision integer NOT NULL CHECK (revision > 0),
  published boolean NOT NULL DEFAULT false,
  about text NOT NULL CHECK (about IN ('','psychology','development','support','individual')),
  cover bytea CHECK (octet_length(cover) BETWEEN 1 AND 524288),
  CHECK (NOT published OR about <> '')
);

CREATE TABLE clinic_profile_events (
  organization_id uuid NOT NULL REFERENCES clinic_profiles(organization_id),
  revision integer NOT NULL CHECK (revision > 0),
  actor_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('draft','publish','hide')),
  settings_revision integer NOT NULL CHECK (settings_revision >= 0),
  cover_consent boolean NOT NULL,
  policy_version integer NOT NULL CHECK (policy_version = 1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (organization_id,actor_id) REFERENCES memberships(organization_id,account_id),
  PRIMARY KEY (organization_id,revision)
);
CREATE TRIGGER clinic_publication_guard BEFORE UPDATE OR DELETE OR TRUNCATE ON clinic_profile_events
FOR EACH STATEMENT EXECUTE FUNCTION directory_history_guard();

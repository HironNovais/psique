-- Individual psychological chart. Existing clinical/operational rows untouched.
-- All chart access belongs to its professional, never the administrative owner.
-- Typed restricted columns and scoped FKs; narrative fields contain AEAD ciphertext.
ALTER TABLE appointments ADD CONSTRAINT clinical_appointment_scope UNIQUE(psychologist_id,patient_id,professional_id,id);

CREATE TABLE clinical_occupations(
 id text PRIMARY KEY CHECK(id ~ '^[A-Z][A-Z0-9_]{1,63}$'),
 label text NOT NULL CHECK(length(btrim(label)) BETWEEN 1 AND 120),
 active boolean NOT NULL DEFAULT true
);
INSERT INTO clinical_occupations(id,label) VALUES
('ANALYST_PROJECTS','Analista de projetos'),
('STUDENT','Estudante'),
('SELF_EMPLOYED','Autônoma'),
('UNEMPLOYED','Sem ocupação atual'),
('NOT_INFORMED','Não informada'),
('ADMINISTRATION','Administração e gestão'),
('AGRICULTURE','Agricultura e pesca'),
('ART_CULTURE','Arte, cultura e comunicação'),
('COMMERCE','Comércio e vendas'),
('CONSTRUCTION','Construção e manutenção'),
('EDUCATION','Educação'),
('ENGINEERING','Engenharia e arquitetura'),
('FINANCE','Finanças e contabilidade'),
('HEALTH','Saúde'),
('DOMESTIC_CARE','Trabalho doméstico e cuidado'),
('INDUSTRY','Indústria e produção'),
('LAW_PUBLIC','Direito e serviço público'),
('LOGISTICS','Logística e transporte'),
('TECHNOLOGY','Tecnologia e informática'),
('SERVICES','Serviços e atendimento'),
('RETIRED','Aposentada'),
('OTHER','Outra ocupação');

CREATE FUNCTION clinical_docs_valid(v text[]) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
 SELECT v IS NULL OR (coalesce(array_ndims(v),1)=1 AND coalesce(array_lower(v,1),1)=1
 AND v = ARRAY(SELECT code FROM unnest(ARRAY['DECLARATION','REPORT','ATTESTATION']) code WHERE code=ANY(v))
 AND array_position(v,NULL) IS NULL)
$$;

-- Versions are append-only, and retain the actual session source, time zone and
-- professional identity. A later session may link an unchanged earlier version.

CREATE TABLE clinical_anamneses(
 id uuid PRIMARY KEY,
 organization_id uuid NOT NULL,
 patient_id uuid NOT NULL,
 professional_id uuid NOT NULL,
 appointment_id uuid NOT NULL,
 session_at timestamptz NOT NULL,
 zone text NOT NULL CHECK(length(zone) BETWEEN 1 AND 100),
 author_name text NOT NULL CHECK(length(btrim(author_name))>0),
 author_crp text NOT NULL CHECK(length(btrim(author_crp))>0),
 recorded_at timestamptz NOT NULL,
 "job" text REFERENCES clinical_occupations(id) ON DELETE RESTRICT,
 "work" text CHECK ("work" IN ('HYBRID','IN_PERSON','REMOTE','NOT_APPLICABLE')),
 "school" text CHECK ("school" IN ('ELEMENTARY','SECONDARY','HIGHER_INCOMPLETE','HIGHER_COMPLETE','POSTGRADUATE')),
 "home" text CHECK ("home" IN ('FAMILY','ALONE','PARTNER','SHARED')),
 "support" text CHECK ("support" IN ('PRESENT','PARTIAL','ABSENT','NOT_ASSESSED')),
 "origin" text CHECK ("origin" IN ('SPONTANEOUS','REFERRAL','RECOMMENDATION')),
 "demand" bytea CHECK (octet_length("demand") BETWEEN 29 AND 16029),
 "impact" bytea CHECK (octet_length("impact") BETWEEN 29 AND 16029),
 "onset" text CHECK ("onset" IN ('UP_TO_MONTH','ONE_TO_THREE','THREE_TO_SIX','SIX_TO_TWELVE','OVER_YEAR')),
 "before" text CHECK ("before" IN ('YES','NO','NOT_INFORMED')),
 "follow" text CHECK ("follow" IN ('NONE_REPORTED','MEDICAL','NUTRITION','MULTIPROFESSIONAL','NOT_INFORMED')),
 "background" bytea CHECK (octet_length("background") BETWEEN 29 AND 16029),
 "allergy" text CHECK ("allergy" IN ('NONE_REPORTED','REPORTED','NOT_ASSESSED')),
 "med" text CHECK ("med" IN ('NONE_REPORTED','REPORTED','NOT_ASSESSED')),
 "exercise" text CHECK ("exercise" IN ('NONE','ONE_TWO','THREE_FOUR','FIVE_SEVEN')),
 "coffee" text CHECK ("coffee" IN ('NONE','OCCASIONAL','DAILY','NOT_INFORMED')),
 "allergyText" bytea CHECK (octet_length("allergyText") BETWEEN 29 AND 4029),
 "medText" bytea CHECK (octet_length("medText") BETWEEN 29 AND 4029),
 "daily" bytea CHECK (octet_length("daily") BETWEEN 29 AND 16029),
 "resources" bytea CHECK (octet_length("resources") BETWEEN 29 AND 16029),
 UNIQUE(organization_id,patient_id,professional_id,id),
 FOREIGN KEY(organization_id,patient_id,professional_id,appointment_id)
   REFERENCES appointments(psychologist_id,patient_id,professional_id,id) ON DELETE RESTRICT,
 CHECK("allergyText" IS NULL OR allergy IS NOT DISTINCT FROM 'REPORTED'),
 CHECK("medText" IS NULL OR med IS NOT DISTINCT FROM 'REPORTED')
);
CREATE TABLE clinical_goal_versions(
 id uuid PRIMARY KEY,
 organization_id uuid NOT NULL,
 patient_id uuid NOT NULL,
 professional_id uuid NOT NULL,
 appointment_id uuid NOT NULL,
 session_at timestamptz NOT NULL,
 zone text NOT NULL CHECK(length(zone) BETWEEN 1 AND 100),
 author_name text NOT NULL CHECK(length(btrim(author_name))>0),
 author_crp text NOT NULL CHECK(length(btrim(author_crp))>0),
 recorded_at timestamptz NOT NULL,
 "goal" bytea CHECK (octet_length("goal") BETWEEN 29 AND 16029),
 "goal2" bytea CHECK (octet_length("goal2") BETWEEN 29 AND 16029),
 UNIQUE(organization_id,patient_id,professional_id,id),
 FOREIGN KEY(organization_id,patient_id,professional_id,appointment_id)
   REFERENCES appointments(psychologist_id,patient_id,professional_id,id) ON DELETE RESTRICT
);

CREATE TABLE clinical_evolutions(
 id uuid PRIMARY KEY, -- appointment UUID (one evolution per consultation, not per day)
 organization_id uuid NOT NULL,
 patient_id uuid NOT NULL,
 professional_id uuid NOT NULL,
 session_at timestamptz NOT NULL,
 zone text NOT NULL CHECK(length(zone) BETWEEN 1 AND 100),
 author_name text NOT NULL CHECK(length(btrim(author_name))>0),
 author_crp text NOT NULL CHECK(length(btrim(author_crp))>0),
 state text NOT NULL CHECK(state IN ('DRAFT','FINALIZED')),
 revision integer NOT NULL CHECK(revision>0),
 created_at timestamptz NOT NULL,
 updated_at timestamptz NOT NULL,
 finalized_at timestamptz,
 context_id uuid NOT NULL,
 goal_id uuid NOT NULL,
 "type" text CHECK ("type" IN ('INITIAL','FOLLOW_UP','REASSESSMENT','CLOSING')),
 "mode" text CHECK ("mode" IN ('IN_PERSON','ONLINE')),
 "length" integer CHECK ("length" BETWEEN 1 AND 480),
 "freq" text CHECK ("freq" IN ('WEEKLY','BIWEEKLY','MONTHLY','ON_DEMAND')),
 "kg" numeric CHECK ("kg" BETWEEN 0.01 AND 999 AND scale("kg")<=2),
 "cm" numeric CHECK ("cm" BETWEEN 0.01 AND 300 AND scale("cm")<=2),
 "sleep" numeric CHECK ("sleep" BETWEEN 0 AND 24 AND scale("sleep")<=2),
 "wake" integer CHECK ("wake" BETWEEN 0 AND 100),
 "quality" text CHECK ("quality" IN ('POOR','FAIR','GOOD','VERY_GOOD')),
 "appetite" text CHECK ("appetite" IN ('REDUCED','USUAL','INCREASED','VARIABLE')),
 "mood" text CHECK ("mood" IN ('STABLE','OSCILLATING','LOW','ELEVATED')),
 "energy" text CHECK ("energy" IN ('LOW','MODERATE','GOOD')),
 "focus" text CHECK ("focus" IN ('IMPAIRED','VARIABLE','PRESERVED')),
 "engage" text CHECK ("engage" IN ('ACTIVE','PARTIAL','RESERVED')),
 "stress" integer CHECK ("stress" BETWEEN 0 AND 10),
 "worry" integer CHECK ("worry" BETWEEN 0 AND 10),
 "rest" integer CHECK ("rest" BETWEEN 0 AND 10),
 "well" integer CHECK ("well" BETWEEN 0 AND 10),
 "theme" text CHECK ("theme" IN ('SLEEP_ROUTINE','WORK','RELATIONSHIPS','SELF_CARE','DEMAND_ASSESSMENT','GOAL_REVIEW')),
 "intervention" text CHECK ("intervention" IN ('LISTENING','PSYCHOEDUCATION','RECORD_REVIEW','ROUTINE_PLANNING','PROBLEM_SOLVING','GOAL_REVIEW')),
 "progress" text CHECK ("progress" IN ('INITIAL','IMPROVED','STABLE','WORSENED','NOT_ASSESSED')),
 "report" bytea CHECK (octet_length("report") BETWEEN 29 AND 16029),
 "response" bytea CHECK (octet_length("response") BETWEEN 29 AND 16029),
 "agreed" bytea CHECK (octet_length("agreed") BETWEEN 29 AND 16029),
 "adherence" text CHECK ("adherence" IN ('DONE','PARTIAL','NOT_DONE','NOT_APPLICABLE')),
 "goalstate" text CHECK ("goalstate" IN ('DEFINED','IN_PROGRESS','UNDER_REVIEW','ACHIEVED','SUSPENDED')),
 "nextdate" date CHECK ("nextdate" BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
 "referral" text CHECK ("referral" IN ('NONE','NUTRITION','PSYCHIATRY','MEDICAL','OTHER_SERVICE')),
 "continue" text CHECK ("continue" IN ('MAINTAIN','REASSESS','END','PAUSE')),
 "plan" bytea CHECK (octet_length("plan") BETWEEN 29 AND 16029),
 "indicator" bytea CHECK (octet_length("indicator") BETWEEN 29 AND 16029),
 "reviewdate" date CHECK ("reviewdate" BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
 "outcome" text CHECK ("outcome" IN ('DISCHARGE','INTERRUPTION','TRANSFER')),
 "doc" text[] CHECK (clinical_docs_valid("doc")),
 UNIQUE(organization_id,patient_id,professional_id,id),
 FOREIGN KEY(organization_id,patient_id,professional_id,id)
  REFERENCES appointments(psychologist_id,patient_id,professional_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(organization_id,patient_id,professional_id,context_id)
  REFERENCES clinical_anamneses(organization_id,patient_id,professional_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(organization_id,patient_id,professional_id,goal_id)
  REFERENCES clinical_goal_versions(organization_id,patient_id,professional_id,id) ON DELETE RESTRICT,
 CHECK(updated_at>=created_at),
 CHECK((state='FINALIZED')=(finalized_at IS NOT NULL)),
 CHECK(finalized_at IS NULL OR finalized_at=updated_at),
 CHECK(outcome IS NULL OR "continue" IS NOT DISTINCT FROM 'END'),
 CHECK(nextdate IS NULL OR nextdate>=(session_at AT TIME ZONE zone)::date),
 CHECK(reviewdate IS NULL OR reviewdate>=(session_at AT TIME ZONE zone)::date),
 CHECK(state='DRAFT' OR ("type" IS NOT NULL AND mode IS NOT NULL AND "length" IS NOT NULL AND response IS NOT NULL AND octet_length(response)>29 AND "continue" IS NOT NULL)),
 CHECK(state='DRAFT' OR "type"<>'CLOSING' OR "continue"='END'),
 CHECK(state='DRAFT' OR "continue"<>'END' OR (outcome IS NOT NULL AND (nextdate IS NULL OR nextdate<=(session_at AT TIME ZONE zone)::date) AND (reviewdate IS NULL OR reviewdate<=(session_at AT TIME ZONE zone)::date)))
);
CREATE INDEX clinical_evolution_scope_time ON clinical_evolutions(organization_id,patient_id,professional_id,session_at,id);
CREATE INDEX clinical_anamnesis_source ON clinical_anamneses(organization_id,patient_id,professional_id,appointment_id);
CREATE INDEX clinical_goal_source ON clinical_goal_versions(organization_id,patient_id,professional_id,appointment_id);

CREATE TABLE clinical_addenda(
 id uuid PRIMARY KEY,
 organization_id uuid NOT NULL,
 patient_id uuid NOT NULL,
 professional_id uuid NOT NULL,
 appointment_id uuid NOT NULL,
 author_name text NOT NULL CHECK(length(btrim(author_name))>0),
 author_crp text NOT NULL CHECK(length(btrim(author_crp))>0),
 created_at timestamptz NOT NULL,
 reason bytea NOT NULL CHECK(octet_length(reason) BETWEEN 30 AND 4029),
 text bytea NOT NULL CHECK(octet_length(text) BETWEEN 30 AND 16029),
 FOREIGN KEY(organization_id,patient_id,professional_id,appointment_id)
  REFERENCES clinical_evolutions(organization_id,patient_id,professional_id,id) ON DELETE RESTRICT
);
CREATE INDEX clinical_addenda_scope ON clinical_addenda(organization_id,patient_id,professional_id,appointment_id,created_at,id);

CREATE TABLE clinical_requests(
 organization_id uuid NOT NULL,
 patient_id uuid NOT NULL,
 professional_id uuid NOT NULL,
 appointment_id uuid NOT NULL,
 request_id uuid NOT NULL,
 operation text NOT NULL CHECK(operation IN ('SAVE','FINALIZE','ADDENDUM')),
 fingerprint text NOT NULL CHECK(fingerprint ~ '^[a-f0-9]{64}$'),
 result_revision integer NOT NULL CHECK(result_revision>0),
 recorded_at timestamptz NOT NULL,
 PRIMARY KEY(organization_id,professional_id,request_id),
 FOREIGN KEY(organization_id,patient_id,professional_id,appointment_id)
  REFERENCES clinical_evolutions(organization_id,patient_id,professional_id,id) ON DELETE RESTRICT
);

-- Audited denied calls do not assert cross-tenant relationships. Only verified
-- internal actor/scope are recorded; never the supplied foreign patient's UUID.
CREATE TABLE clinical_audit(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 organization_id uuid REFERENCES organizations(id),
 actor_id uuid REFERENCES accounts(id),
 operation text NOT NULL CHECK(operation IN ('READ','SAVE','FINALIZE','ADDENDUM')),
 patient_ref uuid,
 appointment_ref uuid,
 result text NOT NULL CHECK(result IN ('OK','DENIED','INVALID','CONFLICT')),
 request_ref uuid NOT NULL,
 occurred_at timestamptz NOT NULL,
 CHECK(organization_id IS NULL OR actor_id IS NOT NULL),
 CHECK(patient_ref IS NULL OR organization_id IS NOT NULL),
 CHECK(appointment_ref IS NULL OR patient_ref IS NOT NULL)
);
CREATE INDEX clinical_audit_scope ON clinical_audit(organization_id,occurred_at,id);

CREATE FUNCTION clinical_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'Histórico clínico imutável' USING ERRCODE='23514';
END $$;
CREATE TRIGGER clinical_anamneses_immutable BEFORE UPDATE OR DELETE ON clinical_anamneses
 FOR EACH ROW EXECUTE FUNCTION clinical_immutable();
CREATE TRIGGER clinical_goals_immutable BEFORE UPDATE OR DELETE ON clinical_goal_versions
 FOR EACH ROW EXECUTE FUNCTION clinical_immutable();
CREATE TRIGGER clinical_addenda_immutable BEFORE UPDATE OR DELETE ON clinical_addenda
 FOR EACH ROW EXECUTE FUNCTION clinical_immutable();
CREATE TRIGGER clinical_requests_immutable BEFORE UPDATE OR DELETE ON clinical_requests
 FOR EACH ROW EXECUTE FUNCTION clinical_immutable();
CREATE TRIGGER clinical_audit_immutable BEFORE UPDATE OR DELETE ON clinical_audit
 FOR EACH ROW EXECUTE FUNCTION clinical_immutable();

CREATE FUNCTION clinical_guard_evolution() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE context_row clinical_anamneses%ROWTYPE; goal_row clinical_goal_versions%ROWTYPE;
BEGIN
 IF TG_OP='DELETE' THEN
  RAISE EXCEPTION 'Registro clínico não removível' USING ERRCODE='23514';
 ELSIF TG_OP='UPDATE' THEN
  IF OLD.state='FINALIZED' OR OLD.id<>NEW.id OR OLD.organization_id<>NEW.organization_id
   OR OLD.patient_id<>NEW.patient_id OR OLD.professional_id<>NEW.professional_id OR OLD.created_at<>NEW.created_at
   OR NEW.revision<>OLD.revision+1 THEN
    RAISE EXCEPTION 'Registro clínico imutável ou revisão inválida' USING ERRCODE='23514';
  END IF;
 ELSIF NEW.revision<>1 THEN
  RAISE EXCEPTION 'Revisão inicial inválida' USING ERRCODE='23514';
 END IF;
 SELECT * INTO context_row FROM clinical_anamneses WHERE organization_id=NEW.organization_id
   AND patient_id=NEW.patient_id AND professional_id=NEW.professional_id AND id=NEW.context_id;
 SELECT * INTO goal_row FROM clinical_goal_versions WHERE organization_id=NEW.organization_id
   AND patient_id=NEW.patient_id AND professional_id=NEW.professional_id AND id=NEW.goal_id;
 IF context_row.id IS NULL OR goal_row.id IS NULL THEN
   RAISE EXCEPTION 'Versão clínica inválida' USING ERRCODE='23514';
 END IF;
 IF NEW.state='FINALIZED' THEN
  IF context_row.demand IS NULL OR octet_length(context_row.demand)<=29
    OR goal_row.goal IS NULL OR octet_length(goal_row.goal)<=29
    OR context_row.allergy='REPORTED' AND (context_row."allergyText" IS NULL OR octet_length(context_row."allergyText")<=29)
    OR context_row.med='REPORTED' AND (context_row."medText" IS NULL OR octet_length(context_row."medText")<=29) THEN
   RAISE EXCEPTION 'Campos clínicos obrigatórios ausentes' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER clinical_evolution_guard BEFORE INSERT OR UPDATE OR DELETE ON clinical_evolutions
 FOR EACH ROW EXECUTE FUNCTION clinical_guard_evolution();

CREATE FUNCTION clinical_guard_addendum() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM clinical_evolutions WHERE organization_id=NEW.organization_id AND patient_id=NEW.patient_id
   AND professional_id=NEW.professional_id AND id=NEW.appointment_id AND state='FINALIZED') THEN
  RAISE EXCEPTION 'Adendo exige evolução finalizada' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER clinical_addendum_guard BEFORE INSERT ON clinical_addenda
 FOR EACH ROW EXECUTE FUNCTION clinical_guard_addendum();

-- A role with ordinary table privileges cannot bypass append-only guards via TRUNCATE.
CREATE TRIGGER clinical_anamneses_no_truncate BEFORE TRUNCATE ON clinical_anamneses
 FOR EACH STATEMENT EXECUTE FUNCTION clinical_immutable();
CREATE TRIGGER clinical_goal_versions_no_truncate BEFORE TRUNCATE ON clinical_goal_versions
 FOR EACH STATEMENT EXECUTE FUNCTION clinical_immutable();
CREATE TRIGGER clinical_evolutions_no_truncate BEFORE TRUNCATE ON clinical_evolutions
 FOR EACH STATEMENT EXECUTE FUNCTION clinical_immutable();
CREATE TRIGGER clinical_addenda_no_truncate BEFORE TRUNCATE ON clinical_addenda
 FOR EACH STATEMENT EXECUTE FUNCTION clinical_immutable();
CREATE TRIGGER clinical_requests_no_truncate BEFORE TRUNCATE ON clinical_requests
 FOR EACH STATEMENT EXECUTE FUNCTION clinical_immutable();
CREATE TRIGGER clinical_audit_no_truncate BEFORE TRUNCATE ON clinical_audit
 FOR EACH STATEMENT EXECUTE FUNCTION clinical_immutable();

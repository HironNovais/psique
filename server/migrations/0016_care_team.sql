-- A ficha e seu responsável original permanecem locais e imutáveis. Uma
-- atribuição adicional autoriza atendimentos, nunca a leitura de prontuário alheio.
CREATE TABLE patient_professionals (
  organization_id uuid NOT NULL,
  patient_id uuid NOT NULL,
  professional_id uuid NOT NULL,
  active boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  changed_by uuid,
  PRIMARY KEY (organization_id,patient_id,professional_id),
  FOREIGN KEY (organization_id,patient_id) REFERENCES patients(psychologist_id,id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id,professional_id) REFERENCES professional_profiles(organization_id,account_id),
  FOREIGN KEY (organization_id,changed_by) REFERENCES memberships(organization_id,account_id)
);
CREATE INDEX patient_professionals_by_practice
  ON patient_professionals(organization_id,professional_id,patient_id) WHERE active;

INSERT INTO patient_professionals(organization_id,patient_id,professional_id)
 SELECT psychologist_id,id,professional_id FROM patients;

CREATE FUNCTION assign_primary_care() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO patient_professionals(organization_id,patient_id,professional_id)
  VALUES (NEW.psychologist_id,NEW.id,NEW.professional_id);
  RETURN NEW;
END $$;
CREATE TRIGGER assign_primary_care AFTER INSERT ON patients
 FOR EACH ROW EXECUTE FUNCTION assign_primary_care();

ALTER TABLE appointments DROP CONSTRAINT assigned_patient;
ALTER TABLE appointments ADD CONSTRAINT assigned_patient
 FOREIGN KEY (psychologist_id,patient_id,professional_id)
 REFERENCES patient_professionals(organization_id,patient_id,professional_id);

-- Um vínculo encerrado conserva consultas antigas sem autorizar novas reservas.
-- A FK verifica a existência, inclusive para inserções relacionadas na mesma CTE.
CREATE FUNCTION require_patient_care() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_active boolean;
BEGIN
  IF NEW.status='scheduled' THEN
    SELECT active INTO current_active FROM patient_professionals
     WHERE organization_id=NEW.psychologist_id AND patient_id=NEW.patient_id
       AND professional_id=NEW.professional_id FOR SHARE;
    IF current_active IS FALSE THEN
      RAISE EXCEPTION 'Atribuição encerrada' USING ERRCODE='23503', CONSTRAINT='assigned_patient';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER require_patient_care BEFORE INSERT OR UPDATE OF psychologist_id,patient_id,professional_id,starts_at,ends_at,status
 ON appointments FOR EACH ROW EXECUTE FUNCTION require_patient_care();

-- A exclusão por profissional não impede dois atendimentos simultâneos para
-- a mesma ficha por profissionais diferentes. Reutilize a extensão da 0011.
DO $$
DECLARE ext_schema text;
BEGIN
  SELECT n.nspname INTO STRICT ext_schema FROM pg_extension e
  JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname='btree_gist';
  EXECUTE format(
    'ALTER TABLE appointments ADD CONSTRAINT appointment_patient_no_overlap EXCLUDE USING gist (psychologist_id %1$I.gist_uuid_ops WITH =, patient_id %1$I.gist_uuid_ops WITH =, tstzrange(starts_at,ends_at,''[)'') WITH &&) WHERE(status=''scheduled'')',
    ext_schema
  );
END $$;

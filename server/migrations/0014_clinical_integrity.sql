-- Preserve original occurrence identity and record the source of inherited fields.
ALTER TABLE clinical_evolutions
 ADD COLUMN origin_known boolean NOT NULL DEFAULT false,
 ADD COLUMN origin_context_id uuid,
 ADD COLUMN origin_goal_id uuid,
 ADD FOREIGN KEY(organization_id,patient_id,professional_id,origin_context_id)
   REFERENCES clinical_anamneses(organization_id,patient_id,professional_id,id),
 ADD FOREIGN KEY(organization_id,patient_id,professional_id,origin_goal_id)
   REFERENCES clinical_goal_versions(organization_id,patient_id,professional_id,id);
-- Existing labels can only be recovered as they stand at migration time.
ALTER TABLE clinical_anamneses ADD COLUMN job_label text;
ALTER TABLE clinical_anamneses DISABLE TRIGGER clinical_anamneses_immutable;
UPDATE clinical_anamneses c SET job_label=o.label FROM clinical_occupations o WHERE o.id=c.job;
ALTER TABLE clinical_anamneses ENABLE TRIGGER clinical_anamneses_immutable;
ALTER TABLE clinical_anamneses ADD CHECK((job IS NULL)=(job_label IS NULL) AND (job_label IS NULL OR length(btrim(job_label)) BETWEEN 1 AND 120));
CREATE FUNCTION clinical_guard_appointment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF ((NEW.starts_at,NEW.ends_at,NEW.mode) IS DISTINCT FROM (OLD.starts_at,OLD.ends_at,OLD.mode)
      OR (NEW.status IS DISTINCT FROM OLD.status AND NEW.status<>'completed'))
 AND EXISTS(SELECT FROM clinical_evolutions e WHERE e.organization_id=OLD.psychologist_id
 AND e.patient_id=OLD.patient_id AND e.professional_id=OLD.professional_id AND e.id=OLD.id) THEN
   RAISE EXCEPTION 'Consulta possui registro protegido' USING ERRCODE='23514',CONSTRAINT='clinical_appointment_guard';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER clinical_appointment_guard BEFORE UPDATE OF starts_at,ends_at,mode,status ON appointments
 FOR EACH ROW EXECUTE FUNCTION clinical_guard_appointment();
CREATE FUNCTION clinical_guard_occurrence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE appointment appointments%ROWTYPE;
BEGIN
 IF TG_OP='UPDATE' AND (NEW.session_at,NEW.zone,NEW.author_name,NEW.author_crp)
     IS DISTINCT FROM (OLD.session_at,OLD.zone,OLD.author_name,OLD.author_crp) THEN
   RAISE EXCEPTION 'Identidade do atendimento imutável' USING ERRCODE='23514';
 END IF;
 SELECT * INTO appointment FROM appointments WHERE psychologist_id=NEW.organization_id
   AND patient_id=NEW.patient_id AND professional_id=NEW.professional_id AND id=NEW.id FOR SHARE;
 -- Older JS drivers stored millisecond precision. Preserve those immutable
 -- instants on existing rows only; new writes must match the full timestamp.
 IF NOT FOUND OR appointment.status='cancelled' OR
   (appointment.starts_at<>NEW.session_at AND NOT(TG_OP='UPDATE' AND date_trunc('milliseconds',appointment.starts_at)=NEW.session_at)) THEN
   RAISE EXCEPTION 'Consulta indisponível' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER clinical_occurrence_guard BEFORE INSERT OR UPDATE ON clinical_evolutions
 FOR EACH ROW EXECUTE FUNCTION clinical_guard_occurrence();
CREATE INDEX clinical_history_appointments ON appointments(psychologist_id,patient_id,professional_id,starts_at,id);

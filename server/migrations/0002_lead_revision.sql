ALTER TABLE leads ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK(revision>0);

-- A revisão de captação é monotônica e independente do relógio. O UPDATE
-- explícito para cada evento recebido avança mesmo com campos iguais.
CREATE OR REPLACE FUNCTION advance_lead_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.revision IS NULL OR NEW.revision NOT IN (OLD.revision, OLD.revision+1) THEN
   RAISE EXCEPTION 'Revisão de contato inválida' USING ERRCODE='23514';
 END IF;
 IF (NEW.name,NEW.email,NEW.phone,NEW.last_contact_at,NEW.legacy_review,NEW.merged_into)
 IS DISTINCT FROM (OLD.name,OLD.email,OLD.phone,OLD.last_contact_at,OLD.legacy_review,OLD.merged_into)
 OR NEW.revision<>OLD.revision THEN NEW.revision:=OLD.revision+1; END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER advance_lead_revision BEFORE UPDATE OF name,email,phone,last_contact_at,legacy_review,merged_into,revision ON leads
 FOR EACH ROW EXECUTE FUNCTION advance_lead_revision();

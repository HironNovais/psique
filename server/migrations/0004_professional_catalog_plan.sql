-- Declarações opcionais, não são títulos certificados pelo CFP (Res. 23/2022).
-- Cláusula comercial única. O rótulo histórico não decide a assinatura.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS plan_code text NOT NULL DEFAULT 'monthly' CHECK(plan_code='monthly');
CREATE OR REPLACE FUNCTION legacy_plan_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (TG_OP='INSERT' AND NEW.plan<>'monthly') OR (TG_OP='UPDATE' AND OLD.plan IS DISTINCT FROM NEW.plan)
 THEN RAISE EXCEPTION 'Plano mensal único; rótulo legado imutável' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER legacy_plan_guard BEFORE INSERT OR UPDATE OF plan ON organizations FOR EACH ROW EXECUTE FUNCTION legacy_plan_guard();

CREATE TABLE IF NOT EXISTS professional_specialty_catalog (
 code text PRIMARY KEY CHECK(code ~ '^[a-z_]+$'),
 label text NOT NULL CHECK(btrim(label)<>''), active boolean NOT NULL DEFAULT true
);
INSERT INTO professional_specialty_catalog(code,label) VALUES
 ('school_education','Psicologia Escolar e Educacional'),
 ('organizational_work','Psicologia Organizacional e do Trabalho'),
 ('traffic','Psicologia de Tráfego'),
 ('legal','Psicologia Jurídica'),
 ('sport','Psicologia do Esporte'),
 ('clinical','Psicologia Clínica'),
 ('hospital','Psicologia Hospitalar'),
 ('psychopedagogy','Psicopedagogia'),
 ('psychomotricity','Psicomotricidade'),
 ('social','Psicologia Social'),
 ('neuropsychology','Neuropsicologia'),
 ('health','Psicologia em Saúde'),
 ('psychological_assessment','Avaliação Psicológica')
 ON CONFLICT(code) DO NOTHING;
CREATE TABLE IF NOT EXISTS professional_specialties (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 organization_id uuid NOT NULL,
 account_id uuid NOT NULL,
 code text NOT NULL REFERENCES professional_specialty_catalog(code),
 selected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 retired_at timestamptz,
 FOREIGN KEY(organization_id,account_id) REFERENCES professional_profiles(organization_id,account_id),
 CHECK(retired_at IS NULL OR retired_at>=selected_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS professional_specialties_current
 ON professional_specialties(organization_id,account_id,code) WHERE retired_at IS NULL;
CREATE OR REPLACE FUNCTION specialty_history_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Histórico de área declarada' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' THEN
  IF OLD.retired_at IS NOT NULL OR NEW.retired_at IS NULL OR
    ROW(OLD.id,OLD.organization_id,OLD.account_id,OLD.code,OLD.selected_at) IS DISTINCT FROM
    ROW(NEW.id,NEW.organization_id,NEW.account_id,NEW.code,NEW.selected_at)
   THEN RAISE EXCEPTION 'Histórico de área declarada' USING ERRCODE='23514'; END IF;
 ELSE
  IF NEW.retired_at IS NOT NULL OR NOT EXISTS(SELECT FROM professional_specialty_catalog WHERE code=NEW.code AND active FOR SHARE)
    OR NOT EXISTS(SELECT FROM professional_profiles p JOIN memberships m USING(organization_id,account_id)
      WHERE p.organization_id=NEW.organization_id AND p.account_id=NEW.account_id AND p.activity='psychology'
        AND m.role IN ('owner','professional') AND m.active)
    THEN RAISE EXCEPTION 'Área declarada indisponível' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER specialty_history_guard BEFORE INSERT OR UPDATE OR DELETE ON professional_specialties FOR EACH ROW EXECUTE FUNCTION specialty_history_guard();
-- Não interpretar textos históricos como códigos ou permitir novas declarações livres.
CREATE OR REPLACE FUNCTION legacy_specialty_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (TG_OP='INSERT' AND NEW.specialties<>'') OR (TG_OP='UPDATE' AND OLD.specialties IS DISTINCT FROM NEW.specialties)
  THEN RAISE EXCEPTION 'Texto de especialidade legado somente para leitura' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER legacy_specialty_guard BEFORE INSERT OR UPDATE OF specialties ON professional_profiles FOR EACH ROW EXECUTE FUNCTION legacy_specialty_guard();

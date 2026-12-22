-- Registros legados não são reclassificados sem revisão. A restrição executa
-- em inserções/alterações de domínio, preservando operações históricas que não
-- modificam esses campos. Nenhum valor legado desconhecido permite admissão.
CREATE OR REPLACE FUNCTION valid_crp(value text) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT value ~ '^(0[1-9]|1[0-9]|2[0-4])/[0-9]{1,8}$' AND split_part(value,'/',2) ~ '[1-9]'
$$;
CREATE OR REPLACE FUNCTION validate_professional_classification() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.activity IS NOT DISTINCT FROM NEW.activity AND OLD.crp IS NOT DISTINCT FROM NEW.crp THEN RETURN NEW; END IF;
 IF NOT ((NEW.activity='psychology' AND coalesce(valid_crp(NEW.crp),false)) OR
         (NEW.activity='other' AND NEW.crp IS NULL) OR
         (TG_TABLE_NAME='team_invites' AND NEW.activity IS NULL AND NEW.crp IS NULL)) IS TRUE THEN
   RAISE EXCEPTION 'Atividade ou CRP inválido' USING ERRCODE='23514', CONSTRAINT='professional_classification';
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER classification_domain BEFORE INSERT OR UPDATE OF activity,crp ON professional_profiles FOR EACH ROW EXECUTE FUNCTION validate_professional_classification();
CREATE OR REPLACE TRIGGER classification_domain BEFORE INSERT OR UPDATE OF activity,crp ON signup_reviews FOR EACH ROW EXECUTE FUNCTION validate_professional_classification();
CREATE OR REPLACE TRIGGER classification_domain BEFORE INSERT OR UPDATE OF activity,crp ON team_invites FOR EACH ROW EXECUTE FUNCTION validate_professional_classification();

CREATE OR REPLACE FUNCTION professional_can_admit(org uuid, target uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT coalesce((SELECT a.active AND m.active AND m.role IN ('owner','professional') AND
  (p.activity='other' OR (p.activity='psychology' AND valid_crp(p.crp) AND a.email_verified_at IS NOT NULL AND v.identity_revision=a.identity_revision AND v.membership_revision=m.revision AND v.registry='active' AND v.identity='confirmed' AND p.crp IS NOT NULL AND NOT EXISTS(SELECT FROM professional_profiles x WHERE x.account_id<>p.account_id AND x.crp IS NOT NULL AND crp_key(x.crp)=crp_key(p.crp))))
 FROM professional_profiles p JOIN memberships m USING(organization_id,account_id)
 JOIN accounts a ON a.id=p.account_id LEFT JOIN professional_verifications v ON v.organization_id=p.organization_id AND v.professional_id=p.account_id
 WHERE p.organization_id=org AND p.account_id=target),false)
$$;

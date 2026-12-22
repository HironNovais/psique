-- Cada registro de autorização ou aviso nasce no mesmo contexto relacional.
-- O histórico legado não é reescrito; a guarda valida novos registros e impede
-- trocar seus participantes, valor, referência ou motivo posteriormente.
CREATE FUNCTION assert_scoped_record() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE valid boolean;
BEGIN
 IF TG_OP='UPDATE' THEN
   IF TG_TABLE_NAME IN ('account_notices','platform_notices') AND
      (to_jsonb(OLD)-'read_at')=(to_jsonb(NEW)-'read_at') AND
      ((to_jsonb(OLD)->'read_at')='null'::jsonb OR (to_jsonb(OLD)->'read_at') IS NOT DISTINCT FROM (to_jsonb(NEW)->'read_at')) THEN RETURN NEW; END IF;
   RAISE EXCEPTION 'Histórico imutável' USING ERRCODE='23514';
 END IF;
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Histórico imutável' USING ERRCODE='23514'; END IF;
 CASE TG_TABLE_NAME
 WHEN 'export_audit' THEN
   valid := (NEW.patient_id IS NULL OR EXISTS(SELECT FROM patients p WHERE p.psychologist_id=NEW.organization_id AND p.id=NEW.patient_id))
     AND (NEW.actor_role='patient' OR EXISTS(SELECT FROM memberships m
       WHERE m.organization_id=NEW.organization_id AND m.account_id=NEW.actor_id AND m.role=NEW.actor_role AND m.active));
 WHEN 'account_notices' THEN
   valid := EXISTS(SELECT FROM memberships m WHERE m.organization_id=NEW.organization_id AND m.account_id=NEW.recipient)
     AND (NEW.reference IS NULL OR EXISTS(SELECT FROM platform_subscriptions s
       WHERE s.reference=NEW.reference AND s.psychologist_id=NEW.organization_id AND
       (NEW.payment_id IS NULL OR EXISTS(SELECT FROM platform_invoices i WHERE i.payment_id=NEW.payment_id AND i.subscription_id=s.subscription_id AND i.psychologist_id=s.psychologist_id))));
 WHEN 'platform_notices' THEN
   valid := NEW.event ~ '^(effective|withdrawn|advance-[0-9]{1,10})$'
     AND EXISTS(SELECT FROM platform_orders o JOIN memberships m ON m.organization_id=o.psychologist_id
       WHERE o.reference=NEW.reference AND m.account_id=NEW.recipient);
 WHEN 'platform_initial_invoices' THEN
   valid := EXISTS(SELECT FROM platform_subscriptions s JOIN platform_orders o ON o.reference=s.reference AND o.psychologist_id=s.psychologist_id
      JOIN platform_invoices i ON i.psychologist_id=s.psychologist_id AND i.subscription_id=s.subscription_id
      WHERE o.reference=NEW.reference AND i.payment_id=NEW.payment_id);
 WHEN 'receiver_history' THEN
   valid := NEW.action IN ('reserve','resume','customer','issue','remove','read','resend','reserve-payment','reserve-delete','request-withdrawal','stop-before-issue','unverified','customer-refused','payment-refused')
     AND NEW.state IN ('confirming','open','late','paid','review','stopping','cancelled','refunded','dispute','confirmed')
     AND (NEW.actor IS NULL OR EXISTS(SELECT FROM receiver_orders o JOIN memberships m USING(organization_id) WHERE o.charge_id=NEW.charge_id AND m.account_id=NEW.actor));
 WHEN 'receiver_sharing' THEN
   valid := EXISTS(SELECT FROM receiver_orders o JOIN memberships m USING(organization_id) WHERE o.charge_id=NEW.charge_id AND m.account_id=NEW.actor);
 ELSE valid := false;
 END CASE;
 IF valid IS DISTINCT FROM true THEN RAISE EXCEPTION 'Vínculo de histórico incompatível' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER scoped_record BEFORE INSERT ON export_audit FOR EACH ROW EXECUTE FUNCTION assert_scoped_record();
CREATE TRIGGER scoped_record BEFORE INSERT OR UPDATE OR DELETE ON account_notices FOR EACH ROW EXECUTE FUNCTION assert_scoped_record();
CREATE TRIGGER scoped_record BEFORE INSERT OR UPDATE OR DELETE ON platform_notices FOR EACH ROW EXECUTE FUNCTION assert_scoped_record();
CREATE TRIGGER scoped_record BEFORE INSERT OR UPDATE OR DELETE ON platform_initial_invoices FOR EACH ROW EXECUTE FUNCTION assert_scoped_record();
CREATE TRIGGER scoped_record BEFORE INSERT ON receiver_history FOR EACH ROW EXECUTE FUNCTION assert_scoped_record();
CREATE TRIGGER scoped_record BEFORE INSERT ON receiver_sharing FOR EACH ROW EXECUTE FUNCTION assert_scoped_record();
CREATE TRIGGER preserve_team_audit BEFORE UPDATE OR DELETE ON team_audit FOR EACH ROW EXECUTE FUNCTION preserve_platform_history();
CREATE TRIGGER preserve_account_security BEFORE UPDATE OR DELETE ON account_security_events FOR EACH ROW EXECUTE FUNCTION preserve_platform_history();
-- A navegação e conciliação filtram a organização antes de acessar os eventos.
CREATE INDEX IF NOT EXISTS receiver_events_by_charge ON receiver_events(organization_id,charge_id,kind);
CREATE INDEX IF NOT EXISTS platform_invoices_by_cycle ON platform_invoices(subscription_id,due,payment_id);
CREATE INDEX IF NOT EXISTS patients_by_scope_name ON patients(psychologist_id,professional_id,name,id);

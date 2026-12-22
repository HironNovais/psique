ALTER TABLE platform_invoices ADD COLUMN refunded_cents integer NOT NULL DEFAULT 0
 CHECK(refunded_cents BETWEEN 0 AND cents);
ALTER TABLE platform_invoices ADD COLUMN refund_pending boolean NOT NULL DEFAULT false;
CREATE FUNCTION guard_platform_refund() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.refunded_cents<OLD.refunded_cents OR
   (OLD.refunded_cents>0 AND NEW.cents<>OLD.cents)
 THEN RAISE EXCEPTION 'Histórico de estorno imutável' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_platform_refund BEFORE UPDATE ON platform_invoices
 FOR EACH ROW EXECUTE FUNCTION guard_platform_refund();

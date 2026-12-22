-- Não alterar instrumento/provider/valor; mapear somente rótulos históricos exatos.
CREATE FUNCTION payment_code(value text) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT CASE value WHEN 'Pix' THEN 'pix' WHEN 'Boleto' THEN 'boleto' WHEN 'Cartão' THEN 'card'
 WHEN 'Dinheiro' THEN 'cash' WHEN 'Transferência' THEN 'bank_transfer' END
$$;
CREATE FUNCTION payment_label_v1(value text) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT CASE value WHEN 'pix' THEN 'Pix' WHEN 'boleto' THEN 'Boleto' WHEN 'card' THEN 'Cartão'
 WHEN 'cash' THEN 'Dinheiro' WHEN 'bank_transfer' THEN 'Transferência' END
$$;
DO $$ BEGIN
 IF EXISTS(SELECT FROM patient_charges WHERE payment_code(method) IS NULL)
 OR EXISTS(SELECT FROM manual_receipts WHERE payment_code(method) IS NULL)
 OR EXISTS(SELECT FROM simulated_payments WHERE payment_code(method) IS NULL)
 OR EXISTS(SELECT FROM receiver_orders WHERE settlement_method IS NOT NULL AND payment_code(settlement_method) IS NULL)
 THEN RAISE EXCEPTION 'Meio legado desconhecido; revisar antes da migração' USING ERRCODE='23514'; END IF;
END $$;
ALTER TABLE patient_charges DROP CONSTRAINT charge_origin;
ALTER TABLE receiver_orders DROP CONSTRAINT receiver_orders_settlement_method_check;
-- Apenas representação; desativa estritamente os guardas de campos históricos
-- na transação exclusiva de migração, e restaura antes da confirmação.
ALTER TABLE patient_charges DISABLE TRIGGER keep_charge_source;
ALTER TABLE manual_receipts DISABLE TRIGGER protect_receipts;
ALTER TABLE receiver_orders DISABLE TRIGGER receiver_binding_immutable;
UPDATE patient_charges SET method=payment_code(method);
UPDATE manual_receipts SET method=payment_code(method);
UPDATE simulated_payments SET method=payment_code(method);
UPDATE receiver_orders SET settlement_method=payment_code(settlement_method) WHERE settlement_method IS NOT NULL;
ALTER TABLE patient_charges ENABLE TRIGGER keep_charge_source;
ALTER TABLE manual_receipts ENABLE TRIGGER protect_receipts;
ALTER TABLE receiver_orders ENABLE TRIGGER receiver_binding_immutable;
ALTER TABLE patient_charges ADD CONSTRAINT charge_origin CHECK(
 (source='manual' AND payment_id IS NULL AND state IN ('open','paid') AND sent=0
    AND reference LIKE 'manual-b-%' AND method IN ('pix','boleto','card','cash','bank_transfer'))
 OR (source='simulation' AND (state='confirming')=(payment_id IS NULL) AND method IN ('pix','boleto','card'))
 OR (source='asaas' AND payment_id IS NULL AND reference LIKE 'psique-b-%' AND method IN ('pix','boleto','card')));
ALTER TABLE receiver_orders ADD CONSTRAINT receiver_orders_settlement_method_check CHECK(settlement_method IN ('pix','boleto','card'));
ALTER TABLE manual_receipts ADD CONSTRAINT manual_receipt_method_domain CHECK(method IN ('pix','boleto','card','cash','bank_transfer'));
ALTER TABLE simulated_payments ADD CONSTRAINT simulated_payment_method_domain CHECK(method IN ('pix','boleto','card'));

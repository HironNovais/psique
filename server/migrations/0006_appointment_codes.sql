-- Exact, bijective representation change. Do not infer unknown historical values.
CREATE FUNCTION frequency_label_v1(code text) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT CASE code WHEN 'weekly' THEN 'Semanal' WHEN 'biweekly' THEN 'Quinzenal' WHEN 'single' THEN 'Avulsa' END
$$;
CREATE FUNCTION mode_label_v1(code text) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT CASE code WHEN 'online' THEN 'Online' WHEN 'in_person' THEN 'Presencial' END
$$;
DO $$ BEGIN
 IF EXISTS(SELECT FROM patients WHERE frequency NOT IN ('Semanal','Quinzenal','Avulsa'))
 OR EXISTS(SELECT FROM appointments WHERE mode NOT IN ('Online','Presencial'))
 OR EXISTS(SELECT FROM receiver_orders WHERE mode NOT IN ('Online','Presencial'))
 OR EXISTS(SELECT FROM team_invites WHERE registration?'frequency' AND registration->>'frequency' NOT IN ('Semanal','Quinzenal','Avulsa'))
 OR EXISTS(SELECT FROM memberships WHERE team_registration?'frequency' AND team_registration->>'frequency' NOT IN ('Semanal','Quinzenal','Avulsa'))
 THEN RAISE EXCEPTION 'Código histórico de frequência/modalidade desconhecido; revise antes de migrar.'; END IF;
END $$;
ALTER TABLE patients DROP CONSTRAINT patients_frequency_check;
UPDATE patients SET frequency=CASE frequency WHEN 'Semanal' THEN 'weekly' WHEN 'Quinzenal' THEN 'biweekly' WHEN 'Avulsa' THEN 'single' END;
ALTER TABLE patients ADD CONSTRAINT patients_frequency_check CHECK(frequency IN ('weekly','biweekly','single'));

ALTER TABLE appointments DROP CONSTRAINT appointments_mode_check;
-- This changes representation, not the booked conditions. Do not signal
-- a cancellation/substitution or change existing payment history.
ALTER TABLE appointments DISABLE TRIGGER withdraw_receiver_link;
UPDATE appointments SET mode=CASE mode WHEN 'Online' THEN 'online' WHEN 'Presencial' THEN 'in_person' END;
ALTER TABLE appointments ENABLE TRIGGER withdraw_receiver_link;
ALTER TABLE appointments ADD CONSTRAINT appointments_mode_check CHECK(mode IN ('online','in_person'));

ALTER TABLE receiver_orders DISABLE TRIGGER preserve_receiver_order;
UPDATE receiver_orders SET mode=CASE mode WHEN 'Online' THEN 'online' WHEN 'Presencial' THEN 'in_person' END;
ALTER TABLE receiver_orders ENABLE TRIGGER preserve_receiver_order;
ALTER TABLE receiver_orders ADD CONSTRAINT receiver_order_mode_check CHECK(mode IN ('online','in_person'));

CREATE OR REPLACE FUNCTION registration_value_valid(field text, item jsonb, team boolean) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE v text; kind text:=jsonb_typeof(item);
BEGIN
 IF NOT field=ANY(registration_keys(team)) THEN RETURN false; END IF;
 IF field='fee_cents' THEN
   IF kind='null' THEN RETURN true; END IF;
   IF kind<>'number' THEN RETURN false; END IF;
   RETURN (item::text)::numeric BETWEEN 0 AND 999999999 AND trunc((item::text)::numeric)=(item::text)::numeric;
 END IF;
 IF kind<>'string' THEN RETURN false; END IF;
 v:=item#>>'{}';
 IF v='' OR v<>btrim(v) THEN RETURN false; END IF;
 CASE field
 WHEN 'cpf' THEN RETURN cpf_valid(v);
 WHEN 'birth_date' THEN RETURN valid_civil_date(v);
 WHEN 'mobile','landline','emergency_phone','secondary_phone' THEN RETURN v ~ '^\+[1-9][0-9]{1,14}$';
 WHEN 'marital_status','education' THEN RETURN registration_labels(field)?v;
 WHEN 'frequency' THEN RETURN v IN ('weekly','biweekly','single');
 WHEN 'address' THEN RETURN length(v)<=350;
 WHEN 'photo' THEN RETURN length(v)<=700000 AND v ~ '^data:image/webp;base64,[A-Za-z0-9+/]+=*$';
 ELSE RETURN length(v)<=120;
 END CASE;
END $$;

UPDATE team_invites SET registration=jsonb_set(registration,'{frequency}',to_jsonb(CASE registration->>'frequency'
 WHEN 'Semanal' THEN 'weekly' WHEN 'Quinzenal' THEN 'biweekly' WHEN 'Avulsa' THEN 'single' END))
 WHERE registration?'frequency';
UPDATE memberships SET team_registration=jsonb_set(team_registration,'{frequency}',to_jsonb(CASE team_registration->>'frequency'
 WHEN 'Semanal' THEN 'weekly' WHEN 'Quinzenal' THEN 'biweekly' WHEN 'Avulsa' THEN 'single' END))
 WHERE team_registration?'frequency';

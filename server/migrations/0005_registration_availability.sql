-- Cadastro estruturado; códigos estáveis, chaves permitidas e conservação dos
-- valores antigos não mapeáveis em coluna privada sem projeção de API/exportação.
CREATE FUNCTION registration_labels(field text) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
 SELECT CASE field
 WHEN 'marital_status' THEN '{"single":"Solteiro(a)","married":"Casado(a)","stable_union":"União estável","separated":"Separado(a)","divorced":"Divorciado(a)","widowed":"Viúvo(a)","other":"Outro"}'::jsonb
 WHEN 'education' THEN '{"none":"Sem escolaridade","elementary_incomplete":"Fundamental incompleto","elementary_complete":"Fundamental completo","secondary_incomplete":"Médio incompleto","secondary_complete":"Médio completo","technical":"Técnico","higher_incomplete":"Superior incompleto","higher_complete":"Superior completo","postgraduate":"Pós-graduação","masters":"Mestrado","doctorate":"Doutorado","other":"Outro"}'::jsonb
 END
$$;
CREATE FUNCTION registration_keys(team boolean) RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
 SELECT ARRAY['cpf','birth_date','mobile','landline','address','marital_status','partner','father','mother','education','occupation','workplace','photo'] ||
 CASE WHEN team THEN ARRAY['fee_cents','frequency'] ELSE ARRAY['emergency_name','emergency_phone','secondary_name','secondary_phone'] END
$$;
CREATE FUNCTION cpf_valid(value text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE total int; n int; i int; d int;
BEGIN
 IF value !~ '^[0-9]{11}$' OR value=repeat(left(value,1),11) THEN RETURN false; END IF;
 FOR n IN 9..10 LOOP
   total:=0;
   FOR i IN 1..n LOOP total:=total+substr(value,i,1)::int*(n+2-i); END LOOP;
   d:=total%11; d:=CASE WHEN d<2 THEN 0 ELSE 11-d END;
   IF substr(value,n+1,1)::int<>d THEN RETURN false; END IF;
 END LOOP;
 RETURN true;
END $$;
CREATE FUNCTION valid_civil_date(value text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE STRICT AS $$
BEGIN
 IF value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR left(value,4)='0000' THEN RETURN false; END IF;
 RETURN to_char(value::date,'YYYY-MM-DD')=value;
EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN RETURN false;
END $$;
CREATE FUNCTION registration_value_valid(field text, item jsonb, team boolean) RETURNS boolean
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
 WHEN 'frequency' THEN RETURN v IN ('Semanal','Quinzenal','Avulsa');
 WHEN 'address' THEN RETURN length(v)<=350;
 WHEN 'photo' THEN RETURN length(v)<=700000 AND v ~ '^data:image/webp;base64,[A-Za-z0-9+/]+=*$';
 ELSE RETURN length(v)<=120;
 END CASE;
END $$;
CREATE FUNCTION registration_public(data jsonb, team boolean) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT coalesce(jsonb_object_agg(key,value),'{}'::jsonb)
 FROM jsonb_each(data)
 WHERE key=ANY(registration_keys(team))
   AND (registration_value_valid(key,value,team)
        OR (key='cpf' AND jsonb_typeof(value)='string'))
$$;
CREATE FUNCTION registration_export_v1(data jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT coalesce(jsonb_object_agg(key, CASE
   WHEN key IN ('marital_status','education') THEN registration_labels(key)->(value#>>'{}')
   ELSE value END),'{}'::jsonb)
 FROM jsonb_each(registration_public(data,false)-'cpf'-'photo')
$$;
-- Recognize only exact legacy labels. A string matching no known label/code
-- is not "other"; preserve its original value privately for manual review.
CREATE FUNCTION registration_mapped(data jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT coalesce(jsonb_object_agg(item.key,coalesce(mapping.code,item.value)),'{}'::jsonb)
 FROM jsonb_each(data) item
 LEFT JOIN LATERAL (
   SELECT to_jsonb(key) AS code FROM jsonb_each(registration_labels(item.key))
   WHERE value=item.value
 ) mapping ON true
$$;
ALTER TABLE patients ADD COLUMN registration_legacy jsonb NOT NULL DEFAULT '{}';
ALTER TABLE team_invites ADD COLUMN registration_legacy jsonb NOT NULL DEFAULT '{}';
ALTER TABLE memberships ADD COLUMN registration_legacy jsonb NOT NULL DEFAULT '{}';

-- Retain noncanonical material in its exact original form. Keep any CPF
-- already assigned, even invalid; it cannot be inserted or replaced anew.
UPDATE patients SET registration_legacy=registration -
 ARRAY(SELECT key FROM jsonb_each(registration_mapped(registration)) WHERE key='cpf' OR registration_value_valid(key,value,false)),
 registration=registration_public(registration_mapped(registration),false) ||
 CASE WHEN registration?'cpf' THEN jsonb_build_object('cpf',registration->'cpf') ELSE '{}'::jsonb END;
UPDATE team_invites SET registration_legacy=registration -
 ARRAY(SELECT key FROM jsonb_each(registration_mapped(registration)) WHERE key='cpf' OR registration_value_valid(key,value,true)),
 registration=registration_public(registration_mapped(registration),true) ||
 CASE WHEN registration?'cpf' THEN jsonb_build_object('cpf',registration->'cpf') ELSE '{}'::jsonb END;
UPDATE memberships SET registration_legacy=team_registration -
 ARRAY(SELECT key FROM jsonb_each(registration_mapped(team_registration)) WHERE key='cpf' OR registration_value_valid(key,value,true)),
 team_registration=registration_public(registration_mapped(team_registration),true) ||
 CASE WHEN team_registration?'cpf' THEN jsonb_build_object('cpf',team_registration->'cpf') ELSE '{}'::jsonb END;

CREATE FUNCTION registration_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE data jsonb; previous jsonb:='{}'; item record; team boolean:=TG_TABLE_NAME<>'patients';
BEGIN
 data:=to_jsonb(NEW)->TG_ARGV[0];
 IF TG_OP='UPDATE' THEN previous:=to_jsonb(OLD)->TG_ARGV[0]; END IF;
 IF jsonb_typeof(data)<>'object' THEN
   RAISE EXCEPTION 'Cadastro inválido' USING ERRCODE='23514',CONSTRAINT='registration_domain';
 END IF;
 IF TG_OP='UPDATE' AND TG_TABLE_NAME='patients' AND previous?'cpf' AND previous->'cpf' IS DISTINCT FROM data->'cpf' THEN
   RAISE EXCEPTION 'CPF já informado' USING ERRCODE='23514',CONSTRAINT='patient_cpf_locked';
 END IF;
 FOR item IN SELECT key,value FROM jsonb_each(data) LOOP
   IF item.key='cpf' AND previous?'cpf' AND item.value=previous->'cpf' THEN CONTINUE; END IF;
   IF NOT registration_value_valid(item.key,item.value,team) THEN
     RAISE EXCEPTION 'Campo de cadastro inválido' USING ERRCODE='23514',CONSTRAINT='registration_domain';
   END IF;
 END LOOP;
 IF NOT team AND ((data?'emergency_name')<>(data?'emergency_phone') OR (data?'secondary_name')<>(data?'secondary_phone')) THEN
   -- A partially populated legacy pair, if present, is left untouched until
   -- explicitly corrected; a new or changed inconsistent pair is rejected.
   IF TG_OP='INSERT' OR data->'emergency_name' IS DISTINCT FROM previous->'emergency_name'
      OR data->'emergency_phone' IS DISTINCT FROM previous->'emergency_phone'
      OR data->'secondary_name' IS DISTINCT FROM previous->'secondary_name'
      OR data->'secondary_phone' IS DISTINCT FROM previous->'secondary_phone' THEN
     RAISE EXCEPTION 'Contato incompleto' USING ERRCODE='23514',CONSTRAINT='registration_domain';
   END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER registration_domain BEFORE INSERT OR UPDATE OF registration ON patients FOR EACH ROW EXECUTE FUNCTION registration_guard('registration');
CREATE TRIGGER registration_domain BEFORE INSERT OR UPDATE OF registration ON team_invites FOR EACH ROW EXECUTE FUNCTION registration_guard('registration');
CREATE TRIGGER registration_domain BEFORE INSERT OR UPDATE OF team_registration ON memberships FOR EACH ROW EXECUTE FUNCTION registration_guard('team_registration');
CREATE FUNCTION availability_windows_valid(windows jsonb, span int) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE w jsonb; start_time text; end_time text; last_end text:='';
BEGIN
 IF jsonb_typeof(windows)<>'array' THEN RETURN false; END IF;
 IF jsonb_array_length(windows)>12 THEN RETURN false; END IF;
 FOR w IN SELECT value FROM jsonb_array_elements(windows) ORDER BY value->>'start' LOOP
   IF jsonb_typeof(w)<>'object' THEN RETURN false; END IF;
   IF NOT (w?'start' AND w?'end') OR w-'start'-'end'<>'{}' OR
      jsonb_typeof(w->'start')<>'string' OR jsonb_typeof(w->'end')<>'string' THEN RETURN false; END IF;
   start_time:=w->>'start'; end_time:=w->>'end';
   IF start_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' OR
      end_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN RETURN false; END IF;
   IF start_time<last_end OR extract(epoch FROM end_time::time - start_time::time)<span*60 THEN RETURN false; END IF;
   last_end:=end_time;
 END LOOP;
 RETURN true;
END $$;
CREATE FUNCTION availability_rules_valid(weekly jsonb, exceptions jsonb, duration int, gap int, ver int) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE item record; e jsonb; last_date text:=''; d1 text; d2 text;
BEGIN
 IF weekly IS NULL OR exceptions IS NULL OR duration IS NULL OR gap IS NULL OR ver IS NULL OR
   jsonb_typeof(weekly)<>'object' OR jsonb_typeof(exceptions)<>'array' OR
   duration NOT BETWEEN 1 AND 1440 OR gap NOT BETWEEN 0 AND 1440 OR ver<1 THEN RETURN false; END IF;
 IF jsonb_array_length(exceptions)>120 THEN RETURN false; END IF;
 FOR item IN SELECT key,value FROM jsonb_each(weekly) LOOP
   IF item.key !~ '^[1-7]$' OR NOT availability_windows_valid(item.value,duration+gap) THEN RETURN false; END IF;
 END LOOP;
 FOR e IN SELECT value FROM jsonb_array_elements(exceptions) ORDER BY value->>'from' LOOP
   IF jsonb_typeof(e)<>'object' THEN RETURN false; END IF;
   IF NOT (e?'from' AND e?'to' AND e?'windows') OR e-'from'-'to'-'windows'<>'{}' OR
      jsonb_typeof(e->'from')<>'string' OR jsonb_typeof(e->'to')<>'string' THEN RETURN false; END IF;
   d1:=e->>'from'; d2:=e->>'to';
   IF NOT valid_civil_date(d1) OR NOT valid_civil_date(d2) OR d1>d2 OR d1<=last_date OR
      NOT availability_windows_valid(e->'windows',duration+gap) THEN RETURN false; END IF;
   last_date:=d2;
 END LOOP;
 RETURN true;
END $$;
DO $$
DECLARE invalid_count bigint;
BEGIN
 SELECT count(*) INTO invalid_count FROM availability
 WHERE NOT availability_rules_valid(weekly,exceptions,duration,gap,rules_version);
 IF invalid_count>0 THEN
   RAISE EXCEPTION 'Migração de horários: % regra(s) existente(s) inválida(s); revise antes de prosseguir. Nenhuma regra foi descartada.',invalid_count;
 END IF;
END $$;
ALTER TABLE availability ADD CONSTRAINT availability_rules_domain
 CHECK(availability_rules_valid(weekly,exceptions,duration,gap,rules_version));

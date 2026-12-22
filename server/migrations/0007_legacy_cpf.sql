-- Preserve the exact locked historical document, including malformed JSON
-- null, on unrelated updates. An explicit change remains visible to guard.
CREATE FUNCTION registration_merge(existing jsonb, patch jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT jsonb_strip_nulls(existing || patch) ||
 CASE WHEN existing?'cpf' AND NOT patch?'cpf'
 THEN jsonb_build_object('cpf',existing->'cpf') ELSE '{}'::jsonb END
$$;

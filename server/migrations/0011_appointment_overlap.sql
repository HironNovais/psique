-- Preserve historical sessions. Live scheduled intervals of the same
-- organization/professional cannot overlap, including independent SQL writers.
-- Explicitly serialize extension installation at database (not tenant/schema) scope.
SELECT pg_advisory_xact_lock(hashtextextended(current_database()||':psique-btree-gist-v1',0));
DO $$
DECLARE ext_schema text;
BEGIN
 SELECT n.nspname INTO ext_schema FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
 WHERE e.extname='btree_gist';
 IF ext_schema IS NULL THEN
   IF NOT EXISTS (SELECT FROM pg_available_extensions WHERE name='btree_gist') THEN
     RAISE EXCEPTION 'PostgreSQL precisa da extensão btree_gist disponível para migrar a agenda.';
   END IF;
   -- This schema is independent of the application schema (including disposable
   -- test schemas). Never install into an existing potentially writable schema.
   -- A DBA can install the trusted extension separately and grant USAGE if the
   -- migration role is not allowed to CREATE schemas/extensions in this database.
   CREATE SCHEMA psique_extensions;
   CREATE EXTENSION btree_gist WITH SCHEMA psique_extensions;
   ext_schema:='psique_extensions';
 END IF;
 IF NOT has_schema_privilege(ext_schema,'USAGE') OR NOT EXISTS (
   SELECT FROM pg_opclass o JOIN pg_namespace n ON n.oid=o.opcnamespace
   JOIN pg_am am ON am.oid=o.opcmethod
   JOIN pg_depend d ON d.classid='pg_opclass'::regclass AND d.objid=o.oid AND d.deptype='e' AND d.refclassid='pg_extension'::regclass
   JOIN pg_extension e ON e.oid=d.refobjid
   WHERE n.nspname=ext_schema AND o.opcname='gist_uuid_ops' AND o.opcintype='uuid'::regtype
     AND am.amname='gist' AND e.extname='btree_gist'
 ) THEN
   RAISE EXCEPTION 'Extensão btree_gist indisponível ao papel de migração; confira a instalação e USAGE do esquema.';
 END IF;

 -- Keep preflight and constraint addition under the same lock. Any inconsistent
 -- active legacy pair aborts this migration; no session is edited or canceled.
 LOCK TABLE appointments IN ACCESS EXCLUSIVE MODE;
 IF EXISTS (
   SELECT FROM appointments a JOIN appointments b
   ON a.psychologist_id=b.psychologist_id AND a.professional_id=b.professional_id
   AND a.id<b.id AND a.starts_at<b.ends_at AND b.starts_at<a.ends_at
   WHERE a.status='scheduled' AND b.status='scheduled'
 ) THEN
   RAISE EXCEPTION 'Há consultas agendadas sobrepostas no mesmo profissional; revise os conflitos históricos antes de migrar. Nenhum registro foi alterado.';
 END IF;
 EXECUTE format(
   'ALTER TABLE appointments ADD CONSTRAINT appointment_no_overlap EXCLUDE USING gist (psychologist_id %1$I.gist_uuid_ops WITH =, professional_id %1$I.gist_uuid_ops WITH =, tstzrange(starts_at,ends_at,''[)'') WITH &&) WHERE(status=''scheduled'')',
   ext_schema
 );
END $$;

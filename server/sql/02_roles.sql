-- Read-only role used by the fhirchat /sql endpoint. Password is passed in as :'pw'.
-- Run with: psql "$FHIRCHAT_URL" -v pw="<password>" -f 02_roles.sql
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fhir_reader') THEN
    CREATE ROLE fhir_reader LOGIN;
  END IF;
END $$;

ALTER ROLE fhir_reader WITH PASSWORD :'pw' LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION CONNECTION LIMIT 8;
ALTER ROLE fhir_reader SET default_transaction_read_only = on;
ALTER ROLE fhir_reader SET statement_timeout = '30s';
ALTER ROLE fhir_reader SET idle_in_transaction_session_timeout = '15s';
ALTER ROLE fhir_reader SET lock_timeout = '5s';
ALTER ROLE fhir_reader SET work_mem = '32MB';
ALTER ROLE fhir_reader SET search_path = fhir, public;
ALTER ROLE fhir_reader SET temp_file_limit = '512MB';

-- No other database, no other schema.
REVOKE ALL ON DATABASE fhirchat FROM PUBLIC;
GRANT CONNECT ON DATABASE fhirchat TO fhir_reader;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO fhir_reader;          -- for operators/extension functions only
REVOKE CREATE ON SCHEMA public FROM fhir_reader;

GRANT USAGE ON SCHEMA fhir TO fhir_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA fhir TO fhir_reader;
ALTER DEFAULT PRIVILEGES IN SCHEMA fhir GRANT SELECT ON TABLES TO fhir_reader;
REVOKE ALL ON SCHEMA fhirchat FROM fhir_reader;
REVOKE ALL ON ALL TABLES IN SCHEMA fhirchat FROM fhir_reader;

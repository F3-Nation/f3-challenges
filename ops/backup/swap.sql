-- First part of the swap. recover.sh runs this file, the restored dump and
-- reader-grants.sql as ONE transaction, so any error leaves the old data.
SET LOCAL lock_timeout = '15s';
SET LOCAL client_min_messages = warning;
SELECT set_config('ironclad.rows', :'rows', true) \g /dev/null
DO $$
DECLARE saved text := current_setting('ironclad.rows'); now_rows bigint;
BEGIN
  IF saved = 'missing' THEN RETURN; END IF;
  LOCK TABLE public.ledger_entry IN ACCESS EXCLUSIVE MODE;
  SELECT count(*) INTO now_rows FROM public.ledger_entry;
  IF now_rows <> saved::bigint THEN
    RAISE EXCEPTION 'someone logged since the live database was saved, run recover.sh again';
  END IF;
END $$;
DROP SCHEMA IF EXISTS public CASCADE;
DROP SCHEMA IF EXISTS drizzle CASCADE;
CREATE SCHEMA public;
ALTER SCHEMA public OWNER TO pg_database_owner;

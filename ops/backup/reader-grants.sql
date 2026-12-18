-- The nightly job's read-only access. Run again after a recovery.
GRANT USAGE ON SCHEMA public, drizzle TO backup_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public, drizzle TO backup_reader;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public, drizzle TO backup_reader;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO backup_reader;

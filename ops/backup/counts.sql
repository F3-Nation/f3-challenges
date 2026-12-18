-- One line per table: "rows: schema.table count". Leaves out the three tables
-- whose rows backup.sh does not dump.
SELECT format('SELECT %L || count(*) FROM %I.%I',
              format('rows: %s.%s ', schemaname, tablename), schemaname, tablename)
FROM pg_tables
WHERE schemaname IN ('public', 'drizzle')
  AND tablename NOT IN ('session', 'verification', 'rate_limit')
ORDER BY schemaname, tablename \gexec

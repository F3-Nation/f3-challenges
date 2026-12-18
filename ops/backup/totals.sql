-- Same answer on the live database and on the restored copy, because ledger
-- rows older than the cutoff can never change. Prints counts and a hash only.
WITH per_pax AS (
  SELECT season_id, pax_id, sum(points) AS points, count(*) AS entries
  FROM ledger_entry
  WHERE created_at <= :'cutoff'::timestamptz
  GROUP BY season_id, pax_id
)
SELECT count(*) AS pax_seasons,
       coalesce(sum(entries), 0) AS entries,
       coalesce(sum(points), 0) AS points,
       md5(coalesce(string_agg(
         concat_ws('|', season_id, pax_id, points, entries), ','
         ORDER BY season_id, pax_id), '')) AS totals_hash
FROM per_pax;

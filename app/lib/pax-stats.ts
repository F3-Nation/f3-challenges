// The counts on the stats row. Pure, so any page can use it.

/** The scorecard lines the stats row counts. Change them here only. */
export const Q_SLUG = "q";
export const FNG_SLUG = "fng";

export type StatRow = { isPost: boolean; slug: string | null; aoName: string | null };

/** The AOs posted at, A to Z, each once. */
export function aosPosted(rows: StatRow[]): string[] {
  const names = new Set(rows.flatMap((r) => (r.isPost && r.aoName ? [r.aoName] : [])));
  return [...names].sort((a, b) => a.localeCompare(b));
}

/** From live credits only. */
export function statsOf(rows: StatRow[]): { posts: number; qs: number; aos: number; fngs: number } {
  return {
    posts: rows.filter((r) => r.isPost).length,
    qs: rows.filter((r) => r.slug === Q_SLUG).length,
    aos: aosPosted(rows).length,
    fngs: rows.filter((r) => r.slug === FNG_SLUG).length,
  };
}

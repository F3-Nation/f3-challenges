import { FNG_SLUG, Q_SLUG, type statsOf } from "@/app/lib/pax-stats";

/**
 * Posts, Qs, AOs and FNGs this season, each a number over its word. `lines` holds
 * the slugs of the season's lines: Qs and FNGs show only when the season has one.
 */
export function StatsRow({ stats, lines }: { stats: ReturnType<typeof statsOf>; lines: string[] }) {
  const cells: [number, string][] = [
    [stats.posts, "post"],
    ...(lines.includes(Q_SLUG) ? [[stats.qs, "Q"] as [number, string]] : []),
    [stats.aos, "AO"],
    ...(lines.includes(FNG_SLUG) ? [[stats.fngs, "FNG"] as [number, string]] : []),
  ];
  return (
    <section aria-label="Season so far" className="border-b border-line pb-4">
      <ul className="flex flex-wrap">
        {cells.map(([n, word]) => (
          <li key={word} className="min-w-1/4 flex-1">
            <span className="block text-2xl font-black font-stretch-condensed tabular-nums">{n}</span>{" "}
            <span className="block text-sm text-ink-muted">{n === 1 ? word : `${word}s`}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

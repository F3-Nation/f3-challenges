import type { statsOf } from "@/app/lib/pax-stats";

/** Posts, Qs, AOs and FNGs this season, each a number over its word. */
export function StatsRow({ stats }: { stats: ReturnType<typeof statsOf> }) {
  const cells = [
    [stats.posts, "post"],
    [stats.qs, "Q"],
    [stats.aos, "AO"],
    [stats.fngs, "FNG"],
  ] as const;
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

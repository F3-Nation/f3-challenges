import { Medal } from "@phosphor-icons/react/dist/ssr";
import type { BoardRow } from "@/app/lib/board";
import type { Tier } from "@/db/schema";

/**
 * The public board: F3 name, points and tiers. Not routed yet. Every tier is
 * listed for every row as reached or not, in words as well as color, and the
 * top three get no special box.
 */
export function Board({ rows, tiers }: { rows: BoardRow[]; tiers: Tier[] }) {
  const ordered = [...tiers].sort((a, b) => a.points - b.points);
  if (rows.length === 0) return <p>Nobody has logged yet.</p>;
  return (
    <ol className="space-y-2">
      {rows.map((r) => (
        <li key={r.paxId} className="flex items-center gap-3 rounded-xl border border-slate-300 bg-white p-3">
          <span className="w-8 shrink-0 text-center text-lg font-black">{r.rank}</span>
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold">{r.name}</p>
            <ul className="mt-1 flex flex-wrap gap-x-3 text-sm">
              {ordered.map((t) => {
                const reached = r.points >= t.points;
                return (
                  <li key={t.name} className={`flex items-center gap-1 ${reached ? "font-semibold text-slate-900" : "text-slate-600"}`}>
                    <Medal size={16} weight={reached ? "fill" : "regular"} aria-hidden />
                    {t.name}: {reached ? "reached" : "not yet"}
                  </li>
                );
              })}
            </ul>
          </div>
          <span className="shrink-0 text-xl font-black">{r.points}</span>
        </li>
      ))}
    </ol>
  );
}

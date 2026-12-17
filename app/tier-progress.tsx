import { nextTier, tierOf } from "@/app/lib/board";
import type { Tier } from "@/db/schema";

/** Total points and the way to the next tier, in words and a bar. */
export function TierProgress({ total, tiers }: { total: number; tiers: Tier[] }) {
  const next = nextTier(total, tiers);
  const reached = tierOf(total, tiers);
  const top = Math.max(0, ...tiers.map((t) => t.points));
  return (
    <div>
      <p className="text-4xl font-black">
        {total}
        <span className="ml-1 text-base font-semibold text-slate-700">points</span>
      </p>
      <p className="mt-1 text-lg font-semibold">
        {next ? `${next.away} to ${next.name}` : reached ? `${reached} reached` : "Season total"}
      </p>
      {top > 0 && (
        <div
          role="progressbar"
          aria-label="Progress to the top tier"
          aria-valuemin={0}
          aria-valuemax={top}
          aria-valuenow={Math.min(total, top)}
          className="mt-2 h-3 overflow-hidden rounded-full bg-slate-200"
        >
          <div className="h-full bg-orange-700" style={{ width: `${Math.min(100, (total / top) * 100)}%` }} />
        </div>
      )}
    </div>
  );
}

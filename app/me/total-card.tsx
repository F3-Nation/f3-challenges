import { Medal } from "@phosphor-icons/react/dist/ssr";
import { longDay } from "@/app/lib/log-lines";
import { nextTier, tierOf, type Pace } from "@/app/lib/path";
import type { PathView } from "@/app/lib/path-view";
import type { Tier } from "@/db/schema";
import { setGoalAction } from "./actions";
import { CopyProgress } from "./copy-progress";

/** One encouraging line about the pace to the goal. It never compares with other PAX. */
function paceLine(pace: Pace, goal: string): string {
  switch (pace.kind) {
    case "before":
      return "The pace shows once the challenge opens.";
    case "reached":
      return `${goal} reached.`;
    case "weekly":
      return `About ${pace.perWeek} ${pace.perWeek === 1 ? "point" : "points"} a week from here gets you to ${goal}.`;
    case "final-week":
      return `${pace.gap} more by ${longDay(pace.by)} gets you to ${goal}.`;
    case "grace":
      return `${pace.gap} more logged by ${longDay(pace.lastDay)} gets you to ${goal}.`;
  }
}

// A form action returns nothing; a refusal only happens when the form was tampered with.
async function setGoal(form: FormData) {
  "use server";
  await setGoalAction(form);
}

/**
 * The top of My page: the total, the way up the tiers, and the goal. Always the
 * dark plate, in every theme. The tiers are the goal buttons, so the ladder is
 * drawn once.
 */
export function TotalCard({
  total,
  tiers,
  path,
  goalHeading,
  sentence,
}: {
  total: number;
  tiers: Tier[];
  path: PathView | null;
  goalHeading: string;
  sentence: string;
}) {
  const ladder = tiers.toSorted((a, b) => a.points - b.points);
  const top = ladder.at(-1)?.points ?? 0;
  const next = nextTier(total, tiers);
  const reached = tierOf(total, tiers);
  const goal = path?.goal;
  return (
    <section
      aria-label="Your total"
      className="theme-dark mb-6 mt-3 rounded-3xl border border-line bg-raised p-5 text-ink"
    >
      <div className="flex items-end justify-between gap-3">
        <p className="text-7xl font-black leading-none tracking-tight">
          {total}
          <span className="ml-2 text-base font-semibold tracking-normal text-ink-muted">points</span>
        </p>
        {reached && (
          <p className="flex items-center gap-1 font-bold text-gold">
            <Medal weight="fill" aria-hidden className="size-7 shrink-0" />
            {reached}
          </p>
        )}
      </div>
      <p className="mt-3 text-xl font-bold">
        {next ? `${next.away} to ${next.name}` : reached ? "Top tier reached" : "Season total"}
      </p>
      {top > 0 && (
        <div
          role="progressbar"
          aria-label="Progress to the top tier"
          aria-valuemin={0}
          aria-valuemax={top}
          aria-valuenow={Math.max(0, Math.min(total, top))}
          className="relative mt-3 h-4 overflow-hidden rounded-full bg-chip"
        >
          <div className="h-full bg-accent-ink" style={{ width: `${Math.max(0, Math.min(100, (total / top) * 100))}%` }} />
          {ladder.slice(0, -1).map((t) => (
            <span
              key={t.name}
              aria-hidden
              className="absolute inset-y-0 w-1 bg-raised"
              style={{ left: `${(t.points / top) * 100}%` }}
            />
          ))}
        </div>
      )}

      {goal && path.pace && (
        <>
          <h2 className="mt-5 text-sm font-semibold text-ink-muted">{goalHeading}</h2>
          <form action={setGoal} className="mt-2 flex flex-wrap gap-2">
            {ladder.map((t) => (
              <button
                key={t.name}
                name="tier"
                value={t.name}
                aria-pressed={t.name === goal.name}
                className="min-h-14 min-w-20 flex-1 rounded-xl border border-line-strong px-2 py-1 font-bold aria-pressed:border-accent aria-pressed:bg-accent aria-pressed:text-on-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
              >
                {t.name}
                <span className="block text-sm font-normal"> {t.points}</span>
              </button>
            ))}
          </form>
          <p data-pace aria-live="polite" className="mt-3">
            {paceLine(path.pace, goal.name)}
          </p>
        </>
      )}
      <CopyProgress sentence={sentence} />
    </section>
  );
}

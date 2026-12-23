import { longDay } from "@/app/lib/log-lines";
import type { Pace } from "@/app/lib/path";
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
 * The goal under the plate on Me. Always dark, in every theme. The tiers are the
 * goal buttons, so the ladder is drawn once.
 */
export function TotalCard({
  tiers,
  path,
  goalHeading,
  sentence,
}: {
  tiers: Tier[];
  path: PathView | null;
  goalHeading: string;
  sentence: string;
}) {
  const ladder = tiers.toSorted((a, b) => a.points - b.points);
  const goal = path?.goal;
  return (
    <section aria-label="Your goal" className="theme-dark mb-6 rounded-3xl border border-line bg-raised p-5 text-ink">
      {goal && path.pace && (
        <>
          <h2 className="text-sm font-semibold text-ink-muted">{goalHeading}</h2>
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

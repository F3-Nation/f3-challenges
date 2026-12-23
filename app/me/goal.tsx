import { paceLine } from "@/app/lib/path";
import type { PathView } from "@/app/lib/path-view";
import { setGoalAction } from "./actions";

// A form action returns nothing; a refusal only happens when the form was tampered with.
async function setGoal(form: FormData) {
  "use server";
  await setGoalAction(form);
}

/** The season's tiers as the goal buttons, and the pace to the one picked. */
export function Goal({ heading, path }: { heading: string; path: PathView }) {
  const { goal, pace } = path;
  if (!goal || !pace) return null;
  return (
    <section aria-label="Your goal" className="mt-8">
      <h2 className="text-xl">{heading}</h2>
      <form action={setGoal} className="mt-2 flex flex-wrap gap-2">
        {path.tiers
          .toSorted((a, b) => a.points - b.points)
          .map((t) => (
            <button
              key={t.name}
              name="tier"
              value={t.name}
              aria-pressed={t.name === goal.name}
              className="min-h-13 min-w-20 flex-1 rounded-lg border border-line-strong px-2 py-1 font-semibold leading-tight aria-pressed:border-ink aria-pressed:bg-chip aria-pressed:shadow-[inset_0_0_0_2px_var(--ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
            >
              {t.name}
              <span className="block text-sm font-normal"> {t.points}</span>
            </button>
          ))}
      </form>
      <p data-pace aria-live="polite" className="mt-2">
        {paceLine(pace, goal.name)}
      </p>
    </section>
  );
}

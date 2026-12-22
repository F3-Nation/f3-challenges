import Link from "next/link";
import { longDay, shortDay } from "@/app/lib/log-lines";
import type { Pace } from "@/app/lib/path";
import type { PathView } from "@/app/lib/path-view";
import { setGoalAction } from "./actions";

const HEADING = "text-sm font-bold uppercase tracking-wide text-ink-muted";
const LINK =
  "inline-flex min-h-11 items-center rounded-lg font-semibold text-accent-ink underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink";

/** One encouraging line about the pace to the goal. It never compares with other PAX. */
function paceLine(pace: Pace, goal: string): string {
  switch (pace.kind) {
    case "before":
      return "The pace shows once the challenge opens.";
    case "reached":
      return `${goal} reached.`;
    case "weekly":
      return `About ${pace.perWeek} points a week from here gets you to ${goal}.`;
    case "final-week":
      return `${pace.gap} more by ${longDay(pace.by)} gets you to ${goal}.`;
    case "grace":
      return `${pace.gap} more logged by ${longDay(pace.lastDay)} gets you to ${goal}.`;
  }
}

/** The path under the total on My page: days to log, the goal, and what is still open. */
export function PathCard({ path }: { path: PathView }) {
  const { phase, lastDay, recent, goal, tiers, pace, unclaimed } = path;

  // A form action returns nothing; a refusal only happens when the form was tampered with.
  async function setGoal(form: FormData) {
    "use server";
    await setGoalAction(form);
  }

  return (
    <section aria-label="Your path" className="mb-6 space-y-5">
      {phase === "closing" && (
        <p role="status" className="rounded-2xl border border-warn-line bg-warn-surface p-4 font-semibold text-warn-ink">
          Last day to log is {longDay(lastDay)}.
        </p>
      )}

      {phase !== "before" && recent && (
        <div>
          <h2 className={HEADING}>{recent.length > 0 ? "No post logged yet" : "This past week"}</h2>
          {recent.length > 0 ? (
            <>
              <ul className="mt-2 flex flex-wrap gap-2">
                {recent.map((day) => (
                  <li key={day}>
                    <Link
                      href={`/log?day=${day}`}
                      className="inline-flex min-h-11 items-center rounded-xl border border-line-strong bg-raised px-3 font-semibold text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
                    >
                      {shortDay(day)}
                    </Link>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-sm text-ink-muted">
                Rest days show here too. Tap a day you worked out to log it.
              </p>
            </>
          ) : (
            <p className="mt-2">Every day this past week has a post. Nice work.</p>
          )}
          <Link href="/log" className={`${LINK} mt-1`}>
            Earlier days
          </Link>
        </div>
      )}

      {goal && pace && (
        <div>
          <h2 className={HEADING}>Your goal</h2>
          <form action={setGoal} className="mt-2 flex flex-wrap gap-2">
            {tiers
              .toSorted((a, b) => a.points - b.points)
              .map((t) => (
                <button
                  key={t.name}
                  name="tier"
                  value={t.name}
                  aria-pressed={t.name === goal.name}
                  className="min-h-11 rounded-xl border border-line-strong bg-raised px-4 font-semibold text-ink aria-pressed:border-accent aria-pressed:bg-accent aria-pressed:text-on-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
                >
                  {t.name}
                </button>
              ))}
          </form>
          <p data-pace aria-live="polite" className="mt-2 font-semibold">
            {paceLine(pace, goal.name)}
          </p>
        </div>
      )}

      {unclaimed.rows.length > 0 && (
        <div>
          <h2 className={HEADING}>Points still open</h2>
          <ul className="mt-2 space-y-2">
            {unclaimed.rows.map((r) => (
              <li key={r.id} className="rounded-xl border border-line bg-raised p-3">
                <p className="font-semibold">
                  {r.name}
                  {r.points !== null ? `: ${r.points} points` : ""}
                </p>
                {r.progress && <p className="text-sm text-ink-muted">{r.progress}</p>}
                <Link
                  href={`/log?day=${r.openDay}`}
                  aria-label={`Log it for ${shortDay(r.openDay)}: ${r.name}`}
                  className={LINK}
                >
                  Log it for {shortDay(r.openDay)}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* In the grace days there is no day left to remind about. */}
      {phase !== "closing" && (
        <a href="/reminder.ics" className={LINK}>
          Add a daily reminder to your calendar
        </a>
      )}
    </section>
  );
}

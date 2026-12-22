import Link from "next/link";
import { Check, Plus } from "@phosphor-icons/react/dist/ssr";
import type { AwardProgress } from "@/app/lib/awards";
import { longDay, shortDay } from "@/app/lib/log-lines";
import type { WeekDay } from "@/app/lib/path";
import type { PathView } from "@/app/lib/path-view";
import type { SiteCopy } from "@/app/lib/site-copy";

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink";
const CELL = "flex h-12 w-full items-center justify-center rounded-xl";

const SAID: Record<WeekDay["state"], string> = {
  posted: "post logged",
  open: "no post logged",
  today: "no post logged yet",
  later: "still to come",
  off: "outside the challenge",
};

function Day({ day, state }: WeekDay) {
  const letter = shortDay(day).slice(0, 3);
  const mark =
    state === "posted" ? (
      <span className={`${CELL} bg-ok-line text-ok-surface`}>
        <Check size={22} weight="bold" aria-hidden />
      </span>
    ) : state === "open" || state === "today" ? (
      <Link
        // Today is what /log opens on by itself.
        href={state === "today" ? "/log" : `/log?day=${day}`}
        aria-label={`Log ${shortDay(day)}, ${SAID[state]}`}
        className={`${CELL} border-2 ${FOCUS} ${
          state === "today" ? "border-accent bg-accent-surface text-accent-ink" : "border-line-strong text-ink"
        }`}
      >
        <Plus size={20} weight="bold" aria-hidden />
      </Link>
    ) : (
      <span className={`${CELL} bg-sunken`} />
    );
  return (
    <li className="min-w-0 flex-1 text-center text-xs font-semibold text-ink-muted">
      <span aria-hidden className="mb-1 block">
        {letter}
      </span>
      {mark}
      {state !== "open" && state !== "today" && (
        <span className="sr-only">
          {shortDay(day)}, {SAID[state]}
        </span>
      )}
    </li>
  );
}

/** Days with no post, each a link that opens /log on it. */
function DayLinks({ days }: { days: string[] }) {
  return (
    <ul className="flex flex-wrap gap-2">
      {days.map((day) => (
        <li key={day}>
          <Link
            href={`/log?day=${day}`}
            className={`inline-flex min-h-11 items-center rounded-xl border border-line-strong px-3 font-semibold ${FOCUS}`}
          >
            {shortDay(day)}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/**
 * This week, day by day, over the awards it counts toward. The strip shows
 * which days the 6 Pack line counted, and a day that is missing is one tap from
 * being logged. In the grace days it lists the season's last open days instead.
 */
export function WeekCard({
  path,
  progress,
  copy,
}: {
  path: PathView;
  progress: AwardProgress | null;
  copy: SiteCopy["me"];
}) {
  const { phase, week, recent, lastDay } = path;
  const awards = [progress?.sixPack, progress?.gauntlet].filter((l) => typeof l === "string");
  const open = phase === "open";
  // Days of the past seven the strip does not show.
  const older = open ? (recent ?? []).filter((d) => d < week[0].day) : (recent ?? []);
  if (phase === "before" && !awards.length) return null;
  const hint = recent && (
    <p className="mt-2 text-sm text-ink-muted">{recent.length > 0 ? copy.restDays : copy.allPosted}</p>
  );
  return (
    <section aria-label="Your week" className="mb-6 rounded-2xl border border-line bg-raised p-4">
      {phase === "closing" && (
        <>
          <p role="status" className="font-semibold text-warn-ink">
            Last day to log is {longDay(lastDay)}.
          </p>
          {older.length > 0 && (
            <>
              <h2 className="mb-2 mt-3 text-lg font-black">No post logged</h2>
              <DayLinks days={older} />
            </>
          )}
          {hint}
        </>
      )}
      {open && (
        <>
          <h2 className="text-lg font-black">This week</h2>
          <ol className="mt-2 flex gap-1.5">
            {week.map((d) => (
              <Day key={d.day} {...d} />
            ))}
          </ol>
          {hint}
          {older.length > 0 && (
            <details className="mt-1">
              <summary className={`flex min-h-11 cursor-pointer items-center text-sm font-semibold underline underline-offset-2 ${FOCUS}`}>
                {older.length} earlier {older.length === 1 ? "day" : "days"} with no post
              </summary>
              <DayLinks days={older} />
            </details>
          )}
        </>
      )}
      {awards.length > 0 && (
        <section aria-label={copy.awards} className={open ? "mt-3 border-t border-line pt-3" : ""}>
          <h3 className="text-sm font-semibold text-ink-muted">{copy.awards}</h3>
          <ul className="mt-1 space-y-1">
            {awards.map((line) => {
              const [label, ...rest] = line.split(": ");
              return (
                <li key={label}>
                  <span className="font-semibold">{label}:</span> {rest.join(": ")}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </section>
  );
}

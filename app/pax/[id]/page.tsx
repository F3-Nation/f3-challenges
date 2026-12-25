import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { shortDay } from "@/app/lib/log-lines";
import { wingFill } from "@/app/lib/path";
import { activePax, currentPax } from "@/app/lib/pax-session";
import { loadPaxPage, viewerPoints, type PaxEntry } from "@/app/lib/pax-view";
import { gapLine, placeOf } from "@/app/lib/place";
import { isPinned } from "@/app/lib/pins";
import { lineSlugs, seasonForPax } from "@/app/lib/season";
import { notesOnlyFor } from "@/app/lib/privacy";
import { BackLink } from "@/app/back-link";
import { Frame } from "@/app/frame";
import { PinButton } from "@/app/pax/pin-button";
import { AoList } from "@/app/me/ao-list";
import { Plate } from "@/app/plate";
import { StatsRow } from "@/app/stats-row";
import { getDb } from "@/db/client";

// The title never names a PAX.
export const metadata: Metadata = {
  title: "PAX",
  robots: { index: false, follow: false },
};

/** How many days of activity show before the rest folds away. */
const RECENT_SHOWN = 6;

export default async function OtherPax({ params }: { params: Promise<{ id: string }> }) {
  const me = await activePax();
  if (!me) {
    if (!(await currentPax())) redirect("/connect");
    notFound(); // waiting for approval
  }
  const { id } = await params;
  if (id === me.id) redirect("/me");
  const db = getDb();
  const them = await loadPaxPage(db, me.id, id);
  // Missing, hidden and waiting all answer alike, so nobody can tell which.
  if (!them) notFound();
  const [mine, pinned, lines] = await Promise.all([
    viewerPoints(db, me.id),
    isPinned(db, me.id, them.id),
    seasonForPax(db).then((s) => (s ? lineSlugs(db, s.id) : [])),
  ]);

  const byDay = new Map<string, PaxEntry[]>();
  for (const entry of them.entries) byDay.set(entry.day, [...(byDay.get(entry.day) ?? []), entry]);
  const days = [...byDay];
  const older = days.slice(RECENT_SHOWN);
  const gap = gapLine(them.points, mine);
  const logged = days.length > 0;

  return (
    <Frame tab="board" here={`/pax/${them.id}`} crest={wingFill(mine, them.tiers)} wide>
      <BackLink href="/board">Back to Board</BackLink>
      <Plate
        label="Their total"
        title={them.name}
        value={them.points}
        line={
          them.rank
            ? [placeOf(them.rank), them.tier].filter(Boolean).join(", ")
            : logged
              ? "Not on the Board"
              : "No points yet"
        }
        fill={wingFill(them.points, them.tiers)}
      />
      {gap && <p className="mb-4 font-semibold">{gap}</p>}
      <PinButton key={them.id} paxId={them.id} name={them.name} pinned={pinned} />
      <div
        className={
          logged
            ? "min-[1200px]:grid min-[1200px]:grid-cols-[minmax(0,520px)_minmax(0,1fr)] min-[1200px]:items-start min-[1200px]:gap-x-12"
            : "max-w-[560px]"
        }
      >
        {logged && (
          <div className="mb-8">
            <StatsRow stats={them.stats} lines={lines} />
            {them.aoNames.length > 0 && <AoList title="AOs posted at" posted={them.aoNames} toGo={null} />}
          </div>
        )}
        <section>
          <h2 className="text-xl">Activity</h2>
          {!logged && <p className="mt-2">Nothing logged yet.</p>}
          {days.slice(0, RECENT_SHOWN).map(([day, entries]) => (
            <Day key={day} day={day} entries={entries} />
          ))}
          {older.length > 0 && (
            <details className="mt-3">
              <summary className="flex min-h-11 cursor-pointer items-center font-semibold underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink">
                Show {older.length} earlier {older.length === 1 ? "day" : "days"}
              </summary>
              {older.map(([day, entries]) => (
                <Day key={day} day={day} entries={entries} />
              ))}
            </details>
          )}
          <p className="mt-4 text-sm text-ink-muted wrap-anywhere">{notesOnlyFor(them.name)}</p>
        </section>
      </div>
    </Frame>
  );
}

/** One day of another PAX's activity. There is nothing to tap. */
function Day({ day, entries }: { day: string; entries: PaxEntry[] }) {
  return (
    <section className="mt-4">
      <h3 className="text-sm font-semibold text-ink-muted">{shortDay(day)}</h3>
      <ul>
        {entries.map((e, i) => (
          <li key={i} className="flex min-h-14 flex-wrap items-center gap-x-2 border-b border-line py-1.5">
            <p className="min-w-[min(100%,6.5rem)] flex-1 font-semibold wrap-anywhere">
              {e.name}
              {e.aoName ? `, ${e.aoName}` : ""}
            </p>
            <span className="ml-auto shrink-0 pr-2 font-bold tabular-nums">
              {e.amount ?? `${e.points >= 0 ? "+" : ""}${e.points}`}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { awardProgress } from "@/app/lib/awards";
import { NewDayCheck } from "@/app/log/new-day-check";
import { loadCopy } from "@/app/lib/load-copy";
import { shortDay } from "@/app/lib/log-lines";
import { loadHistory, type HistoryRow } from "@/app/lib/log-view";
import { GOAL_COOKIE, progressSentence } from "@/app/lib/path";
import { loadPathView } from "@/app/lib/path-view";
import { seasonPhase } from "@/app/lib/dates";
import { currentPax } from "@/app/lib/pax-session";
import { Nav } from "@/app/nav";
import { ThemeSwitch } from "@/app/theme-switch";
import { getDb } from "@/db/client";
import { History, HistoryUndo } from "./history";
import { OpenPoints } from "./open-points";
import { TotalCard } from "./total-card";
import { WeekCard } from "./week-card";

export const metadata: Metadata = {
  title: "My page | Iron Clad 2027",
  robots: { index: false, follow: false },
};

/** How many days of history show before the rest folds away. */
const RECENT_SHOWN = 4;

export default async function Me() {
  const who = await currentPax();
  if (!who) redirect("/connect");
  const db = getDb();
  const goalCookie = (await cookies()).get(GOAL_COOKIE)?.value;
  const [history, path, { me: copy }] = await Promise.all([
    loadHistory(db, who.id),
    loadPathView(db, who.id, goalCookie),
    loadCopy(),
  ]);
  // This week and this month mean nothing once the season's last day has passed.
  const progress =
    history && history.today <= history.endsOn ? await awardProgress(db, who.id, history.seasonId, history.today) : null;

  const byDay = new Map<string, HistoryRow[]>();
  // What a PAX undid is their own doing. What anyone else undid stays, to say why the total dropped.
  const shown = history?.rows.filter((r) => r.voidedBy !== "you") ?? [];
  for (const row of shown) byDay.set(row.day, [...(byDay.get(row.day) ?? []), row]);
  const days = [...byDay];
  const older = days.slice(RECENT_SHOWN);

  return (
    <main className="mx-auto max-w-md p-4 pb-12 has-data-notice:pb-28 md:max-w-3xl md:px-8 lg:max-w-6xl">
      <Nav current="/me" />
      <h1 className="text-2xl font-black">{who.name}</h1>
      {!history ? (
        <p className="mt-2">No challenge is open right now.</p>
      ) : (
        <NewDayCheck today={history.today} timezone={history.timezone}>
          <div className="lg:grid lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)] lg:items-start lg:gap-10">
            {/* From lg the column stays put, and scrolls by itself when the window is too short for it. */}
            <div className="lg:sticky lg:top-4 lg:-mx-1 lg:max-h-[calc(100dvh-2rem)] lg:overflow-y-auto lg:px-1">
              <TotalCard
                total={history.total}
                tiers={history.tiers}
                path={path}
                goalHeading={copy.goal}
                sentence={progressSentence({
                  seasonName: history.seasonName,
                  total: history.total,
                  tiers: history.tiers,
                  final: seasonPhase(history, history.today) === "ended",
                })}
              />
              {path && <WeekCard path={path} progress={progress} copy={copy} />}
            </div>
            <div className="lg:mt-3">
              <History heading={copy.history}>
                {days.length === 0 && <p className="mt-2">{copy.historyEmpty}</p>}
                {days.slice(0, RECENT_SHOWN).map(([day, rows]) => (
                  <HistoryDay key={day} day={day} rows={rows} />
                ))}
                {older.length > 0 && (
                  <details className="mt-3">
                    <summary className="flex min-h-11 cursor-pointer items-center font-semibold underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ink">
                      {older.length} earlier {older.length === 1 ? "day" : "days"}
                    </summary>
                    {older.map(([day, rows]) => (
                      <HistoryDay key={day} day={day} rows={rows} />
                    ))}
                  </details>
                )}
              </History>
              {path && <OpenPoints unclaimed={path.unclaimed} heading={copy.openPoints} />}
            </div>
          </div>
        </NewDayCheck>
      )}
      <div className="mt-8 border-t border-line pt-4 lg:max-w-sm">
        <ThemeSwitch />
        {/* In the grace days there is no day left to remind about. */}
        {path && path.phase !== "closing" && (
          <a
            href="/reminder.ics"
            className="mt-2 inline-flex min-h-11 items-center rounded-lg font-semibold text-accent-ink underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
          >
            {copy.reminder}
          </a>
        )}
      </div>
    </main>
  );
}

/** One day of the history: its entries in one box, each with its Undo while it may still be undone. */
function HistoryDay({ day, rows }: { day: string; rows: HistoryRow[] }) {
  return (
    <section className="mt-3 xl:grid xl:grid-cols-[8rem_minmax(0,1fr)] xl:gap-4">
      <h3 className="text-sm font-semibold text-ink-muted xl:pt-3">{shortDay(day)}</h3>
      <ul className="mt-1 divide-y divide-line rounded-xl border border-line bg-raised xl:mt-0">
        {rows.map((r) => (
          <li key={r.id} className="flex min-h-12 flex-wrap items-center gap-x-2 py-1 pl-3 pr-1">
            <div className="min-w-0 flex-1 wrap-anywhere">
              <p className={`font-semibold ${r.voidedBy ? "text-ink-muted line-through" : ""}`}>
                {r.name}
                {r.aoName ? `, ${r.aoName}` : ""}
              </p>
              {r.note && <p className="text-sm text-ink-muted">Note: {r.note}</p>}
              {r.voidedBy && <p className="text-sm font-semibold text-ink-muted">Undone by {r.voidedBy}</p>}
            </div>
            <span className={`shrink-0 pr-2 font-bold tabular-nums ${r.voidedBy ? "text-ink-muted line-through" : ""}`}>
              {r.amount ?? `${r.points >= 0 ? "+" : ""}${r.points}`}
            </span>
            {r.canUndo && (
              <HistoryUndo
                entryId={r.id}
                what={[r.name, r.aoName, r.amount, r.note, shortDay(day)].filter(Boolean).join(", ")}
              />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

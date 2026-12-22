import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { awardProgress, type AwardProgress } from "@/app/lib/awards";
import { NewDayCheck } from "@/app/log/new-day-check";
import { UndoButton } from "@/app/log/undo-button";
import { loadCopy } from "@/app/lib/load-copy";
import { shortDay } from "@/app/lib/log-lines";
import { loadHistory, type HistoryRow } from "@/app/lib/log-view";
import { GOAL_COOKIE, progressSentence } from "@/app/lib/path";
import { loadPathView } from "@/app/lib/path-view";
import { seasonPhase } from "@/app/lib/dates";
import { currentPax } from "@/app/lib/pax-session";
import { Nav } from "@/app/nav";
import { ThemeSwitch } from "@/app/theme-switch";
import { TierProgress } from "@/app/tier-progress";
import { getDb } from "@/db/client";
import { CopyProgress } from "./copy-progress";
import { PathCard } from "./path-card";

export const metadata: Metadata = {
  title: "My page | Iron Clad 2027",
  robots: { index: false, follow: false },
};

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
  for (const row of history?.rows ?? []) byDay.set(row.day, [...(byDay.get(row.day) ?? []), row]);

  return (
    <main className="mx-auto max-w-md p-4 pb-12 md:max-w-3xl md:px-8 lg:max-w-6xl">
      <Nav current="/me" />
      <h1 className="text-2xl font-black">{who.name}</h1>
      {!history ? (
        <p className="mt-2">No challenge is open right now.</p>
      ) : (
        <NewDayCheck today={history.today} timezone={history.timezone}>
          <div className="lg:grid lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)] lg:items-start lg:gap-10">
            <div className="lg:sticky lg:top-4">
              <section aria-label="Your total" className="mb-6 mt-3 rounded-2xl bg-sunken p-4">
                <TierProgress total={history.total} tiers={history.tiers} />
                <CopyProgress
                  sentence={progressSentence({
                    seasonName: history.seasonName,
                    total: history.total,
                    tiers: history.tiers,
                    final: seasonPhase(history, history.today) === "ended",
                  })}
                />
              </section>
              {path && <PathCard path={path} copy={copy} />}
              {progress && <OnTheWay progress={progress} heading={copy.awards} />}
            </div>
            <div className="lg:mt-3">
              <h2 className="text-sm font-bold uppercase tracking-wide text-ink-muted">{copy.history}</h2>
              {byDay.size === 0 && <p className="mt-2">{copy.historyEmpty}</p>}
              {[...byDay].map(([day, rows]) => (
                <section key={day} className="mt-4 xl:grid xl:grid-cols-[8rem_minmax(0,1fr)] xl:gap-4">
                  <h3 className="font-bold xl:pt-3">{shortDay(day)}</h3>
                  <ul className="mt-1 space-y-2 xl:mt-0">
                    {rows.map((r) => (
                      <li key={r.id} className="rounded-xl border border-line bg-raised p-3">
                        <div className="flex items-start gap-3">
                          <div className="min-w-0 flex-1">
                            <p className={`font-semibold ${r.voidedBy ? "text-ink-muted line-through" : ""}`}>
                              {r.name}
                              {r.aoName ? `, ${r.aoName}` : ""}
                              <span className="ml-2 font-normal">
                                {r.amount ?? `${r.points >= 0 ? "+" : ""}${r.points}`}
                              </span>
                            </p>
                            {r.note && <p className="text-sm text-ink-muted">Note: {r.note}</p>}
                            {r.voidedBy && <p className="text-sm font-semibold text-ink-muted">Undone by {r.voidedBy}</p>}
                          </div>
                          {r.canUndo && (
                            <UndoButton
                              entryId={r.id}
                              what={[r.name, r.aoName, r.amount, r.note, shortDay(day)].filter(Boolean).join(", ")}
                            />
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          </div>
        </NewDayCheck>
      )}
      <div className="mt-8 lg:max-w-sm">
        <ThemeSwitch />
      </div>
    </main>
  );
}

/** The 6 Pack and the Gauntlet, worked out from posts, as they stand today. */
function OnTheWay({ progress: { sixPack, gauntlet }, heading }: { progress: AwardProgress; heading: string }) {
  const lines = [sixPack, gauntlet].filter((l): l is string => l !== null);
  if (!lines.length) return null;
  return (
    <section aria-label={heading} className="mb-6 rounded-2xl border border-line bg-raised p-4">
      <h2 className="text-sm font-bold uppercase tracking-wide text-ink-muted">{heading}</h2>
      <ul className="mt-2 space-y-1">
        {lines.map((line) => {
          const [label, ...rest] = line.split(": ");
          return (
            <li key={label}>
              <span className="font-semibold">{label}:</span> {rest.join(": ")}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

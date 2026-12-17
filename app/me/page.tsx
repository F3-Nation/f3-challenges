import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { NewDayCheck } from "@/app/log/new-day-check";
import { UndoButton } from "@/app/log/undo-button";
import { shortDay } from "@/app/lib/log-lines";
import { loadHistory, type HistoryRow } from "@/app/lib/log-view";
import { currentPax } from "@/app/lib/pax-session";
import { Nav } from "@/app/nav";
import { TierProgress } from "@/app/tier-progress";
import { getDb } from "@/db/client";

export const metadata: Metadata = {
  title: "My page | Iron Clad 2027",
  robots: { index: false, follow: false },
};

export default async function Me() {
  const who = await currentPax();
  if (!who) redirect("/connect");
  const history = await loadHistory(getDb(), who.id);

  const byDay = new Map<string, HistoryRow[]>();
  for (const row of history?.rows ?? []) byDay.set(row.day, [...(byDay.get(row.day) ?? []), row]);

  return (
    <main className="mx-auto max-w-md p-4 pb-12">
      <Nav current="/me" />
      <h1 className="text-2xl font-black">{who.name}</h1>
      {!history ? (
        <p className="mt-2">No challenge is open right now.</p>
      ) : (
        <NewDayCheck today={history.today} timezone={history.timezone}>
          <section aria-label="Your total" className="mb-6 mt-3 rounded-2xl bg-slate-100 p-4">
            <TierProgress total={history.total} tiers={history.tiers} />
          </section>
          <h2 className="text-sm font-bold uppercase tracking-wide text-slate-700">Your history</h2>
          {byDay.size === 0 && <p className="mt-2">Nothing logged yet.</p>}
          {[...byDay].map(([day, rows]) => (
            <section key={day} className="mt-4">
              <h3 className="font-bold">{shortDay(day)}</h3>
              <ul className="mt-1 space-y-2">
                {rows.map((r) => (
                  <li key={r.id} className="rounded-xl border border-slate-300 bg-white p-3">
                    <div className="flex items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <p className={`font-semibold ${r.voidedBy ? "text-slate-600 line-through" : ""}`}>
                          {r.name}
                          {r.aoName ? `, ${r.aoName}` : ""}
                          <span className="ml-2 font-normal">
                            {r.points >= 0 ? "+" : ""}
                            {r.points}
                          </span>
                        </p>
                        {r.note && <p className="text-sm text-slate-700">Note: {r.note}</p>}
                        {r.voidedBy && <p className="text-sm font-semibold text-slate-700">Undone by {r.voidedBy}</p>}
                      </div>
                      {r.canUndo && <UndoButton entryId={r.id} />}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </NewDayCheck>
      )}
    </main>
  );
}

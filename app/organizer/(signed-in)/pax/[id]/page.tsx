import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ADJUST_MAX } from "@/app/lib/adjust";
import { requireOrganizer } from "@/app/lib/auth";
import { gauntletWaiting, insteadText, monthName, voidPreview } from "@/app/lib/awards";
import { localToday } from "@/app/lib/dates";
import { totals } from "@/app/lib/ledger";
import { shortDay } from "@/app/lib/log-lines";
import { loadLoggable, loadPaxHistory, organizerSeason } from "@/app/lib/organizer-view";
import { getDb } from "@/db/client";
import { ao, pax } from "@/db/schema";
import { adjustAction, logForPaxAction, renameAction, setStatusAction } from "../../actions";
import { NewLink } from "../../new-link";
import { OrgForm, field, labelClass } from "../../org-form";
import { VoidControl } from "../../void-control";

export const metadata: Metadata = {
  title: "PAX | Iron Clad 2027",
  robots: { index: false, follow: false },
};

export default async function OnePax({ params }: { params: Promise<{ id: string }> }) {
  await requireOrganizer();
  const { id } = await params;
  const db = getDb();
  const [who] = await db.select().from(pax).where(eq(pax.id, id));
  if (!who) notFound();
  const s = await organizerSeason(db);
  const [history, loggable, aos, total, waiting] = s
    ? await Promise.all([
        loadPaxHistory(db, id, s.id),
        loadLoggable(db, s.id),
        db.select().from(ao).where(eq(ao.active, true)).orderBy(ao.name),
        totals(db, s.id, [id]),
        gauntletWaiting(db, id, s.id),
      ])
    : [[], [], [], [], null];
  // For each 6 Pack or Gauntlet the evaluator paid: what would pay in its place
  // if an organizer voided it. One at a time, each in a rolled-back transaction.
  const instead = new Map<string, string>();
  for (const r of history)
    if (r.canVoid && r.kind === "credit" && r.source === "evaluator") {
      const text = insteadText(await voidPreview(db, r.id), "will");
      if (text) instead.set(r.id, text);
    }
  // Today, but never past the season's last day: after it ends, organizers
  // still correct it during the backfill week. Never before its first day.
  const today = s ? [localToday(s.timezone), s.endsOn].sort()[0] : "";
  const day = s && today < s.startsOn ? s.startsOn : today;
  const points = total.at(0)?.points ?? 0;

  return (
    <main>
      <p>
        <Link href="/organizer" className="inline-flex min-h-11 items-center font-semibold underline">
          Roster
        </Link>
      </p>
      <h1 className="text-2xl font-black">{who.name}</h1>
      <p className="text-slate-700">
        {s ? `${points} points in ${s.name}. ` : ""}Status: {who.status}.
      </p>
      {waiting && (
        <p role="status" className="mt-3 rounded-xl border-2 border-amber-700 bg-amber-50 p-3 text-amber-950">
          {who.name} finished the Gauntlet in {monthName(waiting.month)}, but has a Modified Gauntlet given by hand, so the
          Gauntlet is not paid on top of it. To pay the Gauntlet instead, void the Modified Gauntlet below. The Gauntlet
          then pays on its own.
        </p>
      )}

      <section aria-labelledby="link" className="mt-6">
        <h2 id="link" className="text-lg font-bold">
          Link
        </h2>
        <p className="mb-2 text-sm text-slate-700">
          A new link ends the old one and signs out every phone that used it. Use it when a link is lost or forwarded.
        </p>
        <NewLink paxId={who.id} name={who.name} />
      </section>

      <section aria-labelledby="details" className="mt-6">
        <h2 id="details" className="text-lg font-bold">
          Name and status
        </h2>
        <OrgForm action={renameAction} label="Rename" className="mt-2 space-y-3">
          <input type="hidden" name="paxId" value={who.id} />
          <label htmlFor="name" className={labelClass}>
            F3 name
          </label>
          <input id="name" name="name" defaultValue={who.name} className={field} />
        </OrgForm>
        <OrgForm action={setStatusAction} label="Set status" className="mt-4 space-y-3">
          <input type="hidden" name="paxId" value={who.id} />
          <label htmlFor="status" className={labelClass}>
            Status (hidden PAX are off the board and cannot sign in)
          </label>
          <select id="status" name="status" defaultValue={who.status} className={field}>
            <option value="active">Active</option>
            <option value="pending">Pending</option>
            <option value="hidden">Hidden</option>
          </select>
        </OrgForm>
      </section>

      {s && (
        <>
          <section aria-labelledby="adjust" className="mt-6">
            <h2 id="adjust" className="text-lg font-bold">
              Add or take away points
            </h2>
            <OrgForm action={adjustAction} label="Save correction" className="mt-2 space-y-3" clearOnSave>
              <input type="hidden" name="paxId" value={who.id} />
              {/* A choice, not a minus sign: the iPhone number pad has no minus key. */}
              <fieldset className="space-y-1">
                <legend className={labelClass}>Add or take away</legend>
                <label className="flex min-h-11 items-center gap-2 font-semibold">
                  <input type="radio" name="direction" value="add" required className="size-6" />
                  Add points
                </label>
                <label className="flex min-h-11 items-center gap-2 font-semibold">
                  <input type="radio" name="direction" value="take" required className="size-6" />
                  Take points away
                </label>
              </fieldset>
              <label htmlFor="points" className={labelClass}>
                Points, from 1 to {ADJUST_MAX}
              </label>
              <input id="points" name="points" inputMode="numeric" className={field} />
              <label htmlFor="adjust-day" className={labelClass}>
                Date
              </label>
              <input id="adjust-day" name="day" type="date" min={s.startsOn} max={day} defaultValue={day} className={field} />
              <label htmlFor="adjust-note" className={labelClass}>
                Reason
              </label>
              <input id="adjust-note" name="note" className={field} />
            </OrgForm>
          </section>

          <section aria-labelledby="log" className="mt-6">
            <h2 id="log" className="text-lg font-bold">
              Log for {who.name}
            </h2>
            <p className="text-sm text-slate-700">Any date in the season, with no seven day limit.</p>
            <OrgForm action={logForPaxAction} label="Log it" className="mt-2 space-y-3" clearOnSave>
              <input type="hidden" name="paxId" value={who.id} />
              <label htmlFor="log-activity" className={labelClass}>
                Challenge
              </label>
              <select id="log-activity" name="activityId" className={field}>
                {loggable.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.unit ? `${a.name}, in ${a.unit}` : a.name}
                  </option>
                ))}
              </select>
              <label htmlFor="log-ao" className={labelClass}>
                AO, for lines that ask for one
              </label>
              <select id="log-ao" name="aoId" className={field}>
                <option value="">No AO</option>
                {aos.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              <label htmlFor="log-day" className={labelClass}>
                Date
              </label>
              <input id="log-day" name="day" type="date" min={s.startsOn} max={day} defaultValue={day} className={field} />
              <label htmlFor="log-amount" className={labelClass}>
                Amount, for lines that add up to a target
              </label>
              <input id="log-amount" name="amount" inputMode="decimal" autoComplete="off" className={field} />
              <label htmlFor="log-note" className={labelClass}>
                Note, for lines that need one
              </label>
              <input id="log-note" name="note" className={field} />
            </OrgForm>
          </section>
        </>
      )}

      <section aria-labelledby="history" className="mt-6">
        <h2 id="history" className="text-lg font-bold">
          History
        </h2>
        {history.length === 0 && <p className="mt-2">Nothing logged yet.</p>}
        <ul className="mt-2 space-y-2">
          {history.map((r) => (
            <li key={r.id} className="rounded-xl border border-slate-300 bg-white p-3">
              <p className={`font-semibold ${r.voidedBy ? "text-slate-600 line-through" : ""}`}>
                {shortDay(r.day)}: {r.label}
                {r.aoName ? `, ${r.aoName}` : ""}
                <span className="ml-2 font-normal">
                  {r.points >= 0 ? "+" : ""}
                  {r.points}
                </span>
              </p>
              {r.note && <p className="text-sm text-slate-700">Note: {r.note}</p>}
              <p className="text-sm text-slate-700">
                By {r.who}
                {r.voidedBy ? ". Voided." : ""}
              </p>
              {r.kind !== "void" && <VoidControl entryId={r.id} canVoid={r.canVoid} instead={instead.get(r.id)} />}
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}

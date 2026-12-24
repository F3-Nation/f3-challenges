import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { CaretRight } from "@phosphor-icons/react/dist/ssr";
import { notFound } from "next/navigation";
import { BackLink } from "@/app/back-link";
import { ADJUST_MAX } from "@/app/lib/adjust";
import { requireOrganizer } from "@/app/lib/auth";
import { gauntletWaiting, monthName, voidPreviews } from "@/app/lib/awards";
import { getBoard } from "@/app/lib/board";
import { localToday } from "@/app/lib/dates";
import { totals } from "@/app/lib/ledger";
import { shortDay } from "@/app/lib/log-lines";
import { loadLoggable, loadPaxHistory, organizerSeason } from "@/app/lib/organizer-view";
import { placeOf } from "@/app/lib/place";
import { getDb } from "@/db/client";
import { ao, pax } from "@/db/schema";
import { adjustAction, renameAction, setStatusAction } from "../../actions";
import { NewLink } from "../../new-link";
import { OrgForm } from "../../org-form";
import { Select } from "../../select";
import { SheetButton } from "../../sheet-button";
import { choice, field, labelClass, tapRow, twoColumns } from "../../styles";
import { VoidControl } from "../../void-control";
import { LogForForm } from "./log-for-form";

export const metadata: Metadata = {
  title: "PAX | Iron Clad 2027",
  robots: { index: false, follow: false },
};

const STATUS = { active: "Active", pending: "Waiting for approval", hidden: "Hidden" } as const;

const signed = (n: number) => `${n >= 0 ? "+" : ""}${n}`;

/** A row that opens a sheet. */
function SheetRow({ name, detail, sheet }: { name: string; detail?: string; sheet: ReactNode }) {
  return (
    <li className="border-b border-line">
      <SheetButton title={name} className={tapRow} sheet={sheet}>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">{name}</span>
          {detail && <span className="block text-sm text-ink-muted">{detail}</span>}
        </span>
        <CaretRight size={20} weight="bold" aria-hidden className="shrink-0" />
      </SheetButton>
    </li>
  );
}

export default async function OnePax({ params }: { params: Promise<{ id: string }> }) {
  await requireOrganizer();
  const { id } = await params;
  const db = getDb();
  const [who] = await db.select().from(pax).where(eq(pax.id, id));
  if (!who) notFound();
  const s = await organizerSeason(db);
  const [history, loggable, aos, total, waiting, board] = s
    ? await Promise.all([
        loadPaxHistory(db, id, s.id),
        loadLoggable(db, s.id),
        db.select({ id: ao.id, name: ao.name }).from(ao).where(eq(ao.active, true)).orderBy(ao.name),
        totals(db, s.id, [id]),
        gauntletWaiting(db, id, s.id),
        getBoard(db, s.id),
      ])
    : [[], [], [], [], null, []];
  // For each 6 Pack or Gauntlet the evaluator paid, and each post one of them
  // used: what a void would take back and what would pay in its place.
  const previews = s ? await voidPreviews(db, id, s.id, history) : new Map<string, string>();
  // Today, but never past the season's last day: after it ends, organizers
  // still correct it during the backfill week. Never before its first day.
  const today = s ? [localToday(s.timezone), s.endsOn].sort()[0] : "";
  const day = s && today < s.startsOn ? s.startsOn : today;
  const points = total.at(0)?.points ?? 0;
  // Only active PAX with points have a place. The last day logged is counted as
  // the PAX list counts it: posts and amounts, not corrections or undone rows.
  const rank = board.find((r) => r.paxId === id)?.rank;
  const lastDay = history.find((r) => (r.kind === "credit" || r.kind === "progress") && !r.voidedBy)?.day;

  return (
    <main data-wide>
      <BackLink href="/organizer/pax">PAX</BackLink>
      <h1 className="text-3xl wrap-anywhere">{who.name}</h1>
      {s && (
        <p className="text-ink-muted">
          {points} {points === 1 || points === -1 ? "point" : "points"}
          {rank ? `, ${placeOf(rank)}` : ""}. {lastDay ? `Last active ${shortDay(lastDay)}` : "Nothing logged yet"}
        </p>
      )}
      {who.status !== "active" && <p className="font-semibold">{STATUS[who.status]}</p>}

      <div className={twoColumns}>
        <div>
          <ul className="mt-3">
            <li className="border-b border-line">
              <NewLink paxId={who.id} name={who.name} />
            </li>
            {s && (
              <>
                <SheetRow
                  name="Correct points"
                  detail="Add or take away, with a reason"
                  sheet={
                    <OrgForm action={adjustAction} label="Save correction" clearOnSave>
                      <input type="hidden" name="paxId" value={who.id} />
                      {/* A choice, not a minus sign: the iPhone number pad has no minus key. */}
                      <fieldset className="space-y-1">
                        <legend className={labelClass}>Add or take away</legend>
                        <label className={choice}>
                          <input type="radio" name="direction" value="add" required className="size-6" />
                          Add points
                        </label>
                        <label className={choice}>
                          <input type="radio" name="direction" value="take" required className="size-6" />
                          Take points away
                        </label>
                      </fieldset>
                      <label htmlFor="points" className={labelClass}>
                        Points, from 1 to {ADJUST_MAX}
                      </label>
                      <input id="points" name="points" inputMode="numeric" className={field} />
                      <label htmlFor="adjust-day" className={labelClass}>
                        Day
                      </label>
                      <input id="adjust-day" name="day" type="date" min={s.startsOn} max={day} defaultValue={day} className={field} />
                      <label htmlFor="adjust-note" className={labelClass}>
                        Reason
                      </label>
                      <input id="adjust-note" name="note" aria-describedby="adjust-seen" className={field} />
                      <p id="adjust-seen" className="text-sm text-ink-muted wrap-anywhere">
                        {who.name} sees the reason. Other PAX do not.
                      </p>
                    </OrgForm>
                  }
                />
                <SheetRow
                  name="Log for them"
                  detail="Any day of the season"
                  sheet={<LogForForm paxId={who.id} lines={loggable} aos={aos} from={s.startsOn} day={day} />}
                />
              </>
            )}
            <SheetRow
              name="Rename or hide"
              sheet={
                <>
                  <OrgForm action={renameAction} label="Rename">
                    <input type="hidden" name="paxId" value={who.id} />
                    <label htmlFor="name" className={labelClass}>
                      F3 name
                    </label>
                    <input id="name" name="name" defaultValue={who.name} className={field} />
                  </OrgForm>
                  <OrgForm action={setStatusAction} label="Set status" outline className="mt-6 space-y-3">
                    <input type="hidden" name="paxId" value={who.id} />
                    <Select id="status" name="status" label="Status" defaultValue={who.status} aria-describedby="status-hint">
                      {Object.entries(STATUS).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </Select>
                    <p id="status-hint" className="text-sm text-ink-muted">
                      A hidden PAX is off the Board and cannot sign in.
                    </p>
                  </OrgForm>
                </>
              }
            />
          </ul>

          {waiting && (
            <p role="status" className="mt-3 rounded-xl border-2 border-warn-line bg-warn-surface p-3 text-warn-ink">
              {who.name} finished the Gauntlet in {monthName(waiting.month)}, but has a Modified Gauntlet given by hand, so the
              Gauntlet is not paid on top of it. To pay the Gauntlet instead, void the Modified Gauntlet below. The Gauntlet
              then pays on its own.
            </p>
          )}
        </div>

        <section aria-labelledby="history" className="mt-6 min-[1200px]:mt-3">
          <h2 id="history" className="text-xl">
            History
          </h2>
          {history.length === 0 && <p className="mt-2">Nothing logged yet.</p>}
          <ul className="mt-1">
            {history.map((r) => (
              <li key={r.id} className="border-b border-line py-2 wrap-anywhere">
                <p className={`font-semibold ${r.voidedBy ? "text-ink-muted line-through" : ""}`}>
                  {shortDay(r.day)}: {r.label}
                  {r.aoName ? `, ${r.aoName}` : ""}
                  <span className="ml-2 font-normal">{signed(r.points)}</span>
                </p>
                {r.note && <p className="text-sm text-ink-muted">Note: {r.note}</p>}
                <p className="text-sm text-ink-muted">
                  By {r.who}
                  {r.voidedBy ? ". Voided." : ""}
                </p>
                {r.kind !== "void" && (
                  <VoidControl
                    entryId={r.id}
                    what={`${shortDay(r.day)}: ${r.label}${r.aoName ? `, ${r.aoName}` : ""}, ${signed(r.points)}`}
                    canVoid={r.canVoid}
                    preview={previews.get(r.id)}
                  />
                )}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </main>
  );
}

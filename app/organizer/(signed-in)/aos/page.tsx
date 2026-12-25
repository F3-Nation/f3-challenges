import { CaretRight, Check } from "@phosphor-icons/react/dist/ssr";
import { asc, eq } from "drizzle-orm";
import type { Metadata } from "next";
import { BackLink } from "@/app/back-link";
import { requireOrganizer } from "@/app/lib/auth";
import { GAUNTLET_LIST_RULE, monthName } from "@/app/lib/awards";
import { currentSeason } from "@/app/lib/season";
import { getDb } from "@/db/client";
import { ao, gauntletMonth } from "@/db/schema";
import { addAoAction, updateAoAction } from "../actions";
import { OrgForm } from "../org-form";
import { SheetButton } from "../sheet-button";
import { choice, field, focusRing, labelClass, tapRow, twoColumns } from "../styles";

export const metadata: Metadata = {
  title: "AOs | Iron Clad 2027",
  robots: { index: false, follow: false },
};

const KINDS = [
  { value: "regular", label: "Regular" },
  { value: "black_ops", label: "Black Ops" },
  { value: "outpost", label: "Outpost" },
];

const WEEKDAYS = [
  { value: 0, letter: "S", name: "Sunday" },
  { value: 1, letter: "M", name: "Monday" },
  { value: 2, letter: "T", name: "Tuesday" },
  { value: 3, letter: "W", name: "Wednesday" },
  { value: 4, letter: "T", name: "Thursday" },
  { value: 5, letter: "F", name: "Friday" },
  { value: 6, letter: "S", name: "Saturday" },
];

/** What an AO's row says: its days, its kind, and anything that sets it apart. */
function detail(r: typeof ao.$inferSelect) {
  const days = !r.meetsOn
    ? "Not set yet, offered every day"
    : r.meetsOn.length === 7
      ? "Any day"
      : r.meetsOn.map((d) => WEEKDAYS[d].name.slice(0, 3)).join(", ");
  return [days, KINDS.find((k) => k.value === r.kind)!.label, r.inGauntlet && "Counts for the Gauntlet", !r.active && "Not on the log page"]
    .filter(Boolean)
    .join(". ");
}

function Fields({ id, row }: { id: string; row?: typeof ao.$inferSelect }) {
  // All seven is how "any day" is saved, and it shows unticked, as the hint says.
  const ticks = row?.meetsOn && row.meetsOn.length < 7 ? row.meetsOn : [];
  const unset = row?.meetsOn === null;
  return (
    <>
      <label htmlFor={`name-${id}`} className={labelClass}>
        Name
      </label>
      <input id={`name-${id}`} name="name" defaultValue={row?.name} className={field} />
      <fieldset>
        <legend className={labelClass}>Kind</legend>
        <div className="mt-1 flex flex-wrap gap-2">
          {KINDS.map((k) => (
            <label
              key={k.value}
              className="group flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-1 rounded-xl border-2 border-line-strong bg-raised px-3 font-semibold has-[:checked]:border-ink has-[:checked]:bg-chip has-[:checked]:text-on-chip has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink"
            >
              <input type="radio" name="kind" value={k.value} defaultChecked={(row?.kind ?? "regular") === k.value} className="sr-only" />
              <Check size={14} weight="bold" aria-hidden className="hidden group-has-[:checked]:block" />
              {k.label}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset aria-describedby={`meets-hint-${id}`}>
        <legend className={labelClass}>Meets on</legend>
        <p id={`meets-hint-${id}`} className="text-sm text-ink-muted">
          {unset ? "Tick its days, or all seven for any day. With none ticked it stays not set." : "Leave all unticked if it can be logged any day."}
        </p>
        {/* Keyed by the saved days: if they changed since the sheet opened, the boxes show it after a save. */}
        <div key={ticks.join()} className="mt-1 flex flex-wrap gap-1">
          {WEEKDAYS.map((d) => (
            <label
              key={d.value}
              className="group relative flex size-11 cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-line-strong bg-raised text-base font-bold text-ink has-[:checked]:border-ink has-[:checked]:bg-chip has-[:checked]:text-on-chip has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink"
            >
              <input
                type="checkbox"
                name="meetsOn"
                value={d.value}
                aria-label={d.name}
                defaultChecked={ticks.includes(d.value)}
                className="sr-only"
              />
              <span aria-hidden className="leading-none">
                {d.letter}
              </span>
              <Check size={12} weight="bold" aria-hidden className="hidden group-has-[:checked]:block" />
            </label>
          ))}
        </div>
        {unset && (
          <>
            <input type="hidden" name="daysUnset" value="1" />
            <p className="mt-1 text-sm font-semibold">Not set yet, offered every day.</p>
          </>
        )}
      </fieldset>
      <label className={choice}>
        <input type="checkbox" name="inGauntlet" defaultChecked={row?.inGauntlet ?? false} className="size-6" />
        Counts for the Gauntlet
      </label>
    </>
  );
}

export default async function Aos() {
  await requireOrganizer();
  const db = getDb();
  const rows = await db.select().from(ao).orderBy(asc(ao.name));
  const s = await currentSeason(db);
  const locked = s
    ? await db.select().from(gauntletMonth).where(eq(gauntletMonth.seasonId, s.id)).orderBy(asc(gauntletMonth.month))
    : [];
  const nameOf = new Map(rows.map((r) => [r.id, r.name]));
  return (
    <main data-wide>
      <BackLink href="/organizer/more">More</BackLink>
      <h1 className="text-3xl">AOs</h1>
      <p className="mt-1 text-ink-muted">Turn an AO off to hide it from the log page. Points already earned there stay.</p>
      <div className="mt-3">
        <SheetButton
          title="Add an AO"
          className={`min-h-11 rounded-xl bg-accent px-5 font-semibold text-on-accent ${focusRing}`}
          sheet={
            <OrgForm action={addAoAction} label="Add AO" clearOnSave>
              <Fields id="new" />
            </OrgForm>
          }
        >
          Add an AO
        </SheetButton>
      </div>
      <ul className={`mt-3 ${twoColumns}`}>
        {rows.map((r) => (
          <li key={r.id} className="border-b border-line">
            <SheetButton
              title={r.name}
              className={tapRow}
              sheet={
                <OrgForm action={updateAoAction} label="Save">
                  <input type="hidden" name="aoId" value={r.id} />
                  <Fields id={r.id} row={r} />
                  <label className={choice}>
                    <input type="checkbox" name="active" defaultChecked={r.active} className="size-6" />
                    On the log page
                  </label>
                </OrgForm>
              }
            >
              <span className="min-w-0 flex-1 wrap-anywhere">
                <span className="block font-semibold">{r.name}</span>
                <span className="block text-sm text-ink-muted">{detail(r)}</span>
              </span>
              <CaretRight size={20} weight="bold" aria-hidden className="shrink-0" />
            </SheetButton>
          </li>
        ))}
        {rows.length === 0 && <li>No AOs yet.</li>}
      </ul>
      <details className="mt-4">
        <summary className={`flex min-h-11 cursor-pointer items-center rounded-lg font-semibold underline ${focusRing}`}>
          Gauntlet lists and rules
        </summary>
        <p className="mt-2 text-ink-muted">
          The Gauntlet and the Modified Gauntlet are worked out from posts at the AOs marked &ldquo;Counts for the
          Gauntlet&rdquo; and turned on. <span className="font-semibold">{GAUNTLET_LIST_RULE}</span> Each month is judged
          against its own locked list, so a later change never changes a past month. A list set before the season counts
          for its first month, and it can change any day until then. An AO turned off before the lock is not on that
          month&rsquo;s list.
        </p>
        <p className="mt-2 text-ink-muted">
          Saving the list pays nothing by itself: a month&rsquo;s Gauntlet is worked out from its 2nd. The Modified
          Gauntlet uses the latest locked list. A paid award keeps the AOs it was judged against, so a list change never
          takes it back.
        </p>
        {locked.length > 0 && (
          <section aria-labelledby="locked" className="mt-3">
            <h2 id="locked" className="text-xl">
              Locked lists
            </h2>
            <ul className="mt-1 space-y-1">
              {locked.map((m) => (
                <li key={m.month}>
                  <span className="font-semibold">{monthName(m.month)}:</span>{" "}
                  {m.aoIds.length ? m.aoIds.map((id) => nameOf.get(id) ?? "an AO no longer here").join(", ") : "none, so no Gauntlet that month"}
                </li>
              ))}
            </ul>
          </section>
        )}
      </details>
    </main>
  );
}

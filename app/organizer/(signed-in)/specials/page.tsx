import type { Metadata } from "next";
import Link from "next/link";
import { requireOrganizer } from "@/app/lib/auth";
import { localToday } from "@/app/lib/dates";
import { countText, longDay } from "@/app/lib/log-lines";
import { organizerSeason } from "@/app/lib/organizer-view";
import { loadSpecials, shownPrice, type SpecialRow } from "@/app/lib/specials-view";
import { getDb } from "@/db/client";
import { NewSpecial } from "./special-forms";

export const metadata: Metadata = {
  title: "Specials | Iron Clad 2027",
  robots: { index: false, follow: false },
};

const GROUPS = [
  { status: "published", title: "Live", empty: "Nothing is live." },
  { status: "draft", title: "Hidden", empty: "Nothing is hidden." },
  { status: "retired", title: "Retired", empty: "Nothing is retired." },
] as const;

function summary(row: SpecialRow) {
  const rule = shownPrice(row);
  if (!rule) return "No points yet";
  const when = row.inForce ? "" : `, from ${longDay(rule.effectiveFrom)}`;
  // "Once per AO a day" reads "once per AO a day" mid-sentence: only the first letter drops.
  const cap = countText({ ...rule, kind: row.kind, unit: row.unit });
  return `${rule.points} point${rule.points === 1 ? "" : "s"}, ${cap[0].toLowerCase()}${cap.slice(1)}${when}`;
}

const openDays = (row: SpecialRow) =>
  row.startsOn || row.endsOn
    ? `${row.startsOn ? longDay(row.startsOn) : "season start"} to ${row.endsOn ? longDay(row.endsOn) : "season end"}`
    : null;

export default async function Specials() {
  await requireOrganizer();
  const db = getDb();
  const s = await organizerSeason(db);
  if (!s)
    return (
      <main>
        <h1 className="text-2xl font-black">Specials</h1>
        <p className="mt-1 text-ink-muted">No season is loaded.</p>
      </main>
    );
  const rows = await loadSpecials(db, s.id, localToday(s.timezone));

  return (
    <main>
      <h1 className="text-2xl font-black">Specials</h1>
      <p className="mt-1 text-ink-muted">
        Every line of {s.name}, core lines too. A new challenge starts hidden. Name it, price it and publish it here, with no deploy.
      </p>

      {GROUPS.map((g) => {
        const group = rows.filter((r) => r.status === g.status);
        return (
          <section key={g.status} aria-labelledby={`group-${g.status}`} className="mt-6">
            <h2 id={`group-${g.status}`} className="text-lg font-bold">
              {g.title} ({group.length})
            </h2>
            <ul className="mt-2 divide-y divide-line rounded-xl border border-line bg-raised">
              {group.map((r) => (
                <li key={r.id}>
                  {/* The name a screen reader hears, in parts: "Post at an AO, core, 1 point ...". */}
                  <Link
                    href={`/organizer/specials/${r.id}`}
                    aria-label={[r.name, r.section === "core" ? "core" : null, summary(r), openDays(r) && `Open ${openDays(r)}`]
                      .filter(Boolean)
                      .join(", ")}
                    className="flex min-h-11 flex-col justify-center px-3 py-2 wrap-anywhere"
                  >
                    <span className="font-semibold">
                      {r.name}
                      {r.section === "core" ? <span className="ml-2 text-sm font-normal text-ink-muted">core</span> : null}
                    </span>
                    <span className="text-sm text-ink-muted">{summary(r)}</span>
                    {openDays(r) && <span className="text-sm text-ink-muted">Open {openDays(r)}</span>}
                  </Link>
                </li>
              ))}
              {group.length === 0 && <li className="p-3">{g.empty}</li>}
            </ul>
          </section>
        );
      })}

      <h2 id="new-special" className="mt-8 text-lg font-bold">
        New special
      </h2>
      <NewSpecial season={{ id: s.id, name: s.name, startsOn: s.startsOn, endsOn: s.endsOn }} />
    </main>
  );
}

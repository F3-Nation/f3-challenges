import type { Metadata } from "next";
import Link from "next/link";
import { CaretRight } from "@phosphor-icons/react/dist/ssr";
import { requireOrganizer } from "@/app/lib/auth";
import { localToday } from "@/app/lib/dates";
import { countText, longDay, lowerFirst, monthDay } from "@/app/lib/log-lines";
import { organizerSeason } from "@/app/lib/organizer-view";
import { loadSpecials, shownPrice, type SpecialRow } from "@/app/lib/specials-view";
import { pointsText } from "@/app/log/log-line";
import { getDb } from "@/db/client";
import { focusRing, tapRow, twoColumns } from "../styles";

export const metadata: Metadata = {
  title: "Specials | Iron Clad 2027",
  robots: { index: false, follow: false },
};

type Days = { startsOn: string; endsOn: string };

/** "5 points, once this season. Feb 1 to Feb 28", or "No points yet". */
function summary(row: SpecialRow, season: Days) {
  const rule = shownPrice(row);
  const price = rule
    ? `${pointsText(rule.points)}, ${lowerFirst(countText({ ...rule, kind: row.kind, unit: row.unit }))}${
        row.inForce ? "" : `, from ${longDay(rule.effectiveFrom)}`
      }`
    : "No points yet";
  const days =
    row.startsOn || row.endsOn
      ? `${monthDay(row.startsOn ?? season.startsOn)} to ${monthDay(row.endsOn ?? season.endsOn)}`
      : "All season";
  return `${price}. ${days}`;
}

function Rows({ rows, season, empty }: { rows: SpecialRow[]; season: Days; empty: string }) {
  return (
    <ul className="mt-1">
      {rows.map((r) => (
        <li key={r.id} className="border-b border-line">
          <Link href={`/organizer/specials/${r.id}`} className={tapRow}>
            <span className="min-w-0 flex-1 wrap-anywhere">
              <span className="block font-semibold">{r.name}</span>
              <span className="block text-sm text-ink-muted">
                {summary(r, season)}
                {r.section === "core" && r.status === "draft" ? ". Hidden" : ""}
              </span>
            </span>
            <CaretRight size={20} weight="bold" aria-hidden className="shrink-0" />
          </Link>
        </li>
      ))}
      {rows.length === 0 && <li className="py-2 text-ink-muted">{empty}</li>}
    </ul>
  );
}

function Group({ id, title, ...list }: { id: string; title: string; rows: SpecialRow[]; season: Days; empty: string }) {
  return (
    <section aria-labelledby={`group-${id}`} className="mt-6">
      <h2 id={`group-${id}`} className="text-xl">
        {title}
      </h2>
      <Rows {...list} />
    </section>
  );
}

export default async function Specials() {
  await requireOrganizer();
  const db = getDb();
  const s = await organizerSeason(db);
  if (!s)
    return (
      <main>
        <h1 className="text-3xl">Specials</h1>
        <p className="mt-1 text-ink-muted">No season is loaded.</p>
      </main>
    );
  const rows = await loadSpecials(db, s.id, localToday(s.timezone));
  const kept = rows.filter((r) => r.status !== "retired");
  const specials = kept.filter((r) => r.section === "special");
  const live = { id: "live", title: "Live", empty: "Nothing is live.", rows: specials.filter((r) => r.status === "published") };
  const rest = [
    { id: "hidden", title: "Hidden", empty: "Nothing is hidden.", rows: specials.filter((r) => r.status === "draft") },
    { id: "daily", title: "Daily lines", empty: "No daily lines.", rows: kept.filter((r) => r.section === "core") },
  ];
  const retired = rows.filter((r) => r.status === "retired");

  return (
    <main data-wide>
      <h1 className="text-3xl">Specials</h1>
      <Link
        href="/organizer/specials/new"
        className={`mt-3 inline-flex min-h-11 items-center rounded-xl bg-accent px-5 font-semibold text-on-accent ${focusRing}`}
      >
        New special
      </Link>
      <div className={twoColumns}>
        <Group {...live} season={s} />
        <div>
          {rest.map((g) => (
            <Group key={g.id} {...g} season={s} />
          ))}
          <details className="mt-6">
            <summary className={`flex min-h-11 cursor-pointer items-center rounded-lg font-semibold underline ${focusRing}`}>
              Retired ({retired.length})
            </summary>
            <Rows rows={retired} season={s} empty="Nothing is retired." />
          </details>
        </div>
      </div>
    </main>
  );
}

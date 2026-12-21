import type { Metadata } from "next";
import Link from "next/link";
import { requireOrganizer } from "@/app/lib/auth";
import { loadRoster, organizerSeason } from "@/app/lib/organizer-view";
import { shortDay } from "@/app/lib/log-lines";
import { getDb } from "@/db/client";
import { RosterImport } from "./roster-import";

export const metadata: Metadata = {
  title: "Roster | Iron Clad 2027",
  robots: { index: false, follow: false },
};

export default async function Roster() {
  await requireOrganizer();
  const db = getDb();
  const s = await organizerSeason(db);
  const rows = await loadRoster(db, s?.id);

  return (
    <main>
      <h1 className="text-2xl font-black">Roster</h1>
      <p className="mt-1 text-ink-muted">{s ? `${s.name}. ${rows.length} PAX.` : "No season is loaded."}</p>

      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start lg:gap-10">
        <ul className="mt-4 divide-y divide-line rounded-xl border border-line bg-raised">
          {rows.map((r) => (
            <li key={r.id}>
              <Link href={`/organizer/pax/${r.id}`} className="flex min-h-11 items-center gap-3 px-3 py-2">
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold">{r.name}</span>
                  <span className="block text-sm text-ink-muted">
                    {r.lastDay ? `Last logged ${shortDay(r.lastDay)}` : "Nothing logged yet"}
                    {r.status !== "active" ? `, ${r.status}` : ""}
                  </span>
                </span>
                <span className="font-bold">{r.points} pts</span>
              </Link>
            </li>
          ))}
          {rows.length === 0 && <li className="p-3">Nobody is on the roster yet.</li>}
        </ul>

        <div className="lg:sticky lg:top-4">
          <h2 className="mt-8 text-lg font-bold lg:mt-4">Add PAX</h2>
          <p className="mb-2 text-sm text-ink-muted">
            F3 names only. A name already on the roster is skipped, in any letter case.
          </p>
          <RosterImport />
        </div>
      </div>
    </main>
  );
}

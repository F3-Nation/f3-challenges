import type { Metadata } from "next";
import Link from "next/link";
import { requireOrganizer } from "@/app/lib/auth";
import { localTime } from "@/app/lib/dates";
import { shortDay } from "@/app/lib/log-lines";
import { loadLatestRows } from "@/app/lib/organizer-view";
import { getDb } from "@/db/client";

export const metadata: Metadata = {
  title: "Activity | Iron Clad 2027",
  robots: { index: false, follow: false },
};

export default async function Activity() {
  await requireOrganizer();
  const rows = await loadLatestRows(getDb(), 200);
  return (
    <main>
      <h1 className="text-2xl font-black">Activity</h1>
      <p className="mt-1 text-slate-700">The latest 200 rows, newest first, with who made each one.</p>
      <ul className="mt-4 space-y-2">
        {rows.map((r) => (
          <li key={r.id} className="rounded-xl border border-slate-300 bg-white p-3">
            <p className="font-semibold">
              {r.paxName}: {r.label}
              {r.aoName ? `, ${r.aoName}` : ""}
              <span className="ml-2 font-normal">
                {r.points >= 0 ? "+" : ""}
                {r.points}
              </span>
            </p>
            <p className="text-sm text-slate-700">
              For {shortDay(r.day)}. By {r.who}, {localTime(r.createdAt)}.
            </p>
            {r.note && <p className="text-sm text-slate-700">Note: {r.note}</p>}
          </li>
        ))}
        {rows.length === 0 && <li>Nothing logged yet.</li>}
      </ul>
      <p className="mt-4">
        <Link href="/organizer" className="inline-flex min-h-11 items-center font-semibold underline">
          Back to the roster
        </Link>
      </p>
    </main>
  );
}

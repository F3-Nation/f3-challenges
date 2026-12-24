import type { Metadata } from "next";
import { BackLink } from "@/app/back-link";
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
      <BackLink href="/organizer/more">More</BackLink>
      <h1 className="text-3xl">Activity</h1>
      <p className="mt-1 text-ink-muted">The latest 200 rows, newest first, with who made each one.</p>
      <ul className="mt-3">
        {rows.map((r) => (
          <li key={r.id} className="border-b border-line py-2 wrap-anywhere">
            <p className="font-semibold">
              {r.paxName}: {r.label}
              {r.aoName ? `, ${r.aoName}` : ""}
              <span className="ml-2 font-normal">
                {r.points >= 0 ? "+" : ""}
                {r.points}
              </span>
            </p>
            <p className="text-sm text-ink-muted">
              For {shortDay(r.day)}. By {r.who}, {localTime(r.createdAt)}.
            </p>
            {r.note && <p className="text-sm text-ink-muted">Note: {r.note}</p>}
          </li>
        ))}
        {rows.length === 0 && <li>Nothing logged yet.</li>}
      </ul>
    </main>
  );
}

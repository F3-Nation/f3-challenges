import type { Metadata } from "next";
import Link from "next/link";
import { CaretRight } from "@phosphor-icons/react/dist/ssr";
import { requireOrganizer } from "@/app/lib/auth";
import { loadNotices } from "@/app/lib/home-notices";
import { loadRoster, organizerSeason } from "@/app/lib/organizer-view";
import { getDb } from "@/db/client";
import { twoColumns } from "./styles";

export const metadata: Metadata = {
  title: "Home | Iron Clad 2027",
  robots: { index: false, follow: false },
};

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink";
const BUTTON = `flex min-h-11 flex-1 items-center justify-center rounded-xl px-4 font-semibold ${FOCUS}`;

export default async function Home() {
  await requireOrganizer();
  const db = getDb();
  const s = await organizerSeason(db);
  const roster = await loadRoster(db, s);
  const notices = await loadNotices(db, s, roster);
  const active = roster.filter((r) => r.status === "active");
  const logged = active.filter((r) => r.lastDay).length;

  return (
    <main data-wide>
      <p className="text-ink-muted">Organizer</p>
      <h1 className="text-3xl">Home</h1>
      <div className={twoColumns}>
        <div>
          <h2 className="mt-6 text-xl">Needs attention</h2>
          {notices.length === 0 ? (
            <div className="mt-3 rounded-lg bg-sunken px-4 py-3">
              <p className="font-semibold">Nothing needs you.</p>
              <p className="text-sm">New things show here as they come up.</p>
            </div>
          ) : (
            <ul className="mt-1">
              {notices.map((n) => (
                <li key={`${n.href} ${n.words}`} className="border-b border-line">
                  <Link href={n.href} className={`flex min-h-14 items-center gap-3 rounded-lg py-1.5 ${FOCUS}`}>
                    <span className="min-w-0 flex-1 wrap-anywhere">
                      <span className="block font-semibold">{n.words}</span>
                      {n.detail && <span className="block text-sm text-ink-muted">{n.detail}</span>}
                    </span>
                    <CaretRight size={20} weight="bold" aria-hidden className="shrink-0" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <div className="mt-6 flex flex-wrap gap-3">
            <Link href="/organizer/pax/new" className={`${BUTTON} bg-accent text-on-accent`}>
              Add PAX
            </Link>
            <Link href="/organizer/specials/new" className={`${BUTTON} border-2 border-line-strong`}>
              New special
            </Link>
          </div>
          {s && (
            <p className="mt-4 text-ink-muted">
              {logged} of {active.length} PAX have logged this season.
            </p>
          )}
        </div>
      </div>
    </main>
  );
}

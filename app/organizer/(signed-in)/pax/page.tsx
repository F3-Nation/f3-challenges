import type { Metadata } from "next";
import Link from "next/link";
import { requireOrganizer } from "@/app/lib/auth";
import { localToday } from "@/app/lib/dates";
import { QUIET_DAYS, quietDays } from "@/app/lib/home-notices";
import { shortDay } from "@/app/lib/log-lines";
import { loadRoster, organizerSeason, type RosterRow } from "@/app/lib/organizer-view";
import { getDb } from "@/db/client";
import { PaxList } from "./pax-list";

export const metadata: Metadata = {
  title: "PAX | Iron Clad 2027",
  robots: { index: false, follow: false },
};

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink";

// Each narrowed list: the word on its link and the heading of its page.
const SHOWS = {
  "signed-out": { link: "Not signed in", title: "Not signed in yet" },
  quiet: { link: "Quiet", title: `Nothing logged for ${QUIET_DAYS} days` },
  waiting: { link: "Waiting", title: "Waiting for approval" },
  hidden: { link: "Hidden", title: "Hidden" },
} as const;
type Show = keyof typeof SHOWS;

const SUFFIX: Record<RosterRow["status"], string> = { active: "", pending: ", waiting", hidden: ", hidden" };

function detail(r: RosterRow) {
  const what = r.lastDay
    ? `Last active ${shortDay(r.lastDay)}`
    : r.signedIn
      ? "Nothing logged yet"
      : "Has not signed in yet";
  return what + SUFFIX[r.status];
}

export default async function Pax({ searchParams }: { searchParams: Promise<{ show?: string | string[] }> }) {
  await requireOrganizer();
  const asked = (await searchParams).show;
  // An unknown value shows everyone.
  const show = typeof asked === "string" && Object.hasOwn(SHOWS, asked) ? (asked as Show) : null;
  const db = getDb();
  const s = await organizerSeason(db);
  const roster = await loadRoster(db, s);
  const today = s ? localToday(s.timezone) : "";
  const quiet = roster
    .flatMap((r) => {
      const days = s ? quietDays(r, s, today) : null;
      return days === null ? [] : [{ ...r, days }];
    })
    .sort((a, b) => b.days - a.days);
  const lists = {
    "signed-out": roster.filter((r) => r.status === "active" && !r.signedIn),
    quiet,
    waiting: roster.filter((r) => r.status === "pending"),
    hidden: roster.filter((r) => r.status === "hidden"),
  };
  const rows =
    show === "quiet"
      ? quiet.map((r) => ({ id: r.id, name: r.name, points: r.points, detail: `${r.days} days` }))
      : (show ? lists[show] : roster).map((r) => ({ id: r.id, name: r.name, points: r.points, detail: detail(r) }));
  const links = [
    { key: null, href: "/organizer/pax", text: "Everyone", count: roster.length },
    ...(Object.keys(SHOWS) as Show[]).map((key) => ({
      key,
      href: `/organizer/pax?show=${key}`,
      text: SHOWS[key].link,
      count: lists[key].length,
    })),
  ];

  return (
    <main data-wide>
      <p className="text-ink-muted">{s ? s.name : "No season is loaded."}</p>
      <h1 className="text-3xl">{show ? SHOWS[show].title : "PAX"}</h1>
      {show === "signed-out" && <p className="mt-1">Making a new link stops the old one from working. Send the new one.</p>}
      {show === "quiet" && <p className="mt-1">For a personal check-in. Please do not post this list.</p>}
      <nav aria-label="Show" className="mt-3 flex flex-wrap gap-2">
        {links.map((l) => (
          <Link
            key={l.href}
            href={l.href}
            aria-current={l.key === show ? "page" : undefined}
            className={`flex min-h-11 items-center rounded-xl border border-line-strong px-3 text-sm font-semibold aria-[current]:border-2 aria-[current]:border-ink aria-[current]:bg-chip aria-[current]:text-on-chip ${FOCUS}`}
          >
            {l.text} ({l.count})
          </Link>
        ))}
      </nav>
      <PaxList
        key={show ?? "everyone"} // Each list starts with an empty search box.
        rows={rows}
        newLinks={show === "signed-out"}
        empty={show ? "Nobody is on this list." : "Nobody is on the roster yet."}
      />
      <Link
        href="/organizer/pax/new"
        className={`mt-6 flex min-h-11 items-center justify-center rounded-xl bg-accent min-[1200px]:w-[calc(50%-1.5rem)] px-4 font-semibold text-on-accent ${FOCUS}`}
      >
        Add PAX
      </Link>
    </main>
  );
}

import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { and, count, eq } from "drizzle-orm";
import { aroundYou, gapOf, type NearGroup } from "@/app/lib/around-you";
import { getBoard } from "@/app/lib/board";
import { localToday, seasonPhase } from "@/app/lib/dates";
import { notVoided, totals } from "@/app/lib/ledger";
import { longDay } from "@/app/lib/log-lines";
import { loadWing } from "@/app/lib/log-view";
import { nextTier, plateLine, wingFill } from "@/app/lib/path";
import { currentPax } from "@/app/lib/pax-session";
import { loadPins } from "@/app/lib/pins";
import { seasonForPax } from "@/app/lib/season";
import { Frame } from "@/app/frame";
import { Plate } from "@/app/plate";
import { getDb, type Db } from "@/db/client";
import { activity, ledgerEntry } from "@/db/schema";

export const metadata: Metadata = {
  title: "Board | Iron Clad 2027",
  robots: { index: false, follow: false },
};

/** How many posts the viewer has that still count, for the line about the next tier. */
async function livePosts(db: Db, paxId: string, seasonId: string) {
  const [row] = await db
    .select({ n: count() })
    .from(ledgerEntry)
    .innerJoin(activity, eq(activity.id, ledgerEntry.activityId))
    .where(
      and(
        eq(ledgerEntry.paxId, paxId),
        eq(ledgerEntry.seasonId, seasonId),
        eq(ledgerEntry.kind, "credit"),
        eq(activity.isPost, true),
        notVoided,
      ),
    );
  return row.n;
}

export default async function Board() {
  const who = await currentPax();
  if (!who) redirect("/connect");
  const db = getDb();
  // Before anything reads a name: a PAX waiting for approval sees one sentence.
  if (who.status !== "active")
    return <Plain crest={await loadWing(db, who.id)}>The Board opens for you once an organizer approves you.</Plain>;

  const s = await seasonForPax(db);
  if (!s) return <Plain crest={null}>No challenge is open right now.</Plain>;
  const phase = seasonPhase(s, localToday(s.timezone));
  if (phase === "before")
    return <Plain crest={wingFill(0, s.tiers)}>The Board opens on {longDay(s.startsOn)}.</Plain>;

  const rows = await getBoard(db, s.id);
  const mine = rows.find((r) => r.paxId === who.id);
  const crest = mine ? wingFill(mine.points, s.tiers) : await loadWing(db, who.id);
  // A finished season stays up, and nobody can log to it any more.
  const over = phase === "ended";
  if (rows.length === 0)
    return <Plain crest={crest}>{over ? "Nobody has points in this challenge." : "No points yet. The first post starts it."}</Plain>;

  const toNextTier = mine ? plateLine(mine.points, s.tiers, await livePosts(db, who.id, s.id)) : "";
  const near = aroundYou(rows, who.id, toNextTier);
  const pins = await loadPins(db, who.id);
  // The Board leaves off a PAX at 0 or below, so they have no place, and their total comes from the ledger.
  const sums = pins.length > 0 ? await totals(db, s.id, pins.map((p) => p.id)) : [];
  const pinned = pins.map((p) => ({
    ...p,
    rank: rows.find((r) => r.paxId === p.id)?.rank ?? null,
    points: sums.find((t) => t.paxId === p.id)?.points ?? 0,
  }));
  const together = rows.reduce((sum, r) => sum + r.points, 0);

  return (
    <Frame tab="board" here="/board" crest={crest} wide>
      {/* Everyone's total, and never the viewer's place. */}
      <Plate label="Everyone together" title="Board" value={together} line={`points from ${rows.length} PAX`} fill={[1, 1, 1]} />
      <div className="min-[1200px]:grid min-[1200px]:grid-cols-[minmax(0,520px)_minmax(0,1fr)] min-[1200px]:items-start min-[1200px]:gap-x-12">
        <div>
          <section className="mb-8">
            <h2 className="text-xl">Around you</h2>
            {near.kind === "none" ? (
              <div className="mt-3 rounded-lg bg-sunken px-4 py-3">
                <p className="font-semibold">{over ? "You have no points in this challenge." : "Log one post to get your place."}</p>
                {!over && <p className="text-sm">It shows here once you have a point.</p>}
              </div>
            ) : (
              <ul>
                {near.above && <Near group={near.above} />}
                <Row rank={near.you.rank} name="You" detail={near.you.line} points={near.you.points} you />
                {near.below && <Near group={near.below} />}
              </ul>
            )}
          </section>
          <section className="mb-8">
            <h2 className="text-xl">Pinned</h2>
            {pinned.length === 0 ? (
              <p className="mt-2 text-ink-muted">Open any PAX and pin them to track them here. Only you see your pins.</p>
            ) : (
              <ul>
                {pinned.map((p) => (
                  <Row
                    key={p.id}
                    rank={p.rank}
                    name={p.name}
                    // With no place of your own there is no gap to give.
                    detail={mine ? gapOf(p.points, mine.points) : `${p.points} ${p.points === 1 ? "point" : "points"}`}
                    points={p.points}
                    href={`/pax/${p.id}`}
                  />
                ))}
              </ul>
            )}
          </section>
        </div>
        <section>
          <h2 className="text-xl">Everyone</h2>
          {/* The places are text, so ties read 1, 2, 2, 4 and not as list numbers. */}
          <ol className="list-none">
            {rows.map((r) => {
              const next = nextTier(r.points, s.tiers);
              const you = r.paxId === who.id;
              return (
                <Row
                  key={r.paxId}
                  rank={r.rank}
                  name={you ? "You" : r.name}
                  detail={r.tier ?? (next ? `${next.away} to ${next.name}` : null)}
                  points={r.points}
                  href={you ? undefined : `/pax/${r.paxId}`}
                  you={you}
                />
              );
            })}
          </ol>
        </section>
      </div>
    </Frame>
  );
}

/** The Board with one sentence and nothing of anyone else's. */
function Plain({ crest, children }: { crest: [number, number, number] | null; children: ReactNode }) {
  return (
    <Frame tab="board" here="/board" crest={crest}>
      <h1 className="mt-2 text-3xl font-black">Board</h1>
      <p className="mt-2">{children}</p>
    </Frame>
  );
}

function Near({ group }: { group: NearGroup }) {
  return (
    <Row
      rank={group.rank}
      name={group.names}
      detail={group.gap}
      points={group.points}
      href={group.paxId ? `/pax/${group.paxId}` : undefined}
    />
  );
}

/** One place on the Board. A row with one other PAX in it opens their page. */
function Row({
  rank,
  name,
  detail,
  points,
  href,
  you,
}: {
  rank: number | null;
  name: string;
  detail: string | null;
  points: number;
  href?: string;
  you?: boolean;
}) {
  const cells = (
    <>
      <span className={`min-w-8 shrink-0 text-xl font-extrabold tabular-nums font-stretch-condensed ${you ? "text-on-chip" : "text-ink-muted"}`}>
        {rank !== null && (
          <>
            <span className="sr-only">Place </span>
            {rank}
          </>
        )}
      </span>
      <span className="min-w-0 flex-1 wrap-anywhere">
        <span className="block font-semibold">{name}</span>
        {detail && <span className={`block text-sm leading-tight ${you ? "text-on-chip" : "text-ink-muted"}`}>{detail}</span>}
      </span>
      <span className="shrink-0 text-right text-xl font-extrabold tabular-nums font-stretch-condensed">
        {points}
        <span className="sr-only"> {points === 1 ? "point" : "points"}</span>
      </span>
    </>
  );
  const row = "flex min-h-14 items-center gap-2 py-1.5";
  return (
    <li className={you ? `-mx-3 mt-2 rounded-lg border-2 border-ink bg-chip px-2.5 ${row}` : "border-b border-line"}>
      {you ? (
        cells
      ) : href ? (
        <Link href={href} className={`${row} rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink`}>
          {cells}
        </Link>
      ) : (
        <div className={row}>{cells}</div>
      )}
    </li>
  );
}

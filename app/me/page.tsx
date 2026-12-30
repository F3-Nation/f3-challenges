import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { CaretRight } from "@phosphor-icons/react/dist/ssr";
import { gauntletToGo } from "@/app/lib/awards";
import { NewDayCheck } from "@/app/log/new-day-check";
import { loadCopy } from "@/app/lib/load-copy";
import { LOGGED_BY, shortDay } from "@/app/lib/log-lines";
import { loadHistory, loadWing, type HistoryRow } from "@/app/lib/log-view";
import { GOAL_COOKIE, plateLine, wingFill } from "@/app/lib/path";
import { loadPathView } from "@/app/lib/path-view";
import { aosPosted, statsOf } from "@/app/lib/pax-stats";
import { currentPax } from "@/app/lib/pax-session";
import { listSeenText } from "@/app/lib/privacy";
import { googleReminderUrl, reminderOpen } from "@/app/lib/reminder";
import { region } from "@/app/lib/region";
import { lineSlugs } from "@/app/lib/season";
import { sheetId, sheetUrl } from "@/app/lib/sheet-url";
import { siteOrigin } from "@/app/lib/site";
import { Frame } from "@/app/frame";
import { Plate } from "@/app/plate";
import { StatsRow } from "@/app/stats-row";
import { ThemeSwitch } from "@/app/theme-switch";
import { getDb } from "@/db/client";
import { AoList } from "./ao-list";
import { Goal } from "./goal";
import { History, HistoryUndo } from "./history";

export const metadata: Metadata = {
  title: "Me",
  robots: { index: false, follow: false },
};

/** How many days of history show before the rest folds away. */
const RECENT_SHOWN = 4;

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink";
const CALENDAR = `inline-flex min-h-11 items-center rounded-lg underline underline-offset-2 ${FOCUS}`;
const MORE_ROW = `flex min-h-14 items-center gap-3 rounded-lg py-1.5 font-semibold ${FOCUS}`;

export default async function Me() {
  const who = await currentPax();
  if (!who) redirect("/connect");
  const db = getDb();
  const sheet = sheetId();
  const goalCookie = (await cookies()).get(GOAL_COOKIE)?.value;
  const [history, path, { me: copy }] = await Promise.all([
    loadHistory(db, who.id),
    loadPathView(db, who.id, goalCookie),
    loadCopy(),
  ]);

  const byDay = new Map<string, HistoryRow[]>();
  // What a PAX undid is their own doing. What anyone else undid stays, to say why the total dropped.
  const shown = history?.rows.filter((r) => r.voidedBy !== "you") ?? [];
  for (const row of shown) byDay.set(row.day, [...(byDay.get(row.day) ?? []), row]);
  const days = [...byDay];
  const older = days.slice(RECENT_SHOWN);
  const live = shown.filter((r) => r.kind === "credit" && !r.voidedBy);
  const stats = statsOf(live);
  const lines = history ? await lineSlugs(db, history.seasonId) : [];
  const posted = aosPosted(live);
  const toGo = history && posted.length > 0 ? await gauntletToGo(db, who.id, history.seasonId) : null;
  const fill = history ? wingFill(history.total, history.tiers) : await loadWing(db, who.id);

  const more = (
    <section className="mt-8">
      <h2 className="text-xl">More</h2>
      <ul className="mt-1">
        <li className="border-b border-line">
          <MoreLink href="/scorecard" name="Scorecard" detail="Every way to earn points" />
        </li>
        {sheet && who.status === "active" && (
          <li className="border-b border-line">
            <a href={sheetUrl(sheet, who.id)} target="_blank" rel="noreferrer" className={MORE_ROW}>
              <span className="min-w-0 flex-1 wrap-anywhere">
                Your tab in the Google Sheet
                <span className="block text-sm font-normal text-ink-muted">
                  Updates about every 30 minutes. Something wrong? Comment there and organizers get an email. Your Google name shows on a comment.
                </span>
              </span>
              <CaretRight size={20} weight="bold" aria-hidden className="shrink-0" />
            </a>
          </li>
        )}
        <li className="border-b border-line py-3">
          <ThemeSwitch />
        </li>
        {/* In the grace days there is no day left to remind about. */}
        {history && reminderOpen(history) && (
          <li className="border-b border-line pt-3 pb-1.5 font-semibold">
            <p className="wrap-anywhere">{copy.reminder}</p>
            <div className="flex flex-wrap gap-x-6">
              <a
                href={googleReminderUrl({ ...history, name: history.seasonName }, siteOrigin())}
                target="_blank"
                rel="noreferrer"
                className={CALENDAR}
              >
                Google Calendar
              </a>
              <a href="/reminder.ics" className={CALENDAR}>
                Apple or other calendar
              </a>
            </div>
          </li>
        )}
        <li className="border-b border-line">
          <MoreLink href="/install" name={`Put ${region.shortName} on your home screen`} />
        </li>
      </ul>
    </section>
  );

  return (
    <Frame tab="me" here="/me" crest={fill} wide>
      {history ? (
        <Plate
          label="Your total"
          title={who.name}
          value={history.total}
          line={plateLine(history.total, history.tiers, stats.posts)}
          fill={fill}
        />
      ) : (
        <h1 className="text-2xl font-black">{who.name}</h1>
      )}
      {!history ? (
        <>
          <p className="mt-2">No challenge is open right now.</p>
          <div className="max-w-[560px]">{more}</div>
        </>
      ) : (
        <NewDayCheck today={history.today} timezone={history.timezone}>
          {/* Two columns only when there is something for the first one. */}
          <div
            className={
              live.length > 0
                ? "min-[1200px]:grid min-[1200px]:grid-cols-[minmax(0,520px)_minmax(0,1fr)] min-[1200px]:items-start min-[1200px]:gap-x-12"
                : "max-w-[560px]"
            }
          >
            {live.length > 0 && (
              <div className="mb-8">
                <StatsRow stats={stats} lines={lines} />
                {posted.length > 0 && <AoList posted={posted} toGo={toGo} />}
              </div>
            )}
            <div>
              <History heading={copy.history}>
                <p className="mt-1 text-sm text-ink-muted">{listSeenText(Boolean(sheet))}</p>
                {days.length === 0 && <p className="mt-2">{copy.historyEmpty}</p>}
                {days.slice(0, RECENT_SHOWN).map(([day, rows]) => (
                  <HistoryDay key={day} day={day} rows={rows} />
                ))}
                {older.length > 0 && (
                  <details className="mt-3">
                    <summary
                      className={`flex min-h-11 cursor-pointer items-center font-semibold underline underline-offset-2 ${FOCUS}`}
                    >
                      Show {older.length} earlier {older.length === 1 ? "day" : "days"}
                    </summary>
                    {older.map(([day, rows]) => (
                      <HistoryDay key={day} day={day} rows={rows} />
                    ))}
                  </details>
                )}
              </History>
              {/* After the season's last day there is nothing left to aim at. */}
              {path && path.phase !== "closing" && path.phase !== "ended" && <Goal heading={copy.goal} path={path} />}
              {more}
            </div>
          </div>
        </NewDayCheck>
      )}
    </Frame>
  );
}

/** A row of More that opens another screen. */
function MoreLink({ href, name, detail }: { href: string; name: string; detail?: string }) {
  return (
    <Link href={href} className={MORE_ROW}>
      <span className="min-w-0 flex-1 wrap-anywhere">
        {name}
        {detail && <span className="block text-sm font-normal text-ink-muted">{detail}</span>}
      </span>
      <CaretRight size={20} weight="bold" aria-hidden className="shrink-0" />
    </Link>
  );
}

/** One day of the history: its entries, each with its Undo while it may still be undone. */
function HistoryDay({ day, rows }: { day: string; rows: HistoryRow[] }) {
  return (
    <section className="mt-4">
      <h3 className="text-sm font-semibold text-ink-muted">{shortDay(day)}</h3>
      <ul>
        {rows.map((r) => {
          const struck = r.voidedBy ? "text-ink-muted line-through" : "";
          // A correction's name already says who made it.
          const by = r.kind === "adjust" ? undefined : LOGGED_BY[r.source];
          return (
            // With large text the points and Undo go to the next line before a plain word breaks.
            <li key={r.id} className="flex min-h-14 flex-wrap items-center gap-x-2 border-b border-line py-1.5 [&_button]:ml-auto">
              <div className="min-w-[min(100%,6.5rem)] flex-1 wrap-anywhere">
                <p className={`font-semibold ${struck}`}>
                  {r.name}
                  {r.aoName ? `, ${r.aoName}` : ""}
                </p>
                {by && <p className="text-sm text-ink-muted">{by}</p>}
                {r.note && <p className="text-sm text-ink-muted">Note: {r.note}</p>}
                {r.voidedBy && <p className="text-sm font-semibold text-ink-muted">Undone by {r.voidedBy}</p>}
              </div>
              <span className={`ml-auto shrink-0 pr-2 font-bold tabular-nums ${struck}`}>
                {r.amount ?? `${r.points >= 0 ? "+" : ""}${r.points}`}
              </span>
              {r.canUndo && (
                <HistoryUndo
                  entryId={r.id}
                  what={[r.name, r.aoName, r.amount, r.note, shortDay(day)].filter(Boolean).join(", ")}
                  // A post is known by its AO. The rest need all they have: two on a day may differ only by note.
                  gone={
                    [...(r.isPost && r.aoName ? [r.aoName] : [r.name, r.aoName]), r.amount, shortDay(day)].filter(Boolean).join(", ") +
                    (r.note ? `. Note: ${r.note}` : "")
                  }
                />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

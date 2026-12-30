import { and, asc, isNotNull, isNull, ne, sql } from "drizzle-orm";
import type { Metadata } from "next";
import { compare, removalHolds, runsAt, syncBanner, syncRange, syncStatus } from "@/app/lib/attendance";
import { creditPieces, onProblem, stopIsFinal } from "@/app/lib/attendance-credit";
import { BackLink } from "@/app/back-link";
import { requireOrganizer } from "@/app/lib/auth";
import { attendanceSource, missingKeyText } from "@/app/lib/f3-bigquery";
import { lastLoggableDay, localTime, localToday } from "@/app/lib/dates";
import { monthDay, shortDay } from "@/app/lib/log-lines";
import { organizerSeason } from "@/app/lib/organizer-view";
import { region } from "@/app/lib/region";
import { currentSeason } from "@/app/lib/season";
import { getDb } from "@/db/client";
import { pax } from "@/db/schema";
import { twoColumns } from "../styles";
import { AcceptRemovals, CreditBack, KeyTestForm, LinkedList, LinkFinder, ModeForm, RunNow } from "./attendance-forms";

export const metadata: Metadata = {
  title: "Attendance",
  robots: { index: false, follow: false },
};

export default async function Attendance() {
  await requireOrganizer();
  const db = getDb();
  const s = await organizerSeason(db);
  const source = attendanceSource();
  const noKey = source.api ? null : missingKeyText(source.missing);
  const byName = asc(sql`lower(${pax.name})`);
  const linked = await db
    .select({ id: pax.id, name: pax.name, f3UserId: pax.f3UserId })
    .from(pax)
    .where(isNotNull(pax.f3UserId))
    .orderBy(byName);
  const roster = await db
    .select({ id: pax.id, name: pax.name })
    .from(pax)
    .where(and(isNull(pax.f3UserId), ne(pax.status, "hidden")))
    .orderBy(byName);

  if (!s) {
    return (
      <main>
        <BackLink href="/organizer/more">More</BackLink>
        <h1 className="text-3xl">Attendance</h1>
        <p className="mt-1 text-ink-muted">No season is loaded.</p>
      </main>
    );
  }

  const status = await syncStatus(db, s);
  const line = syncBanner(status, s.timezone);
  const holds = await removalHolds(db);
  const today = localToday(s.timezone);
  const window = syncRange(today);
  const range = { from: window.from > s.startsOn ? window.from : s.startsOn, to: window.to };
  const shown = range.from <= range.to ? await compare(db, s.id, range) : null;
  // Run it now syncs the season that is on today, as the nightly run does.
  const running = await currentSeason(db);
  const notYet = s.autopilot === "on" ? null : await onProblem(db, s);
  // Set when a stop today would be for good.
  const lastDay = stopIsFinal(s) ? shortDay(lastLoggableDay(s)) : null;
  const canCreditBack = s.autopilot !== "off" && running?.id === s.id && !noKey && creditPieces(s, today).length > 0;
  const off = !running || running.autopilot === "off" ? "The sync is off." : noKey;

  return (
    <main data-wide className={`space-y-8 min-[1200px]:space-y-0 ${twoColumns}`}>
      <div className="space-y-8">
        <section>
          <BackLink href="/organizer/more">More</BackLink>
          <h1 className="text-3xl">Attendance</h1>
          <p
            role={line.red ? "alert" : "status"}
            className={`mt-2 rounded-lg px-3 py-2 text-sm font-semibold ${
              line.red ? "border border-danger-line bg-danger-surface text-danger-ink" : "bg-sunken text-ink"
            }`}
          >
            {line.text}
          </p>
          <p className="mt-2">It reads backblasts from F3 Nation. PAX can still log, and no points are lost.</p>
          <div className="mt-3">
            <RunNow off={off} />
          </div>
          <p className="mt-3 text-ink-muted">
            Once a day, {runsAt(s.timezone)}, the app reads the last 14 days of backblasts from F3 Nation.{" "}
            {s.autopilot === "on"
              ? "Then it credits posts and Qs to linked PAX who have not logged them. A name taken off a backblast in those 14 days loses that credit. What a PAX logged or undid stays as they left it."
              : "In shadow mode it only records who was at each workout, for linked PAX. No points change."}
          </p>
          {noKey && (
            <p className="mt-2 rounded-lg bg-warn-surface px-3 py-2 text-sm font-semibold text-warn-ink">
              {region.f3 ? <>{noKey} The sync, the key test and Find F3 names wait for it.</> : noKey}
            </p>
          )}
          {status.failed && (
            <p className="mt-2 text-sm font-semibold text-danger-ink">
              Last run failed: {localTime(status.failed.at, s.timezone)}. {status.failed.detail}
            </p>
          )}
          {status.lastRun && (
            <p className="mt-2 text-sm text-ink-muted">
              {status.failed ? "Last good run" : "Last run"}: {localTime(status.lastRun.at, s.timezone)}. {status.lastRun.detail}
            </p>
          )}
        </section>

        {holds.length > 0 && (
          <section>
            <h2 className="text-lg font-bold">Removals waiting</h2>
            <div className="mt-1 space-y-6">
              {holds.map((hold) => {
                // The nightly run no longer reads these days, so only Credit back can remove them.
                const old = hold.workouts.some((w) => w.day < window.from);
                return (
                  <div key={hold.fingerprint}>
                    <p className="text-sm text-ink-muted">
                      On {localTime(hold.heldAt, s.timezone)} the app found {hold.rows} attendance rows gone from F3 Nation, more than it
                      removes at once, so it changed nothing. A workout deleted on F3 Nation after a backblast was filed on it does
                      this. Check these workouts on F3 Nation:
                    </p>
                    <ul className="mt-2 divide-y divide-line rounded-xl border border-line bg-raised">
                      {hold.workouts.map((w, i) => (
                        <li key={i} className="px-3 py-2 wrap-anywhere">
                          {w.aoName}, {shortDay(w.day)}: {w.rows} {w.rows === 1 ? "row" : "rows"}
                        </li>
                      ))}
                    </ul>
                    <p className="mb-2 mt-2 text-sm text-ink-muted">
                      If they are right, accept them.{" "}
                      {old ? "These days are too old for the nightly run, so Credit back" : "The next run that covers these days"} then removes
                      exactly these rows, once
                      {s.autopilot === "on" && ", and takes back what they credited in the last 14 days"}. If the list has changed by then, it
                      changes nothing again and shows the new list here.
                    </p>
                    <AcceptRemovals fingerprint={hold.fingerprint} accepted={hold.accepted} by={old ? "Credit back" : "The next run"} />
                  </div>
                );
              })}
            </div>
          </section>
        )}

        <section>
          <h2 className="text-lg font-bold">Mode for {s.name}</h2>
          {s.autopilot === "on" && <p className="mt-1">Crediting posts from backblasts is on.</p>}
          <div className="mt-2">
            <ModeForm seasonId={s.id} mode={s.autopilot} notYet={notYet} lastDay={lastDay} />
          </div>
          {s.autopilot === "on" && lastDay && (
            <p className="mt-2 text-sm font-semibold">
              If you stop now, On cannot open again this season. It needs 7 more days in Shadow, and the last day to log is {lastDay}.
            </p>
          )}
          {s.autopilot === "shadow" && !notYet && (
            <p className="mt-2 text-sm text-ink-muted">
              Before On: at least 90% of self-logged posts should have a matching attendance row, 8 to 10 PAX should have
              checked theirs, and PAX should know that backblasts will credit posts.
            </p>
          )}
        </section>

        {canCreditBack && (
          <section>
            <h2 className="text-lg font-bold">Credit back to {monthDay(s.startsOn)}</h2>
            <p className="mb-2 mt-1 text-sm text-ink-muted">
              Adds the posts and Qs of the season so far that backblasts show and nobody logged. The preview counts them and
              changes no points. Awards they complete, such as a 6 Pack, are not in the count.
            </p>
            <CreditBack seasonId={s.id} startsOn={s.startsOn} on={s.autopilot === "on"} />
          </section>
        )}

        <section>
          <h2 className="text-lg font-bold">Key test</h2>
          <p className="mb-2 mt-1 text-sm text-ink-muted">
            Reads the last 30 days from F3 Nation on the server and shows totals only. The key never leaves the server.
          </p>
          <KeyTestForm />
        </section>
      </div>

      <div className="space-y-8 min-[1200px]:pt-12">
        <section>
          <h2 className="text-lg font-bold">Link PAX</h2>
          <p className="mb-2 mt-1 text-sm text-ink-muted">
            Lists F3 names at the last 14 days of workouts that no PAX is linked to. Pick the roster name for each one you
            are sure of, then press Link. For someone new, press Add, then send them the link it shows. Names you do
            neither for are not saved.
            {s.autopilot === "on" && " After an Unlink, the next run takes back what backblasts credited them in the last 14 days."}
          </p>
          <LinkFinder roster={roster} />
          <LinkedList linked={linked.map((p) => ({ ...p, f3UserId: p.f3UserId! }))} />
        </section>

        <section>
          <h2 className="text-lg font-bold">Compared with self-logged posts</h2>
          {shown ? (
            <>
              <p className="mt-1 text-sm text-ink-muted">
                Linked PAX, {shortDay(range.from)} to {shortDay(range.to)}. A match is the same PAX, AO and day.
              </p>
              <dl className="mt-2 divide-y divide-line rounded-xl border border-line bg-raised">
                {[
                  ["Self-logged posts with a matching attendance row", shown.matched],
                  ["Self-logged posts without one", shown.unmatched],
                  ["Attendance rows with no self-logged post", shown.rowsOnly],
                ].map(([label, n]) => (
                  <div key={label} className="flex items-center gap-3 px-3 py-2">
                    <dt className="min-w-0 flex-1 text-sm">{label}</dt>
                    <dd className="font-bold">{n}</dd>
                  </div>
                ))}
              </dl>
            </>
          ) : (
            <p className="mt-1">The season has not started, so there is nothing to compare yet.</p>
          )}
        </section>
      </div>
    </main>
  );
}

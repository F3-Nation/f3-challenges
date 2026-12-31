import type { Db } from "@/db/client";
import { creditAttendance, creditSummary } from "./attendance-credit";
import { linkByName, recordFailure, recordRun, syncAttendance, syncRange, syncSummary } from "./attendance";
import { localToday } from "./dates";
import { attendanceSource } from "./f3-bigquery";
import { F3Error } from "./f3-nation";
import type { currentSeason } from "./season";

type Season = Awaited<ReturnType<typeof currentSeason>>;

/**
 * One attendance sync, as the nightly cron and an organizer's "Run it now" both
 * run it. In shadow mode it writes attendance rows and the heartbeat only, never
 * the ledger. In on mode a good sync then credits posts and Qs. `status` and
 * `body` are the cron route's answer.
 */
export async function runAttendanceSync(db: Db, s: Season): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!s || s.autopilot === "off") return { status: 200, body: { ran: false, reason: "The attendance sync is off." } };
  const source = attendanceSource();
  if (!source.api) return { status: 503, body: { ran: false, error: `${source.missing} is not set.` } };

  const range = syncRange(localToday(s.timezone));
  // Before the sync, so a PAX linked tonight is credited tonight. The sync does
  // not need it, so a failure here waits for the next run.
  const names = await linkByName(db, source.api).then(
    (n) => (n ? `Linked ${n} PAX by F3 name.` : ""),
    (e: unknown) => {
      console.error(`Linking by F3 name: ${e instanceof F3Error ? e.detail : String((e as Error)?.name ?? e)}`);
      return "F3 names could not be checked for new links. The next run tries again.";
    },
  );
  const result = await syncAttendance(db, source.api, range);
  if (!result.ok) {
    // The good-run heartbeat is left alone, so the organizer's sync notice shows
    // if this keeps failing. The reason, in plain words, shows on the attendance page.
    console.error(`Attendance sync: ${result.reason}`);
    await recordFailure(db, result.reason);
    return { status: 502, body: { ran: false, error: result.reason } };
  }
  const { workouts, closed, rows, added, removed, unlinked } = result;
  const body = { ran: true, mode: s.autopilot, workouts, closed, unknownAos: result.unknownAos.length, rows, added, removed, unlinked };
  if (s.autopilot !== "on") {
    await recordRun(db, syncSummary(s.autopilot, result, names));
    return { status: 200, body };
  }
  try {
    const credits = await creditAttendance(db, s.id, range);
    await recordRun(db, syncSummary("on", result, [names, creditSummary(credits)].filter(Boolean).join(" ")));
    const { credited, voided, failed } = credits;
    return { status: failed ? 500 : 200, body: { ...body, credited, voided, failed } };
  } catch (e) {
    const reason = "The backblasts were read, but the credits did not finish. The next run picks up where it stopped.";
    console.error(`Attendance credits: ${e instanceof Error ? e.message : String(e)}`);
    await recordFailure(db, reason);
    return { status: 500, body: { ran: false, error: reason } };
  }
}

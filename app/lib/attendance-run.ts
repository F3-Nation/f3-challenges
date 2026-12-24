import type { Db } from "@/db/client";
import { recordFailure, recordRun, syncAttendance, syncRange, syncSummary } from "./attendance";
import { localToday } from "./dates";
import { attendanceSource } from "./f3-bigquery";
import type { currentSeason } from "./season";

type Season = Awaited<ReturnType<typeof currentSeason>>;

/**
 * One attendance sync, as the nightly cron and an organizer's "Run it now" both
 * run it. In shadow mode it writes attendance rows and the heartbeat only, never
 * the ledger. `status` and `body` are the cron route's answer.
 */
export async function runAttendanceSync(db: Db, s: Season): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!s || s.autopilot === "off") return { status: 200, body: { ran: false, reason: "The attendance sync is off." } };
  const source = attendanceSource();
  if (!source.api) return { status: 503, body: { ran: false, error: `${source.missing} is not set.` } };

  const result = await syncAttendance(db, source.api, syncRange(localToday(s.timezone)));
  if (!result.ok) {
    // The good-run heartbeat is left alone, so the organizer's sync notice shows
    // if this keeps failing. The reason, in plain words, shows on the attendance page.
    console.error(`Attendance sync: ${result.reason}`);
    await recordFailure(db, result.reason);
    return { status: 502, body: { ran: false, error: result.reason } };
  }
  await recordRun(db, syncSummary(s.autopilot, result));
  const { workouts, closed, rows, added, removed, unlinked } = result;
  return {
    status: 200,
    body: { ran: true, mode: s.autopilot, workouts, closed, unknownAos: result.unknownAos.length, rows, added, removed, unlinked },
  };
}

import { createHash, timingSafeEqual } from "node:crypto";
import { recordFailure, recordRun, syncAttendance, syncRange, syncSummary } from "@/app/lib/attendance";
import { localToday } from "@/app/lib/dates";
import { f3FromEnv } from "@/app/lib/f3-nation";
import { currentSeason } from "@/app/lib/season";
import { getDb } from "@/db/client";

// Vercel's cron calls this once a day (vercel.json: 02:00 UTC, about 8 pm
// Central, 9 pm in daylight time), with CRON_SECRET as the bearer token. It reads F3 Nation and, in shadow mode, writes attendance rows
// and the heartbeat only: never the ledger. The answer holds counts, never a PAX.
export const dynamic = "force-dynamic";

const sha = (v: string) => createHash("sha256").update(v).digest();

/** Equal-length hashes, so the comparison takes the same time for any input. */
function allowed(header: string | null): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false; // unset means closed, never open
  const given = /^Bearer (.+)$/.exec(header ?? "")?.[1] ?? "";
  return timingSafeEqual(sha(given), sha(secret));
}

const reply = (status: number, body: Record<string, unknown>) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(req: Request) {
  if (!allowed(req.headers.get("authorization"))) return reply(401, { error: "Not allowed." });

  const db = getDb();
  const s = await currentSeason(db);
  if (!s || s.autopilot === "off") return reply(200, { ran: false, reason: "The attendance sync is off." });
  const api = f3FromEnv();
  if (!api) return reply(503, { ran: false, error: "F3_NATION_API_KEY is not set." });

  const result = await syncAttendance(db, api, syncRange(localToday(s.timezone)));
  if (!result.ok) {
    // The good-run heartbeat is left alone, so the organizer banner turns red
    // if this keeps failing. The reason, in plain words, shows on the attendance page.
    console.error(`Attendance sync: ${result.reason}`);
    await recordFailure(db, result.reason);
    return reply(502, { ran: false, error: result.reason });
  }
  await recordRun(db, syncSummary(s.autopilot, result));
  const { workouts, closed, rows, added, removed, unlinked } = result;
  return reply(200, {
    ran: true,
    mode: s.autopilot,
    workouts,
    closed,
    unknownAos: result.unknownAos.length,
    rows,
    added,
    removed,
    unlinked,
  });
}

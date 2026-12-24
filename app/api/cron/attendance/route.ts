import { createHash, timingSafeEqual } from "node:crypto";
import { evaluateEveryone } from "@/app/lib/awards";
import { runAttendanceSync } from "@/app/lib/attendance-run";
import { currentSeason } from "@/app/lib/season";
import { getDb } from "@/db/client";

// An EventBridge schedule calls this once a day at 02:00 UTC through a small
// caller Lambda (infra/envs/prod), with CRON_SECRET as the bearer token. It
// reads F3 Nation and, in shadow mode, writes attendance rows and the heartbeat
// only: never the ledger. Then, in every mode, it works out
// the 6 Pack and Gauntlet awards for everyone. The answer holds counts, never a PAX.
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
  const sync = await runAttendanceSync(db, s);
  if (!s) return reply(sync.status, sync.body);
  // Awards run every day whatever the sync mode, off included. They read the
  // ledger only, so they never wait on F3 Nation. A failure here is added to
  // the answer and never replaces the sync's own result.
  try {
    const awards = await evaluateEveryone(db, s.id);
    const status = awards.failed > 0 && sync.status === 200 ? 500 : sync.status;
    return reply(status, { ...sync.body, awards });
  } catch (e) {
    console.error(`Awards: ${e instanceof Error ? e.message : String(e)}`);
    return reply(sync.status === 200 ? 500 : sync.status, {
      ...sync.body,
      awards: { error: "The awards did not run. The next daily run tries again." },
    });
  }
}

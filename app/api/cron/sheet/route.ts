import { cronAllowed } from "@/app/lib/cron-auth";
import { copyToSheet, google, sendComments } from "@/app/lib/sheet";
import { sheetId } from "@/app/lib/sheet-url";
import { getDb } from "@/db/client";

// The same caller as the attendance route calls this every 30 minutes. It copies
// the ledger to the region's Google Sheet and emails new comments to organizers.
// The answer holds counts, never a PAX. A region with no Sheet stops here, before
// the database wakes.
export const dynamic = "force-dynamic";

const reply = (status: number, body: Record<string, unknown>) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(req: Request) {
  if (!cronAllowed(req.headers.get("authorization"))) return reply(401, { error: "Not allowed." });
  const id = sheetId();
  if (!id) return reply(200, { ran: false, reason: "This region has no Google Sheet." });
  const account = process.env.GOOGLE_SA_JSON?.trim();
  if (!account) return reply(503, { ran: false, reason: "GOOGLE_SA_JSON is not set." });

  const db = getDb();
  const call = google(account);
  let status = 200;
  // One failing never stops the other.
  const part = async (name: string, run: () => Promise<object>) => {
    try {
      return await run();
    } catch (e) {
      status = 500;
      console.error(`Google Sheet, ${name}: ${(e as Error).message.split("\n")[0].slice(0, 200)}`);
      return { error: "Failed. The next run tries again." };
    }
  };
  // Comments first: they are quick, and a slow copy must not use up their time.
  const comments =
    process.env.SEND_EMAIL === "1" ? await part("comments", () => sendComments(db, call, id)) : { skipped: "Email is off here." };
  const copy = await part("copy", () => copyToSheet(db, call, id));
  return reply(status, { ran: true, copy, comments });
}

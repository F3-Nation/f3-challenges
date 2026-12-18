import { createHash, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db/client";
import { heartbeat } from "@/db/schema";

// The nightly backup job (a separate private repo) calls this when its dump has
// restored and matched. POST only: any other method gets 405 from Next.
const Body = z.object({
  job: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/, "job must be a short lowercase name"),
  detail: z.string().max(300).optional(),
});

const sha = (v: string) => createHash("sha256").update(v).digest();

/** Equal-length hashes, so the comparison takes the same time for any input. */
function allowed(header: string | null): boolean {
  const secret = process.env.OPS_SECRET;
  if (!secret) return false; // unset means closed, never open
  const given = /^Bearer (.+)$/.exec(header ?? "")?.[1] ?? "";
  return timingSafeEqual(sha(given), sha(secret));
}

const reply = (status: number, error?: string) =>
  error
    ? Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } })
    : new Response(null, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: Request) {
  if (!allowed(req.headers.get("authorization"))) return reply(401, "Not allowed.");
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return reply(400, parsed.error.issues[0].message);

  const { job, detail } = parsed.data;
  await getDb()
    .insert(heartbeat)
    .values({ job, detail })
    .onConflictDoUpdate({ target: heartbeat.job, set: { at: sql`now()`, detail: detail ?? null } });
  return reply(204);
}

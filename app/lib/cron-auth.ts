import { createHash, timingSafeEqual } from "node:crypto";

const sha = (v: string) => createHash("sha256").update(v).digest();

/** Whether a scheduled call carries CRON_SECRET. Equal-length hashes, so the comparison takes the same time for any input. */
export function cronAllowed(header: string | null): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false; // unset means closed, never open
  const given = /^Bearer (.+)$/.exec(header ?? "")?.[1] ?? "";
  return timingSafeEqual(sha(given), sha(secret));
}

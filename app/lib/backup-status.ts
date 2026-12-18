import { eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { heartbeat } from "@/db/schema";

/** Red after this many hours. The job runs nightly, so 26 allows one late run. */
export const STALE_HOURS = 26;

export type BackupStatus = {
  /** Whole hours since the last backup reported in, or null if none has. */
  ageHours: number | null;
  /** Ledger entries the backup proved, or null if the report has none. */
  entries: number | null;
  stale: boolean;
};

/**
 * The backup job reports "live: <pax-seasons>|<entries>|<points>|<hash>". Only
 * the entry count is shown. A report in any other shape counts as none.
 */
export function entriesFrom(detail: string | null): number | null {
  const found = /^live:\s*\d+\|(\d+)\|/.exec(detail ?? "");
  return found ? Number(found[1]) : null;
}

export function statusOf(row: { at: Date; detail: string | null } | undefined, now: Date): BackupStatus {
  if (!row) return { ageHours: null, entries: null, stale: true };
  const hours = Math.max(0, (now.getTime() - row.at.getTime()) / 3_600_000);
  return { ageHours: Math.floor(hours), entries: entriesFrom(row.detail), stale: hours > STALE_HOURS };
}

export async function backupStatus(db: Db, now = new Date()): Promise<BackupStatus> {
  const [row] = await db.select().from(heartbeat).where(eq(heartbeat.job, "backup"));
  return statusOf(row, now);
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** One sentence, ending in a period, so the red warning can follow it. */
export function bannerText(s: BackupStatus): string {
  if (s.ageHours === null) return "No tested backup has reported in yet.";
  const ago = s.ageHours === 0 ? "under an hour ago" : `${count(s.ageHours, "hour", "hours")} ago`;
  return `Last tested backup: ${ago}${s.entries === null ? "" : `, ${count(s.entries, "entry", "entries")}`}.`;
}

const CHECK = "Check the nightly backup before anything else.";

/** What the organizer banner says, and whether it is red. Red also says what to do. */
export function banner(s: BackupStatus | "unreadable"): { text: string; red: boolean } {
  if (s === "unreadable") return { text: `The backup status could not be read. ${CHECK}`, red: true };
  return s.stale ? { text: `${bannerText(s)} ${CHECK}`, red: true } : { text: bannerText(s), red: false };
}

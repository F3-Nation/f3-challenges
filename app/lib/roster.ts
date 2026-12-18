import type { Db } from "@/db/client";
import { pax } from "@/db/schema";
import { newId } from "./ids";
import { issueLink } from "./pax-session";

/** Longest name accepted, and most names in one paste. */
export const NAME_MAX = 60;
export const ROSTER_MAX = 200;

export type RosterResult = {
  /** Each new PAX with the raw link token. Shown once and never stored. */
  added: { id: string; name: string; token: string }[];
  /** Names that were already on the roster, in any letter case. */
  skipped: string[];
};

/** The names in a pasted box: trimmed, no blanks, no repeats in any letter case. */
export function cleanNames(names: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of names) {
    const name = raw.trim().replace(/\s+/g, " ");
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push(name);
  }
  return out;
}

/**
 * Adds each new name as an active PAX with a personal link. A name that exists
 * in any letter case is skipped. Nothing here stores the raw link, so the caller
 * shows it once.
 */
export async function importRoster(db: Db, names: string[], actor: string): Promise<RosterResult> {
  const result: RosterResult = { added: [], skipped: [] };
  for (const name of cleanNames(names)) {
    const id = newId();
    // The unique index on lower(name) makes a repeat insert nothing, so two
    // organizers pasting at once cannot create a pair.
    const token = await db.transaction(async (tx) => {
      const [row] = await tx.insert(pax).values({ id, name }).onConflictDoNothing().returning({ id: pax.id });
      return row ? issueLink(tx, id, actor) : undefined;
    });
    if (token) result.added.push({ id, name, token });
    else result.skipped.push(name);
  }
  return result;
}

import { eq, sql } from "drizzle-orm";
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

/**
 * Adds one PAX with a personal link, already linked to their F3 user, so the
 * attendance sync knows them. It changes nobody who is already here. Nothing
 * stores the raw link.
 */
export async function addFromF3(
  db: Db,
  who: { userId: number; name: string },
  actor: string,
): Promise<{ ok: true; name: string; token: string } | { ok: false; reason: string }> {
  const id = newId();
  const token = await db.transaction(async (tx) => {
    const [row] = await tx.insert(pax).values({ id, name: who.name, f3UserId: who.userId }).onConflictDoNothing().returning({ id: pax.id });
    return row ? issueLink(tx, id, actor) : undefined;
  });
  if (token) return { ok: true, name: who.name, token };
  const [linked] = await db.select({ id: pax.id }).from(pax).where(eq(pax.f3UserId, who.userId));
  return {
    ok: false,
    reason: linked ? "That F3 user is already linked to a PAX. For a link, press New link on that PAX." : "Another PAX already has that name. Link them instead, or change the name.",
  };
}

/** Reads "Old Name -> New Name", with "; " between several. Refuses the whole line if any part is unclear. */
export function parseRenames(line: string): { from: string; to: string }[] {
  return line.split(";").map((part) => {
    const names = part.split("->").map((n) => n.replace(/\s+/g, " ").trim());
    if (names.length !== 2 || names.some((n) => !n)) throw new Error(`Write it as "Old Name -> New Name", not "${part.trim()}".`);
    const [from, to] = names;
    if (to.length > NAME_MAX) throw new Error(`Keep the name to ${NAME_MAX} characters or fewer.`);
    return { from, to };
  });
}

/**
 * Renames PAX found by the name they have now, in any letter case. All of them
 * or none. Links, points and sign-ins hang off the id, so they do not change.
 */
export async function renamePax(db: Db, renames: { from: string; to: string }[]): Promise<void> {
  await db.transaction(async (tx) => {
    for (const { from, to } of renames) {
      const [taken] = await tx.select({ name: pax.name }).from(pax).where(sql`lower(${pax.name}) = lower(${to}) and lower(${pax.name}) <> lower(${from})`);
      if (taken) throw new Error(`Another PAX is already called ${taken.name}. Nobody was renamed.`);
      const rows = await tx.update(pax).set({ name: to }).where(sql`lower(${pax.name}) = lower(${from})`).returning({ id: pax.id });
      if (!rows.length) throw new Error(`No PAX is called ${from}. Nobody was renamed.`);
    }
  });
}

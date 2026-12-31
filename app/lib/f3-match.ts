import type { F3Attendance, F3Event, F3Person } from "./f3-nation";

// Which F3 account is whose, by fixed rules. A name links a PAX only when it is
// the only one it could be. Anything less is a suggestion for an organizer.
// Some PAX have no F3 account and never will, such as a PAX's kid with no Slack.
// Their names are typed on the backblast, and attendance.ts reads them from there.

type Named = { id: string; name: string };

/** A name as it is compared: no case, spaces or punctuation, and without the region's name after it. */
export function plainKey(name: string, region: string): string {
  const own = region.replace(/^f3\s+/i, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return name
    .normalize("NFKC")
    .replace(new RegExp(`(?<![\\p{L}\\p{N}])(f3\\s*)?${own}(\\s*f3)?(?![\\p{L}\\p{N}])`, "giu"), " ")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

/** Every key an F3 name can be known by: "Fake Name (Rocket)" is also Rocket. "FNG" is nobody's name. */
export function nameKeys(name: string, region: string): Set<string> {
  const parts = [name, name.replace(/\([^)]*\)/g, " "), ...[...name.matchAll(/\(([^)]*)\)/g)].map((m) => m[1])];
  return new Set(parts.map((p) => plainKey(p, region)).filter((k) => k.length > 1 && k !== "fng"));
}

/** Items by key, so a key that more than one of them has can be seen. */
function byKey<T>(items: T[], keysOf: (t: T) => Iterable<string>): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) for (const k of keysOf(item)) out.set(k, [...(out.get(k) ?? []), item]);
  return out;
}

/**
 * The links that need nobody to confirm them: one PAX and one F3 account share a
 * name, and no other PAX or account has it. `everyone` is the whole roster and
 * `people` every account tied to the region, linked or not, so a name two of
 * them share links neither.
 */
export function sureLinks(everyone: Named[], open: Set<string>, people: F3Person[], linked: Set<number>, region: string): { paxId: string; userId: number }[] {
  const accounts = byKey(people, (p) => nameKeys(p.f3Name, region));
  const roster = byKey(everyone, (p) => [plainKey(p.name, region)]);
  return [...roster].flatMap(([key, pax]) => {
    const found = accounts.get(key) ?? [];
    if (pax.length !== 1 || found.length !== 1 || !open.has(pax[0].id) || linked.has(found[0].userId)) return [];
    // An account that answers to two PAX's names, such as "One (Two)", is nobody's for sure.
    const claims = [...nameKeys(found[0].f3Name, region)].filter((k) => roster.has(k));
    return claims.length === 1 ? [{ paxId: pax[0].id, userId: found[0].userId }] : [];
  });
}

/**
 * The PAX typed on one workout's backblast who have no attendance row to go by.
 * A name that someone recorded there also has is that person, so it is left out.
 */
export function typedPax<T extends Named>(everyone: T[], event: Pick<F3Event, "typedPax">, there: F3Attendance[], region: string): T[] {
  if (!event.typedPax?.length) return [];
  const typed = new Set(event.typedPax.flatMap((n) => [...nameKeys(n, region)]));
  const recorded = new Set(there.flatMap((r) => [...nameKeys(r.user.f3Name ?? "", region)]));
  return [...byKey(everyone, (p) => [plainKey(p.name, region)])]
    .filter(([key, pax]) => pax.length === 1 && typed.has(key) && !recorded.has(key))
    .map(([, pax]) => pax[0]);
}

/** Workouts an account and a typed name must share before it is worth suggesting. */
export const MIN_SHARED = 3;

/**
 * The PAX each unlinked account may be, from who was typed where. It is
 * suggested when that PAX was typed at every workout the account was at, the
 * account was at every one the PAX was typed at, bar one in ten each way, and
 * nobody else fits.
 */
export function likelyLinks(at: Map<number, Set<number>>, typedAt: Map<string, Set<number>>): Map<number, { paxId: string; shared: number }> {
  const fits = [...at].flatMap(([userId, workouts]) =>
    [...typedAt].flatMap(([paxId, typed]) => {
      const shared = [...workouts].filter((w) => typed.has(w)).length;
      return shared >= MIN_SHARED && shared >= 0.9 * Math.max(workouts.size, typed.size) ? [{ userId, paxId, shared }] : [];
    }),
  );
  return new Map(
    fits
      .filter((f) => fits.filter((g) => g.userId === f.userId || g.paxId === f.paxId).length === 1)
      .map(({ userId, paxId, shared }) => [userId, { paxId, shared }]),
  );
}

import type { F3Api } from "./f3-nation";
import { parseCsv } from "./form-import";
import { NAME_MAX, ROSTER_MAX } from "./roster";

// The roster as F3 Nation's attendance suggests it, and the CSV a person
// reviews before anyone is added. scripts/roster.ts reads and writes the files.

export type RegionPax = { userId: number; name: string; posts: number; lastPost: string };

/** Everyone at `minPosts` or more of the region's workouts from `from` to `to`, by name. */
export async function regionPax(api: F3Api, range: { from: string; to: string }, minPosts: number): Promise<RegionPax[]> {
  const found = new Map<number, RegionPax>();
  for (const e of await api.events(range.from, range.to)) {
    // One post per PAX per workout, whatever roles they had.
    const there = new Map((await api.attendance(e.id)).filter((r) => !r.isPlanned).map((r) => [r.userId, r]));
    for (const r of there.values()) {
      const p = found.get(r.userId) ?? { userId: r.userId, name: "", posts: 0, lastPost: "" };
      p.posts++;
      // The name at their newest workout, in case it has changed.
      const name = r.user.f3Name?.trim().replace(/\s+/g, " ");
      if (e.day >= p.lastPost) {
        p.lastPost = e.day;
        p.name = name || p.name;
      } else p.name ||= name ?? "";
      found.set(r.userId, p);
    }
  }
  return [...found.values()].filter((p) => p.posts >= minPosts).sort((a, b) => a.name.localeCompare(b.name));
}

/** What a person should look at before this name goes on the board. */
export function nameNote(name: string): string {
  if (!name) return "no name";
  if (name.length > NAME_MAX) return `longer than ${NAME_MAX} characters`;
  if (/[^\p{L}\p{N} .,'\u2019&!-]/u.test(name)) return "unusual characters";
  return name.length > 25 ? "long" : "";
}

const quote = (v: string | number) => `"${String(v).replaceAll('"', '""')}"`;

export const rosterCsv = (list: RegionPax[]): string =>
  [
    "f3_user_id,name,posts,last_post,check",
    ...list.map((p) => [p.userId, p.name, p.posts, p.lastPost, nameNote(p.name)].map(quote).join(",")),
  ].join("\n") + "\n";

/** The reviewed file. Throws one line for each problem, by line number, before anyone is added. */
export function readRoster(text: string): { userId: number; name: string }[] {
  const [header = [], ...rows] = parseCsv(text);
  const at = (column: string) => header.findIndex((h) => h.trim().toLowerCase() === column);
  const [idAt, nameAt] = [at("f3_user_id"), at("name")];
  if (idAt < 0 || nameAt < 0) throw new Error("The first row needs these columns: f3_user_id, name.");

  const problems: string[] = [];
  const ids = new Set<number>();
  const names = new Set<string>();
  const list = rows.map((row, i) => {
    const say = (what: string) => problems.push(`Row ${i + 2}: ${what}`);
    const id = row[idAt]?.trim() ?? "";
    const userId = Number(id);
    const name = (row[nameAt] ?? "").trim().replace(/\s+/g, " ");
    if (!/^[1-9]\d{0,9}$/.test(id) || userId > 2_147_483_647) say("the F3 user id is not a whole number.");
    else if (ids.has(userId)) say("that F3 user id is in the file twice.");
    if (!name) say("there is no name.");
    else if (name.length > NAME_MAX) say(`the name is longer than ${NAME_MAX} characters.`);
    else if (names.has(name.toLowerCase())) say("that name is in the file twice.");
    ids.add(userId);
    names.add(name.toLowerCase());
    return { userId, name };
  });
  if (!list.length) problems.push("The file has no PAX in it.");
  if (list.length > ROSTER_MAX) problems.push(`The file has more than ${ROSTER_MAX} PAX.`);
  if (problems.length) throw new Error(problems.join("\n"));
  return list;
}

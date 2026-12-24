import type { BoardRow } from "./board";

/** The PAX at one total next to yours. `paxId` is set when there is one, so the row can link. */
export type NearGroup = { rank: number; points: number; names: string; gap: string; paxId: string | null };
export type AroundYou =
  | { kind: "none" } // no points yet, so no place
  | { kind: "placed"; above: NearGroup | null; you: { rank: number; points: number; line: string }; below: NearGroup | null };

export const namesOf = (g: { name: string }[]) =>
  g.length === 1 ? g[0].name : g.length === 2 ? `${g[0].name} and ${g[1].name}` : `${g[0].name} and ${g.length - 1} others`;

/** How far another total is from yours, as a fact. */
export const gapOf = (theirs: number, yours: number) =>
  theirs === yours ? "Tied with you" : theirs > yours ? `${theirs - yours} ahead` : `${yours - theirs} back`;

/** Facts only: who is next up, who is next back, and how far. */
export function aroundYou(rows: BoardRow[], viewerId: string, toNextTier: string): AroundYou {
  const me = rows.find((r) => r.paxId === viewerId);
  if (!me) return { kind: "none" };
  const others = rows.filter((r) => r.paxId !== viewerId);
  const above = others.filter((r) => r.points > me.points);
  const below = others.filter((r) => r.points < me.points);
  const tied = others.filter((r) => r.points === me.points);

  const near = (side: BoardRow[], next: BoardRow | undefined): NearGroup | null => {
    if (!next) return null;
    const g = side.filter((r) => r.points === next.points);
    return { rank: next.rank, points: next.points, names: namesOf(g), gap: gapOf(next.points, me.points), paxId: g.length === 1 ? next.paxId : null };
  };
  const up = near(above, above.at(-1));
  const down = near(below, below[0]);

  const line = up
    ? tied.length ? `Tied with ${namesOf(tied)}` : toNextTier
    : tied.length ? `Tied for first with ${namesOf(tied)}`
      : down ? `Out front by ${me.points - down.points}` : toNextTier;
  return { kind: "placed", above: up, you: { rank: me.rank, points: me.points, line }, below: down };
}

import { lastLoggableDay, seasonPhase, type SeasonDays } from "./dates";

export type FrontPageView =
  | { kind: "opening" }
  | { kind: "open" | "closing" | "ended"; name: string; startsOn: string; endsOn: string; lastDay: string };

/** The opening page until a public season starts. The pilot is not public, so it never shows here. */
export function frontPageOf(
  s: (SeasonDays & { name: string; isPublic: boolean }) | undefined,
  today: string,
): FrontPageView {
  if (!s?.isPublic) return { kind: "opening" };
  const phase = seasonPhase(s, today);
  if (phase === "before") return { kind: "opening" };
  return { kind: phase, name: s.name, startsOn: s.startsOn, endsOn: s.endsOn, lastDay: lastLoggableDay(s) };
}

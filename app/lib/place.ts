/** A place in words: "1st", "2nd", "11th", "21st". */
export function placeOf(n: number): string {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  return `${n}${(!teen && ["st", "nd", "rd"][(n % 10) - 1]) || "th"}`;
}

/** How far another PAX is from you, or null until both have points. */
export function gapLine(theirs: number, yours: number): string | null {
  if (theirs <= 0 || yours <= 0) return null;
  if (theirs === yours) return "Tied with you";
  return theirs > yours ? `${theirs - yours} ahead of you` : `${yours - theirs} behind you`;
}

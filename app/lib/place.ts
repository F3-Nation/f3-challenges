/** A place in words: "1st", "2nd", "11th", "21st". */
export function placeOf(n: number): string {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  return `${n}${(!teen && ["st", "nd", "rd"][(n % 10) - 1]) || "th"}`;
}

import { expect, it } from "vitest";
import { gapLine, placeOf } from "@/app/lib/place";

it.each([
  [1, "1st"],
  [2, "2nd"],
  [3, "3rd"],
  [4, "4th"],
  [10, "10th"],
  [11, "11th"],
  [12, "12th"],
  [13, "13th"],
  [21, "21st"],
  [22, "22nd"],
  [23, "23rd"],
  [101, "101st"],
  [111, "111th"],
])("place %i reads %s", (n, words) => {
  expect(placeOf(n)).toBe(words);
});

it.each([
  [5, 2, "3 ahead of you"],
  [2, 5, "3 behind you"],
  [4, 4, "Tied with you"],
  [0, 4, null],
  [4, 0, null],
  [-3, 4, null],
  [0, 0, null],
])("%i points against your %i reads %s", (theirs, yours, words) => {
  expect(gapLine(theirs, yours)).toBe(words);
});

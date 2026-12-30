// Pure helpers for the weight sheet. No database here, so the browser can import it.
import { amountText, longDay } from "./log-lines";

/** What an adult can weigh, in pounds. The database holds the same limits. */
export const POUNDS_MIN = 80;
export const POUNDS_MAX = 700;
/** The first days of a line, when a PAX may still change their starting weight. */
export const START_DAYS = 7;

export const POUNDS_MESSAGE = `Enter a weight in pounds from ${POUNDS_MIN} to ${POUNDS_MAX}, like 201 or 201.5.`;
export const startFixed = (lastDay: string) => `Your starting weight cannot change after ${longDay(lastDay)}.`;

/** A weight box, read as text: up to one decimal, inside the limits. Null when it is not. */
export function poundsOf(text: string): number | null {
  const t = text.trim();
  if (!/^\d{2,3}(\.\d?)?$/.test(t)) return null;
  const n = Number(t);
  return n >= POUNDS_MIN && n <= POUNDS_MAX ? n : null;
}

/** Pounds down from `start`, never below 0. Counted in tenths, so 200.1 less 190.1 is 10. */
export const poundsLost = (start: number, now: number) => Math.max(0, Math.round(start * 10) - Math.round(now * 10)) / 10;

/** "4.5 of 10 lbs lost" */
export const lostText = (lost: number, goal: number) => `${amountText(lost)} of ${goal} lbs lost`;

/** One PAX's own weights on one line, for that PAX's log page only. */
export type WeightLine = {
  activityId: string;
  /** The pounds to lose. */
  goal: number;
  start: number | null;
  /** The day the starting weight was first saved. A later weight is for that day or after. */
  startDay: string | null;
  /** Whether the starting weight may be set or changed today. */
  startOpen: boolean;
  /** The last day it may be changed. */
  startLastDay: string;
  /** One a day at most, newest first. */
  weights: { day: string; pounds: number }[];
  /** Pounds down at the newest weight. */
  lost: number;
  /** An organizer took this line's points away, so weights do not pay it again. */
  removed: boolean;
};

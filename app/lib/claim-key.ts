import { weekStart } from "./dates";

export type CapPeriod = "day" | "week" | "month" | "season";

export function periodKey(period: CapPeriod, day: string): string {
  if (period === "day") return day;
  if (period === "week") return `w${weekStart(day)}`;
  if (period === "month") return day.slice(0, 7);
  return "season";
}

/**
 * What one credit uses up. Two live credits can never share a key, because
 * ledger_claim_unq is unique on (claim_key, attempt). A cap of 3 a day is
 * three slots: 0, 1 and 2.
 */
export function claimKey(a: {
  paxId: string;
  activityId: string;
  aoId: string | null; // pass the AO only when the rule is per AO
  period: CapPeriod;
  day: string;
  slot: number;
}): string {
  return [
    a.paxId,
    a.activityId,
    a.aoId ?? "-",
    periodKey(a.period, a.day),
    a.slot,
  ].join("|");
}

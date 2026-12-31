"use server";

import { refresh, revalidatePath } from "next/cache";
import { z } from "zod";
import { NEW_DAY } from "@/app/lib/dates";
import { credit, totals, voidEntry } from "@/app/lib/ledger";
import { amountWithUnit, counterNote } from "@/app/lib/log-lines";
import { seasonToday } from "@/app/lib/log-view";
import { currentPax } from "@/app/lib/pax-session";
import { crossedTier } from "@/app/lib/path";
import { addProgress, amountOrRest } from "@/app/lib/progress";
import { type AwardChanges, awardNet, awardsNotice, evaluateAwardsAfterLog, settleVoid } from "@/app/lib/awards";
import { lostText } from "@/app/lib/weight-checks";
import { deleteWeight, saveStart, saveWeight, type WeightResult } from "@/app/lib/weight";
import { getDb } from "@/db/client";
import { activity, season } from "@/db/schema";
import { eq } from "drizzle-orm";

// Not exported: a "use server" file may export only async functions.
const id = (message: string) => z.string(message).regex(/^[\w-]{1,64}$/, message);
// The date the page was drawn for. A page from a day that has passed is refused.
const viewDay = z.iso.date("Reload the page and try again.");
const LogInput = z.object({
  activityId: id("Pick a challenge."),
  aoId: id("Pick an AO.").optional(), // the form leaves it out when not asked
  day: z.iso.date("Pick a date."),
  note: z.string().max(500, "Keep the note under 500 characters.").optional(),
  requestId: id("Reload the page and try again."),
  viewDay,
});
const ProgressInput = z.object({
  activityId: id("Pick a challenge."),
  amount: amountOrRest,
  day: z.iso.date("Pick a date."),
  note: z.string().max(500, "Keep the note under 500 characters.").optional(),
  requestId: id("Reload the page and try again."),
  viewDay,
});
const pounds = z.string("Enter a weight.").max(20, "Enter a weight.");
const WeightInput = z.discriminatedUnion("what", [
  z.object({ what: z.literal("start"), activityId: id("Pick a challenge."), pounds, viewDay }),
  z.object({ what: z.literal("day"), activityId: id("Pick a challenge."), day: z.iso.date("Pick a date."), pounds, viewDay }),
  z.object({ what: z.literal("delete"), activityId: id("Pick a challenge."), day: z.iso.date("Pick a date."), viewDay }),
]);
const UndoInput = z.object({
  entryId: id("That entry is not here."),
  requestId: id("Reload the page and try again."),
  viewDay,
});

export type LogResult =
  | {
      ok: true;
      entryId: string;
      name: string;
      day: string;
      points: number;
      total: number;
      repeated: boolean;
      /**
       * For a counter: the words under its line, such as "110 of 100 miles.
       * Target reached.", whether the sum is at the target, and whether an
       * organizer removed the award.
       */
      progress?: { text: string; reached: boolean; removed: boolean };
      /**
       * Awards this log paid or took back, such as "Award: Gauntlet, +10,
       * replaces the Modified Gauntlet (-5). Net +6."
       */
      awards?: string;
      /** The highest tier this log took the PAX up to, such as "Silver". Not set on a repeat. */
      crossed?: string;
    }
  | { ok: false; reason: string };
/** `awards`: what the undo took back with it, such as "6 Pack for the week of 1.4 taken back (-5). Net -6." */
export type UndoResult = { ok: true; total: number; awards?: string } | { ok: false; reason: string };

const SIGN_IN = "Open your personal link first.";

/**
 * The guard against crediting a day that has passed. A page restored by Back, a
 * tap in flight at midnight, or a missed event all arrive here with the old
 * view's date. The refusal also sends today's view back with the answer.
 */
async function isNewDay(day: string) {
  if (day === (await seasonToday(getDb()))) return false;
  refresh();
  return true;
}

async function totalFor(paxId: string, seasonId: string) {
  return (await totals(getDb(), seasonId, [paxId])).at(0)?.points ?? 0;
}

/**
 * The tier this log crossed, if any. `before` is the total without this log:
 * the total now, less what the log paid and the awards it paid or took back.
 */
async function crossedBy(seasonId: string, total: number, paid: number, awardsMoved: number) {
  const [row] = await getDb().select({ tiers: season.tiers }).from(season).where(eq(season.id, seasonId));
  return (row && crossedTier(total - paid - awardsMoved, total, row.tiers)) ?? undefined;
}

/** The PAX comes from the cookie. A paxId in the form is ignored. */
export async function logActivity(_: unknown, form: FormData): Promise<LogResult> {
  const input = LogInput.safeParse(Object.fromEntries(form));
  if (!input.success) return { ok: false, reason: input.error.issues[0].message };

  const pax = await currentPax();
  if (!pax) return { ok: false, reason: SIGN_IN };
  const { viewDay, ...entry } = input.data;
  if (await isNewDay(viewDay)) return { ok: false, reason: NEW_DAY };
  const db = getDb();
  const result = await credit(db, {
    ...entry,
    paxId: pax.id,
    source: "pax",
    actor: `pax:${pax.id}`,
  });
  if (!result.ok) return result;
  // A post can finish a 6 Pack week or a Gauntlet.
  const changes = await evaluateAwardsAfterLog(db, pax.id, result.entry.seasonId);

  const [named] = await db
    .select({ name: activity.name })
    .from(activity)
    .where(eq(activity.id, result.entry.activityId ?? input.data.activityId));
  revalidatePath("/log");
  revalidatePath("/me");
  revalidatePath("/board");
  revalidatePath("/pax/[id]", "page");
  const total = await totalFor(pax.id, result.entry.seasonId);
  return {
    ok: true,
    entryId: result.entry.id,
    name: named?.name ?? "Entry",
    day: result.entry.activityDate,
    points: result.entry.points,
    total,
    repeated: result.repeated,
    awards: changes ? awardsNotice(changes, result.repeated ? 0 : result.entry.points) : undefined,
    crossed: result.repeated ? undefined : await crossedBy(result.entry.seasonId, total, result.entry.points, awardNet(changes)),
  };
}

/** An amount for a counter. Reaching the target pays its points once. */
export async function logProgress(_: unknown, form: FormData): Promise<LogResult> {
  const input = ProgressInput.safeParse(Object.fromEntries(form));
  if (!input.success) return { ok: false, reason: input.error.issues[0].message };

  const pax = await currentPax();
  if (!pax) return { ok: false, reason: SIGN_IN };
  const { viewDay, ...entry } = input.data;
  if (await isNewDay(viewDay)) return { ok: false, reason: NEW_DAY };
  const db = getDb();
  const result = await addProgress(db, {
    ...entry,
    paxId: pax.id,
    source: "pax",
    actor: `pax:${pax.id}`,
  });
  if (!result.ok) return result;

  const [named] = await db.select({ name: activity.name }).from(activity).where(eq(activity.id, input.data.activityId));
  revalidatePath("/log");
  revalidatePath("/me");
  revalidatePath("/board");
  revalidatePath("/pax/[id]", "page");
  const total = await totalFor(pax.id, result.entry.seasonId);
  const points = result.awarded ? (result.award?.points ?? 0) : 0;
  return {
    ok: true,
    entryId: result.entry.id,
    name: `${named?.name ?? "Entry"}, ${amountWithUnit(result.entry.quantity, result.unit)}`,
    day: result.entry.activityDate,
    points,
    total,
    repeated: result.repeated,
    crossed: result.repeated ? undefined : await crossedBy(result.entry.seasonId, total, points, 0),
    progress: {
      text: counterNote({ soFar: result.soFar, target: result.target, unit: result.unit, awardRemoved: result.removed }),
      reached: result.soFar >= result.target,
      removed: result.removed,
    },
  };
}

/** `text` says what the save did, such as "Saved. 4.5 of 10 lbs lost.", and holds no weight. */
export type WeightAnswer = { ok: true; text: string } | { ok: false; reason: string };

/**
 * The PAX's own weights: the starting one, one for a day, or a day's deleted.
 * Reaching the goal pays the line, and a correction can take that back.
 */
export async function changeWeight(_: unknown, form: FormData): Promise<WeightAnswer> {
  const input = WeightInput.safeParse(Object.fromEntries(form));
  if (!input.success) return { ok: false, reason: input.error.issues[0].message };

  const pax = await currentPax();
  if (!pax) return { ok: false, reason: SIGN_IN };
  if (await isNewDay(input.data.viewDay)) return { ok: false, reason: NEW_DAY };
  const db = getDb();
  const { data } = input;
  const who = { paxId: pax.id, activityId: data.activityId };
  let result: WeightResult;
  if (data.what === "start") result = await saveStart(db, { ...who, pounds: data.pounds });
  else if (data.what === "day") result = await saveWeight(db, { ...who, day: data.day, pounds: data.pounds });
  else result = await deleteWeight(db, { ...who, day: data.day });
  if (!result.ok) return result;

  revalidatePath("/log");
  const said = [data.what === "delete" ? "Deleted." : "Saved."];
  if (data.what !== "start" || result.lost > 0) said.push(`${lostText(result.lost, result.goal)}.`);
  if (result.points) {
    revalidatePath("/me");
    revalidatePath("/board");
    revalidatePath("/pax/[id]", "page");
    const total = await totalFor(pax.id, result.seasonId);
    if (result.points > 0) {
      const tier = await crossedBy(result.seasonId, total, result.points, 0);
      said.push(`Goal reached, +${result.points}.`, ...(tier ? [`You reached ${tier}.`] : []));
    } else said.push(`The goal is no longer reached, so its points were taken back (${result.points}).`);
  }
  return { ok: true, text: said.join(" ") };
}

/** Undo is the PAX's own taps only, inside the log window. */
export async function undoEntry(_: unknown, form: FormData): Promise<UndoResult> {
  const input = UndoInput.safeParse(Object.fromEntries(form));
  if (!input.success) return { ok: false, reason: input.error.issues[0].message };

  const pax = await currentPax();
  if (!pax) return { ok: false, reason: SIGN_IN };
  if (await isNewDay(input.data.viewDay)) return { ok: false, reason: NEW_DAY };
  let changes: AwardChanges | null = null;
  const result = await voidEntry(getDb(), {
    entryId: input.data.entryId,
    requestId: input.data.requestId,
    source: "pax",
    actor: `pax:${pax.id}`,
    onlyOwn: { paxId: pax.id },
    // Undoing an amount that drops below the target, or a post a 6 Pack or
    // Gauntlet used, takes that award back with it.
    then: async (tx, voided) => void (changes = await settleVoid(tx, voided)),
  });
  if (!result.ok) return result;

  revalidatePath("/log");
  revalidatePath("/me");
  revalidatePath("/board");
  revalidatePath("/pax/[id]", "page");
  return {
    ok: true,
    total: await totalFor(pax.id, result.entry.seasonId),
    awards: changes ? awardsNotice(changes, result.entry.points) : undefined,
  };
}

/** Sends the page back drawn for today, and says which day that is. */
export async function showToday(): Promise<string> {
  refresh();
  return seasonToday(getDb());
}

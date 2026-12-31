"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireOrganizer } from "@/app/lib/auth";
import {
  CAP_COUNT_MAX,
  CAP_COUNT_MESSAGE,
  DAILY_LIMIT_MESSAGE,
  HINT_MAX,
  NAME_MAX,
  POINTS_MAX,
  POINTS_MESSAGE,
  SAVED_BEFORE,
  SET_POINTS_FIRST,
  TARGET_MAX,
  TARGET_MESSAGE,
  UNIT_MAX,
  UNIT_MESSAGE,
  WEIGHT_LOSS_MAX,
  WEIGHT_LOSS_MESSAGE,
} from "@/app/lib/special-checks";
import {
  addRule,
  createActivity,
  payFromOpening,
  publish,
  retire,
  savedAs,
  setDailyLimit,
  setKind,
  setWeightLoss,
  updateDetails,
  type NewActivity,
  type SpecialResult,
} from "@/app/lib/specials";
import { getDb } from "@/db/client";
import { activityRule } from "@/db/schema";

// Every action here parses its input first, then asks who is calling, then
// touches the database. The schemas are not exported: a "use server" file may
// export only async functions.
const id = (message: string) => z.string(message).regex(/^[\w-]{1,64}$/, message);
const activityId = id("That challenge is not here.");
const requestId = id("Reload the page and try again.");
const day = z.iso.date("Pick a date.");
// A day box that is left empty is "", which means the season's own dates.
const optionalDay = z.preprocess((v) => (v === "" ? null : v), day.nullable());
const name = z
  .string("Enter a name.")
  .trim()
  .min(1, "Enter a name.")
  .max(NAME_MAX, `Keep the name to ${NAME_MAX} characters or fewer.`);
const hint = z
  .string("Write the rule in a sentence or two.")
  .trim()
  .max(HINT_MAX, `Keep the rule to ${HINT_MAX} characters or fewer.`);
// A checkbox is sent as "on" when ticked and left out when not.
const ticked = z.string().optional().transform((v) => v !== undefined);
// Number boxes are read as text. z.coerce.number() turns an empty box into 0, so
// the digits are checked first.
const points = z
  .string(POINTS_MESSAGE)
  .trim()
  .regex(/^\d{1,3}$/, POINTS_MESSAGE)
  .transform(Number)
  .refine((n) => n <= POINTS_MAX, POINTS_MESSAGE);
const capCount = z
  .string(CAP_COUNT_MESSAGE)
  .trim()
  .regex(/^\d{1,2}$/, CAP_COUNT_MESSAGE)
  .transform(Number)
  .refine((n) => n >= 1 && n <= CAP_COUNT_MAX, CAP_COUNT_MESSAGE);
const capPeriod = z.enum(["day", "week", "month", "season"], "Pick how often it counts.");
// One tap, or adds up to a target.
const kinds = z.enum(["claim", "counter"], "Pick how PAX log it.");
const unit = z
  .string(UNIT_MESSAGE)
  .trim()
  .max(UNIT_MAX, UNIT_MESSAGE)
  .regex(/^[A-Za-z][A-Za-z -]*$/, UNIT_MESSAGE);
const target = z
  .string(TARGET_MESSAGE)
  .trim()
  .regex(/^\d{1,6}$/, TARGET_MESSAGE)
  .transform(Number)
  .refine((n) => n >= 1 && n <= TARGET_MAX, TARGET_MESSAGE);
// Empty turns weight tracking off.
const weightLoss = z
  .string(WEIGHT_LOSS_MESSAGE)
  .trim()
  .regex(/^\d{0,3}$/, WEIGHT_LOSS_MESSAGE)
  .transform((v) => (v === "" ? null : Number(v)))
  .refine((n) => n === null || (n >= 1 && n <= WEIGHT_LOSS_MAX), WEIGHT_LOSS_MESSAGE);
// Empty means no limit.
const dailyLimit = z
  .string(DAILY_LIMIT_MESSAGE)
  .trim()
  .regex(/^\d{0,6}$/, DAILY_LIMIT_MESSAGE)
  .transform((v) => (v === "" ? null : Number(v)))
  .refine((n) => n === null || (n >= 1 && n <= TARGET_MAX), DAILY_LIMIT_MESSAGE);
// The one form sends only the parts that changed. `details` and `setType` mark
// theirs, and a price is there when `points` is. `fromOpening` says it now opens
// before its first price, and should pay from that day.
const Head = z.object({
  activityId: activityId.optional(),
  seasonId: id("That season is not here.").optional(),
  requestId,
  kind: kinds.optional(),
  details: ticked,
  setType: ticked,
  fromOpening: ticked,
  live: ticked,
});
const Details = z.object({ name, hint, startsOn: optionalDay, endsOn: optionalDay, noteRequired: ticked });
const Price = z.object({ points, capCount, capPeriod, effectiveFrom: day, target: target.optional() });

type Failed = { ok: false; reason: string };
export type Done<T = object> = ({ ok: true } & T) | Failed;
const fail = (e: z.ZodError): Failed => ({ ok: false, reason: e.issues[0].message });

function refresh() {
  revalidatePath("/organizer", "layout");
  // What PAX see changes with a publish, a retire or a new price.
  revalidatePath("/log");
  revalidatePath("/scorecard");
}

/** Thrown to undo every part of a save, with the message for the organizer. */
class Refused extends Error {}

function must<T extends object>(result: SpecialResult<T>) {
  if (!result.ok) throw new Refused(result.reason);
  return result;
}

/**
 * The one Save of a new or existing special. Every part goes in one
 * transaction, so a refused price never leaves a renamed special behind.
 */
export async function saveSpecialAction(_: unknown, form: FormData): Promise<Done<{ id: string }>> {
  const fields = Object.fromEntries(form);
  const head = Head.safeParse(fields);
  if (!head.success) return fail(head.error);
  const { activityId: existing, seasonId, kind, live, setType } = head.data;
  const made = existing === undefined;
  if (made && seasonId === undefined) return { ok: false, reason: "That season is not here." };

  const details = made || head.data.details ? Details.safeParse(fields) : null;
  if (details && !details.success) return fail(details.error);
  // A counter's unit, when the type is being set.
  const counted = (made || setType) && kind === "counter" ? z.object({ unit }).safeParse(fields) : null;
  if (counted && !counted.success) return fail(counted.error);
  const price = fields.points === undefined ? null : Price.safeParse(fields);
  if (price && !price.success) return fail(price.error);
  // Sent only when it changed, and only for a special that is already there.
  const loss = made || fields.weightLoss === undefined ? null : z.object({ weightLoss }).safeParse(fields);
  if (loss && !loss.success) return fail(loss.error);
  const daily = made || fields.dailyLimit === undefined ? null : z.object({ dailyLimit }).safeParse(fields);
  if (daily && !daily.success) return fail(daily.error);

  const { actor } = await requireOrganizer();
  const counter = kind === "counter";
  const rule = price?.data && {
    ...price.data,
    // A counter pays once, when the sum reaches its target.
    ...(counter ? { capCount: 1, capPeriod: "season" as const } : {}),
  };

  try {
    const saved = await getDb().transaction(async (tx) => {
      let special = existing;
      if (made) {
        const input: NewActivity = {
          ...details!.data,
          seasonId: seasonId!,
          kind: kind ?? "claim",
          unit: counted?.data.unit ?? null,
          rule,
          actor,
          requestId: head.data.requestId,
        };
        const { id: madeId, repeated } = must(await createActivity(tx, input));
        if (repeated) {
          // The same press twice gets the first one's answer. One changed after
          // its answer was lost must not say it saved, or publish the old words.
          if (await savedAs(tx, madeId, input, live)) return madeId;
          throw new Refused(SAVED_BEFORE);
        }
        special = madeId;
      } else {
        const activity = { activityId: existing, actor };
        // Off comes first and on comes last, so each is checked against the price it leaves.
        const weigh = loss && (() => setWeightLoss(tx, { ...activity, pounds: loss.data.weightLoss }));
        if (weigh && loss.data.weightLoss === null) must(await weigh());
        if (setType && kind) must(await setKind(tx, { ...activity, kind, unit: counted?.data.unit ?? null }));
        if (details) must(await updateDetails(tx, { ...activity, ...details.data }));
        if (rule) must(await addRule(tx, { ...activity, ...rule, kind }));
        if (head.data.fromOpening) must(await payFromOpening(tx, activity));
        if (weigh && loss.data.weightLoss !== null) must(await weigh());
        // After the dates and the target, which it is checked against.
        if (daily) must(await setDailyLimit(tx, { ...activity, limit: daily.data.dailyLimit }));
      }
      if (live) {
        const [priced] = await tx.select({ id: activityRule.id }).from(activityRule).where(eq(activityRule.activityId, special!)).limit(1);
        if (!priced) throw new Refused(SET_POINTS_FIRST);
        must(await publish(tx, { activityId: special!, actor }));
      }
      return special!;
    });
    refresh();
    return { ok: true, id: saved };
  } catch (e) {
    if (e instanceof Refused) return { ok: false, reason: e.message };
    throw e;
  }
}

/** Publish again, for a retired one. */
export async function publishAction(_: unknown, form: FormData): Promise<Done> {
  const input = z.object({ activityId }).safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  const { actor } = await requireOrganizer();
  const result = await publish(getDb(), { ...input.data, actor });
  if (!result.ok) return result;
  refresh();
  return { ok: true };
}

export async function retireAction(_: unknown, form: FormData): Promise<Done> {
  const input = z.object({ activityId }).safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  const { actor } = await requireOrganizer();
  const result = await retire(getDb(), { ...input.data, actor });
  if (!result.ok) return result;
  refresh();
  return { ok: true };
}

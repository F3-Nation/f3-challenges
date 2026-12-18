"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireOrganizer } from "@/app/lib/auth";
import {
  CAP_COUNT_MAX,
  CAP_COUNT_MESSAGE,
  HINT_MAX,
  NAME_MAX,
  POINTS_MAX,
  POINTS_MESSAGE,
  TARGET_MAX,
  TARGET_MESSAGE,
  UNIT_MAX,
  UNIT_MESSAGE,
} from "@/app/lib/special-checks";
import { addRule, createActivity, publish, retire, setKind, updateDetails } from "@/app/lib/specials";
import { getDb } from "@/db/client";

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
// One tap, or adds up to a target. Left out, one tap.
const kinds = z.enum(["claim", "counter"], "Pick how PAX log it.");
const kind = kinds.default("claim");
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
// What a new special adds after its words: a cap for one tap, a unit and target for a counter.
const ClaimPrice = z.object({ capCount, capPeriod });
const CounterPrice = z.object({ unit, target });

type Failed = { ok: false; reason: string };
export type Done<T = object> = ({ ok: true } & T) | Failed;
const fail = (e: z.ZodError): Failed => ({ ok: false, reason: e.issues[0].message });

function refresh() {
  revalidatePath("/organizer", "layout");
  // What PAX see changes with a publish, a retire or a new price.
  revalidatePath("/log");
  revalidatePath("/scorecard");
}

export async function createSpecialAction(_: unknown, form: FormData): Promise<Done<{ id: string }>> {
  const fields = Object.fromEntries(form);
  const input = z
    .object({
      seasonId: id("That season is not here."),
      name,
      hint,
      startsOn: optionalDay,
      endsOn: optionalDay,
      noteRequired: ticked,
      kind,
      points,
      requestId,
    })
    .safeParse(fields);
  if (!input.success) return fail(input.error);
  const counter = input.data.kind === "counter";
  const price = counter ? CounterPrice.safeParse(fields) : ClaimPrice.safeParse(fields);
  if (!price.success) return fail(price.error);

  const { actor } = await requireOrganizer();
  const { points: p, ...details } = input.data;
  // Priced from the first day of its window: a new special has no rows to disturb.
  // A press that arrives twice returns the special the first one made. A counter
  // pays once, when the sum reaches its target.
  const result = await createActivity(getDb(), {
    ...details,
    actor,
    ...("unit" in price.data
      ? { unit: price.data.unit, rule: { points: p, capCount: 1, capPeriod: "season" as const, target: price.data.target } }
      : { rule: { points: p, ...price.data } }),
  });
  if (!result.ok) return result;
  refresh();
  return result;
}

export async function updateDetailsAction(_: unknown, form: FormData): Promise<Done> {
  const input = z
    .object({ activityId, name, hint, startsOn: optionalDay, endsOn: optionalDay, noteRequired: ticked })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  const { actor } = await requireOrganizer();
  const result = await updateDetails(getDb(), { ...input.data, actor });
  if (!result.ok) return result;
  refresh();
  return { ok: true };
}

export async function addRuleAction(_: unknown, form: FormData): Promise<Done> {
  const input = z
    // The target is sent by a counter's form only. The kind is the type the
    // editor showed, so a page left open across a type change is refused.
    .object({ activityId, points, capCount, capPeriod, effectiveFrom: day, target: target.optional(), kind: kinds.optional() })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  const { actor } = await requireOrganizer();
  const result = await addRule(getDb(), { ...input.data, actor });
  if (!result.ok) return result;
  refresh();
  return { ok: true };
}

export async function setKindAction(_: unknown, form: FormData): Promise<Done> {
  const fields = Object.fromEntries(form);
  const input = z.object({ activityId, kind }).safeParse(fields);
  if (!input.success) return fail(input.error);
  const counted = input.data.kind === "counter" ? z.object({ unit }).safeParse(fields) : null;
  if (counted && !counted.success) return fail(counted.error);

  const { actor } = await requireOrganizer();
  const result = await setKind(getDb(), { ...input.data, unit: counted?.data.unit ?? null, actor });
  if (!result.ok) return result;
  refresh();
  return { ok: true };
}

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

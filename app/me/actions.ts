"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { z } from "zod";
import { currentSeason } from "@/app/lib/season";
import { GOAL_COOKIE } from "@/app/lib/path";
import { getDb } from "@/db/client";

// Not exported: a "use server" file may export only async functions.
const GoalInput = z.object({ tier: z.string("Pick a tier.").min(1, "Pick a tier.").max(60, "Pick a tier.") });

const GOAL_DAYS = 180;

export type GoalResult = { ok: true } | { ok: false; reason: string };

/**
 * Remembers a goal tier on this device only, as `<seasonId>:<tier>`, so a goal
 * from one season never carries into the next. The name must be one of the
 * current season's tiers. Nothing is written to the database.
 */
export async function setGoalAction(form: FormData): Promise<GoalResult> {
  const parsed = GoalInput.safeParse({ tier: form.get("tier") });
  if (!parsed.success) return { ok: false, reason: parsed.error.issues[0].message };
  const s = await currentSeason(getDb());
  if (!s) return { ok: false, reason: "No challenge is open right now." };
  if (!s.tiers.some((t) => t.name === parsed.data.tier)) return { ok: false, reason: "Pick a tier." };
  (await cookies()).set(GOAL_COOKIE, encodeURIComponent(`${s.id}:${parsed.data.tier}`), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: GOAL_DAYS * 24 * 60 * 60,
  });
  revalidatePath("/me");
  return { ok: true };
}

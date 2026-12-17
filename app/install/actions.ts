"use server";

import { issueCode, currentPax } from "@/app/lib/pax-session";
import { getDb } from "@/db/client";

export type CodeResult = { ok: true; code: string } | { ok: false; reason: string };

/**
 * A fresh single-use code for the installed app, good for 15 minutes. It takes
 * no input: the PAX comes from the cookie.
 */
export async function getCode(): Promise<CodeResult> {
  const pax = await currentPax();
  if (!pax) return { ok: false, reason: "Open your personal link first, then come back here." };
  return { ok: true, code: await issueCode(getDb(), pax.id) };
}

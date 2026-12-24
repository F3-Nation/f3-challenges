import { cookies, headers } from "next/headers";
import { getAuth } from "./auth";
import { audienceOf, choices, FLAG_COOKIE, FLAGS, type Flag } from "./flag-rules";
import { currentPax } from "./pax-session";

/**
 * Whether a flag is on for this request: in a page, a server action or a route.
 * A hidden button is not a guard, so an action behind a flag asks again itself.
 * This device's own choice from `?flag=` wins over the FLAGS setting.
 */
export async function flagOn(flag: Flag): Promise<boolean> {
  const chosen = choices((await cookies()).get(FLAG_COOKIE)?.value).get(flag);
  if (chosen !== undefined) return chosen;
  const who = audienceOf(flag, process.env.FLAGS);
  if (who === null || who === "everyone") return who === "everyone";
  if (who.includes("organizers") && (await getAuth().api.getSession({ headers: await headers() }))) return true;
  const pax = who.some((w) => w !== "organizers") ? await currentPax() : undefined;
  return pax !== undefined && who.includes(pax.id);
}

/** Every flag that is on for this request, for the organizer More page. */
export async function flagsOn(): Promise<Flag[]> {
  const on: Flag[] = [];
  for (const flag of Object.keys(FLAGS) as Flag[]) if (await flagOn(flag)) on.push(flag);
  return on;
}

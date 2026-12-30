import { getAuthenticatorName, passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { emailOTP } from "better-auth/plugins/email-otp";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { localToday } from "./dates";
import { sendCode } from "./email";
import { shortDay } from "./log-lines";
import { region } from "./region";

const baseURL = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";

function build() {
  return betterAuth({
    baseURL,
    secret: process.env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(getDb(), { provider: "pg", schema }),
    rateLimit: {
      enabled: true,
      storage: "database",
      // Anyone can ask for these, and each one stores a row.
      customRules: { "/passkey/generate-authenticate-options": { window: 60, max: 10 } },
    },
    session: { expiresIn: 60 * 60 * 24 * 30 },
    plugins: [
      // Optional, beside the emailed code. Only a signed-in organizer can add
      // one, and it always asks for the device's own lock (face, finger or PIN).
      passkey({ rpName: region.challenge, authenticatorSelection: { residentKey: "required", userVerification: "required" } }),
      emailOTP({
        disableSignUp: true, // the "user" table is the organizer allowlist
        storeOTP: "hashed",
        expiresIn: 60 * 10,
        allowedAttempts: 3,
        // Awaited, because Lambda freezes work left after the response. The
        // send is cut off below the route's floor, and a failure or timeout is
        // logged and answered like a success, so neither shows which
        // addresses are listed. Known limit: a cut-off send may not arrive;
        // the organizer asks for a new code.
        sendVerificationOTP: async ({ email, otp }) => {
          try {
            await sendCode(email, otp, AbortSignal.timeout(Number(process.env.SENDGRID_TIMEOUT_MS ?? 1500)));
          } catch (e) {
            console.error(`Sign-in email failed: ${e instanceof Error ? e.message : String(e)}`);
          }
        },
      }),
    ],
  });
}

let cached: ReturnType<typeof build> | undefined;
export const getAuth = () => (cached ??= build());

/** Call this in every organizer page and in every organizer action. */
export async function requireOrganizer() {
  // Read the headers first: that makes the page dynamic, so a build never
  // renders it, and never opens the database.
  const incoming = await headers();
  const found = await getAuth().api.getSession({ headers: incoming });
  if (!found) redirect("/organizer/sign-in");
  return { actor: `org:${found.user.id}`, name: found.user.name };
}

/** The signed-in organizer's own passkeys, oldest first, named by who keeps them and the day they were added. */
export async function myPasskeys() {
  const rows = await getAuth().api.listPasskeys({ headers: await headers() });
  return rows
    .map((p) => ({ id: p.id, at: new Date(p.createdAt).getTime(), keeper: getAuthenticatorName(p.aaguid) ?? "Passkey" }))
    .sort((a, b) => a.at - b.at)
    .map((p) => ({ id: p.id, label: `${p.keeper}, added ${shortDay(localToday(region.timezone, new Date(p.at)))}` }));
}

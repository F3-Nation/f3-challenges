import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { emailOTP } from "better-auth/plugins/email-otp";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { sendCode } from "./email";

const baseURL = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";

function build() {
  return betterAuth({
    baseURL,
    secret: process.env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(getDb(), { provider: "pg", schema }),
    rateLimit: { enabled: true, storage: "database" },
    session: { expiresIn: 60 * 60 * 24 * 30 },
    plugins: [
      emailOTP({
        disableSignUp: true, // the "user" table is the organizer allowlist
        storeOTP: "hashed",
        expiresIn: 60 * 10,
        allowedAttempts: 3,
        // Awaited: on Lambda, work left after the response is frozen.
        sendVerificationOTP: ({ email, otp }) => sendCode(email, otp),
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

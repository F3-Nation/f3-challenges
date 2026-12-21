import { getAuth } from "@/app/lib/auth";

// A listed organizer's code request waits on SendGrid (cut off at
// SENDGRID_TIMEOUT_MS, below this floor); an unknown address sends nothing.
// Both answers take at least this long, so the time does not tell an outsider
// which addresses are on the list.
// The two password-reset paths come with the plugin and email listed addresses too.
const SEND_PATHS = new Set(
  ["email-otp/send-verification-otp", "email-otp/request-password-reset", "forget-password/email-otp"].map(
    (path) => `/api/auth/${path}`,
  ),
);
const floorMs = () => Number(process.env.SIGN_IN_FLOOR_MS ?? 2000);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, Math.max(0, ms)));

async function handler(req: Request) {
  const started = performance.now();
  const res = await getAuth().handler(req);
  if (SEND_PATHS.has(new URL(req.url).pathname)) await sleep(floorMs() - (performance.now() - started));
  return res;
}

export { handler as GET, handler as POST };

import { getAuth } from "@/app/lib/auth";

// A listed organizer's code request waits on SendGrid (cut off at
// SENDGRID_TIMEOUT_MS, below this floor); an unknown address sends nothing.
// Both answers take at least this long, so the time does not tell an outsider
// which addresses are on the list.
const SEND_PATH = "/api/auth/email-otp/send-verification-otp";
const floorMs = () => Number(process.env.SIGN_IN_FLOOR_MS ?? 2000);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, Math.max(0, ms)));

async function handler(req: Request) {
  const started = performance.now();
  const res = await getAuth().handler(req);
  if (new URL(req.url).pathname === SEND_PATH) await sleep(floorMs() - (performance.now() - started));
  return res;
}

export { handler as GET, handler as POST };

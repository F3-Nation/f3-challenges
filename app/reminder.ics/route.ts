import { reminderCalendar, reminderOpen } from "@/app/lib/reminder";
import { currentSeason } from "@/app/lib/season";
import { getDb } from "@/db/client";

// Public on purpose: it holds the season's name and the address of /log, never
// a personal link, a name or a cookie.
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const s = await currentSeason(getDb());
  if (!s) return new Response("No challenge is open right now.", { status: 404 });
  if (!reminderOpen(s)) return new Response("This challenge has ended.", { status: 404 });
  // On Lambda, request.url holds the server's own address, https://0.0.0.0:8080.
  const { origin } = new URL(process.env.BETTER_AUTH_URL || request.url);
  return new Response(reminderCalendar(s, origin), {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'attachment; filename="reminder.ics"',
    },
  });
}

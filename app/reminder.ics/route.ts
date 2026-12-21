import { reminderCalendar, reminderOpen } from "@/app/lib/reminder";
import { currentSeason } from "@/app/lib/season";
import { getDb } from "@/db/client";

// Public on purpose: it holds the season's name and the address of /log, never
// a personal link, a name or a cookie. Built per request, from the origin asked.
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const s = await currentSeason(getDb());
  if (!s) return new Response("No challenge is open right now.", { status: 404 });
  if (!reminderOpen(s)) return new Response("This challenge has ended.", { status: 404 });
  return new Response(reminderCalendar(s, new URL(request.url).origin), {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'attachment; filename="reminder.ics"',
    },
  });
}

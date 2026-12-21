import { localToday } from "./dates";

/** Text in an iCalendar field: backslash, semicolon, comma and line breaks are escaped. */
const text = (value: string) => value.replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\r?\n/g, "\\n");

/** False once the season's last day has passed: a reminder then would start after it ends. */
export function reminderOpen(s: { endsOn: string; timezone: string }, now = new Date()): boolean {
  return localToday(s.timezone, now) <= s.endsOn;
}

/** The calendar file, with CRLF line ends as RFC 5545 asks. */
export function reminderCalendar(
  s: { id: string; name: string; startsOn: string; endsOn: string; timezone: string },
  origin: string,
  now = new Date(),
): string {
  const today = localToday(s.timezone, now);
  const start = (today > s.startsOn ? today : s.startsOn).replaceAll("-", "");
  const until = s.endsOn.replaceAll("-", "");
  const stamp = `${now.toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`;
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//f3-challenges//reminder//EN",
    "BEGIN:VEVENT",
    `UID:reminder-${s.id}@${new URL(origin).host}`,
    `DTSTAMP:${stamp}`,
    `DTSTART:${start}T200000`, // floating: 8 pm wherever the phone is
    "DURATION:PT5M",
    `RRULE:FREQ=DAILY;UNTIL=${until}T235959`,
    `SUMMARY:${text(`Log today for ${s.name}`)}`,
    `URL:${origin}/log`,
    `DESCRIPTION:Open ${origin}/log to log today.`,
    "BEGIN:VALARM",
    "TRIGGER:PT0M",
    "ACTION:DISPLAY",
    "DESCRIPTION:Log today",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}

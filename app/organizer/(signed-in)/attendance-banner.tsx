import { syncBanner, syncStatus } from "@/app/lib/attendance";
import { organizerSeason } from "@/app/lib/organizer-view";
import { getDb } from "@/db/client";

// Beside the backup banner: how long since the daily attendance sync last ran.
// Red when the sync is not off (shadow or on) and no run has worked for over 26
// hours, counted from the last good run or from the mode switch, whichever is later.
export async function AttendanceBanner() {
  let shown: ReturnType<typeof syncBanner>;
  try {
    const db = getDb();
    const s = await organizerSeason(db);
    shown = syncBanner(s ? await syncStatus(db, s) : null);
  } catch {
    shown = syncBanner("unreadable");
  }
  return (
    <p
      role={shown.red ? "alert" : "status"}
      className={`mb-3 rounded-lg px-3 py-2 text-sm font-semibold ${
        shown.red ? "border border-danger-line bg-danger-surface text-danger-ink" : "bg-sunken text-ink"
      }`}
    >
      {shown.text}
    </p>
  );
}

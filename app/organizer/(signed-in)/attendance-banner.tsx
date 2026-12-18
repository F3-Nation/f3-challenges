import { syncBanner, syncStatus } from "@/app/lib/attendance";
import { organizerSeason } from "@/app/lib/organizer-view";
import { getDb } from "@/db/client";

// Beside the backup banner: how long since the daily attendance sync last ran.
// Red only when the sync is on and has not run for over 26 hours.
export async function AttendanceBanner() {
  let shown: ReturnType<typeof syncBanner>;
  try {
    const db = getDb();
    const s = await organizerSeason(db);
    shown = syncBanner(await syncStatus(db, s?.autopilot ?? "off"));
  } catch {
    shown = syncBanner("unreadable");
  }
  return (
    <p
      role={shown.red ? "alert" : "status"}
      className={`mb-3 rounded-lg px-3 py-2 text-sm font-semibold ${
        shown.red ? "bg-red-800 text-white" : "bg-slate-100 text-slate-900"
      }`}
    >
      {shown.text}
    </p>
  );
}

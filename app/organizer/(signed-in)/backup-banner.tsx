import { backupStatus, banner } from "@/app/lib/backup-status";
import { getDb } from "@/db/client";

// Red after 26 hours, or when the status cannot be read. Both mean a person
// should look at the backup job before anything else.
export async function BackupBanner() {
  let shown: ReturnType<typeof banner>;
  try {
    shown = banner(await backupStatus(getDb()));
  } catch {
    shown = banner("unreadable");
  }
  return (
    <p
      role={shown.red ? "alert" : "status"}
      className={`mb-3 rounded-lg px-3 py-2 text-sm font-semibold ${
        shown.red ? "border border-danger-line bg-danger-surface text-danger-ink" : "bg-ok-surface text-ok-ink"
      }`}
    >
      {shown.text}
    </p>
  );
}

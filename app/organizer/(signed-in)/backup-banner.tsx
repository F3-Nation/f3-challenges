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
        shown.red ? "bg-red-800 text-white" : "bg-green-100 text-green-950"
      }`}
    >
      {shown.text}
    </p>
  );
}

import { backupStatus, bannerText } from "@/app/lib/backup-status";
import { getDb } from "@/db/client";

// Red after 26 hours, or when the status cannot be read. Both mean a person
// should look at the backup job before anything else.
export async function BackupBanner() {
  let text: string;
  let red: boolean;
  try {
    const status = await backupStatus(getDb());
    text = bannerText(status);
    red = status.stale;
  } catch {
    text = "The backup status could not be read.";
    red = true;
  }
  return (
    <p
      role={red ? "alert" : "status"}
      className={`mb-3 rounded-lg px-3 py-2 text-sm font-semibold ${
        red ? "bg-red-800 text-white" : "bg-green-100 text-green-950"
      }`}
    >
      {text}
      {red && " Check the nightly backup before anything else."}
    </p>
  );
}

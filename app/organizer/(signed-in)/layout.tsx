import { Crest } from "@/app/crest";
import { requireOrganizer } from "@/app/lib/auth";
import { BackupBanner } from "./backup-banner";
import { OrgNav } from "./org-nav";

// A layout is not a guard: each page and action calls requireOrganizer itself.
// This call keeps the banner from being drawn for anyone else.
export default async function OrganizerLayout({ children }: { children: React.ReactNode }) {
  await requireOrganizer();
  return (
    <div className="flex min-h-[calc(100dvh-env(safe-area-inset-top))] flex-col lg:flex-row-reverse lg:justify-end">
      <div className="mx-auto w-full min-w-0 max-w-[596px] flex-1 px-4.5 pb-28 pt-4 max-[359px]:px-3.5 min-[1200px]:has-data-wide:max-w-[1116px] lg:mx-0 lg:pt-6">
        <BackupBanner />
        {children}
      </div>
      <OrgNav brand={<Crest fill={null} part="whole" className="mx-auto h-26 w-auto" />} />
    </div>
  );
}

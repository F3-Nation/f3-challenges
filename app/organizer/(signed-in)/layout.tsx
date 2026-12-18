import Link from "next/link";
import { requireOrganizer } from "@/app/lib/auth";
import { AttendanceBanner } from "./attendance-banner";
import { BackupBanner } from "./backup-banner";
import { SignOut } from "./sign-out";

const LINKS = [
  { href: "/organizer", label: "Roster" },
  { href: "/organizer/specials", label: "Specials" },
  { href: "/organizer/aos", label: "AOs" },
  { href: "/organizer/activity", label: "Activity" },
  { href: "/organizer/attendance", label: "Attendance" },
];

// A layout is not a guard: each page and action calls requireOrganizer itself.
// This call is for the name in the header.
export default async function OrganizerLayout({ children }: { children: React.ReactNode }) {
  const { name } = await requireOrganizer();
  return (
    <div className="mx-auto max-w-3xl p-4 pb-12">
      <BackupBanner />
      <AttendanceBanner />
      <header className="mb-4 border-b border-slate-300 pb-2">
        <p className="text-sm text-slate-700">Organizer: {name}</p>
        <nav aria-label="Organizer" className="mt-1 flex flex-wrap items-center gap-1">
          {LINKS.map((l) => (
            <Link key={l.href} href={l.href} className="flex min-h-11 items-center rounded-lg px-3 font-semibold text-slate-900">
              {l.label}
            </Link>
          ))}
          <SignOut />
        </nav>
      </header>
      {children}
    </div>
  );
}

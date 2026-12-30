import type { Metadata } from "next";
import Link from "next/link";
import { CaretRight } from "@phosphor-icons/react/dist/ssr";
import { syncShort, syncStatus } from "@/app/lib/attendance";
import { myPasskeys, requireOrganizer } from "@/app/lib/auth";
import { flagsOn } from "@/app/lib/flags";
import { organizerSeason } from "@/app/lib/organizer-view";
import { ThemeSwitch } from "@/app/theme-switch";
import { getDb } from "@/db/client";
import { Passkeys } from "../passkeys";
import { SignOut } from "../sign-out";
import { tapRow } from "../styles";

export const metadata: Metadata = {
  title: "More",
  robots: { index: false, follow: false },
};

/** A failed read says so: More holds Sign out, so it has to draw. */
async function attendanceDetail() {
  try {
    const db = getDb();
    const s = await organizerSeason(db);
    return s ? syncShort(await syncStatus(db, s)) : "No season is loaded";
  } catch (e) {
    console.error(`Attendance status: ${e instanceof Error ? e.name : "failed"}`);
    return "The status could not be read";
  }
}

/** Null when they cannot be read, for the same reason. */
async function passkeysOrNull() {
  try {
    return await myPasskeys();
  } catch (e) {
    console.error(`Passkeys: ${e instanceof Error ? e.name : "failed"}`);
    return null;
  }
}

export default async function More() {
  const { name } = await requireOrganizer();
  const flags = await flagsOn();
  const passkeys = await passkeysOrNull();
  const pages = [
    { href: "/organizer/aos", name: "AOs", detail: "Names, days and Outposts" },
    { href: "/organizer/activity", name: "Activity", detail: "The latest entries, with who made them" },
    { href: "/organizer/attendance", name: "Attendance", detail: await attendanceDetail() },
  ];
  return (
    <main>
      <h1 className="text-3xl">More</h1>
      <p className="mt-1 text-ink-muted wrap-anywhere">Signed in as {name}</p>
      {flags.length > 0 && <p className="mt-1 text-sm text-ink-muted wrap-anywhere">Flags on for you: {flags.join(", ")}</p>}
      <ul className="mt-3">
        {pages.map((p) => (
          <li key={p.href} className="border-b border-line">
            <Link href={p.href} className={tapRow}>
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">{p.name}</span>
                <span className="block text-sm text-ink-muted">{p.detail}</span>
              </span>
              <CaretRight size={20} weight="bold" aria-hidden className="shrink-0" />
            </Link>
          </li>
        ))}
      </ul>
      <div className="mt-6">
        <ThemeSwitch />
      </div>
      <div className="mt-6">
        {passkeys ? <Passkeys saved={passkeys} /> : <p className="text-ink-muted">Your passkeys could not be read.</p>}
      </div>
      <div className="mt-6">
        <SignOut />
      </div>
    </main>
  );
}

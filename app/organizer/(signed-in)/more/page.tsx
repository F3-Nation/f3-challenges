import type { Metadata } from "next";
import Link from "next/link";
import { CaretRight } from "@phosphor-icons/react/dist/ssr";
import { requireOrganizer } from "@/app/lib/auth";
import { ThemeSwitch } from "@/app/theme-switch";
import { SignOut } from "../sign-out";

export const metadata: Metadata = {
  title: "More | Iron Clad 2027",
  robots: { index: false, follow: false },
};

const PAGES = [
  { href: "/organizer/aos", name: "AOs", detail: "Names, days and Outposts" },
  { href: "/organizer/activity", name: "Activity", detail: "The latest entries, with who made them" },
  { href: "/organizer/attendance", name: "Attendance", detail: "Backblasts from F3 Nation" },
];

export default async function More() {
  const { name } = await requireOrganizer();
  return (
    <main>
      <h1 className="text-3xl">More</h1>
      <p className="mt-1 text-ink-muted wrap-anywhere">Signed in as {name}</p>
      <ul className="mt-3">
        {PAGES.map((p) => (
          <li key={p.href} className="border-b border-line">
            <Link
              href={p.href}
              className="flex min-h-14 items-center gap-3 rounded-lg py-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
            >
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
        <SignOut />
      </div>
    </main>
  );
}

"use client";

import Link from "next/link";

/** Sent when the menu link of the page already open is tapped, so that page can start over. */
export const NAV_AGAIN = "navagain";

const LINKS = [
  { href: "/log", label: "Log" },
  { href: "/me", label: "My page" },
  { href: "/scorecard", label: "Scorecard" },
  { href: "/install", label: "Install" },
];

export function Nav({ current }: { current: string }) {
  return (
    <nav aria-label="Main" className="mb-4 flex gap-1 border-b border-line pb-2 md:mb-6 md:justify-start md:gap-2">
      {LINKS.map((l) => (
        <Link
          key={l.href}
          href={l.href}
          onNavigate={() => {
            if (l.href === current) window.dispatchEvent(new Event(NAV_AGAIN));
          }}
          aria-current={l.href === current ? "page" : undefined}
          className={`flex min-h-11 flex-1 items-center justify-center rounded-lg px-1 md:flex-none md:px-5 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink ${
            l.href === current ? "bg-chip text-ink inset-ring-2 inset-ring-ink" : "text-ink"
          }`}
        >
          {l.label}
        </Link>
      ))}
    </nav>
  );
}

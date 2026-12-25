"use client";

import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { region } from "./lib/region";
import { ListNumbers, PlusCircle, User, type Icon } from "@phosphor-icons/react";

/** Sent when the menu link of the page already open is tapped, so that page can start over. */
export const NAV_AGAIN = "navagain";

const TABS = [
  { tab: "log", href: "/log", label: "Log", Icon: PlusCircle },
  { tab: "board", href: "/board", label: "Board", Icon: ListNumbers },
  { tab: "me", href: "/me", label: "Me", Icon: User },
];

type Item = {
  href: string;
  label: string;
  Icon: Icon;
  current?: "page" | "true";
  onNavigate?: ComponentProps<typeof Link>["onNavigate"];
};

/** A bar at the bottom of a phone, a rail on the left from 1024 px. PAX and organizers share it. */
export function Bar({ label, items, brand }: { label: string; items: Item[]; brand: ReactNode }) {
  return (
    <nav
      aria-label={label}
      className="sticky bottom-0 z-10 flex shrink-0 border-t border-line-strong bg-page px-2 pb-[env(safe-area-inset-bottom)] lg:top-[env(safe-area-inset-top)] lg:h-[calc(100dvh-env(safe-area-inset-top))] lg:w-50 lg:flex-col lg:gap-1 lg:self-start lg:border-r lg:border-t-0 lg:px-3"
    >
      <div className="-mx-3 mb-4 hidden border-b border-plate-edge bg-plate p-4 text-center font-semibold text-on-plate lg:block">
        {brand}
        <p>{region.challenge}</p>
      </div>
      {items.map((t) => (
        <Link
          key={t.href}
          href={t.href}
          onNavigate={t.onNavigate}
          aria-current={t.current}
          className="flex min-h-16 flex-1 flex-col items-center justify-center gap-0.5 border-t-3 border-transparent text-sm font-semibold text-ink-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink aria-[current]:border-ink aria-[current]:text-ink lg:min-h-12 lg:flex-none lg:flex-row lg:justify-start lg:gap-2.5 lg:border-l-3 lg:border-t-0 lg:px-3 lg:text-base lg:aria-[current]:bg-chip"
        >
          <t.Icon size={20} weight="bold" aria-hidden />
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

/** The PAX menu. */
export function Nav({ tab, here, brand }: { tab: "log" | "board" | "me"; here: string; brand: ReactNode }) {
  return (
    <Bar
      label="Main"
      brand={brand}
      items={TABS.map((t) => ({
        ...t,
        onNavigate: () => {
          if (t.href === here) window.dispatchEvent(new Event(NAV_AGAIN));
        },
        // "true" marks the tab a screen sits under, such as the scorecard under Me.
        current: t.href === here ? "page" : t.tab === tab ? "true" : undefined,
      }))}
    />
  );
}

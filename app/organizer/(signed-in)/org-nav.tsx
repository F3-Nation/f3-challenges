"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { DotsThree, House, Star, Users } from "@phosphor-icons/react";
import { Bar } from "@/app/nav";

// `under` are the addresses that sit under a tab besides its own.
const TABS = [
  { href: "/organizer", label: "Home", Icon: House, under: [] },
  { href: "/organizer/pax", label: "PAX", Icon: Users, under: ["/organizer/pax/"] },
  { href: "/organizer/specials", label: "Specials", Icon: Star, under: ["/organizer/specials/"] },
  {
    href: "/organizer/more",
    label: "More",
    Icon: DotsThree,
    under: ["/organizer/aos", "/organizer/activity", "/organizer/attendance"],
  },
];

export function OrgNav({ brand }: { brand: ReactNode }) {
  const path = usePathname();
  return (
    <Bar
      label="Organizer"
      brand={brand}
      items={TABS.map(({ under, ...t }) => ({
        ...t,
        current: path === t.href ? "page" : under.some((u) => path.startsWith(u)) ? "true" : undefined,
      }))}
    />
  );
}

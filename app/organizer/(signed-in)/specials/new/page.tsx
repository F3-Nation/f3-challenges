import type { Metadata } from "next";
import { BackLink } from "@/app/back-link";
import { requireOrganizer } from "@/app/lib/auth";
import { addDays, localToday } from "@/app/lib/dates";
import { organizerSeason } from "@/app/lib/organizer-view";
import { getDb } from "@/db/client";
import { SpecialForm } from "../special-forms";

export const metadata: Metadata = {
  title: "New special | Iron Clad 2027",
  robots: { index: false, follow: false },
};

export default async function NewSpecial() {
  await requireOrganizer();
  const s = await organizerSeason(getDb());
  const today = s ? localToday(s.timezone) : "";
  return (
    <main data-wide={s ? true : undefined}>
      <BackLink href="/organizer/specials">Specials</BackLink>
      <h1 className="mb-3 text-3xl">New special</h1>
      {s ? (
        <SpecialForm
          season={{ id: s.id, name: s.name, startsOn: s.startsOn, endsOn: s.endsOn }}
          today={today}
          tomorrow={addDays(today, 1)}
        />
      ) : (
        <p className="text-ink-muted">No season is loaded.</p>
      )}
    </main>
  );
}

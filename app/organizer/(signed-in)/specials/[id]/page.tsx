import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/app/back-link";
import { requireOrganizer } from "@/app/lib/auth";
import { addDays, localToday } from "@/app/lib/dates";
import { loadSpecial } from "@/app/lib/specials-view";
import { getDb } from "@/db/client";
import { SpecialForm } from "../special-forms";

export const metadata: Metadata = {
  title: "Special | Iron Clad 2027",
  robots: { index: false, follow: false },
};

export default async function OneSpecial({ params }: { params: Promise<{ id: string }> }) {
  await requireOrganizer();
  const { id } = await params;
  const found = await loadSpecial(getDb(), id);
  if (!found) notFound();
  const { special, season: s, logged } = found;
  const today = localToday(s.timezone);

  return (
    <main data-wide>
      <BackLink href="/organizer/specials">Specials</BackLink>
      <h1 className="text-3xl wrap-anywhere">{special.name}</h1>
      <p className="mb-3 text-ink-muted">
        {special.section === "core" ? "A daily line" : "A special"} of {s.name}.
      </p>
      <SpecialForm
        special={special}
        season={{ id: s.id, name: s.name, startsOn: s.startsOn, endsOn: s.endsOn }}
        logged={logged}
        today={today}
        tomorrow={addDays(today, 1)}
      />
    </main>
  );
}

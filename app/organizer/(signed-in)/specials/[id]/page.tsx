import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOrganizer } from "@/app/lib/auth";
import { addDays, localToday } from "@/app/lib/dates";
import { loadSpecial } from "@/app/lib/specials-view";
import { getDb } from "@/db/client";
import { SpecialEditor } from "../special-forms";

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

  // A used price changes from tomorrow. An unused one starts with its window.
  const tomorrow = addDays(localToday(s.timezone), 1);
  const newest = special.rules.at(-1);
  const first = [special.startsOn ?? s.startsOn, newest?.effectiveFrom ?? ""].sort().at(-1)!;
  const defaultFrom = [logged ? tomorrow : first, s.endsOn].sort()[0];

  return (
    <main>
      <p>
        <Link href="/organizer/specials" className="inline-flex min-h-11 items-center font-semibold underline">
          Specials
        </Link>
      </p>
      <h1 className="text-2xl font-black wrap-anywhere">{special.name}</h1>
      <p className="mb-4 text-ink-muted">
        {special.section === "core" ? "A core line" : "A special"} of {s.name}.
      </p>
      <SpecialEditor
        special={special}
        season={{ id: s.id, name: s.name, startsOn: s.startsOn, endsOn: s.endsOn }}
        logged={logged}
        defaultFrom={defaultFrom}
        tomorrow={tomorrow}
      />
    </main>
  );
}

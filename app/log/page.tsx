import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { isRealDate } from "@/app/lib/dates";
import { loadCopy } from "@/app/lib/load-copy";
import { loadLogView } from "@/app/lib/log-view";
import { currentPax } from "@/app/lib/pax-session";
import { Nav } from "@/app/nav";
import { TierProgress } from "@/app/tier-progress";
import { getDb } from "@/db/client";
import { LogForm } from "./log-form";
import { NewDayCheck } from "./new-day-check";

export const metadata: Metadata = {
  title: "Log | Iron Clad 2027",
  robots: { index: false, follow: false },
};

export default async function Log({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  const who = await currentPax();
  if (!who) redirect("/connect");
  const [view, { log: copy }] = await Promise.all([loadLogView(getDb(), who.id), loadCopy()]);
  // A link from My page opens on its day, when that is a real day this PAX may pick.
  const { day } = await searchParams;
  const initialDay =
    view.state === "open" && typeof day === "string" && isRealDate(day) && view.days.some((d) => d.day === day)
      ? day
      : undefined;

  return (
    <main className="mx-auto max-w-md p-4 pb-12 md:max-w-3xl md:px-8 lg:max-w-6xl">
      <Nav current="/log" />
      <p className="text-sm text-ink-muted">Signed in as {who.name}</p>
      <NewDayCheck today={view.today} timezone={view.timezone}>
        {view.state === "closed" ? (
          <>
            <h1 className="mt-2 text-3xl font-black">{view.message}</h1>
            {view.upcoming && <p className="mt-2 text-ink-muted">{copy.beforeOpening}</p>}
          </>
        ) : (
          <>
            <h1 className="sr-only">Log for {view.seasonName}</h1>
            <LogForm
              // Starts the form over when ?day changes, as when the menu's Log link drops it.
              key={typeof day === "string" ? day : ""}
              total={
                <section aria-label="Your total" className="mb-6 mt-2 rounded-2xl bg-sunken p-4">
                  <TierProgress total={view.total} tiers={view.tiers} />
                </section>
              }
              lines={view.lines}
              aos={view.aos}
              recentAoIds={view.recentAoIds}
              days={view.days}
              initialDay={initialDay}
              today={view.today}
              live={view.live}
              otherLines={copy.otherLines}
            />
          </>
        )}
      </NewDayCheck>
    </main>
  );
}

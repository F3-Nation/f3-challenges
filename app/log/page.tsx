import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { isRealDate } from "@/app/lib/dates";
import { fallbackForm } from "@/app/lib/launch";
import { loadCopy } from "@/app/lib/load-copy";
import { loadLogView, loadWing } from "@/app/lib/log-view";
import { plateLine, wingFill } from "@/app/lib/path";
import { currentPax } from "@/app/lib/pax-session";
import { Frame } from "@/app/frame";
import { Plate } from "@/app/plate";
import { getDb } from "@/db/client";
import { LogForm } from "./log-form";
import { NewDayCheck } from "./new-day-check";

export const metadata: Metadata = {
  title: "Log | Iron Clad 2027",
  robots: { index: false, follow: false },
};

export default async function Log({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  const form = fallbackForm();
  if (form) redirect(form);
  const who = await currentPax();
  if (!who) redirect("/connect");
  const [view, { log: copy }] = await Promise.all([loadLogView(getDb(), who.id), loadCopy()]);
  // A link from Me opens on its day, when that is a real day this PAX may pick.
  const { day } = await searchParams;
  const initialDay =
    view.state === "open" && typeof day === "string" && isRealDate(day) && view.days.some((d) => d.day === day)
      ? day
      : undefined;

  const fill = view.state === "open" ? wingFill(view.total, view.tiers) : await loadWing(getDb(), who.id);

  return (
    <Frame tab="log" here="/log" crest={fill} wide>
      <NewDayCheck today={view.today} timezone={view.timezone}>
        {view.state === "closed" ? (
          <>
            <h1 className="mt-2 text-3xl font-black">{view.message}</h1>
            {view.upcoming && <p className="mt-2 text-ink-muted">{copy.beforeOpening}</p>}
          </>
        ) : (
          <>
            <h1 className="sr-only">Log for {view.seasonName}</h1>
            <Plate
              label="Your total"
              value={view.total}
              line={plateLine(view.total, view.tiers, view.live.filter((c) => c.isPost).length)}
              fill={fill}
            />
            <LogForm
              // Starts the form over when ?day changes, as when the menu's Log link drops it.
              key={typeof day === "string" ? day : ""}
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
    </Frame>
  );
}

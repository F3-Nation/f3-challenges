import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { awardProgress } from "@/app/lib/awards";
import { fallbackForm } from "@/app/lib/launch";
import { loadCopy } from "@/app/lib/load-copy";
import { loadLogView, loadWing } from "@/app/lib/log-view";
import { loadWeights } from "@/app/lib/weight";
import { plateLine, wingFill } from "@/app/lib/path";
import { currentPax } from "@/app/lib/pax-session";
import { seenText } from "@/app/lib/privacy";
import { sheetId } from "@/app/lib/sheet-url";
import { Frame } from "@/app/frame";
import { Plate } from "@/app/plate";
import { getDb } from "@/db/client";
import { LogForm } from "./log-form";
import { NewDayCheck } from "./new-day-check";

export const metadata: Metadata = {
  title: "Log",
  robots: { index: false, follow: false },
};

export default async function Log() {
  const form = fallbackForm();
  if (form) redirect(form);
  const who = await currentPax();
  if (!who) redirect("/connect");
  const [view, { log: copy }] = await Promise.all([loadLogView(getDb(), who.id), loadCopy()]);
  const fill = view.state === "open" ? wingFill(view.total, view.tiers) : await loadWing(getDb(), who.id);
  // This week and this month mean nothing once the season's last day has passed.
  const awards =
    view.state === "open" && view.today <= view.endsOn
      ? await awardProgress(getDb(), who.id, view.seasonId, view.today)
      : null;
  const weights = view.state === "open" ? await loadWeights(getDb(), who.id, view.seasonId, view.today) : [];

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
              lines={view.lines}
              aos={view.aos}
              recentAoIds={view.recentAoIds}
              days={view.days}
              today={view.today}
              phase={view.phase}
              lastDay={view.lastDay}
              live={view.live}
              endsOn={view.endsOn}
              awards={awards}
              weights={weights}
              copy={copy}
              seen={seenText(Boolean(sheetId()))}
            />
          </>
        )}
      </NewDayCheck>
    </Frame>
  );
}

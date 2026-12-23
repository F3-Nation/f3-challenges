import Link from "next/link";
import { Crest } from "./crest";
import { FormLink } from "./form-link";
import type { FrontPageView } from "./lib/front-page";
import { longDay } from "./lib/log-lines";

/** The front page from the season's first day on. Black in every theme, like the opening page. */
export function FrontPage({
  page,
  formUrl,
}: {
  page: Exclude<FrontPageView, { kind: "opening" }>;
  formUrl?: string | null;
}) {
  const ended = page.kind === "ended";
  const dates = `${longDay(page.startsOn)} to ${longDay(page.endsOn)}`;
  return (
    <main className="theme-dark min-h-dvh bg-page text-ink flex items-center justify-center px-6 py-16">
      <div className="w-full max-w-md text-center">
        <Crest fill={null} part="whole" className="mx-auto h-48 w-auto" />
        <h1 className="mt-6 text-3xl">{ended ? `${page.name} has ended.` : page.name}</h1>
        <p className="mt-3 text-xl font-semibold">{ended ? `It ran ${dates}.` : dates}</p>
        {page.kind === "closing" && (
          <p className="mt-4">The season is over. The last day to log is {longDay(page.lastDay)}.</p>
        )}
        {ended ? (
          <p className="mt-4 text-ink-muted">PAX: your personal link still opens your page.</p>
        ) : (
          <>
            <p className="mt-4">PAX: open your personal link to log.</p>
            <p className="mt-1 text-ink-muted">Lost it? Ask an organizer for a new one.</p>
          </>
        )}
        <FormLink url={formUrl} />
        <ul className="mt-8 flex flex-col gap-3 border-t border-line pt-6">
          {[
            ["/scorecard", "Scorecard"],
            ["/connect", "I have a code"],
          ].map(([href, label]) => (
            <li key={href}>
              <Link
                href={href}
                className="flex min-h-11 items-center justify-center rounded-xl border border-line-strong px-4 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
              >
                {label}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </main>
  );
}

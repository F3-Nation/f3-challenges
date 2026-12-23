import Link from "next/link";
import type { ReactNode } from "react";
import { Crest } from "./crest";
import { Nav } from "./nav";

/**
 * The page around every PAX screen: the column, and the menu as a bar under it
 * on a phone or a rail beside it from 1024 px. Each PAX page renders it once.
 */
export function Frame({
  tab,
  here,
  crest,
  wide,
  children,
}: {
  tab: "log" | "board" | "me" | null; // null: no menu, a link to the front page
  here: string; // the page's own path, for aria-current and NAV_AGAIN
  crest: [number, number, number] | null; // the rail's crest
  wide?: boolean; // two columns from 1200 px
  children: ReactNode;
}) {
  // 560 px of column, or 1080 px for two, plus the side padding.
  const width = wide ? "max-w-[596px] min-[1200px]:max-w-[1116px]" : "max-w-[596px]";
  return (
    <div className="flex min-h-[calc(100dvh-env(safe-area-inset-top))] flex-col lg:flex-row-reverse lg:justify-end">
      <main
        className={`mx-auto w-full min-w-0 flex-1 px-4.5 pt-4 max-[359px]:px-3.5 lg:pt-6 ${width} ${
          // Room for a notice, always: a page that shrank when one closed would move the buttons at its end.
          tab ? "pb-28 lg:mx-0" : "pb-[max(2rem,env(safe-area-inset-bottom))]"
        }`}
      >
        {tab === null && (
          <Link
            href="/"
            className="mb-2 inline-flex min-h-11 items-center rounded-lg font-semibold underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
          >
            Front page
          </Link>
        )}
        {children}
      </main>
      {tab && <Nav tab={tab} here={here} brand={<Crest fill={crest} part="whole" className="mx-auto h-26 w-auto" />} />}
    </div>
  );
}

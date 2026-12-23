import { redirect } from "next/navigation";
import { FrontPage } from "./front-page";
import { localToday } from "./lib/dates";
import { frontPageOf } from "./lib/front-page";
import { fallbackForm } from "./lib/launch";
import { loadCopy } from "./lib/load-copy";
import { currentPax } from "./lib/pax-session";
import { seasonForPax } from "./lib/season";
import { OpeningSoon } from "./opening-soon";
import { getDb } from "@/db/client";

// Reads the cookie, the season and the published copy, so it is built on each request.
export const dynamic = "force-dynamic";

/** Holds no PAX data at any time: no name, no point total, no tier. tests/e2e/front-page.spec.ts checks. */
export default async function Home() {
  if (await currentPax()) redirect("/log");
  const s = await seasonForPax(getDb());
  const page = frontPageOf(s, s ? localToday(s.timezone) : "");
  const formUrl = fallbackForm();
  if (page.kind === "opening") {
    const { home } = await loadCopy();
    return <OpeningSoon copy={home} formUrl={formUrl} />;
  }
  return <FrontPage page={page} formUrl={formUrl} />;
}

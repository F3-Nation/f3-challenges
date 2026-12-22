import { loadCopy } from "../lib/load-copy";
import { OpeningSoon } from "../opening-soon";

// Reads the published copy, so it must not be built ahead of time.
export const dynamic = "force-dynamic";

// The 2026 Google Sheet was deleted, so the dashboard has no data to read.
// Show the opening page until the 2027 app replaces it.
export default async function Home() {
  const { home } = await loadCopy();
  return <OpeningSoon copy={home} />;
}

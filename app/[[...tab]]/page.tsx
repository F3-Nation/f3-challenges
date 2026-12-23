import { loadCopy } from "../lib/load-copy";
import { OpeningSoon } from "../opening-soon";

// Reads the published copy, so it must not be built ahead of time.
export const dynamic = "force-dynamic";

// Shows the opening page until Phase 4 of the redesign replaces it.
export default async function Home() {
  const { home } = await loadCopy();
  return <OpeningSoon copy={home} />;
}

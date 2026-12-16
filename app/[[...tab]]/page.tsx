import { OpeningSoon } from "../opening-soon";

// The 2026 Google Sheet was deleted, so the dashboard has no data to read.
// Render a static page until the 2027 app replaces it.
export default function Home() {
  return <OpeningSoon />;
}

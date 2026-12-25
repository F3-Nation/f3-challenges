import { existsSync } from "node:fs";
import type { NextConfig } from "next";

// Pages that hold a PAX's link, code or session must not be cached, indexed or
// leak their address in a Referer header. same-origin, not no-referrer: with
// no-referrer, Chrome and Safari send `Origin: null` on a form posted before
// JavaScript loads, and Next.js refuses the server action with a 500.
const PRIVATE_PATHS = ["/p/:path*", "/connect", "/log", "/me", "/board", "/pax/:path*", "/install", "/organizer/:path*"];
const PRIVATE_HEADERS = [
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "Cache-Control", value: "no-store" },
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
];

const nextConfig: NextConfig = {
  // The install videos this region has (public/region/). The install page shows no player for a missing one.
  env: {
    INSTALL_VIDEOS: ["ios", "android"].filter((p) => existsSync(`public/region/install-${p}.mp4`)).join(" "),
  },
  // A self-contained server.js for AWS Lambda (scripts/lambda/package.sh).
  output: "standalone",
  outputFileTracingRoot: process.cwd(),
  turbopack: { root: process.cwd() },
  // Old addresses, from 2026 links and bookmarks. None has a page of its own.
  redirects: () =>
    Promise.resolve(
      [
        ["/profile/:path*", "/"],
        ["/ranks", "/board"],
        ["/challenges", "/scorecard"],
        ["/submit", "/log"],
        ["/ranks/submit", "/log"],
        ["/challenges/submit", "/log"],
      ].map(([source, destination]) => ({ source, destination, permanent: false })),
    ),
  headers: () =>
    Promise.resolve([
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
      ...PRIVATE_PATHS.map((source) => ({ source, headers: PRIVATE_HEADERS })),
    ]),
};

export default nextConfig;

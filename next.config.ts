import type { NextConfig } from "next";

// Pages that hold a PAX's link, code or session must not be cached, indexed or
// leak their address in a Referer header.
const PRIVATE_PATHS = ["/p/:path*", "/connect", "/log", "/me", "/organizer/:path*"];
const PRIVATE_HEADERS = [
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "Cache-Control", value: "no-store" },
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
];

const nextConfig: NextConfig = {
  // 2026 profiles read the deleted Google Sheet. Temporary until 2027 opens.
  redirects: () =>
    Promise.resolve([
      { source: "/profile/:path*", destination: "/", permanent: false },
    ]),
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

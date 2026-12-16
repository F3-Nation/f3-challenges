import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // 2026 profiles read the deleted Google Sheet. Temporary until 2027 opens.
  redirects: () =>
    Promise.resolve([
      { source: "/profile/:path*", destination: "/", permanent: false },
    ]),
};

export default nextConfig;

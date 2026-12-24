/** The site's public address with no trailing slash, or `fallback`'s when none is set. */
export const siteOrigin = (fallback = "https://ironclad.f3muletown.com") =>
  new URL(process.env.BETTER_AUTH_URL || fallback).origin;

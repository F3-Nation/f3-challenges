import type { MetadataRoute } from "next";
import { region } from "./lib/region";
import { APP_BACKDROP } from "./theme-script";

type Icon = NonNullable<MetadataRoute.Manifest["icons"]>[number];

/**
 * Served at /manifest.webmanifest. Never change `id` or `start_url`: a phone
 * knows its installed app by them, and would treat a new value as another app.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: region.appName,
    short_name: region.shortName,
    description: `Log your ${region.shortName} posts.`,
    id: "/",
    start_url: "/log",
    display: "standalone",
    background_color: APP_BACKDROP,
    theme_color: APP_BACKDROP,
    icons: [
      { src: "/region/icon-192x192.png", sizes: "192x192", type: "image/png" },
      { src: "/region/icon-384x384.png", sizes: "384x384", type: "image/png" },
      // Next's type lists one purpose only. The manifest standard allows several, with spaces.
      { src: "/region/icon-512x512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" as Icon["purpose"] },
    ],
  };
}

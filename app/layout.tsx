import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { region } from "@/app/lib/region";
import { siteOrigin } from "@/app/lib/site";
import "./globals.css";
import { PreviewBar } from "./preview-bar";
import { BAR, THEME_SCRIPT } from "./theme-script";

const saira = localFont({
  src: "./fonts/saira.woff2",
  weight: "400 800",
  // One file holds both widths. Without this the browser cannot use the condensed one.
  declarations: [{ prop: "font-stretch", value: "75% 100%" }],
  variable: "--font-saira",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL(siteOrigin()),
  // A page names only itself. The template adds the challenge.
  title: { default: region.title, template: `%s | ${region.challenge}` },
  description: region.description,
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: region.shortName,
  },
  icons: {
    icon: "/favicon.ico",
    apple: [
      { url: "/region/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
      {
        url: "/region/apple-touch-icon-152x152.png",
        sizes: "152x152",
        type: "image/png",
      },
      {
        url: "/region/apple-touch-icon-167x167.png",
        sizes: "167x167",
        type: "image/png",
      },
      {
        url: "/region/apple-touch-icon-120x120.png",
        sizes: "120x120",
        type: "image/png",
      },
    ],
  },
  openGraph: {
    type: "website",
    url: "/",
    siteName: `${region.region} ${region.shortName}`,
    locale: "en_US",
    title: region.title,
    description: region.description,
    images: [
      {
        url: "/region/og-image.jpg",
        width: 1200,
        height: 630,
        alt: `${region.shortName}, ${region.region}`,
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: region.title,
    description: region.description,
    images: ["/region/og-image.jpg"],
  },
};

export const viewport: Viewport = {
  colorScheme: "light dark",
  // Without it the safe-area values are 0 on an iPhone.
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: BAR.light },
    { media: "(prefers-color-scheme: dark)", color: BAR.dark },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // A control reached by keyboard scrolls clear of the bottom bar, and of a notice floating above it.
    <html
      lang="en"
      suppressHydrationWarning
      className={`${saira.variable} scroll-pb-24 has-data-notice:scroll-pb-44 lg:scroll-pb-8`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <PreviewBar />
        {children}
      </body>
    </html>
  );
}

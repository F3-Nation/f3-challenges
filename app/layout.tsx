import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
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

const SITE = process.env.BETTER_AUTH_URL || "https://ironclad.f3muletown.com";
const DESCRIPTION = "F3 Muletown's Iron Clad 2027 challenge, January 1 to March 31. PAX log with a personal link.";

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: "F3 Iron Clad Challenge 2027",
  description: DESCRIPTION,
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Iron Clad",
  },
  icons: {
    icon: "/favicon.ico",
    apple: [
      { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
      {
        url: "/apple-touch-icon-152x152.png",
        sizes: "152x152",
        type: "image/png",
      },
      {
        url: "/apple-touch-icon-167x167.png",
        sizes: "167x167",
        type: "image/png",
      },
      {
        url: "/apple-touch-icon-120x120.png",
        sizes: "120x120",
        type: "image/png",
      },
    ],
  },
  openGraph: {
    type: "website",
    url: "/",
    siteName: "F3 Muletown Iron Clad",
    locale: "en_US",
    title: "F3 Iron Clad Challenge 2027",
    description: DESCRIPTION,
    images: [
      {
        url: "/og-image.jpg",
        width: 1200,
        height: 630,
        alt: "Iron Clad, F3 Muletown",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "F3 Iron Clad Challenge 2027",
    description: DESCRIPTION,
    images: ["/og-image.jpg"],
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

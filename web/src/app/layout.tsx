import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import { GOATCOUNTER_ENDPOINT, GOATCOUNTER_SCRIPT, countsVisits } from "@/lib/analytics";
import { BANNER_SCRIPT } from "@/lib/banner";
import { MODE_SCRIPT } from "@/lib/mode";
import { BRAND } from "@/lib/brand";
import { SITE_DESCRIPTION, SITE_NAME, SITE_TITLE, SITE_URL } from "@/lib/siteMeta";
import { THEME_SCRIPT } from "@/lib/theme";
import "./globals.css";

// Type: Apfel Grotezk (text, UI and the heavy headlines; SIL OFL, self-hosted: src/fonts/OFL.txt), Erode (the quiet
// display voice; ITF Free Font License, served by Fontshare, never self-hosted), the system monospace for labels.
const apfel = localFont({
  src: [
    { path: "../fonts/ApfelGrotezk-Regular.woff2", weight: "400", style: "normal" },
    { path: "../fonts/ApfelGrotezk-Mittel.woff2", weight: "500", style: "normal" },
    { path: "../fonts/ApfelGrotezk-Fett.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-apfel",
  display: "swap",
  fallback: ["Avenir Next", "system-ui", "sans-serif"],
});

// (the icons are files next to this one: icon.svg, icon.png, apple-icon.png; the link preview's image is
//  opengraph-image.png and twitter-image.png; lib/siteMeta.ts says what a shared link shows)
export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: SITE_TITLE, template: `%s · ${BRAND}` },
  description: SITE_DESCRIPTION,
  openGraph: { type: "website", siteName: SITE_NAME, title: SITE_TITLE, description: SITE_DESCRIPTION },
  twitter: { card: "summary_large_image", title: SITE_TITLE, description: SITE_DESCRIPTION },
};

export const viewport: Viewport = { themeColor: "#f6f5f1", colorScheme: "light" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={apfel.variable} suppressHydrationWarning>
      <head>
        {/* (light or dark, settled before first paint: lib/theme.ts) */}
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        {/* (whether the app's signed-out line shows, also settled before first paint: lib/banner.ts) */}
        <script dangerouslySetInnerHTML={{ __html: BANNER_SCRIPT }} />
        {/* (Simple or Pro, for the switch in the app's header and the Trade page: lib/mode.ts) */}
        <script dangerouslySetInnerHTML={{ __html: MODE_SCRIPT }} />
        <link rel="preconnect" href="https://api.fontshare.com" />
        <link rel="preconnect" href="https://cdn.fontshare.com" crossOrigin="" />
        {/* (linked, not self-hosted: Erode's licence requires Fontshare to serve it) */}
        <link rel="stylesheet" href="https://api.fontshare.com/v2/css?f[]=erode@300,400,500&display=swap" />
      </head>
      <body>
        {children}
        {/* (visitor counting: off until this app has a GoatCounter site of its own, then on the production site only:
            lib/analytics.ts. GoatCounter's official script, loaded async: it never holds the page) */}
        {countsVisits(process.env.VERCEL_ENV, GOATCOUNTER_ENDPOINT) && (
          <script async data-goatcounter={GOATCOUNTER_ENDPOINT} src={GOATCOUNTER_SCRIPT} />
        )}
      </body>
    </html>
  );
}

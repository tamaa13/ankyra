// What a shared link shows (Open Graph and X cards). One image for the whole site, src/app/opengraph-image.png and
// its twin twitter-image.png (written by scripts/og-image.ts and .py), which every route inherits; the title and the
// one-liner by default; a docs page shows its own title and description over the same image.
import type { Metadata } from "next";
import { BRAND, TAGLINE } from "./brand";

export const SITE_URL = "https://ankyra.vercel.app";
export const SITE_NAME = BRAND;
export const SITE_TITLE = `${BRAND}: ${TAGLINE}`;
export const SITE_DESCRIPTION =
  "Open a SOL or BTC perp on Solana and add protection in the same margin account. The protection lowers your margin and moves your liquidation price away. Priced by CoinGecko, settled on-chain. Devnet.";

/** the image's words for those who cannot see it (the same text as src/app/opengraph-image.alt.txt: a test keeps them equal) */
export const IMAGE_ALT = `${BRAND}: ${TAGLINE}. SOL's five-minute candles on the evening of 10 October 2025 (Coinbase's prices) fall through the liquidation price without protection and stay above the one with protection.`;

/** a page's own preview text, over the site's image (a page that sets its own Open Graph fields replaces the root's
 *  whole object, the inherited image with it, so the image is named again here) */
export function preview(
  title: string,
  description: string | undefined,
  path: string,
): Pick<Metadata, "openGraph" | "twitter"> {
  return {
    openGraph: {
      type: "article",
      siteName: SITE_NAME,
      title,
      description,
      url: path,
      images: [{ url: "/opengraph-image.png", width: 1200, height: 630, alt: IMAGE_ALT, type: "image/png" }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [{ url: "/twitter-image.png", width: 1200, height: 630, alt: IMAGE_ALT }],
    },
  };
}

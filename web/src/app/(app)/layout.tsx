import type { Viewport } from "next";
import { ViewTransition, type ReactNode } from "react";
import { AppHeader } from "@/components/shell/AppHeader";
import { Providers } from "@/components/shell/Providers";
import { SignedOutBanner } from "@/components/shell/SignedOutBanner";
import { SignInModal } from "@/components/shell/SignInModal";
import { StatusBanner } from "@/components/shell/StatusBanner";
import { CoinGeckoCredit } from "@/components/ui/CoinGeckoCredit";

// (the browser's own chrome, before a choice of theme is known to it: the system's light or dark, as the app's default)
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f5f1" },
    { media: "(prefers-color-scheme: dark)", color: "#1a1a1d" },
  ],
  colorScheme: "light dark",
};

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <Providers>
      {/* (light or dark with the rest of the site: the document's data-theme, lib/theme.ts) */}
      <div data-app data-ground="paper" className="flex min-h-dvh flex-col">
        {/* (the first thing on the page, above the header: it scrolls away, the header stays) */}
        <SignedOutBanner />
        <AppHeader />
        <StatusBanner />
        <ViewTransition enter="page-in" exit="page-out" default="none">
          <main className="flex-1">{children}</main>
        </ViewTransition>
        {/* (every price on these pages is CoinGecko's, the oracle's too: its attribution, on every page) */}
        <footer className="wrap border-t border-rule py-4 text-[12px] text-fg-3">
          <CoinGeckoCredit />
        </footer>
        {/* (a sibling of the header and the page: while it is open they are inert) */}
        <SignInModal />
      </div>
    </Providers>
  );
}

import type { Metadata } from "next";
import { Band, Go, GoLine } from "@/components/site/Frame";
import { SiteFooter } from "@/components/site/SiteFooter";
import { SiteNav } from "@/components/site/SiteNav";

export const metadata: Metadata = { title: "Not found" };

/** An address that leads nowhere: say so, and offer the two places most people were looking for. */
export default function NotFound() {
  return (
    <div data-ground="paper" className="flex min-h-dvh flex-col">
      <SiteNav />
      <main className="flex-1">
        <Band>
          <div className="px-[var(--frame-pad)] py-[clamp(72px,12vw,168px)]">
            <p className="label text-fg-2">404</p>
            <h1 className="mt-5 max-w-[16ch] font-display text-[clamp(2.5rem,1.3rem+4vw,4.5rem)] font-normal leading-[1.05] tracking-[-0.02em] text-fg">
              There is no page at this address.
            </h1>
            <p className="mt-6 max-w-[46ch] text-lede text-fg-2">
              It may have moved. The app and the docs are both a step away.
            </p>
            <div className="mt-9 flex flex-wrap items-center gap-3">
              <Go href="/trade/sol">Open the app</Go>
              <GoLine href="/docs">Read the docs</GoLine>
            </div>
          </div>
        </Band>
      </main>
      <Band>
        <SiteFooter />
      </Band>
    </div>
  );
}

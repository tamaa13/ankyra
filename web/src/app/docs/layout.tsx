import type { ReactNode } from "react";
import { MobileMenu, SidebarNav, type SidebarGroup } from "@/components/docs/SidebarNav";
import { Band } from "@/components/site/Frame";
import { SiteFooter } from "@/components/site/SiteFooter";
import { SiteNav } from "@/components/site/SiteNav";
import { loadDocs } from "@/lib/docs/load";
import { byGroup } from "@/lib/docs/parse";

/**
 * The docs: the site's top bar (it stays), the pages on the left, the page being read in the middle (with its own
 * "On this page" on the right), the site's foot. On paper by default; the toggle in the bar turns the document dark.
 * The pages are Markdown files from three folders (lib/docs/load.ts).
 */
export default function DocsLayout({ children }: { children: ReactNode }) {
  const groups: SidebarGroup[] = byGroup(loadDocs()).map((g) => ({
    group: g.group,
    pages: g.pages.map((p) => ({ slug: p.slug, title: p.title })),
  }));
  return (
    <div data-ground="paper" className="flex min-h-dvh flex-col">
      <SiteNav sticky current="docs" />
      <div className="mx-auto w-[min(var(--frame),calc(100%-2*var(--frame-edge)))] flex-1 px-2 lg:grid lg:grid-cols-[232px_minmax(0,1fr)] lg:gap-x-[clamp(36px,4.4vw,64px)]">
        <aside className="max-lg:hidden">
          {/* (under the bar, as tall as what is left of the screen; it scrolls by itself when the list is longer) */}
          <div
            data-docs-scroll
            className="sticky top-[calc(var(--header-h)+1px)] max-h-[calc(100dvh-var(--header-h)-1px)] overflow-y-auto overscroll-contain py-10 pr-3 [scrollbar-width:thin]"
          >
            <SidebarNav groups={groups} />
          </div>
        </aside>
        <div className="min-w-0">
          <MobileMenu groups={groups} className="lg:hidden" />
          {children}
        </div>
      </div>
      <Band ground="paper">
        <SiteFooter />
      </Band>
    </div>
  );
}

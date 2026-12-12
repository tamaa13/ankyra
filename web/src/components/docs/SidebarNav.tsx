"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { cx } from "@/lib/cx";

export type SidebarGroup = { group: string; pages: { slug: string; title: string }[] };

/** the page the address names: /docs/limits is "limits" */
const slugOf = (path: string) => path.replace(/^\/docs\/?/, "").split("/")[0] ?? "";

/**
 * The docs' pages, group by group: a hairline down the left of each group's list, and an ink bar on it beside the
 * page being read. Kept in the layout, so it stays where it is scrolled to while pages change.
 */
export function SidebarNav({
  groups,
  className,
  label = "Docs",
}: {
  groups: SidebarGroup[];
  className?: string;
  /** the list's name for a screen reader (the folded copy on a narrow screen has its own) */ label?: string;
}) {
  const current = slugOf(usePathname());
  const nav = useRef<HTMLElement>(null);
  // the page being read is brought into view inside the list's own scroll (never by scrolling the page)
  useEffect(() => {
    const link = nav.current?.querySelector<HTMLElement>('[aria-current="page"]');
    const box = nav.current?.closest<HTMLElement>("[data-docs-scroll]");
    if (!link || !box) return;
    const top = link.getBoundingClientRect().top - box.getBoundingClientRect().top;
    if (top < 8 || top > box.clientHeight - link.offsetHeight - 8) box.scrollTop += top - box.clientHeight / 2;
  }, [current]);
  return (
    <nav ref={nav} aria-label={label} className={cx("flex flex-col gap-7", className)}>
      {groups.map((g) => (
        <div key={g.group}>
          <h2 className="text-[14px] font-medium text-fg-2">{g.group}</h2>
          <ul className="mt-2.5 border-l border-rule">
            {g.pages.map((p) => {
              const on = p.slug === current;
              return (
                <li key={p.slug}>
                  <Link
                    href={`/docs/${p.slug}`}
                    aria-current={on ? "page" : undefined}
                    className={cx(
                      "-ml-px block border-l-2 py-[7px] pl-[13px] pr-2 text-[15px] leading-snug tracking-[-0.005em] transition-colors duration-150 ease-out",
                      on
                        ? "border-fg font-medium text-fg"
                        : "border-transparent text-fg-2 hover:border-rule-strong hover:text-fg",
                    )}
                  >
                    {p.title}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/** On a narrow screen: the same list, folded under one line that names the page being read. It folds again when a page is picked. */
export function MobileMenu({ groups, className }: { groups: SidebarGroup[]; className?: string }) {
  const path = usePathname();
  const box = useRef<HTMLDetailsElement>(null);
  const current = slugOf(path);
  const title = groups.flatMap((g) => g.pages).find((p) => p.slug === current)?.title;
  useEffect(() => {
    if (box.current) box.current.open = false;
  }, [path]);
  return (
    <details ref={box} className={cx("group/menu border-b border-rule", className)}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-3.5 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 truncate text-[15px] text-fg">
          <span className="text-fg-2">Docs</span>
          {title && (
            <>
              <span aria-hidden className="mx-2 text-fg-3">
                /
              </span>
              <span className="font-medium">{title}</span>
            </>
          )}
        </span>
        {/* a plus that becomes a minus while the list is open */}
        <svg
          aria-hidden
          viewBox="0 0 14 14"
          className="size-3.5 shrink-0 text-fg"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.3"
        >
          <path d="M1 7h12" />
          <path d="M7 1v12" className="group-open/menu:hidden" />
        </svg>
      </summary>
      <SidebarNav groups={groups} label="Docs, all pages" className="pb-7 pt-2" />
    </details>
  );
}

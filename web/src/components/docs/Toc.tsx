"use client";
import { useEffect, useState } from "react";
import { cx } from "@/lib/cx";
import type { Heading } from "@/lib/docs/parse";

/**
 * "On this page": the page's sections, with an ink bar beside the one being read. The section being read is the last
 * heading that has come up to the top of the screen; at the very end of the page it is the last one (a short last
 * section never gets that far). An IntersectionObserver says when a heading crosses that line; nothing runs while the page
 * is still.
 */
export function Toc({ headings, className }: { headings: Heading[]; className?: string }) {
  const [active, setActive] = useState<string | null>(headings[0]?.id ?? null);

  useEffect(() => {
    const els = headings.map((h) => document.getElementById(h.id)).filter((e): e is HTMLElement => !!e);
    if (!els.length) return;
    // the reading line: a little under the top bar, so a heading that has come up to the top of the screen counts
    const line = () =>
      (parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--header-h")) || 64) + 110;
    const read = () => {
      const y = line();
      let cur = els[0].id;
      for (const e of els) if (e.getBoundingClientRect().top <= y) cur = e.id;
      // at the end of the page the last section is the one in view
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4)
        cur = els[els.length - 1].id;
      setActive(cur);
    };
    // a band from the reading line down to the middle of the screen: a heading entering or leaving it is a change
    const io = new IntersectionObserver(read, { rootMargin: `-${line()}px 0px -50% 0px`, threshold: [0, 1] });
    els.forEach((e) => io.observe(e));
    // (the end of the page, and a jump by a link, are not crossings a heading makes: look once the scroll has settled)
    let t: ReturnType<typeof setTimeout> | null = null;
    const settled = () => {
      if (t) clearTimeout(t);
      t = setTimeout(read, 90);
    };
    window.addEventListener("scroll", settled, { passive: true });
    window.addEventListener("resize", settled);
    read();
    return () => {
      io.disconnect();
      if (t) clearTimeout(t);
      window.removeEventListener("scroll", settled);
      window.removeEventListener("resize", settled);
    };
  }, [headings]);

  return (
    <nav aria-label="On this page" className={className}>
      <h2 className="text-[14px] font-medium text-fg">On this page</h2>
      <ul className="mt-3.5 border-l border-rule">
        {headings.map((h) => {
          const on = h.id === active;
          return (
            <li key={h.id}>
              <a
                href={`#${h.id}`}
                aria-current={on ? "location" : undefined}
                className={cx(
                  "-ml-px block border-l-2 py-[5px] pr-1 text-[14px] leading-snug transition-colors duration-150 ease-out",
                  h.depth === 3 ? "pl-[25px]" : "pl-[13px]",
                  on ? "border-fg text-fg" : "border-transparent text-fg-2 hover:text-fg",
                )}
              >
                {h.text}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

import Link from "next/link";
import { Wordmark } from "@/components/shell/Wordmark";
import { cx } from "@/lib/cx";
import { ThemeToggle } from "./ThemeToggle";
import { BRAND } from "@/lib/brand";

const LINKS = [
  { href: "/trade/sol", label: "Trade", key: "trade" },
  { href: "/markets", label: "Markets", key: "markets" },
  { href: "/docs", label: "Docs", key: "docs" },
] as const;

/**
 * The top of the landing and the docs: the name and where it runs on the left, the three places in the middle, the
 * theme and the way into the app on the right. As wide as the frame. `sticky` keeps it at the top (the docs).
 */
export function SiteNav({
  current,
  sticky = false,
  className,
}: {
  current?: (typeof LINKS)[number]["key"];
  sticky?: boolean;
  className?: string;
}) {
  return (
    <header className={cx("z-30 bg-bg", sticky ? "sticky top-0 border-b border-rule" : "relative", className)}>
      <div className="mx-auto grid h-[var(--header-h)] w-[min(var(--frame),calc(100%-2*var(--frame-edge)))] grid-cols-[1fr_auto_1fr] items-center gap-4 px-2">
        <div className="flex min-w-0 items-center gap-3.5">
          <Link href="/" aria-label={`${BRAND}, home`} className="-m-2 p-2">
            <Wordmark />
          </Link>
          <span aria-hidden className="h-4 w-px bg-rule-strong" />
          {/* where it runs, and what that means: the limits, stated */}
          <Link href="/docs/limits" className="nlink text-[14px] text-fg-2 hover:text-fg">
            Devnet
          </Link>
        </div>
        <nav aria-label="Main" className="max-md:hidden">
          <ul className="flex items-center gap-8 text-[15px] tracking-[-0.005em]">
            {LINKS.map((l) => (
              <li key={l.key}>
                <Link
                  href={l.href}
                  aria-current={current === l.key ? "page" : undefined}
                  className={cx("nlink hover:text-fg", current === l.key ? "text-fg" : "text-fg-2")}
                >
                  {l.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="col-start-3 flex items-center justify-end gap-2 sm:gap-4">
          <Link
            href="/docs"
            aria-current={current === "docs" ? "page" : undefined}
            className={cx(
              "nlink mr-1 text-[14px] hover:text-fg md:hidden",
              current === "docs" ? "text-fg" : "text-fg-2",
            )}
          >
            Docs
          </Link>
          <ThemeToggle />
          <Link
            href="/trade/sol"
            className="inline-flex h-10 items-center whitespace-nowrap border border-rule-strong px-4 text-[14px] font-medium tracking-[-0.01em] text-fg transition-colors duration-200 ease-out hover:border-fg active:bg-press"
          >
            Open app
          </Link>
        </div>
      </div>
    </header>
  );
}

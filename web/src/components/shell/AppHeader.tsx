"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ThemeToggle } from "@/components/site/ThemeToggle";
import { cx } from "@/lib/cx";
import { AccountCluster } from "./AccountCluster";
import { Wordmark } from "./Wordmark";
import { BRAND } from "@/lib/brand";

const NAV = [
  { href: "/trade/sol", match: "/trade", label: "Trade" },
  // (the contracts behind Protect; it was "Predict", and /predict still leads here)
  { href: "/markets", match: "/markets", label: "Markets" },
  { href: "/portfolio", match: "/portfolio", label: "Portfolio" },
  { href: "/docs", match: "/docs", label: "Docs" },
];

/**
 * The top of every app page: the name, the places, light or dark, and your account. (Simple or Pro is not here: it
 * is a choice about the Trade page and sits on that page's market row.)
 * On a wide screen it is one row, and it stays. On a narrower one (under 1024) the places take a row of their own
 * under it, and that row is the one that stays while the page scrolls: the bar could not hold them all.
 */
export function AppHeader() {
  const path = usePathname();
  const places = (
    <ul className="flex items-center gap-5 whitespace-nowrap py-2 text-[14px] tracking-[-0.005em] sm:gap-7">
      {NAV.map((n) => {
        const on = path.startsWith(n.match);
        return (
          // (on a phone the row holds the three places of the app; the docs are a link on the landing and in its footer)
          <li key={n.href} className={n.match === "/docs" ? "max-sm:hidden" : undefined}>
            <Link
              href={n.href}
              aria-current={on ? "page" : undefined}
              className={cx("nlink hover:text-fg", on ? "text-fg" : "text-fg-2")}
            >
              {n.label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
  return (
    <>
      <header className="border-b border-rule bg-bg lg:sticky lg:top-0 lg:z-40">
        <div className="wrap flex h-[var(--header-h)] items-center gap-5 sm:gap-10">
          <Link href="/" aria-label={`${BRAND}, home`} className="-m-2 p-2">
            <Wordmark />
          </Link>
          <nav aria-label="Main" className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none] max-lg:hidden">
            {places}
          </nav>
          <div className="flex min-w-0 items-center gap-2 max-lg:ml-auto sm:gap-4">
            <ThemeToggle app className="-mx-1.5" />
            <AccountCluster />
          </div>
        </div>
      </header>
      <nav aria-label="Main" className="sticky top-0 z-40 border-b border-rule bg-bg lg:hidden">
        <div className="wrap flex h-11 items-center overflow-x-auto [scrollbar-width:none]">{places}</div>
      </nav>
    </>
  );
}

import Link from "next/link";
import { Wordmark } from "@/components/shell/Wordmark";
import { CoinGeckoCredit } from "@/components/ui/CoinGeckoCredit";
import { BRAND } from "@/lib/brand";

const COLUMNS: { title: string; links: { href: string; label: string }[] }[] = [
  {
    title: "Product",
    links: [
      { href: "/trade/sol", label: "Trade" },
      { href: "/markets", label: "Markets" },
      { href: "/portfolio", label: "Portfolio" },
    ],
  },
  {
    title: "Learn",
    links: [
      { href: "/docs/how-it-works", label: "How it works" },
      { href: "/docs/protection-and-liquidation", label: "Protection and liquidation" },
      { href: "/docs/settlement", label: "Settlement" },
      { href: "/docs/auto-renew", label: "Auto-renew" },
    ],
  },
  {
    title: "Build",
    links: [
      { href: "/docs", label: "Docs" },
      { href: "/docs/program-and-addresses", label: "Program and addresses" },
      { href: "/docs/verify", label: "Verify" },
      { href: "/docs/operate-architecture", label: "Architecture" },
    ],
  },
  {
    title: BRAND,
    links: [
      { href: "/docs/limits", label: "Limits, stated" },
      { href: "/docs/security", label: "Security" },
      { href: "/docs/proofs", label: "Proofs" },
      { href: "/docs/glossary", label: "Glossary" },
    ],
  },
];

/** The foot of the landing and the docs: what this is in a line, then four columns of links. Sits inside a frame. */
export function SiteFooter() {
  return (
    <footer className="px-[var(--frame-pad)] pb-14 pt-[clamp(48px,6.5vw,88px)]">
      <div className="grid gap-x-8 gap-y-12 border-t border-rule pt-10 md:grid-cols-[minmax(0,1.25fr)_repeat(4,minmax(0,1fr))]">
        <div>
          <Link href="/" aria-label={`${BRAND}, home`} className="-m-2 inline-block p-2">
            <Wordmark />
          </Link>
          <p className="mt-4 max-w-[30ch] text-[15px] leading-snug text-fg-2">
            Perps with protection in the same margin account. On Solana devnet, with test USDC.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-x-8 gap-y-10 md:contents">
          {COLUMNS.map((c) => (
            <nav key={c.title} aria-label={c.title}>
              <h2 className="text-[15px] font-medium text-fg">{c.title}</h2>
              <ul className="mt-4 flex flex-col gap-3">
                {c.links.map((l) => (
                  <li key={l.href}>
                    <Link href={l.href} className="nlink text-[15px] text-fg-2 hover:text-fg">
                      {l.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
      </div>
      <p className="mt-14 text-[13px] text-fg-3">
        Nothing here is real money. {BRAND} is a hackathon build: read the limits before you rely on anything.{" "}
        <CoinGeckoCredit />.
      </p>
    </footer>
  );
}

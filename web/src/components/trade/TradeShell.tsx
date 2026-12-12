"use client";
// The Trade page: its market row (SOL-PERP, BTC-PERP, and the Simple|Pro switch at the row's right end), and under it
// whichever of its two screens was chosen (lib/mode.ts).
//   simple   ./SimpleTradeView.tsx, what a first visit sees
//   pro      components/pro/ProTradeView: the order book, recent trades, resting orders, the full
//            ticket and the account's tables. It brings its own header.
// The row is the same in both, so the switch does not move when it is used.
// The server builds the page for Simple. A browser that chose Pro says so on <html> before the first paint
// (data-mode), and the rules on [data-screen] in globals.css show the Pro screen on its way in the Simple screen's
// place until this component runs and swaps them. The Pro screen's code is fetched only when Pro is shown; while it
// arrives, the same drawing stands in for it (components/ui/Loading.tsx).
import dynamic from "next/dynamic";
import Link from "next/link";
import { cx } from "@/lib/cx";
import { ASSETS, type Asset } from "@/lib/engine/params";
import { ModeSwitch } from "@/components/shell/ModeSwitch";
import { ChartSkeleton, SkelRows } from "@/components/ui/Loading";
import { useMode } from "@/lib/useMode";
import { SimpleTradeView } from "./SimpleTradeView";

/** the Pro screen on its way: a plot of candles building themselves, and a column of bars where its ticket will be.
 *  Its room is held, so the page under it does not jump; nothing is said in words on the screen. */
function ProWait() {
  return (
    <div className="wrap grid min-h-[80svh] items-start gap-x-8 gap-y-8 pb-20 pt-8 lg:grid-cols-[minmax(0,1fr)_minmax(320px,360px)]">
      <div className="relative h-[clamp(260px,44vh,420px)] border-b border-rule">
        <ChartSkeleton label="Loading the Pro screen" />
      </div>
      <SkelRows
        rows={8}
        cols={["9ch", "6ch"]}
        row="flex h-11 items-center justify-between border-b border-rule"
        label={null}
      />
    </div>
  );
}

const ProTradeView = dynamic(() => import("@/components/pro/ProTradeView").then((m) => m.ProTradeView), {
  ssr: false,
  loading: () => <ProWait />,
});

/** the markets, as a row of text tabs */
function AssetTabs({ asset }: { asset: Asset }) {
  return (
    <div className="flex items-baseline gap-6">
      {ASSETS.map((a) => (
        <Link
          key={a}
          href={`/trade/${a.toLowerCase()}`}
          aria-current={a === asset ? "page" : undefined}
          className={cx("nlink label", a === asset ? "text-fg" : "text-fg-2 hover:text-fg")}
        >
          {a}-PERP
        </Link>
      ))}
    </div>
  );
}

export function TradeShell({ asset }: { asset: Asset }) {
  const mode = useMode();
  return (
    <>
      <div className="wrap flex items-center justify-between gap-4 pt-6">
        <AssetTabs asset={asset} />
        <ModeSwitch />
      </div>
      <div data-trade={mode}>
        {mode === "pro" ? (
          <ProTradeView asset={asset} />
        ) : (
          <>
            <div data-screen="simple">
              <SimpleTradeView asset={asset} />
            </div>
            {/* (shown in the Simple screen's place, by the rule in globals.css, only in a browser that chose Pro and
                only until this page runs and swaps the screens: the server cannot know the choice) */}
            <div data-screen="pro-wait">
              <ProWait />
            </div>
          </>
        )}
      </div>
    </>
  );
}

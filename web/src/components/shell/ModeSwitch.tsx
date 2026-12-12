"use client";
// Simple or Pro, on the Trade page's market row (lib/mode.ts; mounted by components/trade/TradeShell.tsx). Which side is lit is decided by CSS from data-mode on <html>,
// which the head script sets before the first paint: the server cannot know the choice, and this way the control is
// right from the first frame without the page being re-rendered. What a screen reader is told (aria-checked) follows
// as soon as the page runs.
import { cx } from "@/lib/cx";
import type { Mode } from "@/lib/mode";
import { setMode, useMode } from "@/lib/useMode";

const LIT = "bg-fg text-bg";
const DIM = "text-fg-2 hover:text-fg";
// (each side's two looks, chosen by the document's data-mode)
const LOOK: Record<Mode, string> = {
  simple: `${LIT} [html[data-mode=pro]_&]:bg-transparent [html[data-mode=pro]_&]:text-fg-2 [html[data-mode=pro]_&]:hover:text-fg`,
  pro: `${DIM} [html[data-mode=pro]_&]:bg-fg [html[data-mode=pro]_&]:text-bg [html[data-mode=pro]_&]:hover:text-bg`,
};

export function ModeSwitch({ className }: { className?: string }) {
  const mode = useMode();
  return (
    <div
      role="radiogroup"
      aria-label="How much of the trading screen to show"
      className={cx("inline-grid h-8 grid-cols-2 border border-rule-strong", className)}
    >
      {(["simple", "pro"] as const).map((m) => (
        <button
          key={m}
          type="button"
          role="radio"
          aria-checked={mode === m}
          title={
            m === "simple"
              ? "The price, a plain chart and a short ticket"
              : "The full chart, strikes and terms, and the order compared with and without protection"
          }
          onClick={() => setMode(m)}
          className={cx(
            "px-3 text-[13px] font-medium tracking-[-0.005em] transition-colors duration-150 ease-out",
            LOOK[m],
          )}
        >
          {m === "simple" ? "Simple" : "Pro"}
        </button>
      ))}
    </div>
  );
}

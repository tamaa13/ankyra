// Simple or Pro: how much of the trading screen is shown. One choice, kept in this browser (localStorage
// "ankyra-mode") and said on <html> as data-mode="pro" (absent: simple). A first visit is Simple.
//   simple   the price, a plain chart with both liquidation lines, a short ticket, positions as cards
//   pro      the full chart, the comparison of the order with and without protection, strikes and terms
// The script in the document's head (MODE_SCRIPT, in app/layout.tsx) says it before the first paint, so the switch in
// the header is drawn right from the start, and a page built for Simple is not shown to someone who chose Pro while
// it is being swapped (the rule on [data-trade] in globals.css). The page itself learns it from ./useMode.ts once it
// runs. (This file is read by the server too, for the script; nothing here needs React.)

export type Mode = "simple" | "pro";
export const MODE_KEY = "ankyra-mode";
export const isMode = (v: unknown): v is Mode => v === "simple" || v === "pro";

/** before anything is painted. Plain ES5, it runs ahead of everything. */
export const MODE_SCRIPT = `try{if(localStorage.getItem(${JSON.stringify(MODE_KEY)})==="pro")document.documentElement.dataset.mode="pro"}catch(e){}`;

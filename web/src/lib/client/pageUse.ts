// How much the page is being used right now, for anything that reads the chain on a timer. Every read costs the RPC
// plan, so a reader takes its pace from this, not from a fixed interval:
//   active   someone has touched the page in the last 45 s (a pointer, a key, a scroll, or a transaction just sent)
//   idle     nobody has for 45 s
//   left     nobody has for five minutes
//   hidden   the tab is in the background: read nothing, and read once when it comes back
// lib/client/chain.ts paces the venue and the account by it; components/pro/lib paces the Pro screen's own reads.

export type PageUse = "active" | "idle" | "left" | "hidden";
export const IDLE_AFTER_MS = 45_000;
export const LEFT_AFTER_MS = 300_000;

/** pure: what `use()` says for a time since the last touch and a visibility */
export function stateAt(sinceTouchMs: number, isHidden: boolean): PageUse {
  if (isHidden) return "hidden";
  return sinceTouchMs > LEFT_AFTER_MS ? "left" : sinceTouchMs > IDLE_AFTER_MS ? "idle" : "active";
}

let lastTouch = Date.now();
const heard = new Set<(now: PageUse, was: PageUse) => void>();
let listening = false;
const TOUCHES = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart", "scroll"] as const;

export const pageUse = (): PageUse =>
  stateAt(Date.now() - lastTouch, typeof document !== "undefined" && document.hidden);

/** the page was just used (also called by a reader after it sends a transaction: stay quick for a while) */
export function touch() {
  const was = pageUse();
  lastTouch = Date.now();
  const now = pageUse();
  if (now !== was) heard.forEach((f) => f(now, was));
}
const onVisibility = () => {
  // (coming back counts as a touch: whoever looks at the tab again wants it current)
  const hiddenNow = document.hidden;
  const was: PageUse = hiddenNow ? stateAt(Date.now() - lastTouch, false) : "hidden";
  if (!hiddenNow) lastTouch = Date.now();
  const now = pageUse();
  if (now !== was) heard.forEach((f) => f(now, was));
};

/**
 * Be told when the page goes from quiet to used, or to the background, or comes back. (Going quiet is not announced:
 * a reader asks `pageUse()` each time it sets its next timer.) Returns the way to stop.
 */
export function watchUse(f: (now: PageUse, was: PageUse) => void): () => void {
  heard.add(f);
  if (!listening && typeof window !== "undefined") {
    listening = true;
    document.addEventListener("visibilitychange", onVisibility);
    for (const t of TOUCHES) window.addEventListener(t, touch, { passive: true, capture: true });
  }
  return () => {
    heard.delete(f);
    if (!heard.size && listening) {
      listening = false;
      document.removeEventListener("visibilitychange", onVisibility);
      for (const t of TOUCHES) window.removeEventListener(t, touch, { capture: true });
    }
  };
}

/** how long a reader on the page's own beat waits before its next read, or null for "do not read" (hidden) */
export function beatMs(use: PageUse, quick = 2_500, slow = 10_000, slowest = 30_000): number | null {
  return use === "hidden" ? null : use === "left" ? slowest : use === "idle" ? slow : quick;
}

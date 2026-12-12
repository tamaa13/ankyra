import { cx } from "@/lib/cx";
import { BRAND } from "@/lib/brand";

/** The name, set heavy and tight, behind its mark: one candle (a wick and a body) whose wick ends in an anchor's crown
 *  (Ankyra: the anchor; the candle: the wick it holds through), in ink. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <span
      className={cx(
        "inline-flex items-center gap-[7px] text-[19px] font-bold leading-none tracking-[-0.045em] text-fg",
        className,
      )}
    >
      <svg aria-hidden viewBox="0 0 12 18" className="h-[17px] w-[11.33px] shrink-0" fill="currentColor">
        <rect x="5.25" y="0" width="1.5" height="15" />
        <rect x="2.25" y="2.2" width="7.5" height="6.2" />
        <path d="M0.75 11.6A5.25 5.25 0 0 0 11.25 11.6H9.75A3.75 3.75 0 0 1 2.25 11.6Z" />
      </svg>
      {BRAND}
    </span>
  );
}

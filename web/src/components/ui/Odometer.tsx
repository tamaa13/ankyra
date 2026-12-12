import { cx } from "@/lib/cx";

const DIGITS = "0123456789";

/** A number whose digits roll to their new value, each in its own column. Give it formatted text ("72.38"). */
export function Odometer({ value, className }: { value: string; className?: string }) {
  // (keyed from the right, so the units column stays the units column when the number gains a digit)
  const chars = value.split("");
  return (
    // (text-left: a column of digits is as wide as the widest digit; in right-aligned text a narrow digit would sit
    //  at the far side of that column, away from its place)
    // Nothing here is cut off sideways. A digit's cell is as wide as the digit's advance, and with tight tracking
    // that is narrower than its ink (at -0.055em a "7" reaches 0.05em past its cell), so a cell that clipped on all
    // four sides shaved the right edge off every digit, and the number's own clip took it off the last one. The roll
    // needs clipping above and below only: each cell is clipped to its height, with a tenth of an em of room either
    // side (the digits passing through mid-roll are of other widths; they stay about inside their own place).
    <span className={cx("tabular inline-flex text-left leading-none", className)} aria-label={value} role="text">
      {chars.map((c, i) => {
        const key = chars.length - i;
        const d = DIGITS.indexOf(c);
        if (d < 0)
          return (
            <span key={`s${key}`} aria-hidden>
              {c}
            </span>
          );
        return (
          <span key={`d${key}`} aria-hidden className="relative inline-block h-[1em] [clip-path:inset(0_-0.1em)]">
            <span className="invisible">{c}</span>
            <span
              className="absolute left-0 top-0 flex flex-col transition-transform duration-[700ms] ease-out"
              style={{ transform: `translateY(${-d}em)` }}
            >
              {DIGITS.split("").map((n) => (
                <span key={n} className="h-[1em]">
                  {n}
                </span>
              ))}
            </span>
          </span>
        );
      })}
    </span>
  );
}

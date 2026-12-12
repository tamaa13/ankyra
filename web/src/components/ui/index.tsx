import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from "react";
import { cx } from "@/lib/cx";

/** The two arrows: → (go) and ↗ (leaves the app). Drawn, so they sit on the text's line. */
export function Arrow({ out = false, className }: { out?: boolean; className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 12 12"
      className={className ?? "inline-block size-[0.72em] shrink-0"}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
    >
      {out ? <path d="M3 9 9 3M4 3h5v5" /> : <path d="M1 6h9.5M7 2.5 10.5 6 7 9.5" />}
    </svg>
  );
}

/** A hairline. `strong` opens a section. */
export function Rule({ strong = false, className }: { strong?: boolean; className?: string }) {
  return <hr className={cx("h-px w-full", strong ? "bg-rule-strong" : "bg-rule", className)} />;
}

/** The mono voice: column heads, metadata, units. Ink or muted ink, never coloured. */
export function Label({
  muted = true,
  className,
  children,
  style,
}: {
  muted?: boolean;
  className?: string;
  children: ReactNode;
  style?: CSSProperties;
}) {
  return (
    <span style={style} className={cx("label", muted ? "text-fg-2" : "text-fg", className)}>
      {children}
    </span>
  );
}

/**
 * Direction, the app's only colour (globals.css --up / --down): the class for a number that is a rise, a long or a
 * gain (above zero), a fall, a short or a loss (below), or neither (ink). The number keeps its own sign or word:
 * colour is never the only thing that says it. `eps`: how near zero still counts as neither (a result of +$0.00).
 */
export const dirTone = (v: number, eps = 0) => (v > eps ? "text-up" : v < -eps ? "text-down" : "text-fg");

export type Tone = "ok" | "bad" | "idle";
/** Status: a small square mark and one ink word in mono. No colour: fine is a solid mark, attention a hollow one, idle a dim one. The word says which. */
export function Status({
  tone = "idle",
  children,
  className,
}: {
  tone?: Tone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span className={cx("label inline-flex items-center gap-2 text-fg", className)}>
      <span
        aria-hidden
        className={cx(
          "size-[7px] shrink-0",
          tone === "ok" ? "bg-fg" : tone === "bad" ? "border-[1.5px] border-fg" : "bg-fg-3",
        )}
      />
      {children}
    </span>
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "solid" | "line" | "quiet";
  arrow?: boolean;
  full?: boolean;
  small?: boolean;
};

/** solid: the page's one primary action, a block of ink. line: a boxed secondary. quiet: words with a growing rule. */
export function Button({
  variant = "solid",
  arrow = false,
  full = false,
  small = false,
  className,
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      {...rest}
      className={cx(
        "group inline-flex items-center justify-between gap-4 font-medium tracking-[-0.01em] transition-[background-color,color,border-color,opacity] duration-200 ease-out disabled:opacity-45",
        small ? "text-[14px]" : "text-[15px]",
        variant === "solid" && "h-13 bg-fg px-5 text-bg enabled:hover:bg-fg/85 enabled:active:bg-fg/75",
        variant === "line" &&
          cx(
            "border border-rule-strong text-fg enabled:hover:border-fg enabled:active:bg-press",
            small ? "h-9 px-3.5" : "h-11 px-4",
          ),
        variant === "quiet" && "ulink text-fg",
        full && "w-full",
        className,
      )}
    >
      <span className="min-w-0 truncate">{children}</span>
      {arrow && <Arrow className="nudge inline-block size-[11px] shrink-0" />}
    </button>
  );
}

/** A two-way choice: a hairline box, the chosen half filled with ink. The fill slides between halves. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (v: T) => void;
  label: string;
}) {
  const i = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="relative grid h-11 border border-rule-strong"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      <span
        aria-hidden
        className="absolute inset-y-0 left-0 bg-fg transition-transform duration-[420ms] ease-out"
        style={{ width: `${100 / options.length}%`, transform: `translateX(${i * 100}%)` }}
      />
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          onClick={() => onChange(o.value)}
          className={cx(
            "relative z-10 text-[15px] font-medium tracking-[-0.01em] transition-colors duration-300 ease-out",
            o.value === value ? "text-bg" : "text-fg-2 hover:text-fg",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** An on/off switch: a track and a knob. Off: a faint track, the knob at its left. On: the track in ink, the knob at
 *  its right. The knob is the ground's colour either way, so the state is told by where it is and by how dark the
 *  track is, not by a hue. (A grey block in a hairline box
 *  reads as a grey square, not as a switch.) */
export function Switch({
  checked,
  onChange,
  label,
  id,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  id?: string;
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      // (before: the place a finger can land is 44 px tall, whatever the track's height)
      className={cx(
        "relative h-6 w-11 shrink-0 rounded-[3px] transition-colors duration-200 ease-out before:absolute before:inset-x-0 before:-inset-y-2.5",
        checked ? "bg-fg" : "bg-rule-strong hover:bg-fg-3",
      )}
    >
      <span
        aria-hidden
        className={cx(
          "absolute left-[3px] top-[3px] size-[18px] rounded-[2px] bg-bg transition-transform duration-300 ease-out",
          checked && "translate-x-5",
        )}
      />
    </button>
  );
}

/** A row of text choices (strikes, terms): hairline cells, the chosen one inked. */
export function Choices<T extends string | number>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: ReactNode; hint?: ReactNode }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="grid border-l border-t border-rule"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={String(o.value)}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            className={cx(
              "tabular flex min-w-0 flex-col items-start gap-0.5 border-b border-r border-rule px-2.5 py-2 text-left text-[14px] transition-colors duration-200 ease-out",
              on ? "bg-fg text-bg" : "text-fg hover:bg-hover",
            )}
          >
            <span className="font-medium">{o.label}</span>
            {o.hint && <span className={cx("font-mono text-[11px]", on ? "text-bg/70" : "text-fg-3")}>{o.hint}</span>}
          </button>
        );
      })}
    </div>
  );
}

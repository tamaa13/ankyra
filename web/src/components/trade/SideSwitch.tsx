"use client";
// Long or short, on the order ticket. The side that is chosen wears its direction: a faint tint and its label in
// the up colour for a long, the down colour for a short, with a line of that colour under it. The other side is
// plain. (Direction is the only thing the app colours; the words Long and Short say it as well.)
import { cx } from "@/lib/cx";
import type { Side } from "@/lib/engine/quote";

const ON: Record<Side, string> = {
  long: "bg-up/10 text-up shadow-[inset_0_-2px_0_var(--up)]",
  short: "bg-down/10 text-down shadow-[inset_0_-2px_0_var(--down)]",
};

export function SideSwitch({ value, onChange }: { value: Side; onChange: (v: Side) => void }) {
  return (
    <div role="radiogroup" aria-label="Direction" className="grid h-12 grid-cols-2 border border-rule-strong">
      {(["long", "short"] as const).map((s) => (
        <button
          key={s}
          type="button"
          role="radio"
          aria-checked={value === s}
          onClick={() => onChange(s)}
          className={cx(
            "text-[15px] font-medium tracking-[-0.01em] transition-colors duration-200 ease-out",
            s === "short" && "border-l border-rule-strong",
            value === s ? ON[s] : "text-fg-2 hover:bg-hover hover:text-fg",
          )}
        >
          {s === "long" ? "Long" : "Short"}
        </button>
      ))}
    </div>
  );
}

"use client";
import { useEffect, useRef, useState } from "react";
import { cx } from "@/lib/cx";

/** the text into the clipboard; where the clipboard API is not there (an old browser, a page not served securely), the old way */
async function toClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

/**
 * Copies a text: a whole page as Markdown ("Copy page"), or a block of code. It says "Copied" for a moment, in the
 * same place, so nothing moves. `boxed` draws the hairline box of a button that stands on its own.
 */
export function CopyButton({
  text,
  label = "Copy",
  boxed = false,
  className,
}: {
  text: string;
  label?: string;
  boxed?: boolean;
  className?: string;
}) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const copy = async () => {
    const ok = await toClipboard(text);
    setState(ok ? "done" : "failed");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 1800);
  };
  return (
    <button
      type="button"
      onClick={copy}
      className={cx(
        "group inline-flex shrink-0 items-center gap-2.5 font-medium tracking-[-0.005em] text-fg transition-colors duration-150 ease-out",
        boxed
          ? "h-10 border border-rule-strong px-3.5 text-[14px] hover:border-fg active:bg-press"
          : "h-7 px-2.5 text-[12.5px] text-fg-2 hover:text-fg",
        className,
      )}
    >
      {/* two sheets, one behind the other */}
      <svg
        aria-hidden
        viewBox="0 0 14 14"
        className="size-[13px] shrink-0"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
      >
        <path d="M4.5 4.5V1.6h7.9v7.9H9.5" />
        <rect x="1.6" y="4.5" width="7.9" height="7.9" />
      </svg>
      {/* (both words are in the box so its width never changes; one is shown) */}
      <span className="grid" aria-live="polite">
        <span className={cx("col-start-1 row-start-1", state !== "idle" && "invisible")}>{label}</span>
        <span className={cx("col-start-1 row-start-1", state === "idle" && "invisible")} aria-hidden={state === "idle"}>
          {state === "failed" ? "Not copied" : "Copied"}
        </span>
      </span>
    </button>
  );
}

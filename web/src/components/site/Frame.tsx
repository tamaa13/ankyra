// The site's layout system (landing, docs footer): bands of paper and night, one framed container the same width in
// every band, hairlines between bands with a small cross where they meet the frame. The classes (band, frame, cross,
// dots) are in globals.css.
import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { Arrow } from "@/components/ui";
import { cx } from "@/lib/cx";

/** A band of the page: a hairline across the screen at its top, and the frame inside it. */
export function Band({
  ground,
  id,
  label,
  rule = true,
  className,
  frameClassName,
  style,
  children,
}: {
  ground?: "paper" | "night";
  id?: string;
  label?: string;
  /** the hairline at its top, and the crosses at its corners */
  rule?: boolean;
  className?: string;
  frameClassName?: string;
  style?: CSSProperties;
  children?: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-label={label}
      data-ground={ground}
      className={cx("relative", rule && "band", className)}
      style={style}
    >
      <div className={cx("frame", rule && "cross", frameClassName)}>{children}</div>
    </section>
  );
}

/** An empty band: the pause between two parts of the page. */
export function Gap({ ground, className }: { ground?: "paper" | "night"; className?: string }) {
  return (
    <div aria-hidden data-ground={ground} className="band">
      <div className={cx("frame cross h-[clamp(40px,7.6vw,110px)]", className)} />
    </div>
  );
}

/** A section's head: the heading on the left in the display face, a short supporting line on the right. */
export function Head({ title, children, className }: { title: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div
      className={cx(
        "grid items-end gap-x-[clamp(32px,6vw,96px)] gap-y-6 px-[var(--frame-pad)] py-[clamp(56px,7.8vw,112px)] lg:grid-cols-[minmax(0,1fr)_minmax(0,0.86fr)]",
        className,
      )}
    >
      <h2 className="max-w-[17ch] font-display text-[clamp(2.25rem,1.35rem+2.75vw,3.6rem)] font-normal leading-[1.08] tracking-[-0.012em] text-fg">
        {title}
      </h2>
      {children && <p className="max-w-[48ch] text-lede text-fg-2">{children}</p>}
    </div>
  );
}

/** The page's main action: a block of ink with the arrow in its own cell. */
export function Go({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <Link
      href={href}
      className={cx(
        "group inline-flex h-13 items-stretch bg-fg text-[15px] font-medium tracking-[-0.01em] text-bg transition-colors duration-200 ease-out hover:bg-fg/85 active:bg-fg/75",
        className,
      )}
    >
      <span className="flex items-center px-5">{children}</span>
      <span className="flex w-13 items-center justify-center border-l border-bg/20">
        <Arrow className="nudge inline-block size-[11px]" />
      </span>
    </Link>
  );
}

/** The second action beside it: a hairline box. */
export function GoLine({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <Link
      href={href}
      className={cx(
        "inline-flex h-13 items-center border border-rule-strong px-5 text-[15px] font-medium tracking-[-0.01em] text-fg transition-colors duration-200 ease-out hover:border-fg active:bg-press",
        className,
      )}
    >
      {children}
    </Link>
  );
}

/** A link at the end of a card or a paragraph: words and an arrow that moves the way it points. */
export function More({
  href,
  children,
  className,
  out = false,
}: {
  href: string;
  children: ReactNode;
  className?: string;
  out?: boolean;
}) {
  const inner = (
    <>
      <span className="glink">{children}</span>
      <Arrow out={out} className={cx("inline-block size-[10px] shrink-0", !out && "nudge")} />
    </>
  );
  const cls = cx("group inline-flex items-center gap-3 text-[15px] font-medium tracking-[-0.01em] text-fg", className);
  return out ? (
    <a href={href} target="_blank" rel="noreferrer" className={cls}>
      {inner}
    </a>
  ) : (
    <Link href={href} className={cls}>
      {inner}
    </Link>
  );
}

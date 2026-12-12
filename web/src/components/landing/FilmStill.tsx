import { Label } from "@/components/ui";
import { DESKTOP, MOBILE, srcOf, type FilmSet, type PointKey } from "./film";
import type { StoryCopy } from "./HeroStory";

/**
 * Under reduced motion there is no dive and no scrubbing: after the chart comes the film's last frame as a still, the
 * whole object, with its three figures where the film's own camera has them (content/hero-film.json) and the
 * sentence that goes with them. Shown only then (the rm-only rule in globals.css).
 */
export function FilmStill({ c }: { c: StoryCopy }) {
  return (
    <section
      aria-label="The same evening as an object"
      data-ground="night"
      className="rm-only band"
      style={{ ["--night" as string]: "#0f0f0f" }}
    >
      <div className="frame cross px-[var(--frame-pad)] py-[clamp(40px,6vw,88px)]">
        <Label>With protection</Label>
        <p className="mt-4 max-w-[34ch] text-[clamp(1.25rem,0.9rem+1.1vw,1.9rem)] font-medium leading-[1.14] tracking-[-0.03em] text-fg">
          The same long, protected, is liquidated at {c.covered}. The low was {c.low}: {c.gap} above it.
        </p>
        <Still set={DESKTOP} c={c} className="mt-8 max-md:hidden" />
        <Still set={MOBILE} c={c} className="mx-auto mt-6 max-w-[420px] md:hidden" />
      </div>
    </section>
  );
}

function Still({ set, c, className }: { set: FilmSet; c: StoryCopy; className: string }) {
  const last = set.frames - 1;
  const at = (k: PointKey) => {
    const p = set.points[k][last];
    return p ? { left: `${p[0] * 100}%`, top: `${p[1] * 100}%` } : { display: "none" as const };
  };
  return (
    <div className={`relative ${className}`} style={{ aspectRatio: `${set.w} / ${set.h}` }}>
      {/* eslint-disable-next-line @next/next/no-img-element -- one frame of the film, at its own size */}
      <img src={srcOf(set, last)} alt="" loading="lazy" decoding="async" className="absolute inset-0 size-full" />
      <Fig style={at("glassEnd")} value={c.bare} label="Without protection" />
      <Fig style={at("low")} value={c.low} label="The low" />
      <Fig style={at("base")} value={c.covered} label="With protection" below />
    </div>
  );
}

function Fig({
  style,
  value,
  label,
  below = false,
}: {
  style: React.CSSProperties;
  value: string;
  label: string;
  below?: boolean;
}) {
  return (
    <div aria-hidden className="absolute size-0" style={style}>
      <span className="absolute left-0 top-0 size-[5px] -translate-x-1/2 -translate-y-1/2 bg-fg" />
      <div className={`absolute left-3 whitespace-nowrap ${below ? "top-3" : "bottom-3"}`}>
        <span className="tabular block text-[15px] font-medium leading-none text-fg max-md:text-[13px]">{value}</span>
        <span className="label mt-1.5 block text-fg-2 max-md:text-[9.5px]">{label}</span>
      </div>
    </div>
  );
}

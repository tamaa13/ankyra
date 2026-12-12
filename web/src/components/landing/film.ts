// The landing's story in numbers: which frame of the film a scroll position shows, where a frame sits on the stage,
// and where the things the page labels are in each frame. Pure, so it can be tested; the player is HeroStory.tsx.
//
// The story is one pinned screen. It starts as a chart of candles on paper (HeroStory draws it). Scrolling dives
// into that chart onto one candle, the 20:55 one whose wick dips under the liquidation price, while the ground turns
// dark; where the dive ends the film takes over, on the same candle seen from the same place.
//
// The film is rendered by assets/blender/candles.py: the evening of 10 Oct 2025 as machined 15-minute candles. Its
// progress s runs 0..1 (frame = round(s * (frames - 1))):
//   0 .. REST      the opening: the crash candle's wick and the underside of its body fill the frame, then the camera
//                  pulls back to the row as it stands at 20:59, the wick at the glass
//   REST .. 0.60   the fall goes through the glass to the night's low
//   0.60 .. 0.70   the low is held above the steel
//   0.70 .. 1      the rebound, and the whole row
// The numbers in the picture are HTML laid over it at positions exported from the same camera
// (content/hero-film.json, written by candles.py --shot track).

import track from "@/content/hero-film.json";

export type Point = [number, number] | null;
export type PointKey = "glass" | "glassEnd" | "wick" | "low" | "steel" | "base" | "wickL" | "wickR" | "bodyB";
export type FilmSet = {
  key: "d" | "m";
  frames: number;
  open: number;
  w: number;
  h: number;
  points: Record<PointKey, Point[]>;
};

export const DESKTOP: FilmSet = { key: "d", ...(track.desktop as Omit<FilmSet, "key">) };
export const MOBILE: FilmSet = { key: "m", ...(track.mobile as Omit<FilmSet, "key">) };

/** the film progress at which the opening ends: the row at 20:59, the wick at the glass (the same in both sets) */
export const REST = DESKTOP.open / (DESKTOP.frames - 1);

export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const frameAt = (set: FilmSet, s: number) => Math.round(clamp01(s) * (set.frames - 1));
export const srcOf = (set: FilmSet, i: number) => `/hero/film/${set.key}/${String(i).padStart(3, "0")}.webp`;

const smooth = (t: number) => {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
};
export const ease = smooth;

/** the share of the story's scroll the dive into the chart takes, and the share the film's opening takes after it */
export const DIVE = 0.14;
export const OPENING = 0.17;

/**
 * Scroll progress over the story's track (0 at the top, 1 when it lets go) -> how far the dive is (0 the chart at
 * rest .. 1 on the candle) and the film's progress. The film waits on its first frame until the dive is done.
 */
export function storyAt(scroll: number): { dive: number; film: number } {
  const p = clamp01(scroll);
  if (p <= DIVE) return { dive: p / DIVE, film: 0 };
  if (p < DIVE + OPENING) return { dive: 1, film: ((p - DIVE) / OPENING) * REST };
  return { dive: 1, film: REST + ((p - DIVE - OPENING) / (1 - DIVE - OPENING)) * (1 - REST) };
}

/** piecewise, eased between keys [progress, value] */
export function along(keys: readonly (readonly [number, number])[], s: number): number {
  if (s <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i += 1) {
    const [s1, v1] = keys[i];
    const [s0, v0] = keys[i - 1];
    if (s <= s1) return v0 + (v1 - v0) * smooth((s - s0) / (s1 - s0));
  }
  return keys[keys.length - 1][1];
}

/** how far right of centre the picture sits, as a share of the stage's width: nothing while the candle fills the
 *  frame, then room for the captions on the left, and back to the middle as the camera pulls out to the whole object */
const SHIFT = [
  [0.1, 0],
  [REST, 0.24],
  [0.5, 0.09],
  [0.7, 0.05],
  [1, 0],
] as const;
/** the film progress over which a frame goes from covering the whole stage (the close-up it opens on must have no
 *  edge inside the screen) to its usual place */
const COVER = [0.05, 0.23] as const;

/** where the last frame sits when it is shown as a still (reduced motion): see FilmStill.tsx */
export type Placement = { x: number; y: number; scale: number };

/**
 * Where a frame is drawn on a stage of W x H CSS pixels at film progress s.
 *   at the start: it covers the stage, centred (the opening is a close-up with no ground around it).
 *   after that, wide (desktop set): the frame fills the stage's height, but never so large that the whole object
 *     (0.70 of the frame's width at most) would not fit across; centred, moved right by SHIFT.
 *   after that, tall (phone set): the frame fills the stage's width and sits low, leaving the top for the words.
 */
export function place(set: FilmSet, W: number, H: number, s: number): Placement {
  const cover = Math.max(W / set.w, H / set.h);
  const a: Placement = { x: (W - set.w * cover) / 2, y: (H - set.h * cover) / 2, scale: cover };
  let b: Placement;
  if (set.key === "m") {
    const scale = Math.min(W / set.w, (H * 0.74) / set.h);
    b = { x: (W - set.w * scale) / 2, y: H - set.h * scale - H * 0.02, scale };
  } else {
    const fit = Math.min(H / set.h, W / (0.7 * set.w));
    b = { x: (W - set.w * fit) / 2 + along(SHIFT, s) * W, y: (H - set.h * fit) / 2, scale: fit };
  }
  const e = smooth((s - COVER[0]) / (COVER[1] - COVER[0]));
  // (the scale goes by ratio, as the camera's own pull-back does; the middle of the frame moves evenly)
  const scale = Math.exp(Math.log(a.scale) + (Math.log(b.scale) - Math.log(a.scale)) * e);
  const cx = a.x + (set.w * a.scale) / 2 + (b.x + (set.w * b.scale) / 2 - a.x - (set.w * a.scale) / 2) * e;
  const cy = a.y + (set.h * a.scale) / 2 + (b.y + (set.h * b.scale) / 2 - a.y - (set.h * a.scale) / 2) * e;
  return { x: cx - (set.w * scale) / 2, y: cy - (set.h * scale) / 2, scale };
}

/** a tracked point of frame i, in stage pixels (null when the thing is not in the film yet) */
export function pointAt(set: FilmSet, key: PointKey, i: number, p: Placement): { x: number; y: number } | null {
  const q = set.points[key][Math.min(set.frames - 1, Math.max(0, i))];
  return q ? { x: p.x + q[0] * set.w * p.scale, y: p.y + q[1] * set.h * p.scale } : null;
}

/**
 * Where the dive has to end on a stage of W x H: the crash candle as the film's first frame shows it. The middle of
 * its wick (x), the lower front edge of its body (y), and how wide the wick is, all in stage pixels.
 */
export function landing(set: FilmSet, W: number, H: number): { x: number; y: number; wick: number } {
  const p = place(set, W, H, 0);
  const l = pointAt(set, "wickL", 0, p)!;
  const r = pointAt(set, "wickR", 0, p)!;
  const b = pointAt(set, "bodyB", 0, p)!;
  return { x: (l.x + r.x) / 2, y: b.y, wick: r.x - l.x };
}

/** 0..1: fully shown between `from` and `to`, fading over `fade` on each side */
export const windowed = (s: number, from: number, to: number, fade = 0.035) =>
  clamp01((s - from) / fade) * clamp01((to - s) / fade);

/**
 * The order frames are fetched in: the opening first and whole (it is what the dive lands on and what plays next),
 * then every 4th frame of the rest so all of it can be scrubbed coarsely, the last, then what is left in film order.
 */
export function loadOrder(set: FilmSet): number[] {
  const last = set.frames - 1;
  const out: number[] = [];
  const seen = new Set<number>();
  const add = (i: number) => {
    if (i >= 0 && i <= last && !seen.has(i)) {
      seen.add(i);
      out.push(i);
    }
  };
  add(0);
  for (let i = 0; i <= set.open; i += 2) add(i);
  for (let i = set.open; i <= last; i += 4) add(i);
  add(last);
  for (let i = 0; i <= last; i += 1) add(i);
  return out;
}

/** the loaded frame nearest to i (so a frame not fetched yet shows its neighbour, never a blank) */
export function nearest(loaded: readonly unknown[], i: number): number | null {
  for (let d = 0; d < loaded.length; d += 1) {
    if (loaded[i - d]) return i - d;
    if (loaded[i + d]) return i + d;
  }
  return null;
}

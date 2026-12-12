"use client";
// The landing's first screen and its film, as one pinned stage.
//
//   the chart   SOL on the evening of 10 Oct 2025 in five-minute candles, each drawn as a small machined candle (a
//               body and its wick pins, as in the film). Every load of the page opens on it in stages (a grid, one
//               candle, five, close on that candle, out to a field of them, the field settling into the chart);
//               then the words come in. Left alone, the evening plays on, a candle every 1.3 s, through the crash
//               to 22:30, and starts over.
//   the dive    scrolling goes into the chart, onto the 20:55 candle, the one whose wick dips under the liquidation
//               price, while the ground turns dark. It ends on the underside of that candle's body and its wick.
//   the film    there the film takes over: its first frame is the same candle from the same place (the rendered
//               one; assets/blender/candles.py). The camera pulls back to the row and the evening plays, scrubbed
//               by scroll, with its captions on the left and its figures laid on the object.
//
// The chart is drawn on a 2D canvas (32 candles: gradients are enough to read as turned metal at this size, and at
// the end of the dive the rendered frame replaces it). The film is a frame sequence on a second canvas. Reduced
// motion: the finished chart, still; no dive and no pinned track (the film's last frame follows as a still, see
// FilmStill.tsx).

import { useEffect, useRef, type ReactNode } from "react";
import { Label } from "@/components/ui";
import {
  DESKTOP,
  DIVE,
  MOBILE,
  clamp01,
  ease,
  landing,
  place,
  pointAt,
  storyAt,
  windowed,
  type FilmSet,
  type Placement,
} from "./film";
import { FrameStore } from "./frames";

/** the film's ground: exactly what its frames are flattened on */
const NIGHT = [15, 15, 15] as const;

export type StoryCopy = {
  entry: string;
  bare: string;
  covered: string;
  low: string;
  gap: string;
  wickLow: string;
  wickClose: string;
  liquidatedAt: string;
  lowAt: string;
  contracts: number;
  strike: string;
  cost: string;
};
export type StoryData = {
  /** five-minute candles: [start ms, open, high, low, close] */
  candles: [number, number, number, number, number][];
  /** the candle the dive lands on, and the one that holds the night's low */
  crash: number;
  lowIndex: number;
  /** the two liquidation prices of the long the story is about */
  bare: number;
  covered: number;
};

type MarkKey = "glass" | "glassEnd" | "wick" | "low" | "base";

/** when each of the film's captions is on, in film progress */
const BEATS: [number, number][] = [
  [-1, 0.1],
  [0.135, 0.355],
  [0.4, 0.58],
  [0.625, 0.84],
  [0.886, 2],
];
const TICK_MS = 1300;
/** how long the opening on a first visit takes, and how long before its end the words start to come in */
const LOADER_MS = 3100;
const WORDS_LEAD_MS = 250;

// A candle's metal, across its width: [stop, colour]. Aluminium for a candle that closed up, graphite for one that
// closed down, polished steel for the wick pins. The graphite and the steel are the tones of the film's first frame
// (the crash candle's body and wick, sampled from the render), so the candle the dive ends on is the one the film
// begins with: the steel is dark, as it mirrors a dark room, with one broad reflection right of its middle.
const ALU: [number, string][] = [
  [0, "#a7a7a3"],
  [0.12, "#cfcfcb"],
  [0.5, "#e8e8e5"],
  [0.88, "#d0d0cc"],
  [1, "#9c9c98"],
];
const GRAPHITE: [number, string][] = [
  [0, "#1e2022"],
  [0.5, "#27292b"],
  [1, "#343637"],
];
const STEEL: [number, string][] = [
  [0, "#3f3f3f"],
  [0.03, "#141316"],
  [0.46, "#1b1a1d"],
  [0.5, "#67696b"],
  [0.535, "#c8cacb"],
  [0.68, "#c9c9c9"],
  [0.735, "#18181a"],
  [1, "#191c1b"],
];

export function HeroStory({ data, c, words }: { data: StoryData; c: StoryCopy; words: ReactNode }) {
  const track = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const chart = useRef<HTMLCanvasElement>(null);
  const film = useRef<HTMLCanvasElement>(null);
  const wordsBox = useRef<HTMLDivElement>(null);
  const notes = useRef<HTMLDivElement>(null);
  const lineBare = useRef<HTMLDivElement>(null);
  const lineCovered = useRef<HTMLDivElement>(null);
  const noteCrash = useRef<HTMLDivElement>(null);
  const noteLow = useRef<HTMLDivElement>(null);
  const filmUi = useRef<HTMLDivElement>(null);
  const beats = useRef<(HTMLDivElement | null)[]>([]);
  const marks = useRef<Partial<Record<MarkKey, HTMLDivElement | null>>>({});
  const gap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = { track: track.current!, stage: stage.current!, chart: chart.current!, film: film.current! };
    const cx = el.chart.getContext("2d");
    const fx = el.film.getContext("2d");
    if (!cx || !fx) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const narrow = window.matchMedia("(max-width: 767px)");
    const root = document.documentElement;
    const cs = data.candles;
    const n = cs.length;
    // the chart opens on the candle the story is about: it is the first one to appear, and the last one on the chart
    // before the evening starts playing (everything up to 20:55 is there; the fall comes by itself)
    const FIRST = data.crash + 1;
    const SEED = data.crash;

    let W = 0;
    let H = 0;
    let dpr = 1;
    let set: FilmSet = narrow.matches ? MOBILE : DESKTOP;
    let paper: [number, number, number] = [246, 245, 241];
    let ink = "23, 23, 26";
    let alive = true;
    let raf = 0;

    // ── the chart at rest ────────────────────────────────────────────────────────────────────────────────────────
    let slot = 1;
    let bw = 1; // body width
    let pw = 1; // pin width
    let top = 0;
    let bottom = 1;
    const hi = Math.max(...cs.map((k) => k[2])) + 2.5;
    const lo = data.covered - 3.5;
    const X = (i: number) => (i + 0.5) * slot;
    const Y = (p: number) => top + ((hi - p) / (hi - lo)) * (bottom - top);

    // ── what is playing ──────────────────────────────────────────────────────────────────────────────────────────
    const runLoader = !reduce && root.dataset.loader === "run";
    // (t0: when this began. The opening is timed from it; hurrying the opening moves it back.)
    let t0 = performance.now();
    let hurry = false;
    let lastTick = 0;
    const opening = () => runLoader && performance.now() - t0 < LOADER_MS;
    /** when each candle came onto the chart (ms; -1: not yet) */
    const born: number[] = cs.map((_, i) => (reduce || (!runLoader && i < FIRST) ? 0 : -1));
    let shownTo = reduce ? n : runLoader ? 0 : FIRST; // candles on the chart
    let fadeFrom = -1; // when the evening started over: the candles past FIRST fade out from this time
    let nextTick = 0;
    let scrollShown = 0; // the story's scroll, eased
    let filmOn = false;

    const colours = () => {
      // (from the section, whose ground is the paper of this theme: the stage's own colour is what this file sets)
      const g = getComputedStyle(el.stage.closest("section") ?? el.stage);
      const m = g.backgroundColor.match(/[\d.]+/g);
      if (m && m.length >= 3) paper = [+m[0], +m[1], +m[2]];
      const f = g.color.match(/[\d.]+/g);
      if (f && f.length >= 3) ink = `${f[0]}, ${f[1]}, ${f[2]}`;
    };

    const size = () => {
      const r = el.stage.getBoundingClientRect();
      W = r.width;
      H = r.height;
      dpr = Math.min(2, window.devicePixelRatio || 1);
      for (const cv of [el.chart, el.film]) {
        cv.width = Math.max(1, Math.round(W * dpr));
        cv.height = Math.max(1, Math.round(H * dpr));
      }
      slot = W / n;
      bw = slot * 0.62;
      pw = Math.max(1.5, bw * 0.3);
      rowH = slot * 1.75;
      // (the chart takes the stage under the words: on a wide screen they lie over the stage's top, so the chart
      //  starts under them; on a narrow one they come before the stage, which the chart then has to itself)
      const wb = wordsBox.current;
      const over = !!wb && getComputedStyle(wb).position === "absolute";
      top = over && wb ? Math.min(H * 0.7, Math.max(H * 0.45, wb.offsetTop + wb.offsetHeight + 28)) : H * 0.16;
      bottom = H * 0.9;
      colours();
      const seed = real(SEED);
      cy0 = (seed[0] + seed[1]) / 2;
      reach = Math.max(2, Math.round((H * 0.26) / rowH));
      density = slot < 20 ? 0.22 : 0.36;
      if (opening()) buildSprites();
      else sprite = null;
      // the notes that are written on the chart sit where the chart has their prices. (On a short band the first
      // candles stand just above the unprotected line, so its note goes under the line instead of over it.)
      if (lineBare.current) {
        lineBare.current.style.top = `${Y(data.bare)}px`;
        // (Tailwind's translate utilities set the CSS translate property: this replaces it, it does not add to it)
        lineBare.current.style.translate = bottom - top < 300 ? "0 9px" : "";
      }
      if (lineCovered.current) lineCovered.current.style.top = `${Y(data.covered)}px`;
      const put = (node: HTMLDivElement | null, i: number, p: number) => {
        if (!node) return;
        node.style.left = `${X(i)}px`;
        node.style.top = `${Y(p)}px`;
        // (near the right edge a note reads leftward)
        node.dataset.flip = X(i) > W - 190 ? "1" : "0";
      };
      put(noteCrash.current, data.crash, cs[data.crash][3]);
      put(noteLow.current, data.lowIndex, cs[data.lowIndex][3]);
      // (the wick's note reads leftward, into the empty ground under the line: later candles come in on its right)
      if (noteCrash.current) noteCrash.current.dataset.flip = "1";
      drawn = "";
    };

    const scrolled = () => {
      const r = el.track.getBoundingClientRect();
      const span = r.height - window.innerHeight;
      return span > 1 ? clamp01(-r.top / span) : 0;
    };

    // ── drawing a candle ─────────────────────────────────────────────────────────────────────────────────────────
    type Ctx2 = CanvasRenderingContext2D;
    const metal = (c: Ctx2, x0: number, x1: number, stops: [number, string][]) => {
      const g = c.createLinearGradient(x0, 0, x1, 0);
      for (const [o, col] of stops) g.addColorStop(o, col);
      return g;
    };
    /**
     * A candle, given where its parts are on the canvas: its middle x, its body's width, the body's top and bottom,
     * the high and the low its pins reach, and the pins' width.
     */
    const shape = (
      c: Ctx2,
      x: number,
      w: number,
      b0: number,
      b1: number,
      h0: number,
      l1: number,
      p: number,
      up: boolean,
      alpha: number,
      edge: number,
    ) => {
      c.globalAlpha = alpha;
      const fine = w >= 5;
      // the wick pins, behind the body
      c.fillStyle = fine ? metal(c, x - p / 2, x + p / 2, STEEL) : "#4a4a4d";
      if (b0 - h0 > 0.5) c.fillRect(x - p / 2, h0, p, b0 - h0 + 1);
      if (l1 - b1 > 0.5) c.fillRect(x - p / 2, b1 - 1, p, l1 - b1 + 1);
      // the body
      c.fillStyle = fine ? metal(c, x - w / 2, x + w / 2, up ? ALU : GRAPHITE) : up ? "#d6d6d2" : "#2f2f32";
      c.fillRect(x - w / 2, b0, w, b1 - b0);
      if (fine) {
        if (w > 120) {
          // close up, the face is brushed: fine streaks down it (the same ones every frame; they come in with size)
          c.globalAlpha = alpha * (up ? 0.05 : 0.06) * clamp01((w - 120) / 200);
          c.fillStyle = up ? "#000" : "#fff";
          for (let k = 0; k < 110; k += 1) {
            const r = Math.sin(k * 127.1 + 3.7) * 43758.5453;
            c.fillRect(x - w / 2 + (r - Math.floor(r)) * w, b0, 1 + (k % 3), b1 - b0);
          }
          c.globalAlpha = alpha;
        }
        // its bevels: a band along the top and one along the bottom, catching the light (as in the film's frames,
        // where the graphite's lower edge is a shade lighter than its face)
        const bev = Math.max(1, Math.min(w * 0.02, (b1 - b0) * 0.3));
        c.fillStyle = up ? "rgba(255,255,255,0.55)" : "rgba(255,255,255,0.08)";
        c.fillRect(x - w / 2, b0, w, bev);
        c.fillStyle = up ? "rgba(0,0,0,0.18)" : "rgba(255,255,255,0.05)";
        c.fillRect(x - w / 2, b1 - bev, w, bev);
        // a turned collar where a pin leaves the body
        const col = Math.max(1, w * 0.024);
        c.fillStyle = "#17191a";
        if (l1 - b1 > 0.5) c.fillRect(x - p * 0.57, b1, p * 1.14, col);
        if (b0 - h0 > 0.5) c.fillRect(x - p * 0.57, b0 - col, p * 1.14, col);
      }
      // an edge, so aluminium reads on paper and graphite on a dark ground
      if (edge > 0.01) {
        c.globalAlpha = alpha * edge;
        c.strokeStyle = `rgba(${ink}, ${up ? 0.34 : 0.3})`;
        c.lineWidth = 1;
        c.strokeRect(x - w / 2 + 0.5, b0 + 0.5, w - 1, b1 - b0 - 1);
      }
      c.globalAlpha = 1;
    };
    /** where candle i's parts are in the chart at rest: the body's top and bottom, its high, its low (world y) */
    const real = (i: number): [number, number, number, number] => {
      const k = cs[i];
      let yb0 = Y(Math.max(k[1], k[4]));
      let yb1 = Y(Math.min(k[1], k[4]));
      // (a candle that closed about where it opened is still a plate you can see: a dollar thick, as in the film)
      const least = Y(0) - Y(1);
      if (yb1 - yb0 < least) {
        const mid = (yb0 + yb1) / 2;
        yb0 = mid - least / 2;
        yb1 = mid + least / 2;
      }
      return [yb0, yb1, Y(k[2]), Y(k[3])];
    };
    /** a candle through the camera: zoom z about the world point (wx, wy), which lands on the screen at (sx, sy) */
    const candle = (
      i: number,
      z: number,
      wx: number,
      wy: number,
      sx: number,
      sy: number,
      alpha: number,
      lift: number,
      edge: number,
    ) => {
      const x = (X(i) - wx) * z + sx;
      const w = bw * z;
      if (x + w < -8 || x - w > W + 8) return;
      const [yb0, yb1, yh, yl] = real(i);
      const ty = (y: number) => (y - wy) * z + sy + lift;
      if (Math.min(ty(yh), ty(yb0)) > H + 8 || Math.max(ty(yl), ty(yb1)) < -8) return;
      shape(cx, x, w, ty(yb0), ty(yb1), ty(yh), ty(yl), Math.max(1, pw * z), cs[i][4] >= cs[i][1], alpha, edge);
    };

    // ── the opening, on every load of the page ───────────────────────────────────────────────────────────────────
    // Staged like a loading screen that turns out to be the page:
    //   a grid of cells on the paper; one cell darkens and a candle stands in it; then a plus of five;
    //   the view goes right into that candle (brushed graphite, its steel pin, the bevel), and out again through the
    //   scales: one candle, a few, a field of them scattered over the grid;
    //   the field settles into the evening's chart: each column's own candle comes from wherever it was to its place
    //   and takes its real size, the others leave; and the words come in.
    // The field's candles are all one size (a unit); only the settling gives them the evening's prices.
    // (ms. The settling begins while the view is still easing out, so the one runs into the other.)
    const T = { one: 250, plus: 620, push: [900, 1280], pull: [1480, 2450], settle: [2330, LOADER_MS - 20] } as const;
    // (how much of the field holds a candle: less where the cells are small, as on a phone, or it turns to texture)
    let density = 0.36;
    let rowH = 1;
    let cy0 = 0; // the middle of the field's middle row (world y): where the seed candle's own body is
    let reach = 3; // how many rows from the middle a column's own candle may wait
    const hash = (a: number, b: number) => {
      const r = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
      return r - Math.floor(r);
    };
    /** a unit candle's parts around its cell's middle y */
    const unit = (cy: number): [number, number, number, number] => [
      cy - bw * 0.62,
      cy + bw * 0.62,
      cy - bw * 0.96,
      cy + bw * 1.12,
    ];
    /** the row in which a column's own candle waits before it settles (the seed and the one before it: the middle) */
    const rowOf = (c: number) => (c >= SEED - 1 ? 0 : Math.round((hash(c * 7.31, 3.7) * 2 - 1) * reach));
    const inPlus = (c: number, r: number) => Math.abs(c - SEED) + Math.abs(r) === 1;
    /** is there a candle in this cell of the field (apart from the columns' own, which are placed by rowOf) */
    const filled = (c: number, r: number) => inPlus(c, r) || hash(c, r) < density;
    /** which metal a candle of the field has: graphite around the seed (the five read as one dark figure), a fixed
     *  scatter elsewhere */
    const cellUp = (c: number, r: number) => !inPlus(c, r) && hash(c + 0.5, r - 0.5) > 0.56;
    let sprite: {
      up: HTMLCanvasElement;
      down: HTMLCanvasElement;
      pad: number;
      w: number;
      h: number;
      top: number;
    } | null = null;
    const buildSprites = () => {
      // (the unit candle drawn once per metal, at twice the screen's density: the field is then a few hundred images)
      const pad = 2;
      const [b0, b1, h0, l1] = unit(0);
      const w = bw + pad * 2;
      const h = l1 - h0 + pad * 2;
      const k = dpr * 2;
      const make = (up: boolean) => {
        const cv = document.createElement("canvas");
        cv.width = Math.max(1, Math.ceil(w * k));
        cv.height = Math.max(1, Math.ceil(h * k));
        const c = cv.getContext("2d");
        if (c) {
          c.setTransform(k, 0, 0, k, 0, 0);
          shape(c, w / 2, bw, b0 - h0 + pad, b1 - h0 + pad, pad, l1 - h0 + pad, pw, up, 1, 1);
        }
        return cv;
      };
      sprite = { up: make(true), down: make(false), pad, w, h, top: h0 };
    };
    /** the opening at `e` ms: returns false once it is over */
    const drawLoader = (e: number): boolean => {
      if (e >= LOADER_MS) return false;
      // three scales: the grid's cells large on the screen (about nine across; on a phone, six), the one candle
      // closer than the screen is wide (on a tall phone, closer still: its body fills the width), and the chart
      const zA = Math.max(W / 9.5, 64) / slot;
      const zM = Math.max((0.6 * W) / bw, (0.62 * H) / (1.24 * bw));
      const F = { x: X(SEED), y: cy0 + bw * 0.62 }; // where the seed's lower pin leaves its body
      const sA = { x: W / 2, y: H / 2 + bw * 0.62 * zA };
      const sM = { x: W / 2, y: H * 0.56 };
      let z = zA;
      let sx = sA.x;
      let sy = sA.y;
      if (e >= T.push[0] && e < T.pull[0]) {
        const t = ease((e - T.push[0]) / (T.push[1] - T.push[0]));
        z = Math.exp(Math.log(zA) + (Math.log(zM) - Math.log(zA)) * t);
        sx = sA.x + (sM.x - sA.x) * t;
        sy = sA.y + (sM.y - sA.y) * t;
      } else if (e >= T.pull[0]) {
        const t = ease((e - T.pull[0]) / (T.pull[1] - T.pull[0]));
        z = Math.exp(Math.log(zM) * (1 - t));
        sx = sM.x + (F.x - sM.x) * t;
        sy = sM.y + (F.y - sM.y) * t;
      }
      const leaving = ease((e - T.settle[0]) / ((T.settle[1] - T.settle[0]) * 0.62));
      const tx = (x: number) => (x - F.x) * z + sx;
      const ty = (y: number) => (y - F.y) * z + sy;
      // the cells in view
      const c0 = Math.floor((F.x - sx / z) / slot) - 1;
      const c1 = Math.ceil((F.x + (W - sx) / z) / slot) + 1;
      const r0 = Math.floor((F.y - sy / z - cy0) / rowH) - 1;
      const r1 = Math.ceil((F.y + (H - sy) / z - cy0) / rowH) + 1;
      // the grid: plainer while its cells are large, fainter once they are many
      // (and nearly gone where they are a few pixels across)
      const grid =
        clamp01(e / 220) *
        (1 - leaving) *
        (0.1 + 0.1 * clamp01(Math.log(z) / Math.log(zA))) *
        Math.min(1, Math.max(0.35, (slot * z) / 40));
      if (grid > 0.004) {
        cx.globalAlpha = grid;
        cx.fillStyle = `rgb(${ink})`;
        for (let c = c0; c <= c1 + 1; c += 1) cx.fillRect(Math.round(tx(c * slot)), 0, 1, H);
        for (let r = r0; r <= r1 + 1; r += 1) cx.fillRect(0, Math.round(ty(cy0 + (r - 0.5) * rowH)), W, 1);
        cx.globalAlpha = 1;
      }
      // the cells that darken before a candle stands in them: the middle one, then the four around it
      const tint = 1 - clamp01((e - T.push[0]) / 260);
      if (tint > 0.01) {
        cx.fillStyle = `rgb(${ink})`;
        for (const [dc, dr, at] of [
          [0, 0, T.one - 150],
          [-1, 0, T.plus - 130],
          [1, 0, T.plus - 130],
          [0, -1, T.plus - 130],
          [0, 1, T.plus - 130],
        ] as const) {
          const a = clamp01((e - at) / 160) * tint * (dc === 0 && dr === 0 ? 0.09 : 0.055);
          if (a <= 0.002) continue;
          cx.globalAlpha = a;
          const x0 = Math.round(tx((SEED + dc) * slot)) + 1;
          const y0 = Math.round(ty(cy0 + (dr - 0.5) * rowH)) + 1;
          cx.fillRect(
            x0,
            y0,
            Math.round(tx((SEED + dc + 1) * slot)) - x0,
            Math.round(ty(cy0 + (dr + 0.5) * rowH)) - y0,
          );
        }
        cx.globalAlpha = 1;
      }
      const p = Math.max(1, pw * z);
      const bornAt = (c: number, r: number) => {
        const dc = c - SEED;
        if (dc === 0 && r === 0) return T.one;
        if (inPlus(c, r)) return T.plus;
        return Math.min(T.settle[0] - 180, T.pull[0] + 90 + Math.hypot(dc, r * 1.5) * 30);
      };
      // the field: candles that are not part of the chart to come. They leave as it settles.
      const out = 1 - leaving;
      if (out > 0.01) {
        for (let r = r0; r <= r1; r += 1) {
          for (let c = c0; c <= c1; c += 1) {
            if (c >= 0 && c < FIRST && rowOf(c) === r) continue; // (a column's own candle: below)
            if (!filled(c, r)) continue;
            const a = clamp01((e - bornAt(c, r)) / 180) * out;
            if (a <= 0.01) continue;
            const up = cellUp(c, r);
            const cy = cy0 + r * rowH;
            const x = tx((c + 0.5) * slot);
            const drift = (r < 0 ? -1 : 1) * 16 * leaving * z;
            // (drawn as shapes while they are large, as images of one once they are many and small)
            if (z > 1.6 || !sprite) {
              const [u0, u1, uh, ul] = unit(cy);
              shape(cx, x, bw * z, ty(u0) + drift, ty(u1) + drift, ty(uh) + drift, ty(ul) + drift, p, up, a, 1);
            } else {
              cx.globalAlpha = a;
              cx.drawImage(
                up ? sprite.up : sprite.down,
                x - (sprite.w / 2) * z,
                ty(cy + sprite.top) - sprite.pad * z + drift,
                sprite.w * z,
                sprite.h * z,
              );
            }
          }
        }
        cx.globalAlpha = 1;
      }
      // each column's own candle: from the cell it waited in to its place in the evening, and to its real size
      // (the ones nearest the seed first)
      for (let c = Math.max(0, c0); c < FIRST && c <= c1; c += 1) {
        const r = rowOf(c);
        const a = clamp01((e - bornAt(c, r)) / 180);
        if (a <= 0.01) continue;
        const go = ease((e - T.settle[0] - (SEED - c) * 13) / (T.settle[1] - T.settle[0] - SEED * 13));
        const [u0, u1, uh, ul] = unit(cy0 + r * rowH);
        const [q0, q1, qh, ql] = real(c);
        const m = (from: number, to: number) => ty(from + (to - from) * go);
        shape(
          cx,
          tx((c + 0.5) * slot),
          bw * z,
          m(u0, q0),
          m(u1, q1),
          m(uh, qh),
          m(ul, ql),
          p,
          cs[c][4] >= cs[c][1],
          a,
          1,
        );
      }
      return true;
    };

    /** the chart for this moment: the loader's pull-back, the evening as far as it has played, and the dive */
    const drawChart = (now: number, dive: number) => {
      cx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cx.clearRect(0, 0, W, H);
      // the camera
      let z = 1;
      let wx = 0;
      let wy = 0;
      let sx = 0;
      let sy = 0;
      // (the opening draws itself, until it is over and the chart is simply there)
      if (dive <= 0 && runLoader && drawLoader(now - t0)) return 0;
      if (dive > 0) {
        const L = landing(set, W, H);
        const k = cs[data.crash];
        wx = X(data.crash);
        wy = Y(Math.min(k[1], k[4]));
        const e = ease(dive);
        z = Math.exp(Math.log(L.wick / pw) * e);
        sx = wx + (L.x - wx) * e;
        sy = wy + (L.y - wy) * e;
      }
      const ty = (y: number) => (y - wy) * z + sy;
      // the two liquidation prices, as lines across the chart (they belong to the chart: they leave with it)
      const lines = (1 - clamp01(dive / 0.3)) * (runLoader ? clamp01((now - t0 - LOADER_MS) / 500) : 1);
      if (lines > 0.01) {
        cx.globalAlpha = lines * 0.7;
        cx.strokeStyle = `rgb(${ink})`;
        cx.lineWidth = 1;
        cx.setLineDash([5, 5]);
        cx.beginPath();
        cx.moveTo(0, Math.round(ty(Y(data.bare))) + 0.5);
        cx.lineTo(W, Math.round(ty(Y(data.bare))) + 0.5);
        cx.stroke();
        cx.setLineDash([]);
        cx.globalAlpha = lines;
        cx.lineWidth = 1.5;
        cx.beginPath();
        cx.moveTo(0, Math.round(ty(Y(data.covered))) + 0.25);
        cx.lineTo(W, Math.round(ty(Y(data.covered))) + 0.25);
        cx.stroke();
        cx.globalAlpha = 1;
      }
      // the candles
      const edge = 1 - clamp01((dive - 0.5) / 0.3);
      const fading = fadeFrom >= 0 ? clamp01((now - fadeFrom) / 600) : 0;
      for (let i = 0; i < n; i += 1) {
        if (born[i] < 0) continue;
        const age = clamp01((now - born[i]) / 460);
        const e = 1 - (1 - age) ** 3;
        let a = e;
        if (fadeFrom >= 0 && i >= FIRST) a *= 1 - fading;
        if (a <= 0.01) continue;
        candle(i, z, wx, wy, sx, sy, a, -(1 - e) * 26 * Math.min(z, 3), edge);
      }
      return 1;
    };

    // ── the evening playing by itself ────────────────────────────────────────────────────────────────────────────
    const play = (now: number, dive: number) => {
      if (reduce) return false;
      if (runLoader && now - t0 < LOADER_MS) {
        // (the opening has the chart's first candles in hand until it is over)
        shownTo = FIRST;
        nextTick = t0 + LOADER_MS + 900;
        return true;
      }
      // (they are there when it ends: they settled into place, they do not arrive a second time)
      for (let i = 0; i < FIRST; i += 1) if (born[i] < 0) born[i] = now - 1000;
      if (dive > 0.02) {
        // going in: the candle the dive lands on is there, whether or not the evening had reached it
        fadeFrom = -1;
        for (let i = 0; i <= Math.max(data.crash, shownTo - 1); i += 1) if (born[i] < 0) born[i] = now - 1000;
        shownTo = Math.max(shownTo, data.crash + 1);
        nextTick = now + 1500;
        return false;
      }
      if (document.hidden) return false;
      if (!nextTick) nextTick = now + 900;
      if (fadeFrom >= 0) {
        // the evening is over: what played fades, and it starts again
        if (now - fadeFrom > 650) {
          for (let i = FIRST; i < n; i += 1) born[i] = -1;
          fadeFrom = -1;
          shownTo = FIRST;
          nextTick = now + TICK_MS;
        }
        return true;
      }
      if (now >= nextTick) {
        if (shownTo < n) {
          born[shownTo] = now;
          shownTo += 1;
          nextTick = now + (shownTo === n ? 5200 : TICK_MS);
        } else fadeFrom = now;
      }
      return true;
    };

    // ── the film ─────────────────────────────────────────────────────────────────────────────────────────────────
    // (frames.ts: the frames around the film's place are kept decoded; the film only moves through decoded frames)
    const windowFor = (f: FilmSet) => (f.key === "m" ? { ahead: 14, behind: 6 } : { ahead: 22, behind: 10 });
    let store = new FrameStore(set, windowFor(set), () => kick());
    /** the frame on screen, fractional: it follows the scroll's frame, a part of the way each tick */
    let cur = 0;
    let dir: 1 | -1 = 1;
    /** what the film canvas holds (frame, blend and place), so nothing is drawn twice */
    let drawn = "";
    /** what the film still has to do: frames between where it is and where scroll wants it */
    let owed = 0;
    // for measuring how it plays (read by the smoothness script): film frames painted, ticks the film had to wait
    // for a frame to be decoded while on screen, and ticks it was on screen with nothing painted (must stay 0)
    // (and when the first-visit opening began and ended, so its frames can be timed apart from the page's loading)
    const stats = { painted: 0, waited: 0, blank: 0, openingAt: 0, openingEnd: 0 };
    (window as unknown as { __ankyraStory?: typeof stats }).__ankyraStory = stats;
    /** write a style only when it changes (the film lays a dozen things out every frame) */
    const memo = new WeakMap<HTMLElement, Record<string, string>>();
    const css = (node: HTMLElement, prop: "opacity" | "visibility" | "transform" | "height", value: string) => {
      let m = memo.get(node);
      if (!m) memo.set(node, (m = {}));
      if (m[prop] === value) return;
      m[prop] = value;
      node.style[prop] = value;
    };
    /** a tracked point at a fractional frame: between the two frames it lies between */
    const pointBetween = (key: Parameters<typeof pointAt>[1], f: number, p: Placement) => {
      const i = Math.floor(f);
      const a = pointAt(set, key, i, p);
      const b = pointAt(set, key, Math.min(set.frames - 1, i + 1), p);
      if (!a || !b) return f - i < 0.5 ? a : b;
      const t = f - i;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    };

    const lay = (s: number, f: number, p: Placement, on: boolean) => {
      const show = on ? BEATS.map(([from, to]) => windowed(s, from, to)) : BEATS.map(() => 0);
      beats.current.forEach((b, k) => {
        if (!b) return;
        css(b, "opacity", show[k].toFixed(2));
        css(b, "visibility", show[k] < 0.01 ? "hidden" : "visible");
        css(b, "transform", `translate3d(0, ${((1 - show[k]) * 12).toFixed(1)}px, 0)`);
      });
      // the blade's figure sits beside the candles while the camera is close, and at the blade's far end once it has
      // pulled back (so it is never on a candle); the low and the steel are labelled once the low is in place
      const want: Record<MarkKey, number> = on
        ? {
            glass: windowed(s, 0.16, 0.345, 0.02),
            glassEnd: windowed(s, 0.385, 2, 0.03),
            wick: windowed(s, 0.16, 0.36, 0.02),
            low: windowed(s, 0.62, 2, 0.02),
            base: windowed(s, 0.62, 2, 0.02),
          }
        : { glass: 0, glassEnd: 0, wick: 0, low: 0, base: 0 };
      const at: Partial<Record<MarkKey, { x: number; y: number }>> = {};
      (Object.keys(want) as MarkKey[]).forEach((k) => {
        const m = marks.current[k];
        if (!m) return;
        const q = want[k] > 0 ? pointBetween(k, f, p) : null;
        const inside = !!q && q.x > 8 && q.x < W - 8 && q.y > 56 && q.y < H - 10;
        const o = inside ? want[k] : 0;
        css(m, "opacity", o.toFixed(2));
        css(m, "visibility", o < 0.01 ? "hidden" : "visible");
        if (q && inside) {
          at[k] = q;
          css(m, "transform", `translate3d(${q.x.toFixed(1)}px, ${q.y.toFixed(1)}px, 0)`);
          const flip = (k === "glassEnd" ? W - q.x < 270 : k === "low" ? W - q.x < 130 : q.x > W * 0.62) ? "1" : "0";
          if (m.dataset.flip !== flip) m.dataset.flip = flip;
        }
      });
      const g = gap.current;
      if (g) {
        const a = at.low;
        const b = a ? pointBetween("steel", f, p) : null;
        const o = a && b && b.y - a.y > 26 && b.y < H - 8 ? want.low : 0;
        css(g, "opacity", o.toFixed(2));
        css(g, "visibility", o < 0.01 ? "hidden" : "visible");
        if (a && b && o > 0) {
          css(g, "transform", `translate3d(${(a.x - 16).toFixed(1)}px, ${a.y.toFixed(1)}px, 0)`);
          css(g, "height", `${(b.y - a.y).toFixed(1)}px`);
        }
      }
    };

    /**
     * The film for this tick. `s` is where scroll wants it. The frame on screen goes toward that a part of the way,
     * and only through frames that are decoded; a frame between two frames is drawn as the two blended, so the
     * picture never steps. Returns whether there is a picture on the film's canvas.
     */
    const paintFilm = (s: number, visible: boolean): boolean => {
      const last = set.frames - 1;
      const want = clamp01(s) * last;
      if (Math.abs(want - cur) > 0.01) dir = want > cur ? 1 : -1;
      store.want(cur, dir);
      const open = store.reach(cur, want);
      if (visible && Math.abs(open - want) > 1) stats.waited += 1;
      const step = open - cur;
      cur = Math.abs(step) < 0.012 ? open : cur + step * 0.16;
      owed = Math.abs(want - cur);
      const f0 = Math.min(last, Math.floor(cur));
      const blend = cur - f0;
      const b0 = store.get(f0);
      const b1 = blend > 0.004 ? store.get(Math.min(last, f0 + 1)) : undefined;
      if (!b0 || (blend > 0.004 && !b1)) {
        // (not decoded: what is on the canvas stays; with nothing on it yet, the chart stays in front)
        if (visible && !drawn) stats.blank += 1;
        return drawn !== "";
      }
      const now = cur / last;
      const p = place(set, W, H, now);
      const key = `${f0}|${blend.toFixed(3)}|${p.x.toFixed(1)}|${p.y.toFixed(1)}|${p.scale.toFixed(4)}`;
      if (key !== drawn) {
        drawn = key;
        stats.painted += 1;
        fx.setTransform(dpr, 0, 0, dpr, 0, 0);
        fx.globalAlpha = 1;
        fx.fillStyle = `rgb(${NIGHT.join(",")})`;
        fx.fillRect(0, 0, W, H);
        const w = set.w * p.scale;
        const h = set.h * p.scale;
        fx.drawImage(b0, p.x, p.y, w, h);
        if (b1) {
          fx.globalAlpha = blend;
          fx.drawImage(b1, p.x, p.y, w, h);
          fx.globalAlpha = 1;
        }
        // where an edge of the frame is inside the stage, the picture fades into the ground there (the frames are
        // on that same ground, so nothing shows but the object leaving)
        const fade = (
          x0: number,
          y0: number,
          x1: number,
          y1: number,
          rx: number,
          ry: number,
          rw: number,
          rh: number,
        ) => {
          const g = fx.createLinearGradient(x0, y0, x1, y1);
          g.addColorStop(0, `rgba(${NIGHT.join(",")},1)`);
          g.addColorStop(1, `rgba(${NIGHT.join(",")},0)`);
          fx.fillStyle = g;
          fx.fillRect(rx, ry, rw, rh);
        };
        if (p.x > 1) fade(p.x, 0, p.x + W * 0.16, 0, p.x - 1, 0, W * 0.16 + 1, H);
        if (p.x + w < W - 1) fade(p.x + w, 0, p.x + w - W * 0.1, 0, p.x + w - W * 0.1, 0, W * 0.1 + 1, H);
        if (p.y > 1) fade(0, p.y, 0, p.y + H * 0.12, 0, p.y - 1, W, H * 0.12 + 1);
      }
      lay(now, cur, p, true);
      return true;
    };

    // ── one frame of the whole thing ─────────────────────────────────────────────────────────────────────────────
    const tick = (now: number) => {
      raf = 0;
      // the opening, hurried: its clock runs six times as fast, so whatever is left of it plays out in half a second
      if (hurry && lastTick && now - t0 < LOADER_MS) t0 -= (now - lastTick) * 5;
      lastTick = now;
      const target = reduce ? 0 : scrolled();
      const dlt = target - scrollShown;
      scrollShown = Math.abs(dlt) < 0.0004 ? target : scrollShown + dlt * 0.16;
      const st = storyAt(scrollShown);
      if (runLoader && !released) {
        // (a page that comes up already scrolled has no opening to play: the script in Hero.tsx sees that coming
        //  when it can; this is for when it could not)
        if (storyAt(target).dive > 0.02) t0 = Math.min(t0, now - LOADER_MS);
        if (!wordsIn && now - t0 >= LOADER_MS - WORDS_LEAD_MS) bringWords();
        if (now - t0 >= LOADER_MS) release();
      }
      const playing = play(now, st.dive);
      if (st.dive > 0.01 && !reduce) store.start();

      // the ground: paper, then dark as the dive closes in
      const g = ease((st.dive - 0.42) / 0.46);
      const mix = (k: 0 | 1 | 2) => Math.round(paper[k] + (NIGHT[k] - paper[k]) * g);
      el.stage.style.backgroundColor = `rgb(${mix(0)}, ${mix(1)}, ${mix(2)})`;
      el.stage.dataset.dark = g > 0.5 ? "1" : "0";

      // the film takes over where the dive ends, once its first frame is decoded. It follows the scroll itself (its
      // own frame is what is eased), and while it is away from its first frame it stays in front: going back up, it
      // returns to that frame before the chart shows again.
      const over = clamp01((scrollShown - (DIVE - 0.004)) / 0.012);
      const ready = !reduce && store.fetching ? paintFilm(storyAt(target).film, over > 0) : false;
      const cover = ready ? Math.max(over, clamp01(cur / 2)) : 0;
      css(el.film, "opacity", cover.toFixed(3));
      if (!ready) lay(0, 0, place(set, W, H, 0), false);
      if (filmUi.current) css(filmUi.current, "opacity", cover.toFixed(3));
      if (filmOn !== cover > 0.5) {
        filmOn = cover > 0.5;
        el.stage.dataset.film = filmOn ? "1" : "0";
      }

      // the chart, until the film covers it
      let loading = 1;
      if (cover < 1) loading = drawChart(now, st.dive);
      el.chart.style.visibility = cover >= 1 ? "hidden" : "visible";

      // the words over the chart leave as the dive starts; the notes on the chart leave with them
      const away = clamp01(st.dive / 0.22);
      if (wordsBox.current) {
        wordsBox.current.style.opacity = (1 - away).toFixed(3);
        wordsBox.current.style.transform = `translate3d(0, ${(-away * 24).toFixed(1)}px, 0)`;
        wordsBox.current.style.visibility = away >= 1 ? "hidden" : "visible";
      }
      if (notes.current) {
        const o =
          (1 - clamp01(st.dive / 0.1)) * (loading >= 1 ? clamp01((now - t0 - (runLoader ? LOADER_MS : 0)) / 500) : 0);
        notes.current.style.opacity = o.toFixed(3);
        notes.current.style.visibility = o < 0.01 ? "hidden" : "visible";
      }
      const seen = (node: HTMLDivElement | null, i: number) => {
        if (!node) return;
        const on = born[i] >= 0 && now - born[i] > 300 && !(fadeFrom >= 0 && i >= FIRST);
        node.style.opacity = on ? "1" : "0";
      };
      seen(noteCrash.current, data.crash);
      seen(noteLow.current, data.lowIndex);

      const settling =
        scrollShown !== target ||
        (ready && owed > 0.012 && store.reach(cur, cur + (dir > 0 ? 1 : -1)) !== cur) ||
        cs.some((_, i) => born[i] >= 0 && now - born[i] < 520) ||
        fadeFrom >= 0 ||
        now - t0 < (runLoader ? LOADER_MS + 1000 : 700);
      if (settling) raf = requestAnimationFrame(tick);
      else if (playing && nextTick) timer = window.setTimeout(kick, Math.max(16, nextTick - now));
    };
    let timer = 0;
    const kick = () => {
      window.clearTimeout(timer);
      if (!raf && alive) raf = requestAnimationFrame(tick);
    };

    // ── the opening's end ────────────────────────────────────────────────────────────────────────────────────────
    // While the opening plays the words are held back and the page does not scroll (html[data-loader="run"] and
    // html[data-lock], both set before the first paint by the script in Hero.tsx). This file says when that ends:
    // the words are let in as the candles settle (data-loader "in": the rule in globals.css plays them out of a
    // blur), and the page is released when the chart is there. A scroll, a key or a press hurries the opening: it is
    // not cut, it plays out six times as fast. The script in Hero.tsx ends both by itself if this never runs.
    let released = !runLoader;
    let wordsIn = !runLoader;
    const bringWords = () => {
      wordsIn = true;
      if (root.dataset.loader === "run") root.dataset.loader = "in";
    };
    const release = () => {
      released = true;
      bringWords();
      delete root.dataset.lock;
      sprite = null;
      stats.openingEnd = performance.now();
    };
    const skip = (ev: Event) => {
      if (hurry || !opening()) return;
      if (ev instanceof KeyboardEvent && ["Shift", "Control", "Alt", "Meta", "CapsLock"].includes(ev.key)) return;
      hurry = true;
      kick();
    };
    // (which mount has the opening in hand: see the clean-up at the end)
    const held = window as unknown as { __ankyraLoader?: { t: number; end: () => void }; __ankyraOpening?: object };
    const me = {};
    if (runLoader) {
      // (this file has the opening in hand from here: the script's own end waits for it, with room to spare)
      held.__ankyraOpening = me;
      const guard = held.__ankyraLoader;
      if (guard) {
        window.clearTimeout(guard.t);
        guard.t = window.setTimeout(guard.end, LOADER_MS + 1500);
      }
      stats.openingAt = t0;
    }
    const SKIPS = ["wheel", "touchmove", "keydown", "pointerdown"] as const;
    if (runLoader) for (const k of SKIPS) window.addEventListener(k, skip, { passive: true });

    const onResize = () => {
      const next = narrow.matches ? MOBILE : DESKTOP;
      if (next !== set) {
        // (the other framing: its own frames)
        const was = store.fetching;
        store.dispose();
        set = next;
        store = new FrameStore(set, windowFor(set), () => kick());
        cur = 0;
        drawn = "";
        if (was) store.start();
      }
      size();
      kick();
    };
    size();
    // (the film's frames: a moment after the chart is up, or as soon as someone scrolls)
    const warm = window.setTimeout(
      () => {
        if (reduce) return;
        store.start();
        store.want(0, 1);
      },
      runLoader ? LOADER_MS + 600 : 1400,
    );
    const themed = new MutationObserver(() => {
      colours();
      if (sprite) buildSprites();
      kick();
    });
    themed.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    window.addEventListener("scroll", kick, { passive: true });
    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", kick);
    const ro = new ResizeObserver(onResize);
    ro.observe(el.stage);
    // (the words' height decides where the chart starts: they grow when the live example comes in)
    if (wordsBox.current) ro.observe(wordsBox.current);
    kick();
    return () => {
      alive = false;
      // Leaving mid-opening: the next page must not inherit a held-back, locked document. Not at once, though: in
      // development React mounts this, unmounts it and mounts it again, and the second mount takes the opening over.
      if (!released)
        window.setTimeout(() => {
          if (held.__ankyraOpening !== me) return;
          delete root.dataset.lock;
          if (root.dataset.loader === "run") root.dataset.loader = "in";
        }, 80);
      store.dispose();
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      window.clearTimeout(warm);
      themed.disconnect();
      ro.disconnect();
      for (const k of SKIPS) window.removeEventListener(k, skip);
      window.removeEventListener("scroll", kick);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", kick);
    };
  }, [data]);

  const beat = (k: number) => (node: HTMLDivElement | null) => {
    beats.current[k] = node;
  };
  const side = "max(var(--frame-edge),(100% - var(--frame)) / 2)";
  const inner = `calc(${side} + var(--frame-pad))`;

  return (
    <section aria-label="The evening of 10 October 2025" data-ground="paper" className="relative">
      {/* the words: over the stage's first screen on a wide screen (they scroll away as the dive starts); on a narrow
          one before the stage, so what the product is and costs is the first screen, and the chart follows */}
      <div ref={wordsBox} className="ld-words relative z-10 md:absolute md:inset-x-0 md:top-0">
        {words}
      </div>
      <div ref={track} className="story-track relative">
        <div
          ref={stage}
          data-dark="0"
          data-film="0"
          className="story-stage group/stage sticky top-0 h-[100svh] overflow-clip"
        >
          <canvas ref={chart} aria-hidden className="absolute inset-0 size-full" />
          <canvas ref={film} aria-hidden className="absolute inset-0 size-full" style={{ opacity: 0 }} />
          {/* what the chart and the film show, for anyone who cannot see them */}
          <p className="sr-only">
            SOL on 10 October 2025 between 19:50 and 22:30 UTC, in five-minute candles drawn as machined metal. A 10x
            long opened at {c.entry} is liquidated at {c.bare} without protection: at {c.liquidatedAt} UTC a
            candle&rsquo;s wick dips to {c.wickLow}, under that price, though the candle closes at {c.wickClose}. The
            fall then continues to a low of {c.low} at {c.lowAt} UTC. With protection the same long would be liquidated
            at {c.covered}: the low stops {c.gap} above it. Scrolling goes into that candle and a film of the same
            evening as a machined object follows.
          </p>

          {/* ── over the chart ─────────────────────────────────────────────────────────────────────────────── */}
          <div ref={notes} aria-hidden className="pointer-events-none absolute inset-0 z-[5]" style={{ opacity: 0 }}>
            <div ref={lineBare} className="absolute -translate-y-[calc(100%+9px)]" style={{ left: inner }}>
              <span className="label block text-fg-2">
                Liquidated here <span className="max-sm:hidden">without protection</span>
              </span>
              <span className="tabular mt-1 block text-[17px] font-medium leading-none tracking-[-0.02em] text-fg">
                {c.bare}
              </span>
            </div>
            <div ref={lineCovered} className="absolute -translate-y-[calc(100%+9px)]" style={{ left: inner }}>
              <span className="label block text-fg">
                <span className="max-sm:hidden">Liquidated here with protection</span>
                <span className="sm:hidden">With protection</span>
              </span>
              <span className="tabular mt-1 block text-[17px] font-medium leading-none tracking-[-0.02em] text-fg">
                {c.covered}
              </span>
            </div>
            <Note put={noteCrash}>
              <span className="tabular block text-[14px] font-medium leading-none text-fg">{c.wickLow}</span>
              <span className="label mt-1.5 block whitespace-nowrap text-fg-2">The wick, {c.liquidatedAt}</span>
            </Note>
            <Note put={noteLow}>
              <span className="tabular block text-[14px] font-medium leading-none text-fg">{c.low}</span>
              <span className="label mt-1.5 block whitespace-nowrap text-fg-2">
                The low<span className="max-sm:hidden">, {c.gap} clear</span>
              </span>
            </Note>
            <p
              className="absolute bottom-3 font-mono text-[11px] leading-relaxed text-fg-3"
              style={{ left: inner, right: inner }}
            >
              SOL/USD, 10 Oct 2025, five-minute candles from Coinbase&rsquo;s one-minute prices
              <span className="max-md:hidden">
                . The two liquidation prices are this app&rsquo;s margin engine on a 10x long opened at 20:00 UTC, not
                on-chain transactions
              </span>
              .
            </p>
          </div>

          {/* ── over the film ──────────────────────────────────────────────────────────────────────────────── */}
          <div
            ref={filmUi}
            data-ground="night"
            className="pointer-events-none absolute inset-0 z-[6] !bg-transparent"
            style={{ opacity: 0, ["--night" as string]: "#0f0f0f" }}
          >
            {/* the ground under the captions, so a frame never sits behind their words */}
            <div
              aria-hidden
              className="absolute inset-x-0 top-0 h-[34%] bg-[linear-gradient(180deg,rgb(15_15_15)_0%,rgb(15_15_15/0.86)_46%,rgb(15_15_15/0)_100%)] md:h-[32%] md:w-[66%] md:bg-[linear-gradient(180deg,rgb(15_15_15)_0%,rgb(15_15_15/0.8)_50%,rgb(15_15_15/0)_100%)] md:[mask-image:linear-gradient(90deg,#000_45%,transparent)]"
            />
            {/* the frame's sides run through the film too */}
            <div aria-hidden className="absolute inset-y-0 w-px bg-rule" style={{ left: side }} />
            <div aria-hidden className="absolute inset-y-0 w-px bg-rule" style={{ right: side }} />
            {/* the numbers, on the object. The film itself carries no text. */}
            <div aria-hidden>
              <Mark
                put={(node) => (marks.current.glass = node)}
                value={c.bare}
                label="Liquidation without protection"
                short="No protection"
              />
              <Mark
                put={(node) => (marks.current.glassEnd = node)}
                value={c.bare}
                label="Liquidation without protection"
                short="No protection"
              />
              <Mark
                put={(node) => (marks.current.wick = node)}
                value={c.wickLow}
                label={`The wick, ${c.liquidatedAt} UTC`}
                short={`The wick, ${c.liquidatedAt}`}
                below
                far
              />
              <Mark
                put={(node) => (marks.current.low = node)}
                value={c.low}
                label={`The low, ${c.lowAt} UTC`}
                short="The low"
                level
              />
              <Mark
                put={(node) => (marks.current.base = node)}
                value={c.covered}
                label="Liquidation with protection"
                short="With protection"
                below
              />
              <div
                ref={gap}
                className="absolute left-0 top-0 w-px bg-fg/70"
                style={{ opacity: 0, visibility: "hidden" }}
              >
                <span className="absolute -left-[5px] top-0 h-px w-[11px] bg-fg/70" />
                <span className="absolute -left-[5px] bottom-0 h-px w-[11px] bg-fg/70" />
                <span className="tabular absolute right-3 top-1/2 -translate-y-1/2 whitespace-nowrap font-mono text-[12px] text-fg max-md:text-[10.5px]">
                  {c.gap} clear
                </span>
              </div>
            </div>
            {/* the words, one block per beat, at the frame's inner edge */}
            <Beat put={beat(0)} left={inner} label={`10 Oct 2025 · ${c.liquidatedAt} UTC`}>
              One candle of that evening. Its wick dips to {c.wickLow} for a moment.
            </Beat>
            <Beat put={beat(1)} left={inner} label="Without protection">
              A 10x long opened at {c.entry} is liquidated at {c.bare}, where the glass is. The candle closes at{" "}
              {c.wickClose}.
            </Beat>
            <Beat put={beat(2)} left={inner} label="21:00 UTC">
              Then the real fall. It goes through the liquidation price and keeps going, down to {c.low}.
            </Beat>
            <Beat put={beat(3)} left={inner} label="With protection">
              The same long, protected, is liquidated at {c.covered}. The low was {c.low}: {c.gap} above it.
              <span className="mt-3 block font-mono text-[12px] leading-relaxed text-fg-2">
                {c.contracts} contracts of “SOL below {c.strike}”, {c.cost} in all.
              </span>
            </Beat>
            <Beat put={beat(4)} left={inner} label="10 Oct 2025 · 20:00–22:00 UTC">
              Every candle is the real tape. The glass is where the unprotected long ends. The steel is where the
              protected one would.
            </Beat>
          </div>
        </div>
      </div>
    </section>
  );
}

/** a figure written on the chart beside one candle's low: a small square on the point and the words to its right */
function Note({ put, children }: { put: React.RefObject<HTMLDivElement | null>; children: ReactNode }) {
  return (
    <div
      ref={put}
      className="group/note absolute size-0 transition-opacity duration-500 ease-out"
      style={{ opacity: 0 }}
    >
      <div className="absolute left-3 top-2 group-data-[flip=1]/note:left-auto group-data-[flip=1]/note:right-3 group-data-[flip=1]/note:text-right">
        {children}
      </div>
    </div>
  );
}

/** a caption for one beat of the film: top left, at the frame's inner edge, where the picture is empty */
function Beat({
  put,
  left,
  label,
  children,
}: {
  put: (n: HTMLDivElement | null) => void;
  left: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <div
      ref={put}
      className="absolute top-[clamp(28px,6vh,72px)] max-w-[34ch] pr-4 max-md:top-6"
      style={{ opacity: 0, visibility: "hidden", left }}
    >
      <Label>{label}</Label>
      <p className="mt-4 text-[clamp(1.25rem,0.9rem+1.1vw,1.9rem)] font-medium leading-[1.14] tracking-[-0.03em] text-fg max-md:mt-3">
        {children}
      </p>
    </div>
  );
}

/** a number on the object: a small square on the point, the figure, and what it is in the mono voice. The words sit
 *  above the point, below it (far: clear of the blade it is under), or level with it. */
function Mark({
  put,
  value,
  label,
  short,
  below = false,
  far = false,
  level = false,
}: {
  put: (n: HTMLDivElement | null) => void;
  value: string;
  label: string;
  short: string;
  below?: boolean;
  far?: boolean;
  level?: boolean;
}) {
  const where = level ? "top-0 -translate-y-1/2" : below ? (far ? "top-12" : "top-3") : "bottom-3";
  return (
    <div ref={put} className="mark group absolute left-0 top-0" style={{ opacity: 0, visibility: "hidden" }}>
      <span className="absolute left-0 top-0 size-[5px] -translate-x-1/2 -translate-y-1/2 bg-fg" />
      <div
        className={`absolute whitespace-nowrap ${where} left-3 group-data-[flip=1]:left-auto group-data-[flip=1]:right-3 group-data-[flip=1]:text-right`}
      >
        <span className="tabular block text-[15px] font-medium leading-none tracking-[-0.01em] text-fg max-md:text-[13px]">
          {value}
        </span>
        <span className="label mt-1.5 hidden text-fg-2 min-[1400px]:block">{label}</span>
        <span className="label mt-1 block text-fg-2 max-md:text-[9.5px] min-[1400px]:hidden">{short}</span>
      </div>
    </div>
  );
}

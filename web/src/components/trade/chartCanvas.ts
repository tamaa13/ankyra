// The price chart, drawn on one canvas.
//   what is drawn   faint horizontal gridlines with round prices on a right-hand axis; candles (direction is said
//                   twice: by colour, --up and --down, and by shape, up hollow and down filled, so colour is never
//                   the only sign); the two liquidation levels (dashed lines, named at their left
//                   end, with a tag on the axis, and the hatched band between them; a level beyond the scale is
//                   named at the edge it lies beyond, with an arrow and how far it is from the price now); the
//                   newest price as a dot on its candle, a dashed lead and a filled tag; on hover a crosshair with a
//                   price tag on the axis and a time tag under it
//   how it moves    a drag or shift+wheel goes back through the history, the wheel or a pinch zooms about the
//                   pointer. On a touch screen a press-and-hold brings the crosshair, a sideways drag goes back, and
//                   an upward or downward one scrolls the page as anywhere else
//   while a series  another candle size was chosen and its candles are not here yet: the candles that were on the chart
//   loads           stay, dimmed, with their axis, until the new ones come (the page says "Loading 1h candles" over
//                   them; an empty plot says nothing). They cannot be moved or read meanwhile.
//   how it is kept  nothing here is React state. Pointer events and new data only mark the chart as changed; it is
//                   drawn once per animation frame while something is changing, and not at all otherwise. Nothing is
//                   measured in the page while drawing, and the canvas is resized only when its box is.
//   its colours     every colour and font is read from the page's tokens on the canvas's own element (--bg, --fg,
//                   --fg-2, --fg-3, --rule, --rule-strong, and --up and --down for the candles) and read again when
//                   the theme changes. None is written here: the filled tag is the ink with the ground's colour for
//                   its text, so it turns with them. Only the candles are coloured: the newest price's dot and tag,
//                   the crosshair, the grid, the axis and the levels are ink (they are prices, not directions).
// The numbers behind it (the window, the scale, the ticks, the time labels) are in lib/prices/scale.ts, with tests.

import { ASSET_INFO, type Asset } from "@/lib/engine/params";
import {
  clamp,
  clampView,
  edgeNote,
  followsLatest,
  inView,
  niceTicks,
  panView,
  prepended,
  priceScale,
  restView,
  stackTags,
  stamp,
  timeTicks,
  localOffset,
  zoomView,
  type Limits,
  type View,
} from "@/lib/prices/scale";
import type { Candle } from "@/lib/prices/timeframes";

export type Level = { price: number; label: string; strong?: boolean };

export type ChartData = {
  asset: Asset;
  /** oldest first */
  candles: readonly Candle[];
  /** minutes per candle */
  minutes: number;
  levels: readonly Level[];
  /** the two prices the hatched band runs between */
  band: readonly [number, number] | null;
  /** the scale takes every level in, whatever that costs the candles */
  fit: boolean;
  /** the newest price's dot, lead and tag */
  live: boolean;
  /** the crosshair and its tags, on hover or press-and-hold */
  crosshair: boolean;
  /** going back through the history, and zooming */
  explore: boolean;
  /** which series this is (asset and candle size): when it changes, the window starts over */
  series: string;
  /** nothing older can be read */
  exhausted: boolean;
};

export type ChartHooks = {
  /** the window is near the oldest candle held: older ones are wanted */
  needMore(): void;
  /** the candle to read out: under the pointer, under the keyboard's line, or the newest; null when there is none */
  read(c: Candle | null, how: "hover" | "key" | "rest"): void;
  /** is the newest candle in view, is the oldest one held in view with room to its left, and how wide the axis is */
  state(s: { latest: boolean; start: boolean; axis: number }): void;
};

export type ChartHandle = {
  update(d: ChartData): void;
  /** back to the newest candles at the usual zoom */
  reset(): void;
  /** arrow keys read a candle, + and - zoom, Home and End go to the oldest held and the newest. true: the key was used */
  key(key: string): boolean;
  /** the candles in view, oldest first */
  visible(): Candle[];
  dispose(): void;
};

type Tokens = {
  bg: string;
  fg: string;
  fg2: string;
  fg3: string;
  rule: string;
  ruleStrong: string;
  raised: string;
  up: string;
  down: string;
  mono: string;
  char: number;
};

const EMPTY: ChartData = {
  asset: "SOL",
  candles: [],
  minutes: 15,
  levels: [],
  band: null,
  fit: false,
  live: true,
  crosshair: true,
  explore: true,
  series: "",
  exhausted: false,
};
const ROW = 19; // a line naming a level that lies beyond the scale

export function createChart(box: HTMLElement, canvas: HTMLCanvasElement, hooks: ChartHooks): ChartHandle {
  const got = canvas.getContext("2d");
  if (!got) return { update() {}, reset() {}, key: () => false, visible: () => [], dispose() {} };
  const ctx: CanvasRenderingContext2D = got;

  let data: ChartData = EMPTY;
  /** the series that was on the chart before the one now asked for, kept (dimmed) while that one has no candles yet */
  let ghost: ChartData | null = null;
  let alive = true;
  let raf = 0;
  let lastT = 0;
  let W = 0;
  let H = 0;
  let dpr = 1;
  /** the axis's width; it only grows while one series is shown, so the candles do not shift as labels change */
  let padR = 56;
  let padT = 30;
  const padB = 26;
  // (placeholders until the tokens are read, which happens before anything is drawn)
  let tok: Tokens = {
    bg: "transparent",
    fg: "currentColor",
    fg2: "currentColor",
    fg3: "currentColor",
    rule: "currentColor",
    ruleStrong: "currentColor",
    raised: "transparent",
    up: "currentColor",
    down: "currentColor",
    mono: "monospace",
    char: 6.6,
  };

  // ── the window and the scale ───────────────────────────────────────────────────────────────────────────────────
  let view: View = { right: 0, count: 100 };
  /** where the window is going by itself (back to the newest candles, a key's zoom); a hand on the chart ends it */
  let goal: View | null = null;
  let lim: Limits = { minCount: 20, maxCount: 600 };
  let first: number | null = null; // the time of the series' first candle, to tell when older ones are put in front
  let ylo = 0;
  let yhi = 1;
  let snap = true; // the next frame takes the scale as it is, with no easing (a new series)
  let stripA = 0; // room kept above and below the scale for levels that lie beyond it
  let stripB = 0;
  const shown = new Map<string, number>(); // each level's price as drawn, easing to where it now is

  // ── the pointer ───────────────────────────────────────────────────────────────────────────────────────────────
  let rect: DOMRect | null = null;
  let hover: { x: number; y: number } | null = null;
  let keyAt: number | null = null; // the candle the keyboard's line is on
  let drag: { id: number; x0: number; right0: number; moved: boolean } | null = null;
  const touches = new Map<number, { x: number; y: number }>();
  let pinch: { d0: number; mid0: number; view0: View } | null = null;
  let press = 0;
  let touchCross = false;

  let told = "";
  let toldState = "";
  let askedMore = 0;
  const stats = { draws: 0 };
  (window as unknown as { __ankyraChart?: typeof stats }).__ankyraChart = stats;

  const plotW = () => Math.max(1, W - padR);
  const usual = () => Math.round(clamp(plotW() / 6.5, 40, 150));
  const request = () => {
    if (!raf && alive) raf = requestAnimationFrame(tick);
  };

  // ── tokens ────────────────────────────────────────────────────────────────────────────────────────────────────
  const readTokens = () => {
    const probe = document.createElement("span");
    probe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none";
    box.appendChild(probe);
    const colour = (v: string) => {
      probe.style.color = v;
      return getComputedStyle(probe).color;
    };
    probe.style.fontFamily = "var(--font-mono)";
    const mono = getComputedStyle(probe).fontFamily || "monospace";
    const next: Tokens = {
      bg: colour("var(--bg)"),
      fg: colour("var(--fg)"),
      fg2: colour("var(--fg-2)"),
      fg3: colour("var(--fg-3)"),
      rule: colour("var(--rule)"),
      ruleStrong: colour("var(--rule-strong)"),
      raised: colour("var(--bg-raised, var(--bg))"),
      // (direction: the candles' two colours; where a page has none, the ink)
      up: colour("var(--up, var(--fg))"),
      down: colour("var(--down, var(--fg))"),
      mono,
      char: 6.6,
    };
    box.removeChild(probe);
    ctx.font = `11px ${mono}`;
    next.char = ctx.measureText("0000000000").width / 10 || 6.6;
    tok = next;
  };
  const themed = new MutationObserver(() => {
    readTokens();
    request();
  });
  const scheme = window.matchMedia("(prefers-color-scheme: dark)");
  const onScheme = () => {
    readTokens();
    request();
  };

  // ── size ──────────────────────────────────────────────────────────────────────────────────────────────────────
  const size = () => {
    const w = box.clientWidth;
    const h = box.clientHeight;
    const d = Math.min(2, window.devicePixelRatio || 1);
    if (w === W && h === H && d === dpr) return;
    const before = plotW();
    const had = W > 0;
    W = w;
    H = h;
    dpr = d;
    canvas.width = Math.max(1, Math.round(W * dpr));
    canvas.height = Math.max(1, Math.round(H * dpr));
    // (a narrow chart's readout takes two lines)
    padT = W < 560 ? 44 : 30;
    lim = { minCount: 20, maxCount: Math.round(clamp(plotW() / 1.6, 150, 800)) };
    const n = data.candles.length || ghost?.candles.length || 0;
    if (!had || !n) view = restView(n, usual());
    else view = clampView({ right: view.right, count: view.count * (plotW() / before) }, n, lim);
    goal = null;
    rect = null;
    request();
  };
  const sized = new ResizeObserver(size);

  // ── drawing ───────────────────────────────────────────────────────────────────────────────────────────────────
  const px = (v: number) => Math.round(v * dpr) / dpr;
  const priceText = (v: number, decimals: number) =>
    v.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });

  /** a tag on the axis: `fill` filled with ink (the newest price), otherwise the ground with a hairline round it */
  const tag = (y: number, text: string, kind: "ink" | "strong" | "quiet" | "raised") => {
    const x = W - padR;
    const h = 20;
    ctx.globalAlpha = 1;
    ctx.fillStyle = kind === "ink" ? tok.fg : kind === "raised" ? tok.raised : tok.bg;
    ctx.fillRect(x, px(y - h / 2), padR, h);
    if (kind !== "ink") {
      ctx.strokeStyle = kind === "strong" ? tok.fg : tok.ruleStrong;
      ctx.lineWidth = 1;
      ctx.setLineDash(kind === "quiet" ? [2, 3] : []);
      ctx.strokeRect(x + 0.5, px(y - h / 2) + 0.5, padR - 1, h - 1);
      ctx.setLineDash([]);
    }
    ctx.font = `${kind === "ink" ? "600 " : ""}11px ${tok.mono}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = kind === "ink" ? tok.bg : kind === "quiet" ? tok.fg2 : tok.fg;
    ctx.fillText(text, x + 8, px(y) + 0.5);
  };

  /** small capitals with the ground behind them, so a candle or a line under them does not cut through */
  const spaced = "letterSpacing" in ctx;
  const space = (v: string) => {
    if (spaced) (ctx as unknown as { letterSpacing: string }).letterSpacing = v;
  };
  /** how wide a caption is: its small capitals, its figure and its note */
  const captionWidth = (label: string, value: string, note: string) => {
    ctx.font = `10px ${tok.mono}`;
    space("0.7px");
    const wl = ctx.measureText(label.toUpperCase()).width;
    space("0px");
    ctx.font = `600 12px ${tok.mono}`;
    const wv = value ? ctx.measureText(value).width + 8 : 0;
    ctx.font = `11px ${tok.mono}`;
    const wn = note ? ctx.measureText(note).width + 8 : 0;
    return { wl, wv, wn };
  };
  /**
   * Small capitals with the ground behind them, so a candle or a line under them does not cut through; then a figure
   * in ink, and after it a note in plain letters (how far a level is).
   */
  const caption = (x: number, y: number, label: string, value: string, note = "") => {
    const { wl, wv, wn } = captionWidth(label, value, note);
    ctx.globalAlpha = 0.82;
    ctx.fillStyle = tok.bg;
    ctx.fillRect(x - 3, y - 11, wl + wv + wn + 6, 15);
    ctx.globalAlpha = 1;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.font = `10px ${tok.mono}`;
    space("0.7px");
    ctx.fillStyle = tok.fg2;
    ctx.fillText(label.toUpperCase(), x, y);
    space("0px");
    if (value) {
      ctx.font = `600 12px ${tok.mono}`;
      ctx.fillStyle = tok.fg;
      ctx.fillText(value, x + wl + 8, y);
    }
    if (note) {
      ctx.font = `11px ${tok.mono}`;
      ctx.fillStyle = tok.fg2;
      ctx.fillText(note, x + wl + wv + 8, y);
    }
  };

  /** one frame. `dt`: ms since the last one. Returns whether anything is still easing. */
  const draw = (dt: number): boolean => {
    // (what is drawn: this series, or while it has no candles yet, the one that was here before it, dimmed)
    const src = data.candles.length ? data : ghost;
    const dim = src !== data;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (!src || W < 120 || H < 120) {
      say(null, "rest");
      tell(true, false);
      return false;
    }
    const cs = src.candles;
    const n = cs.length;
    stats.draws += 1;
    let moving = false;
    const ease = (ms: number) => 1 - Math.exp(-dt / ms);

    // the window, when it is going somewhere by itself
    if (goal) {
      const k = ease(70);
      view = {
        right: view.right + (goal.right - view.right) * k,
        count: view.count * Math.exp(Math.log(goal.count / view.count) * k),
      };
      if (Math.abs(goal.right - view.right) < 0.03 && Math.abs(goal.count - view.count) < 0.05) {
        view = goal;
        goal = null;
      } else moving = true;
    }
    // (the room over the plot is the readout row's: a chart set up without it gives that room to the plot)
    const top = data.crosshair ? padT : 14;
    const bottom = H - padB;
    const [i0, i1] = inView(view, n) ?? [n - 1, n - 1];
    const last = cs[n - 1];
    const decimals = ASSET_INFO[src.asset].priceDecimals;

    // the scale the window calls for
    let low = Infinity;
    let high = -Infinity;
    for (let i = i0; i <= i1; i += 1) {
      const c = cs[i];
      if (c[3] < low) low = c[3];
      if (c[2] > high) high = c[2];
    }
    const want = priceScale(
      low,
      high,
      last[4],
      src.levels.map((l) => l.price),
      src.fit,
    );

    // the axis is as wide as its longest label needs (settled before anything is placed across the plot)
    const ticks = niceTicks(want.lo, want.hi);
    const tickDecimals = Math.max(decimals, ticks.decimals);
    let longest = priceText(last[4], decimals).length;
    for (const t of ticks.ticks) longest = Math.max(longest, priceText(t, tickDecimals).length);
    for (const l of src.levels) longest = Math.max(longest, priceText(l.price, decimals).length);
    const need = Math.max(56, Math.ceil(longest * tok.char) + 18);
    if (need > padR) {
      padR = need;
      lim = { minCount: 20, maxCount: Math.round(clamp(plotW() / 1.6, 150, 800)) };
    }
    const pw = plotW();
    const slot = pw / view.count;
    const X = (i: number) => pw - (view.right - (i + 0.5)) * slot;
    const nBelow = src.levels.filter((l, k) => !want.inScale[k] && l.price < want.lo).length;
    const nAbove = src.levels.filter((l, k) => !want.inScale[k] && l.price > want.hi).length;
    const wantA = nAbove ? nAbove * ROW + 6 : 0;
    const wantB = nBelow ? nBelow * ROW + 6 : 0;
    if (snap) {
      ylo = want.lo;
      yhi = want.hi;
      stripA = wantA;
      stripB = wantB;
      shown.clear();
      snap = false;
    } else {
      const k = ease(85);
      const span = want.hi - want.lo;
      if (Math.abs(want.lo - ylo) > span * 0.0006 || Math.abs(want.hi - yhi) > span * 0.0006) {
        ylo += (want.lo - ylo) * k;
        yhi += (want.hi - yhi) * k;
        moving = true;
      } else {
        ylo = want.lo;
        yhi = want.hi;
      }
      if (Math.abs(wantA - stripA) > 0.4 || Math.abs(wantB - stripB) > 0.4) {
        stripA += (wantA - stripA) * k;
        stripB += (wantB - stripB) * k;
        moving = true;
      } else {
        stripA = wantA;
        stripB = wantB;
      }
    }
    const y0 = top + stripA;
    const y1 = bottom - stripB;
    const Y = (p: number) => y0 + (1 - (p - ylo) / (yhi - ylo)) * (y1 - y0);
    const P = (y: number) => ylo + (1 - (y - y0) / (y1 - y0)) * (yhi - ylo);

    // each level's price as drawn: it eases to where the ticket now puts it
    const at = src.levels.map((l) => {
      const was = shown.get(l.label);
      let v = l.price;
      if (was !== undefined && Math.abs(was - l.price) > Math.abs(l.price) * 1e-5) {
        v = was + (l.price - was) * ease(110);
        moving = true;
      }
      shown.set(l.label, v);
      return v;
    });
    for (const key of [...shown.keys()]) if (!src.levels.some((l) => l.label === key)) shown.delete(key);

    // ── gridlines ──────────────────────────────────────────────────────────────────────────────────────────────
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    ctx.strokeStyle = tok.rule;
    ctx.globalAlpha = 0.75;
    ctx.beginPath();
    for (const t of ticks.ticks) {
      const y = px(Y(t)) + 0.5;
      if (y < top + 4 || y > bottom - 6) continue;
      ctx.moveTo(0, y);
      ctx.lineTo(pw, y);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, pw, bottom);
    ctx.clip();

    // ── the band between the two levels ────────────────────────────────────────────────────────────────────────
    if (src.band) {
      const k0 = src.levels.findIndex((l) => l.price === src.band![0]);
      const k1 = src.levels.findIndex((l) => l.price === src.band![1]);
      const a = clamp(Y(k0 >= 0 ? at[k0] : src.band[0]), top, bottom);
      const b = clamp(Y(k1 >= 0 ? at[k1] : src.band[1]), top, bottom);
      const ya = Math.min(a, b);
      const hb = Math.abs(a - b);
      if (hb > 1) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, ya, pw, hb);
        ctx.clip();
        ctx.strokeStyle = tok.fg;
        ctx.globalAlpha = 0.15;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = -hb; x < pw; x += 9) {
          ctx.moveTo(x, ya + hb);
          ctx.lineTo(x + hb, ya);
        }
        ctx.stroke();
        ctx.restore();
        ctx.globalAlpha = 1;
      }
    }

    // ── candles ────────────────────────────────────────────────────────────────────────────────────────────────
    let body = Math.max(1, Math.min(17, Math.floor(slot * 0.8)));
    if (body >= 3 && body % 2 === 0) body -= 1;
    const hollow = body >= 3;
    // (one pass per direction, so the colour is set twice a frame and not once a candle)
    for (const rising of [true, false]) {
      ctx.fillStyle = rising ? tok.up : tok.down;
      // (a candle too thin to be hollow is lighter when it rose: still two signs)
      ctx.globalAlpha = (rising && !hollow ? 0.62 : 1) * (dim ? 0.3 : 1);
      for (let i = i0; i <= i1; i += 1) {
        const c = cs[i];
        if (c[4] >= c[1] !== rising) continue;
        const left = px(X(i) - body / 2);
        const yh = Y(c[2]);
        const yl = Y(c[3]);
        const yt = px(Y(Math.max(c[1], c[4])));
        const hgt = Math.max(1, px(Y(Math.min(c[1], c[4]))) - yt);
        // the wick, then the body over it
        ctx.fillRect(left + Math.floor((body - 1) / 2), yh, 1, Math.max(1, yl - yh));
        ctx.fillRect(left, yt, body, hgt);
        // up: hollow, the ground showing through
        if (hollow && rising && hgt > 2) ctx.clearRect(left + 1, yt + 1, body - 2, hgt - 2);
      }
    }
    ctx.globalAlpha = 1;

    // ── the levels ─────────────────────────────────────────────────────────────────────────────────────────────
    const tags: { y: number; text: string; kind: "strong" | "quiet" }[] = [];
    const inside: { y: number; l: Level }[] = [];
    src.levels.forEach((l, k) => {
      if (!want.inScale[k]) return;
      const y = Y(at[k]);
      if (y < top - 1 || y > bottom + 1) return;
      inside.push({ y, l });
      ctx.strokeStyle = tok.fg;
      ctx.globalAlpha = l.strong ? 0.92 : 0.55;
      ctx.lineWidth = 1;
      ctx.setLineDash(l.strong ? [7, 4] : [2, 4]);
      ctx.beginPath();
      ctx.moveTo(0, px(y) + 0.5);
      ctx.lineTo(pw, px(y) + 0.5);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      tags.push({ y, text: priceText(at[k], decimals), kind: l.strong ? "strong" : "quiet" });
    });
    // their names, at the left end: above the line, or under it when the other line is just above
    inside.sort((a, b) => a.y - b.y);
    inside.forEach((it, k) => {
      const crowded = k > 0 && it.y - inside[k - 1].y < 17;
      caption(2, crowded ? it.y + 13 : it.y - 5, it.l.label, "");
    });
    // a level beyond the scale: named at the edge it lies beyond, the nearer one nearer the candles
    const off = src.levels.map((l, k) => ({ l, k })).filter(({ k }) => !want.inScale[k]);
    const below = off.filter(({ l }) => l.price < want.lo).sort((a, b) => b.l.price - a.l.price);
    const above = off.filter(({ l }) => l.price > want.hi).sort((a, b) => a.l.price - b.l.price);
    const arrow = (x: number, y: number, down: boolean) => {
      ctx.strokeStyle = tok.fg2;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      const s = down ? 1 : -1;
      ctx.moveTo(x, y - 5 * s);
      ctx.lineTo(x, y + 5 * s);
      ctx.moveTo(x - 3.5, y + 1.5 * s);
      ctx.lineTo(x, y + 5 * s);
      ctx.lineTo(x + 3.5, y + 1.5 * s);
      ctx.stroke();
    };
    // ...each with how far it is from the price now: "16.3% below", or only the share where the plot is too narrow
    // for the word on every such line (the arrow says which way), or nothing where even that does not fit
    const notes = off.map(({ l }) => ({ l, note: edgeNote(l.price, last[4]) }));
    const fitsAll = (form: "long" | "short") =>
      notes.every(
        ({ l, note }) =>
          !note ||
          17 +
            Object.values(captionWidth(l.label, priceText(l.price, decimals), `· ${note[form]}`)).reduce(
              (a, b) => a + b,
              0,
            ) <=
            pw - 4,
      );
    const form = fitsAll("long") ? "long" : fitsAll("short") ? "short" : null;
    const said = (l: Level) => {
      const note = form && notes.find((x) => x.l === l)?.note;
      return note ? `· ${note[form]}` : "";
    };
    below.forEach(({ l }, r) => {
      const y = bottom - stripB + 14 + r * ROW;
      if (y > bottom + 2) return;
      arrow(6, y - 4, true);
      caption(17, y, l.label, priceText(l.price, decimals), said(l));
    });
    above.forEach(({ l }, r) => {
      const y = top + stripA - 8 - r * ROW;
      if (y < top) return;
      arrow(6, y - 4, false);
      caption(17, y, l.label, priceText(l.price, decimals), said(l));
    });

    // ── the newest price: a dot on its candle and a lead to its tag ────────────────────────────────────────────
    const yLast = clamp(Y(last[4]), top, bottom);
    if (src.live) {
      const xl = X(n - 1);
      const onScreen = xl < pw + slot;
      ctx.strokeStyle = tok.fg;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 3]);
      ctx.globalAlpha = onScreen ? 0.7 : 0.4;
      ctx.beginPath();
      ctx.moveTo(onScreen ? Math.max(0, xl) : 0, px(yLast) + 0.5);
      ctx.lineTo(pw, px(yLast) + 0.5);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      if (onScreen && xl > -6) {
        ctx.fillStyle = tok.bg;
        ctx.beginPath();
        ctx.arc(xl, yLast, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = tok.fg;
        ctx.beginPath();
        ctx.arc(xl, yLast, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // ── the crosshair ──────────────────────────────────────────────────────────────────────────────────────────
    let read: { i: number; how: "hover" | "key" } | null = null;
    let crossY: number | null = null;
    if (src.crosshair && hover && !drag?.moved && !pinch && hover.x >= 0 && hover.x <= pw) {
      read = { i: clamp(Math.floor(view.right - (1 - hover.x / pw) * view.count), 0, n - 1), how: "hover" };
      crossY = hover.y >= top && hover.y <= bottom ? hover.y : null;
    } else if (src.crosshair && keyAt !== null) {
      // (the keyboard's line belongs to a candle in view: once the window has left it, it is gone)
      if (!goal && (keyAt < i0 || keyAt > i1)) keyAt = null;
      else {
        read = { i: clamp(keyAt, 0, n - 1), how: "key" };
        crossY = Y(cs[read.i][4]);
      }
    }
    if (read) {
      const xc = px(X(read.i)) + 0.5;
      ctx.strokeStyle = tok.fg;
      ctx.globalAlpha = 0.5;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(xc, top - 2);
      ctx.lineTo(xc, bottom);
      if (crossY !== null) {
        ctx.moveTo(0, px(crossY) + 0.5);
        ctx.lineTo(pw, px(crossY) + 0.5);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }
    ctx.restore();

    // ── the axis: round prices, then the tags over them ────────────────────────────────────────────────────────
    // (tags do not cover each other: each stays as near its own price as it can; a round price steps aside for any tag)
    const placed = stackTags(
      [...(src.live ? [yLast] : []), ...tags.map((t) => t.y)],
      21,
      top + 10,
      bottom - 10,
      src.live ? 0 : -1,
    );
    const yTag = src.live ? placed[0] : yLast;
    tags.forEach((t, k) => (t.y = placed[k + (src.live ? 1 : 0)]));
    const taken = tags.map((t) => t.y);
    if (src.live) taken.push(yTag);
    if (crossY !== null) taken.push(crossY);
    ctx.font = `11px ${tok.mono}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = tok.fg2;
    for (const t of ticks.ticks) {
      const y = Y(t);
      if (y < top + 4 || y > bottom - 6 || taken.some((v) => Math.abs(v - y) < 16)) continue;
      ctx.fillText(priceText(t, tickDecimals), pw + 8, px(y) + 0.5);
    }
    for (const t of tags) tag(t.y, t.text, t.kind);
    if (src.live) tag(yTag, priceText(last[4], decimals), "ink");
    if (crossY !== null) tag(crossY, priceText(P(crossY), tickDecimals), "raised");

    // ── the time axis ──────────────────────────────────────────────────────────────────────────────────────────
    ctx.strokeStyle = tok.rule;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, px(bottom) + 0.5);
    ctx.lineTo(pw, px(bottom) + 0.5);
    ctx.stroke();
    ctx.font = `11px ${tok.mono}`;
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "center";
    const readX = read ? X(read.i) : null;
    const stampText = read ? stamp(cs[read.i][0], src.minutes, localOffset) : "";
    const stampW = read ? ctx.measureText(stampText).width + 14 : 0;
    const stampX = read ? clamp(readX!, stampW / 2, pw - stampW / 2) : 0;
    for (const t of timeTicks((i) => cs[i][0], i0, i1, src.minutes, slot, localOffset)) {
      const x = X(t.i);
      const half = t.label.length * tok.char * 0.5;
      if (x - half < 0 || x + half > pw) continue;
      if (read && Math.abs(x - stampX) < stampW / 2 + half + 4) continue;
      ctx.fillStyle = t.major ? tok.fg2 : tok.fg3;
      ctx.fillText(t.label, x, H - 8);
    }
    if (read) {
      ctx.fillStyle = tok.raised;
      ctx.fillRect(px(stampX - stampW / 2), bottom + 3, stampW, 19);
      ctx.strokeStyle = tok.ruleStrong;
      ctx.strokeRect(px(stampX - stampW / 2) + 0.5, bottom + 3.5, stampW - 1, 18);
      ctx.fillStyle = tok.fg;
      ctx.fillText(stampText, stampX, H - 8);
    }

    // ── what the page is told ──────────────────────────────────────────────────────────────────────────────────
    // (a dimmed series is not read out, and is not the one "Latest" or "the history starts here" speak of)
    if (dim) say(null, "rest");
    else say(read ? cs[read.i] : last, read ? read.how : "rest");
    tell(dim || followsLatest(view, n), !dim && i0 === 0 && X(0) - slot / 2 > 64);
    if (src.explore && !src.exhausted && n >= 30 && i0 < 60 && performance.now() - askedMore > 400) {
      askedMore = performance.now();
      hooks.needMore();
    }
    return moving;
  };

  const tell = (latest: boolean, start: boolean) => {
    const key = `${latest}|${start}|${padR}`;
    if (key === toldState) return;
    toldState = key;
    hooks.state({ latest, start, axis: padR });
  };

  const say = (c: Candle | null, how: "hover" | "key" | "rest") => {
    const key = c ? `${how}|${c.join("|")}` : "none";
    if (key === told) return;
    told = key;
    hooks.read(c, how);
  };

  /** everything but the candles, compared by value */
  const same = (a: ChartData, b: ChartData) =>
    a.series === b.series &&
    a.asset === b.asset &&
    a.minutes === b.minutes &&
    a.fit === b.fit &&
    a.live === b.live &&
    a.crosshair === b.crosshair &&
    a.explore === b.explore &&
    a.exhausted === b.exhausted &&
    (a.band?.[0] ?? null) === (b.band?.[0] ?? null) &&
    (a.band?.[1] ?? null) === (b.band?.[1] ?? null) &&
    a.levels.length === b.levels.length &&
    a.levels.every(
      (l, k) => l.price === b.levels[k].price && l.label === b.levels[k].label && !!l.strong === !!b.levels[k].strong,
    );

  const tick = (now: number) => {
    raf = 0;
    const dt = lastT ? Math.min(100, now - lastT) : 16;
    lastT = now;
    if (draw(dt)) request();
    else lastT = 0;
  };

  // ── the pointer, the wheel, touch ─────────────────────────────────────────────────────────────────────────────
  const where = (e: { clientX: number; clientY: number }) => {
    rect ??= canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };
  const forget = () => {
    rect = null;
  };
  const n = () => data.candles.length;
  const slotNow = () => plotW() / view.count;
  const moved = () => {
    goal = null;
    keyAt = null;
    request();
  };

  const onDown = (e: PointerEvent) => {
    if (!n()) return;
    rect = null;
    const p = where(e);
    if (e.pointerType === "touch") {
      touches.set(e.pointerId, p);
      window.clearTimeout(press);
      if (touches.size === 1) {
        touchCross = false;
        drag = { id: e.pointerId, x0: p.x, right0: view.right, moved: false };
        if (data.crosshair)
          press = window.setTimeout(() => {
            if (drag && !drag.moved && touches.size === 1) {
              touchCross = true;
              hover = touches.get(drag.id) ?? p;
              request();
            }
          }, 350);
      } else if (touches.size === 2 && data.explore) {
        const [a, b] = [...touches.values()];
        touchCross = false;
        hover = null;
        drag = null;
        pinch = { d0: Math.max(24, Math.abs(a.x - b.x)), mid0: (a.x + b.x) / 2, view0: view };
        request();
      }
      return;
    }
    if (e.button !== 0 || !data.explore) return;
    drag = { id: e.pointerId, x0: p.x, right0: view.right, moved: false };
    canvas.setPointerCapture(e.pointerId);
  };

  const onMove = (e: PointerEvent) => {
    if (!n()) return;
    const p = where(e);
    if (e.pointerType === "touch") {
      if (!touches.has(e.pointerId)) return;
      touches.set(e.pointerId, p);
      if (pinch && touches.size >= 2) {
        const [a, b] = [...touches.values()];
        const d = Math.max(24, Math.abs(a.x - b.x));
        const mid = (a.x + b.x) / 2;
        const pw = plotW();
        const anchor = clamp(pinch.mid0 / pw, 0, 1);
        const z = zoomView(pinch.view0, pinch.d0 / d, anchor, n(), lim);
        view = panView(z, (mid - pinch.mid0) / (pw / z.count), n(), lim);
        moved();
      } else if (touchCross) {
        hover = p;
        request();
      } else if (drag && drag.id === e.pointerId) {
        if (!drag.moved && Math.abs(p.x - drag.x0) > 7) {
          drag.moved = true;
          window.clearTimeout(press);
        }
        if (drag.moved && data.explore) {
          view = clampView({ count: view.count, right: drag.right0 - (p.x - drag.x0) / slotNow() }, n(), lim);
          moved();
        }
      }
      return;
    }
    if (drag && drag.id === e.pointerId) {
      if (!drag.moved && Math.abs(p.x - drag.x0) > 3) {
        drag.moved = true;
        canvas.style.cursor = "grabbing";
      }
      if (drag.moved) {
        view = clampView({ count: view.count, right: drag.right0 - (p.x - drag.x0) / slotNow() }, n(), lim);
        hover = p;
        moved();
      }
      return;
    }
    if (!data.crosshair) return;
    hover = p;
    keyAt = null;
    request();
  };

  const onUp = (e: PointerEvent) => {
    if (e.pointerType === "touch") {
      touches.delete(e.pointerId);
      window.clearTimeout(press);
      if (touches.size < 2) pinch = null;
      if (touches.size === 1) {
        // (one finger stays after a pinch: it goes on as a drag from where it is)
        const [id, p] = [...touches.entries()][0];
        drag = { id, x0: p.x, right0: view.right, moved: true };
      } else if (touches.size === 0) {
        drag = null;
        touchCross = false;
        hover = null;
      }
      request();
      return;
    }
    if (drag && drag.id === e.pointerId) {
      drag = null;
      canvas.style.cursor = "";
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      request();
    }
  };
  const onLeave = (e: PointerEvent) => {
    if (e.pointerType === "touch" || drag) return;
    hover = null;
    request();
  };
  // (a touch that is reading the crosshair, dragging the chart or pinching it is the chart's: the page stays put)
  const onTouchMove = (e: TouchEvent) => {
    if ((touchCross || pinch || drag?.moved) && e.cancelable) e.preventDefault();
  };
  const onWheel = (e: WheelEvent) => {
    if (!data.explore || !n()) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? H : 1;
    const dx = e.deltaX * unit;
    const dy = e.deltaY * unit;
    const p = where(e);
    if (!e.ctrlKey && (e.shiftKey || Math.abs(dx) > Math.abs(dy))) {
      // sideways (or with shift): through the history
      const d = Math.abs(dx) > Math.abs(dy) ? dx : dy;
      view = panView(view, -d / slotNow(), n(), lim);
    } else {
      view = zoomView(
        view,
        Math.exp(clamp(dy, -120, 120) * (e.ctrlKey ? 0.012 : 0.0022)),
        clamp(p.x / plotW(), 0, 1),
        n(),
        lim,
      );
    }
    hover = p;
    moved();
  };
  const onDouble = () => {
    if (data.explore) reset();
  };
  const onMenu = (e: Event) => {
    if (touches.size) e.preventDefault();
  };

  const reset = () => {
    if (!n()) return;
    goal = restView(n(), usual());
    keyAt = null;
    request();
  };

  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointercancel", onUp);
  canvas.addEventListener("pointerleave", onLeave);
  canvas.addEventListener("touchmove", onTouchMove, { passive: false });
  canvas.addEventListener("wheel", onWheel, { passive: false });
  canvas.addEventListener("dblclick", onDouble);
  canvas.addEventListener("contextmenu", onMenu);
  window.addEventListener("scroll", forget, { passive: true });
  window.addEventListener("resize", size);
  scheme.addEventListener("change", onScheme);
  themed.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "data-ground", "class"],
  });
  const themeHost = box.closest("[data-theme]");
  if (themeHost && themeHost !== document.documentElement)
    themed.observe(themeHost, { attributes: true, attributeFilter: ["data-theme", "data-ground", "class"] });
  readTokens();
  sized.observe(box);
  size();

  return {
    update(d) {
      const was = data;
      // (the page renders every second: the same candles and the same levels are not a reason to draw)
      if (d.candles === was.candles && same(d, was)) return;
      const oldN = was.candles.length;
      data = d;
      const cs = d.candles;
      const startOver = () => {
        // the newest candles, the usual zoom, the scale as it is
        ghost = null;
        view = restView(cs.length, usual());
        goal = null;
        snap = true;
        keyAt = null;
        padR = 56;
        toldState = "";
        told = "";
      };
      if (d.series !== was.series) {
        if (cs.length) startOver();
        else {
          // Another series, and nothing of it to show yet. What was on the chart stays, dimmed, in its own window
          // and on its own scale, until there is: an empty plot would say nothing. (Only the same asset's: another
          // asset's prices under this one's name would mislead.)
          if (oldN && d.asset === was.asset)
            ghost = { ...was, levels: [], band: null, live: false, crosshair: false, explore: false, exhausted: true };
          else if (ghost && ghost.asset !== d.asset) ghost = null;
          hover = null;
          keyAt = null;
          goal = null;
          drag = null;
          pinch = null;
          touchCross = false;
          told = "";
          toldState = "";
        }
      } else if (!oldN && cs.length) {
        // its first candles
        startOver();
      } else if (cs !== was.candles && cs.length) {
        const k = prepended(first, cs);
        if (k === null) {
          view = restView(cs.length, usual());
          goal = null;
        } else {
          // older candles in front: the window stays on the candles it shows. Newer ones behind: it follows them if
          // the newest was in view.
          const added = cs.length - k - oldN;
          const follow = followsLatest(view, oldN);
          const shift = k + (added > 0 && follow ? added : 0);
          if (shift) {
            view = { count: view.count, right: view.right + shift };
            if (goal) goal = { count: goal.count, right: goal.right + shift };
            if (drag) drag.right0 += shift;
            if (pinch) pinch.view0 = { count: pinch.view0.count, right: pinch.view0.right + shift };
            if (keyAt !== null) keyAt += k;
          }
        }
      }
      first = cs.length ? cs[0][0] : null;
      // (a window is always brought back onto its series: whatever moved it, it never holds no candle)
      if (cs.length) view = clampView(view, cs.length, lim);
      request();
    },
    reset,
    key(key) {
      const count = n();
      if (!count) return false;
      const vis = inView(view, count);
      if (key === "ArrowLeft" || key === "ArrowRight") {
        if (!data.crosshair) return false;
        const from =
          keyAt ??
          (hover ? clamp(Math.floor(view.right - (1 - hover.x / plotW()) * view.count), 0, count - 1) : count - 1);
        keyAt = clamp(from + (key === "ArrowLeft" ? -1 : 1), 0, count - 1);
        hover = null;
        // (the line stays in view: the window goes with it)
        if (vis && data.explore) {
          if (keyAt < vis[0] + 2) goal = clampView({ count: view.count, right: keyAt + view.count - 2 }, count, lim);
          else if (keyAt > vis[1] - 1) goal = clampView({ count: view.count, right: keyAt + 3 }, count, lim);
        }
        request();
        return true;
      }
      if (key === "Escape") {
        if (keyAt === null) return false;
        keyAt = null;
        request();
        return true;
      }
      if (!data.explore) return false;
      if (key === "+" || key === "=" || key === "-" || key === "_") {
        goal = zoomView(goal ?? view, key === "-" || key === "_" ? 1.4 : 1 / 1.4, 0.75, count, lim);
        request();
        return true;
      }
      if (key === "Home") {
        goal = clampView({ count: view.count, right: 0 }, count, lim);
        keyAt = null;
        request();
        return true;
      }
      if (key === "End") {
        reset();
        return true;
      }
      return false;
    },
    visible() {
      const v = inView(view, n());
      return v ? (data.candles.slice(v[0], v[1] + 1) as Candle[]) : [];
    },
    dispose() {
      alive = false;
      cancelAnimationFrame(raf);
      window.clearTimeout(press);
      sized.disconnect();
      themed.disconnect();
      scheme.removeEventListener("change", onScheme);
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onUp);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("touchmove", onTouchMove);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("dblclick", onDouble);
      canvas.removeEventListener("contextmenu", onMenu);
      window.removeEventListener("scroll", forget);
      window.removeEventListener("resize", size);
    },
  };
}

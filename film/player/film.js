/*
 * Ankyra: the film, in the app's palette and type (ankyra.vercel.app): paper and ink, Apfel, red and green only for
 * direction.
 * One line at a time on plain paper, its words rising into place (the last a beat later, one word underlined); the
 * voices full-bleed in black and white, short phrases centred on the speech; the wall on black, then black; the night
 * on the app's chart; the problem in four lines; the mark alone (a candle whose wick ends in an anchor's crown);
 * "Priced by CoinGecko." and the oracle scene, CoinGecko's price written on-chain with the oracle's last pushes as
 * read from devnet (gecko.json); the live app as a card that grows to fill the frame and a camera that moves into
 * it; the proof; "Built on Solana."; the end card.
 * One clock: the soundtrack's own time while it plays, the scrubber's while paused; every scene is a pure function of
 * that time. Scenes, voices, wall, the product's pieces and camera: timeline.json (written by film/tools/timeline6.py,
 * shared with film/audio/score.py). Figures: data.json.
 * Review: space play/pause, arrows step 1 s (shift 5 s), C the cue list; ?t=SECONDS opens paused there.
 */
(async () => {
  const TL = await (await fetch("timeline.json")).json();
  const D = await (await fetch("data.json")).json();
  // (the oracle scene's figures, read once from devnet by film/tools/gecko.mts)
  const G = await fetch("gecko.json").then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const DUR = TL.duration;
  const qs = new URLSearchParams(location.search);
  // (the product's frames come at 3840 x 2160 and, for a screen that shows the film 2,600 pixels across or less, a
  //  phone or a tablet, at 2560 x 1440: shrunk once with care rather than by the browser on every frame (1080p
  //  measures softer on a phone, and these frames do not make it stutter). ?media=full or ?media=small to choose)
  const SMALL = qs.get("media") === "small" || (qs.get("media") !== "full" && Math.max(screen.width, screen.height) * devicePixelRatio <= 2600);
  const stage = document.getElementById("stage");
  const audio = document.getElementById("track");
  const player = document.getElementById("player");
  const NS = "http://www.w3.org/2000/svg";
  const INK = "#17171a", UP = "#066e42", DOWN = "#b52b20", PAPER = "#f6f5f1";
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const lerp = (a, b, u) => a + (b - a) * u;
  const ease = (u) => ((u = clamp(u)) < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);
  const out3 = (u) => 1 - Math.pow(1 - clamp(u), 3);
  const ramp = (t, a, b) => clamp((t - a) / (b - a));
  const el = (tag, cls, parent, html) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html !== undefined) e.innerHTML = html;
    (parent || stage).appendChild(e);
    return e;
  };
  const svg = (tag, attrs, parent) => {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  };
  const place = (e, css) => Object.assign(e.style, { position: "absolute", ...css });
  const money = (v) => (v < 0 ? "−$" : "$") + Math.abs(v).toFixed(2);
  const scenes = (kind) => TL.scenes.filter((s) => s.kind === kind);
  const scene = (id) => TL.scenes.find((s) => s.id === id);
  // (the app's mark, web/src/components/shell/Wordmark.tsx: a candle whose wick ends in an anchor's crown, 12 x 18)
  const MARK = '<svg viewBox="0 0 12 18" fill="currentColor" aria-hidden="true"><rect x="5.25" y="0" width="1.5" height="15"/><rect x="2.25" y="2.2" width="7.5" height="6.2"/><path d="M0.75 11.6A5.25 5.25 0 0 0 11.25 11.6H9.75A3.75 3.75 0 0 1 2.25 11.6Z"/></svg>';
  const layers = [];
  const layer = (a, b, draw, z = 0) => {
    const e = el("div", "layer");
    e.style.zIndex = z;
    layers.push({ a, b, e, draw });
    return e;
  };
  const linear = (t, pts) => {
    for (let i = 1; i < pts.length; i++) if (t <= pts[i][0]) return lerp(pts[i - 1][1], pts[i][1], ramp(t, pts[i - 1][0], pts[i][0]));
    return pts[pts.length - 1][1];
  };
  // videos: one element per file (two for the product recording, so one can wait at its next cut while the other
  // plays); each is used over one or more stretches of the film, [a, b) seconds, starting `seek` seconds in
  const vids = new Map();
  const video = (parent, src) => {
    const v = el("video", "", parent);
    v.src = `media/${src}.mp4`;
    v.muted = true;
    v.playsInline = true;
    v.setAttribute("playsinline", "");
    v.preload = "auto";
    vids.set(v, []);
    return v;
  };
  const use = (v, a, b, seek) => vids.get(v).push({ a, b, seek });

  // ── a line on paper: the words rise into place behind a mask, grey to ink; the last `late` of them a beat later ─────
  for (const s of scenes("beat")) {
    const L = layer(s.from, s.to, (t, l) => {
      l.style.opacity = 1 - ramp(t, s.to - 0.12, s.to);
      ws.forEach((w, i) => {
        const u = out3(ramp(t, w.at, w.at + 0.6));
        w.i.style.transform = `translateY(${(1 - u) * 1.05}em)`;
        // (grey to ink as opacity, not colour: opacity and transform only, nothing repainted per frame)
        w.i.style.opacity = 0.26 + 0.74 * u;
      });
    }, 4);
    L.style.background = PAPER;
    const line = el("div", "beat", L);
    // (units: words, or a phrase that rises and is underlined as one, "moves away.")
    const words = s.units || s.text.split(" ");
    const ws = words.map((word, i) => {
      const m = el("span", "m", line);
      const inner = el("span", "i" + (s.under && (word === s.under || word.replace(/[^\w’']/g, "") === s.under) ? " u" : ""), m);
      inner.textContent = word;
      if (i < words.length - 1) line.appendChild(document.createTextNode(" "));
      const late = i >= words.length - (s.late ?? 1);
      return { i: inner, at: s.from + (late ? 0.42 + 0.06 * (i - (words.length - (s.late ?? 1))) : 0.03 * i) };
    });
  }

  // ── the voices: full-bleed, black and white, the words as they are said, centred ────────────────────────────────────
  // each clip's captions at the height where no footage text is under them (film/tools/
  // captionfix.py: its black and white, and a feathered scrim under each phrase, baked into the clip, so nothing is
  // filtered live); each phrase fades and rises in and fades out (opacity and transform only), white, no glow
  TL.clips.forEach((c) => {
    const a = c.at, b = c.at + c.dur;
    const L = layer(a, b, (t) => {
      const u = t - a;
      caps.forEach((e, i) => {
        const p = c.phrases[i], next = c.phrases[i + 1];
        const vin = out3(ramp(u, p.t, p.t + 0.18));
        const vout = next ? 1 - ramp(u, next.t - 0.08, next.t + 0.04) : 1;
        e.style.opacity = Math.max(0, vin * vout);
        e.style.transform = `translateY(calc(-50% + ${(1 - vin) * 0.16}em))`;
      });
    }, 3);
    L.style.opacity = 1;
    const box = el("div", "voice" + (c.src ? " baked" : ""), L);
    use(video(box, c.src || c.id), a, b, 0);
    const caps = c.phrases.map((p) => {
      const e = el("div", "cap", L);
      e.textContent = p.text;
      if (c.cap_y) e.style.top = `${c.cap_y}px`;
      return e;
    });
  });

  // ── the wall: cards drop onto black, faster and faster, into a dense collage; then black ───────────────────────────
  for (const s of scenes("wall")) {
    const cards = [];
    const L = layer(s.from, s.to, (t) => {
      cards.forEach(({ e, c }) => {
        const u = out3(ramp(t, c.at, c.at + 0.24));
        e.style.opacity = t < c.at ? 0 : 0.2 + 0.8 * u;
        e.style.transform = `rotate(${c.rot}deg) scale(${lerp(1.16, 1, u)})`;
      });
    }, 3);
    L.style.opacity = 1;
    L.style.background = "#000";
    s.cards.forEach((c) => {
      const e = el("div", "wc" + (c.h ? " h" : ""), L);
      place(e, { left: c.x + "px", top: c.y + "px", width: c.w + "px", height: Math.round(c.w * 9 / 16) + "px" });
      if (c.img) el("img", "", e).src = `media/${c.img}`;
      else e.innerHTML = `<b>${c.h}</b><span>${c.o}</span>`;
      cards.push({ e, c });
    });
  }
  for (const s of scenes("black")) layer(s.from, s.to, () => {}, 3).style.cssText += ";opacity:1;background:#000";

  // ── the app's chart: thin candles, a faint grid with mono prices on the right, dashed levels with mono labels ──────
  function chart(parent, { m0, m1, lo, hi, x0 = 140, x1 = 1660, y0 = 300, y1 = 900, step = 5, levels = [] }) {
    const root = svg("svg", { viewBox: "0 0 1920 1080", width: 1920, height: 1080, style: "position:absolute;inset:0" }, parent);
    const X = (m) => x0 + ((m - m0) / (m1 - m0)) * (x1 - x0);
    const Y = (p) => y0 + ((hi - p) / (hi - lo)) * (y1 - y0);
    for (let p = Math.ceil(lo / step) * step; p <= hi; p += step) {
      svg("line", { x1: x0, x2: x1, y1: Y(p), y2: Y(p), stroke: "rgba(23,23,26,.08)", "stroke-width": 1 }, root);
      svg("text", { x: x1 + 18, y: Y(p) + 7, "font-family": "ui-monospace, Menlo, monospace", "font-size": 20, fill: "rgba(23,23,26,.55)" }, root).textContent = p.toFixed(2);
    }
    const lv = levels.map((l) => {
      const g = svg("g", {}, root);
      svg("line", { x1: x0, x2: x1, y1: Y(l.p), y2: Y(l.p), stroke: INK, "stroke-width": 1.6, "stroke-dasharray": "7 6" }, g);
      svg("text", { x: x0, y: Y(l.p) - 12, "font-family": "ui-monospace, Menlo, monospace", "font-size": 20, "letter-spacing": "1.2", fill: "rgba(23,23,26,.72)" }, g).textContent = l.label;
      return g;
    });
    const w = Math.max(2, ((x1 - x0) / (m1 - m0)) * 0.6);
    const candles = [];
    for (const [m, o, h, l, c] of D.bars) {
      if (m < m0 || m > m1) continue;
      const g = svg("g", { opacity: 0 }, root);
      const col = c < o ? DOWN : UP;
      svg("line", { x1: X(m), x2: X(m), y1: Y(h), y2: Y(l), stroke: col, "stroke-width": 1.2 }, g);
      svg("rect", { x: X(m) - w / 2, y: Y(Math.max(o, c)), width: w, height: Math.max(1.2, Math.abs(Y(o) - Y(c))), fill: c < o ? col : PAPER, stroke: col, "stroke-width": 1.2 }, g);
      candles.push({ m, c, g });
    }
    return { X, Y, lv, show: (mt) => candles.forEach((k) => k.g.setAttribute("opacity", k.m <= mt ? 1 : 0)), last: (mt) => candles.filter((k) => k.m <= mt).pop() };
  }
  /** the Trade screen's head: a mono label and the price, large */
  const head = (parent, label) => {
    const h = el("div", "", parent);
    place(h, { left: "140px", top: "120px" });
    el("div", "label", h, label);
    const n = el("div", "num", h);
    n.style.cssText = "font-size:104px;font-weight:700;letter-spacing:-0.05em;margin-top:10px";
    return n;
  };
  const tag = (parent, text, x, y) => {
    const e = el("div", "label", parent, text);
    place(e, { left: x + "px", top: y + "px", color: INK });
    return e;
  };

  // ── the night: liquidated at 20:59, back above by 21:30 ────────────────────────────────────────────────────────────
  for (const s of scenes("night")) {
    const mOf = (t) => linear(t, [[s.from, 0], [s.keys.liq, D.bare.minute], [s.keys.back, D.back.minute], [s.to, 106]]);
    const L = layer(s.from, s.to, (t, l) => {
      l.style.opacity = 1 - ramp(t, s.to - 0.2, s.to);
      const m = mOf(t);
      ch.show(m);
      const k = ch.last(m);
      if (k) price.textContent = k.c.toFixed(2);
      gone.style.opacity = ramp(t, s.keys.liq, s.keys.liq + 0.25);
      back.style.opacity = ramp(t, s.keys.back, s.keys.back + 0.25);
    }, 2);
    L.style.background = PAPER;
    const price = head(L, "SOL/USD · 10 OCT 2025 · ONE-MINUTE CANDLES, UTC · COINBASE");
    const ch = chart(L, { m0: 0, m1: 106, lo: 174, hi: 210, y0: 330, y1: 940, levels: [{ p: D.bare.liquidation, label: `LIQ. 10X LONG ${D.bare.liquidation.toFixed(2)}` }] });
    const gone = tag(L, `LIQUIDATED · $${D.bare.liquidation.toFixed(2)} · ${D.bare.time} UTC`, ch.X(D.bare.minute) + 16, ch.Y(D.bare.liquidation) + 16);
    const backBar = D.bars.find((b) => b[0] === D.back.minute);
    const back = tag(L, `BACK ABOVE BY ${D.back.time}`, ch.X(D.back.minute) + 16, ch.Y(Math.max(backBar ? backBar[2] : D.back.close, D.bare.liquidation)) - 56);
  }

  // ── the mark, alone ────────────────────────────────────────────────────────────────────────────────────────────────
  for (const s of scenes("mark")) {
    const L = layer(s.from, s.to, (t) => {
      const u = out3(ramp(t, s.from, s.from + 0.35));
      const v = ease(ramp(t, s.to - 0.42, s.to));
      m.style.opacity = u * (1 - v);
      m.style.transform = `translate(-50%, -50%) scale(${lerp(0.94, 1, u) * lerp(1, 0.5, v)})`;
    }, 2);
    L.style.cssText += ";opacity:1;background:" + PAPER;
    const m = el("div", "", L, MARK);
    place(m, { left: "50%", top: "50%", height: "300px", color: INK });
    m.firstChild.style.height = "300px";
  }

  // ── CoinGecko: its price written on-chain, and the oracle's last pushes as they were read from devnet ──────────────
  // Left, CoinGecko's SOL price and its own time for it (the newest push); an arrow, "pushed on-chain every minute or
  // two" (the pace measured on devnet); right, the program's PriceOracle account and its last pushes, newest first,
  // each rising in with a tick; at the foot, CoinGecko's attribution. Every figure from gecko.json.
  for (const s of scenes("gecko")) {
    if (!G) continue;
    const utc = (sec) => new Date(sec * 1000).toISOString().slice(11, 19);
    const L = layer(s.from, s.to, (t, l) => {
      l.style.opacity = 1 - ramp(t, s.to - 0.2, s.to);
      left.style.opacity = out3(ramp(t, s.from + 0.05, s.from + 0.55));
      left.style.transform = `translateY(${(1 - out3(ramp(t, s.from + 0.05, s.from + 0.55))) * 24}px)`;
      const a = ease(ramp(t, s.keys.line, s.keys.line + 0.6));
      shaft.style.transform = `scaleX(${a})`;
      head.style.opacity = a >= 0.98 ? 1 : 0;
      say.style.opacity = ramp(t, s.keys.line + 0.3, s.keys.line + 0.7);
      right.style.opacity = ramp(t, s.keys.line + 0.35, s.keys.line + 0.75);
      rows.forEach((r, i) => {
        const u = out3(ramp(t, s.keys.rows[i], s.keys.rows[i] + 0.4));
        r.style.opacity = u * (i === 0 ? 1 : 0.86);
        r.style.transform = `translateY(${(1 - u) * 0.5}em)`;
      });
      credit.style.opacity = ramp(t, s.keys.credit, s.keys.credit + 0.5);
    }, 2);
    L.style.background = PAPER;
    const left = el("div", "", L);
    place(left, { left: "140px", top: "330px", width: "620px" });
    el("div", "label", left, "COINGECKO · SOL/USD");
    const n = el("div", "num", left, G.price.toFixed(2));
    n.style.cssText = "font-size:160px;font-weight:700;letter-spacing:-0.05em;margin-top:18px";
    el("div", "label", left, `UPDATED ${utc(G.publish_time)} UTC`).style.marginTop = "22px";
    const arrow = el("div", "", L);
    place(arrow, { left: "800px", top: "468px", width: "290px", height: "2px" });
    const shaft = el("div", "", arrow);
    place(shaft, { left: 0, top: 0, width: "290px", height: "2px", background: INK, transformOrigin: "left center" });
    const head = el("div", "", arrow, '<svg viewBox="0 0 14 14" width="22" height="22"><path d="M2 1 L12 7 L2 13" fill="none" stroke="#17171a" stroke-width="2"/></svg>');
    place(head, { left: "276px", top: "-10px" });
    const say = el("div", "label", L, "PUSHED ON-CHAIN<br>EVERY MINUTE OR TWO");
    place(say, { left: "790px", top: "376px", width: "310px", textAlign: "center", lineHeight: "1.4" });
    const right = el("div", "", L);
    place(right, { left: "1150px", top: "300px", width: "630px" });
    el("div", "label", right, `SOLANA DEVNET · PRICE ORACLE ${G.oracle.slice(0, 4)}…${G.oracle.slice(-4)}`);
    const list = el("div", "", right);
    list.style.marginTop = "26px";
    const rows = G.pushes.slice(-s.keys.rows.length).reverse().map(([sec, p]) => {
      const r = el("div", "", list, `<span class="label" style="color:${INK};font-size:26px">${utc(sec)}</span><span>${p.toFixed(4)}</span>`);
      r.style.cssText = `display:flex;justify-content:space-between;align-items:baseline;padding:12px 0;font:500 46px/1.15 "Apfel";letter-spacing:-0.015em;font-variant-numeric:tabular-nums;color:${INK};border-top:1px solid rgba(23,23,26,0.16)`;
      return r;
    });
    const credit = el("div", "label", L, "PRICE DATA BY COINGECKO");
    place(credit, { left: 0, right: 0, top: "940px", textAlign: "center" });
  }

  // ── (review cut only) the product's place, until it is captured from Ankyra's own app on devnet ─────────────────────
  for (const s of scenes("pending")) {
    const L = layer(s.from, s.to, (t) => {
      const f = ease(ramp(t, s.from, s.from + 1.4));
      box.style.opacity = ramp(t, s.from, s.from + 0.4);
      box.style.transform = `translate(-50%, -50%) scale(${lerp(0.5, 0.82, f)})`;
    }, 2);
    L.style.cssText += ";opacity:1;background:" + PAPER;
    const box = el("div", "", L);
    place(box, { left: "50%", top: "50%", width: "1920px", height: "1080px", border: "3px dashed rgba(23,23,26,0.32)", borderRadius: "36px", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "34px" });
    el("div", "label", box, "REVIEW CUT · NOT IN THE FILM");
    const w = el("div", "", box, s.what);
    w.style.cssText = `font:400 60px/1.3 "Apfel";letter-spacing:-0.02em;color:${INK};text-align:center;max-width:1400px`;
  }

  // ── the product: the live app as a card that grows to fill the frame, then the camera ──────────────────────────────
  for (const s of scenes("product")) {
    const segs = s.segs;
    const slots = {};
    const L = layer(s.from, s.to, (t) => {
      const f = ease(ramp(t, s.from, s.from + 2.0));
      card.style.opacity = ramp(t, s.from, s.from + 0.5);
      card.style.transform = `scale(${lerp(0.46, 1, f)})`;
      card.style.borderRadius = `${lerp(40, 0, f)}px`;
      card.style.boxShadow = f < 1 ? `0 ${lerp(50, 0, f)}px ${lerp(140, 0, f)}px rgba(23,23,26,${lerp(0.2, 0, f)})` : "none";
      for (const k in slots) slots[k].on = 0;
      segs.forEach((g, i) => {
        if (t < g.a || t >= g.b + 0.001) return;
        const sl = slots[g.key];
        const o = g.fade ? ramp(t, g.a, g.a + g.fade) : 1;
        sl.on = Math.max(sl.on, o);
        sl.e.style.zIndex = i + 1;
        sl.e.style.background = g.paper || PAPER;
        // the camera: keyframes [u, left, top, width] of the frame in the recording's own pixels (s.rec, else the
        // stylesheet's 2560 x 1440). Between two keyframes: the frame's centre moves in a straight line and its width
        // changes evenly in scale, eased in and out (no overshoot); at a keyframe it is exactly that frame. Below the
        // page's foot (the confirmation's frame only) the slot shows the page's paper. (film/tools/timeline5.py renders
        // the camera's moves into the frames themselves, so its keyframes hold the whole frame.)
        const u = g.in + (t - g.a);
        const K = g.cam;
        let p = K[0], q = K[0], e = 0;
        for (let j = 1; j < K.length; j++) if (u >= K[j - 1][0]) { p = K[j - 1]; q = K[j]; e = ease(ramp(u, p[0], q[0])); }
        const W = Math.exp(lerp(Math.log(p[3]), Math.log(q[3]), e));
        const cx = lerp(p[1] + p[3] / 2, q[1] + q[3] / 2, e), cy = lerp(p[2] + (p[3] * 9) / 32, q[2] + (q[3] * 9) / 32, e);
        const k = 1920 / W;
        sl.cam.style.transform = `translate(${-(cx - W / 2) * k}px, ${-(cy - (W * 9) / 32) * k}px) scale(${k})`;
      });
      for (const k in slots) slots[k].e.style.opacity = slots[k].on;
      // the markers: a thin line drawn under a number on screen (its own DOM box, logged in the recording), growing
      // left to right; it lives in the camera's layer, so it moves and zooms with the page
      marks.forEach(({ m, e }) => {
        const g = segs[m.seg];
        const on = t >= g.a && t < g.b + 0.001;
        e.style.display = on ? "" : "none";
        if (on) e.style.width = `${m.rect[2] * out3(ramp(t, m.at, m.at + 0.38))}px`;
        // (a marker under a number that then changes goes as it changes)
        if (on && m.until !== undefined) e.style.opacity = 1 - ramp(t, m.until, m.until + 0.12);
      });
      // the cursor. Its track (film/tools/timeline5.py) is in the stage's pixels, 60 samples a second, already
      // taken through each video frame's own camera; here it is only replayed: [tau, x, y, scale, hand, opacity,
      // ring x, y, radius, width, opacity]
      let cur = null;
      for (const g of segs) if (g.cursor && t >= g.a && t < g.b) cur = g.cursor[Math.max(0, Math.min(g.cursor.length - 1, Math.floor((t - g.a) * 60 + 1e-6)))];
      cursor.style.display = cur && cur[5] > 0.001 && !noCursor ? "" : "none";
      ring.style.display = cur && cur[10] > 0.001 && !noCursor ? "" : "none";
      if (cur) {
        const [, x, y, k, hand, o, rx, ry, rr, rw, ro] = cur;
        cursor.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
        cursor.style.opacity = o;
        arrow.style.display = hand ? "none" : "";
        handEl.style.display = hand ? "" : "none";
        Object.assign(ring.style, { left: `${rx - rr}px`, top: `${ry - rr}px`, width: `${2 * rr}px`, height: `${2 * rr}px`, borderWidth: `${rw}px`, opacity: ro * o });
      }
    }, 2);
    L.style.opacity = 1;
    L.style.background = PAPER;
    const card = el("div", "card3", L);
    segs.forEach((g) => {
      g.key = g.src + ":" + g.player;
      if (!slots[g.key]) {
        const e = el("div", "slot", card);
        const cam = el("div", "cam", e);
        const v = video(cam, g.src + (s.rec && s.rec[0] === 3840 && SMALL ? "@2560" : ""));
        // (the recording's own pixel size, when the timeline gives it: 3840 x 2160 for frames rendered by Chrome; else
        //  the stylesheet's 2560 x 1440)
        if (s.rec) for (const x of [cam, v]) Object.assign(x.style, { width: `${s.rec[0]}px`, height: `${s.rec[1]}px` });
        slots[g.key] = { e, cam, v, on: 0 };
      }
      use(slots[g.key].v, g.a, g.b, g.in);
    });
    const marks = (s.marks || []).map((m) => {
      const e = el("div", "", slots[segs[m.seg].key].cam);
      place(e, { left: `${m.rect[0]}px`, top: `${m.rect[1] + m.rect[3] + (m.gap ?? 3)}px`, height: `${m.h ?? 3}px`, width: "0px", background: INK });
      return { m, e };
    });
    // the cursor: an arrow, a pointing hand over what can be clicked; drawn in the page's CSS pixels with its
    // point at the origin, scaled by the camera; and the ring a click leaves. Ink and paper only. ?cursor=0 hides it
    const cursor = el("div", "cursor", card);
    cursor.innerHTML =
      '<svg class="c-arrow" viewBox="-1 -1 14 22" width="14" height="22"><path d="M0 0 L0 17.2 L4.1 13.3 L6.9 19.6 L9.9 18.3 L7.1 12.1 L12.6 12.1 Z" fill="#17171a" stroke="#fff" stroke-width="1.3" stroke-linejoin="round"/></svg>' +
      '<svg class="c-hand" viewBox="-6.5 -1 18 24" width="18" height="24"><path d="M-1.5 10.5 V1.6 A1.5 1.5 0 0 1 1.5 1.6 V8 A1.5 1.5 0 0 1 4.5 8.4 V9.2 A1.5 1.5 0 0 1 7.5 9.6 V10.4 A1.4 1.4 0 0 1 10.3 10.8 V15.5 C10.3 19.5 8.1 22 4.5 22 H3 C1.1 22 -0.1 21.2 -1.2 19.6 L-4.6 14.6 A1.4 1.4 0 0 1 -2.4 12.9 L-1.5 14 Z" fill="#17171a" stroke="#fff" stroke-width="1.2" stroke-linejoin="round"/><path d="M1.5 8.6 V12.2 M4.5 9.2 V12.4 M7.5 10.2 V12.6" stroke="#fff" stroke-width="0.9" stroke-linecap="round" fill="none"/></svg>';
    const arrow = cursor.querySelector(".c-arrow"), handEl = cursor.querySelector(".c-hand");
    const ring = el("div", "c-ring", card);
    const noCursor = qs.get("cursor") === "0";
  }

  // ── the proof: the same night, with the ticket's protection (its term from data.json), to 23:40 ────────────────────
  for (const s of scenes("proof")) {
    const L = layer(s.from, s.to, (t, l) => {
      l.style.opacity = ramp(t, s.from, s.from + 0.35) * (1 - ramp(t, s.to - 0.2, s.to));
      const m = linear(t, [[s.from + 0.3, 5], [s.keys.result - 0.3, D.end.minute]]);
      ch.show(m);
      const k = ch.last(m);
      if (k) price.textContent = k.c.toFixed(2);
      gone.style.opacity = m >= D.bare.minute ? 1 : 0;
      res.style.opacity = ramp(t, s.keys.result, s.keys.result + 0.4);
    }, 2);
    L.style.background = PAPER;
    const price = head(L, "SOL/USD · 10 OCT 2025 · 20:00 TO 23:40 UTC · COINBASE");
    const ch = chart(L, { m0: 0, m1: D.end.minute, lo: 158, hi: 210, x0: 140, x1: 1280, y0: 330, y1: 940, step: 10, levels: [
      { p: D.bare.liquidation, label: `LIQ. WITHOUT PROTECTION ${D.bare.liquidation.toFixed(2)}` },
      { p: D.protection.liquidation, label: `LIQ. WITH ${D.protection.hours}-HOUR PROTECTION ${D.protection.liquidation.toFixed(2)}` },
    ] });
    const gone = tag(L, `WITHOUT: LIQUIDATED ${D.bare.time}`, ch.X(D.bare.minute) + 16, ch.Y(D.bare.liquidation) + 16);
    const res = el("div", "", L, `<div class="label" style="color:${INK}">${D.protection.hours}-HOUR PROTECTION · $${D.protection.cost.toFixed(2)}</div><div class="row" style="position:static;margin-top:18px">Still open at ${D.end.time}</div><div class="num" style="font-size:120px;font-weight:700;letter-spacing:-0.05em;margin-top:14px;color:${UP}">+${money(D.held.result)}</div>`);
    place(res, { left: "1420px", top: "420px", width: "420px" });
  }

  // ── Built on Solana, then the end card ─────────────────────────────────────────────────────────────────────────────
  for (const s of scenes("built")) {
    const L = layer(s.from, s.to, (t) => {
      main.style.opacity = out3(ramp(t, s.from, s.from + 0.4));
      sub.style.opacity = ramp(t, s.from + 0.6, s.from + 1.1);
    }, 2);
    L.style.cssText += ";opacity:1;background:" + PAPER;
    const main = el("div", "beat", L, "Built on Solana.");
    main.style.top = "500px";
    const sub = el("div", "sub", L, "Order books on-chain · CoinGecko prices on-chain · one transaction");
    place(sub, { left: 0, right: 0, top: "600px", textAlign: "center" });
  }
  for (const s of scenes("end")) {
    const L = layer(s.from, s.to + 1, (t) => {
      word.style.opacity = out3(ramp(t, s.from, s.from + 0.45));
      line.style.opacity = ramp(t, s.keys.tag, s.keys.tag + 0.5);
      url.style.opacity = ramp(t, s.keys.tag + 0.2, s.keys.tag + 0.7);
    }, 2);
    L.style.cssText += ";opacity:1;background:" + PAPER;
    const word = el("div", "wordmark", L, `${MARK}<span>ANKYRA</span>`);
    place(word, { left: 0, right: 0, top: "380px" });
    const line = el("div", "tagline", L, "Perps that hold through the wick.");
    place(line, { left: 0, right: 0, top: "640px" });
    const url = el("div", "url", L, "ankyra.vercel.app<br><span class=\"label\" style=\"font-size:20px\">Price data by CoinGecko</span>");
    place(url, { left: 0, right: 0, top: "748px", lineHeight: "1.9" });
  }

  // ── the clock ────────────────────────────────────────────────────────────────────────────────────────────────────
  const scrub = document.getElementById("scrub");
  scrub.max = DUR;
  const timeEl = document.getElementById("time");
  const playBtn = document.getElementById("play");
  const fmt = (x) => `${Math.floor(x / 60)}:${String(Math.floor(x % 60)).padStart(2, "0")}`;
  let paused = true;
  let tHold = Number(qs.get("t") || 0);
  // The film runs on its sound track's time, but a phone's browser can report that time in coarse
  // steps, and everything drawn from it then moves in steps. So between reports the time runs on the display's own
  // clock, pulled 5% a frame toward the sound's, and snapped to it after a seek, a stall or a jump of over 80 ms
  let clockA = 0, clockP = 0;
  const now = () => {
    if (paused) return tHold;
    const a = audio.currentTime, p = performance.now();
    const ext = clockA + (p - clockP) / 1000;
    if (!clockP || Math.abs(a - ext) > 0.08) {
      clockA = a;
      clockP = p;
      return a;
    }
    clockA = ext + (a - ext) * 0.05;
    clockP = p;
    return clockA;
  };
  function render(t) {
    for (const L of layers) {
      const on = t >= L.a && t < L.b;
      L.e.style.display = on ? "" : "none";
      if (on) L.draw(t, L.e);
    }
    for (const [v, list] of vids) {
      const cur = list.find((x) => t >= x.a && t < x.b);
      if (!cur) {
        if (!v.paused) v.pause();
        // (waiting: already at the next stretch's first frame, so the cut to it is instant)
        const next = list.filter((x) => x.a > t).sort((p, q) => p.a - q.a)[0];
        // (once per cut: a video whose first frame is not at exactly 0 s never reaches it, and seeking it again on
        //  every frame keeps a hidden clip decoding the whole time: 8,896 frames decoded for a 40-frame clip)
        if (next && v.readyState > 0 && v.dataset.cued !== String(next.a) && Math.abs(v.currentTime - next.seek) > 0.02) {
          v.dataset.cued = String(next.a);
          v.currentTime = next.seek;
        }
        // (a video that has not played yet starts slowly on a phone: 0.8 s before its cut it is started, hidden,
        //  and wound back to its first frame, so its decoder is warm when it comes on)
        if (next && !paused && next.a - t < 0.8 && v.dataset.primed !== String(next.a)) {
          v.dataset.primed = String(next.a);
          v.play().then(() => { v.pause(); v.currentTime = next.seek; }).catch(() => {});
        }
        continue;
      }
      const want = clamp(t - cur.a + cur.seek, 0, (v.duration || 99) - 0.05);
      if (paused) {
        if (!v.paused) v.pause();
        if (Math.abs(v.currentTime - want) > 0.04) v.currentTime = want;
      } else {
        if (v.paused && want < (v.duration || 99) - 0.06) v.play().catch(() => {});
        if (Math.abs(v.currentTime - want) > 0.25) v.currentTime = want;
      }
    }
    scrub.value = t;
    timeEl.textContent = `${fmt(t)} / ${fmt(DUR)}`;
  }
  function fit() {
    stage.style.transform = `scale(${document.getElementById("frame").clientWidth / 1920})`;
  }
  addEventListener("resize", fit);
  fit();
  const marks = document.getElementById("marks");
  for (const s of TL.scenes) if (s.kind !== "beat" || s.text.startsWith("Right") || s.text.startsWith("The price")) el("i", "", marks).style.left = (s.from / DUR) * 100 + "%";
  function play() {
    if (now() >= DUR - 0.05) tHold = 0;
    audio.currentTime = tHold;
    paused = false;
    playBtn.textContent = "Pause";
    audio.play().catch(() => {});
  }
  function pause() {
    tHold = audio.currentTime;
    paused = true;
    audio.pause();
    playBtn.textContent = "Play";
  }
  function seek(t) {
    t = clamp(t, 0, DUR);
    tHold = t;
    audio.currentTime = t;
    render(t);
  }
  audio.addEventListener("ended", () => { pause(); tHold = DUR; });
  playBtn.onclick = () => (paused ? play() : pause());
  scrub.oninput = () => seek(Number(scrub.value));
  document.getElementById("go").onclick = () => {
    document.getElementById("start").classList.add("gone");
    play();
  };
  document.getElementById("frame").onclick = () => {
    player.classList.add("show");
    clearTimeout(window.__hide);
    window.__hide = setTimeout(() => player.classList.remove("show"), 2500);
  };
  document.getElementById("full").onclick = async () => {
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    } else if (player.requestFullscreen || player.webkitRequestFullscreen) {
      try {
        await (player.requestFullscreen || player.webkitRequestFullscreen).call(player);
        screen.orientation?.lock?.("landscape").catch(() => {});
      } catch {
        player.classList.toggle("full");
      }
    } else player.classList.toggle("full");
    setTimeout(fit, 200);
  };
  document.addEventListener("fullscreenchange", () => setTimeout(fit, 100));
  addEventListener("keydown", (e) => {
    if (e.key === " ") { e.preventDefault(); paused ? play() : pause(); }
    if (e.key === "ArrowRight") seek(now() + (e.shiftKey ? 5 : 1));
    if (e.key === "ArrowLeft") seek(now() - (e.shiftKey ? 5 : 1));
    if (e.key === "c" || e.key === "C") alert(TL.scenes.map((s) => `${fmt(s.from)}  ${s.kind === "beat" ? s.text : s.id}`).join("\n"));
  });
  if (qs.has("t")) document.getElementById("start").classList.add("gone");
  window.__film = { render, seek, DUR };
  (function loop() {
    render(now());
    requestAnimationFrame(loop);
  })();
})();

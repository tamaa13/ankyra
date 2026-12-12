import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DESKTOP,
  DIVE,
  MOBILE,
  OPENING,
  REST,
  along,
  frameAt,
  landing,
  loadOrder,
  nearest,
  place,
  pointAt,
  srcOf,
  storyAt,
  windowed,
} from "./film";

test("film: an opening of 36 frames (18 on a phone), then the first cut from its 20:59 frame on", () => {
  assert.equal(DESKTOP.frames, 133);
  assert.equal(DESKTOP.open, 36);
  assert.equal(MOBILE.frames, 67);
  assert.equal(MOBILE.open, 18);
  // the opening ends at the same progress in both sets, on a whole frame
  assert.equal(REST, 36 / 132);
  assert.equal(MOBILE.open / (MOBILE.frames - 1), REST);
  assert.equal(frameAt(DESKTOP, REST), 36);
  assert.equal(frameAt(MOBILE, REST), 18);
  assert.equal(srcOf(DESKTOP, 7), "/hero/film/d/007.webp");
  assert.equal(srcOf(MOBILE, 27), "/hero/film/m/027.webp");
});

test("story: scroll dives first, then plays the film; the film waits on its first frame until the dive is done", () => {
  assert.deepEqual(storyAt(0), { dive: 0, film: 0 });
  assert.deepEqual(storyAt(-1), { dive: 0, film: 0 });
  assert.equal(storyAt(DIVE / 2).dive, 0.5);
  assert.equal(storyAt(DIVE / 2).film, 0);
  assert.deepEqual(storyAt(DIVE), { dive: 1, film: 0 });
  assert.ok(Math.abs(storyAt(DIVE + OPENING).film - REST) < 1e-12);
  assert.deepEqual(storyAt(1), { dive: 1, film: 1 });
  assert.deepEqual(storyAt(2), { dive: 1, film: 1 });
  // neither ever runs backwards
  let d = -1;
  let f = -1;
  for (let k = 0; k <= 200; k += 1) {
    const s = storyAt(k / 200);
    assert.ok(s.dive >= d && s.film >= f);
    d = s.dive;
    f = s.film;
  }
});

test("film: the opening is fetched first and whole enough to play, then every 4th of the rest, then what is left", () => {
  const o = loadOrder(DESKTOP);
  assert.equal(o[0], 0);
  assert.deepEqual(o.slice(1, 4), [2, 4, 6]);
  assert.equal(new Set(o).size, 133, "every frame once");
  assert.equal(o.length, 133);
  const upTo = o.indexOf(1); // the first frame that is not part of a coarse pass
  const coarse = o.slice(0, upTo);
  assert.ok(coarse.includes(36) && coarse.includes(132) && coarse.includes(40));
  assert.ok(coarse.every((i) => i === 132 || (i <= 36 ? i % 2 === 0 : (i - 36) % 4 === 0)));
  assert.equal(new Set(loadOrder(MOBILE)).size, 67);
});

test("film: a frame not fetched yet shows its nearest neighbour", () => {
  const loaded: (true | undefined)[] = [];
  loaded[54] = true;
  loaded[62] = true;
  assert.equal(nearest(loaded, 54), 54);
  assert.equal(nearest(loaded, 57), 54);
  assert.equal(nearest(loaded, 59), 62);
  assert.equal(nearest([], 10), null);
});

test("film: the first frame covers the whole stage, whatever its shape; later frames take their usual place", () => {
  for (const [W, H] of [
    [1440, 900],
    [1920, 1080],
    [1280, 720],
    [1000, 1200],
  ] as const) {
    const a = place(DESKTOP, W, H, 0);
    assert.ok(a.x <= 0.5 && a.y <= 0.5, `covers ${W}x${H} from the top left`);
    assert.ok(
      a.x + DESKTOP.w * a.scale >= W - 0.5 && a.y + DESKTOP.h * a.scale >= H - 0.5,
      `covers ${W}x${H} to the bottom right`,
    );
  }
  const m = place(MOBILE, 390, 844, 0);
  assert.ok(m.x <= 0.5 && m.y <= 0.5 && m.x + MOBILE.w * m.scale >= 389.5 && m.y + MOBILE.h * m.scale >= 843.5);
  // at the end of the opening: the frame fills the height and sits right of centre, for the captions on the left
  const r = place(DESKTOP, 1440, 900, REST);
  assert.ok(Math.abs(r.scale - 0.9) < 1e-9);
  assert.ok(Math.abs(r.y) < 1e-9);
  assert.ok(Math.abs(r.x - 0.24 * 1440) < 1e-6);
  // and at the end of the film it is back in the middle
  assert.ok(Math.abs(place(DESKTOP, 1440, 900, 1).x) < 1e-9);
  // a narrow, tall window: the whole object still fits across at the end
  const n = place(DESKTOP, 900, 1000, 1);
  assert.ok(n.scale < 1000 / DESKTOP.h);
  assert.ok(0.62 * DESKTOP.w * n.scale <= 900);
  // on a phone, after the opening: the frame fills the width and sits low
  const p = place(MOBILE, 390, 844, REST);
  assert.ok(Math.abs(p.x) < 1e-6);
  assert.ok(Math.abs(p.scale - 390 / 720) < 1e-9);
  assert.ok(p.y > 844 * 0.25, "the top is left for the words");
  assert.ok(p.y + MOBILE.h * p.scale <= 844);
});

test("dive: it lands on the candle as the film's first frame shows it, its wick a third of that frame and its tip out of sight", () => {
  for (const [set, W, H] of [
    [DESKTOP, 1440, 900],
    [DESKTOP, 1920, 1080],
    [MOBILE, 390, 844],
  ] as const) {
    const p = place(set, W, H, 0);
    const L = landing(set, W, H);
    assert.ok(Math.abs(L.wick - 0.33 * set.w * p.scale) < 1, "the wick is a third of the frame's width");
    assert.ok(Math.abs(L.x - W / 2) < 1, "in the middle of the stage");
    assert.ok(L.y > 0 && L.y < H, "the body's lower edge is on screen");
    const tip = pointAt(set, "wick", 0, p)!;
    assert.ok(
      tip.y > H,
      "the wick's tip is below the screen: the page's own candle, drawn to another price scale, is not caught out",
    );
  }
});

test("film: the labels follow the object, and the low is not labelled before it is there", () => {
  const p = place(DESKTOP, 1600, 1000, 1);
  assert.equal(pointAt(DESKTOP, "low", 36, p), null);
  const low = pointAt(DESKTOP, "low", 132, p)!;
  const steel = pointAt(DESKTOP, "steel", 132, p)!;
  const glass = pointAt(DESKTOP, "glass", 132, p)!;
  assert.ok(steel.y > low.y, "the steel is under the low: the gap is on screen");
  assert.ok(glass.y < low.y, "the glass is above it");
  assert.ok(Math.abs(steel.x - low.x) < 8, "straight under it");
});

test("film: easing between keys and fade windows", () => {
  assert.equal(
    along(
      [
        [0, 1],
        [1, 3],
      ],
      -1,
    ),
    1,
  );
  assert.equal(
    along(
      [
        [0, 1],
        [1, 3],
      ],
      0.5,
    ),
    2,
  );
  assert.equal(
    along(
      [
        [0, 1],
        [1, 3],
      ],
      2,
    ),
    3,
  );
  assert.equal(windowed(0.5, 0.4, 0.6), 1);
  assert.equal(windowed(0.3, 0.4, 0.6), 0);
  assert.equal(windowed(0.7, 0.4, 0.6), 0);
});

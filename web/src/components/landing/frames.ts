// The film's frames in the browser, kept so that playing them is never choppy and never heavy:
//   - every frame's file is fetched once, in the order film.ts gives (they are small: about 3 MB in all), and kept
//     compressed;
//   - only the frames around where the film is are kept decoded (createImageBitmap decodes off the main thread): more
//     of them the way the film is going, a few behind; the rest are released. A decoded 1600x1000 frame is about
//     6.4 MB, so the whole film is never decoded at once;
//   - the player asks how far it may go (reach): it only moves through frames that are decoded, in order. If scroll
//     runs ahead of that, the film holds on a frame until the next ones are ready. It never skips to a far frame.

import { loadOrder, srcOf, type FilmSet } from "./film";

export type Window = { ahead: number; behind: number };

export class FrameStore {
  private blobs: (Blob | undefined)[] = [];
  private bitmaps = new Map<number, ImageBitmap>();
  private decoding = new Set<number>();
  private started = false;
  private dead = false;
  private centre = 0;
  private dir: 1 | -1 = 1;

  constructor(
    readonly set: FilmSet,
    private readonly win: Window,
    /** called when a frame that was asked for has been decoded */
    private readonly onFrame: () => void,
  ) {}

  /** fetch every frame's file, a few at a time */
  start() {
    if (this.started || this.dead) return;
    this.started = true;
    const order = loadOrder(this.set);
    const tries = new Map<number, number>();
    let next = 0;
    const pump = () => {
      if (this.dead) return;
      const i = order[next++];
      if (i === undefined) return;
      fetch(srcOf(this.set, i))
        .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
        .then((b) => {
          if (this.dead) return;
          this.blobs[i] = b;
          this.fill();
        })
        .catch(() => {
          // a frame that did not arrive is asked for again, twice at most, after the others
          const n = (tries.get(i) ?? 0) + 1;
          tries.set(i, n);
          if (n <= 2) order.push(i);
        })
        .finally(pump);
    };
    for (let k = 0; k < 6; k += 1) pump();
  }

  get fetching() {
    return this.started;
  }

  get(i: number): ImageBitmap | undefined {
    return this.bitmaps.get(i);
  }

  /** the film is at frame `i`, going `dir`: keep the frames around it decoded and release the others */
  want(i: number, dir: 1 | -1) {
    this.centre = Math.min(this.set.frames - 1, Math.max(0, Math.round(i)));
    this.dir = dir;
    const [lo, hi] = this.range();
    for (const [k, bm] of this.bitmaps) {
      // (a little slack past the window, so a change of direction does not throw away what is about to be needed)
      if (k < lo - 4 || k > hi + 4) {
        bm.close();
        this.bitmaps.delete(k);
      }
    }
    this.fill();
  }

  /**
   * How far the film may go from `from` toward `to` (both in frames, fractional): through frames that are decoded,
   * in order, and no further. Drawing a fractional frame needs the frame under it and the one over it.
   */
  reach(from: number, to: number): number {
    const last = this.set.frames - 1;
    const a = Math.min(last, Math.max(0, from));
    const b = Math.min(last, Math.max(0, to));
    if (b >= a) {
      let k = Math.floor(a);
      if (!this.bitmaps.has(k)) return a;
      while (k < last && k < Math.ceil(b) && this.bitmaps.has(k + 1)) k += 1;
      return Math.min(b, k);
    }
    let k = Math.ceil(a);
    if (!this.bitmaps.has(k)) return a;
    while (k > 0 && k > Math.floor(b) && this.bitmaps.has(k - 1)) k -= 1;
    return Math.max(b, k);
  }

  dispose() {
    this.dead = true;
    for (const bm of this.bitmaps.values()) bm.close();
    this.bitmaps.clear();
    this.blobs = [];
  }

  private range(): [number, number] {
    const last = this.set.frames - 1;
    const fwd = this.dir > 0 ? this.win.ahead : this.win.behind;
    const back = this.dir > 0 ? this.win.behind : this.win.ahead;
    return [Math.max(0, this.centre - back), Math.min(last, this.centre + fwd)];
  }

  /** decode what the window is missing, nearest the film first, a few at a time */
  private fill() {
    if (this.dead) return;
    const [lo, hi] = this.range();
    const missing: number[] = [];
    for (let k = lo; k <= hi; k += 1)
      if (!this.bitmaps.has(k) && !this.decoding.has(k) && this.blobs[k]) missing.push(k);
    // (the way the film is going first, then nearest)
    missing.sort(
      (x, y) =>
        Math.abs(x - this.centre) -
        (Math.sign(x - this.centre) === this.dir ? 0.5 : 0) -
        (Math.abs(y - this.centre) - (Math.sign(y - this.centre) === this.dir ? 0.5 : 0)),
    );
    for (const k of missing) {
      if (this.decoding.size >= 4) break;
      this.decoding.add(k);
      createImageBitmap(this.blobs[k]!)
        .then((bm) => {
          const [l, h] = this.range();
          if (this.dead || k < l - 4 || k > h + 4) bm.close();
          else {
            this.bitmaps.set(k, bm);
            this.onFrame();
          }
        })
        .catch(() => {
          this.blobs[k] = undefined;
        })
        .finally(() => {
          this.decoding.delete(k);
          this.fill();
        });
    }
  }
}

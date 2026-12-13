/**
 * A map whose entries go stale: reads take a maximum age, and entries older than `keepMs` are dropped (swept at most
 * once per `keepMs`, on write). Without the sweep, a cache keyed by account would keep every market ever listed.
 */
export class TtlCache<V> {
  private readonly entries = new Map<string, { at: number; value: V }>();
  private readonly keepMs: number;
  private readonly now: () => number;
  private sweptAt = 0;

  constructor(keepMs: number, now: () => number = Date.now) {
    this.keepMs = keepMs;
    this.now = now;
  }

  /** The entry if it was written less than `maxAgeMs` ago. */
  get(key: string, maxAgeMs: number): { value: V } | undefined {
    const e = this.entries.get(key);
    return e && this.now() - e.at < maxAgeMs ? { value: e.value } : undefined;
  }

  set(key: string, value: V): void {
    this.entries.set(key, { at: this.now(), value });
    this.sweep();
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  get size(): number {
    return this.entries.size;
  }

  private sweep(): void {
    const t = this.now();
    if (t - this.sweptAt < this.keepMs) return;
    this.sweptAt = t;
    for (const [k, e] of this.entries) if (t - e.at >= this.keepMs) this.entries.delete(k);
  }
}

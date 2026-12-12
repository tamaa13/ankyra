/**
 * Host sleep (e.g. a laptop on battery): pooled RPC sockets die while the machine sleeps,
 * and after the wake every call failed ("fetch failed") for ~3 min, so the MM placed nothing.
 * Node's timers run on a clock that stops while the host sleeps, the wall clock does not: an
 * interval that sees the wall clock jump well past its period means the process was suspended.
 * The service then exits, and the supervisor (scripts/svc-run.sh) restarts it 5 s later with fresh
 * connections and state. Active only under the supervisor (SVC_NAME set).
 */
export const SLEEP_JUMP_SEC = 60;

export function sleepJumped(
  prevWallMs: number,
  nowWallMs: number,
  everyMs: number,
  thresholdSec = SLEEP_JUMP_SEC,
): boolean {
  return nowWallMs - prevWallMs - everyMs > thresholdSec * 1000;
}

export function guardSleep(
  log: { warn(msg: string, data?: Record<string, unknown>): void },
  opts: { everyMs?: number; thresholdSec?: number; onJump?: (gapSec: number) => void; force?: boolean } = {},
): () => void {
  if (!opts.force && !process.env.SVC_NAME) return () => {};
  const every = opts.everyMs ?? 5_000;
  let last = Date.now();
  const t = setInterval(() => {
    const now = Date.now();
    if (sleepJumped(last, now, every, opts.thresholdSec)) {
      const gapSec = Math.round((now - last) / 1000);
      log.warn("host slept (wall clock jumped): exiting for a clean restart with fresh connections", { gapSec });
      (opts.onJump ?? (() => process.exit(75)))(gapSec);
    }
    last = now;
  }, every);
  t.unref?.();
  return () => clearInterval(t);
}

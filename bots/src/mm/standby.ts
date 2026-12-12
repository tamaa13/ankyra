/**
 * MM failover: a standby MM quotes only while the primary looks dead.
 *
 * Heartbeat: the primary requotes its perps at least every HEARTBEAT_SEC, and every requote gives
 * its resting perp orders new order ids, so the set of the primary's perp order ids changes at
 * least that often. With program v0.5 order expiry, the primary's orders' expires_at replaces this.
 *
 *   take over   no change in the primary's perp order ids for STALE_SEC (or no orders at all)
 *   step down   the ids change again after we took over (the primary is back)
 */
export const HEARTBEAT_SEC = 60;
export const STALE_SEC = 120;

export interface StandbyState {
  active: boolean;
  lastIds: string;
  lastChange: number;
  /** When we took over (the primary's ids at that moment are its stale leftovers). */
  since?: number;
}

export function newStandbyState(now: number): StandbyState {
  // Give the primary a full STALE_SEC from our start before judging it.
  return { active: false, lastIds: "", lastChange: now };
}

export type StandbyEvent = "take-over" | "step-down" | null;

export function standbyStep(
  s: StandbyState,
  primaryOrderIds: readonly string[],
  now: number,
  staleSec = STALE_SEC,
): StandbyEvent {
  const ids = primaryOrderIds.join(",");
  const changed = ids !== s.lastIds;
  if (changed) {
    s.lastIds = ids;
    if (ids) s.lastChange = now;
  }
  if (!s.active && now - s.lastChange >= staleSec) {
    s.active = true;
    s.since = now;
    return "take-over";
  }
  if (s.active && changed && ids && now > (s.since ?? 0)) {
    s.active = false;
    delete s.since;
    return "step-down";
  }
  return null;
}

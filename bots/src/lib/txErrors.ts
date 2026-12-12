/**
 * Hot-hot keepers: two keepers may run at once (on two machines). Every keeper action
 * is idempotent on-chain, so the slower one's attempt fails, almost always in preflight simulation
 * (no fee). These errors mean "another keeper already did it": they are logged as such and the
 * step backs off, instead of being reported as failures.
 */
export const ALREADY_DONE: Readonly<Record<number, string>> = {
  6008: "AlreadySettled",
  6019: "NotLiquidatable",
  6028: "FundingTooEarly",
  6029: "RollNotAllowed", // the leg already moved (rolled) or the opt-in is gone
  6033: "NotBankrupt",
  6034: "AccountHealthy",
  6020: "OrderNotFound", // v0.5 prune_expired: nothing left to prune (another keeper pruned it)
  3012: "AccountNotInitialized", // Anchor: the market was already closed
  3007: "AccountClosed", // Anchor AccountOwnedByWrongProgram: a closed account reverts to the System Program (seen live)
};

/** The custom program error code in a send error (preflight "0x…" or on-chain {"Custom":n}). */
export function programErrorCode(e: unknown): number | null {
  const msg = e instanceof Error ? e.message : String(e);
  const j = /"Custom"\s*:\s*(\d+)/.exec(msg);
  if (j) return Number(j[1]);
  const h = /custom program error: 0x([0-9a-f]+)/i.exec(msg);
  if (h) return parseInt(h[1]!, 16);
  const a = /Error Number: (\d+)/.exec(msg);
  return a ? Number(a[1]) : null;
}

/** Why this error means the action was already done (by another keeper), or null. */
export function alreadyDone(e: unknown): string | null {
  const msg = e instanceof Error ? e.message : String(e);
  if (/already in use/i.test(msg)) return "AccountAlreadyExists"; // init_market for a market that exists
  const code = programErrorCode(e);
  return code !== null ? (ALREADY_DONE[code] ?? null) : null;
}

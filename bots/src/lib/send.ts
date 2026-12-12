/**
 * Idempotent transaction sending (a retry once doubled a devnet position).
 *
 * The rules:
 *   1. Sign ONCE. Every retry re-sends the SAME signed bytes, so the network dedupes by signature.
 *   2. Never rebuild/re-sign while the original could still land. A rebuild is only safe after
 *      the original's blockhash has expired (block height > lastValidBlockHeight) AND its
 *      signature status is still unknown: that is TxExpiredError.
 *   3. A 429/network error on send or on confirm is NOT a failure: keep polling the signature.
 *   4. A preflight rejection on a re-send may mean the first copy already landed: check the
 *      signature status before declaring TxFailedError.
 *
 * The RPC calls are injected (SendDeps) so this logic is unit-tested without a cluster.
 */
import type { Connection, Keypair, Transaction } from "@solana/web3.js";
import { utils } from "@anchor-lang/core";

export class TxExpiredError extends Error {
  readonly signature: string;
  constructor(signature: string) {
    super(`transaction ${signature} expired without landing (safe to rebuild)`);
    this.name = "TxExpiredError";
    this.signature = signature;
  }
}
export class TxFailedError extends Error {
  readonly signature: string;
  readonly detail: string;
  constructor(signature: string, detail: string) {
    super(`transaction ${signature} failed: ${detail}`);
    this.name = "TxFailedError";
    this.signature = signature;
    this.detail = detail;
  }
}

export interface SigStatus {
  err: unknown;
  confirmationStatus?: string | null;
}
export interface SendDeps {
  /** sendRawTransaction (may route through several RPCs); may throw. */
  send(raw: Buffer): Promise<unknown>;
  getStatus(signature: string): Promise<SigStatus | null>;
  blockHeight(): Promise<number>;
  sleep?(ms: number): Promise<void>;
}
export interface SendOpts {
  /** Re-send the same bytes this often while unconfirmed. */
  resendEveryMs?: number;
  pollMs?: number;
}

const TRANSIENT =
  /429|Too Many|rate limit|fetch failed|ECONN|ETIMEDOUT|EAI_AGAIN|socket|network|timed? ?out|502|503|504/i;
const ALREADY = /already been processed|AlreadyProcessed/i;

export function isTransient(e: unknown): boolean {
  return TRANSIENT.test(e instanceof Error ? e.message : String(e));
}

/** Send `raw` (already signed, signature `signature`) until it is confirmed, fails, or expires. */
export async function sendAndConfirmIdempotent(
  raw: Buffer,
  signature: string,
  lastValidBlockHeight: number,
  d: SendDeps,
  opts: SendOpts = {},
): Promise<string> {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const resendEvery = opts.resendEveryMs ?? 2000;
  const pollMs = opts.pollMs ?? 1000;
  let lastSend = -Infinity;
  let clock = 0; // virtual ms, advanced by our own sleeps (keeps tests deterministic)
  let preflightError: string | null = null;
  for (;;) {
    if (clock - lastSend >= resendEvery) {
      lastSend = clock;
      try {
        await d.send(raw);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (!ALREADY.test(msg) && !isTransient(e)) preflightError = msg; // decide after a status check
      }
    }
    let st: SigStatus | null = null;
    try {
      st = await d.getStatus(signature);
    } catch (e) {
      if (!isTransient(e)) throw e;
    }
    if (st) {
      if (st.err) throw new TxFailedError(signature, JSON.stringify(st.err));
      if (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized") return signature;
    } else if (preflightError) {
      // Rejected in preflight and not seen on chain: it did not land.
      throw new TxFailedError(signature, preflightError);
    }
    let h: number | null = null;
    try {
      h = await d.blockHeight();
    } catch (e) {
      if (!isTransient(e)) throw e;
    }
    if (h !== null && h > lastValidBlockHeight && !st) {
      // One last look: it may have landed in the final slots.
      const last = await d.getStatus(signature).catch(() => null);
      if (last && !last.err) return signature;
      if (last?.err) throw new TxFailedError(signature, JSON.stringify(last.err));
      throw new TxExpiredError(signature);
    }
    await sleep(pollMs);
    clock += pollMs;
  }
}

/** Sign once, then send idempotently. `sendConns` are tried in order on each (re-)send. */
export async function signAndSendIdempotent(
  tx: Transaction,
  signers: Keypair[],
  read: Connection,
  sendConns: Connection[] = [],
  opts?: SendOpts,
): Promise<string> {
  const b = await read.getLatestBlockhash("confirmed");
  tx.recentBlockhash = b.blockhash;
  tx.feePayer ??= signers[0]!.publicKey;
  tx.sign(...signers);
  const raw = tx.serialize();
  const signature = utils.bytes.bs58.encode(tx.signature!);
  const targets = sendConns.length ? sendConns : [read];
  return sendAndConfirmIdempotent(
    raw,
    signature,
    b.lastValidBlockHeight,
    {
      async send(bytes) {
        let last: unknown;
        for (const c of targets) {
          try {
            return await c.sendRawTransaction(bytes, {
              skipPreflight: false,
              preflightCommitment: "confirmed",
              maxRetries: 0,
            });
          } catch (e) {
            last = e;
            if (!isTransient(e)) throw e;
          }
        }
        throw last;
      },
      async getStatus(sig) {
        const r = await read.getSignatureStatuses([sig], { searchTransactionHistory: false });
        const v = r.value[0];
        return v ? { err: v.err, confirmationStatus: v.confirmationStatus ?? null } : null;
      },
      blockHeight: () => read.getBlockHeight("confirmed"),
    },
    opts,
  );
}

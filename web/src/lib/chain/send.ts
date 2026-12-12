// Sending through the relay, by the same discipline as the bots (bots/src/lib/send.ts: a retry that signs again can
// land as a second transaction):
//   1. The owner signs ONCE. Every retry posts the SAME bytes. The relay's own signature over them is deterministic
//      (ed25519), so however many times they are posted the network sees one transaction.
//   2. A 429, a timeout or a lost answer is not a failure: keep posting the same bytes and keep asking for the status.
//   3. A refusal is believed only after the signature's status has been looked up: an earlier copy may have landed.
//   4. Only when the blockhash has expired and the signature is still unknown did nothing happen. That is
//      ExpiredError; the caller tells the person and they decide whether to try again. A new order is never built and
//      sent by itself.
// The network calls are injected (SendDeps), so the rules are tested without a cluster (send.test.ts).
// Status is polled over plain HTTP: the RPC proxy has no websocket, so web3.js's confirmTransaction is not used.

import type { Connection } from "@solana/web3.js";

export type SigStatus = { err: unknown; confirmationStatus?: string | null };

/** what the relay said to one post (its HTTP status and the fields of its JSON answer) */
export type RelayReply = {
  status: number;
  /** the transaction's signature: present whenever the relay got as far as signing */
  signature?: string;
  error?: string;
  program?: { name: string; message: string };
  logs?: string[];
  /** the relay could not reach the network just now: post the same bytes again */
  retryable?: boolean;
  /** the network no longer knows the blockhash */
  expired?: boolean;
};

export interface SendDeps {
  /** post the owner-signed bytes to the relay. Resolves with its answer whatever the status; rejects only when it could not be reached. */
  post(signed: Uint8Array): Promise<RelayReply>;
  /** the signature's status, or null if the network has not seen it. May reject (429, network). */
  status(signature: string): Promise<SigStatus | null>;
  /** may reject (429, network) */
  blockHeight(): Promise<number>;
  sleep?(ms: number): Promise<void>;
}

export type SendOpts = { resendEveryMs?: number; pollMs?: number };

/** the relay or the program refused it, and it is not on chain */
export class RefusedError extends Error {
  program?: { name: string; message: string };
  logs?: string[];
  status?: number;
  constructor(r: RelayReply) {
    super(r.error ?? `The relay answered ${r.status}.`);
    this.name = "RefusedError";
    this.program = r.program;
    this.logs = r.logs;
    this.status = r.status;
  }
}
/** it landed and the program failed it */
export class FailedError extends Error {
  readonly signature: string;
  constructor(signature: string, err: unknown) {
    super(`The transaction failed on-chain: ${JSON.stringify(err)}`);
    this.name = "FailedError";
    this.signature = signature;
  }
}
/** its blockhash expired and the network never saw it: nothing happened */
export class ExpiredError extends Error {
  constructor() {
    super("The network did not take the transaction in time. Nothing changed.");
    this.name = "ExpiredError";
  }
}
/** the relay could not be reached at all before the blockhash expired, so its signature was never learned */
export class UnknownOutcomeError extends Error {
  constructor() {
    super(
      "The relay could not be reached, so it is not known whether this went through. Check your portfolio before trying again.",
    );
    this.name = "UnknownOutcomeError";
  }
}

const done = (s: SigStatus | null) =>
  !!s && !s.err && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized");

/** Post `signed` until its transaction is confirmed, refused, failed or expired. Resolves to the signature. */
export async function sendThroughRelay(
  signed: Uint8Array,
  lastValidBlockHeight: number,
  d: SendDeps,
  opts: SendOpts = {},
): Promise<string> {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const resendEvery = opts.resendEveryMs ?? 2500;
  const pollMs = opts.pollMs ?? 700;
  let clock = 0; // our own sleeps, so tests are deterministic
  let lastPost = -Infinity;
  let signature: string | null = null;
  let refusal: RelayReply | null = null;
  let expired = false;

  const post = async (): Promise<boolean> => {
    try {
      const r = await d.post(signed);
      if (r.signature) signature = r.signature;
      if (r.status >= 200 && r.status < 300 && r.signature) return true;
      if (r.expired) expired = true;
      else if (!(r.retryable || r.status === 429 || r.status >= 500)) refusal = r; // believed only after a status check
      return true;
    } catch {
      return false; // could not reach the relay: transient
    }
  };
  const look = async (): Promise<SigStatus | null> => {
    if (!signature) return null;
    try {
      return await d.status(signature);
    } catch {
      return null; // 429 or network on confirm: not a failure, ask again
    }
  };

  for (;;) {
    if (!refusal && !expired && clock - lastPost >= resendEvery) {
      lastPost = clock;
      await post();
    }
    const st = await look();
    if (st?.err) throw new FailedError(signature!, st.err);
    if (done(st)) return signature!;
    // refused, and not seen on chain: it did not land
    if (!st && refusal) throw new RefusedError(refusal);
    let h: number | null = null;
    try {
      h = await d.blockHeight();
    } catch {
      h = null;
    }
    if (!st && (expired || (h !== null && h > lastValidBlockHeight))) {
      // One last look: it may have landed in the final slots. If the relay never answered, ask it once more: after
      // expiry its answer is final (it finds the signature on chain, or the network refuses the blockhash).
      if (!signature && !(await post())) throw new UnknownOutcomeError();
      const last = await look();
      if (last?.err) throw new FailedError(signature!, last.err);
      if (last) return signature!;
      if (refusal) throw new RefusedError(refusal);
      throw new ExpiredError();
    }
    await sleep(pollMs);
    clock += pollMs;
  }
}

/** one post to /api/relay */
export async function relayPost(signed: Uint8Array, base = ""): Promise<RelayReply> {
  let bin = "";
  for (const b of signed) bin += String.fromCharCode(b);
  const r = await fetch(`${base}/api/relay`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ tx: btoa(bin) }),
  });
  const j = (await r.json().catch(() => ({}))) as Omit<RelayReply, "status">;
  return { ...j, status: r.status };
}

/** the network calls of sendThroughRelay, over the app's own relay and RPC proxy */
export function relayDeps(connection: Connection, base = ""): SendDeps {
  return {
    post: (signed) => relayPost(signed, base),
    status: async (signature) => {
      const { value } = await connection.getSignatureStatuses([signature]);
      const v = value[0];
      return v ? { err: v.err, confirmationStatus: v.confirmationStatus ?? null } : null;
    },
    blockHeight: () => connection.getBlockHeight(),
  };
}

// What the relay will co-sign. The relay's keypair pays the fee, and the rent of accounts a user creates, so that an
// email user with no SOL can trade. Its signature must therefore never be usable for anything else. A transaction is
// accepted only if ALL of this holds:
//   - the fee payer is the relay, and exactly one other signer (the user) has signed, validly;
//   - every instruction is this program's (or a compute-budget instruction);
//   - every program instruction is one a user sends (the list below), with the user as its `owner`;
//   - the relay's key appears only as fee payer and in the `payer` slot of init_user / faucet, nowhere else.
// Pure functions: the route adds rate limits and sends.

import { Transaction, type PublicKey } from "@solana/web3.js";
import { COMPUTE_BUDGET_PROGRAM, PROGRAM_ID, instructionOf } from "@/lib/chain/program";

/** user instructions: where the owner signs, and where (if anywhere) the relay pays rent */
const USER_INSTRUCTIONS: Readonly<Record<string, { payer?: true }>> = {
  init_user: { payer: true },
  faucet: { payer: true },
  deposit: {},
  withdraw: {},
  place_order: {},
  place_orders: {},
  // (the same accounts as place_orders; the batch is refused once its time has passed. The owner signs.)
  place_orders_with_expiry: {},
  place_protected: {},
  // (program e481ec5: place_protected with an expiry, the same accounts; the Pro ticket's protected order with an
  //  order expiry. The owner signs; no rent.)
  place_protected_with_expiry: {},
  cancel_order: {},
  cancel_all: {},
  set_auto_roll: {},
};
const MAX_INSTRUCTIONS = 6;

export type Checked =
  { ok: true; owner: PublicKey; instructions: string[]; rentPaying: number } | { ok: false; reason: string };

export function checkTransaction(tx: Transaction, relay: PublicKey): Checked {
  const no = (reason: string): Checked => ({ ok: false, reason });
  if (!tx.feePayer || !tx.feePayer.equals(relay)) return no("the fee payer must be the relay");
  if (!tx.recentBlockhash) return no("no recent blockhash");
  if (tx.instructions.length < 1 || tx.instructions.length > MAX_INSTRUCTIONS)
    return no(`between 1 and ${MAX_INSTRUCTIONS} instructions`);

  let owner: PublicKey | null = null;
  const names: string[] = [];
  let rentPaying = 0;
  for (const ix of tx.instructions) {
    if (ix.programId.equals(COMPUTE_BUDGET_PROGRAM)) {
      if (ix.keys.length) return no("a compute-budget instruction takes no accounts");
      continue;
    }
    if (!ix.programId.equals(PROGRAM_ID)) return no(`program ${ix.programId.toBase58()} is not allowed`);
    const def = instructionOf(ix.data);
    const rule = def && USER_INSTRUCTIONS[def.name];
    if (!def || !rule) return no(`instruction ${def?.name ?? "unknown"} is not relayed`);
    const ownerAt = def.accounts.findIndex((a) => a.name === "owner");
    const payerAt = rule.payer ? def.accounts.findIndex((a) => a.name === "payer") : -1;
    const who = ix.keys[ownerAt];
    if (ownerAt < 0 || !who || !who.isSigner) return no(`${def.name}: the owner must sign`);
    if (who.pubkey.equals(relay)) return no(`${def.name}: the relay cannot be the owner`);
    if (owner && !owner.equals(who.pubkey)) return no("one owner per transaction");
    owner = who.pubkey;
    for (let i = 0; i < ix.keys.length; i += 1) {
      const k = ix.keys[i];
      if (i === payerAt) {
        if (!k.pubkey.equals(relay)) return no(`${def.name}: the payer must be the relay`);
      } else if (k.pubkey.equals(relay)) return no(`${def.name}: the relay's key may only be the payer`);
      // (only the owner and the payer sign; any other signer would be a third party or a misuse)
      if (k.isSigner && i !== ownerAt && i !== payerAt) return no(`${def.name}: unexpected signer`);
    }
    if (rule.payer) rentPaying += 1;
    names.push(def.name);
  }
  if (!owner) return no("no program instruction");

  // the user's signature must be there and valid; the relay's is added after this check
  const sigs = tx.signatures;
  const others = sigs.filter((s) => !s.publicKey.equals(relay));
  if (others.length !== 1 || !others[0].publicKey.equals(owner))
    return no("exactly one signer besides the relay: the owner");
  if (!others[0].signature) return no("the owner has not signed");
  if (!tx.verifySignatures(false)) return no("a signature does not verify");
  return { ok: true, owner, instructions: names, rentPaying };
}

/** what the program said, from a failed simulation's logs: the Anchor error's name and message when there is one */
export function programError(logs: readonly string[] | null | undefined): { name: string; message: string } | null {
  for (const line of logs ?? []) {
    const m = line.match(/Error Code: (\w+)\. Error Number: \d+\. Error Message: (.*?)\.?$/);
    if (m) return { name: m[1], message: m[2] };
  }
  return null;
}

// ── sending, idempotently ───────────────────────────────────────────────────────────────────────────────────────────
// The client posts the same owner-signed bytes again on a 429, a timeout or a lost answer (lib/chain/send.ts). The
// relay's signature over them is deterministic, so every post is the same transaction with the same signature. One
// post is handled like this, and the answer always carries that signature so the client can ask the network itself:
//   - already on chain             -> success (or the program's failure), without sending again
//   - sent, or "already processed" -> success
//   - the RPC is busy / unreachable -> 503, retryable: post the same bytes again
//   - the blockhash is gone         -> 410, expired (after a look: it may have landed in the last slots)
//   - refused in preflight          -> the program's reason, but only after a look: an earlier copy may have landed

export type RelaySendDeps = {
  /** the signature's status, or null if the network has not seen it. May reject. */
  status(signature: string): Promise<{ err: unknown } | null>;
  /** sendRawTransaction with preflight. Rejects with the RPC's error; `logs` are the simulation logs when it has them. */
  send(raw: Uint8Array): Promise<unknown>;
};
export type RelayAnswer = {
  http: number;
  body: {
    signature: string;
    error?: string;
    program?: { name: string; message: string };
    logs?: string[];
    retryable?: boolean;
    expired?: boolean;
  };
};

const TRANSIENT =
  /429|Too Many|rate limit|fetch failed|ECONN|ETIMEDOUT|EAI_AGAIN|socket|network|timed? ?out|502|503|504/i;
const ALREADY = /already been processed|AlreadyProcessed/i;
const EXPIRED = /Blockhash not found|BlockhashNotFound|block height exceeded/i;

export async function relaySend(raw: Uint8Array, signature: string, d: RelaySendDeps): Promise<RelayAnswer> {
  const look = () => d.status(signature).catch(() => null);
  const landed = (st: { err: unknown }): RelayAnswer =>
    st.err
      ? { http: 400, body: { signature, error: `The transaction failed on-chain: ${JSON.stringify(st.err)}` } }
      : { http: 200, body: { signature } };
  const before = await look();
  if (before) return landed(before);
  try {
    await d.send(raw);
    return { http: 200, body: { signature } };
  } catch (e) {
    const message = e instanceof Error ? e.message.split("\n")[0].slice(0, 300) : "send failed";
    if (ALREADY.test(message)) return { http: 200, body: { signature } };
    const logs = (e as { logs?: string[] } | null)?.logs;
    const said = programError(logs);
    if (!said && TRANSIENT.test(message))
      return { http: 503, body: { signature, error: "The network is busy. Still trying.", retryable: true } };
    // not sent this time. Before saying so, look once more: an earlier copy of the same bytes may have landed.
    const after = await look();
    if (after) return landed(after);
    if (!said && EXPIRED.test(message))
      return {
        http: 410,
        body: { signature, error: "The network did not take the transaction in time.", expired: true },
      };
    return {
      http: 400,
      body: { signature, error: said ? said.message : message, program: said ?? undefined, logs: logs?.slice(-12) },
    };
  }
}

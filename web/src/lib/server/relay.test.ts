import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { INSTRUCTIONS, PROGRAM_ID } from "@/lib/chain/program";
import { checkTransaction, programError, relaySend } from "./relay";

const relay = Keypair.generate();
const user = Keypair.generate();
const BLOCKHASH = "11111111111111111111111111111111";

/** an instruction of the program with the IDL's account order; `who` fills the named slots, the rest are throwaway keys */
function ix(name: string, who: Record<string, PublicKey> = {}): TransactionInstruction {
  const def = INSTRUCTIONS.find((i) => i.name === name)!;
  assert.ok(def, name);
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: def.accounts.map((a) => ({
      pubkey: who[a.name] ?? Keypair.generate().publicKey,
      isSigner: !!a.signer,
      isWritable: !!a.writable,
    })),
    data: Buffer.from([...def.discriminator, 0, 0, 0, 0, 0, 0, 0, 0]),
  });
}
function build(
  instructions: TransactionInstruction[],
  signers: Keypair[] = [user],
  feePayer = relay.publicKey,
): Transaction {
  const tx = new Transaction({ feePayer, recentBlockhash: BLOCKHASH });
  tx.add(...instructions);
  if (signers.length) tx.partialSign(...signers);
  // what the relay receives: the wire bytes, read back
  return Transaction.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false }));
}
const owner = { owner: user.publicKey };
const paid = { owner: user.publicKey, payer: relay.publicKey };

test("relay accepts a new user's first transaction: init_user + faucet + deposit, relay as payer only", () => {
  const r = checkTransaction(
    build([
      ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
      ix("init_user", paid),
      ix("faucet", paid),
      ix("deposit", owner),
    ]),
    relay.publicKey,
  );
  assert.ok(r.ok, r.ok ? "" : r.reason);
  assert.ok(r.owner.equals(user.publicKey));
  assert.deepEqual(r.instructions, ["init_user", "faucet", "deposit"]);
  assert.equal(r.rentPaying, 2);
});

test("relay accepts a protected open and a withdraw", () => {
  const r = checkTransaction(
    build([ix("deposit", owner), ix("place_protected", owner), ix("set_auto_roll", owner)]),
    relay.publicKey,
  );
  assert.ok(r.ok, r.ok ? "" : r.reason);
  assert.ok(checkTransaction(build([ix("place_order", owner), ix("withdraw", owner)]), relay.publicKey).ok);
});

test("relay accepts resting orders that expire, and their cancelling: the owner's own, with no rent to pay", () => {
  const r = checkTransaction(
    build([ix("place_orders_with_expiry", owner), ix("cancel_order", owner), ix("cancel_all", owner)]),
    relay.publicKey,
  );
  assert.ok(r.ok, r.ok ? "" : r.reason);
  assert.deepEqual(r.instructions, ["place_orders_with_expiry", "cancel_order", "cancel_all"]);
  assert.equal(r.rentPaying, 0);
  // (as with every relayed instruction: nobody but the owner signs, and the relay's key is not in it)
  const sneaky = checkTransaction(
    build([ix("place_orders_with_expiry", { owner: relay.publicKey })], []),
    relay.publicKey,
  );
  assert.equal(sneaky.ok, false);
});

test("relay accepts a protected order with an expiry (place_protected_with_expiry, program e481ec5): the owner's own, no rent", () => {
  const r = checkTransaction(
    build([ix("deposit", owner), ix("place_protected_with_expiry", owner), ix("set_auto_roll", owner)]),
    relay.publicKey,
  );
  assert.ok(r.ok, r.ok ? "" : r.reason);
  assert.deepEqual(r.instructions, ["deposit", "place_protected_with_expiry", "set_auto_roll"]);
  assert.equal(r.rentPaying, 0);
  // (the relay's key as its owner is refused, as for every relayed instruction)
  const sneaky = checkTransaction(
    build([ix("place_protected_with_expiry", { owner: relay.publicKey })], []),
    relay.publicKey,
  );
  assert.equal(sneaky.ok, false);
});

const refused = (tx: Transaction, why: RegExp) => {
  const r = checkTransaction(tx, relay.publicKey);
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.reason, why);
};

test("relay refuses anything that is not this program", () => {
  // the classic drain: a transfer of the relay's own SOL
  refused(
    build([SystemProgram.transfer({ fromPubkey: relay.publicKey, toPubkey: user.publicKey, lamports: 1_000_000 })], []),
    /not allowed/,
  );
  refused(
    build([
      ix("deposit", owner),
      SystemProgram.transfer({ fromPubkey: user.publicKey, toPubkey: relay.publicKey, lamports: 1 }),
    ]),
    /not allowed/,
  );
});

test("relay refuses keeper and admin instructions, and unknown data", () => {
  refused(build([ix("init_market", { keeper: user.publicKey, payer: relay.publicKey })]), /not relayed/);
  refused(build([ix("set_sigma", { keeper: user.publicKey })]), /not relayed/);
  refused(
    build([
      new TransactionInstruction({
        programId: PROGRAM_ID,
        keys: [{ pubkey: user.publicKey, isSigner: true, isWritable: false }],
        data: Buffer.alloc(16),
      }),
    ]),
    /not relayed/,
  );
});

test("relay's key is never the owner and never in another slot", () => {
  refused(build([ix("deposit", { owner: relay.publicKey })], []), /cannot be the owner/);
  refused(build([ix("deposit", { owner: user.publicKey, owner_usdc: relay.publicKey })]), /only be the payer/);
  refused(
    build([ix("init_user", { owner: user.publicKey, payer: Keypair.generate().publicKey })], []),
    /payer must be the relay|signer/,
  );
});

test("relay refuses a wrong fee payer, a missing or forged signature, and two owners", () => {
  refused(build([ix("deposit", owner)], [user], user.publicKey), /fee payer/);
  refused(build([ix("deposit", owner)], []), /has not signed/);
  const other = Keypair.generate();
  refused(build([ix("deposit", owner), ix("withdraw", { owner: other.publicKey })], [user, other]), /one owner/);
  // a signature made over a different message
  const good = build([ix("deposit", owner)]);
  const forged = build([ix("withdraw", owner)]);
  forged.signatures.find((s) => s.publicKey.equals(user.publicKey))!.signature = good.signatures.find((s) =>
    s.publicKey.equals(user.publicKey),
  )!.signature;
  refused(forged, /does not verify/);
});

test("relay refuses too many instructions", () => {
  // (seven small instructions on the same two accounts, so the transaction still fits in a packet)
  const account = Keypair.generate().publicKey;
  refused(
    build(Array.from({ length: 7 }, () => ix("set_auto_roll", { owner: user.publicKey, user: account }))),
    /instructions/,
  );
});

test("program errors are read from simulation logs by name", () => {
  const logs = [
    "Program log: Instruction: PlaceProtected",
    "Program log: AnchorError occurred. Error Code: InsufficientMargin. Error Number: 6016. Error Message: Not enough margin.",
    "Program failed",
  ];
  assert.deepEqual(programError(logs), { name: "InsufficientMargin", message: "Not enough margin" });
  assert.equal(programError(["Program log: ok"]), null);
});

// ── sending the same bytes any number of times ──────────────────────────────────────────────────────────────────────
const RAW = new Uint8Array([9, 9, 9]);
const rpcError = (message: string, logs?: string[]) => Object.assign(new Error(message), logs ? { logs } : {});
const MARGIN_LOGS = [
  "Program log: AnchorError occurred. Error Code: InsufficientMargin. Error Number: 6016. Error Message: Not enough margin for this order.",
];

test("relay send: a transaction already on chain is answered without sending it again", async () => {
  let sent = 0;
  const a = await relaySend(RAW, "SIG", { status: async () => ({ err: null }), send: async () => void (sent += 1) });
  assert.deepEqual(a, { http: 200, body: { signature: "SIG" } });
  assert.equal(sent, 0);
});

test("relay send: sent, or already processed, is success with the signature", async () => {
  assert.equal((await relaySend(RAW, "SIG", { status: async () => null, send: async () => "SIG" })).http, 200);
  const dup = await relaySend(RAW, "SIG", {
    status: async () => null,
    send: async () =>
      Promise.reject(rpcError("Transaction simulation failed: This transaction has already been processed")),
  });
  assert.deepEqual(dup, { http: 200, body: { signature: "SIG" } });
});

test("relay send: landed but the RPC 429s: retryable, with the signature, never a failure", async () => {
  const a = await relaySend(RAW, "SIG", {
    status: async () => Promise.reject(rpcError("429 Too Many Requests")),
    send: async () => Promise.reject(rpcError("429 Too Many Requests")),
  });
  assert.equal(a.http, 503);
  assert.equal(a.body.retryable, true);
  assert.equal(a.body.signature, "SIG");
});

test("relay send: refused in preflight and not on chain: the program's reason", async () => {
  const a = await relaySend(RAW, "SIG", {
    status: async () => null,
    send: async () =>
      Promise.reject(rpcError("Transaction simulation failed: custom program error: 0x1780", MARGIN_LOGS)),
  });
  assert.equal(a.http, 400);
  assert.equal(a.body.program?.name, "InsufficientMargin");
  assert.equal(a.body.retryable, undefined);
});

test("relay send: a preflight refusal on a re-post does not undo a copy that landed", async () => {
  let looks = 0;
  const a = await relaySend(RAW, "SIG", {
    status: async () => ((looks += 1) === 1 ? null : { err: null }), // not seen before the send, on chain after it
    send: async () =>
      Promise.reject(rpcError("Transaction simulation failed: custom program error: 0x1780", MARGIN_LOGS)),
  });
  assert.deepEqual(a, { http: 200, body: { signature: "SIG" } });
});

test("relay send: the blockhash is gone and it is not on chain: expired", async () => {
  const a = await relaySend(RAW, "SIG", {
    status: async () => null,
    send: async () => Promise.reject(rpcError("Transaction simulation failed: Blockhash not found")),
  });
  assert.equal(a.http, 410);
  assert.equal(a.body.expired, true);
});

test("relay send: it landed and the program failed it", async () => {
  const a = await relaySend(RAW, "SIG", {
    status: async () => ({ err: { InstructionError: [1, { Custom: 6016 }] } }),
    send: async () => assert.fail("not sent again"),
  });
  assert.equal(a.http, 400);
  assert.match(a.body.error ?? "", /failed on-chain/);
});

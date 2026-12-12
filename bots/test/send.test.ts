import { test } from "node:test";
import assert from "node:assert/strict";
import { TxExpiredError, TxFailedError, sendAndConfirmIdempotent } from "../src/lib/send.ts";
import type { SendDeps, SigStatus } from "../src/lib/send.ts";

const RAW = Buffer.from("signed-tx-bytes");
const SIG = "SIG111";
const err429 = () => new Error('429 Too Many Requests: {"code": 429, "message":"Connection rate limits exceeded"}');

function fake(script: {
  send: Array<"ok" | "429" | "already" | "preflight">;
  status: Array<SigStatus | null | "429">;
  heights?: number[];
}) {
  const sent: Buffer[] = [];
  let si = 0;
  let ti = 0;
  let hi = 0;
  const d: SendDeps = {
    async send(raw) {
      sent.push(raw);
      const r = script.send[Math.min(si++, script.send.length - 1)];
      if (r === "429") throw err429();
      if (r === "already")
        throw new Error("Transaction simulation failed: This transaction has already been processed");
      if (r === "preflight")
        throw new Error("Transaction simulation failed: Error processing Instruction 1: custom program error: 0x177f");
      return SIG;
    },
    async getStatus() {
      const r = script.status[Math.min(ti++, script.status.length - 1)];
      if (r === "429") throw err429();
      return r ?? null;
    },
    async blockHeight() {
      const h = script.heights ?? [100];
      return h[Math.min(hi++, h.length - 1)]!;
    },
    sleep: async () => {},
  };
  return { d, sent };
}

test("landed but 429 on send and on confirm: returns the original signature, never a second transaction", async () => {
  // The first send "lands" but the RPC answers 429; status polls answer 429 twice, then confirmed.
  const { d, sent } = fake({
    send: ["429", "already", "already"],
    status: ["429", "429", null, { err: null, confirmationStatus: "confirmed" }],
  });
  const sig = await sendAndConfirmIdempotent(RAW, SIG, 150, d, { resendEveryMs: 1000, pollMs: 1000 });
  assert.equal(sig, SIG);
  assert.ok(sent.length >= 1);
  assert.ok(
    sent.every((b) => b === RAW),
    "every re-send is the SAME signed bytes (same signature → deduped)",
  );
});

test("a preflight rejection on a re-send is not a failure if the first copy landed", async () => {
  const { d } = fake({ send: ["ok", "preflight"], status: [null, { err: null, confirmationStatus: "confirmed" }] });
  assert.equal(await sendAndConfirmIdempotent(RAW, SIG, 150, d, { resendEveryMs: 1000, pollMs: 1000 }), SIG);
});

test("a preflight program error with no on-chain status fails fast (did not land)", async () => {
  const { d, sent } = fake({ send: ["preflight"], status: [null] });
  await assert.rejects(sendAndConfirmIdempotent(RAW, SIG, 150, d), TxFailedError);
  assert.equal(sent.length, 1);
});

test("landed with an error → TxFailedError", async () => {
  const { d } = fake({
    send: ["ok"],
    status: [{ err: { InstructionError: [1, { Custom: 6015 }] }, confirmationStatus: "confirmed" }],
  });
  await assert.rejects(sendAndConfirmIdempotent(RAW, SIG, 150, d), TxFailedError);
});

test("never lands: only after the blockhash expires is it safe to rebuild (TxExpiredError)", async () => {
  const { d } = fake({ send: ["429"], status: [null], heights: [100, 120, 149, 150, 151] });
  await assert.rejects(
    sendAndConfirmIdempotent(RAW, SIG, 150, d, { resendEveryMs: 1000, pollMs: 1000 }),
    TxExpiredError,
  );
});

test("lands in the last slots before expiry → success, not expired", async () => {
  const { d } = fake({ send: ["ok"], status: [null, { err: null, confirmationStatus: "confirmed" }], heights: [151] });
  assert.equal(await sendAndConfirmIdempotent(RAW, SIG, 150, d), SIG);
});

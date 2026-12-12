// The send discipline, without a cluster: one signed transaction, posted as often as it takes, never rebuilt.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ExpiredError,
  FailedError,
  RefusedError,
  UnknownOutcomeError,
  sendThroughRelay,
  type RelayReply,
  type SendDeps,
  type SigStatus,
} from "./send";

const SIGNED = new Uint8Array([1, 2, 3, 4, 5]);
const CONFIRMED: SigStatus = { err: null, confirmationStatus: "confirmed" };
const busy = () => Promise.reject(new Error("429 Too Many Requests"));

/** deps that play back a script, and record every post so the bytes can be compared */
function deps(over: Partial<SendDeps> & { posts?: Uint8Array[] }): SendDeps & { posts: Uint8Array[] } {
  const posts: Uint8Array[] = over.posts ?? [];
  return {
    post: async (b) => {
      posts.push(b.slice());
      return over.post ? over.post(b) : { status: 200, signature: "SIG" };
    },
    status: over.status ?? (async () => CONFIRMED),
    blockHeight: over.blockHeight ?? (async () => 100),
    sleep: async () => {},
    posts,
  };
}
const sameBytes = (posts: Uint8Array[]) =>
  posts.every((p) => p.length === SIGNED.length && p.every((v, i) => v === SIGNED[i]));

test("landed, but 429 on confirm: it keeps asking and reports success, with the same bytes and no rebuild", async () => {
  let asks = 0;
  const d = deps({
    status: async () => {
      asks += 1;
      if (asks <= 6) return busy();
      return CONFIRMED;
    },
  });
  assert.equal(await sendThroughRelay(SIGNED, 500, d), "SIG");
  assert.ok(asks > 6);
  assert.ok(d.posts.length >= 1 && sameBytes(d.posts), "every post carried the one signed transaction");
});

test("the relay's answer is lost but the transaction landed: the same bytes are posted again and it resolves", async () => {
  let n = 0;
  const d = deps({
    post: async () => {
      n += 1;
      if (n === 1) throw new Error("fetch failed"); // sent by the relay, answer never arrived
      return { status: 200, signature: "SIG" }; // the relay finds it already processed
    },
  });
  assert.equal(await sendThroughRelay(SIGNED, 500, d), "SIG");
  assert.equal(d.posts.length, 2);
  assert.ok(sameBytes(d.posts));
});

test("the relay is busy (503, retryable) and then the RPC 429s the height: neither is a failure", async () => {
  let n = 0;
  let h = 0;
  const d = deps({
    post: async (): Promise<RelayReply> => {
      n += 1;
      return n < 3
        ? { status: 503, retryable: true, signature: "SIG", error: "The network is busy." }
        : { status: 200, signature: "SIG" };
    },
    status: async () => (n < 3 ? null : CONFIRMED),
    blockHeight: async () => {
      h += 1;
      if (h % 2) return busy();
      return 100;
    },
  });
  assert.equal(await sendThroughRelay(SIGNED, 500, d), "SIG");
  assert.equal(d.posts.length, 3);
  assert.ok(sameBytes(d.posts));
});

test("a refusal on a re-send does not undo a copy that landed", async () => {
  // the first copy landed; the re-send is refused in preflight (the position is already open, margin now short)
  const d = deps({
    post: async () => ({
      status: 400,
      signature: "SIG",
      error: "Not enough margin",
      program: { name: "InsufficientMargin", message: "Not enough margin" },
    }),
    status: async () => CONFIRMED,
  });
  assert.equal(await sendThroughRelay(SIGNED, 500, d), "SIG");
});

test("refused and not on chain: it reports the program's reason and stops posting", async () => {
  const d = deps({
    post: async () => ({
      status: 400,
      signature: "SIG",
      error: "Not enough margin",
      program: { name: "InsufficientMargin", message: "Not enough margin" },
    }),
    status: async () => null,
  });
  await assert.rejects(
    sendThroughRelay(SIGNED, 500, d),
    (e: unknown) => e instanceof RefusedError && e.program?.name === "InsufficientMargin" && e.status === 400,
  );
  assert.equal(d.posts.length, 1);
});

test("refused by the relay's own rule (no signature): nothing was sent", async () => {
  const d = deps({
    post: async () => ({ status: 403, error: "The relay does not sign this." }),
    status: async () => assert.fail("there is no signature to look up"),
  });
  await assert.rejects(sendThroughRelay(SIGNED, 500, d), RefusedError);
  assert.equal(d.posts.length, 1);
});

test("it landed and the program failed it", async () => {
  const d = deps({
    status: async () => ({ err: { InstructionError: [1, { Custom: 6016 }] }, confirmationStatus: "confirmed" }),
  });
  await assert.rejects(sendThroughRelay(SIGNED, 500, d), FailedError);
});

test("the blockhash expires and the network never saw it: ExpiredError, after a last look", async () => {
  let asks = 0;
  const d = deps({
    status: async () => {
      asks += 1;
      return null;
    },
    blockHeight: async () => (asks < 4 ? 100 : 501),
  });
  await assert.rejects(sendThroughRelay(SIGNED, 500, d), ExpiredError);
  assert.ok(sameBytes(d.posts));
});

test("it lands in the last slots: the last look finds it and it is not called expired", async () => {
  let asks = 0;
  const d = deps({
    status: async () => {
      asks += 1;
      return asks <= 1 ? null : CONFIRMED; // unseen at the regular check, found by the last look
    },
    blockHeight: async () => 501,
  });
  assert.equal(await sendThroughRelay(SIGNED, 500, d), "SIG");
});

test("the relay never answers before expiry: the outcome is reported as unknown, not as a failure to retry blindly", async () => {
  const d = deps({
    post: async () => Promise.reject(new Error("fetch failed")),
    status: async () => assert.fail("no signature"),
    blockHeight: async () => 501,
  });
  await assert.rejects(sendThroughRelay(SIGNED, 500, d), UnknownOutcomeError);
  assert.ok(sameBytes(d.posts));
});

test("the relay answers only after expiry and says the blockhash is gone: expired", async () => {
  let n = 0;
  const d = deps({
    post: async () => {
      n += 1;
      if (n === 1) throw new Error("fetch failed");
      return { status: 410, expired: true, signature: "SIG", error: "expired" };
    },
    status: async () => null,
    blockHeight: async () => 501,
  });
  await assert.rejects(sendThroughRelay(SIGNED, 500, d), ExpiredError);
});

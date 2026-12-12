import assert from "node:assert/strict";
import { test } from "node:test";
import { memo } from "./memo";

test("requests that come together share one read, and its answer is kept for its life", async () => {
  let reads = 0;
  const get = memo(
    async () => ++reads,
    () => 60_000,
  );
  const [a, b] = await Promise.all([get(), get()]);
  assert.equal(reads, 1);
  assert.equal(a.last?.value, 1);
  assert.equal(b.last?.value, 1);
  assert.equal((await get()).last?.value, 1, "still within its life");
});

test("an answer past its life is read again; a failed read keeps the last answer and says why", async () => {
  let n = 0;
  const get = memo(
    async () => {
      n += 1;
      if (n === 2) throw new Error("source down");
      return n;
    },
    () => -1,
  );
  assert.equal((await get()).last?.value, 1);
  const failed = await get();
  assert.equal(failed.last?.value, 1);
  assert.equal((failed.error as Error).message, "source down");
  assert.deepEqual(await get().then((r) => [r.last?.value, r.error]), [3, null]);
});

test("a failure before any answer leaves nothing to serve", async () => {
  const get = memo<number>(
    () => Promise.reject(new Error("never up")),
    () => 1000,
  );
  const r = await get();
  assert.equal(r.last, null);
  assert.ok(r.error instanceof Error);
});

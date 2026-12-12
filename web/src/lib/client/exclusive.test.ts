import assert from "node:assert/strict";
import { test } from "node:test";
import { BusyError, exclusive } from "./exclusive";

test("a second write while one is on its way is refused, and the first still completes once", async () => {
  let opened = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const raw = {
    source: "mock",
    async open(size: number) {
      await gate;
      opened += 1;
      return size;
    },
    async close() {
      return "closed";
    },
  };
  const c = exclusive(raw, ["open", "close"]);
  const first = c.open(1);
  await assert.rejects(c.open(1), BusyError); // the double click
  await assert.rejects(c.close(), BusyError); // any other write, too
  release();
  assert.equal(await first, 1);
  assert.equal(opened, 1);
  assert.equal(await c.close(), "closed"); // free again afterwards
  assert.equal(c.source, "mock"); // everything else passes through
});

test("a write that fails frees the client", async () => {
  const c = exclusive(
    {
      async open(): Promise<void> {
        throw new Error("refused");
      },
    },
    ["open"],
  );
  await assert.rejects(c.open(), /refused/);
  await assert.rejects(c.open(), /refused/);
});

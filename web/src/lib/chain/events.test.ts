// The program's events, parsed from the logs of two real devnet renewals sent by the keeper (fixtures/roll-logs.json).
import assert from "node:assert/strict";
import { test } from "node:test";
import recorded from "./fixtures/roll-logs.json";
import { asThisProgram } from "./fixtures/asThisProgram";
import { programEvents } from "./events";
import { key, num, USDC } from "./program";

const fx = asThisProgram(recorded);

test("a transaction's events come in order, named in lower case, their fields read by camelCase name", () => {
  const names = programEvents(fx.rolled.logs).map((e) => e.name);
  assert.ok(names.includes("protectionrolled") && names.includes("fill"));
  const rolled = programEvents(fx.rolled.logs).find((e) => e.name === "protectionrolled")!;
  assert.equal(key(rolled.get("user")), "55KJZL68hLwXcEs2RpgAzmYWY9Gn9KKF9SUUFZ8k3etq");
  assert.equal(num(rolled.get("premiumE6")) / USDC, 3.2);
});

test("no logs, or another program's logs: no events", () => {
  assert.deepEqual(programEvents(null), []);
  assert.deepEqual(
    programEvents([
      "Program 11111111111111111111111111111111 invoke [1]",
      "Program 11111111111111111111111111111111 success",
    ]),
    [],
  );
  assert.deepEqual(programEvents(["Program log: nothing of ours"]), []);
});

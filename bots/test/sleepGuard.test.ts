import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { guardSleep, sleepJumped } from "../src/lib/sleepGuard.ts";

test("sleepJumped: a wall-clock gap well past the timer period means the host slept", () => {
  assert.equal(sleepJumped(0, 5_000, 5_000), false);
  assert.equal(sleepJumped(0, 30_000, 5_000), false, "a slow event loop is not a sleep");
  assert.equal(sleepJumped(0, 8 * 60_000, 5_000), true, "a host sleep");
});

test("guardSleep fires once the wall clock jumps (host asleep), not on normal ticks, and only under the supervisor unless forced", () => {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_796_276_000_000 });
  try {
    const quiet = { warn() {} };
    const jumps: number[] = [];
    assert.equal(typeof guardSleep(quiet, { onJump: (g) => jumps.push(g) }), "function"); // SVC_NAME unset in tests: inactive
    const stop = guardSleep(quiet, { force: true, onJump: (g) => jumps.push(g) });
    mock.timers.tick(60_000);
    assert.deepEqual(jumps, [], "twelve normal ticks");
    mock.timers.setTime(Date.now() + 8 * 60_000); // the machine sleeps: the wall clock moves, timers do not
    mock.timers.tick(5_000);
    assert.equal(jumps.length, 1);
    assert.ok(jumps[0]! >= 480);
    stop();
  } finally {
    mock.timers.reset();
  }
});

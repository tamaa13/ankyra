import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** scripts/logs-since-up.sh: a restart is checked on the new process's own lines, never on older ones. */
const script = resolve(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "logs-since-up.sh");
const line = (ts: string, msg: string) => JSON.stringify({ ts, svc: "mm", level: "info", msg });
function run(lines: string[], args: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "logs-since-up-"));
  writeFileSync(join(dir, "mm.log"), lines.join("\n") + "\n");
  const r = spawnSync("bash", [script, "mm", ...args], { env: { ...process.env, SVC_LOG_DIR: dir }, encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const log = [
  line("2026-12-05T03:20:00.000Z", "mm up"),
  line("2026-12-05T03:23:26.181Z", "tick"),
  line("2026-12-14T04:35:00.723Z", "mm up"),
  line("2026-12-14T04:37:00.868Z", "standby: primary MM silent, taking over"),
];

test("prints only the lines since the latest 'up': an old tick is never mistaken for the new process", () => {
  const r = run(log, []);
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.out, /2026-12-05/);
  assert.match(r.out, /"mm up"/);
  assert.match(r.out, /taking over/);
});

test("--after: passes once a new 'up' is logged, fails (exit 3) while the latest 'up' predates the restart", () => {
  assert.equal(run(log, ["--after", "2026-12-14T04:34:59Z"]).code, 0);
  const r = run(log, ["--after", "2026-12-14T04:40:00Z"]);
  assert.equal(r.code, 3);
  assert.match(r.err, /no 'mm up' since 2026-12-14T04:40:00Z/);
});

test("no 'up' line at all is an error (exit 2), not an empty pass", () => {
  assert.equal(run([line("2026-12-14T04:00:00.000Z", "tick")], []).code, 2);
});

test("a log with NUL bytes from an unclean shutdown still yields the latest 'up', not one before the damage", () => {
  const r = run(
    [line("2026-12-15T15:08:21.116Z", "mm up"), "\u0000\u0000\u0000", line("2026-12-15T15:15:34.054Z", "mm up")],
    ["--after", "2026-12-15T15:15:00Z"],
  );
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /15:15:34/);
  assert.doesNotMatch(r.out, /15:08:21/);
});

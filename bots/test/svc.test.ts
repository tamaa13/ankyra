import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * svc.sh against a fake tmux that records every call: a single-service command must touch only that service's
 * window, never the whole session.
 */
const svc = resolve(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "svc.sh");
function run(args: string[], env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "svc-test-"));
  const calls = join(dir, "calls.log");
  const fake = join(dir, "tmux");
  writeFileSync(
    fake,
    `#!/usr/bin/env bash
echo "$*" >> "${calls}"
case "$1" in
  has-session) exit 0 ;;
  list-windows) printf 'pusher\\nkeeper\\nmm\\nvol\\nwatchdog\\n' ;;
esac
exit 0
`,
  );
  chmodSync(fake, 0o755);
  const logs = join(dir, "logs");
  const r = spawnSync("bash", [svc, ...args], {
    env: { ...process.env, SVC_TMUX: fake, SVC_LOG_DIR: logs, SVC_STOP_TIMEOUT_SEC: "1", ...env },
    encoding: "utf8",
  });
  const all = existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").filter(Boolean) : [];
  const mutating = all.filter((c) => !c.startsWith("has-session") && !c.startsWith("list-windows"));
  const stops = existsSync(logs) ? readdirSync(logs).filter((f) => f.endsWith(".stop")) : [];
  return { code: r.status, out: r.stdout + r.stderr, mutating, stops };
}

test("svc.sh stop <svc> touches only that window, never the session", () => {
  const r = run(["stop", "mm"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.mutating.length > 0);
  assert.ok(
    r.mutating.every((c) => c.includes("=ankyra-svc:mm")),
    r.mutating.join("\n"),
  );
  assert.ok(!r.mutating.some((c) => c.startsWith("kill-session")));
  assert.deepEqual(r.stops, ["mm.stop"]);
});

test("svc.sh stop/restart without a target, or with an unknown name, refuses and touches nothing", () => {
  for (const args of [["stop"], ["restart"], ["stop", "healt"], ["restart", "kepper"], ["start", "health"]]) {
    const r = run(args);
    assert.equal(r.code, 2, `${args.join(" ")}: ${r.out}`);
    assert.deepEqual(r.mutating, [], args.join(" "));
    assert.deepEqual(r.stops, []);
  }
});

test("svc.sh restart <svc> touches only that service; 'stop all' is the only way to close the session", () => {
  const r = run(["restart", "vol"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(
    r.mutating.every((c) => c.includes(":vol") || c.includes("-n vol")),
    r.mutating.join("\n"),
  );
  const all = run(["stop", "all"]);
  assert.ok(all.mutating.some((c) => c.startsWith("kill-session -t =ankyra-svc")));
});

test("SVC_DRY_RUN=1 prints what it would change and changes nothing", () => {
  const r = run(["stop", "mm"], { SVC_DRY_RUN: "1" });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.mutating, []);
  assert.deepEqual(r.stops, []);
  assert.match(r.out, /DRY: tmux send-keys -t =ankyra-svc:mm C-c/);
  assert.match(r.out, /DRY: touch .*mm\.stop/);
  assert.doesNotMatch(r.out, /kill-session/);
});

test("with the server marker, svc.sh refuses to start services here (no double-running) unless SVC_FALLBACK=1; relay still starts", () => {
  const marker = join(mkdtempSync(join(tmpdir(), "svc-marker-")), "RUNS_ON_VPS");
  writeFileSync(marker, "");
  // the fake tmux has every window "running", so use a service it doesn't list: start creates its window
  const r = run(["start", "keeper"], { SVC_VPS_MARKER: marker });
  assert.ok(!r.mutating.some((c) => c.startsWith("new-window") || c.startsWith("new-session")), r.out);
  assert.match(r.out, /run on the VPS/);
  const relay = run(["start", "relay"], { SVC_VPS_MARKER: marker });
  assert.ok(
    relay.mutating.some((c) => c.includes("-n relay")),
    relay.out,
  );
});

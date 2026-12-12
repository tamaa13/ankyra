import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  appendFileSync,
  chmodSync,
  mkdirSync,
  cpSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * scripts/inbox-relay.sh against a fake ssh that runs the remote command locally (the relay
 * must never duplicate lines in the alert inbox, also across restarts).
 */
const bots = resolve(dirname(fileURLToPath(import.meta.url)), "..");
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "relay-test-"));
  const root = join(dir, "bots");
  mkdirSync(join(root, "scripts"), { recursive: true });
  cpSync(join(bots, "scripts", "inbox-relay.sh"), join(root, "scripts", "inbox-relay.sh"));
  const remote = join(dir, "remote.lines");
  writeFileSync(remote, "");
  const fake = join(dir, "ssh");
  // ignore the ssh options and host; run the remote command against the local file
  writeFileSync(
    fake,
    `#!/usr/bin/env bash\ncmd="\${@: -1}"\ncmd="\${cmd//ankyra\\/bots\\/logs\\/alerts.lines/${remote.replace(/\//g, "\\/")}}"\nbash -c "$cmd"\n`,
  );
  chmodSync(fake, 0o755);
  const inbox = join(dir, "inbox");
  writeFileSync(inbox, "existing line\n");
  const run = () =>
    spawnSync("bash", [join(root, "scripts", "inbox-relay.sh")], {
      env: {
        ...process.env,
        RELAY_SSH: fake,
        RELAY_ONCE: "1",
        RELAY_NO_MIRROR: "1",
        ALERT_INBOX: inbox,
        VPS_HOST: "svc@test-host",
      },
      encoding: "utf8",
    });
  return { root, remote, inbox, run };
}

test("relay: new VPS lines reach the inbox exactly once, across runs", () => {
  const t = setup();
  appendFileSync(t.remote, "a1\na2\n");
  t.run();
  t.run(); // nothing new
  appendFileSync(t.remote, "a3\n");
  t.run();
  assert.equal(readFileSync(t.inbox, "utf8"), "existing line\na1\na2\na3\n");
});

test("relay: a restart with a staged batch neither drops nor repeats it", () => {
  const t = setup();
  appendFileSync(t.remote, "b1\nb2\n");
  // crashed after staging but before appending: pending holds the new cursor and the batch
  mkdirSync(join(t.root, "logs", "relay"), { recursive: true });
  writeFileSync(join(t.root, "logs", "relay", "pending"), "2\nb1\nb2\n");
  t.run();
  assert.equal(readFileSync(t.inbox, "utf8"), "existing line\nb1\nb2\n");
  // crashed after appending but before committing the cursor: the batch is already at the end
  appendFileSync(t.remote, "b3\n");
  writeFileSync(join(t.root, "logs", "relay", "pending"), "3\nb3\n");
  appendFileSync(t.inbox, "b3\n");
  writeFileSync(join(t.root, "logs", "relay", "cursor"), "2\n");
  t.run();
  assert.equal(readFileSync(t.inbox, "utf8"), "existing line\nb1\nb2\nb3\n");
});

test("relay: no alert file on the server yet is not an error and relays nothing", () => {
  const t = setup();
  rmSync(t.remote);
  const r = t.run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /unreachable/);
  assert.equal(readFileSync(t.inbox, "utf8"), "existing line\n");
});

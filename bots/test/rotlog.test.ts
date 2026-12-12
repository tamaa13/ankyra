import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const run = (file: string, args: string[], feed: (w: (l: string) => void) => Promise<void>) =>
  new Promise<void>((resolve, reject) => {
    const p = spawn(process.execPath, ["scripts/rotlog.ts", file, ...args], { stdio: ["pipe", "ignore", "inherit"] });
    p.on("exit", (c) => (c === 0 ? resolve() : reject(new Error(`rotlog exit ${c}`))));
    feed((l) => p.stdin.write(l + "\n")).then(() => p.stdin.end());
  });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test(
  "rotlog: an external rename while running (logrotate-style) does not lose lines: the next line goes to a new file at the path",
  { timeout: 15_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "rotlog-"));
    const f = join(dir, "svc.log");
    await run(f, ["20", "5"], async (w) => {
      w("one");
      await sleep(150);
      renameSync(f, `${f}.moved`);
      w("two");
      await sleep(150);
    });
    assert.equal(readFileSync(`${f}.moved`, "utf8"), "one\n");
    assert.equal(readFileSync(f, "utf8"), "two\n", "reopened by path, not stuck on the moved file");
  },
);

test(
  "rotlog: size rotation keeps the newest lines in the file and the older ones in .1 … .keep",
  { timeout: 15_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "rotlog-"));
    const f = join(dir, "svc.log");
    // 0.0001 MB = 104 bytes per file, keep 2
    await run(f, ["0.0001", "2"], async (w) => {
      for (let i = 0; i < 30; i++) w(`line ${String(i).padStart(2, "0")} xxxxxxxxxxxxxxxxxxxx`);
    });
    const cur = readFileSync(f, "utf8");
    assert.ok(cur.includes("line 29"), "newest line in the live file");
    assert.ok(existsSync(`${f}.1`) && existsSync(`${f}.2`) && !existsSync(`${f}.3`));
  },
);

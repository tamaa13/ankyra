/**
 * Service state for `scripts/svc.sh status`. Only active when the supervisor
 * sets SVC_NAME; writes <SVC_STATE_DIR, default bots/logs>/<SVC_NAME>.state.json (atomic rename,
 * at most every 5 s). Holds no secrets: pid, start time, last tx signature and time, keeper SOL.
 */
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const name = process.env.SVC_NAME;
const dir = process.env.SVC_STATE_DIR ?? join(dirname(fileURLToPath(import.meta.url)), "..", "..", "logs");
const state: Record<string, unknown> = {};
let lastWrite = 0;
let pending: ReturnType<typeof setTimeout> | null = null;

function flush(): void {
  if (!name) return;
  pending = null;
  lastWrite = Date.now();
  try {
    mkdirSync(dir, { recursive: true });
    const f = join(dir, `${name}.state.json`);
    writeFileSync(`${f}.tmp`, JSON.stringify(state));
    renameSync(`${f}.tmp`, f);
  } catch {
    /* status is best effort */
  }
}

export function svcState(patch: Record<string, unknown>): void {
  if (!name) return;
  Object.assign(state, patch, { updatedAt: Math.floor(Date.now() / 1000) });
  const wait = 5000 - (Date.now() - lastWrite);
  if (wait <= 0) flush();
  else pending ??= setTimeout(flush, wait).unref();
}

export function svcStarted(): void {
  svcState({ pid: process.pid, startedAt: Math.floor(Date.now() / 1000) });
  flush();
}

export function svcTx(sig: string): void {
  svcState({ lastTxSig: sig, lastTxAt: Math.floor(Date.now() / 1000) });
}

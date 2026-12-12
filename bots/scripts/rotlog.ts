/**
 * stdin → <file> with size rotation (used by scripts/svc-run.sh).
 *   node scripts/rotlog.ts <file> [maxMB=20] [keep=5]
 * When <file> passes maxMB it becomes <file>.1 (… <file>.<keep>, oldest dropped).
 */
import { appendFileSync, existsSync, renameSync, rmSync, statSync } from "node:fs";
import { createInterface } from "node:readline";

const file: string = process.argv[2] ?? "";
if (!file) throw new Error("usage: rotlog.ts <file> [maxMB] [keep]");
const maxBytes = Number(process.argv[3] ?? 20) * 1024 * 1024;
const keep = Number(process.argv[4] ?? 5);
let size = existsSync(file) ? statSync(file).size : 0;
// svc.sh stop sends SIGINT to the whole pane: keep writing until the service itself closes stdout,
// so its shutdown lines (e.g. the MM cancelling quotes) are not lost.
process.on("SIGINT", () => {});
process.on("SIGHUP", () => {});

function rotate(): void {
  if (existsSync(`${file}.${keep}`)) rmSync(`${file}.${keep}`);
  for (let i = keep - 1; i >= 1; i--) if (existsSync(`${file}.${i}`)) renameSync(`${file}.${i}`, `${file}.${i + 1}`);
  if (existsSync(file)) renameSync(file, `${file}.1`);
  size = 0;
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY })) {
  // stderr lines (stack traces) bypass the services' logger: strip RPC API keys here too
  const out = line.replace(/(api[-_]?key=)[^&\s"']+/gi, "$1<redacted>") + "\n";
  if (size + out.length > maxBytes) rotate();
  appendFileSync(file, out);
  size += Buffer.byteLength(out);
}

/**
 * Is the deployment complete and usable on this machine? Exits 1 when a default service (scripts/svc.sh SERVICES)
 * is not running here, or the program's freshness limits fail (oracle age, σ age).
 *
 *   pnpm fallback:check    (after `SVC_FALLBACK=1 scripts/svc.sh start`, and after any deploy)
 *
 * "Running" means the pid in logs/<svc>.state.json is alive and is that service's main.ts, so it works for tmux
 * (svc.sh) and systemd alike. Reads only.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Connection } from "@solana/web3.js";
import { MAX_SIGMA_AGE_SEC } from "@ankyra/shared";
import { anchorEngine } from "../src/chain/anchor.ts";
import { keyPath, loadKeypair, rpcUrl } from "../src/lib/cluster.ts";
import { fallbackProblems } from "../src/lib/fallbackCheck.ts";
import { readOracle } from "../src/lib/oracle.ts";

const bots = join(dirname(fileURLToPath(import.meta.url)), "..");
const logs = process.env.SVC_LOG_DIR ?? join(bots, "logs");
const services = (readFileSync(join(bots, "scripts", "svc.sh"), "utf8").match(/^SERVICES=\(([^)]*)\)/m)?.[1] ?? "")
  .split(/\s+/)
  .filter(Boolean);

function running(svc: string): boolean {
  const f = join(logs, `${svc}.state.json`);
  if (!existsSync(f)) return false;
  const pid = Number((JSON.parse(readFileSync(f, "utf8")) as { pid?: number }).pid);
  if (!(pid > 0)) return false;
  try {
    return execFileSync("ps", ["-p", String(pid), "-o", "args="], { encoding: "utf8" }).includes(`src/${svc}/main.ts`);
  } catch {
    return false;
  }
}

const conn = new Connection(rpcUrl(), "confirmed");
const engine = anchorEngine({ conn, cluster: "devnet", keeper: loadKeypair(keyPath("keeper")) });
const now = Math.floor(Date.now() / 1000);
const assets = ["SOL", "BTC"] as const;
const oracleAgeSec: Record<string, number> = {};
const sigmaAgeSec: Record<string, number | null> = {};
for (const a of assets) {
  oracleAgeSec[a] = now - (await readOracle(conn, a)).publishTime;
  const s = await engine.getSigmaState(a);
  sigmaAgeSec[a] = s.updatedTs === null ? null : now - s.updatedTs;
}
const maxOracleAgeSec = Math.min(...(await Promise.all(assets.map((a) => engine.oracleMaxAgeSec!(a)))));
const svc = services.map((name) => ({ name, running: running(name) }));
const problems = fallbackProblems({
  services: svc,
  oracleAgeSec,
  maxOracleAgeSec,
  sigmaAgeSec,
  maxSigmaAgeSec: MAX_SIGMA_AGE_SEC,
});

console.log(`services: ${svc.map((s) => `${s.name} ${s.running ? "running" : "DOWN"}`).join(", ")}`);
console.log(`oracle age: ${assets.map((a) => `${a} ${oracleAgeSec[a]} s`).join(", ")} (max ${maxOracleAgeSec} s)`);
console.log(
  `σ age: ${assets.map((a) => `${a} ${sigmaAgeSec[a] ?? "never"} s`).join(", ")} (max ${MAX_SIGMA_AGE_SEC} s)`,
);
for (const p of problems) console.log(`FAIL ${p}`);
console.log(problems.length ? `${problems.length} problem(s)` : "all checks passed");
process.exitCode = problems.length ? 1 : 0;

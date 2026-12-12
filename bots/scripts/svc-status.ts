/**
 * `scripts/svc.sh status`: one line per service from <SVC_LOG_DIR>/<svc>.state.json (written by
 * the services, src/lib/svcState.ts) and the tmux window list. No RPC calls.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.SVC_LOG_DIR ?? "logs";
const windows = new Set((process.env.SVC_WINDOWS ?? "").split(/\s+/).filter(Boolean));
const now = Math.floor(Date.now() / 1000);
const ago = (t?: number) => {
  if (!t) return "—";
  const s = Math.max(0, now - t);
  return s < 120
    ? `${s}s`
    : s < 7200
      ? `${Math.round(s / 60)}m`
      : s < 172800
        ? `${(s / 3600).toFixed(1)}h`
        : `${Math.round(s / 86400)}d`;
};
const alive = (pid?: number) => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const rows: string[][] = [["service", "state", "uptime", "restarts", "last tx", "tx age", "log age"]];
let keeperSol: { sol?: number; at?: number } = {};
for (const svc of ["keeper", "mm", "vol", "health", "watchdog"]) {
  const f = join(dir, `${svc}.state.json`);
  const st = existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as Record<string, number | string | undefined>) : {};
  const log = join(dir, `${svc}.log`);
  const logAge = existsSync(log) ? ago(Math.floor(statSync(log).mtimeMs / 1000)) : "—";
  const restarts = existsSync(join(dir, `${svc}.restarts`))
    ? readFileSync(join(dir, `${svc}.restarts`), "utf8").trim()
    : "—";
  const up = windows.has(svc) && alive(Number(st.pid));
  const state = up ? "running" : windows.has(svc) ? "restarting" : "stopped";
  const sig =
    typeof st.lastTxSig === "string"
      ? `${st.lastTxSig.slice(0, 10)}…`
      : svc === "health" && st.lastRowAt
        ? `row ${ago(Number(st.lastRowAt))} ago`
        : svc === "watchdog" && st.lastCheckAt
          ? `${st.openIncidents ?? 0} open alerts`
          : "—";
  rows.push([svc, state, up ? ago(Number(st.startedAt)) : "—", restarts, sig, ago(Number(st.lastTxAt)), logAge]);
  if (svc === "keeper") keeperSol = { sol: Number(st.keeperSol), at: Number(st.keeperSolAt) };
}
const w = rows[0]!.map((_, i) => Math.max(...rows.map((r) => r[i]!.length)));
for (const r of rows) console.log(r.map((c, i) => c.padEnd(w[i]!)).join("  "));
console.log(
  Number.isFinite(keeperSol.sol)
    ? `keeper SOL: ${keeperSol.sol!.toFixed(3)} (read ${ago(keeperSol.at)} ago; alert below ${process.env.KEEPER_LOW_SOL ?? 0.3})`
    : "keeper SOL: — (written by the keeper every 5 min)",
);

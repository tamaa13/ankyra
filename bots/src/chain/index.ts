/**
 * Engine factory.
 *   ENGINE=sim (or --dry-run)  in-memory SimEngine: logs what would be sent; real prices
 *   ENGINE=anchor (default)    the deployed program (devnet or a local validator)
 * Keys: ~/.config/ankyra/bots/{keeper,mm,pusher}.json (or KEEPER_KEYPAIR / MM_KEYPAIR / PUSHER_KEYPAIR).
 */
import { svcTx } from "../lib/svcState.ts";
import { existsSync } from "node:fs";
import type { Connection, Keypair } from "@solana/web3.js";
import type { Engine } from "./engine.ts";
import { simEngine } from "./sim.ts";
import { anchorEngine } from "./anchor.ts";
import { keyPath, loadKeypair } from "../lib/cluster.ts";
import type { Logger } from "../lib/log.ts";

export function engineKind(argv = process.argv): "sim" | "anchor" {
  if (argv.includes("--dry-run")) return "sim";
  return process.env.ENGINE === "sim" ? "sim" : "anchor";
}

function maybeKey(role: "keeper" | "mm" | "pusher"): Keypair | undefined {
  const p = keyPath(role);
  return existsSync(p) ? loadKeypair(p) : undefined;
}

export async function makeEngine(
  role: "keeper" | "mm" | "vol" | "pusher",
  conn: Connection,
  cluster: "devnet" | "localnet",
  log?: Logger,
  sendConn?: Connection,
): Promise<Engine> {
  if (engineKind() === "sim") return simEngine();
  if (role === "pusher") {
    const pusher = maybeKey("pusher");
    if (!pusher) throw new Error(`no oracle authority key at ${keyPath("pusher")}`);
    return anchorEngine({
      conn,
      cluster,
      pusher,
      ...(sendConn ? { sendConn, sendTps: Number(process.env.SEND_TPS ?? 0.2) } : {}),
      ...(log ? { log } : {}),
      onTx: svcTx,
    });
  }
  // keeper and vol sign as Config.keeper; mm signs as the market-maker owner.
  const keeper = role === "mm" ? undefined : maybeKey("keeper");
  const mm = role === "mm" ? maybeKey("mm") : undefined;
  if (!keeper && !mm)
    throw new Error(
      `no ${role === "mm" ? "mm" : "keeper"} key at ${keyPath(role === "mm" ? "mm" : "keeper")} (run pnpm setup:keys)`,
    );
  return anchorEngine({
    conn,
    cluster,
    ...(sendConn ? { sendConn, sendTps: Number(process.env.SEND_TPS ?? (role === "mm" ? 0.5 : 0.3)) } : {}),
    ...(keeper ? { keeper } : {}),
    ...(mm ? { mm } : {}),
    ...(log ? { log } : {}),
    mmOutcomeUsdc: Number(process.env.MM_OUTCOME_USDC ?? 2_500),
    mmPerpUsdc: Number(process.env.MM_PERP_USDC ?? 100_000),
    liquidatorUsdc: Number(process.env.LIQUIDATOR_USDC ?? 20_000),
    onTx: svcTx,
    ...(role === "mm" && process.env.MM_ROLE === "standby" ? { mmRole: "standby" as const } : {}),
  });
}

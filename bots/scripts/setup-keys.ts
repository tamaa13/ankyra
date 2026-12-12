/**
 * Create the bots' devnet keypairs (once) and optionally airdrop devnet SOL.
 *   keeper.json   keeper role: init/close markets, set σ, settle/claim cranks, liquidator, auto-roll
 *   mm.json       market maker owner (sub-accounts per market)
 * Stored OUTSIDE the repo in ~/.config/ankyra/bots/ (dir 0700, files 0600), or ANKYRA_KEYS_DIR.
 * Devnet/localnet only (cluster guard).
 *
 *   node scripts/setup-keys.ts            create missing keys, print pubkeys + balances
 *   node scripts/setup-keys.ts --airdrop  also request 1 devnet SOL for each key below 0.5 SOL
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { LAMPORTS_PER_SOL, Keypair } from "@solana/web3.js";
import { connectGuarded, keyPath, keysDir, loadKeypair } from "../src/lib/cluster.ts";

const ROLES = ["keeper", "mm"] as const;
mkdirSync(keysDir(), { recursive: true, mode: 0o700 });

const { conn, cluster } = await connectGuarded();
const airdrop = process.argv.includes("--airdrop");
console.log(`cluster: ${cluster}   keys: ${keysDir()}`);
for (const role of ROLES) {
  const path = keyPath(role);
  if (!existsSync(path)) {
    const kp = Keypair.generate();
    writeFileSync(path, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
    console.log(`created ${role}`);
  }
  const kp = loadKeypair(path);
  let bal = await conn.getBalance(kp.publicKey);
  if (airdrop && bal < 0.5 * LAMPORTS_PER_SOL) {
    try {
      const sig = await conn.requestAirdrop(kp.publicKey, LAMPORTS_PER_SOL);
      await conn.confirmTransaction(sig, "confirmed");
      bal = await conn.getBalance(kp.publicKey);
    } catch (e) {
      console.log(
        `  airdrop for ${role} failed: ${(e as Error).message.split("\n")[0]}. The devnet RPC faucet answers 410 (closed): fund this key from https://faucet.solana.com or another devnet wallet.`,
      );
    }
  }
  console.log(`${role.padEnd(7)} ${kp.publicKey.toBase58()}  ${(bal / LAMPORTS_PER_SOL).toFixed(4)} SOL`);
}

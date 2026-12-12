// Read-only verification of the Ankyra devnet deployment. No keys needed.
//   npm run verify            (public devnet RPC)
//   ANKYRA_RPC=<url> npm run verify
// Prints: program id / upgrade authority / on-chain code hash (vs the recorded build), the roles and
// both push oracles, vault vs everything owed (exact, 1e-12 USDC), insurance, market/account counts,
// and the latest outcome settlements with their lag from expiry. Exits 1 if any check fails.
import { AnchorProvider, Program, Wallet } from "@anchor-lang/core";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import idl from "../client/src/idl/ankyra.json" with { type: "json" };

const RPC = process.env.ANKYRA_RPC ?? "https://api.devnet.solana.com";
const PROGRAM_ID = new PublicKey((idl as any).address);
const deployments = JSON.parse(readFileSync(new URL("../deployments/devnet-longtail.json", import.meta.url), "utf8"));
const connection = new Connection(RPC, { commitment: "confirmed", disableRetryOnRateLimit: true });
const program = new Program(idl as any, new AnchorProvider(connection, new Wallet(Keypair.generate()), {}));
const pda = (s: string) => PublicKey.findProgramAddressSync([Buffer.from(s)], PROGRAM_ID)[0];
const big = (x: any) => BigInt(x.toString());
const usd = (x: bigint) => (Number(x) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 6 });
const ok = (b: boolean) => (b ? "OK " : "FAIL");
let failures = 0;
const check = (b: boolean) => { if (!b) failures++; return ok(b); };

// 1. program, authority, code hash
const progAcc = await connection.getAccountInfo(PROGRAM_ID);
const programData = new PublicKey(progAcc!.data.subarray(4, 36));
const pd = await connection.getAccountInfo(programData);
const authority = pd!.data[12] === 1 ? new PublicKey(pd!.data.subarray(13, 45)).toBase58() : "none (immutable)";
const code = pd!.data.subarray(45);
const want = deployments.current;
const hash = createHash("sha256").update(code.subarray(0, want.so_bytes)).digest("hex");
console.log(`Ankyra devnet verification  (rpc: ${RPC.includes("api-key") ? "<private rpc>" : RPC})`);
console.log(`\n[program]`);
console.log(`  id                ${PROGRAM_ID.toBase58()}  (executable: ${progAcc!.executable})`);
console.log(`  upgrade authority ${authority}`);
console.log(`  code sha256       ${hash}`);
console.log(`  ${check(hash === want.sha256)} matches the recorded build (${want.so_bytes} bytes, \`cargo build-sbf --arch v3\` of this source)`);

// 2. roles, the push oracles, solvency
const [users, markets, cfg] = await Promise.all([
  program.account.userAccount.all(),
  program.account.market.all(),
  program.account.config.fetch(pda("config")) as Promise<any>,
]);
const perps = [0, 1].map((a) => markets.find((m: any) => m.publicKey.equals(cfg.assets[a].perpMarket))!.account as any);
const now = Math.floor(Date.now() / 1000);
console.log(`\n[config]  ${pda("config").toBase58()}`);
console.log(`  admin ${cfg.admin.toBase58()}   keeper ${cfg.keeper.toBase58()}`);
console.log(`  oracle authority ${cfg.oracleAuthority.toBase58()}   jump cap ${cfg.maxJumpBps} bps   clock skew ${cfg.maxFutureSkewSec} s`);
for (const [a, name] of ["SOL", "BTC"].entries()) {
  const ac = cfg.assets[a];
  const own = PublicKey.findProgramAddressSync([Buffer.from("oracle"), Buffer.from([a])], PROGRAM_ID)[0];
  const o: any = await program.account.priceOracle.fetch(ac.oracle);
  const at = Number(o.publishTime);
  console.log(`  ${name}  $${usd(big(o.priceE6))} at ${new Date(at * 1000).toISOString()} (${now - at} s old; max ${ac.maxOracleAgeSec} s), ${o.count} pushes in the ring`);
  console.log(`  ${check(ac.oracle.equals(own) && o.authority.equals(cfg.oracleAuthority))} ${name} reads its own PriceOracle PDA, last written by the oracle authority`);
}
let owed = 0n;
const net = [0n, 0n];
let negative = 0;
for (const { account: u } of users as any[]) {
  owed += big(u.collateralE6) * 1_000_000n;
  if (big(u.collateralE6) < 0n) negative++;
  for (let a = 0; a < 2; a++) {
    const p = u.perps[a], m = perps[a], b = big(p.baseLots);
    owed += big(p.quoteE6) * 1_000_000n - b * (big(m.cumFunding) - big(p.fundingSnapshot));
    if (b > 0n) owed -= b * (big(m.cumLossLong) - big(u.lossSnapLong[a]));
    if (b < 0n) owed -= -b * (big(m.cumLossShort) - big(u.lossSnapShort[a]));
    net[a] += b;
  }
}
let escrow = 0n, fees = 0n;
for (const { account: m } of markets as any[]) { escrow += big(m.escrowE6); fees += big(m.feesE6); }
owed += (escrow + fees) * 1_000_000n;
const vault = BigInt((await connection.getTokenAccountBalance(pda("vault"))).value.amount);
const insurance = BigInt((await connection.getTokenAccountBalance(pda("insurance"))).value.amount);
const surplus = vault * 1_000_000n - owed;
console.log(`\n[solvency]  owed = Σ collateral + Σ perp quote − unsettled funding − unsettled socialized loss + Σ escrow + Σ fees`);
console.log(`  vault             ${usd(vault)} USDC`);
console.log(`  owed              ${usd(owed / 1_000_000n)} USDC`);
console.log(`  ${check(surplus >= 0n)} vault ≥ owed (surplus ${(surplus / 1_000_000n).toString()} micro-USDC)`);
console.log(`  ${check(net[0] === 0n && net[1] === 0n)} perp positions net to zero (SOL ${net[0]}, BTC ${net[1]} lots)`);
console.log(`  accounts with negative collateral: ${negative}`);
console.log(`\n[insurance]`);
console.log(`  balance           ${usd(insurance)} USDC`);
console.log(`  paid out          ${usd(big(cfg.totalInsurancePaidE6))}   socialized ${usd(big(cfg.totalSocializedE6))}   bad debt ${usd(big(cfg.badDebtE6))}`);

// 3. counts
const outcomes = (markets as any[]).filter((m) => m.account.side !== 0);
const settled = outcomes.filter((m) => m.account.status === 2);
console.log(`\n[counts]`);
console.log(`  user accounts ${users.length}   markets ${markets.length} (perps ${markets.length - outcomes.length}, outcomes ${outcomes.length}: ${outcomes.length - settled.length} open, ${settled.length} settled & not yet closed)`);
console.log(`  open interest     SOL-PERP ${perps[0].openInterestLots} lots, BTC-PERP ${perps[1].openInterestLots} lots`);

// 4. settlements still on-chain (closed markets are gone; their history is in the tx log)
const recent = settled.sort((a: any, b: any) => b.account.expiryTs - a.account.expiryTs).slice(0, 5);
console.log(`\n[latest settlements]  lag = the first push's publish_time − expiry T`);
if (recent.length === 0) console.log("  (none currently on-chain: settled markets are closed after claims)");
for (const { publicKey, account: m } of recent as any[]) {
  const lag = big(m.settlePublishTime) - big(m.expiryTs);
  const side = m.side === 1 ? "above" : "below";
  console.log(`  ${publicKey.toBase58().slice(0, 8)}… ${m.asset === 0 ? "SOL" : "BTC"} ${side} ${usd(big(m.strikeE6))} T=${new Date(Number(m.expiryTs) * 1000).toISOString()}  price ${usd(big(m.settlePriceE6))}  outcome ${m.outcome === 1 ? "YES" : "NO"}  lag ${lag}s${m.settledLate ? " (LATE)" : ""}`);
}
// 5. Settled events (markets are closed after claims, so the transaction log is the durable
// record). Settlements are cranked by the keeper (Config.keeper, public key), so scan its recent
// transactions one by one (the public RPC rejects batch requests).
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function getTx(sig: string) {
  for (let i = 0; i < 5; i++) {
    try {
      return await connection.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    } catch {
      await sleep(1_000 * (i + 1)); // public RPC rate limit: back off quietly
    }
  }
  return null;
}
const scan = Number(process.env.VERIFY_SCAN ?? 120);
const sigs = (await connection.getSignaturesForAddress(cfg.keeper, { limit: scan })).filter((s) => !s.err);
const found: any[] = [];
for (const s of sigs) {
  if (found.length >= 5) break;
  const tx = await getTx(s.signature);
  await sleep(250);
  for (const l of tx?.meta?.logMessages ?? []) {
    if (!l.startsWith("Program data: ")) continue;
    const ev = program.coder.events.decode(l.slice(14));
    if (ev?.name === "settled") found.push({ sig: s.signature, ...ev.data });
  }
}
console.log(`\n[settlement events]  most recent ${Math.min(found.length, 5)} among the keeper's last ${sigs.length} transactions`);
for (const e of found.slice(0, 5)) {
  const lag = `${big(e.publishTime) - big(e.expiryTs)}s`;
  console.log(`  ${new Date(Number(e.publishTime) * 1000).toISOString()}  market ${e.market.toBase58().slice(0, 8)}…  price ${usd(big(e.priceE6))}  outcome ${e.outcome === 1 ? "YES" : "NO"}  lag ${lag}  tx ${e.sig.slice(0, 10)}…`);
}
console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);

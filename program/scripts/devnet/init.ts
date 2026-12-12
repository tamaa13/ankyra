// Initialise the devnet deployment after the program is deployed. Prints the plan; sends only with --go.
//   PUSHER=<oracle authority pubkey> KEEPER=<keeper pubkey> [COINGECKO_API_KEY=<key>] \
//   ANKYRA_RPC=<url> node --experimental-strip-types scripts/devnet/init.ts [--go]
// Steps, each skipped when already done: init_config (admin = the deployer) -> set_oracle_params (PUSHER, jump cap
// 10%, skew 5 s) -> init_oracle SOL/BTC with CoinGecko's current price and last_updated_at -> set_asset SOL/BTC ->
// both perp markets -> set_keeper(KEEPER). Every transaction is appended to deployments/devnet-longtail.json.
import { AnchorProvider, Program, Wallet, BN } from "@anchor-lang/core";
import { Connection, Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { readFileSync, writeFileSync } from "node:fs";
import idl from "../../client/src/idl/ankyra.json" with { type: "json" };

const GO = process.argv.includes("--go");
const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`set ${k} (a pubkey)`);
  return new PublicKey(v);
};
const PUSHER = need("PUSHER");
const KEEPER = need("KEEPER");
const RPC = process.env.ANKYRA_RPC ?? "https://api.devnet.solana.com";
const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const walletPath = process.env.ANKYRA_WALLET ?? `${process.env.HOME}/.config/ankyra/deployer.json`;
const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(walletPath, "utf8"))));
const connection = new Connection(RPC, "confirmed");
const program = new Program(idl as any, new AnchorProvider(connection, new Wallet(admin), { commitment: "confirmed" }));
const PROGRAM_ID = program.programId;

const pda = (seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];
const seed = (s: string) => pda([Buffer.from(s)]);
const oraclePda = (asset: number) => pda([Buffer.from("oracle"), Buffer.from([asset])]);
const perpPda = (asset: number) => pda([Buffer.from("market"), Buffer.from([asset]), Buffer.from([0]), Buffer.alloc(8), Buffer.alloc(8)]);
const exists = async (k: PublicKey) => (await connection.getAccountInfo(k)) !== null;
const label = (s: string) => Array.from(Buffer.concat([Buffer.from(s), Buffer.alloc(32)]).subarray(0, 32));
const recordPath = new URL("../../deployments/devnet-longtail.json", import.meta.url);
function record(step: string, sig: string, extra: Record<string, unknown> = {}) {
  const d = JSON.parse(readFileSync(recordPath, "utf8"));
  const explorer = `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
  d.steps.push({ step, sig, explorer, at: new Date().toISOString(), ...extra });
  writeFileSync(recordPath, JSON.stringify(d, null, 2) + "\n");
  console.log(`${step}: ${explorer}`);
}

// CoinGecko: the Pro API with a key, else the public API
const key = process.env.COINGECKO_API_KEY;
const base = key ? "https://pro-api.coingecko.com/api/v3" : "https://api.coingecko.com/api/v3";
const res = await fetch(`${base}/simple/price?ids=solana,bitcoin&vs_currencies=usd&include_last_updated_at=true`, { headers: key ? { "x-cg-pro-api-key": key } : {} });
if (!res.ok) throw new Error(`CoinGecko answered ${res.status}`);
const cg: any = await res.json();
const ASSETS = [
  { id: 0, coin: "solana", lots: 1_000, tick: 1_000, sigma: 6000, range: 750, buf: 250 },
  { id: 1, coin: "bitcoin", lots: 10_000, tick: 100_000, sigma: 4000, range: 375, buf: 125 },
].map((a) => ({ ...a, price_e6: Math.round(cg[a.coin].usd * 1e6), publish: cg[a.coin].last_updated_at as number, oracle: oraclePda(a.id) }));

console.log(`program ${PROGRAM_ID.toBase58()}  admin ${admin.publicKey.toBase58()}  pusher ${PUSHER.toBase58()}  keeper ${KEEPER.toBase58()}`);
console.log(`CoinGecko (${key ? "Pro API" : "public API"}):`, ASSETS.map((a) => `${a.coin} $${a.price_e6 / 1e6} at ${new Date(a.publish * 1000).toISOString()}`).join(", "));
if (!GO) {
  console.log("plan only (add --go to send): init_config, set_oracle_params, init_oracle x2, set_asset x2, init perp x2, set_keeper");
  process.exit(0);
}

const config = seed("config");
if (!(await exists(config))) {
  const sig = await program.methods.initConfig({ keeper: admin.publicKey, takerFeeBps: 5, liqFeeBps: 100 })
    .accountsPartial({ admin: admin.publicKey, payer: admin.publicKey, config, usdcMint: seed("usdc_mint"), vault: seed("vault"), insurance: seed("insurance"), tokenProgram: TOKEN_PROGRAM, systemProgram: SystemProgram.programId })
    .rpc();
  record("init_config", sig, { config: config.toBase58() });
}
let cfg: any = await program.account.config.fetch(config);
if (!cfg.oracleAuthority.equals(PUSHER)) {
  const sig = await program.methods.setOracleParams(PUSHER, 1000, 5).accountsPartial({ admin: admin.publicKey, config }).rpc();
  record("set_oracle_params", sig, { authority: PUSHER.toBase58(), maxJumpBps: 1000, maxFutureSkewSec: 5 });
}
for (const a of ASSETS) {
  if (!(await exists(a.oracle))) {
    const sig = await program.methods.initOracle(a.id, new BN(a.price_e6), new BN(a.publish))
      .accountsPartial({ admin: admin.publicKey, payer: admin.publicKey, config, oracle: a.oracle, systemProgram: SystemProgram.programId })
      .rpc();
    record(`init_oracle_${a.id}`, sig, { oracle: a.oracle.toBase58(), priceE6: a.price_e6, publishTime: a.publish });
  }
}
cfg = await program.account.config.fetch(config);
for (const a of ASSETS) {
  if (cfg.assets[a.id].enabled !== 1) {
    // max_oracle_age_sec 300: CoinGecko's last_updated_at moves about every two minutes for these coins
    const sig = await program.methods.setAsset(a.id, {
      oracle: a.oracle, feedId: label(`coingecko:${a.coin}`), lotsPerUnit: new BN(a.lots), tickE6: new BN(a.tick), sigmaBps: a.sigma,
      rangeBps: a.range, bufferBps: a.buf, floorBps: a.buf, haircutBps: 1000, strikeEpsBps: 5, maxOracleAgeSec: 300, fundingCapPpm: 500, gridN: 13,
    }).accountsPartial({ admin: admin.publicKey, config, oracle: a.oracle }).rpc();
    record(`set_asset_${a.id}`, sig, { maxOracleAgeSec: 300 });
  }
  const perp = perpPda(a.id);
  if (!(await exists(perp))) {
    const sig = await program.methods.initMarket({ asset: a.id, side: 0, strikeE6: new BN(0), expiryTs: new BN(0), series: 0, sigmaOverrideBps: 0 })
      .accountsPartial({ keeper: admin.publicKey, payer: admin.publicKey, config, market: perp, systemProgram: SystemProgram.programId })
      .rpc();
    record(`init_perp_${a.id}`, sig, { market: perp.toBase58() });
  }
}
cfg = await program.account.config.fetch(config);
if (!cfg.keeper.equals(KEEPER)) {
  const sig = await program.methods.setKeeper(KEEPER).accountsPartial({ admin: admin.publicKey, config }).rpc();
  record("set_keeper", sig, { keeper: KEEPER.toBase58() });
}
console.log("init done; config", config.toBase58());
process.exit(0);

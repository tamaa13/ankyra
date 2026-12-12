// A real run against devnet, through this app's own server routes, with a throwaway owner that holds no SOL:
//   GET /api/relay -> build init_user + faucet + deposit -> sign as owner -> POST /api/relay -> read the account back
//   through /api/rpc -> withdraw.
// It proves the fee-payer path a signed-in user takes. Needs the dev server running with .env.local set.
//   pnpm dev   (in another terminal)
//   node --import tsx scripts/devnet-smoke.ts [http://localhost:3200]
// Spends a little of the relay's devnet SOL (the rent of one margin account and one token account).

import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { USDC, usdcAccountOf, userPda } from "../src/lib/chain/program";
import { assetRisk, chainAccount, chainMarket, programFor, readOracle, type ChainMarket } from "../src/lib/chain/read";
import { assemble, deposit, faucet, initUser, marginAccounts, withdraw, type Ctx } from "../src/lib/chain/tx";
import { configPda } from "../src/lib/chain/program";
import { RefusedError, relayDeps, relayPost, sendThroughRelay } from "../src/lib/chain/send";

const base = process.argv[2] ?? "http://localhost:3200";
const connection = new Connection(`${base}/api/rpc`, "confirmed");
const program = programFor(connection);
const explorer = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;

const relayInfo = (await (await fetch(`${base}/api/relay`)).json()) as { feePayer?: string; error?: string };
if (!relayInfo.feePayer) throw new Error(`relay: ${relayInfo.error}`);
const relay = new PublicKey(relayInfo.feePayer);
const owner = Keypair.generate();
const ctx: Ctx = { program, owner: owner.publicKey, relay };
console.log(
  "relay",
  relay.toBase58(),
  "| owner",
  owner.publicKey.toBase58(),
  "| owner SOL",
  await connection.getBalance(owner.publicKey),
);

async function send(label: string, ixs: Awaited<ReturnType<typeof initUser>>[]): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
  const tx = assemble(ixs, relay, blockhash);
  tx.partialSign(owner);
  const signed = tx.serialize({ requireAllSignatures: false });
  let signature: string;
  try {
    signature = await sendThroughRelay(signed, lastValidBlockHeight, relayDeps(connection, base));
  } catch (e) {
    if (e instanceof RefusedError) throw new Error(`${label}: ${e.status} ${e.message}\n${(e.logs ?? []).join("\n")}`);
    throw e;
  }
  // posting the same bytes again after it landed must come back as the same signature, not as a second transaction
  const again = await relayPost(signed, base);
  if (again.status !== 200 || again.signature !== signature)
    throw new Error(`${label}: a re-post answered ${again.status} ${again.signature} ${again.error ?? ""}`);
  console.log(`${label}: ${explorer(signature)} (a re-post of the same bytes returned the same signature)`);
  return signature;
}

// what the venue looks like
const cfg = await program.account.config.fetch(configPda());
const risk = { SOL: assetRisk(cfg, 0), BTC: assetRisk(cfg, 1) };
for (const a of ["SOL", "BTC"] as const) {
  const info = await connection.getAccountInfo(risk[a].oracle);
  const o = info ? readOracle(info.data) : null;
  const perp = chainMarket(risk[a].perpMarket, await program.account.market.fetch(risk[a].perpMarket));
  console.log(
    `${a}: oracle ${o?.price.toFixed(a === "SOL" ? 3 : 1)} (age ${o ? Math.round(Date.now() / 1000 - o.publishTime) : "?"}s) sigma ${risk[a].sigma} (posted ${Math.round((Date.now() / 1000 - risk[a].sigmaUpdated) / 60)} min ago) | perp book: ${perp.bids.length} bids, ${perp.asks.length} asks; best ${perp.bids[0]?.price ?? "-"} / ${perp.asks[0]?.price ?? "-"}`,
  );
}

await send("init_user + faucet 1,000 + deposit 200", [
  await initUser(ctx),
  await faucet(ctx, 1000),
  await deposit(ctx, 200),
]);

const markets = new Map<string, ChainMarket>();
const read = async () => {
  const u = await program.account.userAccount.fetch(userPda(owner.publicKey));
  const wallet = await connection.getTokenAccountBalance(usdcAccountOf(owner.publicKey));
  return { account: chainAccount(u, risk, markets), wallet: Number(wallet.value.amount) / USDC };
};
let s = await read();
console.log(
  "after deposit: collateral",
  s.account.collateral,
  "| wallet",
  s.wallet,
  "| legs",
  s.account.legs.length,
  "| perps",
  Object.keys(s.account.perps).length,
);

// an account with no perp only needs free cash, but pass the oracles anyway: it is what a trading account sends
await send("withdraw 50", [
  await withdraw(
    ctx,
    50,
    marginAccounts([risk.SOL.perpMarket, risk.BTC.perpMarket], [risk.SOL.oracle, risk.BTC.oracle]),
  ),
]);
s = await read();
console.log(
  "after withdraw: collateral",
  s.account.collateral,
  "| wallet",
  s.wallet,
  "| owner SOL",
  await connection.getBalance(owner.publicKey),
  "(never held any)",
);

// the relay must refuse what it should not sign
const { blockhash } = await connection.getLatestBlockhash();
const { SystemProgram, Transaction } = await import("@solana/web3.js");
const drain = new Transaction({ feePayer: relay, recentBlockhash: blockhash }).add(
  SystemProgram.transfer({ fromPubkey: relay, toPubkey: owner.publicKey, lamports: 1_000_000 }),
);
const refused = await fetch(`${base}/api/relay`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    tx: drain.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"),
  }),
});
console.log("a transfer of the relay's SOL:", refused.status, ((await refused.json()) as { error: string }).error);
const blocked = await fetch(`${base}/api/rpc`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "requestAirdrop", params: [owner.publicKey.toBase58(), 1] }),
});
console.log(
  "requestAirdrop through /api/rpc:",
  blocked.status,
  ((await blocked.json()) as { error: { message: string } }).error.message,
);

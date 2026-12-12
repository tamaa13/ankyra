// Read-only: show a user's sub-account state and the events of its recent transactions. No keys needed.
//   node --experimental-strip-types scripts/devnet/inspect_user.ts <owner_wallet> [sub_id] [n_txs]
import { AnchorProvider, Program, Wallet } from "@anchor-lang/core";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import idl from "../../client/src/idl/ankyra.json" with { type: "json" };

const RPC = process.env.ANKYRA_RPC ?? "https://api.devnet.solana.com";
const connection = new Connection(RPC, { commitment: "confirmed", disableRetryOnRateLimit: true });
const program = new Program(idl as any, new AnchorProvider(connection, new Wallet(Keypair.generate()), {}));
const owner = new PublicKey(process.argv[2]);
const sub = Number(process.argv[3] ?? 0);
const n = Number(process.argv[4] ?? 15);
const sb = Buffer.alloc(2); sb.writeUInt16LE(sub);
const user = PublicKey.findProgramAddressSync([Buffer.from("user"), owner.toBuffer(), sb], program.programId)[0];
const usd = (x: any) => (Number(x.toString()) / 1e6).toFixed(6);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

console.log(`owner ${owner.toBase58()}  SOL balance ${(await connection.getBalance(owner)) / 1e9}`);
const u: any = await program.account.userAccount.fetchNullable(user);
if (!u) { console.log(`no UserAccount at ${user.toBase58()} (sub ${sub})`); process.exit(1); }
console.log(`user ${user.toBase58()} (sub ${sub})  collateral ${usd(u.collateralE6)}  locked ${usd(u.lockedE6)}  deposited ${usd(u.totalDepositedE6)}  withdrawn ${usd(u.totalWithdrawnE6)}  has_perp ${u.hasPerp}`);
["SOL", "BTC"].forEach((a, i) => {
  const p = u.perps[i];
  if (p.baseLots.toString() !== "0" || p.openBidLots.toString() !== "0" || p.openAskLots.toString() !== "0")
    console.log(`  ${a}-PERP base ${p.baseLots} lots  quote ${usd(p.quoteE6)}  open bid/ask ${p.openBidLots}/${p.openAskLots}  realized ${usd(p.realizedPnlE6)}`);
});
for (const l of u.legs) {
  if (l.market.equals(PublicKey.default)) continue;
  console.log(`  leg ${l.market.toBase58().slice(0, 8)}… ${["", "SOL", "BTC"][l.asset + 1]} ${l.side === 1 ? "above" : "below"} ${usd(l.strikeE6)} T=${new Date(Number(l.expiryTs) * 1000).toISOString()}  qty ${l.qty} (${Number(l.qty) > 0 ? "YES" : "NO"})  open bid/ask ${l.openBidLots}/${l.openAskLots}  auto-roll cap ${usd(l.rollMaxPremiumE6)}`);
}
const sigs = await connection.getSignaturesForAddress(user, { limit: n });
console.log(`\nlast ${sigs.length} transactions touching this sub-account (newest first):`);
for (const s of sigs) {
  let tx = null;
  for (let i = 0; i < 5 && !tx; i++) { try { tx = await connection.getTransaction(s.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }); } catch { await sleep(1000 * (i + 1)); } }
  await sleep(250);
  const evs = (tx?.meta?.logMessages ?? []).filter((l) => l.startsWith("Program data: ")).map((l) => program.coder.events.decode(l.slice(14))).filter(Boolean) as any[];
  const ix = (tx?.meta?.logMessages ?? []).filter((l) => l.startsWith("Program log: Instruction: ")).map((l) => l.slice(26));
  console.log(`  ${new Date((s.blockTime ?? 0) * 1000).toISOString()} ${s.err ? "FAILED" : "ok    "} ${ix.join("+")}  ${s.signature.slice(0, 12)}…`);
  for (const e of evs) {
    const d = Object.fromEntries(Object.entries(e.data).map(([k, v]: any) => [k, v?.toBase58 ? v.toBase58().slice(0, 8) + "…" : v?.toString?.() ?? v]));
    console.log(`      ${e.name} ${JSON.stringify(d)}`);
  }
}
process.exit(0);

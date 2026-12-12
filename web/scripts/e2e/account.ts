// One owner's margin account as the chain holds it, for the E2E checks (Portfolio and History must match the on-chain
// account after every action): collateral, each perp (size signed: short below zero, entry), each
// contract held (market, side, strike, expiry, quantity, cost, auto-renew ceiling) and the owner's USDC. Decoded with the
// web app's own readers. Reads only that account, Config and the markets it touches.
//   cd web && FILM_RPC=<rpc> npx tsx scripts/e2e/account.ts <owner address>
import { Connection, PublicKey } from "@solana/web3.js";
import { USDC, configPda, perpMarketPda, usdcAccountOf, userPda } from "../../src/lib/chain/program";
import { assetRisk, chainAccount, chainMarket, programFor } from "../../src/lib/chain/read";

const owner = new PublicKey(process.argv[2]);
const conn = new Connection(process.env.FILM_RPC || "https://api.devnet.solana.com", "confirmed");
const program = programFor(conn);

const cfg = await program.account.config.fetch(configPda());
const risk = { SOL: assetRisk(cfg, 0), BTC: assetRisk(cfg, 1) };
const user = userPda(owner);
const [ui, usdc] = await conn.getMultipleAccountsInfo([user, usdcAccountOf(owner)]);
let out: Record<string, unknown> = { owner: owner.toBase58(), user: user.toBase58(), exists: !!ui };
const wallet = usdc ? Number(usdc.data.readBigUInt64LE(64)) / USDC : 0;
if (ui) {
  const u = program.coder.accounts.decode("userAccount", ui.data);
  const keys = [
    perpMarketPda(0),
    perpMarketPda(1),
    ...(u.legs as { market: PublicKey }[])
      .map((l) => l.market)
      .filter((k) => k.toBase58() !== "11111111111111111111111111111111"),
  ];
  const infos = await conn.getMultipleAccountsInfo(keys);
  const markets = new Map(
    keys.flatMap((k, i) =>
      infos[i]
        ? [[k.toBase58(), chainMarket(k, program.coder.accounts.decode("market", infos[i]!.data))] as const]
        : [],
    ),
  );
  const a = chainAccount(u as never, risk, markets);
  out = {
    ...out,
    collateral: a.collateral,
    perps: Object.values(a.perps).map((p) => ({ asset: p!.asset, size: p!.size, entry: p!.entry })),
    legs: a.legs.map((l) => ({
      market: l.market.id,
      asset: l.market.asset,
      side: l.market.side,
      strike: l.market.strike,
      expiry: l.market.expiry,
      series: l.market.series,
      qty: l.qty,
      cost: l.cost,
      roll: l.roll,
    })),
  };
}
console.log(JSON.stringify({ ...out, wallet }));

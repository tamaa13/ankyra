// The film's product figures (on film/capture/product5.py's take), checked three ways: against the chain (the
// order's transaction and the accounts it left), against the margin engine run on those accounts, and against the
// screen's own arithmetic. Reads public devnet, not the site's key.
//   cd web && pnpm exec tsx ../film/tools/verify5.ts addresses
//   cd web && pnpm exec tsx ../film/tools/verify5.ts explore <signature>
//   cd web && pnpm exec tsx ../film/tools/verify5.ts verify <marks.json> <out.json>
import { readFileSync, writeFileSync } from "node:fs";
import { BorshCoder, EventParser, type Idl } from "../../web/node_modules/@anchor-lang/core";
import { Connection, PublicKey } from "../../web/node_modules/@solana/web3.js";
import { IDL, PROGRAM_ID, USDC, configPda, perpMarketPda, userPda, usdcAccountOf } from "../../web/src/lib/chain/program";
import { assetRisk, bookOf, chainAccount, chainMarket, fees as readFees, liveMarket, perpStats, programFor, readOracle, type ChainMarket } from "../../web/src/lib/chain/read";
import type { AccountState, Venue } from "../../web/src/lib/client/types";
import { summarize } from "../../web/src/lib/client/view";
import { ASSETS, type Asset } from "../../web/src/lib/engine/params";
import type { OutcomeMarket } from "../../web/src/lib/venue/sim";

// (FILM_RPC: Ankyra's own RPC when given, never printed; else the public devnet endpoint, which refuses bursts)
const RPC = process.env.FILM_RPC || "https://api.devnet.solana.com";
const conn = new Connection(RPC, "confirmed");
const coder = new BorshCoder(IDL as Idl);
const parser = new EventParser(PROGRAM_ID, coder);
const plain = (x: unknown): unknown => JSON.parse(JSON.stringify(x, (_k, v) => (v && typeof v === "object" && "toBase58" in v ? v.toBase58() : typeof v === "bigint" ? v.toString() : v)));

async function decodeTx(sig: string) {
  const tx = await conn.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
  if (!tx) throw new Error("transaction not found: " + sig);
  const keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses }).staticAccountKeys.map((k) => k.toBase58());
  const ixs = tx.transaction.message.compiledInstructions
    .filter((ix) => keys[ix.programIdIndex] === PROGRAM_ID.toBase58())
    .map((ix) => {
      const d = coder.instruction.decode(Buffer.from(ix.data));
      return { name: d?.name ?? "?", data: plain(d?.data), accounts: ix.accountKeyIndexes.map((i) => keys[i]) };
    });
  const events = [...parser.parseLogs(tx.meta?.logMessages ?? [])].map((e) => ({ name: e.name, data: plain(e.data) as Record<string, unknown> }));
  return { tx, keys, ixs, events, feePayer: keys[0], err: tx.meta?.err ?? null, blockTime: tx.blockTime ?? 0, slot: tx.slot };
}

async function main() {
const mode = process.argv[2];
if (mode === "addresses") {
  const cfg = await programFor(conn).account.config.fetch(configPda());
  const risk = riskOf(cfg as never);
  console.log(JSON.stringify({ program: PROGRAM_ID.toBase58(), config: configPda().toBase58(), solPerp: perpMarketPda(0).toBase58(), solOracle: risk.SOL.oracle.toBase58() }));
} else if (mode === "outcomes") {
  // the SOL protection markets open now: the capture snapshots all of them where the Portfolio is shown
  const all = await programFor(conn).account.market.all();
  const now = Math.floor(Date.now() / 1000);
  const ids = all.map((m) => chainMarket(m.publicKey, m.account as never)).filter((m) => m.asset === "SOL" && m.outcome && m.status === "active" && m.outcome.expiry > now).map((m) => m.outcome!.id);
  console.log(JSON.stringify(ids));
} else if (mode === "explore") {
  const d = await decodeTx(process.argv[3]);
  console.log(JSON.stringify({ feePayer: d.feePayer, err: d.err, blockTime: d.blockTime, ixs: d.ixs.map((i) => ({ name: i.name, data: i.data, accounts: i.accounts.length })), events: d.events }, null, 1));
} else if (mode === "verify") {
  const M = JSON.parse(readFileSync(process.argv[3], "utf8"));
  const out = await verify(M);
  writeFileSync(process.argv[4], JSON.stringify(out, null, 1));
  for (const r of out.checks) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.what}: screen ${r.screen} | ${r.against}`);
}
}
main();

/** the venue at `now` (seconds), as the client builds it from the same accounts (web/src/lib/client/chain.ts chainVenue) */
function venueOf(now: number, markets: Map<string, ChainMarket>, risk: ReturnType<typeof riskOf>, cfg: Parameters<typeof readFees>[0], oracle: Record<Asset, { price: number } | null>): Venue {
  const outs = { SOL: [], BTC: [] } as Record<Asset, OutcomeMarket[]>;
  for (const m of markets.values()) if (m.outcome && m.status === "active" && m.outcome.expiry > now) outs[m.asset].push(m.outcome);
  for (const a of ASSETS) outs[a].sort((x, y) => x.expiry - y.expiry || x.strike - y.strike);
  const EMPTY = { bids: [], asks: [] } as unknown as ReturnType<typeof bookOf>;
  return {
    source: "devnet",
    now,
    price: { SOL: oracle.SOL?.price ?? null, BTC: oracle.BTC?.price ?? null },
    sigma: { SOL: risk.SOL.sigma, BTC: risk.BTC.sigma },
    params: { SOL: risk.SOL.params, BTC: risk.BTC.params },
    fees: readFees(cfg),
    markets: outs,
    book: (m: OutcomeMarket) => {
      const cm = markets.get(m.id);
      return cm ? bookOf(liveMarket(cm, now)) : EMPTY;
    },
    perpBook: (asset: Asset) => {
      const cm = markets.get(risk[asset].perpMarket.toBase58());
      return cm ? bookOf(liveMarket(cm, now)) : EMPTY;
    },
    perpStats: (asset: Asset) => {
      const cm = markets.get(risk[asset].perpMarket.toBase58());
      return cm ? perpStats(cm, risk[asset].fundingCap) : null;
    },
  } as Venue;
}
const riskOf = (cfg: Parameters<typeof assetRisk>[0]) => ({ SOL: assetRisk(cfg, 0), BTC: assetRisk(cfg, 1) });

type Check = { what: string; screen: string; against: string; ok: boolean };

async function verify(M: Record<string, any>) {
  const checks: Check[] = [];
  const add = (what: string, screen: string | number | null | undefined, against: string, ok: boolean) => checks.push({ what, screen: String(screen ?? "(not shown)"), against, ok });
  const num = (x: string | undefined | null) => (x == null ? NaN : Number(String(x).replace(/[$,]/g, "")));
  const hex = (v: unknown) => Number(BigInt("0x" + String(v)));
  const near = (a: number, b: number, tol = 0.005) => Math.abs(a - b) <= tol + 1e-9;
  const said = (k: string) => String(M.said?.[k] ?? "");
  const grab = (k: string, re: RegExp) => said(k).match(re);
  const sig: string = M.order_sig;
  const d = await decodeTx(sig);
  const signers = d.tx.transaction.message.header.numRequiredSignatures;
  const owner = new PublicKey(d.keys[signers > 1 ? 1 : 0]);
  const program = programFor(conn);
  const cfg = await program.account.config.fetch(configPda());
  const risk = riskOf(cfg as never);
  const all = await program.account.market.all();
  const markets = new Map(all.map((m) => [m.publicKey.toBase58(), chainMarket(m.publicKey, m.account as never)] as const));
  const oracle = { SOL: null, BTC: null } as Record<Asset, { price: number; publishTime: number } | null>;
  for (const a of ASSETS) {
    const info = await conn.getAccountInfo(risk[a].oracle);
    oracle[a] = info ? (readOracle(info.data) as never) : null;
  }
  const ev = (n: string) => d.events.filter((e) => e.name === n);
  const ix = (n: string) => d.ixs.find((i) => i.name === n);
  const perpFill = ev("Fill").find((e) => e.data.market === risk.SOL.perpMarket.toBase58())!;
  const outFill = ev("Fill").find((e) => e.data.market !== risk.SOL.perpMarket.toBase58())!;
  const opened = ev("ProtectedOpened")[0];
  const dep = ev("Deposited")[0];
  const perpM = markets.get(risk.SOL.perpMarket.toBase58())!;
  const outM = markets.get(String(outFill.data.market))!;
  const lots = hex(perpFill.data.qty_lots), ticks = hex(perpFill.data.price_ticks);
  const size = lots / (perpM as any).lotsPerUnit || lots / 1000;
  const price = ticks * perpM.tick;
  const fee = hex(perpFill.data.taker_fee_e6) / USDC;
  const contracts = hex(outFill.data.qty_lots);
  const unit = hex(outFill.data.price_ticks) * outM.tick;
  const cost = contracts * unit;
  const deposit = hex(dep.data.amount_e6) / USDC;
  const cap = hex(ix("set_auto_roll")!.data && (ix("set_auto_roll")!.data as any).max_premium_e6) / USDC;
  const o = outM.outcome!;
  const expiry = o.expiry;
  const wib = (sec: number) => new Date(sec * 1000).toLocaleString("en-GB", { timeZone: "Asia/Jakarta", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }).replace(",", "");
  const left = (sec: number) => { const h = Math.floor(sec / 3600); return `${Math.floor(h / 24)}d ${h % 24}h`; };
  const at = (k: string) => M.t0_epoch + (M.marks?.[k] ?? 0);
  const fx = (x: number) => x.toFixed(2);

  // the transaction itself
  add("The order went through, in one transaction", "DONE · Position and protection opened.", `tx ${sig.slice(0, 8)}…: no error; deposit, place_protected, set_auto_roll; events Deposited, Fill ×2, ProtectedOpened`, d.err === null && !!opened && !!perpFill && !!outFill && !!dep && grab("done", /Position and protection opened/) !== null);
  add("Network fees paid for the user", grab("dialog", /pay the network fees/)?.[0], `fee payer ${d.feePayer.slice(0, 4)}…, not the user's wallet ${owner.toBase58().slice(0, 4)}…`, d.feePayer !== owner.toBase58());

  // the ticket, at the moment it was read (cost:land), and the same facts from the chain
  // (the order panel as it was at the press; read every 100 ms from 10x to the press, it changed only at Protect's
  //  switch, so this is the panel the film shows from the switch on)
  const tk = said("ticket") || String(M.press_figs?.ticket ?? "");
  const tPos = tk.match(/a position of ([\d.]+) SOL \(about \$(\d+)\)/);
  add("Position size", tPos?.[1], `Fill ${lots} lots = ${size} SOL`, num(tPos?.[1]) === Number(size.toFixed(3)) || near(num(tPos?.[1]), size, 0.0005));
  add("About $500", tPos?.[2], "$50 at 10x", num(tPos?.[2]) === 500);
  const tPay = tk.match(/Pays out if SOL is below ([\d.]+) on (\d+ \w+ \d\d:\d\d)\. Costs \$(\d+\.\d\d)/);
  add("Strike", tPay?.[1], `outcome market ${String(outFill.data.market).slice(0, 4)}…: below ${o.strike}`, near(num(tPay?.[1]), o.strike));
  add("Expiry (WIB)", tPay?.[2], `market expiry ${new Date(expiry * 1000).toISOString()} = ${wib(expiry)} WIB`, tPay?.[2] === wib(expiry));
  add("Protection cost", tPay?.[3], `Fill: ${contracts} contracts × $${fx(unit)} = $${fx(cost)}`, near(num(tPay?.[3]), cost));
  const tYou = tk.match(/You pay now \| \$([\d.,]+) \| \$([\d.]+) margin \+ \$([\d.]+) protection \+ \$([\d.]+) fees/);
  add("You pay now", tYou?.[1], `Deposited $${fx(deposit)}`, near(num(tYou?.[1]), deposit));
  add("Its parts add up", tYou ? `${tYou[2]} + ${tYou[3]} + ${tYou[4]}` : null, "screen arithmetic", !!tYou && near(num(tYou[2]) + num(tYou[3]) + num(tYou[4]), num(tYou[1])));
  const tDay = tk.match(/Protection cost \| \$([\d.]+) a day \| ([\d.]+)% of the position a day, for (\d+d \d+h)/);
  const tRead = at(["figures:land", `cost${M.attempt}:land`, "cost:land"].find((k) => M.marks?.[k] !== undefined)!);
  const days = (expiry - tRead) / 86400;
  add("Cost a day", tDay?.[1], `$${fx(cost)} / ${days.toFixed(3)} days to expiry = $${(cost / days).toFixed(3)}`, near(num(tDay?.[1]), cost / days));
  add("Share of the position a day", tDay?.[2], `${(cost / days).toFixed(3)} / $${(size * price).toFixed(2)} = ${((cost / days) / (size * price) * 100).toFixed(3)}%`, near(num(tDay?.[2]), (cost / days) / (size * price) * 100, 0.006));
  add("Time to expiry", tDay?.[3], `${expiry} − screen time = ${left(expiry - tRead)}`, tDay?.[3] === left(expiry - tRead));

  // the account the order left, read back, and the engine on it
  const userAcc = new PublicKey(String(dep.data.user));
  const u = await program.account.userAccount.fetch(userAcc);
  const acct = chainAccount(u as never, risk as never, markets) as any;
  const a: AccountState = { wallet: 0, collateral: acct.collateral, perps: acct.perps, legs: acct.legs, events: [] } as AccountState;
  const tPf = M.marks?.["pf:full"] ? at("pf:full") : Math.floor(Date.now() / 1000);
  // the price the Portfolio was shown at: the oracle account as read at that moment (product5.py), and the protection
  // markets' books as they were then (one getMultipleAccounts at the same moment). When that read got no answer (the
  // public RPC refuses bursts), the push that was current then, from the oracle's own ring as read now (it keeps the
  // last 32 pushes): of the last two published before the Portfolio was read, the one whose price the screen shows
  // (the newer may have landed on-chain only after the read). None of them: the checks below fail, as they should.
  let pfOracle = M.oracle?.portfolio?.data ? (readOracle(Buffer.from(M.oracle.portfolio.data, "base64")) as any) : null;
  let pfNote = "";
  const ringNow = (oracle.SOL as unknown as { ring?: [number, number][] } | null)?.ring;
  const shown = num(said("positions").replace(/\t/g, " ").match(/[\d.]+ SOL\s+[\d.]+\s+([\d.]+)/)?.[1]);
  // (also when the snapshot came only after a new push had landed: it then holds a later price than the one shown)
  if ((!pfOracle || Math.abs(pfOracle.price - shown) >= 0.005) && ringNow) {
    const hit = ringNow.filter(([t]) => t <= tPf).slice(-2).reverse().find(([, p]) => Math.abs(p - shown) < 0.005);
    if (hit) {
      pfNote = ` (the oracle's push of ${new Date(hit[0] * 1000).toISOString().slice(11, 19)} UTC, read back from its ring: ${pfOracle ? "the snapshot came after the next push" : "the snapshot at that moment got no answer from the RPC"})`;
      pfOracle = { price: hit[1], publishTime: hit[0] };
    }
  }
  const pfMarkets = new Map(markets);
  for (const [addr, data] of Object.entries(M.said?.outcomes_at_portfolio?.accounts ?? {}) as [string, string | null][])
    if (data) pfMarkets.set(addr, chainMarket(new PublicKey(addr), program.coder.accounts.decode("market", Buffer.from(data, "base64")) as never));
  const v = venueOf(Math.floor(tPf), pfMarkets, risk, cfg as never, { ...oracle, SOL: pfOracle ?? oracle.SOL });
  const sWith = summarize(a, v), sBare = summarize({ ...a, legs: a.legs.filter((l: any) => l.market.asset !== "SOL") }, v);
  const liqWith = sWith.liquidation.SOL ?? NaN, liqBare = sBare.liquidation.SOL ?? NaN;
  const tLiq = tk.match(/Liquidation price \| ([\d.]+) \| ([\d.]+) without protection/);
  add("Liquidation price, with protection (ticket's quote)", tLiq?.[1], `engine on the account read back from chain: ${fx(liqWith)}`, near(num(tLiq?.[1]), liqWith, 0.006));
  add("Liquidation price, without protection (ticket's quote)", tLiq?.[2], `engine, the same account without its legs: ${fx(liqBare)}`, near(num(tLiq?.[2]), liqBare, 0.006));
  const leg = a.legs.find((l: any) => l.market.id === String(outFill.data.market)) as any;
  add("Contracts held", leg?.qty, `${contracts} bought (Fill), ${leg?.qty} in the account`, leg?.qty === contracts);
  add("Collateral", fx(acct.collateral), `Deposited $${fx(deposit)} − protection $${fx(cost)} − fee $${fee.toFixed(4)}`, near(acct.collateral, deposit - cost - fee, 0.011));

  // Portfolio (as read on screen) and History
  const pf = said("portfolio_top") + " " + said("portfolio_rows");
  const used = pf.match(/MARGIN USED \| \$([\d.,]+)/), free = pf.match(/FREE \| \$([\d.,]+)/), away = pf.match(/NEAREST LIQUIDATION \| ([\d.]+)% away/);
  const px = pfOracle?.price ?? NaN;
  add("Equity (Portfolio)", said("equity"), `engine on the account at the Portfolio's oracle price ${px.toFixed(4)}${pfNote}: ${fx(sWith.equity)}`, near(num(said("equity")), sWith.equity, 0.011));
  add("Margin used (Portfolio)", used?.[1], `engine: ${fx(sWith.marginUsed)}`, near(num(used?.[1]), sWith.marginUsed, 0.011));
  add("Free (Portfolio)", free?.[1], `engine: equity − margin used = ${fx(sWith.free)}`, near(num(free?.[1]), sWith.free, 0.011));
  add("Nearest liquidation (Portfolio)", away?.[1] ? away[1] + "%" : null, `(${px.toFixed(2)} − ${fx(liqWith)}) / ${px.toFixed(2)} = ${(((px - liqWith) / px) * 100).toFixed(2)}%`, near(num(away?.[1]), ((px - liqWith) / px) * 100, 0.051));
  const pRow = said("positions").replace(/\t/g, " ").match(/([\d.]+) SOL\s+([\d.]+)\s+([\d.]+)\s+([−\-+]?\$[\d.]+)\s+([\d.]+) \| ([\d.]+) without protection/);
  add("Positions row: size, entry", pRow ? `${pRow[1]} SOL, ${pRow[2]}` : null, `Fill ${size} SOL at ${price.toFixed(4)}`, !!pRow && near(num(pRow[1]), size, 0.0005) && near(num(pRow[2]), price, 0.0051));
  add("Positions row: price", pRow?.[3], `oracle at the Portfolio: ${px.toFixed(4)}${pfNote}`, near(num(pRow?.[3]), px, 0.0051));
  const pnl = sWith.pnl.SOL ?? NaN;
  add("Positions row: result", pRow?.[4], `engine: ${pnl.toFixed(4)}`, !!pRow && near(Number(pRow[4].replace("−", "-").replace("$", "")), pnl, 0.011));
  add("Positions row: liquidation", pRow ? `${pRow[5]} | ${pRow[6]} without` : null, `engine: ${fx(liqWith)} | ${fx(liqBare)}`, !!pRow && near(num(pRow[5]), liqWith, 0.006) && near(num(pRow[6]), liqBare, 0.006));
  add("Portfolio's own sum: margin used + free = equity", `${used?.[1]} + ${free?.[1]} = ${said("equity")}`, "the three are rounded separately: within a cent", near(num(used?.[1]) + num(free?.[1]), num(said("equity")), 0.0101));
  const proPx = M.oracle?.pro?.data ? (readOracle(Buffer.from(M.oracle.pro.data, "base64")) as any).price : NaN;
  const pro = said("pro_main").replace(/\t/g, " ").match(/SOL-PERP long\s*PROTECTED\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([−\-+]?\$[\d.]+)\s+([\d.]+) \| ([\d.]+) without/i);
  if (said("pro_main")) add("Pro positions row", pro ? pro.slice(1).join(" · ") : null, `size ${size}, entry ${price.toFixed(4)}, mark = oracle at Pro ${proPx.toFixed(4)}, liquidation ${fx(liqWith)} | ${fx(liqBare)}`, !!pro && near(num(pro[1]), size, 0.0005) && near(num(pro[2]), price, 0.0051) && near(num(pro[3]), proPx, 0.0051) && near(num(pro[5]), liqWith, 0.006) && near(num(pro[6]), liqBare, 0.006));
  const h = said("history");
  const hm = h.match(/Opened a long of ([\d.]+) SOL at ([\d.]+)\. Fee \$([\d.]+)\. With protection: (\d+) contracts that pay \$(\d+) if SOL is below ([\d.]+) at ((?:\d{1,2} \w{3}|\w{3}) \d\d:\d\d|\d\d:\d\d), for \$([\d.]+)\. It renews by itself, up to \$([\d.]+) a renewal\. \$([\d.]+) paid in/);
  add("History: size", hm?.[1], `Fill ${size} SOL`, near(num(hm?.[1]), size, 0.0005));
  add("History: price", hm?.[2], `Fill ${ticks} ticks × ${perpM.tick} = ${price.toFixed(4)}`, near(num(hm?.[2]), price, 0.0051));
  add("History: fee", hm?.[3], `Fill taker fee $${fee.toFixed(6)}`, near(num(hm?.[3]), fee, 0.005));
  add("History: contracts and payout", hm ? `${hm[4]} / $${hm[5]}` : null, `${contracts} contracts × $1`, num(hm?.[4]) === contracts && num(hm?.[5]) === contracts);
  // (the app writes an expiry by its date, "11 Dec 15:00", never a weekday that may read as today)
  add("History: strike and expiry", hm ? `${hm[6]}, ${hm[7]}` : null, `below ${o.strike}, ${wib(expiry)} WIB (market expiry ${new Date(expiry * 1000).toISOString()})`, near(num(hm?.[6]), o.strike) && hm?.[7] === wib(expiry));
  add("History: protection cost", hm?.[8], `$${fx(cost)}`, near(num(hm?.[8]), cost));
  // (the app sets the ceiling to 3 × the protection's cost rounded up to the cent, rollCeiling; for 96 contracts at $0.10
  //  the float product 28.800000000000004 rounds up to $28.81: the screen shows what the chain holds)
  add("History and renew row: renewal ceiling", hm?.[9], `set_auto_roll max_premium on chain $${fx(cap)} (3 × $${fx(cost)} = ${fx(3 * cost)}, rounded up by the app: ${(Math.ceil(cost * 3 * 100) / 100).toFixed(2)})`, near(num(hm?.[9]), cap) && near(cap, Math.ceil(cost * 3 * 100) / 100));
  add("History: paid in", hm?.[10], `Deposited $${fx(deposit)}`, near(num(hm?.[10]), deposit));
  const wb = said("B:header").match(/\$([\d,.]+) in wallet/), wa = said("pf_header").match(/\$([\d,.]+) in wallet/);
  const ata = await conn.getTokenAccountBalance(usdcAccountOf(owner)).catch(() => null);
  add("Wallet before / after", wb && wa ? `$${wb[1]} → $${wa[1]}` : null, `faucet $1,000 − deposit $${fx(deposit)} = $${fx(1000 - deposit)}; chain balance now $${ata?.value.uiAmountString ?? "?"}`, num(wb?.[1]) === 1000 && near(num(wa?.[1]), 1000 - deposit) && near(Number(ata?.value.uiAmountString ?? NaN), 1000 - deposit));
  const r = said("renew");
  const renewAt = M.marks?.["renew:land"] !== undefined ? "renew:land" : "protblock:land";
  const rm = r.match(/Pays \$(\d+) if SOL is below ([\d.]+) \| Checked (\d+ \w+ \d\d:\d\d) · (\d+) contracts · cost \$([\d.]+) \| ACTIVE \| (\d+d \d+h) left \| Renews by itself, up to \$([\d.]+) a renewal/);
  add("Renew row", rm ? rm.slice(1).join(" · ") : null, `leg ${contracts} contracts, below ${o.strike}, ${wib(expiry)} WIB, cost $${fx(cost)}, market active, ${left(expiry - at(renewAt))} left, roll ceiling $${fx(cap)} (account: ${leg?.roll ?? "?"})`, !!rm && num(rm[1]) === contracts && near(num(rm[2]), o.strike) && rm[3] === wib(expiry) && num(rm[4]) === contracts && near(num(rm[5]), cost) && rm[6] === left(expiry - at(renewAt)) && near(num(rm[7]), cap));

  // the ticket at the press: what the order then did
  const pt = String(M.press_figs?.ticket ?? "");
  const pPay = pt.match(/You pay now \| \$([\d.,]+)/), pCost = pt.match(/Costs \$(\d+\.\d\d)/), pPos = pt.match(/a position of ([\d.]+) SOL/), pLiq = pt.match(/Liquidation price \| ([\d.]+) \| ([\d.]+) without/);
  add("At the press: you pay now", pPay?.[1], `Deposited $${fx(deposit)}`, near(num(pPay?.[1]), deposit));
  add("At the press: protection cost", pCost?.[1], `Fill $${fx(cost)}`, near(num(pCost?.[1]), cost));
  add("At the press: position size", pPos?.[1], `Fill ${size} SOL`, near(num(pPos?.[1]), size, 0.0005));
  add("At the press: liquidation", pLiq ? `${pLiq[1]} | ${pLiq[2]}` : null, `engine on the account after: ${fx(liqWith)} | ${fx(liqBare)}`, !!pLiq && near(num(pLiq[1]), liqWith, 0.006) && near(num(pLiq[2]), liqBare, 0.006));
  // every figure row at every landing from the moment the inputs are final (Protect switched on) to the press: the
  // same as at the press, so nothing on screen re-quoted between the shots (before that, the rows follow the inputs
  // being entered: 50, then 10x, then Protect)
  const final = new Map(((M.press_figs?.figs ?? []) as any[]).map((f) => [f.key, f.text]));
  const settled = M.targets?.protect?.done?.u ?? (M.marks?.[`moment${M.attempt}:click`] ?? 0) + 0.6;
  const moved: string[] = [];
  let n = 0;
  for (const [name, t] of Object.entries(M.targets ?? {}) as any) for (const [ph, val] of Object.entries(t) as any) {
    if ((val.u ?? 0) < settled - 0.01 || (val.u ?? 0) > (M.press_figs?.u ?? 0)) continue;
    for (const f of val.figs ?? []) if (final.has(f.key)) { n++; if (final.get(f.key) !== f.text) moved.push(`${name}:${ph} ${f.key}: "${f.text}" → "${final.get(f.key)}"`); }
  }
  add("Ticket rows from Protect on to the press: unchanged", moved.length ? `${moved.length} of ${n} differ` : `${n} of ${n} the same`, moved.length ? moved.join("; ") : "each row at protect, figures and button landings = the row at the press", moved.length === 0);
  // the whole order panel, read every 100 ms from 10x to the press: one quote on screen, every frame
  const w = (M.watches ?? []).find((x: any) => x.attempt === M.attempt);
  if (w) add("Order panel, read every 100 ms from 10x to the press", `${w.reads} reads, ${w.changes.length} changes besides Protect's own`, `the panel's text from ${w.from.toFixed(2)} s to ${w.to.toFixed(2)} s of the recording; the switch at ${w.click?.toFixed(2)} s (its own change allowed for 0.6 s)${(M.watches ?? []).length > 1 ? `; ${(M.watches ?? []).length - 1} earlier pass(es) re-quoted and were not used` : ""}`, w.changes.length === 0);
  // the Portfolio, from the moment it was read to the end of its piece (the zoomed shots and the whole page)
  const sameText = (a: string, b: string) => !!a && a === b;
  if (said("portfolio_top_end")) add("Portfolio unchanged through its piece", sameText(said("portfolio_top"), said("portfolio_top_end")) && sameText(said("positions"), said("positions_after")) && sameText(said("positions"), said("positions_end")) ? "the same text at the read, at the position's shot and at the end" : "changed", "the page's text at pf:full = at the end of the piece; the positions row before and after its shot and at the end", sameText(said("portfolio_top"), said("portfolio_top_end")) && sameText(said("positions"), said("positions_after")) && sameText(said("positions"), said("positions_end")));

  // the book, against the market's account at the same moments
  const parseBook = (txt: string) => {
    const t = txt.replace(/\n/g, " ").split(/TRADES/i)[0];
    const asks = [...(t.split(/ASKS/i)[0].matchAll(/(\d+\.\d\d) ([\d.]+) ([\d.]+)/g))].map((x) => [Number(x[1]), Number(x[2])]);
    const bids = [...((t.split(/BIDS/i)[1] ?? "").matchAll(/(\d+\.\d\d) ([\d.]+) ([\d.]+)/g))].map((x) => [Number(x[1]), Number(x[2])]);
    return { asks, bids };
  };
  // (the page reads the chain every 2.5 s: what it shows is the chain at this snapshot, or at the one before it)
  const chainBook = (snap: any) => {
    const md = program.coder.accounts.decode("market", Buffer.from(snap.chain.data, "base64"));
    const bk = bookOf(liveMarket(chainMarket(risk.SOL.perpMarket, md as never), Math.floor(M.t0_epoch + snap.u))) as any;
    const lv = (side: any[]) => side.map((l: any) => [Number(l.price.toFixed(2)), Number((l.size ?? l.qty).toFixed(3))]);
    return { asks: lv(bk.asks).sort((p: number[], q: number[]) => p[0] - q[0]), bids: lv(bk.bids) };
  };
  const same = (x: number[][], y: number[][]) => x.length === y.length && x.every((r, k) => near(r[0], y[k][0]) && near(r[1], y[k][1], 0.0011));
  for (const [i, snap] of (M.book ?? []).entries()) {
    if (snap.chain?.error) { add(`Book ${i + 1}`, "(shown)", `chain read failed: ${snap.chain.error}`, false); continue; }
    const shown = parseBook(snap.shown);
    const sA = [...shown.asks].sort((p, q) => p[0] - q[0]);
    const matches = (c: { asks: number[][]; bids: number[][] }) => same(sA, c.asks.slice(0, sA.length)) && same(shown.bids, c.bids.slice(0, shown.bids.length));
    const now = chainBook(snap), prev = i > 0 && !M.book[i - 1].chain?.error ? chainBook(M.book[i - 1]) : null;
    const ok = matches(now) || (!!prev && matches(prev));
    add(`Book ${i + 1} (slot ${snap.chain.slot})`, `${shown.asks.length} asks, ${shown.bids.length} bids`, `market ${risk.SOL.perpMarket.toBase58().slice(0, 4)}…: ${matches(now) ? "equal to the chain at this moment" : prev && matches(prev) ? `equal to the chain one read earlier (slot ${M.book[i - 1].chain.slot}); the maker re-quoted between the page's reads` : "differs"}: asks ${JSON.stringify(now.asks)} bids ${JSON.stringify(now.bids)}`, ok);
  }
  return { sig, owner: owner.toBase58(), user: userAcc.toBase58(), feePayer: d.feePayer, blockTime: d.blockTime, figures: { size, price, fee, contracts, unit, cost, deposit, cap, strike: o.strike, expiry, liqWith, liqBare, collateral: acct.collateral }, checks };
}

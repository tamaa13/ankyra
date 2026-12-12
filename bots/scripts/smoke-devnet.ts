/**
 * Devnet smoke for the transaction path: the real Anchor adapter, the real devnet accounts, and every send turned into
 * simulateTransaction, so nothing changes on chain and nothing runs beside the services.
 *
 *   pnpm smoke:devnet    (keys from ~/.config/ankyra/bots, the RPC from ~/.config/ankyra/rpc-url)
 *
 * A step passes when its instructions build and simulate, or the program itself refuses them (custom error >= 6000:
 * the accounts and arguments were accepted and a business rule answered, e.g. AlreadySettled). It fails on a build
 * error, an Anchor framework error (< 6000) or a runtime error. Exits 1 when any step fails.
 */
import { Connection, VersionedTransaction } from "@solana/web3.js";
import type { SimulatedTransactionResponse } from "@solana/web3.js";
import { BorshCoder, utils } from "@anchor-lang/core";
import type { Idl } from "@anchor-lang/core";
import type { OutcomeMarket } from "../src/chain/engine.ts";
import { anchorEngine } from "../src/chain/anchor.ts";
import { idlJson } from "../src/chain/idl/select.ts";
import { PROGRAM_ID, oraclePda, perpMarketPda, userPda } from "../src/chain/layout.ts";
import { keyPath, loadKeypair, rpcUrl } from "../src/lib/cluster.ts";
import { readOracle } from "../src/lib/oracle.ts";

const coder = new BorshCoder(idlJson as unknown as Idl);
let requests = 0;
const real = new Connection(rpcUrl(), { commitment: "confirmed", fetch: (u, i) => (requests++, fetch(u, i)) });
const sims = new Map<string, SimulatedTransactionResponse>();
let step: Array<{ ixs: string[]; err: unknown }> = [];

/** Reads go to devnet; a send is simulated (and fails like a real send when the simulation fails). */
const conn = new Proxy(real, {
  get(t, p) {
    if (p === "sendRawTransaction") {
      return async (raw: Buffer | Uint8Array) => {
        const tx = VersionedTransaction.deserialize(raw);
        const { value } = await t.simulateTransaction(tx, {
          sigVerify: false,
          replaceRecentBlockhash: true,
          commitment: "confirmed",
        });
        const msg = tx.message;
        const ixs = msg.compiledInstructions
          .filter((ix) => msg.staticAccountKeys[ix.programIdIndex]!.equals(PROGRAM_ID))
          .map((ix) => coder.instruction.decode(Buffer.from(ix.data))?.name ?? "?");
        const sig = utils.bytes.bs58.encode(tx.signatures[0]!);
        sims.set(sig, value);
        step.push({ ixs, err: value.err });
        if (value.err) {
          const code = customCode(value.err);
          throw new Error(
            `Transaction simulation failed: ${JSON.stringify(value.err)}${code !== null ? ` custom program error: 0x${code.toString(16)} "Custom":${code}` : ""}`,
          );
        }
        return sig;
      };
    }
    if (p === "getSignatureStatuses")
      return async (s: string[]) => ({
        context: { slot: 0 },
        value: s.map(() => ({ slot: 0, confirmations: null, err: null, confirmationStatus: "confirmed" })),
      });
    if (p === "getTransaction")
      return async (sig: string) =>
        sims.has(sig) ? { meta: { err: sims.get(sig)!.err, logMessages: sims.get(sig)!.logs ?? [] } } : null;
    const v = Reflect.get(t, p);
    return typeof v === "function" ? v.bind(t) : v;
  },
});

function customCode(err: unknown): number | null {
  const e = (err as { InstructionError?: [number, unknown] })?.InstructionError?.[1] as { Custom?: number } | undefined;
  return typeof e?.Custom === "number" ? e.Custom : null;
}

const keeper = loadKeypair(keyPath("keeper"));
const mm = loadKeypair(keyPath("mm"));
const pusher = loadKeypair(keyPath("pusher"));
const engine = anchorEngine({
  conn,
  cluster: "devnet",
  keeper,
  mm,
  pusher,
  mmOutcomeUsdc: 2500,
  mmPerpUsdc: 100_000,
  liquidatorUsdc: 20_000,
});
const now = Math.floor(Date.now() / 1000);
const seen = new Set<string>();
let failed = 0;

async function run(label: string, f: () => Promise<unknown>): Promise<void> {
  step = [];
  let thrown: unknown = null;
  try {
    await f();
  } catch (e) {
    thrown = e;
  }
  // Simulations carry no state: a transaction that needs the account an earlier one in this step creates (init_user)
  // sees it missing (3007 owned by the wrong program, 3012 not initialized). That is the simulation, not the path.
  const created = step.findIndex((s) => s.err === null && s.ixs.includes("init_user"));
  const needsCreated = (i: number) =>
    created >= 0 && i > created && [3007, 3012].includes(customCode(step[i]!.err) ?? 0);
  const bad = step.filter((s, i) => s.err !== null && !((customCode(s.err) ?? 0) >= 6000) && !needsCreated(i));
  const ixs = [...new Set(step.flatMap((s) => s.ixs))];
  ixs.forEach((n) => seen.add(n));
  const refused = step.filter((s) => (customCode(s.err) ?? 0) >= 6000).map((s) => customCode(s.err));
  // anything thrown other than a simulated send's refusal is a build or client error
  const buildError =
    thrown !== null &&
    !String(thrown instanceof Error ? thrown.message : thrown).startsWith("Transaction simulation failed");
  if (bad.length || buildError) {
    failed++;
    console.log(
      `FAIL ${label}: ${bad.length ? JSON.stringify(bad[0]) : String(thrown instanceof Error ? thrown.message : thrown).slice(0, 300)}`,
    );
  } else if (step.length === 0) {
    console.log(`skip ${label}: nothing to send on devnet right now`);
  } else {
    const note = step.some((_, i) => needsCreated(i))
      ? "; a later transaction needs the sub-account this step creates"
      : "";
    console.log(
      `ok   ${label}: ${ixs.join(", ")}${refused.length ? ` (program refused: ${[...new Set(refused)].join(", ")})` : ""}${note}`,
    );
  }
}

const markets = await engine.listMarkets();
const outcomes = markets.filter((m): m is OutcomeMarket => m.kind === "outcome" && !m.settled);
const open = outcomes.filter((m) => m.expiry - now > 1800).sort((a, b) => a.expiry - b.expiry)[0];
const settled = markets.find((m): m is OutcomeMarket => m.kind === "outcome" && m.settled);
if (!open) throw new Error("no open outcome market on devnet to smoke against");
const sol = await readOracle(real, "SOL");
const perpSol = perpMarketPda("SOL").toBase58();
const quote = [
  { side: "bid" as const, price: 0.01, size: 1, clientId: 9_001 },
  { side: "ask" as const, price: 0.99, size: 1, clientId: 9_002 },
];

await run("pusher push_price", () => engine.pushPrice!("SOL", sol.priceE6, Math.min(now, sol.publishTime + 1)));
await run("keeper set_sigma", async () => engine.setSigma("SOL", await engine.getSigma("SOL")));
await run("keeper init_market", () =>
  engine.createOutcomeMarkets([
    { asset: "SOL", side: "above", strike: Math.round(sol.price * 3), expiry: open.expiry, series: open.series },
  ]),
);
await run("keeper crank_funding", () => engine.crankFunding(perpSol));
await run("keeper settle_outcome", () =>
  engine.settleOutcomes([open.id], {
    asset: open.asset,
    expiry: open.expiry,
    priceAccount: oraclePda(open.asset).toBase58(),
    price: sol.price,
    publishTime: sol.publishTime,
    late: false,
  }),
);
await run("keeper close_market", () => engine.closeMarket(open.id));
await run("keeper claim", () => (settled ? engine.claimAll(settled.id) : Promise.resolve(0)));
await run("keeper prune_expired", () => engine.pruneExpired!([perpSol, perpMarketPda("BTC").toBase58()]));
await run("keeper liquidate", () => engine.liquidate(userPda(mm.publicKey, 1).toBase58()));
await run("keeper resolve_bankruptcy", () => engine.resolveBankruptcy!(userPda(mm.publicKey, 1).toBase58()));
await run("keeper inventory unwind (place_order)", () => engine.unwindLiquidatorInventory!());
const accounts = await engine.listAccounts({ all: true });
const roll = accounts
  .flatMap((a) => a.outcomes.map((l) => ({ a, l })))
  .find(({ l }) => (l.rollCap ?? 0) > 0 && l.yes + l.no > 0);
const rollTo =
  roll &&
  outcomes.find((m) => {
    const from = outcomes.find((x) => x.id === roll.l.marketId);
    return from && m.asset === from.asset && m.side === from.side && m.strike === from.strike && m.expiry > from.expiry;
  });
await run("keeper roll_protection", () =>
  roll && rollTo ? engine.rollProtection(roll.a.address, roll.l.marketId, rollTo.id) : Promise.resolve(),
);
await run("mm cancel_all + place_orders_with_expiry", () =>
  engine.replaceQuotes(open.id, quote, { expiresAt: now + 300 }),
);
await run("mm cancel_all + place_orders", () => engine.replaceQuotes(open.id, quote));
await run("mm cancel_all", () => engine.cancelAll(open.id));

const SENT_BY_BOTS = [
  "push_price",
  "set_sigma",
  "init_market",
  "crank_funding",
  "settle_outcome",
  "close_market",
  "claim",
  "prune_expired",
  "liquidate",
  "resolve_bankruptcy",
  "place_order",
  "roll_protection",
  "init_user",
  "faucet",
  "deposit",
  "cancel_all",
  "place_orders_with_expiry",
  "place_orders",
];
const notExercised = SENT_BY_BOTS.filter((n) => !seen.has(n));
console.log(
  `\n${seen.size} instruction types simulated${notExercised.length ? `; not exercised (no candidate on devnet now; built by test/anchorIx.test.ts): ${notExercised.join(", ")}` : ""}`,
);
console.log(`${requests} RPC requests`);
console.log(failed ? `${failed} step(s) FAILED` : "all steps passed");
process.exitCode = failed ? 1 : 0;

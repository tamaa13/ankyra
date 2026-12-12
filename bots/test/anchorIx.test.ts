import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import type { AccountInfo, Connection } from "@solana/web3.js";
import { AnchorProvider, BN, BorshCoder, Program, Wallet, utils } from "@anchor-lang/core";
import type { Idl } from "@anchor-lang/core";
import { anchorEngine } from "../src/chain/anchor.ts";
import { idlJson } from "../src/chain/idl/select.ts";
import { GENESIS } from "../src/lib/cluster.ts";
import {
  PROGRAM_ID,
  configPda,
  insurancePda,
  marketPda,
  oraclePda,
  perpMarketPda,
  toE6,
  usdcMintPda,
  userPda,
  vaultPda,
} from "../src/chain/layout.ts";
import { accountSize, discriminator, sizeOfType, structOffsets } from "../src/chain/zc.ts";

/**
 * Every instruction the bots send is built through the real Anchor adapter (src/chain/anchor.ts) with the program's
 * IDL, against an in-memory chain: accounts are encoded with the IDL layout, sends are captured instead of sent and
 * decoded back with the IDL coder. A wrong argument type (a number where an i64/u64 needs a BN) fails the build.
 */

// ---- accounts encoded from the IDL layout (the inverse of src/chain/zc.ts) ----
type IdlType = string | { array: [IdlType, number] } | { defined: { name: string } };
const PRIM: Record<string, number> = {
  u8: 1,
  i8: 1,
  bool: 1,
  u16: 2,
  i16: 2,
  u32: 4,
  i32: 4,
  u64: 8,
  i64: 8,
  pubkey: 32,
};
const sizeOf = (t: IdlType): number =>
  typeof t === "string" ? PRIM[t]! : "array" in t ? sizeOf(t.array[0]) * t.array[1] : sizeOfType(t.defined.name);
function write(b: Buffer, off: number, t: IdlType, v: unknown): void {
  if (typeof t !== "string") {
    if ("array" in t) (v as unknown[]).forEach((x, i) => write(b, off + i * sizeOf(t.array[0]), t.array[0], x));
    else encodeStruct(b, off, t.defined.name, v as Record<string, unknown>);
    return;
  }
  if (t === "pubkey") {
    (v as PublicKey).toBuffer().copy(b, off);
    return;
  }
  const n = typeof v === "bigint" ? v : BigInt(v as number);
  if (t === "u8" || t === "bool") b.writeUInt8(Number(n), off);
  else if (t === "u16") b.writeUInt16LE(Number(n), off);
  else if (t === "u32") b.writeUInt32LE(Number(n), off);
  else if (t === "u64") b.writeBigUInt64LE(n, off);
  else if (t === "i64") b.writeBigInt64LE(n, off);
  else throw new Error(`no encoder for ${t}`);
}
function encodeStruct(b: Buffer, off: number, name: string, v: Record<string, unknown>): void {
  for (const f of structOffsets(name).fields) if (f.name in v) write(b, off + f.offset, f.type as IdlType, v[f.name]);
}
function account(name: string, v: Record<string, unknown>): Buffer {
  const b = Buffer.alloc(accountSize(name));
  discriminator(name).copy(b, 0);
  encodeStruct(b, 8, name, v);
  return b;
}

// ---- the in-memory chain ----
class FakeChain {
  readonly accounts = new Map<string, Buffer>();
  readonly sent: Buffer[] = [];
  set(pk: PublicKey, data: Buffer): void {
    this.accounts.set(pk.toBase58(), data);
  }
  private info(pk: PublicKey): AccountInfo<Buffer> | null {
    const data = this.accounts.get(pk.toBase58());
    return data ? { data, owner: PROGRAM_ID, lamports: 1_000_000, executable: false, rentEpoch: 0 } : null;
  }
  readonly conn = {
    rpcEndpoint: "http://in-memory",
    commitment: "confirmed",
    getGenesisHash: async () => GENESIS.devnet,
    getAccountInfo: async (pk: PublicKey) => this.info(pk),
    getMultipleAccountsInfo: async (pks: PublicKey[]) => pks.map((p) => this.info(p)),
    getProgramAccounts: async (
      _: PublicKey,
      cfg?: { filters?: Array<{ dataSize?: number; memcmp?: { offset: number; bytes: string } }> },
    ) =>
      [...this.accounts]
        .filter(([, d]) =>
          (cfg?.filters ?? []).every((f) =>
            f.dataSize !== undefined
              ? d.length === f.dataSize
              : !f.memcmp ||
                d
                  .subarray(f.memcmp.offset)
                  .subarray(0, utils.bytes.bs58.decode(f.memcmp.bytes).length)
                  .equals(Buffer.from(utils.bytes.bs58.decode(f.memcmp.bytes))),
          ),
        )
        .map(([k, d]) => ({
          pubkey: new PublicKey(k),
          account: { data: d, owner: PROGRAM_ID, lamports: 1, executable: false, rentEpoch: 0 },
        })),
    getLatestBlockhash: async () => ({
      blockhash: Keypair.generate().publicKey.toBase58(),
      lastValidBlockHeight: 1_000_000,
    }),
    sendRawTransaction: async (raw: Buffer | Uint8Array) => {
      this.sent.push(Buffer.from(raw));
      return utils.bytes.bs58.encode(Transaction.from(Buffer.from(raw)).signature!);
    },
    getSignatureStatuses: async (sigs: string[]) => ({
      context: { slot: 1 },
      value: sigs.map(() => ({ slot: 1, confirmations: null, err: null, confirmationStatus: "confirmed" })),
    }),
    getBlockHeight: async () => 1,
    getSlot: async () => 1,
    getBalance: async () => 1_000_000_000,
  };
  /** Program instructions sent since `from`, decoded with the IDL coder. */
  decoded(from = 0): Array<{ name: string; data: Record<string, unknown> }> {
    const coder = new BorshCoder(idlJson as unknown as Idl);
    return this.sent.slice(from).flatMap((raw) =>
      Transaction.from(raw)
        .instructions.filter((ix) => ix.programId.equals(PROGRAM_ID))
        .map((ix) => {
          const d = coder.instruction.decode(Buffer.from(ix.data));
          if (!d) throw new Error("instruction not in the IDL");
          return { name: d.name, data: d.data as Record<string, unknown> };
        }),
    );
  }
}

const now = Math.floor(Date.now() / 1000);
const keeper = Keypair.generate();
const mm = Keypair.generate();
const pusher = Keypair.generate();
const T1 = now + 3 * 86_400;
const O1 = marketPda("SOL", "below", toE6(50), BigInt(T1)); // open, rolled from
const O3 = marketPda("SOL", "below", toE6(50), BigInt(T1 + 7 * 86_400)); // rolled into
const O2 = marketPda("SOL", "below", toE6(48), BigInt(now - 3600)); // settled, one holder
const owner = () => Keypair.generate().publicKey;
const target = userPda(owner(), 0); // a perp to liquidate
const holder = userPda(owner(), 0); // holds O2
const roller = userPda(owner(), 0); // opted-in leg on O1
const bankrupt = userPda(owner(), 0); // short of cash, no perp
const liquidatorInv = userPda(keeper.publicKey, 1); // perp inventory to unwind

function chain(): FakeChain {
  const c = new FakeChain();
  const asset = (a: "SOL" | "BTC") => ({
    oracle: oraclePda(a),
    perp_market: perpMarketPda(a),
    lots_per_unit: a === "SOL" ? 1000n : 10_000n,
    tick_e6: a === "SOL" ? 1000n : 100_000n,
    sigma_bps: 7000,
    max_oracle_age_sec: 300,
    enabled: 1,
    sigma_updated_ts: now,
  });
  c.set(
    configPda(),
    account("Config", {
      admin: keeper.publicKey,
      keeper: keeper.publicKey,
      usdc_mint: usdcMintPda(),
      vault: vaultPda(),
      insurance: insurancePda(),
      oracle_authority: pusher.publicKey,
      max_jump_bps: 1000,
      max_future_skew_sec: 5,
      assets: [asset("SOL"), asset("BTC")],
    }),
  );
  for (const [i, a, px] of [
    [0, "SOL", 56_000_000n],
    [1, "BTC", 46_000_000_000n],
  ] as const) {
    c.set(
      oraclePda(a),
      account("PriceOracle", {
        authority: pusher.publicKey,
        price_e6: px,
        publish_time: now - 10,
        slot: 1n,
        ring_publish: [now - 10],
        ring_price: [px],
        head: 0,
        count: 1,
        asset: i,
        bump: 255,
      }),
    );
    const expiredBid = {
      user: target,
      order_id: 1,
      expires_at: now - 600,
      client_order_id: 1n,
      price_ticks: 50_000n,
      qty_lots: 10n,
    };
    c.set(
      perpMarketPda(a),
      account("Market", {
        asset: i,
        side: 0,
        series: 0,
        status: 1,
        tick_e6: 1000n,
        lots_per_unit: 1000n,
        last_funding_ts: now - 7200,
        ...(a === "SOL" ? { bid_count: 1, bids: [expiredBid] } : {}),
      }),
    );
  }
  const outcome = (strike: number, expiry: number, status: number, extra: Record<string, unknown> = {}) =>
    account("Market", {
      asset: 0,
      side: 2,
      series: 3,
      status,
      strike_e6: toE6(strike),
      expiry_ts: expiry,
      created_ts: now - 86_400,
      tick_e6: 10_000n,
      lots_per_unit: 1n,
      ...extra,
    });
  c.set(O1, outcome(50, T1, 1));
  c.set(O3, outcome(50, T1 + 7 * 86_400, 1));
  c.set(O2, outcome(48, now - 3600, 2, { holders: 1, settle_price_e6: 55_000_000n, settle_publish_time: now - 3590 }));
  const user = (sub: number, ownerPk: PublicKey, v: Record<string, unknown>) =>
    account("UserAccount", { owner: ownerPk, sub_id: sub, collateral_e6: 20_000_000_000n, ...v });
  const leg = (m: PublicKey, qty: bigint, strike: number, expiry: number, cap = 0n) => ({
    market: m,
    qty,
    roll_max_premium_e6: cap,
    strike_e6: toE6(strike),
    expiry_ts: expiry,
    asset: 0,
    side: 2,
  });
  c.set(
    target,
    user(0, owner(), { has_perp: 1, collateral_e6: 1_000_000n, perps: [{ base_lots: 1000n, quote_e6: -56_000_000n }] }),
  );
  c.set(holder, user(0, owner(), { leg_count: 1, legs: [leg(O2, 10n, 48, now - 3600)] }));
  c.set(roller, user(0, owner(), { leg_count: 1, legs: [leg(O1, 40n, 50, T1, 5_000_000n)] }));
  c.set(bankrupt, user(0, owner(), { collateral_e6: 1n, locked_e6: 100_000_000n }));
  c.set(
    liquidatorInv,
    user(1, keeper.publicKey, { has_perp: 1, perps: [{ base_lots: 500n, quote_e6: -28_000_000n }] }),
  );
  return c;
}
const engineOn = (c: FakeChain) =>
  anchorEngine({
    conn: c.conn as unknown as Connection,
    cluster: "devnet",
    keeper,
    mm,
    pusher,
    mmOutcomeUsdc: 2500,
    mmPerpUsdc: 100_000,
    liquidatorUsdc: 20_000,
  });
const names = (c: FakeChain, from = 0) => c.decoded(from).map((d) => d.name);

test("keeper: init_market, set_sigma, settle_outcome, claim, close_market, crank_funding, prune_expired", async () => {
  const c = chain();
  const e = engineOn(c);
  await e.createOutcomeMarkets([{ asset: "SOL", side: "below", strike: 50.6, expiry: T1, series: "protect-weekly" }]);
  const init = c.decoded().find((d) => d.name === "init_market");
  assert.ok(init, names(c).join(","));
  await e.setSigma("SOL", 0.71);
  await e.settleOutcomes([O1.toBase58()], {
    asset: "SOL",
    expiry: T1,
    priceAccount: oraclePda("SOL").toBase58(),
    price: 56,
    publishTime: T1 + 3,
    late: false,
  });
  assert.equal(await e.claimAll(O2.toBase58()), 1);
  await e.closeMarket(O2.toBase58());
  await e.crankFunding(perpMarketPda("SOL").toBase58());
  assert.deepEqual(await e.pruneExpired!([perpMarketPda("SOL").toBase58()]), [perpMarketPda("SOL").toBase58()]);
  assert.deepEqual(names(c), [
    "init_market",
    "set_sigma",
    "settle_outcome",
    "claim",
    "close_market",
    "crank_funding",
    "prune_expired",
  ]);
});

test("keeper: liquidate (with the liquidator sub-account created and funded), resolve_bankruptcy, the inventory unwind (place_order), roll_protection", async () => {
  const c = chain();
  const e = engineOn(c);
  await e.liquidate(target.toBase58());
  const liq = names(c);
  assert.ok(liq.includes("liquidate"), liq.join(","));
  await e.resolveBankruptcy!(bankrupt.toBase58());
  assert.equal(names(c).at(-1), "resolve_bankruptcy");
  let from = c.sent.length;
  await e.unwindLiquidatorInventory();
  assert.deepEqual(names(c, from), ["place_order"]);
  from = c.sent.length;
  await e.rollProtection(roller.toBase58(), O1.toBase58(), O3.toBase58());
  assert.deepEqual(names(c, from), ["roll_protection"]);
});

test("mm: a new sub-account (init_user, faucet, deposit), quotes with expiry (cancel_all + place_orders_with_expiry), without (place_orders), cancel_all", async () => {
  const c = chain();
  const e = engineOn(c);
  const quote = [
    { side: "bid" as const, price: 0.05, size: 150, clientId: 1 },
    { side: "ask" as const, price: 0.08, size: 150, clientId: 2 },
  ];
  await e.replaceQuotes(O1.toBase58(), quote, { expiresAt: now + 1200 });
  const withExpiry = c.decoded();
  assert.deepEqual(
    withExpiry.map((d) => d.name),
    ["init_user", "faucet", "deposit", "cancel_all", "place_orders_with_expiry"],
  );
  assert.equal(String(withExpiry.at(-1)!.data.expires_at), String(now + 1200));
  // the chain now holds the sub-account those transactions created (the first outcome sub-account, 100)
  c.set(
    userPda(mm.publicKey, 100),
    account("UserAccount", { owner: mm.publicKey, sub_id: 100, collateral_e6: 2_500_000_000n }),
  );
  const from = c.sent.length;
  await e.replaceQuotes(O1.toBase58(), quote);
  await e.cancelAll(O1.toBase58());
  assert.deepEqual(names(c, from), ["cancel_all", "place_orders", "cancel_all"]);
});

test("pusher: push_price", async () => {
  const c = chain();
  await engineOn(c).pushPrice!("SOL", 56_123_456n, now - 5);
  const [p] = c.decoded();
  assert.equal(p!.name, "push_price");
  assert.deepEqual([String(p!.data.price_e6), String(p!.data.publish_time)], ["56123456", String(now - 5)]);
});

test("the harness catches the bug class: a number where an i64 needs a BN fails the build", async () => {
  const program = new Program(
    idlJson as unknown as Idl,
    new AnchorProvider(chain().conn as unknown as Connection, new Wallet(mm), {}),
  );
  const accounts = { owner: mm.publicKey, config: configPda(), user: userPda(mm.publicKey, 100), market: O1 };
  await assert.rejects(
    program.methods.placeOrdersWithExpiry!([], now + 60)
      .accountsPartial(accounts)
      .instruction(),
    /toTwos|BN/,
  );
  await program.methods.placeOrdersWithExpiry!([], new BN(now + 60))
    .accountsPartial(accounts)
    .instruction();
});

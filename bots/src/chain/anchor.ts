/**
 * Anchor adapter: implements the bots' Engine against the deployed program
 * (program/INTERFACE.md v0.1, IDL vendored in src/chain/idl, synced by scripts/sync-idl.sh).
 * Instructions are built with the official Anchor 1.x client; accounts are decoded with the
 * IDL-driven zero-copy decoder (src/chain/zc.ts).
 *
 * Keys: keeper (Config.keeper: markets, σ, cranks, liquidator), mm (market-maker owner).
 * The MM uses one sub-account per market (UserAccount = 1 perp per asset + ≤ 8 legs):
 *   sub 1 + assetId     perp quoting for that asset
 *   sub ≥ 100           one outcome market each, reused after the market is claimed
 * Sub-accounts are created and funded (devnet `faucet` + `deposit`) on first use.
 */
import { AnchorProvider, BN, BorshCoder, EventParser, Program, Wallet, utils } from "@anchor-lang/core";
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import type { AccountInfo, AccountMeta, GetProgramAccountsFilter } from "@solana/web3.js";
import type { Asset } from "@ankyra/shared";
import { rollCloseTicks } from "../lib/rollPrice.ts";
import { idlJson } from "./idl/select.ts";
import type { ProgramIdl } from "./idl/types.ts";
import type {
  AccountSnapshot,
  BookSnapshot,
  Engine,
  Market,
  NewOutcomeMarket,
  PerpHolding,
  QuoteOrder,
  SettlementPrice,
  RollResult,
} from "./engine.ts";
import {
  E6,
  OUTCOME_UNITS,
  PERP_UNITS,
  PROGRAM_ID,
  SERIES_CODE,
  SIDE_CODE,
  USER_ACCOUNT_SIZE,
  USER_OFFSETS,
  LEG_SIZE,
  assetFromId,
  assetId,
  configPda,
  decodeUserAccount,
  fromE6,
  insurancePda,
  lotsToSize,
  marketPda,
  perpEntry,
  perpMarketPda,
  priceToTicks,
  seriesFromCode,
  sideFromCode,
  sizeToLots,
  ticksToPrice,
  toE6,
  userPda,
  oraclePda,
  vaultPda,
} from "./layout.ts";
import type { MarketUnits, UserAccountRaw } from "./layout.ts";
import { accountSize, decodeAccount, decodeAccountPartial, discriminator, fieldOffset } from "./zc.ts";
import { readOracle } from "../lib/oracle.ts";
import type { Logger } from "../lib/log.ts";
import { isTransient, sendAndConfirmIdempotent } from "../lib/send.ts";

type Rec = Record<string, unknown>;
const bs58 = utils.bytes.bs58;
const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const MARKET_HEADER_BYTES = fieldOffset("Market", "bids");
const ORDER_TYPE = { limit: 0, ioc: 1, postOnly: 2 } as const;

export interface AnchorEngineOpts {
  conn: Connection;
  /** Optional RPC used only to SEND transactions (Helius). Reads + confirmations stay on `conn`. */
  sendConn?: Connection;
  /** Max transactions per second sent through `sendConn` (Helius free plan: 1/s shared by everyone). */
  sendTps?: number;
  cluster: "devnet" | "localnet";
  keeper?: Keypair;
  mm?: Keypair;
  /** Config.oracle_authority: signs push_price (src/pusher). */
  pusher?: Keypair;
  log?: Logger;
  /** MM failover: a standby uses its own sub-accounts (perp 11/12, outcomes from 5000). */
  mmRole?: "primary" | "standby";
  /** Called with each signature that was sent successfully (confirmed sends, and fire-and-forget quote sends). */
  onTx?: (sig: string) => void;
  /** USDC to fund each new MM sub-account (devnet faucet ≤ 10_000 per call). */
  mmOutcomeUsdc?: number;
  mmPerpUsdc?: number;
  liquidatorUsdc?: number;
  /** Compute-unit limit for margin-heavy transactions. */
  cuLimit?: number;
}

interface MarketEntry {
  pk: PublicKey;
  raw: Rec;
  bot: Market;
}

function ataOf(owner: PublicKey, mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [owner.toBuffer(), TOKEN_PROGRAM.toBuffer(), mint.toBuffer()],
    ATA_PROGRAM,
  )[0];
}
const bn = (v: bigint | number) => new BN(v.toString());
const chunks = <T>(xs: T[], n: number): T[][] =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/**
 * Market discovery boundaries past each 10-minute mark (when the keeper lists). The keeper's listings
 * land at +30..+50 s, so +40, +55 and +75 s (was +35/+70: books listed at +41 s
 * waited for the +70 s scan and were first quoted 80-115 s after listing).
 */
export const LISTING_BOUNDARY_OFFSETS_SEC: readonly number[] = [40, 55, 75];
export function lastListingBoundary(nowMs: number): number {
  const mark = Math.floor(nowMs / 600_000) * 600_000;
  const cands = [mark - 600_000, mark]
    .flatMap((m) => LISTING_BOUNDARY_OFFSETS_SEC.map((o) => m + o * 1000))
    .filter((t) => t <= nowMs);
  return Math.max(...cands);
}

export function anchorEngine(o: AnchorEngineOpts): Engine {
  const { conn } = o;
  const anyKey = o.keeper ?? o.mm ?? o.pusher;
  if (!anyKey) throw new Error("anchorEngine needs at least one of keeper / mm / pusher keys");
  const program = new Program<ProgramIdl>(
    idlJson as unknown as ProgramIdl,
    new AnchorProvider(conn, new Wallet(anyKey), { commitment: "confirmed" }),
  );
  const config = configPda();
  const markets = new Map<string, MarketEntry>();
  let configCache: { at: number; raw: Rec } | null = null;

  const need = (k: Keypair | undefined, role: string): Keypair => {
    if (!k) throw new Error(`${role} key not loaded for this service`);
    return k;
  };

  // ---------------- sending: paced through sendConn (Helius) with public fallback ----------------
  const minGapMs = o.sendConn ? 1000 / Math.max(0.05, o.sendTps ?? 0.5) : 0;
  let nextSlot = 0;
  let lastPriority = 0;
  /**
   * Pacing: normal sends queue at SEND_TPS. A priority send (settlement) jumps the queue but
   * keeps ≥ 1 s between priority sends (Helius free plan: 1 sendTransaction/s), and pushes the
   * queue back by one slot.
   */
  async function pace(priority = false): Promise<void> {
    if (!minGapMs) return;
    const now = Date.now();
    const at = priority ? Math.max(now, lastPriority + 1000) : Math.max(now, nextSlot);
    if (priority) {
      lastPriority = at;
      nextSlot = Math.max(nextSlot, at) + minGapMs;
    } else nextSlot = at + minGapMs;
    if (at > now) await new Promise((r) => setTimeout(r, at - now));
  }
  /** Raw send: through sendConn when configured (paced); on its 429 or failure, the public RPC. */
  async function sendRaw(raw: Buffer, priority = false): Promise<string> {
    const opts = { skipPreflight: false, preflightCommitment: "confirmed" as const, maxRetries: 3 };
    if (o.sendConn) {
      await pace(priority);
      try {
        return await o.sendConn.sendRawTransaction(raw, opts);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        // Program errors come back from preflight on either RPC: don't resend those.
        if (!/429|Too Many|fetch failed|ECONN|ETIMEDOUT|socket/i.test(msg)) throw e;
      }
    }
    return conn.sendRawTransaction(raw, opts);
  }
  async function blockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }> {
    if (!bh || Date.now() - bh.at > 20_000) bh = { at: Date.now(), ...(await conn.getLatestBlockhash("confirmed")) };
    return bh;
  }
  /**
   * Confirmed send, idempotent (src/lib/send.ts): signed ONCE; retries re-send the same bytes
   * (same signature → deduped by the network) through sendRaw (paced send RPC, public fallback);
   * confirmation polls the signature on the public RPC (no send-RPC credits). A 429 on confirm
   * can no longer make a caller rebuild and double a transaction.
   */
  async function send(
    ixs: TransactionInstruction[],
    signers: Keypair[],
    cu = o.cuLimit ?? 600_000,
    priority = false,
  ): Promise<string> {
    const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), ...ixs);
    tx.feePayer = signers[0]!.publicKey;
    const b = await conn.getLatestBlockhash("confirmed");
    tx.recentBlockhash = b.blockhash;
    tx.sign(...signers);
    const raw = tx.serialize();
    const signature = bs58.encode(tx.signature!);
    const done = await sendAndConfirmIdempotent(raw, signature, b.lastValidBlockHeight, {
      send: (bytes) => sendRaw(bytes, priority),
      async getStatus(sig) {
        const r = await conn.getSignatureStatuses([sig]);
        const v = r.value[0];
        return v ? { err: v.err, confirmationStatus: v.confirmationStatus ?? null } : null;
      },
      blockHeight: () => conn.getBlockHeight("confirmed"),
    });
    o.onTx?.(done);
    return done;
  }
  /**
   * Quote updates: preflight-simulated (program errors still throw here) but not awaited for
   * confirmation. Confirmation polling was most of the RPC load and made a 42-book tick take ~2 min.
   * The next tick re-reads the book, so a dropped tx is simply requoted.
   */
  let bh: { at: number; blockhash: string; lastValidBlockHeight: number } | null = null;
  async function sendFast(
    ixs: TransactionInstruction[],
    signers: Keypair[],
    cu = o.cuLimit ?? 600_000,
  ): Promise<string> {
    const b = await blockhash();
    const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), ...ixs);
    tx.feePayer = signers[0]!.publicKey;
    tx.recentBlockhash = b.blockhash;
    tx.sign(...signers);
    // Signed once; transient errors re-send the SAME bytes (never a rebuilt transaction).
    const raw = tx.serialize();
    for (let i = 0; ; i++) {
      try {
        const sent = await sendRaw(raw);
        o.onTx?.(sent);
        return sent;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (/already been processed/i.test(msg)) return bs58.encode(tx.signature!);
        if (i >= 2 || !isTransient(e)) throw e;
        await new Promise((r) => setTimeout(r, 500 * 2 ** i));
      }
    }
  }

  // ---------------- config ----------------
  async function getConfig(maxAgeMs = 30_000): Promise<Rec> {
    if (configCache && Date.now() - configCache.at < maxAgeMs) return configCache.raw;
    const info = await conn.getAccountInfo(config, "confirmed");
    if (!info) throw new Error(`Config ${config.toBase58()} not initialised on this cluster`);
    configCache = { at: Date.now(), raw: decodeAccount<Rec>("Config", info.data) };
    return configCache.raw;
  }
  async function assetCfg(id: number): Promise<Rec> {
    return ((await getConfig()).assets as Rec[])[id]!;
  }
  async function oracleOf(id: number): Promise<PublicKey> {
    return (await assetCfg(id)).oracle as PublicKey;
  }
  async function usdcMint(): Promise<PublicKey> {
    return (await getConfig()).usdc_mint as PublicKey;
  }

  // ---------------- markets ----------------
  function toBot(pk: PublicKey, m: Rec): Market {
    const asset = assetFromId(m.asset as number);
    const side = sideFromCode(m.side as number);
    if (side === "perp") return { kind: "perp", id: pk.toBase58(), asset, lastFundingTs: Number(m.last_funding_ts) };
    const settled = (m.status as number) === 2;
    const holders = m.holders as number;
    const sigmaBps = m.sigma_override_bps as number;
    return {
      kind: "outcome",
      id: pk.toBase58(),
      asset,
      side,
      strike: fromE6(m.strike_e6 as bigint),
      expiry: Number(m.expiry_ts),
      series: seriesFromCode(m.series as number),
      ...(sigmaBps ? { sigma: sigmaBps / 1e4 } : {}),
      settled,
      ...(settled
        ? { settlementPrice: fromE6(m.settle_price_e6 as bigint), settledLate: (m.settled_late as number) === 1 }
        : {}),
      holders,
      closable: settled && holders === 0,
      ...(m.created_ts !== undefined ? { createdTs: Number(m.created_ts) } : {}),
      bookOrders: (m.bid_count as number) + (m.ask_count as number),
      openPairs: Number(m.open_pairs as bigint),
      escrow: fromE6(m.escrow_e6 as bigint),
    };
  }

  // ---------------- account reads: short TTL cache + batched prefetch (public RPCs rate-limit) ----------------
  const ACCT_TTL_MS = 3_000;
  const acctCache = new Map<string, { at: number; info: AccountInfo<Buffer> | null }>();
  async function getAccount(pk: PublicKey, maxAgeMs = ACCT_TTL_MS): Promise<AccountInfo<Buffer> | null> {
    const k = pk.toBase58();
    const c = acctCache.get(k);
    if (c && Date.now() - c.at < maxAgeMs) return c.info;
    const info = await conn.getAccountInfo(pk, "confirmed");
    acctCache.set(k, { at: Date.now(), info });
    return info;
  }
  async function prefetchAccounts(pks: PublicKey[]): Promise<void> {
    const now = Date.now();
    const miss = [...new Map(pks.map((p) => [p.toBase58(), p])).values()].filter((p) => {
      const c = acctCache.get(p.toBase58());
      return !c || now - c.at >= ACCT_TTL_MS;
    });
    for (const c of chunks(miss, 100)) {
      const infos = await conn.getMultipleAccountsInfo(c, "confirmed");
      c.forEach((p, i) => acctCache.set(p.toBase58(), { at: Date.now(), info: infos[i] ?? null }));
    }
  }
  const invalidate = (...pks: PublicKey[]) => pks.forEach((p) => acctCache.delete(p.toBase58()));

  async function loadMarket(id: string): Promise<MarketEntry> {
    const pk = new PublicKey(id);
    const info = await getAccount(pk);
    if (!info) throw new Error(`market ${id} not found`);
    const raw = decodeAccount<Rec>("Market", info.data);
    const e = { pk, raw, bot: toBot(pk, raw) };
    markets.set(id, e);
    return e;
  }
  async function cachedMarket(id: string): Promise<MarketEntry> {
    return markets.get(id) ?? loadMarket(id);
  }
  function unitsOf(m: Market): MarketUnits {
    return m.kind === "perp" ? PERP_UNITS[m.asset] : OUTCOME_UNITS;
  }

  interface BookOrder {
    user: PublicKey;
    priceTicks: bigint;
    qtyLots: bigint;
    orderId: bigint;
    /** v0.5: unix seconds after which the order can no longer fill (0 = good till cancelled). */
    expiresAt: number;
  }
  /** v0.5: an order the program no longer fills (its expiry has passed on the cluster clock). */
  const expired = (x: BookOrder, now = Date.now() / 1000) => x.expiresAt !== 0 && x.expiresAt <= now;
  function bookOf(raw: Rec): { bids: BookOrder[]; asks: BookOrder[] } {
    const take = (arr: Rec[], n: number) =>
      arr.slice(0, n).map((x) => ({
        user: x.user as PublicKey,
        priceTicks: x.price_ticks as bigint,
        qtyLots: x.qty_lots as bigint,
        orderId: BigInt((x.order_id as bigint | number | undefined) ?? 0n),
        expiresAt: Number((x.expires_at as number | undefined) ?? 0),
      }));
    return {
      bids: take(raw.bids as Rec[], raw.bid_count as number),
      asks: take(raw.asks as Rec[], raw.ask_count as number),
    };
  }

  // ---------------- user accounts ----------------
  async function fetchUser(pk: PublicKey): Promise<UserAccountRaw | null> {
    const info = await getAccount(pk);
    return info ? decodeUserAccount(info.data) : null;
  }
  const userFilters = (extra: GetProgramAccountsFilter[] = []): GetProgramAccountsFilter[] => [
    { dataSize: USER_ACCOUNT_SIZE },
    { memcmp: { offset: 0, bytes: bs58.encode(discriminator("UserAccount")) } },
    ...extra,
  ];

  // ---------------- program-account discovery ----------------
  // The public RPC rate-limits getProgramAccounts per IP and per method (other methods stay
  // fine). So every scan goes through one cache per kind: a full getProgramAccounts at most every
  // DISCOVERY_MS, and in between the known accounts are re-read with getMultipleAccounts. If a
  // scan is refused, the known set keeps working. Only when there is no known set yet (startup)
  // may one scan go to the send RPC (Helius) instead.
  const DISCOVERY_MS = Number(process.env.GPA_DISCOVERY_MS ?? 120_000);
  const SNAPSHOT_MS = 3_000;
  interface RawAcc {
    pubkey: PublicKey;
    data: Buffer;
  }
  interface Discovery {
    at: number;
    keys: Map<string, PublicKey>;
    snap?: { at: number; rows: RawAcc[] };
    /** The listing boundary (ms) a discovery scan was last run or tried for. */
    boundaryTried?: number;
  }
  type ScanKind = "markets" | "users";
  const discovery = new Map<ScanKind, Discovery>();
  const scanSpec: Record<
    ScanKind,
    { filters: () => GetProgramAccountsFilter[]; dataSlice?: { offset: number; length: number } }
  > = {
    markets: {
      filters: () => [
        { dataSize: accountSize("Market") },
        { memcmp: { offset: 0, bytes: bs58.encode(discriminator("Market")) } },
      ],
      dataSlice: { offset: 0, length: MARKET_HEADER_BYTES },
    },
    users: { filters: () => userFilters() },
  };
  let lastScanWarn = 0;
  /** Make a just-created account part of the known set (and drop the short-lived snapshot). */
  function remember(kind: ScanKind, pk: PublicKey): void {
    const d = discovery.get(kind);
    if (d) {
      d.keys.set(pk.toBase58(), pk);
      d.snap = undefined;
    }
  }
  function forget(kind: ScanKind): void {
    const d = discovery.get(kind);
    if (d) d.snap = undefined;
  }
  async function scan(kind: ScanKind): Promise<RawAcc[]> {
    const spec = scanSpec[kind];
    const now = Date.now();
    let d = discovery.get(kind);
    if (d?.snap && now - d.snap.at < SNAPSHOT_MS) return d.snap.rows;
    let rows: RawAcc[] | null = null;
    // Listing boundaries: new 10-minute / hourly books appear right after each 10-minute
    // mark, so market discovery also runs at +35 s and +70 s past it (new books got their first quotes
    // up to 2 min late with the 120 s cadence). Public RPC first; via the send RPC only if that fails.
    const lb = kind === "markets" ? lastListingBoundary(now) : 0;
    const boundaryDue = !!d && lb > 0 && d.at < lb && d.boundaryTried !== lb;
    if (boundaryDue) d!.boundaryTried = lb;
    if (!d || now - d.at >= DISCOVERY_MS || boundaryDue) {
      const run = async (c: Connection) =>
        (
          await c.getProgramAccounts(PROGRAM_ID, {
            commitment: "confirmed",
            filters: spec.filters(),
            ...(spec.dataSlice ? { dataSlice: spec.dataSlice } : {}),
          })
        ).map((a) => ({
          pubkey: a.pubkey,
          data: a.account.data,
        }));
      try {
        rows = await run(conn);
      } catch (e) {
        if ((!d || boundaryDue) && o.sendConn && isTransient(e)) {
          o.log?.warn(
            d
              ? "program scan refused by the read RPC at a listing boundary: one scan via the send RPC"
              : "program scan refused by the read RPC at startup: one scan via the send RPC",
            { kind },
          );
          rows = await run(o.sendConn);
        } else if (!d) {
          throw e;
        } else {
          d.at = now - DISCOVERY_MS + 30_000; // try discovery again in 30 s
          if (now - lastScanWarn > 300_000) {
            lastScanWarn = now;
            o.log?.warn("program scan refused: using the known accounts", {
              kind,
              known: d.keys.size,
              err: e instanceof Error ? e.message.slice(0, 120) : String(e),
            });
          }
        }
      }
      if (rows) {
        d = {
          at: now,
          keys: new Map(rows.map((r) => [r.pubkey.toBase58(), r.pubkey])),
          ...(lb ? { boundaryTried: lb } : {}),
        };
        discovery.set(kind, d);
      }
    }
    if (!rows) {
      const dd = d!;
      const keys = [...dd.keys.values()];
      rows = [];
      for (const c of chunks(keys, 100)) {
        const infos = await conn.getMultipleAccountsInfo(c, {
          commitment: "confirmed",
          ...(spec.dataSlice ? { dataSlice: spec.dataSlice } : {}),
        });
        infos.forEach((inf, i) => {
          if (inf && inf.owner.equals(PROGRAM_ID)) rows!.push({ pubkey: c[i]!, data: inf.data });
          else if (!inf) dd.keys.delete(c[i]!.toBase58()); // closed
        });
      }
    }
    discovery.get(kind)!.snap = { at: now, rows };
    return rows;
  }

  async function toSnapshot(address: PublicKey, u: UserAccountRaw): Promise<AccountSnapshot> {
    const perps: PerpHolding[] = [];
    for (const p of u.perps) {
      if (p.baseLots === 0n) continue;
      const asset = assetFromId(p.assetId);
      const mk = perpMarketPda(asset);
      const m = await cachedMarket(mk.toBase58()).catch(() => null);
      // cum_funding is in 1e-12 USDC per lot; owed = (cum − snapshot) × lots (sign per program).
      const cum = m ? (m.raw.cum_funding as bigint) : p.fundingSnapshot;
      // Unsettled socialized loss (program v0.3, engine/risk.rs loss_owed_e12): only the
      // position's own side index counts; the program rounds it up to 1e-6 against the account.
      const lossE12 = !m
        ? 0n
        : p.baseLots > 0n
          ? p.baseLots * (BigInt(m.raw.cum_loss_long as bigint) - p.lossSnapLong)
          : -p.baseLots * (BigInt(m.raw.cum_loss_short as bigint) - p.lossSnapShort);
      const lossOwed = lossE12 > 0n ? Number((lossE12 + 999_999n) / 1_000_000n) / 1e6 : 0;
      const fundingOwed = Number((cum - p.fundingSnapshot) * p.baseLots) / 1e12 + lossOwed;
      perps.push({
        marketId: mk.toBase58(),
        asset,
        size: lotsToSize(p.baseLots, PERP_UNITS[asset]),
        entry: perpEntry(p, PERP_UNITS[asset]),
        fundingOwed,
      });
    }
    perps.sort((a, b) => Math.abs(b.size * b.entry) - Math.abs(a.size * a.entry));
    return {
      address: address.toBase58(),
      owner: u.owner.toBase58(),
      collateral: fromE6(u.collateralE6),
      locked: fromE6(u.lockedE6),
      ...(perps[0] ? { perp: perps[0] } : {}),
      ...(perps.length > 1 ? { extraPerps: perps.slice(1) } : {}),
      outcomes: u.legs.map((l) => ({
        marketId: l.market.toBase58(),
        yes: l.qty > 0n ? Number(l.qty) : 0,
        no: l.qty < 0n ? Number(-l.qty) : 0,
        ...(l.rollMaxPremiumE6 > 0n ? { rollCap: fromE6(l.rollMaxPremiumE6) } : {}),
      })),
    };
  }

  /** remaining_accounts for a sub-account's margin check (INTERFACE §5): leg + perp markets, oracles. */
  async function marginAccounts(u: UserAccountRaw | null, extraAssetIds: number[] = []): Promise<AccountMeta[]> {
    const keys = new Map<string, AccountMeta>();
    const assets = new Set<number>(extraAssetIds);
    if (u) {
      for (const l of u.legs) {
        keys.set(l.market.toBase58(), { pubkey: l.market, isSigner: false, isWritable: false });
        assets.add(l.assetId);
      }
      for (const p of u.perps) {
        if (p.baseLots === 0n && p.openBidLots === 0n && p.openAskLots === 0n) continue;
        const mk = perpMarketPda(assetFromId(p.assetId));
        keys.set(mk.toBase58(), { pubkey: mk, isSigner: false, isWritable: false });
        assets.add(p.assetId);
      }
    }
    for (const a of assets) {
      const or = await oracleOf(a);
      keys.set(or.toBase58(), { pubkey: or, isSigner: false, isWritable: false });
    }
    return [...keys.values()];
  }

  // ---------------- funding sub-accounts ----------------
  async function fundIxs(owner: Keypair, user: PublicKey, usdc: number): Promise<TransactionInstruction[]> {
    const mint = await usdcMint();
    const ata = ataOf(owner.publicKey, mint);
    const ixs: TransactionInstruction[] = [];
    let left = BigInt(Math.round(usdc * E6));
    while (left > 0n) {
      const amt = left > 10_000n * BigInt(E6) ? 10_000n * BigInt(E6) : left;
      ixs.push(
        await program.methods
          .faucet(bn(amt))
          .accountsPartial({ owner: owner.publicKey, payer: owner.publicKey, config, usdcMint: mint, ownerUsdc: ata })
          .instruction(),
      );
      left -= amt;
    }
    ixs.push(
      await program.methods
        .deposit(bn(BigInt(Math.round(usdc * E6))))
        .accountsPartial({
          owner: owner.publicKey,
          config,
          user,
          ownerUsdc: ata,
          vault: vaultPda(),
          tokenProgram: TOKEN_PROGRAM,
        })
        .instruction(),
    );
    return ixs;
  }
  /** Max USDC moved per transaction (3 faucet calls + 1 deposit fit one tx). */
  const FUND_CHUNK = 30_000;
  const lastTopUpCheck = new Map<string, number>();
  async function ensureSub(owner: Keypair, subId: number, usdc: number): Promise<PublicKey> {
    const user = userPda(owner.publicKey, subId);
    const info = await getAccount(user, 60_000);
    if (!info) {
      const init = await program.methods
        .initUser(subId)
        .accountsPartial({ owner: owner.publicKey, payer: owner.publicKey, user })
        .instruction();
      const first = Math.min(usdc, FUND_CHUNK);
      const sig = await send([init, ...(await fundIxs(owner, user, first))], [owner]);
      o.log?.info("sub-account created and funded", { owner: owner.publicKey.toBase58(), subId, usdc: first, sig });
      lastTopUpCheck.set(user.toBase58(), 0);
      invalidate(user);
      remember("users", user);
      if (first < usdc) await topUp(owner, user, usdc, true);
      return user;
    }
    await topUp(owner, user, usdc);
    return user;
  }
  /**
   * Devnet test USDC: refill an existing sub-account (reuse, no new rent) when its collateral
   * drops below 60% of the target. Checked at most every 5 minutes per sub-account.
   */
  async function topUp(owner: Keypair, user: PublicKey, target: number, force = false): Promise<void> {
    const key = user.toBase58();
    if (!force && Date.now() - (lastTopUpCheck.get(key) ?? 0) < 5 * 60_000) return;
    lastTopUpCheck.set(key, Date.now());
    const u = await fetchUser(user);
    if (!u) return;
    const have = fromE6(u.collateralE6);
    if (have >= 0.6 * target) return;
    let need = Math.ceil(target - have);
    while (need > 0) {
      const amt = Math.min(need, FUND_CHUNK);
      const sig = await send(await fundIxs(owner, user, amt), [owner]);
      invalidate(user);
      o.log?.info("sub-account topped up", { sub: key, usdc: amt, before: have, target, sig });
      need -= amt;
    }
  }

  // MM sub-account allocation. A standby MM never touches the primary's accounts:
  // perp subs 11/12 instead of 1/2, outcome subs from 5000 instead of 100..4999.
  const standbyMm = o.mmRole === "standby";
  const PERP_SUB = (asset: Asset) => 1 + assetId(asset) + (standbyMm ? 10 : 0);
  const OUTCOME_SUBS = standbyMm ? { from: 5000, to: 65535 } : { from: 100, to: 5000 };
  const mmSubs = {
    loaded: false,
    loadedAt: 0,
    byMarket: new Map<string, number>(),
    free: [] as number[],
    next: OUTCOME_SUBS.from,
  };
  /**
   * Free sub-accounts: no legs and not assigned to a market that is still live. Rebuilt before a new
   * sub-account would be created (the free list was only built at startup, so every new
   * 10-minute / re-centred market took a NEW sub-account (~69 in 8 h, rent each) until the MM key ran
   * out of SOL and every quote failed: "insufficient funds for rent").
   */
  async function loadMmSubs(): Promise<void> {
    const mm = need(o.mm, "mm");
    const mine = mm.publicKey.toBuffer();
    const accs = (await scan("users")).filter((a) =>
      a.data.subarray(USER_OFFSETS.owner, USER_OFFSETS.owner + 32).equals(mine),
    );
    const live = new Set(
      [...markets.values()].filter((x) => x.bot.kind === "outcome" && !x.bot.settled).map((x) => x.bot.id),
    );
    const keep = new Map([...mmSubs.byMarket].filter(([mid]) => live.has(mid)));
    const inUse = new Set(keep.values());
    mmSubs.byMarket = keep;
    mmSubs.free = [];
    for (const a of accs) {
      const u = decodeUserAccount(a.data);
      if (u.subId < OUTCOME_SUBS.from || u.subId >= OUTCOME_SUBS.to) continue;
      mmSubs.next = Math.max(mmSubs.next, u.subId + 1);
      if (u.legs.length === 0 && !inUse.has(u.subId)) mmSubs.free.push(u.subId);
      for (const l of u.legs) mmSubs.byMarket.set(l.market.toBase58(), u.subId);
    }
    mmSubs.loaded = true;
    mmSubs.loadedAt = Date.now();
  }
  async function mmSubFor(m: Market): Promise<{ subId: number; user: PublicKey }> {
    const mm = need(o.mm, "mm");
    if (m.kind === "perp") {
      const subId = PERP_SUB(m.asset);
      return { subId, user: await ensureSub(mm, subId, o.mmPerpUsdc ?? 100_000) };
    }
    if (!mmSubs.loaded) await loadMmSubs();
    let subId = mmSubs.byMarket.get(m.id);
    if (subId === undefined) {
      // Reuse before creating: rebuild the free list (at most once a minute) when it is empty.
      if (!mmSubs.free.length && Date.now() - mmSubs.loadedAt > 60_000) {
        await loadMmSubs();
        subId = mmSubs.byMarket.get(m.id);
      }
      if (subId === undefined) {
        subId = mmSubs.free.shift() ?? mmSubs.next++;
        mmSubs.byMarket.set(m.id, subId);
      }
    }
    return { subId, user: await ensureSub(mm, subId, o.mmOutcomeUsdc ?? 2_500) };
  }

  /** Both perp markets as writable metas (v0.4 liquidate cancels the target's orders on both). */
  function withWritablePerps(metas: Map<string, AccountMeta>): AccountMeta[] {
    const out = new Map(metas);
    for (const a of ["SOL", "BTC"] as const) {
      const pk = perpMarketPda(a);
      out.set(pk.toBase58(), { pubkey: pk, isSigner: false, isWritable: true });
    }
    return [...out.values()];
  }

  /**
   * v0.4: after the last liquidation, an account whose cash is short (collateral < locked) and
   * that holds no perp position or resting perp order is resolved: insurance, then socialized
   * loss, then bad debt (BankruptcyResolved). Permissionless; the keeper pays the fee.
   */
  async function resolveBankruptcyIfShort(target: PublicKey): Promise<string | null> {
    invalidate(target);
    const u = await fetchUser(target);
    if (!u) return null;
    const flat = u.perps.every((p) => p.baseLots === 0n && p.openBidLots === 0n && p.openAskLots === 0n);
    if (!flat || u.collateralE6 >= u.lockedE6) return null;
    const keeper = need(o.keeper, "keeper");
    const methods = program.methods as unknown as Record<
      string,
      () => { accountsPartial(a: Record<string, PublicKey>): { instruction(): Promise<TransactionInstruction> } }
    >;
    const ix = await methods.resolveBankruptcy!()
      .accountsPartial({
        config,
        target,
        solPerpMarket: perpMarketPda("SOL"),
        btcPerpMarket: perpMarketPda("BTC"),
        vault: vaultPda(),
        insurance: insurancePda(),
        tokenProgram: TOKEN_PROGRAM,
      })
      .instruction();
    const sig = await send([ix], [keeper], 400_000);
    invalidate(target);
    o.log?.warn("bankruptcy resolved (deficit covered by insurance / socialized / bad debt)", {
      target: target.toBase58(),
      collateral: fromE6(u.collateralE6),
      locked: fromE6(u.lockedE6),
      sig,
    });
    return sig;
  }

  // ---------------- Engine ----------------
  const engine: Engine = {
    cluster: o.cluster,

    async listMarkets() {
      const accs = await scan("markets");
      const out: Market[] = [];
      const seen = new Set<string>();
      for (const a of accs) {
        const raw = decodeAccountPartial<Rec>("Market", a.data);
        const bot = toBot(a.pubkey, raw);
        const prev = markets.get(bot.id);
        markets.set(bot.id, { pk: a.pubkey, raw: { ...(prev?.raw ?? {}), ...raw }, bot });
        seen.add(bot.id);
        out.push(bot);
      }
      for (const id of [...markets.keys()]) if (!seen.has(id)) markets.delete(id);
      return out;
    },

    async createOutcomeMarkets(list: NewOutcomeMarket[]) {
      const keeper = need(o.keeper, "keeper");
      const ixs = await Promise.all(
        list.map((m) => {
          const strikeE6 = toE6(m.strike);
          const market = marketPda(m.asset, m.side, strikeE6, BigInt(m.expiry));
          return program.methods
            .initMarket({
              asset: assetId(m.asset),
              side: SIDE_CODE[m.side],
              strikeE6: bn(strikeE6),
              expiryTs: bn(m.expiry),
              series: SERIES_CODE[m.series],
              sigmaOverrideBps: m.sigma ? Math.round(m.sigma * 1e4) : 0,
            })
            .accountsPartial({ keeper: keeper.publicKey, payer: keeper.publicKey, config, market })
            .instruction();
        }),
      );
      const sigs: string[] = [];
      for (const c of chunks(ixs, 4)) sigs.push(await send(c, [keeper], 400_000));
      for (const m of list) remember("markets", marketPda(m.asset, m.side, toE6(m.strike), BigInt(m.expiry)));
      return sigs;
    },

    async closeMarket(id) {
      const keeper = need(o.keeper, "keeper");
      const ix = await program.methods
        .closeMarket()
        .accountsPartial({
          keeper: keeper.publicKey,
          config,
          market: new PublicKey(id),
          rentReceiver: keeper.publicKey,
        })
        .instruction();
      const sig = await send([ix], [keeper], 100_000);
      markets.delete(id);
      forget("markets");
      return sig;
    },

    async oracleAccount(asset) {
      // Re-read Config often: if the admin ever repoints an oracle, quotes must follow within seconds.
      return (((await getConfig(5_000)).assets as Rec[])[assetId(asset)]!.oracle as PublicKey).toBase58();
    },

    async oracleMaxAgeSec(asset: Asset) {
      return Number((await assetCfg(assetId(asset))).max_oracle_age_sec as number | bigint);
    },

    async getSigma(asset) {
      return ((await assetCfg(assetId(asset))).sigma_bps as number) / 1e4;
    },

    async getSigmaState(asset) {
      const a = await assetCfg(assetId(asset));
      const ts = Number(a.sigma_updated_ts as bigint);
      return { sigma: (a.sigma_bps as number) / 1e4, updatedTs: ts > 0 ? ts : null };
    },

    async setSigma(asset, sigma) {
      const keeper = need(o.keeper, "keeper");
      const ix = await program.methods
        .setSigma(assetId(asset), Math.round(sigma * 1e4))
        .accountsPartial({ keeper: keeper.publicKey, config })
        .instruction();
      configCache = null;
      return send([ix], [keeper], 200_000);
    },

    async pushPrice(asset: Asset, priceE6: bigint, publishTime: number) {
      const authority = need(o.pusher, "pusher");
      const ix = await program.methods
        .pushPrice(assetId(asset), new BN(priceE6.toString()), new BN(publishTime))
        .accountsPartial({ authority: authority.publicKey, config, oracle: oraclePda(asset) })
        .instruction();
      // fire-and-forget: the pusher reads the oracle every round, so a dropped push shows as an unchanged
      // publish_time and is re-sent (no confirmation polling: ~9 fewer RPC calls per push on the public RPC)
      return sendFast([ix], [authority], 60_000);
    },

    async settleOutcomes(ids: string[], price: SettlementPrice, opts?: { priority?: boolean }) {
      const payer = need(o.keeper ?? o.mm, "keeper");
      // H2 (program v0.3): only Config.assets[a].oracle may settle.
      const want = (await oracleOf(assetId(price.asset))).toBase58();
      if (price.priceAccount !== want)
        throw new Error(`settlement price account ${price.priceAccount} is not the configured oracle ${want}`);
      const ixs = await Promise.all(
        ids.map((id) =>
          program.methods
            .settleOutcome()
            .accountsPartial({ config, market: new PublicKey(id), oracle: new PublicKey(price.priceAccount) })
            .instruction(),
        ),
      );
      let last = "";
      for (const c of chunks(ixs, 6)) last = await send(c, [payer], 300_000, opts?.priority === true);
      return last;
    },

    async settlementOf(id: string) {
      const info = await conn.getAccountInfo(new PublicKey(id), {
        commitment: "confirmed",
        dataSlice: { offset: 0, length: MARKET_HEADER_BYTES },
      });
      if (!info) return null;
      const raw = decodeAccountPartial<Rec>("Market", info.data);
      const pt = Number(raw.settle_publish_time as bigint);
      return pt > 0 ? { publishTime: pt, price: fromE6(raw.settle_price_e6 as bigint) } : null;
    },

    async claimAll(id) {
      const payer = need(o.keeper ?? o.mm, "keeper");
      const market = new PublicKey(id);
      const holders = new Map<string, PublicKey>();
      // A leg sits in one of the leg slots: compare the market key at each slot offset
      // (one cached user scan instead of one getProgramAccounts per slot).
      const slots = Math.floor((accountSize("UserAccount") - USER_OFFSETS.legs) / LEG_SIZE);
      const key = market.toBuffer();
      for (const a of await scan("users")) {
        for (let i = 0; i < slots; i++) {
          const off = USER_OFFSETS.legs + i * LEG_SIZE;
          if (a.data.subarray(off, off + 32).equals(key)) {
            holders.set(a.pubkey.toBase58(), a.pubkey);
            break;
          }
        }
      }
      const ixs = await Promise.all(
        [...holders.values()].map((user) => program.methods.claim().accountsPartial({ market, user }).instruction()),
      );
      for (const c of chunks(ixs, 8)) await send(c, [payer], 400_000);
      return ixs.length;
    },

    async crankFunding(id) {
      const payer = need(o.keeper ?? o.mm, "keeper");
      const m = await cachedMarket(id);
      const ix = await program.methods
        .crankFunding()
        .accountsPartial({ config, market: m.pk, oracle: await oracleOf(assetId(m.bot.asset)) })
        .instruction();
      return send([ix], [payer], 200_000);
    },

    async getBook(id) {
      const m = await loadMarket(id);
      const u = unitsOf(m.bot);
      const agg = (os: BookOrder[]) => {
        const lv = new Map<bigint, number>();
        for (const x of os) lv.set(x.priceTicks, (lv.get(x.priceTicks) ?? 0) + lotsToSize(x.qtyLots, u));
        return [...lv.entries()].map(([t, size]) => ({ price: ticksToPrice(t, u), size }));
      };
      const b = bookOf(m.raw);
      // v0.5: expired orders don't count for the live book (the program skips them too).
      const live = (os: BookOrder[]) => os.filter((x) => !expired(x));
      const snap: BookSnapshot = { marketId: id, bids: agg(live(b.bids)), asks: agg(live(b.asks)) };
      return snap;
    },

    async replaceQuotes(id, orders: QuoteOrder[], opts?: { expiresAt?: number }) {
      const mm = need(o.mm, "mm");
      const m = await loadMarket(id);
      const { user } = await mmSubFor(m.bot);
      const u = unitsOf(m.bot);
      // PostOnly that would cross is rejected (and would revert the whole tx): drop orders
      // that cross other makers' resting orders (ours are cancelled in the same tx).
      const b = bookOf(m.raw);
      const others = (os: BookOrder[]) => os.filter((x) => !x.user.equals(user) && !expired(x));
      const bestOtherBid = others(b.bids)[0]?.priceTicks ?? null;
      const bestOtherAsk = others(b.asks)[0]?.priceTicks ?? null;
      const maxTicks = m.bot.kind === "outcome" ? 99n : null;
      const args = [];
      for (const q of orders) {
        let t = priceToTicks(q.price, u, q.side);
        if (maxTicks !== null) t = t < 1n ? 1n : t > maxTicks ? maxTicks : t;
        const lots = sizeToLots(q.size, u);
        if (lots <= 0n || t <= 0n) continue;
        if (q.side === "bid" && bestOtherAsk !== null && t >= bestOtherAsk) continue;
        if (q.side === "ask" && bestOtherBid !== null && t <= bestOtherBid) continue;
        args.push({
          side: q.side === "bid" ? 0 : 1,
          priceTicks: bn(t),
          qtyLots: bn(lots),
          orderType: ORDER_TYPE.postOnly,
          clientOrderId: bn(q.clientId),
          reduceOnly: false,
        });
      }
      const remaining = await marginAccounts(await fetchUser(user), [assetId(m.bot.asset)]);
      const ixs = [
        await program.methods.cancelAll().accountsPartial({ owner: mm.publicKey, user, market: m.pk }).instruction(),
      ];
      if (args.length) {
        if (opts?.expiresAt) {
          // time in force: if the MM dies, these quotes stop filling on their own
          ixs.push(
            await program.methods
              .placeOrdersWithExpiry(args.slice(0, 8), bn(opts.expiresAt))
              .accountsPartial({ owner: mm.publicKey, config, user, market: m.pk })
              .remainingAccounts(remaining)
              .instruction(),
          );
        } else {
          ixs.push(
            await program.methods
              .placeOrders(args.slice(0, 8))
              .accountsPartial({ owner: mm.publicKey, config, user, market: m.pk })
              .remainingAccounts(remaining)
              .instruction(),
          );
        }
      }
      const sig = await sendFast(ixs, [mm]);
      invalidate(m.pk, user);
      return sig;
    },

    async cancelAll(id) {
      const mm = need(o.mm, "mm");
      const m = await cachedMarket(id);
      const { user } = await mmSubFor(m.bot);
      const sig = await sendFast(
        [await program.methods.cancelAll().accountsPartial({ owner: mm.publicKey, user, market: m.pk }).instruction()],
        [mm],
        200_000,
      );
      invalidate(m.pk, user);
      return sig;
    },

    async prefetch(marketIds) {
      // One getMultipleAccounts round for every market + MM sub-account the next tick will read.
      const pks: PublicKey[] = marketIds.map((id) => new PublicKey(id));
      if (o.mm) {
        if (!mmSubs.loaded) await loadMmSubs();
        for (const id of marketIds) {
          const m = markets.get(id)?.bot;
          const sub = m?.kind === "perp" ? PERP_SUB(m.asset) : mmSubs.byMarket.get(id);
          if (sub !== undefined) pks.push(userPda(o.mm.publicKey, sub));
        }
      }
      await prefetchAccounts(pks);
    },

    async ownAccount(marketId) {
      const m = await cachedMarket(marketId);
      const { user } = await mmSubFor(m.bot);
      const u = await fetchUser(user);
      if (!u) throw new Error(`sub-account ${user.toBase58()} missing`);
      return toSnapshot(user, u);
    },

    async keeperBalance() {
      return o.keeper ? (await conn.getBalance(o.keeper.publicKey, "confirmed")) / 1e9 : Number.NaN;
    },

    async listAccounts(opts?: { all?: boolean }) {
      const accs = (await scan("users")).filter((a) => opts?.all === true || a.data[USER_OFFSETS.hasPerp] === 1);
      return Promise.all(accs.map((a) => toSnapshot(a.pubkey, decodeUserAccount(a.data))));
    },

    async liquidate(address, lopts?: { priority?: boolean }) {
      const keeper = need(o.keeper, "keeper");
      const target = new PublicKey(address);
      const liquidator = await ensureSub(keeper, 1, o.liquidatorUsdc ?? 20_000);
      // Program v0.3 (H1): insurance and socialized loss only cover a deficit once the target
      // holds no perp on ANY asset. So liquidate every perp, largest first, while the program
      // still allows it (it answers NotLiquidatable once the account is healthy again).
      const sigs: string[] = [];
      for (let round = 0; round < 4; round++) {
        invalidate(target);
        const tu = await fetchUser(target);
        if (!tu) throw new Error(`target ${address} missing`);
        const abs = (x: bigint) => (x < 0n ? -x : x);
        const p = [...tu.perps]
          .filter((x) => x.baseLots !== 0n)
          .sort((a, b) => Number(abs(b.baseLots) - abs(a.baseLots)))[0];
        if (!p) break;
        const asset = assetFromId(p.assetId);
        invalidate(liquidator);
        const lu = await fetchUser(liquidator);
        const remaining = new Map<string, AccountMeta>();
        for (const meta of [...(await marginAccounts(tu)), ...(await marginAccounts(lu, [p.assetId]))])
          remaining.set(meta.pubkey.toBase58(), meta);
        // v0.4+: no vault/insurance (deficits go through resolve_bankruptcy); the target's resting
        // orders are cancelled on BOTH perps, so both perp markets are passed writable.
        const ix = await program.methods
          .liquidate(bn(abs(p.baseLots)))
          .accountsPartial({
            liquidatorOwner: keeper.publicKey,
            config,
            liquidator,
            target,
            perpMarket: perpMarketPda(asset),
          })
          .remainingAccounts(withWritablePerps(remaining))
          .instruction();
        try {
          sigs.push(await send([ix], [keeper], 1_000_000, lopts?.priority === true));
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (sigs.length && /0x1783|6019|NotLiquidatable/.test(msg)) break; // healthy again
          throw e;
        }
        invalidate(target, liquidator);
      }
      if (!sigs.length) throw new Error(`target ${address} has no perp`);
      if (sigs.length > 1) o.log?.info("liquidation: several perps closed", { target: address, sigs });
      await resolveBankruptcyIfShort(target);
      return sigs[0]!;
    },

    async pruneExpired(ids?: string[]) {
      // prune_expired (permissionless): cancel expired orders so their reservations are freed
      // and close_market works on books holding only dead orders. One instruction per market,
      // the owners of its expired orders passed writable. Returns the markets pruned.
      const payer = need(o.keeper ?? o.mm, "keeper");
      const pks = (
        ids ??
        [...markets.values()]
          .filter((e) => e.bot.kind === "perp" || (e.bot.bookOrders ?? 0) > 0)
          .map((e) => e.pk.toBase58())
      ).map((x) => new PublicKey(x));
      const now = Date.now() / 1000 - 5; // a few seconds of margin for the cluster clock
      const ixs: Array<{ market: string; ix: TransactionInstruction }> = [];
      for (const c of chunks(pks, 50)) {
        const infos = await conn.getMultipleAccountsInfo(c, "confirmed");
        for (let i = 0; i < c.length; i++) {
          const inf = infos[i];
          if (!inf) continue;
          const b = bookOf(decodeAccount<Rec>("Market", inf.data));
          const owners = new Map<string, AccountMeta>();
          for (const x of [...b.bids, ...b.asks])
            if (expired(x, now)) owners.set(x.user.toBase58(), { pubkey: x.user, isSigner: false, isWritable: true });
          if (!owners.size) continue;
          const methods = program.methods as unknown as Record<
            string,
            () => {
              accountsPartial(a: Record<string, PublicKey>): {
                remainingAccounts(r: AccountMeta[]): { instruction(): Promise<TransactionInstruction> };
              };
            }
          >;
          ixs.push({
            market: c[i]!.toBase58(),
            ix: await methods.pruneExpired!()
              .accountsPartial({ market: c[i]! })
              .remainingAccounts([...owners.values()])
              .instruction(),
          });
        }
      }
      const done: string[] = [];
      for (const c of chunks(ixs, 4)) {
        await send(
          c.map((x) => x.ix),
          [payer],
          400_000,
        );
        for (const x of c) {
          done.push(x.market);
          invalidate(new PublicKey(x.market));
        }
      }
      return done;
    },

    async primaryHeartbeat() {
      // The PRIMARY MM's resting perp orders (subs 1/2 of the MM owner), read fresh. Their order
      // ids change on every requote (the primary requotes perps at least every 60 s).
      const mm = need(o.mm, "mm");
      const mine = new Set(["SOL", "BTC"].map((_, i) => userPda(mm.publicKey, 1 + i).toBase58()));
      const infos = await conn.getMultipleAccountsInfo([perpMarketPda("SOL"), perpMarketPda("BTC")], "confirmed");
      const ids: string[] = [];
      for (const inf of infos) {
        if (!inf) continue;
        const b = bookOf(decodeAccount<Rec>("Market", inf.data));
        for (const x of [...b.bids, ...b.asks]) if (mine.has(x.user.toBase58())) ids.push(x.orderId.toString());
      }
      return { orderIds: ids.sort() };
    },

    async resolveBankruptcy(address: string) {
      return resolveBankruptcyIfShort(new PublicKey(address));
    },

    async unwindLiquidatorInventory() {
      if (!o.keeper) return [];
      const keeper = o.keeper;
      const liquidator = userPda(keeper.publicKey, 1);
      const lu = await fetchUser(liquidator);
      if (!lu) return [];
      const sigs: string[] = [];
      for (const p of lu.perps) {
        if (p.baseLots === 0n) continue;
        const asset = assetFromId(p.assetId);
        const mk = await loadMarket(perpMarketPda(asset).toBase58());
        const spot = (await readOracle(conn, asset, await oracleOf(p.assetId))).price;
        const selling = p.baseLots > 0n;
        // IOC reduce-only, at most 2% through the oracle; cross the makers on the other side.
        const limit = priceToTicks(spot * (selling ? 0.98 : 1.02), PERP_UNITS[asset], selling ? "ask" : "bid");
        const book = bookOf(mk.raw);
        const makers = new Map<string, AccountMeta>();
        for (const x of (selling ? book.bids : book.asks).slice(0, 6))
          makers.set(x.user.toBase58(), { pubkey: x.user, isSigner: false, isWritable: true });
        const ix = await program.methods
          .placeOrder({
            side: selling ? 1 : 0,
            priceTicks: bn(limit),
            qtyLots: bn(selling ? p.baseLots : -p.baseLots),
            orderType: ORDER_TYPE.ioc,
            clientOrderId: bn(9_000),
            reduceOnly: true,
          })
          .accountsPartial({ owner: keeper.publicKey, config, user: liquidator, market: mk.pk })
          .remainingAccounts([...(await marginAccounts(lu)), ...makers.values()])
          .instruction();
        sigs.push(await send([ix], [keeper], 1_000_000));
      }
      return sigs;
    },

    /**
     * roll_protection (INTERFACE v0.2 §5.1): keeper-signed; the user's per-leg cap authorizes it.
     * Market limits (YES held: close ≥ 1 tick, open ≤ 99; NO held: the mirror). The program
     * estimates the premium and emits RollSkipped instead of trading if it exceeds the cap,
     * can't fill, or would leave free cash < 0.
     */
    async rollProtection(account, fromId, toId) {
      const keeper = need(o.keeper, "keeper");
      const user = new PublicKey(account);
      invalidate(user);
      const u = await fetchUser(user);
      if (!u) throw new Error(`user ${account} missing`);
      const leg = u.legs.find((l) => l.market.toBase58() === fromId);
      if (!leg || leg.qty === 0n) throw new Error(`no leg on ${fromId}`);
      const yesHeld = leg.qty > 0n;
      const mo = await loadMarket(fromId);
      const mn = await loadMarket(toId);
      const makers = new Map<string, AccountMeta>();
      for (const m of [mo, mn]) {
        const b = bookOf(m.raw);
        for (const x of [...b.bids, ...b.asks])
          if (!x.user.equals(user))
            makers.set(x.user.toBase58(), { pubkey: x.user, isSigner: false, isWritable: true });
      }
      const remaining = new Map<string, AccountMeta>();
      for (const meta of await marginAccounts(u, [assetId(mo.bot.asset)])) remaining.set(meta.pubkey.toBase58(), meta);
      remaining.set(toId, { pubkey: mn.pk, isSigner: false, isWritable: false });
      // Program M2: the expiring leg may only be closed at >= 90% of its model value. The limit is
      // set from the same model (program σ, oracle now) at 92%, so small differences pass; the
      // open side stays "any price" (the user's per-leg premium cap is enforced on chain).
      if (mo.bot.kind !== "outcome") throw new Error(`${fromId} is not an outcome market`);
      const ob = mo.bot;
      const spotNow = (await readOracle(conn, ob.asset, await oracleOf(assetId(ob.asset)))).price;
      const sig0 = ob.sigma ?? (await engine.getSigma(ob.asset));
      const closeTicks = rollCloseTicks(yesHeld, {
        spot: spotNow,
        strike: ob.strike,
        sigma: sig0,
        tauSeconds: ob.expiry - Date.now() / 1000,
        side: ob.side,
      });
      const build = (close: number) =>
        program.methods
          .rollProtection({ closePriceTicks: bn(close), openPriceTicks: bn(yesHeld ? 99 : 1), contracts: bn(0) })
          .accountsPartial({ keeper: keeper.publicKey, config, user, oldMarket: mo.pk, newMarket: mn.pk })
          .remainingAccounts([...remaining.values(), ...makers.values()])
          .instruction();
      let sig: string;
      try {
        sig = await send([await build(closeTicks)], [keeper], 600_000);
      } catch (e) {
        // Still below the program's floor (model drift): roll without selling the old leg; it
        // settles at expiry and the holder claims its value then.
        if (!/0x177a|"Custom":\s*6010|Custom: 6010|BadPrice/.test(e instanceof Error ? e.message : String(e))) throw e;
        o.log?.warn("roll: close below the 90% model floor; rolling without closing the old leg", {
          account,
          closeTicks,
        });
        sig = await send([await build(0)], [keeper], 600_000);
      }
      invalidate(user, mo.pk, mn.pk);
      // The outcome is in the program's events: ProtectionRolled or RollSkipped.
      let result: RollResult = { sig, rolled: true };
      try {
        let tx = null;
        for (let i = 0; i < 4 && !tx; i++) {
          tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
          if (!tx) await new Promise((r) => setTimeout(r, 1000));
        }
        const parser = new EventParser(PROGRAM_ID, new BorshCoder(idlJson as unknown as ProgramIdl));
        for (const ev of parser.parseLogs(tx?.meta?.logMessages ?? [])) {
          const name = ev.name.toLowerCase();
          if (name !== "protectionrolled" && name !== "rollskipped") continue;
          const data = Object.fromEntries(
            Object.entries(ev.data as Rec).map(([k, v]) => [
              k,
              v instanceof PublicKey ? v.toBase58() : BN.isBN(v) ? (v as BN).toString() : v,
            ]),
          );
          if (name === "rollskipped") {
            result = {
              sig,
              rolled: false,
              reason: Number(data.reason),
              estPremium: Number(data.est_premium_e6 ?? data.estPremiumE6) / 1e6,
              maxPremium: Number(data.max_premium_e6 ?? data.maxPremiumE6) / 1e6,
            };
          } else {
            result = { sig, rolled: true, premium: Number(data.premium_e6 ?? data.premiumE6) / 1e6 };
          }
        }
      } catch (e) {
        o.log?.warn("roll: could not read events", { sig, err: e instanceof Error ? e.message : String(e) });
      }
      return result;
    },
  };
  return engine;
}

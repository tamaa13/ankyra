/**
 * What the bots need from the on-chain engine. Bot logic codes against this interface;
 * the Anchor adapter (src/chain/anchor.ts) is a thin
 * translation layer. SimEngine (src/chain/sim.ts) implements it in memory for tests and
 * --dry-run ONLY; it is never used for the demo.
 *
 * Units here are human units (USD prices, base-asset sizes, outcome contracts). The adapter
 * converts to the program's fixed-point integers.
 */
import type { Asset, ExpirySeries, OutcomeSide } from "@ankyra/shared";

export type Series = ExpirySeries;

export interface PerpMarket {
  kind: "perp";
  id: string;
  asset: Asset;
  /** Unix seconds of the last funding crank. */
  lastFundingTs: number;
}

export interface OutcomeMarket {
  kind: "outcome";
  id: string;
  asset: Asset;
  side: OutcomeSide;
  strike: number;
  expiry: number;
  series: Series;
  /** Per-market σ override, if any. */
  sigma?: number;
  settled: boolean;
  settlementPrice?: number;
  /** Rent can be reclaimed (settled, holders == 0). */
  closable?: boolean;
  /** UserAccounts still holding a leg here (claim cranks bring it to 0). */
  holders?: number;
  /** settle_outcome used an update later than T + 120 s. */
  settledLate?: boolean;
  /** Market creation time (unix s): the program's roll window depends on it. */
  createdTs?: number;
  /** Resting orders on both books, open YES/NO pairs and escrow (USDC): close_market needs all 0. */
  bookOrders?: number;
  openPairs?: number;
  escrow?: number;
}

export type Market = PerpMarket | OutcomeMarket;

export interface NewOutcomeMarket {
  asset: Asset;
  side: OutcomeSide;
  strike: number;
  expiry: number;
  series: Series;
  /** Per-market σ override (0/undefined = the asset's σ). */
  sigma?: number;
}

export type BookSide = "bid" | "ask";

export interface Level {
  price: number;
  size: number;
}

/** For outcome markets, prices are YES prices in [0, 1] (merged YES/NO book). */
export interface BookSnapshot {
  marketId: string;
  bids: Level[];
  asks: Level[];
}

export interface QuoteOrder {
  side: BookSide;
  price: number;
  size: number;
  /** Bot-chosen id so fills can be attributed to a quote level. */
  clientId: number;
}

export interface OutcomePosition {
  marketId: string;
  yes: number;
  no: number;
  /** Per-leg auto-roll opt-in: max net premium per roll (USDC); 0/undefined = off. */
  rollCap?: number;
}

export interface PerpHolding {
  marketId: string;
  asset: Asset;
  size: number;
  entry: number;
  fundingOwed: number;
}

export interface AccountSnapshot {
  address: string;
  owner: string;
  collateral: number;
  /** Cash reserved by resting outcome orders (excluded from equity). */
  locked?: number;
  /** Largest perp position (by notional). */
  perp?: PerpHolding;
  /** Other perp positions in the same sub-account (margin is summed across assets). */
  extraPerps?: PerpHolding[];
  outcomes: OutcomePosition[];
}

/** A price the program will accept for settling outcomes of `asset` expiring at `expiry`. */
/**
 * Outcome of one roll_protection transaction (program events). `skipped`: the program emitted
 * RollSkipped (1 = estimated premium above the user's cap, 2 = not fillable, 3 = not enough
 * free collateral) and changed nothing.
 */
export interface RollResult {
  sig: string;
  rolled: boolean;
  reason?: number;
  /** USDC */
  estPremium?: number;
  maxPremium?: number;
  premium?: number;
}

export interface SettlementPrice {
  asset: Asset;
  expiry: number;
  /** The asset's push oracle; price and publish_time are the ring's first push with publish_time ≥ expiry (what the program uses). */
  priceAccount: string;
  price: number;
  publishTime: number;
  /** publish_time > expiry + window: the program flags the settlement late (+ event). */
  late: boolean;
}

export interface Engine {
  /** Cluster sanity: refuse to run against mainnet. */
  readonly cluster: "devnet" | "localnet" | "sim";

  listMarkets(): Promise<Market[]>;
  createOutcomeMarkets(markets: NewOutcomeMarket[]): Promise<string[]>;
  closeMarket(marketId: string): Promise<string>;

  /** The price account the program reads for `asset` (Config.assets[a].oracle). */
  oracleAccount(asset: Asset): Promise<string>;

  /** The program's oracle max age for `asset` (Config.assets[a].max_oracle_age_sec). */
  oracleMaxAgeSec?(asset: Asset): Promise<number>;
  /** σ per asset (and series), written by the vol updater. */
  getSigma(asset: Asset): Promise<number>;
  /** σ and when the keeper last set it on-chain (null = never / unknown). */
  getSigmaState(asset: Asset): Promise<{ sigma: number; updatedTs: number | null }>;
  setSigma(asset: Asset, sigma: number): Promise<string>;

  /** `priority`: skip the send pacing queue (settlement must land on the first update ≥ T). */
  settleOutcomes(marketIds: string[], price: SettlementPrice, opts?: { priority?: boolean }): Promise<string>;
  /** push_price on the asset's oracle (signed by Config.oracle_authority; src/pusher). */
  pushPrice?(asset: Asset, priceE6: bigint, publishTime: number): Promise<string>;
  /** The publish time and price the program settled a market with (null if not settled). */
  settlementOf?(marketId: string): Promise<{ publishTime: number; price: number } | null>;
  /** Crank `claim` for every holder of a settled market; returns the number of claims sent. */
  claimAll(marketId: string): Promise<number>;
  crankFunding(perpMarketId: string): Promise<string>;

  getBook(marketId: string): Promise<BookSnapshot>;
  /** Optional: batch-read everything a tick will touch for these markets (rate-limited RPCs). */
  prefetch?(marketIds: string[]): Promise<void>;
  /** Cancel all of this bot's orders on the market and place `orders`, atomically. */
  /** `expiresAt` (unix s, program v0.5): the quotes stop filling after it. */
  replaceQuotes(marketId: string, orders: QuoteOrder[], opts?: { expiresAt?: number }): Promise<string>;
  /** v0.5: cancel expired orders (permissionless); returns the market ids pruned. */
  pruneExpired?(marketIds?: string[]): Promise<string[]>;
  cancelAll(marketId: string): Promise<string>;
  /**
   * The bot's own (sub-)account for this market: collateral and inventory. The MM uses
   * one sub-account per market because a UserAccount holds 1 perp + ≤8 outcomes.
   */
  ownAccount(marketId: string): Promise<AccountSnapshot>;

  /** Sub-accounts holding a perp (liquidation scan); `all: true` also returns accounts without one (auto-roll legs). */
  listAccounts(opts?: { all?: boolean }): Promise<AccountSnapshot[]>;
  /** The keeper key's SOL balance (rent float + fees), if this engine has one. */
  keeperBalance?(): Promise<number>;
  /** `priority`: skip the send pacing queue (the liquidation watcher). */
  liquidate(accountAddress: string, opts?: { priority?: boolean }): Promise<string>;
  /** MM failover: the primary MM's resting perp order ids (its heartbeat), read fresh. */
  primaryHeartbeat?(): Promise<{ orderIds: string[] }>;
  /** v0.4: resolve a liquidated account whose cash is short (no-op otherwise; null). */
  resolveBankruptcy?(accountAddress: string): Promise<string | null>;
  /** Close perp inventory the keeper's liquidator sub-accounts took over (IOC, reduce-only). */
  unwindLiquidatorInventory(): Promise<string[]>;
  rollProtection(accountAddress: string, fromMarketId: string, toMarketId: string): Promise<RollResult>;
}

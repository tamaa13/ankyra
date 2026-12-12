/**
 * SimEngine: an in-memory Engine for unit tests and `--dry-run` ONLY.
 *
 * It records what the bots would send (markets created, quotes, settlements, cranks) so
 * the loops can be exercised before the program is deployed. It does no matching and no
 * margin, and it is never used for the demo or for any claim in the README.
 */
import type { Asset } from "@ankyra/shared";
import { oraclePda } from "./layout.ts";
import type {
  AccountSnapshot,
  BookSnapshot,
  Engine,
  Market,
  NewOutcomeMarket,
  OutcomeMarket,
  PerpMarket,
  QuoteOrder,
  RollResult,
  SettlementPrice,
} from "./engine.ts";

export interface SimEvent {
  kind: string;
  [k: string]: unknown;
}

export interface SimEngine extends Engine {
  readonly events: SimEvent[];
  seedAccount(a: AccountSnapshot): void;
  /** expires_at of the last quotes placed on a market (null = good till cancelled). */
  quoteExpiry(id: string): number | null | undefined;
}

export function simEngine(
  opts: {
    sigma?: Partial<Record<Asset, number>>;
    now?: () => number;
    collateral?: number;
    /** Test hook: what roll_protection returns (default: rolled). */
    rollOutcome?: (account: string, from: string, to: string) => Omit<RollResult, "sig">;
  } = {},
): SimEngine {
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  const markets = new Map<string, Market>();
  const settledAt = new Map<string, { publishTime: number; price: number }>();
  const lastQuoteExpiry = new Map<string, number | null>();
  const books = new Map<string, BookSnapshot>();
  const sigma = new Map<Asset, number>(Object.entries(opts.sigma ?? { SOL: 0.7, BTC: 0.55 }) as Array<[Asset, number]>);
  const sigmaTs = new Map<Asset, number>();
  const accounts = new Map<string, AccountSnapshot>();
  const events: SimEvent[] = [];
  let n = 0;
  const sig = (kind: string, data: Record<string, unknown>) => {
    events.push({ kind, ...data });
    return `sim:${++n}`;
  };
  for (const asset of ["SOL", "BTC"] as const) {
    const id = `${asset}-PERP`;
    const m: PerpMarket = { kind: "perp", id, asset, lastFundingTs: now() };
    markets.set(id, m);
  }

  return {
    cluster: "sim",
    events,
    seedAccount(a) {
      accounts.set(a.address, a);
    },
    async listMarkets() {
      return [...markets.values()].map((m) => ({ ...m }));
    },
    async createOutcomeMarkets(list: NewOutcomeMarket[]) {
      const sigs: string[] = [];
      for (const m of list) {
        const id = `${m.asset}-${m.side}-${m.strike}-${m.expiry}`;
        if (markets.has(id)) continue;
        const om: OutcomeMarket = { kind: "outcome", id, settled: false, ...m };
        markets.set(id, om);
        sigs.push(sig("createOutcomeMarket", { id }));
      }
      return sigs;
    },
    async closeMarket(id) {
      markets.delete(id);
      books.delete(id);
      return sig("closeMarket", { id });
    },
    async oracleAccount(asset) {
      return oraclePda(asset).toBase58();
    },
    async getSigma(asset) {
      const s = sigma.get(asset);
      if (s === undefined) throw new Error(`no σ for ${asset}`);
      return s;
    },
    async getSigmaState(asset) {
      const s = sigma.get(asset);
      if (s === undefined) throw new Error(`no σ for ${asset}`);
      return { sigma: s, updatedTs: sigmaTs.get(asset) ?? null };
    },
    async setSigma(asset, s) {
      sigma.set(asset, s);
      sigmaTs.set(asset, now());
      return sig("setSigma", { asset, sigma: s });
    },
    async settleOutcomes(ids: string[], price: SettlementPrice, opts?: { priority?: boolean }) {
      for (const id of ids) {
        const m = markets.get(id);
        if (!m || m.kind !== "outcome" || m.settled) throw new Error(`cannot settle ${id}`);
        m.settled = true;
        m.settlementPrice = price.price;
        settledAt.set(id, { publishTime: price.publishTime, price: price.price });
        m.closable = true;
        m.holders = 0;
      }
      return sig("settleOutcomes", {
        ids,
        price: price.price,
        publishTime: price.publishTime,
        late: price.late,
        priceAccount: price.priceAccount,
        priority: opts?.priority === true,
      });
    },
    quoteExpiry(id: string) {
      return lastQuoteExpiry.get(id);
    },
    async settlementOf(id: string) {
      return settledAt.get(id) ?? null;
    },
    async claimAll(id) {
      const m = markets.get(id);
      if (m && m.kind === "outcome") m.holders = 0;
      sig("claimAll", { id });
      return 0;
    },
    async unwindLiquidatorInventory() {
      return [];
    },
    async crankFunding(id) {
      const m = markets.get(id);
      if (!m || m.kind !== "perp") throw new Error(`no perp ${id}`);
      m.lastFundingTs = now();
      return sig("crankFunding", { id });
    },
    async getBook(id) {
      return books.get(id) ?? { marketId: id, bids: [], asks: [] };
    },
    async replaceQuotes(id, orders: QuoteOrder[], qopts?: { expiresAt?: number }) {
      // Program v0.5: an expiry that is not in the future is refused (OrderExpired, 6035).
      if (qopts?.expiresAt !== undefined && qopts.expiresAt <= now())
        throw new Error("custom program error: 0x1793 (OrderExpired)");
      lastQuoteExpiry.set(id, qopts?.expiresAt ?? null);
      const bids = orders
        .filter((o) => o.side === "bid")
        .map(({ price, size }) => ({ price, size }))
        .sort((a, b) => b.price - a.price);
      const asks = orders
        .filter((o) => o.side === "ask")
        .map(({ price, size }) => ({ price, size }))
        .sort((a, b) => a.price - b.price);
      books.set(id, { marketId: id, bids, asks });
      return sig("replaceQuotes", { id, orders: orders.length });
    },
    async cancelAll(id) {
      books.set(id, { marketId: id, bids: [], asks: [] });
      return sig("cancelAll", { id });
    },
    async ownAccount(marketId) {
      return (
        accounts.get(`mm:${marketId}`) ?? {
          address: `mm:${marketId}`,
          owner: "mm",
          collateral: opts.collateral ?? 10_000,
          outcomes: [],
        }
      );
    },
    async listAccounts() {
      return [...accounts.values()];
    },
    async liquidate(address, _opts?: { priority?: boolean }) {
      return sig("liquidate", { address });
    },
    async rollProtection(address, from, to) {
      const s = sig("rollProtection", { address, from, to });
      const r = opts.rollOutcome?.(address, from, to) ?? { rolled: true };
      return { sig: s, ...r };
    },
  };
}

// The one interface the pages talk to. Two implementations sit behind it:
//   mock    (./mock.ts)   a browser stand-in, state in localStorage, priced by the shared engine
//   devnet  (./chain.ts)  the program on Solana devnet, through @ankyra/program
// Which one runs is a single setting (NEXT_PUBLIC_ANKYRA_CLIENT, see ./index.ts). The shapes below follow the
// program's accounts (program/INTERFACE.md): one margin account holding USDC collateral, at most one perp per asset,
// and up to eight outcome positions ("legs") that the margin engine counts.

import type { MarginParams } from "@ankyra/shared";
import type { Asset } from "@/lib/engine/params";
import type { Book, OutcomeMarket } from "@/lib/venue/sim";

/** an id for an account event this browser writes itself */
export const eventId = () => Math.random().toString(36).slice(2, 10);

/** what the faucet gives at a time, in test USDC */
export const FAUCET_AMOUNT = 1000;

export type PerpPosition = {
  asset: Asset;
  /** signed, in the asset: positive long, negative short */
  size: number;
  /** average entry price */
  entry: number;
  openedAt: number;
  /** where it would be liquidated with no protection, fixed when it was opened or last changed */
  bareLiquidation: number | null;
  /** when protection first kept it open past that price */
  savedAt?: number;
};

export type Leg = {
  market: OutcomeMarket;
  /** signed contracts: positive holds YES, negative holds NO */
  qty: number;
  /** net USDC paid for it */
  cost: number;
  openedAt: number;
  /** auto-renew for this leg: the most one renewal may cost in total (what the new one costs less what the old one sells for). 0 or absent = off. */
  roll?: number;
  /** its market has settled and the payout has not been claimed yet: the price it settled on, how many seconds after the expiry that price was published, and whether the program flagged it late (over 120 s) */
  settled?: { price: number; lag: number; late: boolean };
  /** the keeper tried to renew this leg and did not: why, what it would have cost, the cap, and when (ms). It tries again until five minutes before the leg ends. */
  skipped?: { reason: 1 | 2 | 3; est: number; cap: number; at: number };
};

export type EventKind =
  | "faucet"
  | "open"
  | "close"
  | "protect"
  | "paid"
  | "expired"
  | "rolled"
  | "skipped"
  | "saved"
  | "liquidated"
  | "predict"
  | "won"
  | "lost"
  | "deposit"
  | "withdraw";

export type AccountEvent = {
  id: string;
  /** ms */
  at: number;
  kind: EventKind;
  /** one plain sentence */
  text: string;
  /** a transaction signature, when there is one ("mock:…" from the mock) */
  sig?: string;
};

export type AccountState = {
  /** USDC in the owner's wallet (the faucet pays in here) */
  wallet: number;
  /** USDC in the margin account */
  collateral: number;
  perps: Partial<Record<Asset, PerpPosition>>;
  legs: Leg[];
  /** devnet: what the account still owes after a liquidation left it short and the shortfall was covered for it. Repaid first from what its outcome positions pay out. Absent when there is none. */
  debt?: number;
  events: AccountEvent[];
  /** signed in, and the account has not been read yet: its figures are not known (they are not zero). Pages draw
   *  them as on their way (components/ui/Loading.tsx), not as $0.00. */
  loading?: boolean;
};

/** What a perp market says about itself besides its book. On devnet every field is read from the market's account. */
export type PerpStats = {
  /** the rate charged at the last hourly funding, as a share per hour: positive, longs paid shorts */
  fundingRate: number;
  /** unix seconds: when funding last ran, and when the next is due (an hour later; anyone may run it from then) */
  lastFunding: number;
  nextFunding: number;
  /** the most the rate may be in either direction, as a share per hour; null when not known */
  fundingCap: number | null;
  /** open interest in the asset, one side: the longs' total size, which the shorts' equals */
  openInterest: number;
};

/** What the venue looks like right now: prices, volatility, which outcome markets exist and what is on their books. */
export type Venue = {
  /** "mock": simulated from the keeper's and market maker's rules · "devnet": read from the program */
  source: "mock" | "devnet";
  /** unix seconds */
  now: number;
  price: Record<Asset, number | null>;
  /** annualised volatility the engine values outcome contracts with */
  sigma: Record<Asset, number>;
  /** the margin engine's parameters per asset, and the fees, as shares (mock: the shared defaults; devnet: Config) */
  params: Record<Asset, MarginParams>;
  fees: { taker: number; liquidation: number };
  /** listed, unsettled outcome markets per asset, by expiry then strike */
  markets: Record<Asset, OutcomeMarket[]>;
  book(m: OutcomeMarket): Book;
  perpBook(asset: Asset): Book;
  /** funding and open interest of an asset's perp market; null where there is none to read (the mock simulates neither) */
  perpStats(asset: Asset): PerpStats | null;
};

/** (The program lets an order carry a time after which it cannot fill: `expiresAt`, unix seconds. The app's own orders fill at once or not at all, so by default they send none.) */
export type OpenOrder = {
  /** optional: unix seconds after which the order must not fill. Not sent unless set. */
  expiresAt?: number;
  asset: Asset;
  side: "long" | "short";
  /** size in the asset */
  size: number;
  /** the worst price the perp may fill at */
  limit: number;
  /** USDC to move from the wallet into the margin account first */
  deposit: number;
  /** protection bought in the same transaction */
  protect: { market: OutcomeMarket; contracts: number; limit: number } | null;
};

export type OutcomeOrder = {
  market: OutcomeMarket;
  pick: "yes" | "no";
  contracts: number;
  /** the worst price per contract, in the terms of the side being bought */
  limit: number;
  deposit: number;
  /** optional: unix seconds after which the order must not fill. Not sent unless set. */
  expiresAt?: number;
};

export type Receipt = { sig: string; text: string };

export interface TradeClient {
  readonly source: "mock" | "devnet";
  subscribe(onChange: () => void): () => void;
  account(): AccountState;
  /** test USDC into the wallet */
  faucet(): Promise<Receipt>;
  /** deposit, then the perp and (if asked) its protection: one signature */
  open(order: OpenOrder): Promise<Receipt>;
  /** close the perp and sell back the protection that covered it, where someone is bidding for it: one signature.
   *  Nothing is withdrawn; the receipt says what became of the protection (lib/client/closePlan.ts) */
  close(asset: Asset): Promise<Receipt>;
  /** buy YES or NO on an outcome market */
  buyOutcome(order: OutcomeOrder): Promise<Receipt>;
  /** move USDC from the wallet into the margin account (opening a position does this by itself for what the order needs) */
  deposit(amount: number): Promise<Receipt>;
  /** move free collateral back to the wallet */
  withdraw(amount: number): Promise<Receipt>;
  /** auto-renew for one outcome position: the most one renewal may cost; 0 switches it off */
  setAutoRoll(marketId: string, maxPremium: number): Promise<Receipt>;
}

export const EMPTY_ACCOUNT: AccountState = { wallet: 0, collateral: 0, perps: {}, legs: [], events: [] };

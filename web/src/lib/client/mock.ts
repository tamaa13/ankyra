"use client";
// MOCK CLIENT (disclosed in the README): the wallet and margin account, kept in this browser's localStorage.
//   - Requirements, equity and liquidation come from the shared engine (@ankyra/shared).
//   - Orders fill against the mock venue's books (the market maker's own quote function), level by level, and fail
//     whole if the book cannot fill them, as an immediate-or-cancel order with a margin check would on-chain.
//   - A tick loop does the keeper's work: settle outcome markets at expiry, renew protection, liquidate.
//   - "Signatures" are labelled mock. Funding is not simulated.
// The devnet client (./chain.ts) implements the same interface against the program.

import { closePlan, closedText } from "./closePlan";
import { seriesPeriodSeconds } from "@ankyra/shared";
import { ASSETS, LIQ_FEE, MAX_LEGS, TAKER_FEE, rollCeiling, type Asset } from "@/lib/engine/params";
import { PROTECT_SERIES, autoRenewable, rollWindow } from "@/lib/engine/quote";
import { clock, price as fmtPrice, size as fmtSize, usd, when } from "@/lib/format";
import { getPrices, subscribePrices } from "@/lib/prices/store";
import { mockVenue } from "@/lib/venue/mock";
import { getSigma, subscribeSigma } from "@/lib/venue/sigma";
import { take, type OutcomeMarket } from "@/lib/venue/sim";
import {
  EMPTY_ACCOUNT,
  FAUCET_AMOUNT,
  eventId,
  type TradeClient,
  type AccountEvent,
  type AccountState,
  type EventKind,
  type Leg,
  type OpenOrder,
  type OutcomeOrder,
  type Receipt,
  type Venue,
} from "./types";
import { bareLiquidation, protectionOf, summarize, skippedLine } from "./view";

const KEY = "ankyra-mock-v3";

let state: AccountState = EMPTY_ACCOUNT;
let loaded = false;
const subs = new Set<() => void>();
let stop: (() => void) | null = null;

function load() {
  if (loaded || typeof window === "undefined") return;
  loaded = true;
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) state = { ...EMPTY_ACCOUNT, ...(JSON.parse(raw) as AccountState) };
  } catch {}
}
function set(next: AccountState) {
  state = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {}
  subs.forEach((f) => f());
}

const mockSig = () => "mock:" + Array.from({ length: 4 }, eventId).join("");
const ev = (kind: EventKind, text: string, sig?: string): AccountEvent => ({
  id: eventId(),
  at: Date.now(),
  kind,
  text,
  sig,
});
const withEvents = (a: AccountState, events: AccountEvent[]): AccountState => ({
  ...a,
  events: [...[...events].reverse(), ...a.events].slice(0, 200),
});
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** the venue right now, as the mock sees it */
function venueNow(): Venue {
  const p = getPrices();
  return mockVenue({ SOL: p.SOL?.price ?? null, BTC: p.BTC?.price ?? null }, getSigma(), Math.floor(Date.now() / 1000));
}

const sideWord = (m: OutcomeMarket) => `${m.asset} is ${m.side} ${fmtPrice(m.asset, m.strike)}`;
const isProtect = (m: OutcomeMarket) => PROTECT_SERIES.includes(m.series);

/** add `dq` signed contracts of `m` to the legs for `cash` paid; YES and NO in one market net out at 1 USDC a pair */
function addLeg(legs: Leg[], m: OutcomeMarket, dq: number, cash: number): { legs: Leg[]; cash: number } {
  const i = legs.findIndex((l) => l.market.id === m.id);
  const old = i >= 0 ? legs[i] : null;
  const oldQty = old?.qty ?? 0;
  // contracts that meet the opposite side already held redeem as pairs
  const pairs = Math.sign(oldQty) === -Math.sign(dq) ? Math.min(Math.abs(oldQty), Math.abs(dq)) : 0;
  const qty = oldQty + dq;
  const next = legs.filter((_, k) => k !== i);
  if (qty !== 0)
    next.push({
      market: m,
      qty,
      cost: (old?.cost ?? 0) + cash - pairs,
      openedAt: old?.openedAt ?? Date.now(),
      roll: old?.roll ?? 0,
    });
  return { legs: next, cash: cash - pairs };
}

/** where the perp on `asset` would be liquidated with none of its legs: the line "protection saved it" is judged against */

// ── actions ─────────────────────────────────────────────────────────────────────────────────────────────────────────

async function faucet(): Promise<Receipt> {
  await wait(600);
  const sig = mockSig();
  set(
    withEvents({ ...state, wallet: state.wallet + FAUCET_AMOUNT }, [
      ev("faucet", `Received ${usd(FAUCET_AMOUNT)} test USDC from the faucet.`, sig),
    ]),
  );
  return { sig, text: `${usd(FAUCET_AMOUNT)} test USDC added to your wallet` };
}

async function open(o: OpenOrder): Promise<Receipt> {
  await wait(900);
  const v = venueNow();
  const px = v.price[o.asset];
  if (!px) throw new Error("No price yet. Try again in a moment.");
  if (o.deposit > state.wallet + 1e-6)
    throw new Error(
      `Your wallet has ${usd(state.wallet, true)}; this order moves ${usd(o.deposit, true)} into the margin account.`,
    );
  const dir = o.side === "long" ? 1 : -1;
  const held = state.perps[o.asset];
  if (held && Math.sign(held.size) !== dir)
    throw new Error(
      `You have a ${o.asset} ${held.size > 0 ? "long" : "short"} open. Close it before opening a ${o.side}.`,
    );

  // the perp: immediate-or-cancel up to the limit
  const book = v.perpBook(o.asset);
  const levels = (o.side === "long" ? book.asks : book.bids).filter((l) =>
    o.side === "long" ? l.price <= o.limit + 1e-9 : l.price >= o.limit - 1e-9,
  );
  const fill = take(levels, o.size);
  if (fill.filled < o.size - 1e-9)
    throw new Error(
      `The book can fill ${fmtSize(o.asset, fill.filled)} ${o.asset} at your limit right now. Lower the size.`,
    );
  const entry = fill.cost / fill.filled;
  const fee = TAKER_FEE * fill.cost;
  let collateral = state.collateral + o.deposit - fee;
  const size = (held?.size ?? 0) + dir * o.size;
  const perp = {
    asset: o.asset,
    size,
    entry: held ? (held.entry * held.size + entry * dir * o.size) / size : entry,
    openedAt: held?.openedAt ?? Date.now(),
    bareLiquidation: null as number | null,
  };

  // the protection, in the same transaction
  let legs = state.legs;
  let cost = 0;
  if (o.protect && o.protect.contracts > 0) {
    const asks = v.book(o.protect.market).asks.filter((l) => l.price <= o.protect!.limit + 1e-9);
    const pf = take(asks, o.protect.contracts);
    if (pf.filled < o.protect.contracts - 1e-9)
      throw new Error(
        `The book has ${pf.filled} of the ${o.protect.contracts} protection contracts at your limit. Lower the size or pick another strike.`,
      );
    if (!legs.some((l) => l.market.id === o.protect!.market.id) && legs.length >= MAX_LEGS)
      throw new Error(`An account holds at most ${MAX_LEGS} outcome positions. Wait for one to settle.`);
    const id = o.protect.market.id;
    const isNew = !legs.some((l) => l.market.id === id);
    const r = addLeg(legs, o.protect.market, o.protect.contracts, pf.cost);
    // protection renews by itself from the start: a leg that is new to the account is opted in by the same transaction,
    // with a ceiling on what one renewal may cost. A leg already held keeps whatever it is set to. Only daily and weekly
    // protection renews, as on devnet.
    legs =
      isNew && autoRenewable(o.protect.market.series)
        ? r.legs.map((l) => (l.market.id === id ? { ...l, roll: rollCeiling(r.cash) } : l))
        : r.legs;
    cost = r.cash;
    collateral -= cost;
  }

  // one margin check at the end, as the program does
  let next: AccountState = {
    ...state,
    wallet: state.wallet - o.deposit,
    collateral,
    perps: { ...state.perps, [o.asset]: perp },
    legs,
  };
  const s = summarize(next, v);
  if (s.free < -1e-6)
    throw new Error(
      `Not enough margin: this order is ${usd(-s.free + 0.01, true)} short. Lower the size or the leverage.`,
    );
  perp.bareLiquidation = bareLiquidation(next, v, o.asset);
  next = { ...next, perps: { ...next.perps, [o.asset]: perp } };

  const sig = mockSig();
  const what = `${o.side === "long" ? "Long" : "Short"} ${fmtSize(o.asset, o.size)} ${o.asset} at ${fmtPrice(o.asset, entry)}`;
  const events = [
    ev("open", o.protect ? `${what}, opened with protection in one transaction.` : `${what} opened.`, sig),
  ];
  if (o.protect && o.protect.contracts > 0)
    events.push(
      ev(
        "protect",
        `Protection on: ${o.protect.contracts} contracts that pay ${usd(o.protect.contracts)} if ${sideWord(o.protect.market)} at ${when(o.protect.market.expiry * 1000)}. Cost ${usd(cost, true)}.`,
        sig,
      ),
    );
  set(withEvents(next, events));
  return { sig, text: o.protect ? "Position and protection opened" : "Position opened" };
}

async function close(asset: Asset): Promise<Receipt> {
  await wait(800);
  const v = venueNow();
  const p = state.perps[asset];
  const px = v.price[asset];
  if (!p || !px) throw new Error("Nothing to close.");
  const long = p.size > 0;
  const plan = closePlan(state, v, asset);
  const book = v.perpBook(asset);
  const levels = long ? book.bids : book.asks;
  const qty = Math.abs(p.size);
  const fill = take(levels, qty);
  // (beyond the book's depth the mock fills the rest at the last level, so a close always completes)
  const exit = (fill.cost + (qty - fill.filled) * (fill.worst ?? px)) / qty;
  const pnl = p.size * (exit - p.entry);
  const fee = TAKER_FEE * exit * qty;
  // sell the protection that covered it, at the book's bids; what the book will not take stays until it settles
  const covering = protectionOf(state, asset);
  let legs = state.legs;
  let sold = 0;
  let kept = 0;
  for (const l of covering) {
    const f = take(v.book(l.market).bids, l.qty);
    if (f.filled > 0) {
      const r = addLeg(legs, l.market, -f.filled, -f.cost);
      legs = r.legs;
      sold += f.cost;
    }
    if (f.filled < l.qty) kept += 1;
  }
  // (as on devnet: nothing is left to protect, so what is kept stops renewing)
  legs = legs.map((l) =>
    covering.some((c) => c.market.id === l.market.id) ? { ...l, roll: undefined, skipped: undefined } : l,
  );
  const perps = { ...state.perps };
  delete perps[asset];
  // (as on devnet: nothing is withdrawn by the close; the cash stays in the account)
  const next: AccountState = { ...state, collateral: state.collateral + pnl - fee + sold, perps, legs };
  const sig = mockSig();
  const events = [
    ev(
      "close",
      `${asset} ${long ? "long" : "short"} closed at ${fmtPrice(asset, exit)}. Result ${usd(pnl - fee, true)} after fees.`,
      sig,
    ),
  ];
  if (covering.length)
    events.push(
      ev(
        "close",
        kept
          ? `Its protection had no buyer on the book. It stays until it ends and will not renew.`
          : `Its protection was sold for ${usd(sold, true)}.`,
        sig,
      ),
    );
  set(withEvents(next, events));
  return { sig, text: plan ? closedText(plan, next.legs) : `${asset} ${long ? "long" : "short"} closed.` };
}

async function buyOutcome(o: OutcomeOrder): Promise<Receipt> {
  await wait(700);
  const v = venueNow();
  if (o.deposit > state.wallet + 1e-6)
    throw new Error(`Your wallet has ${usd(state.wallet, true)}; this order needs ${usd(o.deposit, true)}.`);
  const book = v.book(o.market);
  // buying NO at q is selling YES at 1 − q: it fills against the YES bids
  const levels =
    o.pick === "yes"
      ? book.asks.filter((l) => l.price <= o.limit + 1e-9)
      : book.bids.filter((l) => 1 - l.price <= o.limit + 1e-9).map((l) => ({ price: 1 - l.price, size: l.size }));
  const f = take(levels, o.contracts);
  if (f.filled < o.contracts - 1e-9)
    throw new Error(`The book has ${f.filled} of the ${o.contracts} contracts at your limit. Lower the amount.`);
  if (!state.legs.some((l) => l.market.id === o.market.id) && state.legs.length >= MAX_LEGS)
    throw new Error(`An account holds at most ${MAX_LEGS} outcome positions. Wait for one to settle.`);
  const r = addLeg(state.legs, o.market, o.pick === "yes" ? o.contracts : -o.contracts, f.cost);
  const next: AccountState = {
    ...state,
    wallet: state.wallet - o.deposit,
    collateral: state.collateral + o.deposit - r.cash,
    legs: r.legs,
  };
  // (as the program: the price is paid in cash, and contracts already held do not count as cash)
  if (next.collateral < -1e-6)
    throw new Error(
      "The margin account's cash does not cover this order (contracts it holds do not count as cash). Deposit from your wallet in Portfolio, then try again.",
    );
  if (summarize(next, v).free < -1e-6) throw new Error("Not enough margin for this order.");
  const sig = mockSig();
  set(
    withEvents(next, [
      ev(
        "predict",
        `Bought ${o.contracts} ${o.pick === "yes" ? "Yes" : "No"} on ${o.market.asset} above ${fmtPrice(o.market.asset, o.market.strike)} at ${clock(o.market.expiry * 1000)} for ${usd(f.cost, true)}.`,
        sig,
      ),
    ]),
  );
  return { sig, text: "Order filled" };
}

async function deposit(amount: number): Promise<Receipt> {
  await wait(600);
  const d = Math.floor(Math.min(amount, state.wallet) * 100) / 100;
  if (!(d > 0)) throw new Error("Your wallet holds no test USDC. Use the faucet first.");
  const sig = mockSig();
  set(
    withEvents({ ...state, wallet: state.wallet - d, collateral: state.collateral + d }, [
      ev("deposit", `${usd(d, true)} moved into your margin account.`, sig),
    ]),
  );
  return { sig, text: `${usd(d, true)} in your margin account` };
}

async function withdraw(amount: number): Promise<Receipt> {
  await wait(600);
  const max = summarize(state, venueNow()).withdrawable;
  const w = Math.min(amount, max);
  if (!(w > 0)) throw new Error("Nothing is free to withdraw right now.");
  const sig = mockSig();
  set(
    withEvents({ ...state, collateral: state.collateral - w, wallet: state.wallet + w }, [
      ev("withdraw", `${usd(w, true)} returned to your wallet.`, sig),
    ]),
  );
  return { sig, text: `${usd(w, true)} back in your wallet` };
}

async function setAutoRoll(marketId: string, maxPremium: number): Promise<Receipt> {
  await wait(300);
  if (!state.legs.some((l) => l.market.id === marketId)) throw new Error("That position is not held any more.");
  set({
    ...state,
    legs: state.legs.map((l) => (l.market.id === marketId ? { ...l, roll: Math.max(0, maxPremium) } : l)),
  });
  return { sig: mockSig(), text: maxPremium > 0 ? "Protection will renew by itself" : "Protection will not renew" };
}

// ── the keeper's work, on every price tick ──────────────────────────────────────────────────────────────────────────

function tick() {
  if (!loaded) return;
  const v = venueNow();
  let a = state;
  const events: AccountEvent[] = [];

  // 1. settle outcome markets that have expired, at the first price seen at or after their time
  for (const l of a.legs.filter((x) => x.market.expiry <= v.now)) {
    const px = v.price[l.market.asset];
    if (!px) continue;
    // "above K" pays if the price is above K, "below K" if it is below; at exactly K neither does
    const yes = l.market.side === "above" ? px > l.market.strike : px < l.market.strike;
    const pay = l.qty > 0 ? (yes ? l.qty : 0) : yes ? 0 : -l.qty;
    a = { ...a, collateral: a.collateral + pay, legs: a.legs.filter((x) => x !== l) };
    const at = clock(l.market.expiry * 1000);
    if (isProtect(l.market) && l.qty > 0)
      events.push(
        pay > 0
          ? ev(
              "paid",
              `Protection paid ${usd(pay)} at ${at}: ${l.market.asset} settled ${l.market.side} ${fmtPrice(l.market.asset, l.market.strike)}.`,
              mockSig(),
            )
          : ev(
              "expired",
              `Protection ended at ${at} unused: ${l.market.asset} did not settle ${l.market.side} ${fmtPrice(l.market.asset, l.market.strike)}.`,
            ),
      );
    else {
      const q = `${l.market.asset} ${l.market.side} ${fmtPrice(l.market.asset, l.market.strike)} at ${at}`;
      events.push(
        pay > 0
          ? ev("won", `${q}: you were right. Paid ${usd(pay)}.`, mockSig())
          : ev("lost", `${q}: it settled the other way. Nothing paid.`),
      );
    }
  }

  // 2. renew protection that is about to end, leg by leg where the owner asked for it, while the perp it covers is open
  {
    for (const asset of ASSETS) {
      for (const l of protectionOf(a, asset)) {
        const cap = l.roll ?? 0;
        if (!(cap > 0) || l.market.expiry - v.now > rollWindow(l.market.series)) continue;
        // the same strike at the next expiry of the same series: the keeper lists exactly that market for the renewal
        // (a renewal keeps the strike), whether or not the current ladder still has that rung
        const expiry = l.market.expiry + seriesPeriodSeconds(l.market.series);
        const next: OutcomeMarket = {
          ...l.market,
          expiry,
          id: `${l.market.asset}:${l.market.side}:${l.market.strike}:${expiry}`,
        };
        if (!next || a.legs.some((x) => x.market.id === next.id)) continue;
        const buy = take(v.book(next).asks, l.qty);
        const sell = take(v.book(l.market).bids, l.qty);
        const premium = buy.cost - sell.cost;
        // not renewed, and why (the program's RollSkipped reasons): one line in the history per leg and reason, and the
        // leg carries the latest for its row. The keeper tries again on the next tick, until five minutes before the end.
        const skip = (reason: 1 | 2 | 3) => {
          if (v.now > l.market.expiry - 300) return;
          const sk = { reason, est: premium, cap, at: v.now * 1000 };
          if (l.skipped?.reason !== reason)
            events.push(
              ev(
                "skipped",
                skippedLine(sk, l.market.expiry, v.now, (x) => usd(x, true), clock),
              ),
            );
          a = { ...a, legs: a.legs.map((x) => (x.market.id === l.market.id ? { ...x, skipped: sk } : x)) };
        };
        if (buy.filled < l.qty) {
          skip(2);
          continue;
        }
        // the ceiling is on the net cost of the renewal: what the new one costs less what the old one sells for
        if (premium > cap + 1e-9) {
          skip(1);
          continue;
        }
        let legs = a.legs;
        if (sell.filled > 0) legs = addLeg(legs, l.market, -sell.filled, -sell.cost).legs;
        // (the opt-in moves to the new leg, as on chain)
        legs = addLeg(legs, next, l.qty, buy.cost).legs.map((x) => (x.market.id === next.id ? { ...x, roll: cap } : x));
        const rolled = { ...a, collateral: a.collateral + sell.cost - buy.cost, legs };
        if (rolled.legs.length > MAX_LEGS || summarize(rolled, v).free < -1e-6) {
          skip(3);
          continue;
        }
        a = rolled;
        events.push(
          ev(
            "rolled",
            `Protection renewed until ${clock(next.expiry * 1000)} at ${fmtPrice(asset, next.strike)}. Cost ${usd(buy.cost - sell.cost, true)}.`,
            mockSig(),
          ),
        );
      }
    }
  }

  // 3. liquidation: equity (legs at their model value) under maintenance margin. Only perps are taken; legs stay.
  const s = summarize(a, v);
  if (Object.keys(a.perps).length && s.maintenanceEquity < s.maintenance) {
    let collateral = a.collateral;
    const perps = { ...a.perps };
    for (const asset of ASSETS) {
      const p = perps[asset];
      const px = v.price[asset];
      if (!p || !px) continue;
      collateral += p.size * (px - p.entry) - LIQ_FEE * Math.abs(p.size) * px;
      delete perps[asset];
      events.push(
        ev("liquidated", `${asset} ${p.size > 0 ? "long" : "short"} liquidated at ${fmtPrice(asset, px)}.`, mockSig()),
      );
    }
    // (a shortfall is the insurance fund's on-chain)
    a = { ...a, collateral: Math.max(0, collateral), perps };
  } else {
    // 4. did protection just keep a position open past the price where it would have been liquidated bare
    for (const asset of ASSETS) {
      const p = a.perps[asset];
      const px = v.price[asset];
      if (!p || !px || p.savedAt || p.bareLiquidation === null || !protectionOf(a, asset).length) continue;
      if (p.size > 0 ? px <= p.bareLiquidation : px >= p.bareLiquidation) {
        a = { ...a, perps: { ...a.perps, [asset]: { ...p, savedAt: Date.now() } } };
        events.push(
          ev(
            "saved",
            `Protection saved your ${asset} ${p.size > 0 ? "long" : "short"} at ${clock(Date.now())}. Without it, the position was liquidated at ${fmtPrice(asset, p.bareLiquidation)}.`,
          ),
        );
      }
    }
  }
  if (a !== state) set(withEvents(a, events));
}

function subscribe(f: () => void) {
  load();
  subs.add(f);
  if (!stop) {
    const offPrices = subscribePrices(tick);
    const offSigma = subscribeSigma(() => {});
    const timer = setInterval(tick, 5000);
    stop = () => {
      offPrices();
      offSigma();
      clearInterval(timer);
    };
  }
  return () => {
    subs.delete(f);
    if (!subs.size && stop) {
      stop();
      stop = null;
    }
  };
}

export const mockClient: TradeClient = {
  source: "mock",
  subscribe,
  account: () => (load(), state),
  faucet,
  open,
  close,
  buyOutcome,
  deposit,
  withdraw,
  setAutoRoll,
};

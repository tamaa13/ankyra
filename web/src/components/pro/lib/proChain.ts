// Pro mode on devnet: what the Simple client does not carry. The account's resting orders with their ids (to cancel
// one), the perp market's recent fills and funding (from its transactions' events), and the writes Pro adds: resting
// limit and post-only orders, orders with an expiry, cancel one or all, reduce-only, and a protected order with a
// chosen auto-renew cap. It reads and sends through the Simple client (lib/client/chain: its connection, the venue's
// terms and the relay it has read, its sender), so nothing here signs except the user's signer, and every write goes
// through the same relay with the relay as fee payer.

import { BN } from "@anchor-lang/core";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { programEvents } from "@/lib/chain/events";
import {
  configPda,
  key,
  num,
  ORDER_SIDE,
  ORDER_TYPE,
  OUTCOME_MAX_TICKS,
  OUTCOME_TICK,
  userPda,
} from "@/lib/chain/program";
import { chainMarket, liveMarket, owed, type AssetRisk, type ChainMarket, type ChainOrder } from "@/lib/chain/read";
import {
  deposit as depositIx,
  initUser,
  makersFor,
  marginFor,
  placeOrder,
  placeProtected,
  placeProtectedWithExpiry,
  setAutoRoll,
  type Ctx,
  type OrderArgs,
} from "@/lib/chain/tx";
import type { OutcomeMarket } from "@/lib/venue/sim";
import { ASSETS, type Asset } from "@/lib/engine/params";
import { getSigner } from "@/lib/session";
import type { ProSide } from "./math";
import { EMPTY_PRO, type MyOrder, type ProState } from "./proState";
import { pageUse, touch, watchUse, type PageUse } from "@/lib/client/pageUse";
import { chainClient, chainRead, conn, prog, readFresh, signAndSend, signerCtx } from "@/lib/client/chain";
import { PROTECTION_REFUSALS, guardRoll } from "@/lib/client/protectFill";

// ── state ───────────────────────────────────────────────────────────────────────────────────────────────────────────

let state: ProState = EMPTY_PRO;
const subs = new Set<() => void>();
const set = (patch: Partial<ProState>) => {
  state = { ...state, ...patch };
  subs.forEach((f) => f());
};

/** the markets read on the last poll (raw, with every order), by address */
let markets = new Map<string, ChainMarket>();
/** the signed-in account's legs' markets and perps, from the last poll */
/** (`rolls`: each held leg's auto-renew ceiling in USDC, by market, for the guard a protected order ends with) */
let mine: {
  legMarkets: PublicKey[];
  perps: Asset[];
  legAssets: Asset[];
  exists: boolean;
  positions: Partial<Record<Asset, number>>;
  renewing: { market: PublicKey; asset: Asset }[];
  rolls: Record<string, number>;
} = { legMarkets: [], perps: [], legAssets: [], exists: false, positions: {}, renewing: [], rolls: {} };

/** the perp markets' units, from the venue's terms */
const unitsOf = (risk: Record<Asset, AssetRisk>): ProState["units"] =>
  Object.fromEntries(
    ASSETS.map((a) => [
      a,
      { tick: risk[a].tick, lotsPerUnit: risk[a].lotsPerUnit, perpMarket: risk[a].perpMarket.toBase58() },
    ]),
  );

/** the account's orders on the perps and on the markets of its legs (an outcome order holds a leg slot) */
async function pollOrders() {
  const { risk } = chainRead();
  if (!risk) return;
  const signer = getSigner();
  const owner = signer?.address ?? null;
  // Signed out there are no orders of one's own to read, and the market's funding is the venue's (perpStats): Pro
  // reads nothing of its own then (to keep within the RPC plan).
  if (!owner) {
    if (!state.ready || state.owner !== null || state.orders.length)
      set({ ready: true, owner: null, orders: [], owedNow: {}, error: null });
    return;
  }
  const p = prog();
  const user = owner ? userPda(new PublicKey(owner)) : null;
  const keys: PublicKey[] = [risk.SOL.perpMarket, risk.BTC.perpMarket];
  if (user) keys.push(user);
  const infos = await conn().getMultipleAccountsInfo(keys);
  const next = new Map(markets);
  const put = (k: PublicKey, data: Buffer | Uint8Array) =>
    next.set(k.toBase58(), chainMarket(k, p.coder.accounts.decode("market", data as Buffer)));
  if (infos[0]) put(keys[0], infos[0].data);
  if (infos[1]) put(keys[1], infos[1].data);
  const raw: { key: PublicKey; data: Buffer }[] = [];
  if (infos[0]) raw.push({ key: keys[0], data: infos[0].data as Buffer });
  if (infos[1]) raw.push({ key: keys[1], data: infos[1].data as Buffer });
  mine = { legMarkets: [], perps: [], legAssets: [], exists: false, positions: {}, renewing: [], rolls: {} };
  const owedNow: ProState["owedNow"] = {};
  const lastFunding: ProState["lastFunding"] = {};
  for (const [i, a] of ASSETS.entries()) {
    if (!infos[i]) continue;
    const perpMk = p.coder.accounts.decode("market", infos[i]!.data);
    lastFunding[a] = { ratePpm: num(perpMk.lastFundingRatePpm), at: num(perpMk.lastFundingTs) };
  }
  if (user && infos[2]) {
    const u = p.coder.accounts.decode("userAccount", infos[2].data);
    mine.exists = true;
    u.perps.forEach((pp: { baseLots: unknown; fundingSnapshot: unknown }, i: number) => {
      const lots = num(pp.baseLots);
      if (lots === 0) return;
      mine.perps.push(ASSETS[i]);
      mine.positions[ASSETS[i]] = lots;
      const perpMk = next.get(keys[i].toBase58());
      if (perpMk)
        owedNow[ASSETS[i]] = owed(
          lots,
          num(pp.fundingSnapshot),
          num(u.lossSnapLong[i]),
          num(u.lossSnapShort[i]),
          perpMk,
        );
    });
    for (const l of u.legs) {
      const k = l.market.toBase58();
      if (k === "11111111111111111111111111111111") continue;
      mine.legMarkets.push(l.market);
      mine.legAssets.push(ASSETS[num(l.asset)]);
      if (num(l.qty) !== 0 && num(l.rollMaxPremiumE6) > 0)
        mine.renewing.push({ market: l.market, asset: ASSETS[num(l.asset)] });
      if (num(l.qty) !== 0) mine.rolls[k] = num(l.rollMaxPremiumE6) / 1e6;
    }
    if (mine.legMarkets.length) {
      const legInfos = await conn().getMultipleAccountsInfo(mine.legMarkets);
      legInfos.forEach((info, i) => {
        if (!info) return;
        put(mine.legMarkets[i], info.data);
        raw.push({ key: mine.legMarkets[i], data: info.data as Buffer });
      });
    }
  }
  markets = next;
  const orders: MyOrder[] = [];
  if (user) {
    const me = user.toBase58();
    for (const { key: address, data } of raw) {
      const m = p.coder.accounts.decode("market", data);
      const cm = next.get(address.toBase58())!;
      const tick = num(m.tickE6) / 1e6;
      const lpu = num(m.lotsPerUnit);
      const take = (side: "bid" | "ask", list: typeof m.bids, count: unknown) => {
        for (const o of list.slice(0, num(count))) {
          if (o.user.toBase58() !== me) continue;
          orders.push({
            market: address.toBase58(),
            kind: cm.kind,
            asset: cm.asset,
            outcome: cm.outcome,
            side,
            price: num(o.priceTicks) * tick,
            size: num(o.qtyLots) / lpu,
            orderId: num(o.orderId),
            clientOrderId: o.clientOrderId.toString(),
            expiresAt: num(o.expiresAt),
          });
        }
      };
      take("bid", m.bids, m.bidCount);
      take("ask", m.asks, m.askCount);
    }
  }
  set({ ready: true, owner, orders, owedNow, lastFunding, error: null });
}

// ── events from the perp markets' transactions: fills and funding ───────────────────────────────────────────────────
const seen = new Set<string>();
/** the asset the page shows: only its perp's transactions are read for fills and funding (every read counts against
 *  the RPC plan the app, the keeper and the market maker share) */
let focus: Asset = "SOL";
export function focusAsset(a: Asset) {
  if (focus === a) return;
  focus = a;
  // (switching the market is using the page: its fills are read now)
  void runEvents();
}
async function pollEvents() {
  const { risk } = chainRead();
  if (!risk) return;
  for (const a of [focus]) {
    const perp = risk[a].perpMarket;
    // the first read goes deeper (most of a perp's transactions are quote updates with no fill); newest first, at
    // most 30 transactions read per pass
    const sigs = await conn().getSignaturesForAddress(perp, { limit: state.scanned[a] ? 20 : 50 });
    const fresh = sigs.filter((s) => !s.err && !seen.has(s.signature)).slice(0, 8);
    if (!fresh.length) {
      if (!state.scanned[a]) set({ scanned: { ...state.scanned, [a]: sigs.length } });
      continue;
    }
    const fills = [...state.fills[a]];
    const funding = [...state.funding[a]];
    for (const s of fresh) {
      seen.add(s.signature);
      const tx = await conn().getTransaction(s.signature, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      });
      const at = s.blockTime ?? Math.floor(Date.now() / 1000);
      for (const ev of programEvents(tx?.meta?.logMessages)) {
        if (ev.name === "fill" && key(ev.get("market")) === perp.toBase58()) {
          fills.push({
            priceTicks: num(ev.get("priceTicks")),
            qtyLots: num(ev.get("qtyLots")),
            takerSide: num(ev.get("takerSide")),
            at,
            sig: s.signature,
            maker: key(ev.get("maker")),
            taker: key(ev.get("taker")),
          });
        }
        if (ev.name === "fundingupdated")
          funding.push({
            at: num(ev.get("ts")),
            ratePpm: num(ev.get("ratePpm")),
            mid: num(ev.get("midE6")) / 1e6,
            oracle: num(ev.get("oracleE6")) / 1e6,
            sig: s.signature,
          });
      }
    }
    fills.sort((x, y) => y.at - x.at);
    funding.sort((x, y) => y.at - x.at);
    set({
      fills: { ...state.fills, [a]: fills.slice(0, 60) },
      funding: { ...state.funding, [a]: funding.slice(0, 48) },
      scanned: { ...state.scanned, [a]: state.scanned[a] + fresh.length },
    });
  }
}

// ── the account's orders, from what the client already reads (no read of Pro's own) ──────────────────────────────────
// Every market the client reads carries its resting orders with their makers (lib/chain/read ChainOrder, with the
// program's order id and the owner's client id): the owner's orders are the ones whose maker is its account. Taken
// again each time the client has read (it paces itself by the page's use). Pro reads the account itself only when it
// builds a transaction (pollOrders, fresh), and once after sending.
function deriveOrders() {
  const r = chainRead();
  if (!r.risk) return;
  const owner = getSigner()?.address ?? r.owner ?? null;
  const units = state.units.SOL ? state.units : unitsOf(r.risk);
  if (!owner) {
    if (!state.ready || state.owner !== null || state.orders.length || units !== state.units)
      set({ ready: true, owner: null, orders: [], owedNow: {}, units, error: null });
    return;
  }
  const me = userPda(new PublicKey(owner));
  const orders: MyOrder[] = [];
  for (const [address, m] of r.markets) {
    for (const [side, list] of [
      ["bid", m.bids],
      ["ask", m.asks],
    ] as const) {
      for (const o of list) {
        if (!o.maker.equals(me)) continue;
        orders.push({
          market: address,
          kind: m.kind,
          asset: m.asset,
          outcome: m.outcome,
          side,
          price: o.price,
          size: o.size,
          orderId: o.orderId,
          clientOrderId: o.clientOrderId,
          expiresAt: o.expiresAt,
        });
      }
    }
  }
  set({ ready: true, owner, orders, owedNow: r.user?.owed ?? state.owedNow, units, error: null });
}

// ── pace (lib/client/pageUse: every read costs the RPC plan the app, the keeper and the market maker share) ─────────
//   the account's orders   none of Pro's own: from the client's reads (deriveOrders)
//   fills and funding      only while the page is used, a minute apart (one read on return, and on a market switch)
const EVENTS_MS = 60_000;
let eventsTimer: ReturnType<typeof setTimeout> | null = null;
let lastEvents = 0;
let unwatch: (() => void) | null = null;
// (two locks: the first fill scan reads up to 8 transactions, and must never hold back the account's own refresh)
let ordersBusy = false;
let eventsBusy = false;
async function runOrders() {
  if (ordersBusy) return;
  ordersBusy = true;
  try {
    await pollOrders();
  } catch (e) {
    set({ error: e instanceof Error ? e.message : "The chain could not be read." });
  } finally {
    ordersBusy = false;
  }
}
async function runEvents() {
  // (until the client has read the venue's terms there is nothing to read here: the scheduler looks again in a second)
  if (eventsBusy || pageUse() === "hidden" || !chainRead().risk) return;
  eventsBusy = true;
  try {
    lastEvents = Date.now();
    await pollEvents();
  } catch (e) {
    set({ error: e instanceof Error ? e.message : "The chain could not be read." });
  } finally {
    eventsBusy = false;
  }
}
function scheduleEvents() {
  if (eventsTimer) clearTimeout(eventsTimer);
  eventsTimer = null;
  // (going quiet is not announced: the next turn simply does not come, and watchUse wakes it when the page is used)
  if (pageUse() !== "active" || !subs.size) return;
  // (and asked again when the timer fires: a page that went quiet in the meantime is not read)
  eventsTimer = setTimeout(
    () => {
      eventsTimer = null;
      if (pageUse() === "active") void runEvents().then(scheduleEvents);
    },
    Math.max(1_000, lastEvents + EVENTS_MS - Date.now()),
  );
}
function onUse(now: PageUse, was: PageUse) {
  if (now === "hidden") {
    if (eventsTimer) clearTimeout(eventsTimer);
    eventsTimer = null;
    return;
  }
  if (was === "hidden") {
    // back from the background: one refresh, then the usual pace (the orders come with the client's own refresh)
    void runEvents().then(scheduleEvents);
    return;
  }
  scheduleEvents();
}
let unclient: (() => void) | null = null;

export function subscribePro(f: () => void): () => void {
  subs.add(f);
  if (!unwatch) {
    unwatch = watchUse(onUse);
    unclient = chainClient.subscribe(deriveOrders);
    deriveOrders();
    void runEvents().then(scheduleEvents);
  }
  return () => {
    subs.delete(f);
    if (!subs.size) {
      if (eventsTimer) clearTimeout(eventsTimer);
      eventsTimer = null;
      unwatch?.();
      unwatch = null;
      unclient?.();
      unclient = null;
    }
  };
}
export const proState = () => state;

// ── writes ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** what a refusal means for a resting order, where it differs from an immediate one */
const RESTING: Record<string, string> = {
  BadPrice: "The price is outside the program's band around the oracle (SOL 5%, BTC 2.5%). Nothing changed.",
  InsufficientCollateral:
    "The margin account's cash does not cover this order. A resting order is backed by cash only, not by protection or open profit.",
};

/** what an order did, read from its own transaction's events: lots it filled and lots it left resting, for this account, and the USD value of what filled */
/** (`protection`: a protected order's contracts and the dollars actually paid for them, read from its transaction) */
export type Outcome = {
  sig: string;
  filledLots: number;
  restedLots: number;
  value: number;
  protection?: { contracts: number; paid: number } | null;
};
async function outcomeOf(
  sig: string,
  market: PublicKey,
  user: PublicKey,
  tickUsd: number,
  lotsPerUnit: number,
): Promise<Outcome> {
  const out: Outcome = { sig, filledLots: 0, restedLots: 0, value: 0 };
  const tx = await conn().getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  for (const ev of programEvents(tx?.meta?.logMessages)) {
    const m = ev.get("market");
    if (!m || key(m) !== market.toBase58()) continue;
    if (ev.name === "fill" && key(ev.get("taker")) === user.toBase58()) {
      out.filledLots += num(ev.get("qtyLots"));
      out.value += (num(ev.get("qtyLots")) / lotsPerUnit) * num(ev.get("priceTicks")) * tickUsd;
    }
    if (ev.name === "orderplaced" && key(ev.get("user")) === user.toBase58()) out.restedLots += num(ev.get("qtyLots"));
  }
  return out;
}

async function send(
  label: string,
  build: (c: Ctx) => Promise<TransactionInstruction[]>,
  explain: Record<string, string> = {},
): Promise<string> {
  // (a transaction went out: the page is in use, and the account's orders are read again)
  return signAndSend(signerCtx().c, build, label, explain, () => {
    touch();
    void runOrders();
  });
}

const rid = () => new BN(Math.floor(Math.random() * 2 ** 31));
/** a market read fresh at send time (its book decides which makers the order must pass), live orders only */
async function marketFresh(k: string): Promise<ChainMarket | undefined> {
  const address = new PublicKey(k);
  // (read at send time, fresh: see readFresh in placeLimit and placeMarket)
  const info = await conn().getAccountInfo(address, "confirmed");
  if (!info) return undefined;
  const m = chainMarket(address, prog().coder.accounts.decode("market", info.data));
  markets.set(k, m);
  return liveMarket(m, Math.floor(Date.now() / 1000));
}

function perpArgs(
  m: ChainMarket,
  side: ProSide,
  size: number,
  price: number,
  orderType: number,
  reduceOnly: boolean,
): { args: OrderArgs; makers: PublicKey[] } {
  const buy = side === "long";
  const lots = Math.floor(size * m.lotsPerUnit + 1e-9);
  const ticks = buy ? Math.floor(price / m.tick + 1e-9) : Math.ceil(price / m.tick - 1e-9);
  // an immediate order's limit is the worst price it may take: buys round up, sells down
  const t =
    orderType === ORDER_TYPE.ioc ? (buy ? Math.ceil(price / m.tick - 1e-9) : Math.floor(price / m.tick + 1e-9)) : ticks;
  const crosses = (x: number) => (buy ? x <= t : x >= t);
  const makers = orderType === ORDER_TYPE.postOnly ? [] : makersFor(buy ? m.asks : m.bids, lots, crosses);
  return {
    args: {
      side: buy ? ORDER_SIDE.bid : ORDER_SIDE.ask,
      priceTicks: new BN(t),
      qtyLots: new BN(lots),
      orderType,
      clientOrderId: rid(),
      reduceOnly,
    },
    makers,
  };
}

function outcomeArgs(m: ChainMarket, contracts: number, limit: number): { args: OrderArgs; makers: PublicKey[] } {
  const lots = Math.round(contracts);
  const t = Math.min(OUTCOME_MAX_TICKS, Math.max(1, Math.ceil(limit / OUTCOME_TICK - 1e-9)));
  return {
    args: {
      side: ORDER_SIDE.bid,
      priceTicks: new BN(t),
      qtyLots: new BN(lots),
      orderType: ORDER_TYPE.ioc,
      clientOrderId: rid(),
      reduceOnly: false,
    },
    makers: makersFor(m.asks, lots, (x: number) => x <= t),
  };
}

const withExpiry = (
  c: Ctx,
  market: PublicKey,
  orders: OrderArgs[],
  expiresAt: number,
  margin: ReturnType<typeof marginFor>,
) =>
  c.program.methods
    .placeOrdersWithExpiry(orders, new BN(expiresAt))
    .accountsPartial({ owner: c.owner, config: configPda(), user: userPda(c.owner), market })
    .remainingAccounts(margin)
    .instruction();

export type LimitOrder = {
  asset: Asset;
  side: ProSide;
  size: number;
  price: number;
  postOnly: boolean;
  expiresAt?: number;
  deposit: number;
};

/** a resting limit (or post-only) perp order; with expiresAt it is sent as place_orders_with_expiry */
export async function placeLimit(o: LimitOrder): Promise<Outcome> {
  const { risk } = signerCtx();
  // the account and the market as they are now, for the transaction being built (does the account exist yet; which
  // markets its margin check reads; which makers the order must pass)
  readFresh();
  await pollOrders();
  const m = await marketFresh(risk[o.asset].perpMarket.toBase58());
  if (!m) throw new Error("The perp market could not be read. Try again.");
  const { args, makers } = perpArgs(
    m,
    o.side,
    o.size,
    o.price,
    o.postOnly ? ORDER_TYPE.postOnly : ORDER_TYPE.limit,
    false,
  );
  if (args.qtyLots.isZero()) throw new Error("The size is below one lot.");
  const sig = await send(
    "The order",
    async (c) => {
      const ixs: TransactionInstruction[] = [];
      if (!mine.exists) ixs.push(await initUser(c));
      if (o.deposit > 0) ixs.push(await depositIx(c, o.deposit));
      const margin = marginFor(risk, mine, [m.address], [o.asset], makers);
      ixs.push(
        o.expiresAt
          ? await withExpiry(c, m.address, [args], o.expiresAt, margin)
          : await placeOrder(c, m.address, args, margin),
      );
      return ixs;
    },
    RESTING,
  );
  return outcomeOf(sig, m.address, userPda(new PublicKey(getSigner()!.address)), m.tick, m.lotsPerUnit);
}

export type MarketOrder = {
  asset: Asset;
  side: ProSide;
  size: number;
  /** the worst price the perp may fill at */
  limit: number;
  reduceOnly: boolean;
  deposit: number;
  protect: { market: OutcomeMarket; contracts: number; limit: number } | null;
  /** the auto-renew ceiling to set on the protection bought, in USDC (null: no instruction; the ticket decides, by
   *  lib/client/rollPlan unless the reader typed a ceiling) */
  autoRoll: number | null;
  expiresAt?: number;
};

/**
 * An immediate perp order. With protection: place_protected (one instruction, one margin check), as the Simple ticket
 * sends; with an expiry, place_protected_with_expiry. Either way the program fills the protection in full or refuses
 * the whole order (fill-or-kill, ProtectionNotFilled), and the order ends with the guard of lib/client/protectFill.ts.
 */
export async function placeMarket(o: MarketOrder): Promise<Outcome> {
  const { risk } = signerCtx();
  readFresh(); // (the account and the markets as they are now, for the transaction being built)
  await pollOrders();
  const perp = await marketFresh(risk[o.asset].perpMarket.toBase58());
  if (!perp) throw new Error("The perp market could not be read. Try again.");
  const po = perpArgs(perp, o.side, o.size, o.limit, ORDER_TYPE.ioc, o.reduceOnly);
  if (po.args.qtyLots.isZero()) throw new Error("The size is below one lot.");
  const protect = !o.reduceOnly && o.protect && o.protect.contracts > 0 ? o.protect : null;
  const om = protect ? await marketFresh(protect.market.id) : undefined;
  if (protect && (!om || om.status !== "active"))
    throw new Error("That protection market is not open any more. Pick another strike.");
  const oo = protect && om ? outcomeArgs(om, protect.contracts, protect.limit) : null;
  const sig = await send(
    "The order",
    async (c) => {
      const ixs: TransactionInstruction[] = [];
      if (!mine.exists) ixs.push(await initUser(c));
      if (o.deposit > 0) ixs.push(await depositIx(c, o.deposit));
      const margin = marginFor(
        risk,
        mine,
        om ? [perp.address, om.address] : [perp.address],
        [o.asset],
        [...po.makers, ...(oo?.makers ?? [])],
      );
      if (oo && om) {
        ixs.push(
          o.expiresAt
            ? await placeProtectedWithExpiry(c, perp.address, om.address, po.args, oo.args, o.expiresAt, margin)
            : await placeProtected(c, perp.address, om.address, po.args, oo.args, margin),
        );
        ixs.push(await setAutoRoll(c, om.address, guardRoll(o.autoRoll, mine.rolls[om.address.toBase58()])));
      } else
        ixs.push(
          o.expiresAt
            ? await withExpiry(c, perp.address, [po.args], o.expiresAt, margin)
            : await placeOrder(c, perp.address, po.args, margin),
        );
      // A reduce-only order that closes the whole position also switches off the auto-renew of that asset's protection,
      // in the same transaction, as Close does: nothing is left for it to protect.
      const lots = Math.abs(mine.positions[o.asset] ?? 0);
      if (o.reduceOnly && lots > 0 && po.args.qtyLots.toNumber() >= lots) {
        for (const r of mine.renewing.filter((x) => x.asset === o.asset).slice(0, 4))
          ixs.push(await setAutoRoll(c, r.market, 0));
      }
      return ixs;
    },
    oo ? PROTECTION_REFUSALS : {},
  );
  const user = userPda(new PublicKey(getSigner()!.address));
  const out = await outcomeOf(sig, perp.address, user, perp.tick, perp.lotsPerUnit);
  // what the protection actually cost (it may fill a cent a contract above its quote: lib/engine/room)
  if (protect && om) {
    const p = await outcomeOf(sig, om.address, user, om.tick, om.lotsPerUnit).catch(() => null);
    out.protection = p ? { contracts: p.filledLots / om.lotsPerUnit, paid: Math.round(p.value * 1e6) / 1e6 } : null;
  }
  return out;
}

export async function cancelOrder(o: MyOrder): Promise<string> {
  return send("The cancel", async (c) => [
    await c.program.methods
      .cancelOrder(new BN(o.orderId), new BN(0))
      .accountsPartial({ owner: c.owner, user: userPda(c.owner), market: new PublicKey(o.market) })
      .instruction(),
  ]);
}

export async function cancelAll(market: string): Promise<string> {
  return send("The cancel", async (c) => [
    await c.program.methods
      .cancelAll()
      .accountsPartial({ owner: c.owner, user: userPda(c.owner), market: new PublicKey(market) })
      .instruction(),
  ]);
}

export type { ChainOrder };

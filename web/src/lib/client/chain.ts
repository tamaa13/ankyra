"use client";
// DEVNET CLIENT: the same interface as the mock (./types.ts), against the program on Solana devnet.
//   reads   /api/rpc (a read-only proxy to the server's RPC endpoint): Config, the oracle accounts, every Market,
//           the owner's margin account and USDC token account, decoded by lib/chain/read.ts
//   writes  built by lib/chain/tx.ts with the relay as fee payer, signed by the owner (lib/session), sent through
//           /api/relay. The owner never needs SOL.
// The margin maths the pages show is still the shared engine's preview; the program decides.

import { Connection, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import type { Program } from "@anchor-lang/core";
import {
  MARKET_SIZE,
  OUTCOME_TICK,
  PROGRAM_ID,
  USDC,
  configPda,
  usdcAccountOf,
  userPda,
  type ProgramIdl,
} from "@/lib/chain/program";
import {
  assetRisk,
  bookOf,
  chainAccount,
  chainMarket,
  fees as readFees,
  programFor,
  readOracle,
  type AssetRisk,
  type ChainAccount,
  type ChainMarket,
  type OracleRead,
  liveMarket,
  perpStats,
} from "@/lib/chain/read";
import type { Skipped } from "@/lib/chain/events";
import { factsOf, programIxs } from "@/lib/chain/history";
import { historyLines, type HistTx } from "./historyLines";
import { beatMs, pageUse, touch, watchUse, type PageUse } from "./pageUse";
import { closePlan, closedText } from "./closePlan";
import { rollPlan } from "./rollPlan";
import { PROTECTION_REFUSALS, guardRoll, protectionPaid } from "./protectFill";
import { NOTHING_BOUGHT, boughtText, nothingBought, type Filled } from "./outcomeFill";
import { mayAsk, nextAsk, readAnswer, type SettleAnswer, type SettleHelp } from "./settleHelp";
import { recoverTerms, settleEvents, type SettleEvent, type Terms } from "@/lib/chain/settlements";
import { ExpiredError, RefusedError, relayDeps, sendThroughRelay } from "@/lib/chain/send";
import {
  assemble,
  deposit,
  faucet,
  initUser,
  marginFor,
  outcomeOrder,
  perpOrder,
  placeOrder,
  placeProtected,
  setAutoRoll,
  withdraw,
  type Ctx,
  type Held,
} from "@/lib/chain/tx";
import { DEFAULT_MARGIN_PARAMS } from "@ankyra/shared";
import { ASSETS, FALLBACK_SIGMA, LIQ_FEE, TAKER_FEE, type Asset } from "@/lib/engine/params";
import { cents as centsOf, price as fmtPrice, size as fmtSize, usd, when } from "@/lib/format";
import { feed } from "@/lib/prices/store";
import { getSigner } from "@/lib/session";
import { EMPTY_BOOK, type OutcomeMarket } from "@/lib/venue/sim";
import {
  EMPTY_ACCOUNT,
  FAUCET_AMOUNT,
  eventId,
  type TradeClient,
  type AccountEvent,
  type AccountState,
  type EventKind,
  type OpenOrder,
  type OutcomeOrder,
  type Receipt,
  type Venue,
} from "./types";
import { bareLiquidation, health, protectionOf, type Health } from "./view";
import { upCents } from "@/lib/engine/money";
import { autoRenewable } from "@/lib/engine/quote";
import { scanOnFocus, untilListingScan } from "./listing";

// How often the chain is read. Every read costs the RPC plan this runs on (a program-account scan ten credits, any
// other call one), and a tab read at a fixed pace would spend 3,000 an hour whether or not anyone looks at it:
//   the beat      the venue's four accounts, and the account's own when signed in: every 2.5 s while the page is
//                 being used, every 10 s once nobody has touched it for 45 s, every 30 s after five minutes
//   the books     every outcome market already known, re-read by address (one call, one credit): every 30 s, and
//                 right after a send, so that an order that missed its price is retried against the book as it is
//   the scan      which markets exist (ten credits): every 5 minutes (10 on a page left alone), when the tab comes
//                 back, and at once when a market the account holds is not among those known
//   the config    the risk parameters: every 10 minutes
//   the history   the account's own transactions, when signed in: every minute
// A tab in the background reads nothing at all, and reads everything once when it is looked at again.
const BEAT_MS = 2_500;
const IDLE_BEAT_MS = 10_000;
const LEFT_BEAT_MS = 30_000;
const TOCK_MS = 30_000;
const SCAN_EVERY = 10; // tocks
const CONFIG_EVERY = 20;
const HISTORY_EVERY = 2;

type State = {
  /** the relay's key, once /api/relay has answered */
  relay: PublicKey | null;
  risk: Record<Asset, AssetRisk> | null;
  fees: { taker: number; liquidation: number };
  oracle: Record<Asset, OracleRead | null>;
  /** every market account, by address */
  markets: Map<string, ChainMarket>;
  /** the signed-in owner's margin account (null: not created yet) and wallet USDC */
  owner: string | null;
  user: ChainAccount | null;
  wallet: number;
  events: AccountEvent[];
  /** the last read failed (shown as a status, never thrown) */
  stale: boolean;
  /** the latest skipped renewal per leg (by its market's address), read from the keeper's transactions */
  skips: Record<string, Skipped>;
};

let state: State = {
  relay: null,
  risk: null,
  fees: { taker: TAKER_FEE, liquidation: LIQ_FEE },
  oracle: { SOL: null, BTC: null },
  markets: new Map(),
  owner: null,
  user: null,
  wallet: 0,
  events: [],
  stale: false,
  skips: {},
};
let version = 0;
const subs = new Set<() => void>();
let connection: Connection | null = null;
let program: Program<ProgramIdl> | null = null;
let timers: ReturnType<typeof setInterval>[] = [];

/** until when (ms) reads ask the proxy for what is true now, not what it read a second ago: just after a send */
let freshUntil = 0;
/** the next few seconds of reads skip the proxy's short cache (it may answer from up to 2.4 s before) */
export const readFresh = () => {
  freshUntil = Date.now() + 5_000;
};
/** the browser's one connection: every read goes through the app's RPC proxy (/api/rpc), Simple and Pro alike */
export const conn = () =>
  (connection ??= new Connection(`${window.location.origin}/api/rpc`, {
    commitment: "confirmed",
    fetch: (input, init) =>
      fetch(
        input,
        Date.now() < freshUntil
          ? { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), "x-ankyra-fresh": "1" } }
          : init,
      ),
  }));
export const prog = () => (program ??= programFor(conn()));
function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  version += 1;
  subs.forEach((f) => f());
}

// ── events: the History list ────────────────────────────────────────────────────────────────────────────────────────
// Written from the chain (the reader below): every transaction of the account, whoever sent it. This browser's own
// line for a transaction it has just sent is shown at once and kept until that transaction is read back.
const eventsKey = (owner: string) => `ankyra-devnet-events-${owner}`;
let localLog: AccountEvent[] = [];
let chainEvents: AccountEvent[] = [];
function loadEvents(owner: string): AccountEvent[] {
  try {
    return JSON.parse(localStorage.getItem(eventsKey(owner)) ?? "[]") as AccountEvent[];
  } catch {
    return [];
  }
}
/** the list: the chain's lines, and this browser's own lines for transactions not read back yet (a stable sort: the
 *  lines of one transaction keep their order) */
function mergeEvents() {
  const owner = state.owner;
  if (!owner) return;
  const read = new Set(chainEvents.map((e) => e.sig));
  const pending = localLog.filter((e) => !(e.sig && read.has(e.sig)));
  if (pending.length !== localLog.length) {
    localLog = pending;
    save(eventsKey(owner), localLog);
  }
  set({ events: [...chainEvents, ...pending].sort((a, b) => b.at - a.at).slice(0, 300) });
}
/** a line for a transaction this browser has just sent, shown until the chain's own line for it arrives */
function note(kind: EventKind, text: string, sig?: string, at: number = Date.now()) {
  if (!state.owner) return;
  if (sig && localLog.some((e) => e.sig === sig && e.kind === kind && e.text === text)) return;
  localLog = [{ id: eventId(), at, kind, text, sig }, ...localLog].slice(0, 100);
  save(eventsKey(state.owner), localLog);
  mergeEvents();
}

// ── what this browser remembers besides the history ─────────────────────────────────────────────────────────────────
// The contracts it has seen the account hold: their terms, a convenience for the History (without it the terms of a
// closed market are found again from its settlement and its address).
type KnownLeg = Terms & { qty: number };
const legsKey = (owner: string) => `ankyra-devnet-legs-${owner}`;
const load = <T>(key: string, empty: T): T => {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? "null") as T | null) ?? empty;
  } catch {
    return empty;
  }
};
const save = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
};
let legsMemo = "";
function rememberLegs(owner: string, legs: ChainAccount["legs"]) {
  const sig = legs.map((l) => `${l.market.id}:${l.qty}`).join("|");
  if (sig === legsMemo) return;
  legsMemo = sig;
  const known = load<Record<string, KnownLeg>>(legsKey(owner), {});
  for (const l of legs)
    known[l.market.id] = {
      asset: l.market.asset,
      side: l.market.side,
      strike: l.market.strike,
      expiry: l.market.expiry,
      qty: l.qty,
    };
  // (the 80 that end last are kept)
  const kept = Object.entries(known)
    .sort((a, b) => b[1].expiry - a[1].expiry)
    .slice(0, 80);
  save(legsKey(owner), Object.fromEntries(kept));
}

// ── reads ───────────────────────────────────────────────────────────────────────────────────────────────────────────
/** the risk parameters and the relay's key (rarely change). The config account is kept in this browser, so a page
 *  opened again has its oracle addresses and its parameters at once and its first read is the price itself (a cold
 *  Trade page would otherwise wait, up to 40 s, for the price behind the config, the relay's key and the market scan). One
 *  read at a time; the relay's key is asked alongside, not before. */
const CONFIG_KEY = "ankyra-devnet-config-v1";
type KeptRisk = Omit<AssetRisk, "oracle" | "perpMarket"> & { oracle: string; perpMarket: string };
let configing: Promise<void> | null = null;
function configFromMemory() {
  if (state.risk) return;
  const kept = load<{ risk: Record<Asset, KeptRisk>; fees: State["fees"] } | null>(CONFIG_KEY, null);
  if (!kept?.risk?.SOL || !kept.risk.BTC) return;
  try {
    const revive = (r: KeptRisk): AssetRisk => ({
      ...r,
      oracle: new PublicKey(r.oracle),
      perpMarket: new PublicKey(r.perpMarket),
    });
    set({ risk: { SOL: revive(kept.risk.SOL), BTC: revive(kept.risk.BTC) }, fees: kept.fees });
  } catch {
    /* (kept by an older page: read it again) */
  }
}
function readConfig(): Promise<void> {
  return (configing ??= (async () => {
    try {
      const relay = state.relay
        ? null
        : fetch("/api/relay")
            .then((r) => r.json() as Promise<{ feePayer?: string }>)
            .catch(() => null);
      const cfg = await prog().account.config.fetch(configPda());
      const risk = { SOL: assetRisk(cfg, 0), BTC: assetRisk(cfg, 1) };
      const fees = readFees(cfg);
      set({ risk, fees });
      const keep = (r: AssetRisk): KeptRisk => ({
        ...r,
        oracle: r.oracle.toBase58(),
        perpMarket: r.perpMarket.toBase58(),
      });
      save(CONFIG_KEY, { risk: { SOL: keep(risk.SOL), BTC: keep(risk.BTC) }, fees });
      const r = await relay;
      if (r?.feePayer) state = { ...state, relay: new PublicKey(r.feePayer) };
    } finally {
      configing = null;
    }
  })());
}
/** when the market list was last read (./listing.ts: a window back in focus reads it again when over a minute old) */
let lastScan = 0;
/** which markets exist: the scan of the program's Market accounts (the dear call: see the timings above) */
async function scan() {
  const p = prog();
  lastScan = Date.now();
  const all = await conn().getProgramAccounts(PROGRAM_ID, { filters: [{ dataSize: MARKET_SIZE }] });
  const markets = new Map<string, ChainMarket>();
  for (const a of all)
    markets.set(a.pubkey.toBase58(), chainMarket(a.pubkey, p.coder.accounts.decode("market", a.account.data)));
  set({ markets, stale: false });
}
/** the outcome markets already known, read again by address: their books and their settlements, for one credit a
 *  hundred. One that is no longer there has been closed. */
async function books() {
  const p = prog();
  const known = [...state.markets.values()].filter((m) => m.kind === "outcome").map((m) => m.address);
  if (!known.length) return;
  const read = new Map<string, ChainMarket | null>();
  for (let i = 0; i < known.length; i += 100) {
    const part = known.slice(i, i + 100);
    const infos = await conn().getMultipleAccountsInfo(part);
    infos.forEach((info, k) =>
      read.set(part[k].toBase58(), info ? chainMarket(part[k], p.coder.accounts.decode("market", info.data)) : null),
    );
  }
  set({ markets: withMarkets(read), stale: false });
}
/** the latest market map with these reads applied (null: the account is gone). Reads overlap, so each is applied to
 *  the map as it is when the read ends, not as it was when it began: one must not undo another's update. */
function withMarkets(read: Map<string, ChainMarket | null>): Map<string, ChainMarket> {
  const markets = new Map(state.markets);
  for (const [id, m] of read) {
    if (m) markets.set(id, m);
    else markets.delete(id);
  }
  return markets;
}
let tocks = 0;
/** everything that is not the beat, each part when it is due. `all`: every part now (the first read, and a tab that
 *  has come back). */
async function slow(all = false) {
  const n = tocks;
  tocks += 1;
  try {
    if (all || !state.risk || n % CONFIG_EVERY === 0) await readConfig();
    // (a market the account holds that is not among those known: the list is out of date)
    const missing = (state.user?.legs ?? []).some((l) => !state.markets.has(l.market.id));
    if (all || !state.markets.size || missing || n % (left() ? SCAN_EVERY * 2 : SCAN_EVERY) === 0) await scan();
    else await books();
  } catch {
    set({ stale: true });
  }
  if (all || n % HISTORY_EVERY === 0) void readHistory();
}

// ── history: the account's transactions, read back from the chain ────────────────────────────
// Every transaction that touched the margin account (whoever sent it: this browser or another, Simple or Pro, the
// relay, the keeper's renewals, claims and liquidations) or the owner's USDC account (the faucet), decoded once
// (lib/chain/history.ts) and kept in this browser by signature, then written as lines (./historyLines.ts). What it
// costs the RPC plan: the newest signatures of the two addresses once a minute and just after a send (one credit each),
// and each transaction once per device (one credit, a few at a time). A contract whose market has closed is named
// again from its settlement (read once from the market's own history) and its address; both are kept for good.
type HistStore = {
  v: 1;
  txs: Record<string, HistTx>;
  pending: Record<string, { slot: number; at: number }>;
  newest: Record<string, string>;
  complete: Record<string, boolean>;
};
type SettledInfo = { price: number; publishTime: number; expiry: number; late: boolean };
const histKey = (owner: string) => `ankyra-devnet-history-${owner}`;
const TERMS_KEY = "ankyra-devnet-terms";
const SETTLED_KEY = "ankyra-devnet-settled";
/** signatures per address and read: the account's whole history in one call, up to this many */
const HISTORY_MAX = 1000;
/** transactions read at once */
const HISTORY_BATCH = 5;
let hist: { owner: string; store: HistStore } | null = null;
let histBusy = false;
let histWanted = false;
let histNext: ReturnType<typeof setTimeout> | null = null;
const lookedUp = new Map<string, number>();
function histStore(owner: string): HistStore {
  if (hist?.owner !== owner)
    hist = { owner, store: load<HistStore>(histKey(owner), { v: 1, txs: {}, pending: {}, newest: {}, complete: {} }) };
  return hist.store;
}
/** read the history soon (after a send: the new transaction is listed within a second or two) */
function historySoon(ms = 1500) {
  if (histNext) clearTimeout(histNext);
  histNext = setTimeout(() => void readHistory(), ms);
}
async function readHistory(newest = true) {
  const owner = state.owner;
  if (!owner || pageUse() === "hidden") return;
  if (histBusy) {
    histWanted ||= newest;
    return;
  }
  histBusy = true;
  const store = histStore(owner);
  try {
    const ownerKey = new PublicKey(owner);
    if (newest) {
      for (const a of [userPda(ownerKey), usdcAccountOf(ownerKey)]) {
        const id = a.toBase58();
        const known = store.newest[id];
        const sigs = await conn().getSignaturesForAddress(a, {
          limit: HISTORY_MAX,
          ...(known ? { until: known } : {}),
        });
        if (state.owner !== owner) return;
        if (sigs.length) store.newest[id] = sigs[0].signature;
        if (!known) store.complete[id] = sigs.length < HISTORY_MAX;
        for (const x of sigs)
          if (!x.err && !store.txs[x.signature])
            store.pending[x.signature] = { slot: x.slot, at: x.blockTime ?? Math.floor(Date.now() / 1000) };
      }
    }
    // a few transactions, newest first
    const batch = Object.entries(store.pending)
      .sort((a, b) => b[1].slot - a[1].slot)
      .slice(0, HISTORY_BATCH);
    const got = await Promise.all(
      batch.map(([sig]) =>
        conn()
          .getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" })
          .catch(() => undefined),
      ),
    );
    if (state.owner !== owner) return;
    const account = userPda(ownerKey).toBase58();
    got.forEach((r, i) => {
      if (!r) return; // (not served yet, or the RPC did not answer: next round)
      const [sig, s] = batch[i];
      const keys = r.transaction.message.getAccountKeys({
        accountKeysFromLookups: r.meta?.loadedAddresses ?? undefined,
      });
      const tx = { logs: r.meta?.logMessages ?? [], ixs: programIxs(keys, r.transaction.message.compiledInstructions) };
      store.txs[sig] = {
        sig,
        slot: r.slot ?? s.slot,
        at: r.blockTime ?? s.at,
        facts: r.meta?.err ? [] : factsOf(tx, account, owner),
      };
      delete store.pending[sig];
    });
    save(histKey(owner), store);
    applyHistory();
  } catch {
    // (a busy RPC: the next round tries again)
  } finally {
    histBusy = false;
  }
  if (state.owner !== owner) return;
  if (histWanted) {
    histWanted = false;
    historySoon(200);
  } else if (Object.keys(store.pending).length) historySoon(900);
}
/** the History list from what has been read, with every market's terms and settlement this browser knows */
function applyHistory() {
  const owner = state.owner;
  const risk = state.risk;
  if (!owner || !risk || hist?.owner !== owner) return;
  const store = hist.store;
  const terms = load<Record<string, Terms>>(TERMS_KEY, {});
  const settled = load<Record<string, SettledInfo>>(SETTLED_KEY, {});
  const known = load<Record<string, KnownLeg>>(legsKey(owner), {});
  let learned = false;
  const out = historyLines(Object.values(store.txs), {
    perps: {
      [risk.SOL.perpMarket.toBase58()]: { asset: "SOL", tick: risk.SOL.tick, lotsPerUnit: risk.SOL.lotsPerUnit },
      [risk.BTC.perpMarket.toBase58()]: { asset: "BTC", tick: risk.BTC.tick, lotsPerUnit: risk.BTC.lotsPerUnit },
    },
    outcomeTick: OUTCOME_TICK,
    terms: (m) => {
      const live = state.markets.get(m)?.outcome;
      if (live) {
        // (kept for when the market is closed and gone)
        if (!terms[m]) {
          terms[m] = { asset: live.asset, side: live.side, strike: live.strike, expiry: live.expiry };
          learned = true;
        }
        return terms[m];
      }
      const k = known[m];
      return terms[m] ?? (k ? { asset: k.asset, side: k.side, strike: k.strike, expiry: k.expiry } : null);
    },
    settled: (m) => {
      const live = state.markets.get(m);
      if (live?.outcome && live.settle)
        return {
          price: live.settle.price,
          publishTime: live.settle.publishTime,
          expiry: live.outcome.expiry,
          late: live.settle.late,
        };
      return settled[m] ?? null;
    },
    complete: store.complete[userPda(new PublicKey(owner)).toBase58()] === true,
  });
  if (learned) save(TERMS_KEY, terms);
  chainEvents = out.events;
  if (JSON.stringify(out.skips) !== JSON.stringify(state.skips)) set({ skips: out.skips });
  mergeEvents();
  void lookUp([...new Set([...out.want.settled, ...out.want.terms])]);
}
/** the settlement, and so the terms, of markets the History names but this browser cannot: two at a time, each once
 *  every ten minutes at most (a market not settled yet is asked again later) */
let lookingUp = false;
async function lookUp(markets: string[]) {
  if (lookingUp) return;
  const now = Date.now();
  const due = markets
    .filter((m) => !state.markets.get(m)?.outcome && now - (lookedUp.get(m) ?? 0) > 600_000)
    .slice(0, 2);
  if (!due.length) return;
  lookingUp = true;
  let found = false;
  try {
    for (const m of due) {
      lookedUp.set(m, now);
      const st = await settledOf(m);
      if (!st) continue;
      const settled = load<Record<string, SettledInfo>>(SETTLED_KEY, {});
      settled[m] = { price: st.price, publishTime: st.publishTime, expiry: st.expiry, late: st.late };
      save(SETTLED_KEY, settled);
      const terms = load<Record<string, Terms>>(TERMS_KEY, {});
      if (!terms[m]) {
        const t = await recoverTerms(m, st.expiry, st.price);
        if (t) {
          terms[m] = t;
          save(TERMS_KEY, terms);
        }
      }
      found = true;
    }
  } catch {
    // (next time)
  } finally {
    lookingUp = false;
  }
  if (found) applyHistory();
}
/** a market's settlement, from its own last transactions (its settlement is a few before its claims and its closing) */
async function settledOf(market: string): Promise<Extract<SettleEvent, { kind: "settled" }> | null> {
  const sigs = await conn().getSignaturesForAddress(new PublicKey(market), { limit: 25 });
  for (const s of sigs) {
    if (s.err) continue;
    const tx = await conn().getTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
    for (const e of settleEvents(tx?.meta?.logMessages)) if (e.kind === "settled" && e.market === market) return e;
  }
  return null;
}

async function fast() {
  const risk = state.risk;
  if (!risk) return;
  try {
    const p = prog();
    const owner = state.owner ? new PublicKey(state.owner) : null;
    // Two reads. The venue's four accounts are the same call from every visitor, so the proxy answers most of them
    // from memory; the account's own (with the books its positions depend on: its legs' markets) is asked only when
    // someone is signed in.
    const venueKeys: PublicKey[] = [risk.SOL.oracle, risk.BTC.oracle, risk.SOL.perpMarket, risk.BTC.perpMarket];
    const mineKeys: PublicKey[] = owner
      ? [userPda(owner), usdcAccountOf(owner), ...(state.user?.legMarkets ?? [])]
      : [];
    const [venue, mine] = await Promise.all([
      conn().getMultipleAccountsInfo(venueKeys),
      mineKeys.length ? conn().getMultipleAccountsInfo(mineKeys) : Promise.resolve([]),
    ]);
    const oracle = {
      SOL: venue[0] ? readOracle(venue[0].data) : null,
      BTC: venue[1] ? readOracle(venue[1].data) : null,
    };
    const read = new Map<string, ChainMarket>();
    const market = (key: PublicKey, info: (typeof venue)[number]) => {
      if (info) read.set(key.toBase58(), chainMarket(key, p.coder.accounts.decode("market", info.data)));
    };
    market(venueKeys[2], venue[2]);
    market(venueKeys[3], venue[3]);
    for (let i = 2; i < mineKeys.length; i += 1) market(mineKeys[i], mine[i]);
    const markets = withMarkets(read);
    let user: ChainAccount | null = null;
    let wallet = 0;
    if (owner) {
      if (mine[0]) user = chainAccount(p.coder.accounts.decode("userAccount", mine[0].data), risk, markets);
      // an SPL token account holds its amount as a u64 at offset 64
      if (mine[1] && mine[1].data.length >= 72)
        wallet = Number(new DataView(mine[1].data.buffer, mine[1].data.byteOffset).getBigUint64(64, true)) / USDC;
    }
    const before = state.user;
    // (the chart follows the oracle the program reads, whether or not the outside price source answers)
    for (const a of ASSETS)
      if (oracle[a] && oracle[a]!.publishTime !== state.oracle[a]?.publishTime) feed(a, oracle[a]!.price);
    if (owner && state.owner && owner.toBase58() === state.owner) readFor = state.owner;
    set({ oracle, markets, user, wallet, stale: false });
    noteSettleable(markets, oracle);
    if (state.owner && user) rememberLegs(state.owner, user.legs);
    if (before && user) diff(before, user);
    helpSettle();
  } catch {
    set({ stale: true });
  }
}

/** a market as it can be traded right now: resting orders whose time has run out are not in its book */
function marketNow(id: string): ChainMarket | undefined {
  const m = state.markets.get(id);
  return m ? liveMarket(m, Math.floor(Date.now() / 1000)) : undefined;
}

/** what the accounts say about upkeep right now (view.ts health) */
export function chainHealth(nowSec: number): Health {
  const perps = [];
  const outcomes = [];
  for (const raw of state.markets.values()) {
    // (quotes whose time has run out do not count: a book of expired quotes is a paused book)
    const m = liveMarket(raw, nowSec);
    if (m.kind === "perp")
      perps.push({ asset: m.asset, bids: m.bids.length, asks: m.asks.length, lastFundingTs: m.lastFundingTs });
    else if (m.outcome)
      outcomes.push({
        expiry: m.outcome.expiry,
        active: m.status === "active",
        settleableSince: settleable.get(m.address.toBase58()) ?? null,
      });
  }
  const risk = state.risk;
  const oracles = risk
    ? ASSETS.flatMap((a) =>
        state.oracle[a] ? [{ asset: a, publishTime: state.oracle[a]!.publishTime, maxAge: risk[a].maxOracleAge }] : [],
      )
    : [];
  return health(perps, outcomes, nowSec, oracles);
}
/** per outcome market: the oracle publish time (unix s) at which this browser first saw a price at or past the
 *  market's time, which is the earliest it knows the market could have been settled (view.ts health) */
const settleable = new Map<string, number>();
function noteSettleable(markets: Map<string, ChainMarket>, oracle: Partial<Record<Asset, OracleRead | null>>) {
  for (const [id, m] of markets) {
    if (!m.outcome) continue;
    if (m.status !== "active") {
      settleable.delete(id);
      continue;
    }
    const p = oracle[m.outcome.asset]?.publishTime;
    if (p != null && p >= m.outcome.expiry && !settleable.has(id)) settleable.set(id, p);
  }
  if (settleable.size > 400) for (const id of settleable.keys()) if (!markets.has(id)) settleable.delete(id);
}

// ── settling without the keeper ─────────────────────────────────────────────────────────────────────────────────────
// Settling a market and paying out a position are permissionless. The keeper normally does both within seconds. If it
// has not, the app asks its own server to (/api/settle: the relay pays): for a market this account holds, 20 s after
// its time, and the payout 20 s after it is settled; and for one market it is merely looking at, 45 s after its time.
// How often is in ./settleHelp.ts: a market the account holds is asked again more and more slowly when it is refused;
// one it does not hold is asked once, and only while its time has just passed. The server keeps its own short memory.
const settleAsked = new Map<string, SettleHelp>();
const settledSeen = new Map<string, number>();
function helpSettle() {
  const now = Date.now();
  const nowSec = Math.floor(now / 1000);
  const ask = (market: string, user: string | null): boolean => {
    const prev = settleAsked.get(market);
    if (!mayAsk(prev, now)) return false;
    // (not again while this one is on its way)
    settleAsked.set(market, { until: now + 30_000, fails: prev?.fails ?? 0 });
    const heard = (answer: SettleAnswer) => settleAsked.set(market, nextAsk(prev, answer, !!user, Date.now()));
    void fetch("/api/settle", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(user ? { market, user } : { market }),
    })
      .then(async (r) => {
        const answer = readAnswer(
          r.ok,
          r.ok ? ((await r.json().catch(() => null)) as { done?: unknown; why?: unknown } | null) : null,
        );
        heard(answer);
        if (answer === "done") return fast();
      })
      .catch(() => heard("failed"));
    return true;
  };
  const account = state.owner ? userPda(new PublicKey(state.owner)).toBase58() : null;
  for (const l of state.user?.legs ?? []) {
    const m = state.markets.get(l.market.id);
    if (!m?.outcome) continue;
    if (m.status === "settled") {
      const seen = settledSeen.get(l.market.id) ?? now;
      settledSeen.set(l.market.id, seen);
      if (now - seen >= 20_000) ask(l.market.id, account);
    } else if (m.status === "active" && nowSec >= m.outcome.expiry + 20) ask(l.market.id, account);
  }
  // a market nobody here holds: one request, and only in the quarter of an hour after its time (older ones are the
  // keeper's to sweep; this browser is not a keeper)
  for (const m of state.markets.values())
    if (
      m.outcome &&
      m.status === "active" &&
      nowSec >= m.outcome.expiry + 45 &&
      nowSec < m.outcome.expiry + 900 &&
      ask(m.address.toBase58(), null)
    )
      break;
}

/** what changed in the account without this browser doing it (the keeper paid out a contract that ended, or liquidated
 *  a perp): its transaction is a line in the History, read at once */
function diff(before: ChainAccount, after: ChainAccount) {
  const now = Math.floor(Date.now() / 1000);
  const legGone = before.legs.some(
    (l) => l.market.expiry <= now && !after.legs.some((x) => x.market.id === l.market.id),
  );
  const perpGone = ASSETS.some((a) => before.perps[a] && !after.perps[a] && !closing.has(a));
  if (legGone || perpGone) historySoon(300);
}
const closing = new Set<Asset>();

// ── the venue and the account, in the shapes the pages read ─────────────────────────────────────────────────────────
let venueMemo: { key: string; v: Venue } | null = null;
export function chainVenue(now: number): Venue {
  const key = `${version}:${now}`;
  if (venueMemo?.key === key) return venueMemo.v;
  const risk = state.risk;
  const markets = { SOL: [], BTC: [] } as Record<Asset, OutcomeMarket[]>;
  for (const m of state.markets.values())
    if (m.outcome && m.status === "active" && m.outcome.expiry > now) markets[m.asset].push(m.outcome);
  for (const a of ASSETS) markets[a].sort((x, y) => x.expiry - y.expiry || x.strike - y.strike);
  const fresh = (a: Asset) => {
    const o = state.oracle[a];
    return o && risk && now - o.publishTime <= Math.max(risk[a].maxOracleAge, 60) * 3 ? o.price : null;
  };
  const v: Venue = {
    source: "devnet",
    now,
    price: { SOL: fresh("SOL"), BTC: fresh("BTC") },
    sigma: risk ? { SOL: risk.SOL.sigma, BTC: risk.BTC.sigma } : FALLBACK_SIGMA,
    params: risk ? { SOL: risk.SOL.params, BTC: risk.BTC.params } : DEFAULT_MARGIN_PARAMS,
    fees: state.fees,
    markets,
    book: (m) => {
      const cm = state.markets.get(m.id);
      return cm ? bookOf(liveMarket(cm, now)) : EMPTY_BOOK;
    },
    perpBook: (asset) => {
      const cm = risk ? state.markets.get(risk[asset].perpMarket.toBase58()) : undefined;
      return cm ? bookOf(liveMarket(cm, now)) : EMPTY_BOOK;
    },
    perpStats: (asset) => {
      const cm = risk ? state.markets.get(risk[asset].perpMarket.toBase58()) : undefined;
      return cm && risk ? perpStats(cm, risk[asset].fundingCap) : null;
    },
  };
  venueMemo = { key, v };
  return v;
}

/** the owner whose account has been read at least once (until then its figures are unknown, not zero) */
let readFor: string | null = null;
let accountMemo: { version: number; a: AccountState } | null = null;
function account(): AccountState {
  if (accountMemo?.version === version) return accountMemo.a;
  let a: AccountState = EMPTY_ACCOUNT;
  if (state.owner) {
    const u = state.user;
    const legs = (u?.legs ?? []).map((l) => {
      const st = state.markets.get(l.market.id)?.settle;
      const sk = state.skips[l.market.id];
      return st || sk
        ? {
            ...l,
            ...(sk ? { skipped: sk } : {}),
            ...(st ? { settled: { price: st.price, lag: st.publishTime - l.market.expiry, late: st.late } } : {}),
          }
        : l;
    });
    a = {
      wallet: state.wallet,
      collateral: u?.collateral ?? 0,
      perps: u?.perps ?? {},
      legs,
      events: state.events,
      ...(u && u.debt > 0 ? { debt: u.debt } : {}),
      ...(readFor !== state.owner ? { loading: true } : {}),
    };
    // where each perp would be liquidated with none of its legs: what "protection saved it" is judged against
    if (u && Object.keys(u.perps).length) {
      const v = chainVenue(Math.floor(Date.now() / 1000));
      const perps = { ...a.perps };
      for (const asset of ASSETS)
        if (perps[asset]) perps[asset] = { ...perps[asset]!, bareLiquidation: bareLiquidation(a, v, asset) };
      a = { ...a, perps };
    }
  }
  accountMemo = { version, a };
  return a;
}

// ── writes ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/** who signs, and the venue's terms, for a transaction about to be built */
export function signerCtx(): { c: Ctx; risk: Record<Asset, AssetRisk> } {
  const signer = getSigner();
  if (!signer) throw new Error("Sign in first.");
  if (!state.relay || !state.risk) throw new Error("Still connecting to devnet. Try again in a moment.");
  return { c: { program: prog(), owner: new PublicKey(signer.address), relay: state.relay }, risk: state.risk };
}

/** plain words for the program's errors a user can run into (by name, from the IDL), for both tickets */
const EXPLAIN: Record<string, string> = {
  InsufficientMargin:
    "The margin check did not pass in the block: the price moved against the order. Lower the size or the leverage, or try again.",
  InsufficientCollateral:
    "The margin account's cash does not cover this order (contracts it holds do not count as cash). Deposit from your wallet in Portfolio, then try again.",
  SigmaStale:
    "The volatility the engine prices protection with has not been refreshed for six hours, so new protected risk is paused. Try again shortly.",
  MakerAccountMissing: "The book changed while the order was on its way. Try again.",
  BadOracle: "The oracle price is too old right now. Try again in a minute.",
  SettlementPriceLost:
    "The oracle no longer holds the first price after this contract's time (it keeps its last 32 prices), so the program will not settle it from a later one.",
  OrderExpired: "The order reached the network after its expiry, so it was refused. Nothing changed; try again.",
  BadPrice:
    "The order's price was too far from the oracle price (the program allows 5% on SOL and 2.5% on BTC). The book moved; try again.",
  MarketExpired: "That market has just closed. Pick the next one.",
  MarketNotActive: "That market is not open for trading right now.",
  LegSlotsFull: "An account holds at most 8 outcome positions. Wait for one to settle.",
  FaucetLimit: "The faucet gives at most 10,000 test USDC at a time.",
  PostOnlyWouldCross:
    "Post-only would have traded at once (the book moved), so the program refused it. Nothing changed.",
  OrderNotFound: "That order is no longer on the book (it filled, expired or was cancelled).",
  ReduceOnlyViolation: "Reduce-only can only shrink the position.",
  BookFull: "That side of the book is full at better prices. Improve the price.",
};

/** Build once, sign once, then post those same bytes through the relay until the network has an answer
 *  (lib/chain/send.ts); both tickets send this way. A refusal reads in plain words: `explain`, this transaction's
 *  own, over the general ones. Once the transaction has gone out, whatever became of it, the books are read again and
 *  `sent` runs. */
export async function signAndSend(
  c: Ctx,
  build: (c: Ctx) => Promise<TransactionInstruction[]>,
  label: string,
  explain: Record<string, string>,
  sent: () => void,
): Promise<string> {
  const signer = getSigner();
  if (!signer) throw new Error("Sign in first.");
  const { blockhash, lastValidBlockHeight } = await conn().getLatestBlockhash();
  const tx = assemble(await build(c), c.relay, blockhash);
  const signed = await signer.sign(tx.serialize({ requireAllSignatures: false, verifySignatures: false }));
  try {
    return await sendThroughRelay(signed, lastValidBlockHeight, relayDeps(conn()));
  } catch (e) {
    if (e instanceof RefusedError)
      throw new Error(
        e.program
          ? (explain[e.program.name] ?? EXPLAIN[e.program.name] ?? `${label} was refused: ${e.program.message}.`)
          : e.message,
      );
    if (e instanceof ExpiredError)
      throw new Error(`${label} was not taken by the network in time. Nothing changed; try again.`);
    throw e;
  } finally {
    // (what is read next is asked of the endpoint itself, not of the proxy's memory; a failed read of the books waits
    //  for the next tick)
    readFresh();
    void books().catch(() => undefined);
    sent();
  }
}

async function send(
  label: string,
  build: (c: Ctx) => Promise<TransactionInstruction[]>,
  explain: Record<string, string> = {},
): Promise<string> {
  // whatever happened, show the account as it is now
  const signature = await signAndSend(signerCtx().c, build, label, explain, () => {
    touched();
    void fast();
    historySoon();
  });
  await fast();
  return signature;
}

/** what the account holds, for a margin check */
function holdings(): Held {
  const u = state.user;
  return {
    perps: ASSETS.filter((a) => u?.perps[a]),
    legMarkets: u?.legMarkets ?? [],
    legAssets: (u?.legs ?? []).map((l) => l.market.asset),
  };
}

async function doFaucet(): Promise<Receipt> {
  const sig = await send("The faucet", async (c) =>
    state.user ? [await faucet(c, FAUCET_AMOUNT)] : [await initUser(c), await faucet(c, FAUCET_AMOUNT)],
  );
  note("faucet", `Received ${usd(FAUCET_AMOUNT)} test USDC from the faucet.`, sig);
  return { sig, text: `${usd(FAUCET_AMOUNT)} test USDC added to your wallet` };
}

async function open(o: OpenOrder): Promise<Receipt> {
  const { risk } = signerCtx();
  const perp = marketNow(risk[o.asset].perpMarket.toBase58());
  if (!perp) throw new Error("The perp market is not loaded yet. Try again in a moment.");
  const po = perpOrder(perp, o.side === "long", o.size, o.limit);
  const protect = o.protect && o.protect.contracts > 0 ? o.protect : null;
  const om = protect ? marketNow(protect.market.id) : undefined;
  if (protect && !om) throw new Error("That protection market is not listed any more. Pick another.");
  const oo = protect && om ? outcomeOrder(om, "yes", protect.contracts, protect.limit) : null;
  // Whether this order sets the leg's auto-renew (rollPlan below): a new leg is opted in; so is one left over from a
  // position that was closed, which a new position now takes up again; one that already renews has its ceiling
  // raised to cover the larger leg; one its owner switched off while the position was open stays off.
  const heldLeg = protect ? state.user?.legs.find((l) => l.market.id === protect.market.id) : undefined;
  // (only daily and weekly protection renews by itself)
  const roll =
    protect && autoRenewable(protect.market.series)
      ? rollPlan({
          held: heldLeg ? { cost: heldLeg.cost, roll: heldLeg.roll ?? 0 } : null,
          hadPosition: !!state.user?.perps[o.asset],
          adding: protect.contracts * protect.limit,
        })
      : null;
  const sig = await send(
    "The order",
    async (c) => {
      const ixs: TransactionInstruction[] = [];
      if (!state.user) ixs.push(await initUser(c));
      if (o.deposit > 0) ixs.push(await deposit(c, upCents(o.deposit)));
      const margin = marginFor(
        risk,
        holdings(),
        om ? [perp.address, om.address] : [perp.address],
        [o.asset],
        [...po.makers, ...(oo?.makers ?? [])],
      );
      ixs.push(
        oo && om
          ? await placeProtected(c, perp.address, om.address, po.args, oo.args, margin)
          : await placeOrder(c, perp.address, po.args, margin),
      );
      // protection renews by itself from the start, within a ceiling on what one renewal may cost; and the same
      // instruction, always sent with protection, undoes the order if the protection filled nothing (./protectFill.ts)
      if (oo && om) ixs.push(await setAutoRoll(c, om.address, guardRoll(roll, heldLeg?.roll)));
      return ixs;
    },
    protect ? PROTECTION_REFUSALS : {},
  );
  // what the protection actually cost, from the transaction (it may fill a cent a contract above its quote)
  const paid =
    protect && om ? protectionPaid(await takerFill(sig, om, state.owner!, "yes"), (v) => usd(v, true), centsOf) : null;
  const what = `${o.side === "long" ? "Long" : "Short"} ${fmtSize(o.asset, o.size)} ${o.asset}`;
  note("open", protect ? `${what}, opened with protection in one transaction.` : `${what} opened.`, sig);
  if (protect)
    note(
      "protect",
      `Protection on: ${protect.contracts} contracts that pay ${usd(protect.contracts)} if ${protect.market.asset} is ${protect.market.side} ${fmtPrice(protect.market.asset, protect.market.strike)} at ${when(protect.market.expiry * 1000)}.`,
      sig,
    );
  return {
    sig,
    text: protect
      ? paid
        ? `Position and protection opened: ${paid}`
        : "Position and protection opened"
      : "Position opened",
  };
}

async function close(asset: Asset): Promise<Receipt> {
  const { risk } = signerCtx();
  const p = state.user?.perps[asset];
  const perp = marketNow(risk[asset].perpMarket.toBase58());
  if (!p || !perp) throw new Error("Nothing to close.");
  const long = p.size > 0;
  // a reduce-only immediate order across the whole resting side: it closes what the book can take
  const far = long
    ? (perp.bids[perp.bids.length - 1]?.price ?? 0)
    : (perp.asks[perp.asks.length - 1]?.price ?? Number.MAX_SAFE_INTEGER / 1e6);
  if (long ? !perp.bids.length : !perp.asks.length)
    throw new Error("There is no order on the other side of the book right now. Try again in a moment.");
  const po = perpOrder(perp, !long, Math.abs(p.size), far, true);
  const covering = protectionOf(account(), asset);
  // (what it will do, for the result: the legs before, the account's legs after)
  const plan = closePlan(account(), chainVenue(Math.floor(Date.now() / 1000)), asset);
  closing.add(asset);
  let sig: string;
  try {
    sig = await send("The close", async (c) => {
      const ixs: TransactionInstruction[] = [];
      const sells = covering.flatMap((l) => {
        const m = marketNow(l.market.id);
        // selling YES is an ask at the lowest tick: it takes whatever bids are there, and the rest stays until it settles
        if (!m || !m.bids.length) return [];
        const args = outcomeOrder(m, "no", l.qty, 0.99);
        return [{ m, args }];
      });
      const makers = [...po.makers, ...sells.flatMap((s) => s.args.makers)];
      const margin = marginFor(risk, holdings(), [perp.address], [asset], makers);
      // nothing is left to protect, so its protection stops renewing: whatever the book does not take back is kept
      // until it settles and pays if the price ends there, but the keeper will not buy the next one. (Set before the
      // sales, while the legs are certainly still there.)
      for (const l of covering) {
        const m = l.roll ? marketNow(l.market.id) : undefined;
        if (m) ixs.push(await setAutoRoll(c, m.address, 0));
      }
      ixs.push(await placeOrder(c, perp.address, po.args, margin));
      for (const s of sells) ixs.push(await placeOrder(c, s.m.address, s.args.args, margin));
      return ixs;
    });
  } finally {
    closing.delete(asset);
  }
  // Nothing is withdrawn here (a close that also withdrew would move money without saying so, and could leave a cent
  // behind): the cash stays in the margin account, and taking it out is its own step, offered with the result. What became of the protection is said.
  const text = plan ? closedText(plan, account().legs) : `${asset} ${long ? "long" : "short"} closed.`;
  note("close", text, sig);
  return { sig, text };
}

async function buyOutcome(o: OutcomeOrder): Promise<Receipt> {
  const { risk } = signerCtx();
  const m = marketNow(o.market.id);
  if (!m) throw new Error("That market is not listed any more.");
  const order = outcomeOrder(m, o.pick, o.contracts, o.limit);
  // (./outcomeFill.ts: with no position here before, the guard undoes an order that filled nothing; with one, buying
  //  the other side may close it to zero, so no guard, and the read-back below says what happened)
  const held = state.user?.legs.some((l) => l.market.id === o.market.id && l.qty !== 0) ?? false;
  const owner = state.owner!;
  const sig = await send(
    "The order",
    async (c) => {
      const ixs: TransactionInstruction[] = [];
      if (!state.user) ixs.push(await initUser(c));
      if (o.deposit > 0) ixs.push(await deposit(c, upCents(o.deposit)));
      ixs.push(
        await placeOrder(
          c,
          m.address,
          order.args,
          marginFor(risk, holdings(), [m.address], [o.market.asset], order.makers),
        ),
      );
      if (!held) ixs.push(await setAutoRoll(c, m.address, 0));
      return ixs;
    },
    held ? {} : { RollNotAllowed: NOTHING_BOUGHT },
  );
  // what the order filled and paid, from its own transaction (null: not read back)
  const filled = await takerFill(sig, m, owner, o.pick);
  if (filled && filled.contracts === 0) throw new Error(nothingBought(o.deposit, (v) => usd(v, true)));
  const n = filled?.contracts ?? o.contracts;
  note(
    "predict",
    `Bought ${n} ${o.pick === "yes" ? "Yes" : "No"} on ${o.market.asset} ${o.market.side} ${fmtPrice(o.market.asset, o.market.strike)} at ${when(o.market.expiry * 1000)}${filled ? `, ${usd(filled.paid, true)}` : ""}.`,
    sig,
  );
  return { sig, text: boughtText(o.contracts, o.pick, filled, (v) => usd(v, true), centsOf) };
}

/** what an owner bought as taker on one outcome market in one transaction, from its events (lib/chain/history
 *  factsOf): contracts, and dollars paid at the prices actually filled. `pick` yes: Yes bought at p; no: Yes sold at p,
 *  which is No bought at 1 − p. Null when the transaction cannot be read back */
async function takerFill(sig: string, m: ChainMarket, owner: string, pick: "yes" | "no"): Promise<Filled> {
  try {
    const r = await conn().getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
    if (!r?.meta || r.meta.err) return null;
    const market = m.address.toBase58();
    const facts = factsOf({ logs: r.meta.logMessages ?? [], ixs: [] }, userPda(new PublicKey(owner)).toBase58(), owner);
    let contracts = 0;
    let paid = 0;
    for (const f of facts) {
      if (f.k !== "fill" || f.market !== market || f.maker || f.buy !== (pick === "yes")) continue;
      const p = f.ticks * m.tick;
      contracts += f.lots;
      paid += f.lots * (pick === "yes" ? p : 1 - p);
    }
    return { contracts, paid: Math.round(paid * 1e6) / 1e6 };
  } catch {
    return null;
  }
}

async function doDeposit(amount: number): Promise<Receipt> {
  const d = Math.floor(Math.min(amount, state.wallet) * 100) / 100;
  if (!(d > 0)) throw new Error("Your wallet holds no test USDC. Use the faucet first.");
  const sig = await send("The deposit", async (c) =>
    state.user ? [await deposit(c, d)] : [await initUser(c), await deposit(c, d)],
  );
  note("deposit", `${usd(d, true)} moved into your margin account.`, sig);
  return { sig, text: `${usd(d, true)} in your margin account` };
}

async function doWithdraw(amount: number): Promise<Receipt> {
  const { risk } = signerCtx();
  // Everything, from an account that holds nothing else: the balance to the last micro-dollar, so no dust is left.
  // Otherwise the amount asked, never rounded up past what is there.
  const a = account();
  const all =
    !Object.keys(a.perps).length && !a.legs.length && !(state.user?.locked ?? 0) && amount >= a.collateral - 0.005;
  amount = all ? Math.round(a.collateral * 1e6) / 1e6 : Math.floor(amount * 1e6 + 1e-6) / 1e6;
  const sig = await send("The withdrawal", async (c) => [
    await withdraw(c, amount, marginFor(risk, holdings(), [], [], [])),
  ]);
  note("withdraw", `${usd(amount, true)} returned to your wallet.`, sig);
  return { sig, text: `${usd(amount, true)} back in your wallet` };
}

async function doSetAutoRoll(marketId: string, maxPremium: number): Promise<Receipt> {
  const market = state.markets.get(marketId)?.address ?? new PublicKey(marketId);
  const sig = await send("The change", async (c) => [await setAutoRoll(c, market, Math.max(0, maxPremium))]);
  return { sig, text: maxPremium > 0 ? "Protection will renew by itself" : "Protection will not renew" };
}

// ── lifecycle ───────────────────────────────────────────────────────────────────────────────────────────────────────
function followSession() {
  const s = getSigner();
  const owner = s?.address ?? null;
  if (owner === state.owner) return;
  localLog = owner ? loadEvents(owner) : [];
  chainEvents = [];
  hist = null;
  set({ owner, user: null, wallet: 0, events: localLog, skips: {} });
  if (owner) {
    histStore(owner);
    applyHistory();
    void readHistory();
  }
  void fast();
}

// The page is read while someone can see it, at the pace of its use (./pageUse.ts).
let beat: ReturnType<typeof setTimeout> | null = null;
let lastBeat = 0;
let unwatch: (() => void) | null = null;
const left = () => pageUse() === "left";
function nextBeat() {
  if (beat) clearTimeout(beat);
  beat = null;
  const wait = subs.size ? beatMs(pageUse(), BEAT_MS, IDLE_BEAT_MS, LEFT_BEAT_MS) : null;
  if (wait === null) return;
  beat = setTimeout(() => {
    lastBeat = Date.now();
    void fast().finally(nextBeat);
  }, wait);
}
/** a transaction was just sent: the page counts as in use */
const touched = () => touch();
// A set the keeper has just listed shows without a reload: the list is also read 45 s and 90 s past each
// hour, and when the window comes back into focus with a list over a minute old (./listing.ts).
let listing: ReturnType<typeof setTimeout> | null = null;
function nextListing() {
  if (listing) clearTimeout(listing);
  listing = setTimeout(() => {
    listing = null;
    void scan()
      .catch(() => set({ stale: true }))
      .finally(() => timers.length && nextListing());
  }, untilListingScan(Date.now()));
}
function onFocus() {
  if (timers.length && scanOnFocus(lastScan, Date.now())) void scan().catch(() => set({ stale: true }));
}
function run() {
  followSession();
  // the price first: the beat needs the config (kept from the last visit, else read now), not the scan of every market
  configFromMemory();
  void (state.risk ? Promise.resolve() : readConfig())
    .catch(() => undefined)
    .then(fast)
    .finally(nextBeat);
  void slow(true);
  timers = [setInterval(() => void slow(), TOCK_MS), setInterval(followSession, 500)];
  nextListing();
}
function rest() {
  timers.forEach(clearInterval);
  timers = [];
  if (listing) clearTimeout(listing);
  listing = null;
  if (beat) clearTimeout(beat);
  beat = null;
}
function onUse(now: PageUse, was: PageUse) {
  if (!subs.size) return;
  if (now === "hidden") return rest();
  // back from the background: everything once, then the beat
  if (was === "hidden") return void (timers.length || run());
  // back from a quiet spell: do not wait out the slow beat that was set before
  if (now === "active" && Date.now() - lastBeat > BEAT_MS) {
    lastBeat = Date.now();
    void fast().finally(nextBeat);
  }
}
function subscribe(f: () => void) {
  subs.add(f);
  if (subs.size === 1) {
    unwatch = watchUse(onUse);
    if (typeof window !== "undefined") window.addEventListener("focus", onFocus);
    if (pageUse() !== "hidden") run();
  }
  return () => {
    subs.delete(f);
    if (!subs.size) {
      rest();
      unwatch?.();
      unwatch = null;
      if (typeof window !== "undefined") window.removeEventListener("focus", onFocus);
    }
  };
}

export const chainStatus = () => ({ stale: state.stale, ready: !!state.risk, version });
/**
 * What the client last read, as read (components/pro): every market with its resting orders and their makers, the
 * signed-in owner and its account. Pro finds the owner's own orders here instead of reading the books again (RPC plan).
 */
export const chainRead = () => ({
  markets: state.markets as ReadonlyMap<string, ChainMarket>,
  owner: state.owner,
  user: state.user,
  risk: state.risk,
  version,
});

export const chainClient: TradeClient = {
  source: "devnet",
  subscribe,
  account,
  faucet: doFaucet,
  open,
  close,
  buyOutcome,
  deposit: doDeposit,
  withdraw: doWithdraw,
  setAutoRoll: doSetAutoRoll,
};

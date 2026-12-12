// The docs page "10 October 2025, priced" (content/docs/10-october-2025.md), written from the same evidence the landing
// quotes (./oct10): the ticket's own answer at 20:00 UTC that evening, and that night's real one-minute prices run past
// the accounts it would have opened. Every figure on the page comes from here; the words follow whatever the engine
// returns (a long that survives is not called liquidated, and the other way round).
//   pnpm exec tsx scripts/oct10-page.ts     writes the page
//   pnpm test                               fails when the page and the engine disagree (oct10Page.test.ts)

import { ASSET_INFO, COST_CAP } from "@/lib/engine/params";
import { FAIR_MULTIPLE, fairlyPriced } from "@/lib/engine/quote";
import { cents, lev, pct, price as fmtPrice, size, usd, utcHm as utc } from "@/lib/format";
import { backAbove, night, SIGMA_NOTE, SOURCE, type Fate, type Night } from "./oct10";
import { BRAND } from "@/lib/brand";

export const PAGE_FILE = "content/docs/10-october-2025.md";
const COINGLASS = "https://decrypt.co/343941/bitcoin-ethereum-dogecoin-down-record-19-billion-crypto-liquidations";

const day = (ms: number) =>
  new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const money = (v: number) => usd(v, true);
/** a model value can be a fraction of a cent */
const fairPrice = (v: number) => (v < 0.01 ? "$" + v.toFixed(4) : cents(v));
const chance = (v: number) => (v < 0.0001 ? "under 0.01%" : pct(v, v < 0.01 ? 2 : 1));
/** equity over maintenance margin, as a table cell */
const spare = (v: number) => (v >= 0 ? `${money(v)} over` : `${money(-v)} short`);

/** one asset's part. `first`: the first on the page, which explains what the second only shows */
function section(n: Night, first: boolean): string {
  const a = n.asset;
  const px = (v: number) => "$" + fmtPrice(a, v);
  const q = n.quote;
  const p = n.protection;
  const at = (i: number) => utc(n.bars[i].t);
  const hours = Math.round(p.left / 3600);
  const contract = `${a} ${p.market.side} ${px(p.market.strike)} at ${utc(p.market.expiry * 1000)} UTC, ${day(p.market.expiry * 1000)}`;
  const fate = (f: Fate) => (f.liquidated ? `Liquidated at ${at(f.liquidated.i)} UTC` : "Open");
  const bareLiq = q.without.liquidation;
  const back = backAbove(n);
  const out: string[] = [];

  out.push(`## ${a}: one order, priced twice`, "");
  out.push(
    `At 20:00 UTC the ticket is asked for a $500 long at ${lev(n.leverage)}, the most ${a} allows without protection. It buys ${size(a, q.size)} ${a} on the book (${a} trades in steps of ${ASSET_INFO[a].lot} ${a}) at an average of ${px(q.entry)}.`,
    "",
  );
  out.push(
    `| ${lev(n.leverage)} ${a} long, ${size(a, q.size)} ${a} (${money(q.notional)}) | Without protection | With protection${n.overCap ? ", picked by hand" : ""} |`,
    "|---|---:|---:|",
  );
  out.push(`| Minimum margin | ${money(q.without.margin)} | ${money(p.margin)} |`);
  out.push(`| Highest leverage allowed | ${lev(q.without.maxLeverage)} | ${lev(p.maxLeverage)} |`);
  out.push(
    `| Liquidation price | ${bareLiq !== null ? px(bareLiq) : "none"} | ${p.liquidation !== null ? px(p.liquidation) : "none"} |`,
  );
  out.push(
    `| Room before liquidation | ${q.without.room !== null ? pct(q.without.room) : "—"} | ${p.room !== null ? pct(p.room) : "—"} |`,
  );
  out.push(
    `| Protection, for ${hours} hours | — | ${money(p.cost)} (${pct(p.cost / q.notional, 2)} of the position) |`,
  );
  out.push(`| After that night | ${fate(n.bare)} | ${fate(n.covered)} |`, "");

  const says: string[] = [];
  if (n.bare.liquidated) {
    says.push(
      `Without protection the long was liquidated at ${at(n.bare.liquidated.i)} UTC, at ${px(n.bare.liquidated.price)}.`,
    );
    if (back !== null && bareLiq !== null)
      says.push(
        `${a} closed back above that level at ${at(back)}, ${Math.round((n.bars[back].t - n.bars[n.bare.liquidated.i].t) / 60000)} minutes later; the position was gone by then.`,
      );
  } else
    says.push(
      `Without protection the long was never liquidated: its liquidation price, ${bareLiq !== null ? px(bareLiq) : "none"}, was not reached.`,
    );
  if (n.covered.liquidated) {
    says.push(
      `With protection it was liquidated too, at ${at(n.covered.liquidated.i)} UTC${n.bare.liquidated ? `, ${Math.round((n.bars[n.covered.liquidated.i].t - n.bars[n.bare.liquidated.i].t) / 60000)} minutes later than without` : ""}: protection bought time, not the night.`,
    );
  } else if (p.liquidation !== null) {
    says.push(
      `With protection the liquidation price was ${px(p.liquidation)}, ${px(n.low.price - p.liquidation)} under the night's low, and the long was never liquidated.`,
    );
    const w = n.covered.worst;
    const outside = p.market.side === "below" ? n.bars[w].low > p.market.strike : n.bars[w].high < p.market.strike;
    says.push(
      w !== n.low.i && outside
        ? `Its closest call was not the low, where the contracts were worth the most, but ${at(w)}, with ${a} at ${px(n.bars[w].low)}, ${p.market.side === "below" ? "above" : "below"} the strike: the long had lost money and the contracts were worth little. Even then it had ${money(n.covered.minHealth)} of equity over maintenance margin.`
        : `At its closest, at ${at(w)}, it still had ${money(n.covered.minHealth)} of equity over maintenance margin.`,
    );
  } else
    says.push(
      `With protection it had no liquidation price within the engine's range, and the long was never liquidated.`,
    );
  out.push(says.join(" "), "");

  // minute by minute: the order, the liquidation without protection, the low, the protected account's closest moment,
  // the price back above the first liquidation level, the end of the record
  out.push("### Minute by minute", "");
  out.push(`| UTC | ${a} | Without protection | With protection |`, "|---|---|---:|---:|");
  const end = n.bars.length - 1;
  const cell = (f: Fate, i: number) => {
    if (f.liquidated && i > f.liquidated.i) return "closed";
    if (f.liquidated && i === f.liquidated.i) return `liquidated at ${px(f.liquidated.price)}`;
    const v = i === n.open ? f.atOpen : f.path[i];
    return v === null ? "—" : spare(v);
  };
  const rows = new Map<number, string>();
  rows.set(n.open, `${px(n.price)}, the order`);
  if (n.bare.liquidated) rows.set(n.bare.liquidated.i, `${px(n.bars[n.bare.liquidated.i].low)} at the minute's low`);
  if (n.covered.liquidated)
    rows.set(n.covered.liquidated.i, `${px(n.bars[n.covered.liquidated.i].low)} at the minute's low`);
  rows.set(n.low.i, `${px(n.low.price)}, the night's low`);
  if (!rows.has(n.covered.worst)) rows.set(n.covered.worst, `${px(n.bars[n.covered.worst].low)} at the minute's low`);
  if (back !== null && bareLiq !== null && !rows.has(back))
    rows.set(back, `${px(n.bars[back].close)} at the close, back above ${px(bareLiq)}`);
  if (!rows.has(end)) rows.set(end, `${px(n.bars[end].close)} at the close, where the record ends`);
  for (const i of [...rows.keys()].sort((x, y) => x - y))
    out.push(`| ${at(i)} | ${rows.get(i)} | ${cell(n.bare, i)} | ${cell(n.covered, i)} |`);
  out.push("");
  if (first)
    out.push(
      `Each figure is the account's equity over its maintenance margin at that minute's lowest price, a long's worst moment in the minute (at 20:00, at that minute's close). Under zero, an account is liquidated.`,
      "",
    );

  // what the protection was, so its cost can be checked
  out.push(`### What the ${money(p.cost)} bought`, "");
  out.push(
    `- **The contract.** “${contract}”. Each pays $1 if ${a} is ${p.market.side} ${px(p.market.strike)} then, and nothing otherwise.`,
  );
  const ratio = (m: number) => (m >= 10 ? `${Math.round(m)}` : m.toFixed(1)) + " times";
  out.push(
    n.overCap
      ? `- **Why this one.** At that evening's quote the ticket pre-selects nothing for a ${lev(n.leverage)} ${a} long: ${!fairlyPriced(p) ? `every strike that moves liquidation far enough asks more than ${FAIR_MULTIPLE} times its model value (this one ${ratio(p.markup)})` : `every strike that moves liquidation far enough costs more than ${pct(COST_CAP, 0)} of the position a day`}. The account here takes the cheapest that does, as a trader picking it by hand would.`
      : `- **Why this one.** The cheapest strike that moves liquidation far enough, among those fairly priced: the one the ticket pre-selects.`,
  );
  const why =
    p.sizedBy === "room"
      ? `the fewest that move liquidation at least ${pct(q.targetRoom, 1).replace(".0%", "%")} of the price further away than without protection`
      : p.sizedBy === "margin"
        ? "the fewest that make the order admissible"
        : p.sizedBy === "cap"
          ? "the most the ticket buys at one strike"
          : "none were needed";
  out.push(`- **How many.** ${p.contracts}, so they pay ${money(p.contracts)} at most: ${why}.`);
  out.push(
    `- **The price paid.** ${money(p.cost)} in all: ${p.fills.map((f) => `${f.size} at ${cents(f.price)}`).join(", ")}. That is the market maker's offer at that price, from its own quote rule.`,
  );
  out.push(
    `- **What the model said it was worth.** ${fairPrice(p.fair)} each. At ${pct(n.sigma, 1)} volatility (30-day realized, up to the event) the model gave “${a} ${p.market.side} ${px(p.market.strike)} within ${hours} hours” a chance of ${chance(p.fair)}.${p.fair < p.avgPrice / 2 ? " Most of what was paid is the market maker's lowest price, not that chance." : ""}`,
  );
  const last = n.bars[end];
  const above = p.market.side === "below" ? last.close >= p.market.strike : last.close <= p.market.strike;
  out.push("");
  if (first)
    out.push(
      `The contracts did their work long before they could pay anything. The engine prices the long and the contracts in the same scenarios, so it sees that a fall which costs the long money makes the contracts worth more: it asks for less margin, and it moves the liquidation price away ([Protection and liquidation](/docs/protection-and-liquidation)).`,
      "",
    );
  out.push(
    above
      ? `Whether they paid at ${utc(p.market.expiry * 1000)} UTC the next morning is outside this record, which ends at ${utc(last.t)} UTC with ${a} at ${px(last.close)}, ${p.market.side === "below" ? "above" : "below"} the strike. If it was still there at ${utc(p.market.expiry * 1000)}, they paid nothing, and ${money(p.cost)} was the whole price of keeping the position open.`
      : `Whether they paid at ${utc(p.market.expiry * 1000)} UTC the next morning is outside this record, which ends at ${utc(last.t)} UTC with ${a} at ${px(last.close)}, ${p.market.side} the strike: had it stayed there, they paid ${money(p.contracts)}.`,
    "",
  );

  // every strike of that term
  if (n.alternatives.length > 1) {
    out.push("### Every strike listed that evening", "");
    out.push(
      first
        ? `The same ${hours}-hour term, each priced by the same rule. The ticket picks the cheapest that moves liquidation far enough, among strikes fairly priced (the book asks at most ${FAIR_MULTIPLE} times the model value) and costing no more than ${pct(COST_CAP, 0)} of the position a day; between two at the same cost, the one nearer the price.`
        : `The same ${hours}-hour term, priced the same way.`,
      "",
    );
    out.push(
      "| Strike | Contracts | Cost | Price ÷ model value | Minimum margin | Liquidation | After that night |",
      "|---|---:|---:|---:|---:|---:|---|",
    );
    const useless: string[] = [];
    for (const { protection: o, fate: f } of n.alternatives) {
      const name = `${o.market.side === "below" ? "Below" : "Above"} ${px(o.market.strike)}`;
      const none = o.contracts === 0;
      if (none) useless.push(px(o.market.strike));
      out.push(
        `| ${o === p ? `**${name}** (${n.overCap ? "picked by hand" : "picked"})` : name} | ${none ? "none" : o.contracts} | ${none ? "—" : money(o.cost)} | ${!Number.isFinite(o.markup) ? "—" : o.markup >= 1000 ? "over 1,000×" : `${o.markup >= 10 ? Math.round(o.markup) : o.markup.toFixed(1)}×`} | ${money(o.margin)} | ${o.liquidation !== null ? px(o.liquidation) : "none"} | ${fate(f)} |`,
      );
    }
    out.push("");
    if (useless.length)
      out.push(
        `At ${useless.join(" and ")} no number of contracts the order allows moves liquidation far enough; the ticket buys none.`,
        "",
      );
  }
  return out.join("\n");
}

/** "Why not a stop-loss, or more margin?", on the page's own SOL long and the same price path */
function objections(n: Night): string {
  const a = n.asset;
  const px = (v: number) => "$" + fmtPrice(a, v);
  const q = n.quote;
  const p = n.protection;
  const at = (i: number) => utc(n.bars[i].t);
  const signed = (v: number) => (v >= 0 ? `${money(v)} up` : `${money(-v)} down`);
  const h = n.heldEnd;
  const out = ["## Why not a stop-loss, or more margin?", ""];
  // (the figures name every price they come from, so each can be checked by hand: size x (price - entry))
  const entry = `$${q.entry.toFixed(3)}`;
  const held = `The long with protection stayed open. At ${at(h.i)} UTC, where the record ends, ${a} was ${px(n.bars[h.i].close)}: the perp was ${signed(h.pnl)} from its ${entry}, and its ${p.contracts} contracts counted for ${money(h.legs)} (the lower of the model's value and the market maker's bid then). Less the ${money(p.cost)} they cost, it stood ${signed(h.result)} at that moment`;
  const locked = n.stop.result >= 0 ? `${money(n.stop.result)} gained` : `a loss of ${money(-n.stop.result)}`;
  const minute = n.stop.i !== null ? n.bars[n.stop.i] : null;
  out.push(
    n.stop.i !== null && minute
      ? `**A stop-loss.** Give the same ${a} long a stop at ${px(n.stop.level)}, the strike its protection uses. The long holds ${size(a, q.size)} ${a} bought at an average of ${entry}. ${a} first traded at or under ${px(n.stop.level)} in the ${at(n.stop.i)} UTC minute (it opened at ${px(minute.open)} and fell to ${px(minute.low)}), so the stop would have sold at ${px(n.stop.fill)}: ${locked}, locked in, before slippage and fees. ${held}, against ${signed(n.stop.result)} for the stop. On-chain a stop depends on a bot sending it and on the book at that moment. ${BRAND} has no stop orders today; they are on the roadmap.`
      : `**A stop-loss.** Give the same ${a} long a stop at ${px(n.stop.level)}, the strike its protection uses. ${a} never traded that low after the order, so the stop would not have fired. ${held}. On-chain a stop depends on a bot sending it and on the book at that moment. ${BRAND} has no stop orders today; they are on the roadmap.`,
    "",
  );
  if (n.marginForSameLiq !== null && p.liquidation !== null) {
    const m = n.marginForSameLiq;
    const takes = q.posted + p.cost;
    out.push(
      `**More margin.** Without protection, the engine's own rule needs ${money(m)} of margin to put the long's liquidation price at ${px(p.liquidation)}, where protection put it. That is ${(m / takes).toFixed(1)} times the ${money(q.posted)} of margin and ${money(p.cost)} of protection the protected order takes: the same ${money(q.notional)} long at ${lev(q.notional / m)} instead of ${lev(n.leverage)}.`,
      "",
    );
  }
  out.push(
    `**What protection does not do.** It moves the liquidation price. It does not cap the loss, and it costs again every time it is renewed. A stop costs nothing until it fires. Once ${BRAND} has stops, the two can be held together.`,
    "",
  );
  return out.join("\n");
}

/** the page, front matter and all */
export function oct10Page(): string {
  const sol = night("SOL");
  const btc = night("BTC");
  const fall = (n: Night) => "−" + pct((n.price - n.low.price) / n.price);
  const px = (n: Night, v: number) => "$" + fmtPrice(n.asset, v);
  const at = (n: Night, i: number) => utc(n.bars[i].t);
  const end = (n: Night) => n.bars[n.bars.length - 1];
  const both = [sol, btc];
  const liquidatedBoth = both.every((n) => n.bare.liquidated && !n.covered.liquidated);
  const byHand = both.filter((n) => n.overCap).map((n) => n.asset);

  const lines = [
    "---",
    `title: "10 October 2025, priced"`,
    "group: Background",
    "order: 0",
    `description: "The evening crypto lost $19 billion to liquidations, run through ${BRAND}'s margin engine: a SOL and a BTC long, with and without protection, minute by minute."`,
    "code:",
    "  - web/src/lib/evidence/oct10.ts",
    "  - web/src/lib/evidence/oct10Page.ts",
    "  - web/src/content/oct10-2025.json",
    "# Written by web/scripts/oct10-page.ts from web/src/lib/evidence/oct10Page.ts. Do not edit by hand: change the",
    "# generator and run it again (pnpm test fails while this page and the engine disagree).",
    "---",
    "",
    `On 10 October 2025 more than $19 billion of crypto derivatives positions were liquidated in 24 hours, the largest liquidation event CoinGlass has recorded ([as Decrypt reported on 11 Oct 2025](${COINGLASS})). That evening SOL fell ${fall(sol).slice(1)} from 20:00 UTC to its low at ${at(sol, sol.low.i)}, and BTC ${fall(btc).slice(1)} to its low at ${at(btc, btc.low.i)}.`,
    "",
    `This page asks ${BRAND}'s order ticket what it would have said at 20:00 UTC that evening, before the fall, and runs that night's real one-minute prices past the two accounts it would have opened: a long on its own, and the same long with the protection the ticket picks by default on its nearest expiry, 12 hours away${byHand.length ? ` (for ${byHand.join(" and ")} it picks none that evening; the account takes the cheapest that does the job, as a trader would by hand)` : ""}. It does it for SOL and for BTC.${liquidatedBoth ? " Both longs were liquidated without protection; both stayed open with it." : ""}`,
    "",
    `${BRAND} did not exist that night. These are its margin engine's figures on those prices, not on-chain transactions, and nothing in them is tuned to the outcome ([how the figures were made](#how-the-figures-were-made)).`,
    "",
    "## The prices",
    "",
    "| | SOL | BTC |",
    "|---|---:|---:|",
    `| 20:00 UTC | ${px(sol, sol.price)} | ${px(btc, btc.price)} |`,
    `| The night's low | ${px(sol, sol.low.price)} at ${at(sol, sol.low.i)} | ${px(btc, btc.low.price)} at ${at(btc, btc.low.i)} |`,
    `| From 20:00 to the low | ${fall(sol)} | ${fall(btc)} |`,
    `| ${utc(end(sol).t)} UTC, where the record ends | ${px(sol, end(sol).close)} | ${px(btc, end(btc).close)} |`,
    "",
    "Each price is a one-minute candle's: its close at 20:00 and at the end, its lowest trade at the low.",
    "",
    section(sol, true),
    section(btc, false),
    objections(sol),
    "## How the figures were made",
    "",
    `- **Prices.** ${SOURCE}. The record is \`web/src/content/oct10-2025.json\`.`,
    `- **Volatility.** ${SIGMA_NOTE}: SOL ${pct(sol.sigma, 1)}, BTC ${pct(btc.sigma, 1)}. It is the figure the keeper would have posted that evening.`,
    "- **Strikes.** The keeper's listing rule at that price and volatility.",
    "- **Prices paid for protection.** The market maker's quote rule at that price.",
    "- **Margin and liquidation.** The shared margin engine, the same rules the program enforces. [Proofs](/docs/proofs) shows it matching the program.",
    `- **The ticket.** The Trade page's own quote, asked at 20:00 UTC for a $500 long at the plain leverage limit (${lev(sol.leverage)} SOL, ${lev(btc.leverage)} BTC), with the protection it pre-selects.`,
    "- **The night.** Every minute after the order, each account is checked at that minute's lowest price, a long's worst moment. The first minute its equity falls under maintenance margin, it is liquidated at its liquidation price, or at the minute's opening price if the price opened below it.",
    "",
    "## What this does not show",
    "",
    "- Protection moves liquidation away. It does not remove it: a deeper or longer fall can reach the lower line.",
    `- Protection costs something every time it is bought. This one ran ${Math.round(sol.protection.left / 3600)} hours; [auto-renew](/docs/auto-renew) buys the next before it ends, at that moment's price, within the cap you set.`,
    "- Funding is left out. Over these hours it is small next to the moves.",
    "- A liquidation is assumed to close at its level, with nothing lost to the book. A real close that night could have been at a worse price; that would not change which account was liquidated.",
    "- The protection's price is this venue's market maker quote rule at 20:00, before the fall. Another market maker could have asked more.",
    "",
    "## Run it yourself",
    "",
    "```sh",
    "cd web",
    "pnpm exec tsx scripts/oct10-page.ts   # writes this page from the price record and the engine",
    "pnpm test                             # fails if this page and the engine disagree",
    "```",
    "",
  ];
  return lines.join("\n");
}

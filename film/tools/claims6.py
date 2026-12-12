# Writes film/CLAIMS.md for the Ankyra cut: every line and figure the film shows, with what it was verified against.
# The product's rows come from the take's verify5.json (film/tools/verify5.ts: the order's transaction, the accounts
# read back from devnet, the margin engine on them, the screen's own arithmetic, the order panel read every 100 ms);
# the oracle scene's from film/player/gecko.json; the times from the film's timeline (film/tools/timeline6.py --final).
#   python3 film/tools/claims6.py <verify5.json>
import json, os, sys
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
FILM = os.path.dirname(HERE)
V = json.load(open(sys.argv[1]))
TL = json.load(open(os.path.join(FILM, "player", "timeline.json")))
G = json.load(open(os.path.join(FILM, "player", "gecko.json")))
D = json.load(open(os.path.join(FILM, "player", "data.json")))
fmt = lambda x: f"{int(x // 60)}:{int(x % 60):02d}"
utc = lambda s: datetime.fromtimestamp(s, timezone.utc).strftime("%H:%M:%S")
scene = lambda kind: next(s for s in TL["scenes"] if s["kind"] == kind)
prod = scene("product")
L = {l["target"].rstrip("0123456789"): l["t"] for l in prod["landings"]}
segs = {s_["name"]: s_ for s_ in prod["segs"]}
beats = {s["text"]: s["from"] for s in TL["scenes"] if s["kind"] == "beat"}
F = V["figures"]
sig = V["sig"]
esc = lambda s: str(s).replace("|", "·")
rows = []


def row(t, screen, against, status="Verified"):
    rows.append(f"| {fmt(t)} | {esc(screen)} | {esc(against)} | {status} |")


c = {x["what"]: x for x in V["checks"]}


def chk(t, what, label=None):
    x = c[what]
    row(t, label or f"{what}: {x['screen']}", x["against"], "Verified" if x["ok"] else "FAILED")


night, proof, built, end, gecko = scene("night"), scene("proof"), scene("built"), scene("end"), scene("gecko")
gaps = [b[0] - a[0] for a, b in zip(G["pushes"], G["pushes"][1:])]
last6 = G["pushes"][-6:][::-1]

row(0, '"Right trade."', "The hook.", "Hook")
row(beats["Wrong wick."], '"Wrong wick."', "10 Oct 2025, 20:59 UTC: SOL's minute opened at $199.34 and fell to $193.06, under the 10x long's $193.54 liquidation price (docs page \"10 October 2025, priced\", line 107; web/src/lib/evidence/oct10.ts).")
row(TL["clips"][0]["at"], "The five voices' phrases", "Their own words, exact (whisper word timings); sources and seconds in film/CREDITS.md.", "Exact words")
row(beats["And $19 billion was liquidated."], '"And $19 billion was liquidated."', "Said in the first voice: Laura Shin, Unchained, 12 Oct 2025, \"…$19 billion in liquidation…\" (CREDITS #1); Forbes's and Decrypt's headlines on the wall.")
row(night["from"], '"SOL/USD · 10 OCT 2025 · ONE-MINUTE CANDLES, UTC · COINBASE" · "LIQ. 10X LONG 193.54" · "LIQUIDATED · $193.54 · 20:59 UTC" · "BACK ABOVE BY 21:30"', "The evidence (oct10.ts on Coinbase one-minute candles): $500 at 10x, 2.433 SOL at an average of $205.543 at 20:00 UTC; liquidated at 20:59; back above $193.54 at 21:30 (page lines 33-44).")
row(beats["The price came back."], '"The price came back." / "The position didn\'t."', "Page line 44.")
row(beats["So we put protection"], '"So we put protection" / "in the same margin account."', f"The order below: its ProtectedOpened event puts the SOL perp and the protection in one margin account, {V['user'][:4]}…, in the one instruction place_protected; the account read back holds both.")
row(beats["Priced by CoinGecko."], '"Priced by CoinGecko."', "The program's PriceOracle accounts hold CoinGecko's price, written by the team's pusher (program/INTERFACE.md §0); every margin check, funding payment, liquidation and settlement reads them, this take's order included. The app's chart, live price and 24-hour figures are CoinGecko's too (web/README.md, \"Prices: CoinGecko\").")
row(gecko["from"], f'"COINGECKO · SOL/USD" · "{G["price"]:.2f}" · "UPDATED {utc(G["publish_time"])} UTC"', f"The SOL PriceOracle account {G['oracle']}, read from devnet at {G['read_at'][:19]}Z (slot {G['slot']}; film/player/gecko.json, film/tools/gecko.mts): price {G['price']}, publish time {utc(G['publish_time'])} UTC, which is CoinGecko's own last_updated_at for that price.")
row(gecko["from"], '"PUSHED ON-CHAIN EVERY MINUTE OR TWO"', f"The same account's ring: {len(G['pushes'])} pushes kept, {min(gaps)} to {max(gaps)} s apart, mean {round(sum(gaps) / len(gaps))} s. The usual pace, not a bound: one gap was {max(gaps)} s.")
row(gecko["keys"]["rows"][0], "The six pushes, newest first: " + ", ".join(f"{utc(t)} {p:.4f}" for t, p in last6), "The ring's last six entries, as read (gecko.json).")
row(gecko["keys"]["credit"], '"PRICE DATA BY COINGECKO"', "CoinGecko's attribution, as in the app.", "Attribution")

chk(L["dialog"], "Network fees paid for the user", '"Nothing to install: we set up a Solana wallet for you and pay the network fees."')
row(segs["ticket"]["a"], '"$1,000.00 in wallet" (header) → later "$' + f"{1000 - F['deposit']:,.2f}" + ' in wallet"', c["Wallet before / after"]["against"])
chk(L["ticket"], "Position size", f'"a position of {F["size"]:g} SOL (about $500)"')
chk(L["ticket"], "About $500")
chk(L["moment"], "Liquidation price, without protection (ticket's quote)", f'Protect off: "Liquidation price {F["liqBare"]:.2f}" (a marker under it), then the switch')
chk(L["moment"], "Liquidation price, with protection (ticket's quote)", f'Protect on: "Liquidation price {F["liqWith"]:.2f}" (a marker under it), "{F["liqBare"]:.2f} without protection"')
chk(L["moment"], "Strike", f'"Pays out if SOL is below {F["strike"]:.2f} on … Costs ${F["cost"]:.2f}."')
chk(L["moment"], "Expiry (WIB)")
chk(L["moment"], "Protection cost")
chk(L["moment"], "You pay now")
chk(L["moment"], "Its parts add up")
row(beats["Your liquidation price moves away."], '"Your liquidation price moves away."', f"The ticket: {F['liqBare']:.2f} without protection → {F['liqWith']:.2f} with it (engine on the account read back: {F['liqWith']:.2f} · {F['liqBare']:.2f}).")
chk(L["cost"], "Cost a day")
chk(L["cost"], "Share of the position a day")
chk(L["cost"], "Time to expiry")
per_day = next(k for k in beats if k.startswith("For $"))
row(beats[per_day], f'"{per_day}"', c["Cost a day"]["against"] + " (the figure on screen at the press: unchanged from the switch on, see below).")
chk(L["button"], "Order panel, read every 100 ms from 10x to the press")
chk(L["button"], "Ticket rows from Protect on to the press: unchanged")
chk(L["button"], "At the press: you pay now")
chk(L["button"], "At the press: protection cost")
chk(L["button"], "At the press: position size")
chk(L["button"], "At the press: liquidation")
chk(L["done"], "The order went through, in one transaction", '"DONE · Position and protection opened."')
row(beats["One signature."], '"One signature." / "Perp and protection, one margin account."', f"One transaction, {sig}: deposit, place_protected, set_auto_roll; events Deposited, Fill (perp), Fill (protection), ProtectedOpened.")
chk(L["position"], "Positions row: liquidation", f'Portfolio, zoomed: "LIQUIDATION {F["liqWith"]:.2f} · {F["liqBare"]:.2f} without protection"')
chk(L["protblock"], "Renew row", f'Portfolio, zoomed: "ACTIVE · … left · Renews by itself, up to ${F["cap"]:.2f} a renewal"')
t_full = segs["portfolio"]["b"] - 0.7
chk(t_full, "Portfolio unchanged through its piece")
for w in ("Equity (Portfolio)", "Margin used (Portfolio)", "Free (Portfolio)", "Nearest liquidation (Portfolio)", "Portfolio's own sum: margin used + free = equity", "Positions row: size, entry", "Positions row: price",
          "Positions row: result", "History: size", "History: price", "History: fee", "History: contracts and payout", "History: strike and expiry", "History: protection cost", "History and renew row: renewal ceiling", "History: paid in"):
    if w in c:
        chk(t_full, w)
row(beats["Same night. Same long. With protection."], '"Same night. Same long. With protection."', f"The evidence (oct10.ts): the same 10x long at 20:00 UTC, with the {D['protection']['hours']}-hour protection the ticket picked that evening.")
p = D["protection"]
row(proof["from"], f'"LIQ. WITH {p["hours"]}-HOUR PROTECTION {p["liquidation"]:.2f}" · "{p["hours"]}-HOUR PROTECTION · ${p["cost"]:.2f}" · "Still open at {D["end"]["time"]}" · "+${D["held"]["result"]:.2f}"', f"Page lines 39, 41, 42, 107 (at {D['end']['time']} SOL ${D['end']['close']:.2f}: perp ${-D['held']['pnl']:.2f} down, contracts ${D['held']['legs']:.2f}, less ${p['cost']:.2f}); the nearest expiry that evening, {p['hours']} hours: the keeper's daily Protect rung, SOL 5% under (the ladder live on devnet), so the figures can be had in the app.")
row(built["from"], '"Built on Solana." · "Order books on-chain · CoinGecko prices on-chain · one transaction"', f"The program on devnet: this take's order filled against the books kept in its market accounts (the transaction's Fill events, decoded by verify5) and was margined on its PriceOracle account; one transaction, {sig[:8]}….")
row(end["from"], 'ANKYRA · "Perps that hold through the wick." · ankyra.vercel.app · "Price data by CoinGecko"', "The tagline (web/src/lib/brand.ts); on the evidence, the protected long was never liquidated that night. The address is the app's planned one.", "Tagline")

fails = [x["what"] for x in V["checks"] if not x["ok"]]
when = datetime.fromtimestamp(V["blockTime"], timezone.utc).strftime("%d %b %Y %H:%M UTC") if V.get("blockTime") else "11 Dec 2026"
doc = f"""# Claims: every line the film shows, and where it comes from

Numbers are the engine's own (the 10 October page is generated from `web/src/lib/evidence/oct10.ts`, and
`web/src/lib/evidence/oct10Page.test.ts` fails if the page and the engine disagree). Page lines refer to
`web/content/docs/10-october-2025.md`. Chain figures are Solana devnet, program `3HD663MANUAjLhyyrQ2katAk8sb6aVuPVP9amYKq5XAF`.
Written by `film/tools/claims6.py` from the take's verification and the film's timeline.

## The Ankyra cut ({fmt(TL['duration'])})

The product is one session on one new devnet account (test wallet {V['owner'][:4]}…{V['owner'][-4:]}) on Ankyra's own app
(a local build of web/ against devnet, the relay paying the fees), recorded {when}; the order is {sig}.
Every figure on screen was checked by `film/tools/verify5.ts` ({len(V['checks'])} checks, {len(V['checks']) - len(fails)} passed{', FAILED: ' + ', '.join(fails) if fails else ''})
against the transaction, the accounts read back from devnet (through Ankyra's own RPC), the margin engine run on them (at the oracle
price and the protection books as they were at that moment), and the screen's own sums; the order panel was read
every 100 ms from 10x to the press. Results: the take's `verify5.json` (film/clips, not in git).

| At | On screen | Verified against | Status |
|---|---|---|---|
"""
open(os.path.join(FILM, "CLAIMS.md"), "w").write(doc + "\n".join(rows) + "\n")
print(len(rows), "rows;", len(fails), "failed", fails if fails else "")

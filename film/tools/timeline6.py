"""
The Ankyra cut's timeline (film/player/timeline.json), built on the base timeline (film/tools/base-v43.json, written
by film/tools/timeline5.py): everything before the product and after it is kept as it is there.

  python3 film/tools/timeline6.py            # the review cut: the product as a marked placeholder (PRODUCT_REVIEW_S)
  python3 film/tools/timeline6.py --final    # the product from Ankyra's own take: film/tools/product-v6.json, which
                                             # timeline5.py writes from the take (FILM_CAPTURE=captures-ankyra
                                             # FILM_TL_OUT=film/tools/product-v6.json python3 film/tools/timeline5.py)

The order (the base timeline's structure and style, with CoinGecko shown as the core):
  the hook, the voices, the wall, the night, the four lines, the mark (Ankyra's: a candle whose wick ends in an
  anchor's crown); then, inserted after the mark, "Priced by CoinGecko." and the oracle scene: CoinGecko's price
  written on-chain, the oracle's last pushes as they were read from devnet (film/player/gecko.json,
  film/tools/gecko.mts); then the product (Ankyra's own app on devnet: the take with --final, a placeholder without);
  "Same night. Same long. With protection."; the proof; "Built on Solana." with CoinGecko under it; the end card.
Times, cues and sound effects after the insert are shifted. The base timeline's product sound effects (the clicks and
ticks of a different take) are left out; with --final the take's own come from film/tools/product-v6.json.
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
FILM = os.path.dirname(HERE)
BASE = json.load(open(os.path.join(HERE, "base-v43.json")))
GECKO = json.load(open(os.path.join(FILM, "player", "gecko.json")))
FINAL = "--final" in sys.argv
# (the take's product scene, its lines inside it and its sound effects, as timeline5.py placed them in its own cut)
PT = json.load(open(os.path.join(HERE, "product-v6.json"))) if FINAL else None

PRODUCT_REVIEW_S = 8.0  # the placeholder's length in the review cut
BEAT_S = 2.4
GECKO_S = 6.6
ROWS = 6  # pushes listed in the oracle scene, newest first
r2 = lambda x: round(x, 2)

scenes_in = BASE["scenes"]
mark = next(s for s in scenes_in if s["kind"] == "mark")
product = next(s for s in scenes_in if s["kind"] == "product")
proof = next(s for s in scenes_in if s["kind"] == "proof")

out = [s for s in scenes_in if s["to"] <= mark["to"] and s.get("inside") != "product" and s["kind"] != "product"]
t = mark["to"] + 0.25
out.append({"id": "beat", "kind": "beat", "from": r2(t), "to": r2(t + BEAT_S), "text": "Priced by CoinGecko.", "under": "CoinGecko.", "late": 1})
t += BEAT_S
g0 = t
rows_at = [r2(g0 + 1.5 + 0.28 * k) for k in range(ROWS)]
out.append({"id": "gecko", "kind": "gecko", "from": r2(g0), "to": r2(g0 + GECKO_S), "keys": {"rows": rows_at, "line": r2(g0 + 0.9), "credit": r2(g0 + 3.6)}})
t += GECKO_S
p0 = t
psfx = []
if FINAL:
    prod = next(s for s in PT["scenes"] if s["kind"] == "product")
    d = p0 - prod["from"]
    sh = lambda x: r2(x + d)
    q = json.loads(json.dumps(prod))
    q["from"], q["to"] = sh(prod["from"]), sh(prod["to"])
    for g in q["segs"]:
        g["a"], g["b"] = sh(g["a"]), sh(g["b"])
    # (film times wherever they are: a marker held to the end of its piece has no "until")
    for x in q.get("landings", []) + q.get("marks", []):
        for k in ("t", "at", "until"):
            if k in x:
                x[k] = sh(x[k])
    out.append(q)
    # (its lines, "Same night. Same long. With protection." the last of them, ending where the product ends)
    for b in PT["scenes"]:
        if b.get("inside") == "product":
            out.append({**b, "from": sh(b["from"]), "to": sh(b["to"])})
    psfx = [{"t": sh(x["t"]), "k": x["k"]} for x in PT["sfx"] if prod["from"] <= x["t"] < prod["to"]]
    t = q["to"]
else:
    out.append({"id": "pending", "kind": "pending", "from": r2(p0), "to": r2(p0 + PRODUCT_REVIEW_S), "what": "The product: Ankyra on Solana devnet, captured from its own app. In the final cut, about 44 s."})
    t += PRODUCT_REVIEW_S
    out.append({"id": "beat", "kind": "beat", "from": r2(t), "to": r2(t + BEAT_S), "text": "Same night. Same long. With protection.", "under": None, "late": 1})
    t += BEAT_S
shift = t - proof["from"]
for s in scenes_in:
    if s["from"] >= proof["from"] and s.get("inside") != "product":
        s2 = json.loads(json.dumps(s))
        s2["from"], s2["to"] = r2(s["from"] + shift), r2(s["to"] + shift)
        if "keys" in s2:
            s2["keys"] = {k: r2(v + shift) for k, v in s2["keys"].items()}
        out.append(s2)
duration = r2(BASE["duration"] + shift)

cues = {}
for k, v in BASE["cues"].items():
    cues[k] = v if v <= mark["to"] else r2(v + shift)
cues["gecko"] = r2(g0)

sfx = [x for x in BASE["sfx"] if x["t"] < product["from"]]
sfx += [{"t": r2(t0), "k": "whoosh"} for t0 in [mark["to"] + 0.25]]
sfx += [{"t": a, "k": "tick"} for a in rows_at]
sfx += psfx
sfx += [{"t": r2(x["t"] + shift), "k": x["k"]} for x in BASE["sfx"] if x["t"] >= proof["from"]]
sfx.sort(key=lambda x: x["t"])

tl = {
    "note": ("Ankyra cut: the base timeline's structure (film/tools/base-v43.json), Ankyra's mark, CoinGecko's oracle scene, the product from Ankyra's own take on devnet. " if FINAL else "Ankyra review cut: the base timeline's structure (film/tools/base-v43.json), Ankyra's mark, CoinGecko's oracle scene; the product a placeholder until it is captured from Ankyra on devnet. ") + "Written by film/tools/timeline6.py: edit that, not this.",
    "duration": duration,
    "cues": dict(sorted(cues.items(), key=lambda kv: kv[1])),
    "scenes": sorted(out, key=lambda s: s["from"]),
    "clips": BASE["clips"],
    "sfx": sfx,
}
json.dump(tl, open(os.path.join(FILM, "player", "timeline.json"), "w"), indent=1, ensure_ascii=False)
print(f"timeline.json: {duration:.2f} s ({int(duration // 60)}:{duration % 60:05.2f}); CoinGecko scene {g0:.2f}–{g0 + GECKO_S:.2f}; product {p0:.2f}–{t - (0 if FINAL else BEAT_S):.2f} ({'the take' if FINAL else 'placeholder'}); shift {shift:+.2f} s")

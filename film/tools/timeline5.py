# Writes the film's timeline (film/player/timeline.json, or FILM_TL_OUT) with the product from one take: the scenes
# before and after the product, and the product itself. The product is ONE session on ONE new devnet account
# (film/capture/product5.py), and every frame of it was rendered by Chrome at 3840 x 2160 (the holds, the moving bits
# and the camera's moves alike), so no zoom is an enlargement: Chrome's headless screencast sends 1280 x 720 whatever
# the device scale, and the zooms into such a recording enlarge it up to 3.9 times. Its pieces, one story point a
# landing:
#   the sign-in dialog | the ticket column (50 typed, 10x) -> Protect and the liquidation price in one frame (63.xx,
#   the switch, 53.xx, a marker under each) | the cost a day (a marker) | the button and its press -> DONE |
#   the position's liquidation price -> the protection block -> the whole page.
# Between pieces, the lines on paper. With --media, also renders each piece's frames into one video,
# film/player/media/p5-<piece>.mp4 (3840 x 2160, 30 a second), from the capture's own images: no frame enlarged.
#   python3 film/tools/timeline5.py [--media]
import json, math, os, random, re, subprocess, sys
from PIL import Image, ImageChops, ImageStat

HERE = os.path.dirname(os.path.abspath(__file__))
FILM = os.path.dirname(HERE)
P = lambda *a: os.path.join(FILM, *a)
cuts = json.load(open(P("tools", "cuts.json")))
# (the take and where the timeline goes: FILM_CAPTURE names the take's folder under clips/, FILM_TL_OUT the file
#  written; by default captures-v5i and the player's own timeline)
CAP = os.environ.get("FILM_CAPTURE", "captures-v5i")
TL_OUT = os.environ.get("FILM_TL_OUT") or P("player", "timeline.json")
R = json.load(open(P("clips", CAP, "product5-marks.json")))
wall_stills = json.load(open(P("player", "media", "wall3.json")))
r2 = lambda x: round(x, 2)
OW, OH, FPS = 3840, 2160, 30

# ── the film up to the product ─────────────────────────────────────────────────────────────────────────────────────
VOICES = [
    ("clip-shin", "unchained1", ["this Black Friday crash", "in which we saw", "$19 billion", "in liquidation occur"], "Laura Shin · Unchained · 12 Oct 2025"),
    ("clip-qureshi", "unchained2", ["Over 1.6 million", "crypto traders", "were liquidated over that time"], "Haseeb Qureshi, Dragonfly · The Chopping Block · 14 Oct 2025"),
    ("clip-turner", "coinbureau", ["This was the largest", "liquidation event", "in crypto history"], "Coin Bureau · 12 Oct 2025"),
    ("clip-bambra", "coindesk-C19tevnK1Rk", ["It was a mechanical failure."], "Satraj Bambra, Round13 Capital · CoinDesk · 17 Oct 2025"),
    ("clip-bloomberg", "bloomberg21", ["Bitcoin is bouncing back,", "extending its recovery"], "Bloomberg Crypto · Bloomberg Television · 21 Oct 2025"),
]
norm = lambda s: re.sub(r"[^a-z0-9]", "", s.lower().replace("$", "").replace(" million", "million"))


def phrase_times(cid, words_file, phrases):
    c = cuts[cid]
    toks = json.load(open(P("clips", words_file + ".words.json")))["transcription"]
    chars, at = "", []
    for tk in toks:
        a = tk["offsets"]["from"] / 1000
        if c["from"] - 0.4 <= a <= c["to"] + 0.2:
            n = norm(tk["text"])
            chars += n
            at += [a] * len(n)
    out, pos = [], 0
    for i, ph in enumerate(phrases):
        k = chars.find(norm(ph), pos)
        t = c["dur"] * i / len(phrases) if k < 0 else max(0.0, at[k] - c["from"] - 0.06)
        if k >= 0:
            pos = k + len(norm(ph))
        out.append({"t": r2(0.0 if i == 0 else t), "text": ph})
    return out


scenes, sfx, clips = [], [], []
t = 0.0


def beat(text, dur, under=None, late=1, gap=0.0, sound=None, units=None):
    global t
    scenes.append({"id": "beat", "kind": "beat", "from": r2(t), "to": r2(t + dur), "text": text, "under": under, "late": late, **({"units": units} if units else {})})
    if sound:
        sfx.append({"t": r2(t + (0.42 if sound in ("hit", "thud") else 0.0)), "k": sound})
    t += dur + gap


beat("Right trade.", 2.45)
beat("Wrong wick.", 2.85, gap=0.25, sound="hit")
sfx.append({"t": r2(t - 0.06), "k": "whoosh"})
v0 = t
CAPS = json.load(open(P("captions-plan.json"))) if os.path.exists(P("captions-plan.json")) else {}
for cid, words_file, phrases, who in VOICES:
    d = cuts[cid]["dur"]
    # (the clip with its black and white and caption scrims baked in, and the height of its captions:
    #  film/tools/captionfix.py)
    cp = CAPS.get(cid)
    clips.append({"id": cid, "at": r2(t), "dur": d, "phrases": phrase_times(cid, words_file, phrases), "who": who, **({"src": f"{cid}-c", "cap_y": cp["y"]} if cp else {})})
    t += d + 0.1
scenes.append({"id": "voices", "kind": "voices", "from": r2(v0), "to": r2(t - 0.1)})
t += 0.03
beat("And $19 billion was liquidated.", 2.6, late=1, gap=0.25, sound="thud")
W0, WD = t, 6.6
rnd = random.Random(19)
headlines = [
    {"h": "Crypto’s Black Friday: Inside The $19 Billion Market Meltdown", "o": "Forbes · 13 Oct 2025"},
    {"h": "Crypto liquidations near $10 billion in historic drawdown following Trump’s 100% tariffs on China", "o": "The Block · 10 Oct 2025"},
    {"h": "The biggest crypto wipeout was led not by bitcoin, but much smaller tokens", "o": "CNBC · 22 Oct 2025"},
    {"h": "Bitcoin, Ethereum, Dogecoin Down Bad Amid Record $19 Billion in Crypto Liquidations", "o": "Decrypt · Oct 2025"},
]
stills = [{"img": s["file"]} for s in wall_stills]
rnd.shuffle(stills)
items = stills[:]
for k, h in enumerate(headlines):
    items.insert(2 + k * 3, h)
N = len(items)
big = [(150, 120, 700), (1020, 90, 760), (90, 560, 640), (760, 380, 620), (1180, 610, 640), (420, 40, 560), (60, 300, 520)]
cells = [(c, r) for r in range(5) for c in range(6)]
rnd.shuffle(cells)
cards = []
for i, it in enumerate(items):
    at = W0 + 0.15 + (WD - 0.9) * math.sqrt(i / (N - 1))
    if i < len(big):
        x, y, w = big[i]
    else:
        c, r = cells[(i - len(big)) % len(cells)]
        w = rnd.randint(380, 440)
        x = c * 320 + rnd.randint(-40, 10) - 20
        y = r * 216 + rnd.randint(-30, 10) - 10
    cards.append({**it, "at": r2(at), "x": x, "y": y, "w": w, "rot": r2(rnd.uniform(-3.2, 3.2))})
    sfx.append({"t": r2(at), "k": "tick"})
t = W0 + WD
scenes.append({"id": "wall", "kind": "wall", "from": r2(W0), "to": r2(t), "cards": cards})
sfx.append({"t": r2(t), "k": "hit"})
scenes.append({"id": "black", "kind": "black", "from": r2(t), "to": r2(t + 1.2)})
t += 1.2
N0, ND = t, 7.4
scenes.append({"id": "night", "kind": "night", "from": r2(N0), "to": r2(N0 + ND), "keys": {"liq": r2(N0 + 2.6), "back": r2(N0 + 5.0)}})
sfx += [{"t": r2(N0 - 0.05), "k": "whoosh"}, {"t": r2(N0 + 2.6), "k": "hit"}, {"t": r2(N0 + 5.0), "k": "tick"}]
t = N0 + ND
sfx.append({"t": r2(t - 0.05), "k": "whoosh"})
beat("The price came back.", 2.9)
beat("The position didn’t.", 3.1, gap=0.4)
HOLD_END = t
beat("So we put protection", 2.5)
beat("in the same margin account.", 3.4, under="same", gap=0.3)
# (the riser runs through the two answer lines into a hit on the mark, where the launch track starts)
sfx += [{"t": r2(HOLD_END), "k": "riser", "d": r2(t - HOLD_END)}, {"t": r2(t), "k": "hit"}]
scenes.append({"id": "mark", "kind": "mark", "from": r2(t), "to": r2(t + 2.5)})
MARK_AT = t
t += 2.5

# ── the product: pieces of native frames ────────────────────────────────────────────────────────────────────────────
TG, PA, MK = R["targets"], R["paths"], R["marks"]
K = str(R["attempt"])
burst_u0 = lambda n: TG[n]["burst"][0]["u"]
# (the screencast's frame of the settled dialog before any clip of it, as the capture logs it; 47 for a take that does
#  not log it, where frames 31 to 47 are that settled dialog and later frames are drawn by Chrome for a clip)
DIALOG_BACKDROP = R["said"].get("dialog_backdrop_frame", 47)


def burst(name, upto=None, hold_first=0.0, hold_last=0.0):
    """a burst's stills at their own timing (each until the next), up to `upto` (recording seconds), if given. Its first
    and its last still are a state that holds (the panel before an input, the panel after it): the film may show them
    longer than the capture waited (`hold_first`, `hold_last` seconds more)"""
    shots = [s for s in TG[name]["burst"] if upto is None or s["u"] < upto]
    out = [["img", s["file"], (shots[i + 1]["u"] - s["u"]) if i + 1 < len(shots) else 1 / FPS] for i, s in enumerate(shots)]
    out[0][2] += hold_first
    out[-1][2] += hold_last
    return [tuple(x) for x in out]


def end_u(name, upto=None):
    shots = [s for s in TG[name]["burst"] if upto is None or s["u"] < upto]
    return shots[-1]["u"] + 1 / FPS


def move(name):
    """a camera move: one frame per 1/30 s (its first frame is the frame before it, already on screen)"""
    return [("img", s["file"], 1 / FPS) for s in PA[name]["shots"][1:]]


still = lambda f, d: [("img", f, d)]
xf = lambda d: [("xf", None, d)]


def requote_at(name, press_u):
    """the first still of the button's burst, after the press, where the rows above the button changed (the ticket
    quoting a second order once the first is open): the film leaves the burst before it"""
    shots = TG[name]["burst"]
    before = [s for s in shots if s["u"] <= press_u]
    ref = Image.open(before[-1]["file"]).convert("L").resize((480, 270))
    for s in shots:
        if s["u"] <= press_u:
            continue
        im = Image.open(s["file"]).convert("L").resize((480, 270))
        if ImageStat.Stat(ImageChops.difference(im.crop((0, 0, 480, 120)), ref.crop((0, 0, 480, 120)))).mean[0] > 0.6:
            return s["u"]
    return None


def part(figs, key, pred):
    row = next(f for f in figs if f["key"] == key)
    return next(q for q in row["parts"] if pred(q["text"]))


def to_frame(rect, frame, gap=1.5, h=1.5):
    """a marker under a text (window CSS pixels) in a landed frame's own pixels (3840 across): 1.5 CSS pixels below
    it and 1.5 thick"""
    L, T_, W = frame
    k = OW / W
    return [r2((rect[0] - L) * k), r2((rect[1] - T_) * k), r2(rect[2] * k), r2(rect[3] * k), r2(gap * k), r2(h * k)]


fig_off = TG[f"moment{K}"]["land"]["figs"]
fig_on = TG[f"moment{K}"]["done"]["figs"]
num = lambda x: re.fullmatch(r"[\d.,]+", x) is not None
liq_off, liq_on = part(fig_off, "Liquidation price", num), part(fig_on, "Liquidation price", num)
cost_figs = TG[f"cost{K}"]["land"]["figs"]
cost_day = part(cost_figs, "Protection cost", lambda x: x.endswith("a day"))
PER_DAY = cost_day["text"].replace(" a day", "")
press_u = MK["press"]
cut_u = requote_at(f"button{K}", press_u)
flip_u = MK[f"moment{K}:click"]

# (the film's holds, at least: 1.6 s on the ticket after 10x; Protect off 1.7 s, then on 2.4 s; the button 0.95 s before
#  the press. The capture may wait less: the less time from 10x to the press, the less the quote can move)
H_TICKET = max(0.0, 1.6 - (end_u(f"ticket{K}") - MK[f"ticket{K}:click"]))
H_OFF = max(0.0, 1.7 - (flip_u - burst_u0(f"moment{K}")))
H_ON = max(0.0, 2.4 - (end_u(f"moment{K}") - flip_u))
H_PRESS = max(0.0, 0.95 - (press_u - burst_u0(f"button{K}")))
PIECES = {
    "signin": still(PA["full-a"]["file"], 0.9) + xf(0.3) + still(PA["full-a-dialog"]["file"], 0.6) + move("in-dialog")
    + still(TG["dialog"]["land"]["still"]["file"], 2.4) + move("out-dialog") + still(PA["out-dialog"]["shots"][-1]["file"], 0.25),
    "ticket": still(PA[f"full-b{K}"]["file"], 1.0) + move(f"in-ticket{K}") + burst(f"ticket{K}", hold_last=H_TICKET) + move(f"ticket-moment{K}") + burst(f"moment{K}", hold_first=H_OFF, hold_last=H_ON),
    "cost": still(TG[f"cost{K}"]["land"]["still"]["file"], 2.5),
    "button": burst(f"button{K}", upto=cut_u, hold_first=H_PRESS) + xf(0.3) + still(TG["done"]["land"]["still"]["file"], 2.4),
    "portfolio": still(TG["position"]["land"]["still"]["file"], 2.4) + move("position-protblock") + still(TG["protblock"]["land"]["still"]["file"], 2.4)
    + move("out-portfolio") + still(PA["out-portfolio"]["shots"][-1]["file"], 0.7),
}
DIALOG_FILES = {PA["full-a-dialog"]["file"], TG["dialog"]["land"]["still"]["file"]} | {s["file"] for n in ("in-dialog", "out-dialog") for s in PA[n]["shots"]}
FRAME_OF = {TG["dialog"]["land"]["still"]["file"]: TG["dialog"]["frame"], PA["full-a-dialog"]["file"]: [0.0, 0.0, 1280.0]}
for n in ("in-dialog", "out-dialog"):
    for s in PA[n]["shots"]:
        FRAME_OF[s["file"]] = s["frame"]
dur = lambda items: sum(d for _, _, d in items)


def at_in(piece, upto_file):
    """seconds into a piece where an image first shows"""
    acc = 0.0
    for kind, f, d in PIECES[piece]:
        if f == upto_file:
            return acc
        acc += d
    raise KeyError(upto_file)


# (the moment: where its burst starts in the piece, and where the switch flips)
m0 = at_in("ticket", TG[f"moment{K}"]["burst"][0]["file"])
m_flip = m0 + H_OFF + flip_u - burst_u0(f"moment{K}")
c0 = 0.0
MF, CF = TG[f"moment{K}"]["frame"], TG[f"cost{K}"]["frame"]
piece_marks = {
    "ticket": [{"rect": to_frame(liq_off["rect"], MF), "text": liq_off["text"], "at": m0 + 0.45, "until": m_flip},
               {"rect": to_frame(liq_on["rect"], MF), "text": liq_on["text"], "at": m_flip + 0.35}],
    "cost": [{"rect": to_frame(cost_day["rect"], CF), "text": cost_day["text"], "at": c0 + 0.35}],
}
plan = [
    ("seg", "signin"),
    ("seg", "ticket"),
    ("beat", ("Your liquidation price moves away.", 2.4, "moves away.", ["Your", "liquidation", "price", "moves away."])),
    ("seg", "cost"),
    ("beat", (f"For {PER_DAY} a day.", 2.0, None, None)),
    ("seg", "button"),
    ("beat", ("One signature.", 1.6, None, None)),
    ("beat", ("Perp and protection, one margin account.", 2.4, None, None)),
    ("seg", "portfolio"),
    ("beat", ("Same night. Same long. With protection.", 2.4, None, None)),
]
P0 = t
segs, marks, landings = [], [], []
for kind, item in plan:
    if kind == "beat":
        text, d, under, units = item
        scenes.append({"id": "beat", "kind": "beat", "from": r2(t), "to": r2(t + d), "text": text, "under": under, "late": 1, "inside": "product", **({"units": units} if units else {})})
        t += d
        continue
    d = dur(PIECES[item])
    seg = {"src": f"p5-{item}", "name": item, "in": 0.0, "out": r2(d), "cam": [[0.0, 0.0, 0.0, OW], [r2(d), 0.0, 0.0, OW]], "a": r2(t), "b": r2(t + d), "player": "A", "fade": 0.0, "paper": "#f6f5f1"}
    for m in piece_marks.get(item, []):
        marks.append({"seg": len(segs), "rect": m["rect"][:4], "gap": m["rect"][4], "h": m["rect"][5], "text": m["text"], "at": r2(t + m["at"]), **({"until": r2(t + m["until"])} if "until" in m else {})})
    segs.append(seg)
    t += d
by = {s_["name"]: s_ for s_ in segs}


def landing(target, piece, f, d_hold, still_file=None, changes=None):
    """a landing: the film time its frame is on screen, unchanged, and what it must hold"""
    a = by[piece]["a"] + at_in(piece, f)
    tg = TG[target]
    landings.append({"target": target, "t": r2(a + 0.05), "until": r2(a + d_hold - 0.05), "frame": tg["frame"], "pad": tg["pad"], "full": tg["full"],
                     "still": still_file or f, "rect": tg["land"]["rect"], "changes": changes or tg["land"].get("changes", [])})


landing("dialog", "signin", TG["dialog"]["land"]["still"]["file"], 2.4)
tb = TG[f"ticket{K}"]["burst"]
landing(f"ticket{K}", "ticket", tb[0]["file"], dur(burst(f"ticket{K}", hold_last=H_TICKET)), still_file=tb[-1]["file"])
mb = TG[f"moment{K}"]["burst"]
landing(f"moment{K}", "ticket", mb[0]["file"], dur(burst(f"moment{K}", hold_first=H_OFF, hold_last=H_ON)), still_file=mb[-1]["file"])
landing(f"cost{K}", "cost", TG[f"cost{K}"]["land"]["still"]["file"], 2.5)
bb = [s for s in TG[f"button{K}"]["burst"] if cut_u is None or s["u"] < cut_u]
landing(f"button{K}", "button", bb[0]["file"], dur(burst(f"button{K}", upto=cut_u, hold_first=H_PRESS)), still_file=bb[-1]["file"])
landing("done", "button", TG["done"]["land"]["still"]["file"], 2.4)
landing("position", "portfolio", TG["position"]["land"]["still"]["file"], 2.4)
landing("protblock", "portfolio", TG["protblock"]["land"]["still"]["file"], 2.4)
# ── the cursor ─────────────────────────────────────────────────────────────────────────────────────────────────────
# A vector cursor over the product's frames, placed in the page's own coordinates and taken through the same camera
# (each video frame's own frame), so it stays on what it points at through every zoom and pan. It travels on eased
# curves, arrives about a third of a second before each action and rests, and clicks on the frame where the recorded
# page reacts (a dip, a ring, the click sound); after a click it drifts off the figure that changes. The player only
# replays its track (60 samples a second, in the stage's pixels); film/tools/check5.py checks it.
FRAME_AT = {}
for p_ in PA.values():
    if p_["kind"] == "still":
        FRAME_AT[p_["file"]] = p_["frame"]
    else:
        for s_ in p_["shots"]:
            FRAME_AT[s_["file"]] = s_["frame"]
for tg_ in TG.values():
    if "frame" in tg_:
        for s_ in tg_.get("burst", []):
            FRAME_AT[s_["file"]] = tg_["frame"]
        for ph in ("land", "done"):
            if ph in tg_ and "still" in tg_[ph]:
                FRAME_AT[tg_[ph]["still"]["file"]] = tg_["frame"]
TL_OF = {}
for name, items in PIECES.items():
    acc, out = 0.0, []
    for kind, f, d in items:
        out.append((acc, acc + d, f))
        acc += d
    TL_OF[name] = out


def frame_at(piece, tau):
    """the frame the piece's video shows at tau (its frame of that 1/30 s; a crossfade: the image before it), and
    the index of that image in the piece"""
    tq = math.floor(tau * FPS + 1e-6) / FPS
    items = TL_OF[piece]
    for i, (a, b, f) in enumerate(items):
        if a <= tq < b:
            return FRAME_AT[f if f is not None else items[i - 1][2]], i
    return FRAME_AT[items[-1][2]], len(items) - 1


def changes_in(name, rect, after_u=None):
    """the burst's stills where the element's own pixels change from the still before (what the page did on screen),
    as recording times; `after_u`: only after that moment"""
    tg_ = TG[name]
    L, T_, W = tg_["frame"]
    k = OW / W
    box = (int((rect[0] - L) * k), int((rect[1] - T_) * k), int((rect[0] + rect[2] - L) * k), int((rect[1] + rect[3] - T_) * k))
    prev, out = None, []
    for s_ in tg_["burst"]:
        im = Image.open(s_["file"]).convert("L").crop(box)
        im = im.resize((max(1, im.size[0] // 4), max(1, im.size[1] // 4)))
        if prev is not None and (after_u is None or s_["u"] > after_u):
            moved = ImageStat.Stat(ImageChops.difference(im, prev).point(lambda v: 255 if v > 40 else 0)).mean[0] / 255
            if moved > 0.003:
                out.append(s_)
        prev = im
    return out


def film_t(piece, f):
    return by[piece]["a"] + at_in(piece, f)


ease3 = lambda u: 4 * u ** 3 if u < 0.5 else 1 - (-2 * u + 2) ** 3 / 2
out3 = lambda u: 1 - (1 - min(1.0, max(0.0, u))) ** 3


class Path:
    """where the cursor is (window CSS pixels) at each moment of a piece: still between moves; each move a curve bowed
    to one side by `bend` of its length, eased in and out"""

    def __init__(self, start):
        self.start, self.moves = start, []

    def move(self, t0, t1, to, bend=0.16):
        p0 = self.moves[-1][3] if self.moves else self.start
        self.moves.append((t0, t1, p0, to, bend))

    def at(self, tau):
        p = self.start
        for t0, t1, p0, p1, bend in self.moves:
            if tau < t0:
                return p
            if tau < t1:
                u = ease3((tau - t0) / (t1 - t0))
                mx, my = (p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2
                cx, cy = mx - (p1[1] - p0[1]) * bend, my + (p1[0] - p0[0]) * bend
                return ((1 - u) ** 2 * p0[0] + 2 * (1 - u) * u * cx + u ** 2 * p1[0], (1 - u) ** 2 * p0[1] + 2 * (1 - u) * u * cy + u ** 2 * p1[1])
            p = p1
        return p


ARRIVE, TRAVEL = 0.33, 0.55  # (arrives this long before an action; a move takes about this long)
ARROW_BOX, HAND_BOX = (-1.0, -1.0, 14.0, 22.0), (-6.5, -1.0, 18.0, 24.0)  # (the shapes' boxes around the point, CSS px)
clickable = lambda atoms: [a[:4] for a in atoms if a[4] in ("button", "a", "input")]
mid = lambda r, fx=0.5, fy=0.5: (r[0] + r[2] * fx, r[1] + r[3] * fy)


def track(piece, path, clicks, hover, fade=None):
    """the cursor's track in the stage's pixels, 60 a second: [tau, x, y, scale, hand, opacity, ring x, y, r, w, o]"""
    out = []
    for i in range(int(dur(PIECES[piece]) * 60) + 1):
        tau = i / 60
        fr, _ = frame_at(piece, tau)
        k = 1920 / fr[2]
        x, y = path.at(tau)
        dip, ring = 1.0, [0, 0, 0, 0, 0]
        for tc, (cx, cy) in clicks:
            if tc <= tau < tc + 0.14:
                dip = min(dip, 1 - 0.1 * math.sin(math.pi * (tau - tc) / 0.14))
            if tc <= tau < tc + 0.45:
                u = (tau - tc) / 0.45
                ring = [(cx - fr[0]) * k, (cy - fr[1]) * k, (5 + 15 * out3(u)) * k, 1.5 * k, 0.35 * (1 - u)]
        hand = any(r[0] <= x <= r[0] + r[2] and r[1] <= y <= r[1] + r[3] for r in hover)
        out.append([round(tau, 4), round((x - fr[0]) * k, 2), round((y - fr[1]) * k, 2), round(k * dip, 4), int(hand), round(fade(tau) if fade else 1.0, 3), *[round(v, 2) for v in ring]])
    return out


def guard(piece, f_from, f_to, rect, what):
    """a figure the cursor must never cover, while that image is on screen (stage pixels)"""
    fr = FRAME_AT[f_from]
    k = 1920 / fr[2]
    return {"from": r2(at_in(piece, f_from)), "to": r2(at_in(piece, f_to) + [d for _, f, d in PIECES[piece] if f == f_to][0]), "box": [r2((rect[0] - fr[0]) * k), r2((rect[1] - fr[1]) * k), r2(rect[2] * k), r2(rect[3] * k)], "what": what}


tl = lambda piece, f: at_in(piece, f)
# the sign-in: from the page to "Sign in"; the click as the dialog comes in (the crossfade); then off to the right
sign_in = next(a[:4] for a in TG["dialog"]["land"]["atoms"] if a[4] == "button" and a[0] > 1100 and 40 < a[1] < 64)
p_si = Path((960.0, 330.0))
t_si = tl("signin", PA["full-a-dialog"]["file"]) - 0.3  # (the crossfade's start: the dialog begins to show)
p_si.move(0.1, t_si - ARRIVE, mid(sign_in, 0.45, 0.55), bend=-0.18)
p_si.move(t_si + 0.25, t_si + 0.75, (1240.0, 150.0), bend=0.12)
hover_si = clickable(TG["dialog"]["land"]["atoms"])
CLICKS = {"signin": [(t_si, mid(sign_in, 0.45, 0.55))]}
# the ticket: from the page to AMOUNT (the click where the field takes focus; the typing); to 10x; to Protect's switch
amt_r, ten_r = TG[f"ticket{K}"]["land"]["changes"]
sw_r, liq_r = TG[f"moment{K}"]["land"]["changes"]
typing = changes_in(f"ticket{K}", amt_r)
ten = changes_in(f"ticket{K}", ten_r, after_u=MK[f"ticket{K}:click"] - 0.05)[0]
flip = changes_in(f"moment{K}", sw_r, after_u=MK[f"moment{K}:click"] - 0.05)[0]
t_amt, t_ten, t_flip = tl("ticket", typing[0]["file"]), tl("ticket", ten["file"]), tl("ticket", flip["file"])
p_tk = Path((640.0, 560.0))
amt_pt, ten_pt, sw_pt = mid(amt_r, 0.74, 0.52), mid(ten_r, 0.5, 0.58), mid(sw_r, 0.5, 0.55)
p_tk.move(t_amt - ARRIVE - 0.85, t_amt - ARRIVE, amt_pt, bend=0.14)
p_tk.move(t_ten - ARRIVE - TRAVEL, t_ten - ARRIVE, ten_pt, bend=-0.2)
rest_tk = (ten_r[0] + ten_r[2] + 22, ten_r[1] + ten_r[3] + 16)
p_tk.move(t_ten + 0.22, t_ten + 0.7, rest_tk, bend=0.15)
p_tk.move(t_flip - ARRIVE - TRAVEL, t_flip - ARRIVE, sw_pt, bend=-0.16)
p_tk.move(t_flip + 0.22, t_flip + 0.75, (sw_r[0] + sw_r[2] + 26, sw_r[1] + sw_r[3] + 34), bend=0.14)
hover_tk = clickable(TG[f"ticket{K}"]["land"]["atoms"] + TG[f"moment{K}"]["land"]["atoms"])
CLICKS["ticket"] = [(t_amt, amt_pt), (t_ten, ten_pt), (t_flip, sw_pt)]
# the button: to "Open long with protection", the click as it turns to "Opening"; then off; gone with the crossfade
btn_r = TG[f"button{K}"]["land"]["changes"][0]
press = changes_in(f"button{K}", btn_r, after_u=press_u - 0.05)[0]
t_press = tl("button", press["file"])
btn_pt = mid(btn_r, 0.62, 0.5)
p_bt = Path((btn_r[0] + btn_r[2] + 26, btn_r[1] + btn_r[3] * 0.5 + 34))  # (to the button's right, below its middle)
p_bt.move(max(0.05, t_press - ARRIVE - TRAVEL), t_press - ARRIVE, btn_pt, bend=0.12)
p_bt.move(t_press + 0.22, t_press + 0.75, (btn_r[0] + btn_r[2] + 24, btn_r[1] + btn_r[3] + 58), bend=0.14)
xf_bt = next(a for a, b, f in TL_OF["button"] if f is None)
fade_bt = lambda tau: 1.0 - min(1.0, max(0.0, (tau - xf_bt) / 0.25))
hover_bt = clickable(TG[f"button{K}"]["land"]["atoms"])
CLICKS["button"] = [(t_press, btn_pt)]
by["signin"]["cursor"] = track("signin", p_si, CLICKS["signin"], hover_si)
by["ticket"]["cursor"] = track("ticket", p_tk, CLICKS["ticket"], hover_tk)
by["button"]["cursor"] = track("button", p_bt, CLICKS["button"], hover_bt, fade=fade_bt)
# what it must never cover: the liquidation price before and after, the cost a day, DONE; and the typed amount
mb0, mb1 = TG[f"moment{K}"]["burst"][0]["file"], TG[f"moment{K}"]["burst"][-1]["file"]
cost_on = part(fig_on, "Protection cost", lambda x: x.endswith("a day"))
by["ticket"]["guard"] = [guard("ticket", mb0, flip["file"], liq_off["rect"], liq_off["text"]), guard("ticket", flip["file"], mb1, liq_on["rect"], liq_on["text"]),
                         guard("ticket", flip["file"], mb1, cost_on["rect"], cost_on["text"]),
                         guard("ticket", typing[0]["file"], TG[f"ticket{K}"]["burst"][-1]["file"], [amt_r[0], amt_r[1], amt_r[2] * 0.4, amt_r[3]], "the amount typed")]
done_f = TG["done"]["land"]["still"]["file"]
by["button"]["guard"] = [guard("button", done_f, done_f, TG["done"]["land"]["rect"], "DONE · Position and protection opened.")]
sfx += [{"t": r2(P0 - 0.05), "k": "whoosh"}]
sfx += [{"t": r2(by[pc]["a"] + tc), "k": "click"} for pc, cl in CLICKS.items() for tc, _ in cl]
sfx += [{"t": r2(film_t("ticket", s_["file"])), "k": "tick"} for s_ in typing[1:]]
sfx += [{"t": r2(film_t("button", done_f)), "k": "tick"}]
sfx += [{"t": m["at"], "k": "tick"} for m in marks]
print(f"cursor: sign in at {by['signin']['a'] + t_si:.2f}; AMOUNT {by['ticket']['a'] + t_amt:.2f} (typing {len(typing) - 1} more changes); 10x {by['ticket']['a'] + t_ten:.2f}; Protect {by['ticket']['a'] + t_flip:.2f}; press {by['button']['a'] + t_press:.2f}")
scenes.append({"id": "product", "kind": "product", "from": r2(P0), "to": r2(t), "segs": segs, "landings": landings, "marks": marks, "rec": [OW, OH]})

# the proof, "Built on Solana.", the end card
sfx.append({"t": r2(t - 0.05), "k": "whoosh"})
scenes.append({"id": "proof", "kind": "proof", "from": r2(t), "to": r2(t + 6.5), "keys": {"result": r2(t + 4.8)}})
sfx.append({"t": r2(t + 4.8), "k": "tick"})
LIFT = t
t += 6.5
scenes.append({"id": "built", "kind": "built", "from": r2(t), "to": r2(t + 3.6)})
RESOLVE = t
t += 3.6
scenes.append({"id": "end", "kind": "end", "from": r2(t), "to": r2(t + 5.1), "keys": {"tag": r2(t + 1.3)}})
sfx.append({"t": r2(t), "k": "thud"})
t += 5.1
wall = next(s for s in scenes if s["id"] == "wall")
night = next(s for s in scenes if s["id"] == "night")
cues = {"open": 0, "pulse": wall["from"], "build": night["from"], "hold": night["to"], "warm": r2(HOLD_END), "mark": r2(MARK_AT), "lift": r2(LIFT), "result": r2(LIFT + 4.8), "resolve": r2(RESOLVE), "endcard": r2(RESOLVE + 3.6), "end": r2(t)}
TL = {"note": "The film with the product from one take: a zoom on each story point, every frame in native pixels. Written by film/tools/timeline5.py: edit that, not this.",
      "duration": r2(t), "cues": cues, "scenes": scenes, "clips": clips, "sfx": sorted(sfx, key=lambda e: e["t"])}
json.dump(TL, open(TL_OUT, "w"), ensure_ascii=False, indent=1)
print(f"duration {t:.2f} s; product {P0:.2f}–{LIFT:.2f} ({LIFT - P0:.1f} s); per day on screen: {PER_DAY}; button burst cut at {cut_u} (press {press_u})")
for s_ in segs:
    print(f"  {s_['name']:9s} {s_['a']:6.2f}–{s_['b']:6.2f} ({s_['b'] - s_['a']:4.2f} s)")
for l in landings:
    print(f"  {l['target']:9s} t={l['t']:6.2f}–{l['until']:6.2f}  zoom {1280 / l['frame'][2]:4.2f}  padding x {l['pad'][0] * 100:4.1f}% y {l['pad'][1] * 100:4.1f}%{'  FULL' if l['full'] else ''}")


# ── the media: each piece's frames into one video, no frame enlarged ───────────────────────────────────────────────
def fit(im):
    """a render a few pixels short of 3840 x 2160 (the clip's rounding) padded with its own edge, not resampled"""
    im = im.convert("RGB")
    if im.size == (OW, OH):
        return im
    if not (OW - 8 <= im.size[0] <= OW and OH - 8 <= im.size[1] <= OH):  # (Chrome rounds the clip to its own pixels)
        raise ValueError(f"not a native frame: {im.size}")
    out = Image.new("RGB", (OW, OH))
    out.paste(im, (0, 0))
    if im.size[0] < OW:
        out.paste(im.crop((im.size[0] - 1, 0, im.size[0], im.size[1])).resize((OW - im.size[0], im.size[1])), (im.size[0], 0))
    if im.size[1] < OH:
        out.paste(out.crop((0, im.size[1] - 1, OW, im.size[1])).resize((OW, OH - im.size[1])), (0, im.size[1]))
    return out


BACKDROP = None


def load(f):
    """an image of the piece; the sign-in dialog's frames get the backdrop as the page drew it (blurred) from the
    screencast's clean frame, around the dialog itself as rendered (the capture's own image of the dialog is a frame
    Chrome drew for a clip)"""
    global BACKDROP
    im = Image.open(f)
    if f not in DIALOG_FILES:
        return fit(im)
    if BACKDROP is None:
        BACKDROP = Image.open(os.path.join(R["frames_dir"], "wide", f"{DIALOG_BACKDROP:05d}.jpg")).convert("RGB")
    fr, card = FRAME_OF[f], R["said"]["dialog_rect"]
    k0 = BACKDROP.size[0] / 1280
    soft = BACKDROP.crop(tuple(round(v * k0) for v in (fr[0], fr[1], fr[0] + fr[2], fr[1] + fr[2] * 9 / 16))).resize((OW, OH), Image.LANCZOS)
    sharp = fit(im)
    k = OW / fr[2]
    box = (max(0, int((card[0] - fr[0]) * k) - 1), max(0, int((card[1] - fr[1]) * k) - 1), min(OW, int((card[0] + card[2] - fr[0]) * k) + 2), min(OH, int((card[1] + card[3] - fr[1]) * k) + 2))
    if box[2] > box[0] and box[3] > box[1]:
        soft.paste(sharp.crop(box), box[:2])
    return soft


def encode(name, d):
    """the piece's frames (JPEG: full range, BT.601) into standard web video: limited range, BT.709, tagged so (a
    full-range stream is shown stretched by the browser: paper 246 became 255, ink 23 became 8). Two sizes: the frames
    as rendered, 3840 x 2160 (the final film, large screens); and 2560 x 1440 for a phone or a tablet, which shows the
    film 2,600 pixels across or less (a phone's browser shrinking 3840 to its 2,080 softens it; 1080p measured softer
    still, film/tools/check5.py)"""
    for suffix, w, crf in (("", 3840, 14), ("@2560", 2560, 15)):
        dst = P("player", "media", f"p5-{name}{suffix}.mp4")
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", os.path.join(d, "list.ffconcat"), "-fps_mode", "cfr", "-r", str(FPS),
                        "-vf", f"scale={w}:{w * 9 // 16}:in_range=pc:out_range=tv:in_color_matrix=bt601:out_color_matrix=bt709:flags=lanczos,format=yuv420p",
                        "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
                        "-c:v", "libx264", "-preset", "slow", "-crf", str(crf), "-g", str(FPS), "-movflags", "+faststart", dst], check=True)
    return P("player", "media", f"p5-{name}.mp4")


if "--encode" in sys.argv:  # (the pieces' frames as they are: encode only)
    for name in PIECES:
        print(name, encode(name, P("clips", CAP, "pieces", name)))

if "--media" in sys.argv:
    tmp = P("clips", CAP, "pieces")
    os.makedirs(tmp, exist_ok=True)
    for name, items in PIECES.items():
        d = os.path.join(tmp, name)
        os.makedirs(d, exist_ok=True)
        for f in os.listdir(d):
            os.remove(os.path.join(d, f))
        lst, n, prev = [], 0, None
        for i, (kind, f, du) in enumerate(items):
            if kind == "xf":
                nxt = load(items[i + 1][1])
                steps = max(1, round(du * FPS))
                for j in range(1, steps + 1):
                    p = os.path.join(d, f"{n:05d}.jpg")
                    Image.blend(prev, nxt, j / (steps + 1)).save(p, quality=97, subsampling=0)
                    lst.append((p, 1 / FPS))
                    n += 1
                continue
            im = load(f)
            p = os.path.join(d, f"{n:05d}.jpg")  # (one format for the whole list: the reader takes its decoder from the first)
            im.save(p, quality=97, subsampling=0)
            lst.append((p, du))
            n += 1
            prev = im
        with open(os.path.join(d, "list.ffconcat"), "w") as fh:
            fh.write("ffconcat version 1.0\n")
            for p, du in lst:
                fh.write(f"file '{os.path.basename(p)}'\nduration {du:.5f}\n")
            fh.write(f"file '{os.path.basename(lst[-1][0])}'\n")
        dst = encode(name, d)
        got = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", dst], capture_output=True, text=True).stdout)
        print(f"  {name}: {len(lst)} images, {dur(items):.2f} s planned, {got:.2f} s encoded, {os.path.getsize(dst) / 1e6:.1f} MB")

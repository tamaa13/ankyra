# The film's product move, captured so that each zoom lands on its story point and stays sharp: every frame the film
# shows is rendered by Chrome at full resolution, never enlarged. ONE continuous session on ONE new devnet account,
# production, headless and muted:
#   - the wide recording: Chrome's screencast at device scale 3 (1280 x 720 CSS pixels = 3840 x 2160), each frame
#     with its scroll offset;
#   - at every landing the frame is solved on the spot from the page's DOM boxes (film/tools/framesolve.py) and that
#     region is rendered by Chrome itself at full resolution: a clipped screenshot at scale 3840 / width, native
#     3840 x 2160 pixels, not an enlargement. A PNG still for a hold; a rapid series of them (a "burst") for the
#     moving bits: 50 typed and 10x; Protect switched on and the liquidation price changing; the press;
#   - (a clipped screenshot at that scale does not draw the sign-in dialog's backdrop blur: its still is the dialog
#     from the sharp render on the backdrop from a render at the page's own scale, which does draw it)
#   - the story points, one landing each: the sign-in dialog; the ticket column without the header bar
#     (50 typed, 10x); Protect and the liquidation price in one frame (Protect off for 1.7 s, the switch, 2.4 s on);
#     the cost a day; the button and its press; DONE; on Portfolio the position's result and liquidation, and the
#     protection block. Any scroll happens while a still covers the frame, never while the camera moves;
#   - one quote on screen from 10x to the press: the whole order panel's text is read every 100 ms over that stretch,
#     and the only change allowed is Protect's own, in the 0.6 s after the switch. Anything else (a re-quote) and the
#     order is not placed: the ticket is reset off camera and the stretch done again (the film uses the clean one).
#   python3 film/capture/product5.py <new-profile> <out-dir> <frames-dir> <sol-perp> <sol-oracle> <outcomes.json>
import asyncio, base64, io, json, math, os, re, subprocess, sys, time, urllib.request
from PIL import Image
from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "tools"))
from framesolve import GAP as EDGE, HEADER, VH, solve  # noqa: E402  (the frame's edge clearance; GAP below is time)

# (the app and the RPC from the environment: a local devnet build of the app before it is deployed, and Ankyra's own
#  RPC; the URL may hold a key, so it is never printed)
BASE = os.environ.get("FILM_BASE", "https://ankyra.vercel.app").rstrip("/")
VIEW, DSF, OUTW = {"width": 1280, "height": 720}, 3, 3840
RPC = os.environ.get("FILM_RPC", "https://api.devnet.solana.com")
profile, out, frames_dir, perp_market, sol_oracle, outcomes_file = sys.argv[1:7]
OUTCOMES = json.load(open(outcomes_file))
if os.path.exists(profile) and os.listdir(profile):
    sys.exit("the profile must be new (one session on one new account): " + profile)
os.makedirs(out, exist_ok=True)
SRC4 = open(os.path.join(HERE, "product4.py")).read()
grab = lambda name: SRC4.split(f'{name} = """', 1)[1].split('"""', 1)[0]
ATOMS, FIGS, LCA, DONE_ROW = grab("ATOMS"), grab("FIGS"), grab("LCA"), grab("DONE_ROW")
MOVE, XF = 1.15, 0.15  # the camera's move in the film, and the crossfade between a still and the recording
GAP = MOVE + XF + 0.25  # recording time between a hold's end and the next landing (the film's move runs inside it)
ATTEMPTS = 6
ORDER_TEXT = "() => (document.querySelector('section[aria-label=Order]')?.innerText ?? '').split('\\n').join(' | ')"
FULLF = [0.0, 0.0, 1280.0]
ease = lambda u: 4 * u ** 3 if u < 0.5 else 1 - (-2 * u + 2) ** 3 / 2  # (the player's camera easing)


def rpc(method, params):
    # (the public RPC refuses bursts, and the app reads through it at the same moments: every refusal is waited out
    #  with a growing pause, about 25 s in all, alternating with the app's own proxy. Snapshots run beside the
    #  recording, so the wait never holds the take; each says when it was answered)
    pauses = [1.0, 1.5, 2.5, 4.0, 6.0, 9.0]
    for k, url in enumerate((RPC, BASE + "/api/rpc", RPC, BASE + "/api/rpc", RPC, BASE + "/api/rpc", RPC)):
        try:
            body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
            req = urllib.request.Request(url, data=body, headers={"content-type": "application/json", "user-agent": "film-check"})
            res = json.load(urllib.request.urlopen(req, timeout=20))
            if "result" in res:
                return res["result"], url
        except Exception:  # noqa: BLE001
            pass
        if k < len(pauses):
            time.sleep(pauses[k])
    return None, None


def snap_account(addr):
    r, url = rpc("getAccountInfo", [addr, {"encoding": "base64", "commitment": "confirmed"}])
    return {"slot": r["context"]["slot"], "data": r["value"]["data"][0], "at": time.time(), "via": url} if r else {"error": "no answer", "at": time.time()}


def snap_many(addrs):
    r, url = rpc("getMultipleAccounts", [addrs, {"encoding": "base64", "commitment": "confirmed"}])
    return {"slot": r["context"]["slot"], "at": time.time(), "via": url, "accounts": {a: (v["data"][0] if v else None) for a, v in zip(addrs, r["value"])}} if r else {"error": "no answer"}


class Session:
    def __init__(self, ctx, pg):
        self.ctx, self.pg = ctx, pg
        self.dir = frames_dir
        for sub in ("wide", "regions"):
            os.makedirs(os.path.join(self.dir, sub), exist_ok=True)
        for f in os.listdir(os.path.join(self.dir, "wide")):
            os.remove(os.path.join(self.dir, "wide", f))
        self.ts, self.scrolls, self.marks, self.targets, self.said, self.oracle = [], [], {}, {}, {}, {}
        self.watches, self.bursts, self.scroll_log, self.paths = [], {}, [], {}

    async def start(self):
        self.cast = await self.ctx.new_cdp_session(self.pg)
        self.shot = await self.ctx.new_cdp_session(self.pg)
        self.cast.on("Page.screencastFrame", self.frame)
        await self.cast.send("Page.startScreencast", {"format": "jpeg", "quality": 90, "maxWidth": OUTW, "maxHeight": 2160, "everyNthFrame": 1})

    def frame(self, ev):
        with open(os.path.join(self.dir, "wide", f"{len(self.ts):05d}.jpg"), "wb") as f:
            f.write(base64.b64decode(ev["data"]))
        md = ev["metadata"]
        self.ts.append(md["timestamp"])
        self.scrolls.append([round(md.get("scrollOffsetX", 0), 2), round(md.get("scrollOffsetY", 0), 2)])
        asyncio.ensure_future(self.cast.send("Page.screencastFrameAck", {"sessionId": ev["sessionId"]}))

    def mark(self, k):
        self.marks[k] = time.time()

    async def scroll(self):
        return await self.pg.evaluate("[scrollX, scrollY]")

    async def clip(self, frame, scale=None, fmt="png", sxy=None):
        """the frame (window coordinates) rendered by Chrome at `scale` (default: 3840 pixels across); a clip takes
        page coordinates (checked: the same pixels as Playwright's own screenshot of the window)"""
        L, T, W = frame
        sx, sy = sxy if sxy else await self.scroll()
        p = {"format": fmt, "clip": {"x": L + sx, "y": T + sy, "width": W, "height": W * 9 / 16, "scale": scale or OUTW / W}, "captureBeyondViewport": False}
        if fmt == "jpeg":
            p["quality"] = 95
        return base64.b64decode((await self.shot.send("Page.captureScreenshot", p))["data"])

    async def land(self, name, target_rect, phase="land", no_header=True, scrolled=True, excl=(), over_bottom=0.0, region=None, changes=None, also=None):
        """log the moment: the target's DOM box, every box on screen, the order panel's figures, the scroll; on
        landing, solve the frame and render the region: `region` = "still" (one PNG) or "burst" (stills until
        stop_burst). `changes`: the boxes of what changes on screen in this landing (the landing check asserts them).
        `also`: (the target's box, every box on screen) as the landing will also show them (after a switch it holds):
        the frame holds both"""
        self.mark(f"{name}:{phase}")
        t = self.targets.setdefault(name, {})
        rec = {"at": time.time(), "rect": [round(v, 2) for v in target_rect], "atoms": await self.pg.evaluate(ATOMS), "figs": await self.pg.evaluate(FIGS), "scroll": await self.scroll()}
        if changes:
            rec["changes"] = changes
        if phase == "land":
            tgt, atoms = target_rect, rec["atoms"]
            if also:
                b = also[0]
                x0, y0 = min(tgt[0], b[0]), min(tgt[1], b[1])
                tgt = [x0, y0, max(tgt[0] + tgt[2], b[0] + b[2]) - x0, max(tgt[1] + tgt[3], b[1] + b[3]) - y0]
                atoms = atoms + also[1]
                rec["also"] = {"rect": [round(v, 2) for v in b], "atoms": also[1]}
            # (what is in the frame keeps clear of its edge by 2% of its width where the page allows, else by 1%, else
            #  wholly in is enough: the clearance used is logged, and checked)
            for gap in (EDGE, EDGE / 2, 0.0):
                sol = solve(tgt, atoms, excl=excl, over_bottom=over_bottom, no_header=no_header, scrolled=scrolled, gap=gap)
                if not sol["full"]:
                    break
            t["frame"], t["pad"], t["full"], t["gap"] = sol["frame"], sol["pad"], sol["full"], gap
            if region == "still":
                rec["still"] = await self.save_still(name, sol["frame"], rec["scroll"])
            elif region == "burst":
                self.bursts[name] = {"stop": asyncio.Event(), "shots": []}
                self.bursts[name]["task"] = asyncio.create_task(self.burst(name, sol["frame"], rec["scroll"]))
        t[phase] = rec
        return t

    async def save_still(self, name, frame, sxy, suffix="land"):
        data = await self.clip(frame, sxy=sxy)
        at = time.time()
        path = os.path.join(self.dir, "regions", f"{name}-{suffix}.png")
        open(path, "wb").write(data)
        return {"file": path, "at": at}

    async def still(self, name, phase="land", dialog=None):
        """the target's frame rendered at 3840 x 2160, as it is now"""
        t = self.targets[name]
        rec = t[phase]
        data = await self.clip(t["frame"], sxy=rec["scroll"])
        at = time.time()
        if dialog:
            data = self.composite(data, t["frame"], dialog)
        path = os.path.join(self.dir, "regions", f"{name}-{phase}.png")
        open(path, "wb").write(data)
        rec["still"] = {"file": path, "at": at}

    def start_burst(self, name):
        t = self.targets[name]
        self.bursts[name] = {"stop": asyncio.Event(), "shots": []}
        self.bursts[name]["task"] = asyncio.create_task(self.burst(name, t["frame"], t["land"]["scroll"]))

    async def burst(self, name, frame, sxy):
        b = self.bursts[name]
        os.makedirs(os.path.join(self.dir, "regions", name), exist_ok=True)
        while not b["stop"].is_set():
            t0 = time.time()
            data = await self.clip(frame, fmt="jpeg", sxy=sxy)
            path = os.path.join(self.dir, "regions", name, f"{len(b['shots']):04d}.jpg")
            await asyncio.to_thread(lambda: open(path, "wb").write(data))
            b["shots"].append({"file": path, "at": (t0 + time.time()) / 2})

    async def stop_burst(self, name):
        b = self.bursts[name]
        b["stop"].set()
        await b["task"]
        self.targets[name]["burst"] = b["shots"]

    async def full_still(self, name, dialog=None):
        """the whole window, rendered at 3840 x 2160"""
        sxy = await self.scroll()
        fr = [0.0, 0.0, 1280.0]
        data = await self.clip(fr, sxy=sxy)
        path = os.path.join(self.dir, "regions", f"{name}.png")
        if dialog:
            data = self.composite(data, fr, dialog)
        open(path, "wb").write(data)
        self.paths[name] = {"kind": "still", "frame": fr, "file": path, "at": time.time(), "scroll": sxy}

    def composite(self, data, fr, card, fmt="PNG"):
        """the sign-in dialog's backdrop as the page draws it, blurred (the screencast's own frame of this moment, the
        compositor's output: a clip rendered at a scale does not draw the backdrop blur), with the dialog itself from
        the sharp render"""
        sharp = Image.open(io.BytesIO(data)).convert("RGB").resize((OUTW, 2160), Image.LANCZOS)
        # (the screencast also records Chrome's own frames while it renders a clip: the backdrop is the frame taken
        #  once the dialog had settled, before any clip of it)
        wide = self.backdrop
        k0 = wide.size[0] / 1280
        soft = wide.crop(tuple(round(v * k0) for v in (fr[0], fr[1], fr[0] + fr[2], fr[1] + fr[2] * 9 / 16))).resize((OUTW, 2160), Image.LANCZOS)
        k = OUTW / fr[2]
        box = (max(0, int((card[0] - fr[0]) * k) - 1), max(0, int((card[1] - fr[1]) * k) - 1), min(OUTW, int((card[0] + card[2] - fr[0]) * k) + 2), min(2160, int((card[1] + card[3] - fr[1]) * k) + 2))
        if box[2] > box[0] and box[3] > box[1]:
            soft.paste(sharp.crop(box), box[:2])
        buf = io.BytesIO()
        soft.save(buf, fmt, **({"quality": 95} if fmt == "JPEG" else {}))
        return buf.getvalue()

    async def move(self, name, fa, fb, dialog=None):
        """the camera's move from frame `fa` to frame `fb` (window coordinates, at this scroll), rendered by Chrome
        frame by frame at 3840 x 2160: 30 frames a second for MOVE seconds, eased in and out, the centre on a straight
        line and the width changing evenly in scale. The page holds still meanwhile: what the frames show is what was
        on screen; nothing in them is enlarged"""
        sxy = await self.scroll()
        n = round(MOVE * 30)
        d = os.path.join(self.dir, "regions", name)
        os.makedirs(d, exist_ok=True)
        shots, t0 = [], time.time()
        for i in range(n + 1):
            e = ease(i / n)
            W = math.exp(math.log(fa[2]) + (math.log(fb[2]) - math.log(fa[2])) * e)
            cx = fa[0] + fa[2] / 2 + (fb[0] + fb[2] / 2 - fa[0] - fa[2] / 2) * e
            cy = fa[1] + fa[2] * 9 / 32 + (fb[1] + fb[2] * 9 / 32 - fa[1] - fa[2] * 9 / 32) * e
            fr = [round(min(max(0.0, cx - W / 2), 1280 - W), 3), round(min(max(0.0, cy - W * 9 / 32), 720 - W * 9 / 16), 3), round(W, 3)]
            data = await self.clip(fr, fmt="jpeg", sxy=sxy)
            if dialog:
                data = await asyncio.to_thread(self.composite, data, fr, dialog, "JPEG")
            path = os.path.join(d, f"{i:04d}.jpg")
            await asyncio.to_thread(lambda: open(path, "wb").write(data))
            shots.append({"file": path, "frame": fr})
        self.paths[name] = {"kind": "move", "from": fa, "to": fb, "shots": shots, "at": t0, "took": round(time.time() - t0, 2), "scroll": sxy}

    async def scroll_to(self, y, why):
        """a scroll the film never shows (it happens while a still covers the frame)"""
        before = await self.scroll()
        await self.pg.evaluate(f"window.scrollTo({{top: {y}, behavior: 'instant'}})")
        await settle(self.pg)
        after = await self.scroll()
        self.scroll_log.append({"at": time.time(), "why": why, "from": before[1], "to": after[1]})
        return after

    async def stop(self):
        self.end = time.time()
        await self.cast.send("Page.stopScreencast")
        await asyncio.sleep(0.4)

    def save(self):
        lst = os.path.join(self.dir, "wide", "list.ffconcat")
        with open(lst, "w") as f:
            f.write("ffconcat version 1.0\n")
            for i, t in enumerate(self.ts):
                f.write(f"file '{i:05d}.jpg'\nduration {max((self.ts[i + 1] if i + 1 < len(self.ts) else self.end) - t, 0.001):.4f}\n")
            f.write(f"file '{len(self.ts) - 1:05d}.jpg'\n")
        dst = os.path.join(out, "product5-wide.mp4")
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", lst, "-fps_mode", "cfr", "-r", "30", "-vf", "scale=3840:2160:flags=lanczos,format=yuv420p",
                        "-c:v", "libx264", "-preset", "slow", "-crf", "16", "-g", "30", "-movflags", "+faststart", dst], check=True)
        t0 = self.ts[0]
        rel = lambda x: round(x - t0, 3)
        for t in self.targets.values():
            for ph in ("land", "done"):
                if ph in t:
                    t[ph]["u"] = rel(t[ph].pop("at"))
                    if "still" in t[ph]:
                        t[ph]["still"]["u"] = rel(t[ph]["still"].pop("at"))
            for s in t.get("burst", []):
                s["u"] = rel(s.pop("at"))
        for o in self.oracle.values():
            if "at" in o:
                o["u"] = rel(o["at"])
        for w in self.watches:
            w["from"], w["to"], w["click"] = rel(w["from"]), rel(w["to"]), rel(w["click"]) if w.get("click") else None
            w["allow"] = [[rel(a0), rel(a1)] for a0, a1 in w.get("allow", [])]
            for c in w["changes"]:
                c["u"] = rel(c.pop("at"))
        for s in self.scroll_log:
            s["u"] = rel(s.pop("at"))
        for p_ in self.paths.values():
            p_["u"] = rel(p_.pop("at"))
        pf = getattr(self, "press_figs", None)
        if pf:
            pf["u"] = rel(pf.pop("at"))
        return {"file": dst, "frames_dir": os.path.abspath(self.dir), "t0_epoch": t0, "frames": len(self.ts), "frame_u": [rel(x) for x in self.ts], "frame_scroll": self.scrolls, "duration": rel(self.end),
                "dpr": DSF, "size": [OUTW, 2160], "view": [1280, 720], "marks": {k: rel(v) for k, v in self.marks.items()}, "targets": self.targets, "said": self.said,
                "oracle": self.oracle, "watches": self.watches, "scroll_log": self.scroll_log, "paths": self.paths, "press_figs": pf, "attempt": getattr(self, "attempt", None)}


async def box_of(pg, locs):
    """the box around these whole elements (those present) in CSS pixels of the window, and what they say"""
    rects, texts = [], []
    for l in locs:
        if await l.count():
            b = await l.first.bounding_box()
            if b:
                rects.append(b)
                texts.append((await l.first.evaluate("e => e.innerText ?? e.value ?? ''")) or "")
    x0, y0 = min(b["x"] for b in rects), min(b["y"] for b in rects)
    x1, y1 = max(b["x"] + b["width"] for b in rects), max(b["y"] + b["height"] for b in rects)
    return [x0, y0, x1 - x0, y1 - y0], " | ".join(texts)


async def rect(loc):
    b = await loc.first.bounding_box()
    return [round(b["x"], 2), round(b["y"], 2), round(b["width"], 2), round(b["height"], 2)]


async def bring(S, loc, foot, why, keep=None):
    """scroll until the element's foot is at `foot` in the window or above it, or as far as the page goes. The order
    panel is sticky: it moves less than the page does, so measure and repeat. `keep`: (a locator, its least window top)
    for what must stay clear of the header (the frame the film is still holding)"""
    before = (await S.scroll())[1]
    for _ in range(8):
        b = await loc.first.bounding_box()
        over = b["y"] + b["height"] - foot
        sy = (await S.scroll())[1]
        if over <= 0.5:
            break
        await S.pg.evaluate(f"window.scrollTo({{top: {sy + over}, behavior: 'instant'}})")
        await settle(S.pg)
        if keep and (await keep[0].first.bounding_box())["y"] < keep[1]:
            await S.pg.evaluate(f"window.scrollTo({{top: {sy}, behavior: 'instant'}})")
            await settle(S.pg)
            break
        if abs((await S.scroll())[1] - sy) < 0.5:
            break
    b = await loc.first.bounding_box()
    S.scroll_log.append({"at": time.time(), "why": why, "from": before, "to": (await S.scroll())[1], "foot": round(b["y"] + b["height"], 1), "want": round(foot, 1)})


async def settle(pg):
    last, still = None, 0
    for _ in range(60):
        y = await pg.evaluate("scrollY")
        still = still + 1 if y == last else 0
        if still >= 6:
            return
        last = y
        await pg.wait_for_timeout(50)


NUDGE = """(hb) => { const lines = []; const w = document.createTreeWalker(document.querySelector('main'), NodeFilter.SHOW_TEXT), rg = document.createRange();
  while (w.nextNode()) { const n = w.currentNode; if (!n.textContent.trim()) continue; rg.selectNodeContents(n); for (const q of rg.getClientRects()) if (q.height < 40 && q.width > 0) lines.push([q.top, q.bottom]); }
  const down = document.documentElement.scrollHeight - innerHeight - scrollY;
  const ok = (d) => lines.every(([t, b]) => b - d <= hb || t - d >= hb + 2);
  for (let k = 0; k <= 400; k++) for (const d of [k, -k]) { if (d > down || scrollY + d < 0) continue; if (ok(d)) return d; }
  return 0; }"""


class Watch:
    """the order panel's text every 100 ms; a change is allowed only in the 0.6 s after Protect's switch, and in an
    off-camera round trip (`allow`) that leaves the panel as it was"""

    def __init__(self, pg):
        self.pg, self.log, self.stop, self.click, self.allow = pg, [], asyncio.Event(), None, []
        self.t0 = time.time()
        self.task = asyncio.create_task(self.run())

    async def run(self):
        while not self.stop.is_set():
            self.log.append((time.time(), await self.pg.evaluate(ORDER_TEXT)))
            await asyncio.sleep(0.1)

    async def end(self):
        self.stop.set()
        await self.task
        changes = []
        inside_allow = lambda x: any(a0 <= x <= a1 for a0, a1 in self.allow)
        for (ta, a), (tb, b) in zip(self.log, self.log[1:]):
            if a != b and not (self.click and self.click <= tb <= self.click + 0.6) and not inside_allow(tb):
                changes.append({"at": tb, "from": a, "to": b})
        for a0, a1 in self.allow:  # (the round trip leaves the panel exactly as it was)
            before = [x for t_, x in self.log if t_ < a0]
            after = [x for t_, x in self.log if t_ > a1]
            if before and after and before[-1] != after[0]:
                changes.append({"at": a1, "from": before[-1], "to": after[0]})
        return {"from": self.t0, "to": time.time(), "click": self.click, "allow": self.allow, "reads": len(self.log), "changes": changes}


async def main():
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(profile, headless=True, args=["--mute-audio"], viewport=VIEW, device_scale_factor=DSF)
        pg = ctx.pages[0] if ctx.pages else await ctx.new_page()
        head = pg.locator("[data-app] header")
        await pg.goto(BASE + "/trade/sol?loader=0", wait_until="networkidle")
        await pg.wait_for_timeout(6000)
        a0 = pg.locator("input[inputmode=decimal]").first
        if await a0.count():
            await a0.click()
            await pg.keyboard.press("ControlOrMeta+A")
            await pg.keyboard.press("Backspace")
            await a0.evaluate("e => e.blur()")
            await pg.wait_for_timeout(1500)
        await pg.mouse.move(1270, 710)
        S = Session(ctx, pg)
        await S.start()
        S.mark("A:start")
        bg = []
        try:
            # ── (a) signed out: the sign-in dialog ────────────────────────────────────────────────────────────────
            await pg.wait_for_timeout(1600)
            await S.full_still("full-a")
            await pg.wait_for_timeout(600)
            await head.get_by_role("button", name="Sign in").first.click()
            dlg = pg.get_by_role("dialog")
            await dlg.wait_for(timeout=20000)
            await pg.wait_for_timeout(1200)
            r, _ = await box_of(pg, [dlg.get_by_role("heading"), dlg.get_by_text("Nothing to install", exact=False)])
            S.said["dialog"] = (await dlg.inner_text()).replace("\n", " | ")
            card = await rect(dlg)
            S.said["dialog_rect"] = card
            S.backdrop = Image.open(os.path.join(S.dir, "wide", f"{len(S.ts) - 1:05d}.jpg")).convert("RGB")
            S.said["dialog_backdrop_frame"] = len(S.ts) - 1
            await S.full_still("full-a-dialog", dialog=card)
            t = await S.land("dialog", r, no_header=False, scrolled=False, changes=[r])  # (the dialog: just opened)
            await S.move("in-dialog", FULLF, t["frame"], dialog=card)
            await S.still("dialog", dialog=card)
            await S.move("out-dialog", t["frame"], FULLF, dialog=card)
            await S.land("dialog", r, "done")
            await dlg.get_by_role("button", name="Not now").click()
            await pg.wait_for_timeout(900)
            S.mark("A:end")

            # ── (not in the film) a new test wallet signs in; the Faucet funds it ──────────────────────────────────
            await pg.goto(BASE + "/trade/sol?testwallet=1&loader=0", wait_until="networkidle")
            await pg.wait_for_timeout(2500)
            await head.get_by_role("button", name="Sign in").first.click()
            await pg.wait_for_timeout(900)
            await pg.get_by_role("button", name="Use a test wallet kept in this browser").click()
            await pg.wait_for_timeout(7000)
            for _ in range(2):
                if "$0.00 in wallet" not in await head.inner_text():
                    break
                await head.get_by_role("button", name="Faucet").click()
                for _ in range(80):
                    await pg.wait_for_timeout(500)
                    if "$1,000.00 in wallet" in await head.inner_text():
                        break
            await pg.goto(BASE + "/trade/sol?loader=0", wait_until="networkidle")
            await pg.wait_for_timeout(5000)
            simple = pg.get_by_role("radio", name="Simple", exact=True).first
            if await simple.get_attribute("aria-checked") != "true":
                await simple.click()
                await pg.wait_for_timeout(1200)
            amt = pg.locator("input[inputmode=decimal]").first
            sw = pg.get_by_role("switch", name="Protect").first
            lev = pg.get_by_role("radiogroup", name="Leverage")
            liq_row = pg.locator("main dl > *", has_text="Liquidation price").first
            cost_row = pg.locator("main dl > *", has_text="Protection cost").first
            btn = pg.get_by_role("button", name="Open long with protection")
            one = pg.get_by_text("One signature opens", exact=False)
            S.said["B:header"] = (await head.inner_text()).replace("\n", " | ")

            # ── (b) to (e), until one pass has one quote from 10x to the press ──────────────────────────────────────
            for attempt in range(1, ATTEMPTS + 1):
                S.attempt = attempt
                k = str(attempt)
                # (off camera: the ticket as a new visitor finds it, at the top of the page)
                await S.scroll_to(0, f"reset {k}")
                await amt.click()
                await pg.keyboard.press("ControlOrMeta+A")
                await pg.keyboard.press("Backspace")
                await pg.get_by_role("radio", name="5x", exact=True).click()
                await pg.wait_for_timeout(900)
                if await sw.get_attribute("aria-checked") == "true":
                    await sw.click()
                await amt.evaluate("e => e.blur()")
                await pg.mouse.move(1270, 710)
                await pg.wait_for_timeout(2500)
                S.mark(f"B{k}:start")
                await pg.wait_for_timeout(1200)
                await S.full_still(f"full-b{k}")

                # (b) the ticket column, no header bar: 50 typed, 10x
                r, _ = await box_of(pg, [pg.get_by_text(re.compile(r"^amount$", re.I)), amt, pg.get_by_text(re.compile(r"^leverage$", re.I)), pg.get_by_text(re.compile(r"^above 10x", re.I)), lev])
                ch = [await rect(amt), await rect(pg.get_by_role("radio", name="10x", exact=True))]
                t = await S.land(f"ticket{k}", r, changes=ch)
                if t["full"]:
                    raise RuntimeError("no frame for the ticket: " + json.dumps(t["land"]["rect"]))
                await S.move(f"in-ticket{k}", FULLF, t["frame"])
                S.start_burst(f"ticket{k}")
                await pg.wait_for_timeout(700)
                await amt.focus()
                await pg.keyboard.type("50", delay=260)
                await pg.wait_for_timeout(900)
                await pg.get_by_role("radio", name="10x", exact=True).evaluate("e => e.click()")
                S.mark(f"ticket{k}:click")
                # (from here to the press the quote must not move: the capture waits only as long as each state takes
                #  to show; the film holds a state's still as long as it needs, film/tools/timeline5.py)
                await pg.wait_for_timeout(600)
                await S.stop_burst(f"ticket{k}")
                W = Watch(pg)
                # (hidden, under the ticket's last still: room below for the next frame, the ticket's frame clear of
                #  the header; the hold ends with the target's box where the scroll left it)
                label = pg.get_by_text(re.compile(r"^amount$", re.I))
                await bring(S, liq_row, VH - 0.12 * 288 - 8, f"moment {k}", keep=(label, HEADER + 2 + (r[1] - t["frame"][1])))
                r_d, _ = await box_of(pg, [pg.get_by_text(re.compile(r"^amount$", re.I)), amt, pg.get_by_text(re.compile(r"^leverage$", re.I)), pg.get_by_text(re.compile(r"^above 10x", re.I)), lev])
                await S.land(f"ticket{k}", r_d, "done")
                fa = [t["frame"][0] + r_d[0] - r[0], t["frame"][1] + r_d[1] - r[1], t["frame"][2]]  # (where the scroll left it)

                # (c) THE moment: Protect off for 1.7 s, the switch, the liquidation price, 2.4 s on. Its frame holds the
                # panel both ways: switched on and back off here, off camera (the film holds the ticket's last still)
                a0 = time.time()
                await sw.evaluate("e => e.click()")
                await pg.wait_for_timeout(400)
                r_on, _ = await box_of(pg, [sw, pg.get_by_text(re.compile(r"^(Pays out if|Off\. It lowers)")), liq_row])
                atoms_on = await pg.evaluate(ATOMS)
                await sw.evaluate("e => e.click()")
                await pg.wait_for_timeout(400)
                W.allow.append((a0, time.time()))
                r_m, _ = await box_of(pg, [sw, pg.get_by_text(re.compile(r"^(Pays out if|Off\. It lowers)")), liq_row])
                ch = [await rect(sw), await rect(liq_row)]
                t = await S.land(f"moment{k}", r_m, changes=ch, also=(r_on, atoms_on))
                if t["full"]:
                    raise RuntimeError("no frame for the moment: " + json.dumps(t["land"]["rect"]))
                await S.move(f"ticket-moment{k}", fa, t["frame"])
                S.start_burst(f"moment{k}")
                await pg.wait_for_timeout(600)
                W.click = time.time()
                await sw.evaluate("e => e.click()")
                S.mark(f"moment{k}:click")
                await pg.wait_for_timeout(1000)
                await S.stop_burst(f"moment{k}")
                r_m2, _ = await box_of(pg, [sw, pg.get_by_text(re.compile(r"^(Pays out if|Off\. It lowers)")), liq_row])
                await S.land(f"moment{k}", r_m2, "done")
                # (hidden, behind a line of text in the film: the button and its note into the window)
                await bring(S, one, VH - 0.12 * 288 - 8, f"button {k}")
                await pg.wait_for_timeout(200)

                # (d) the cost a day: a still
                r_c, _ = await box_of(pg, [cost_row])
                t = await S.land(f"cost{k}", r_c, changes=[await rect(cost_row)])
                if t["full"]:
                    raise RuntimeError("no frame for the cost: " + json.dumps(t["land"]["rect"]))
                await S.still(f"cost{k}")
                await pg.wait_for_timeout(100)
                await S.land(f"cost{k}", r_c, "done")

                # (e) the button: a burst through the press
                r_b, _ = await box_of(pg, [btn, one])
                t = await S.land(f"button{k}", r_b, changes=[await rect(btn)])
                if t["full"]:
                    raise RuntimeError("no frame for the button: " + json.dumps(t["land"]["rect"]))
                S.start_burst(f"button{k}")
                await pg.wait_for_timeout(500)
                w = await W.end()
                w["attempt"] = attempt
                S.watches.append(w)
                if w["changes"]:
                    await S.stop_burst(f"button{k}")
                    S.mark(f"retry{k}")
                    print(f"  attempt {attempt}: {len(w['changes'])} re-quotes", flush=True)
                    if attempt == ATTEMPTS:
                        raise RuntimeError("no clean pass")
                    continue
                S.press_figs = {"at": time.time(), "figs": await pg.evaluate(FIGS), "ticket": await pg.evaluate(ORDER_TEXT)}
                S.mark("press")
                await btn.evaluate("e => e.click()")
                bg.append(("press", asyncio.create_task(asyncio.to_thread(snap_account, sol_oracle))))
                await pg.wait_for_timeout(1900)
                await S.stop_burst(f"button{k}")
                await S.land(f"button{k}", r_b, "done")
                break

            # ── DONE ────────────────────────────────────────────────────────────────────────────────────────────────
            ok = pg.get_by_text("Position and protection opened", exact=False)
            for _ in range(200):
                if await ok.count():
                    break
                await pg.wait_for_timeout(200)
            S.mark("done:appeared")
            await pg.wait_for_timeout(600)
            await bring(S, ok, 520, "done")
            await pg.wait_for_timeout(500)
            dr = await pg.evaluate(DONE_ROW, await ok.first.element_handle())
            final = {f["key"]: f["text"] for f in S.press_figs["figs"]}
            excl = [f["rect"] for f in await pg.evaluate(FIGS) if final.get(f["key"]) not in (None, f["text"])]
            if dr["rect"][1] + dr["rect"][3] > VH - 2:
                raise RuntimeError("DONE is not on screen: " + json.dumps(dr["rect"]))
            t = await S.land("done", dr["rect"], excl=excl, over_bottom=230, region="still", changes=[await rect(ok)])
            if t["full"]:
                raise RuntimeError("no frame for DONE: " + json.dumps(dr["rect"]))
            S.said["done"] = dr["text"].replace("\n", " | ")
            S.said["done_header"] = (await head.inner_text()).replace("\n", " | ")
            await pg.wait_for_timeout(500)
            await S.land("done", dr["rect"], "done")
            await pg.wait_for_timeout(int(GAP * 1000))

            # ── Portfolio: the position, then the protection block, at one scroll ─────────────────────────────────────
            await head.get_by_role("link", name="Portfolio").first.click()
            row = pg.get_by_text("Renews by itself, up to", exact=False).first
            await row.wait_for(timeout=30000)
            hist = pg.locator("ol > li", has_text="With protection").first
            await hist.wait_for(timeout=30000)
            await pg.wait_for_timeout(1500)
            S.mark("pf:full")
            S.said["portfolio_top"] = (await pg.locator("main").inner_text())[:1600].replace("\n", " | ")
            S.said["equity"] = (await pg.eval_on_selector_all("main [role=text][aria-label]", "els => els.map((e) => e.getAttribute('aria-label'))") or [None])[0]
            S.said["pf_header"] = (await head.inner_text()).replace("\n", " | ")
            S.said["history"] = (await hist.inner_text()).replace("\n", " | ")
            S.said["order_tx"] = await hist.locator("a[href*='/tx/']").first.get_attribute("href")
            tr = pg.locator("main tr", has_text="SOL long").first
            cells = tr.locator("td")
            n = await cells.count()
            heads = pg.locator("main thead tr").first.locator("th")
            pos_parts = [cells.nth(n - 3), cells.nth(n - 2), heads.nth(n - 3), heads.nth(n - 2)]
            li = row.locator("xpath=ancestor::li[1]").first
            S.said["renew"] = (await li.inner_text()).replace("\n", " | ")
            prt = [li.get_by_role("switch"), li.get_by_text("Renews by itself, up to", exact=False), li.get_by_text("left", exact=False), li.get_by_text("Active", exact=False)]
            r_p, _ = await box_of(pg, pos_parts)
            r_r, _ = await box_of(pg, prt)
            sy = (await S.scroll())[1]
            y0, y1 = min(r_p[1], r_r[1]) + sy, max(r_p[1] + r_p[3], r_r[1] + r_r[3]) + sy
            lo, hi = y1 + 110 - VH, y0 - 110 - HEADER
            await S.scroll_to(max(0, (lo + hi) / 2 if lo <= hi else lo), "portfolio")
            for _ in range(4):
                nudge = await pg.evaluate(NUDGE, HEADER)
                if abs(nudge) < 0.5:
                    break
                await pg.evaluate(f"window.scrollBy({{top: {nudge}, behavior: 'instant'}})")
                await settle(pg)
            await pg.wait_for_timeout(400)
            # the position: its liquidation price, with and without protection, under its column label (the result
            # beside it, a few cents off the fees, kept out of the frame where the neighbours allow it)
            TEXTBOX = "(e) => { const r = document.createRange(); r.selectNodeContents(e); const b = r.getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; }"
            lq = [await cells.nth(n - 2).evaluate(TEXTBOX), await heads.nth(n - 2).evaluate(TEXTBOX)]
            r_p = [min(b[0] for b in lq), min(b[1] for b in lq), max(b[0] + b[2] for b in lq) - min(b[0] for b in lq), max(b[1] + b[3] for b in lq) - min(b[1] for b in lq)]
            res = [await cells.nth(n - 3).evaluate(TEXTBOX), await heads.nth(n - 3).evaluate(TEXTBOX)]
            _, S.said["position_cells"] = await box_of(pg, pos_parts)
            bg.append(("portfolio", asyncio.create_task(asyncio.to_thread(snap_account, sol_oracle))))
            bg.append(("outcomes", asyncio.create_task(asyncio.to_thread(snap_many, OUTCOMES))))
            S.said["positions"] = (await tr.inner_text()).replace("\n", " | ")
            t = await S.land("position", r_p, excl=res, region="still", changes=[lq[0]])
            if t["full"]:
                S.said["position_with_result"] = True
                t = await S.land("position", r_p, region="still", changes=[lq[0]])
            S.said["positions_after"] = (await tr.inner_text()).replace("\n", " | ")
            await pg.wait_for_timeout(400)
            await S.land("position", r_p, "done")
            r_r, _ = await box_of(pg, prt)
            t2 = await S.land("protblock", r_r, changes=[await rect(prt[1])])
            if t2["full"]:
                raise RuntimeError("no frame for the protection block: " + json.dumps(r_r))
            await S.move("position-protblock", t["frame"], t2["frame"])
            await S.still("protblock")
            await pg.wait_for_timeout(400)
            await S.land("protblock", r_r, "done")
            await S.move("out-portfolio", t2["frame"], FULLF)
            S.said["portfolio_top_end"] = (await pg.locator("main").inner_text())[:1600].replace("\n", " | ")
            S.said["positions_end"] = (await tr.inner_text()).replace("\n", " | ")
            S.mark("end")
        except Exception as e:  # noqa: BLE001
            print("FAILED:", str(e)[:500])
        await S.stop()
        for key, task in bg:
            try:
                v = await task
            except Exception as e:  # noqa: BLE001
                v = {"error": str(e)[:200]}
            if key == "outcomes":
                S.said["outcomes_at_portfolio"] = v
            else:
                S.oracle[key] = v
        M = S.save()
        m = re.search(r"/tx/([1-9A-HJ-NP-Za-km-z]{60,})", S.said.get("order_tx") or "")
        M["order_sig"] = m.group(1) if m else None
        json.dump(M, open(os.path.join(out, "product5-marks.json"), "w"))
        print(json.dumps({"duration": M["duration"], "frames": M["frames"], "attempt": M["attempt"], "order": M["order_sig"]}))
        for w in S.watches:
            print(f"  attempt {w['attempt']}: {w['reads']} reads, {len(w['changes'])} changes outside the switch " + "; ".join(f"at {c['u']}" for c in w["changes"]))
        for s in S.scroll_log:
            print(f"  scroll {s['why']:10s} {s['from']:7.1f} -> {s['to']:7.1f} at {s['u']}")
        for k, t in M["targets"].items():
            if "frame" in t:
                nb = len(t.get("burst", []))
                span = (t["burst"][-1]["u"] - t["burst"][0]["u"]) if nb > 1 else 0
                print(f"  {k:10s} frame {t['frame']} zoom {1280 / t['frame'][2]:.2f} pad {t['pad']}{' FULL' if t['full'] else ''}" + (f" burst {nb} at {nb / span:.1f}/s" if span else ""))
        await ctx.close()


asyncio.run(main())

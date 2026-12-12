# The film's product move as one screencast recording, made so that the camera can land precisely and every figure can
# be checked. ONE continuous session on ONE new account, recorded at twice the pixels through Chrome's screencast
# (1280 x 720 CSS pixels at device scale 2 = 2560 x 1440 recording pixels), headless and muted, production devnet:
#   signed out: the app; "Sign in": the dialog; "Not now"
#   (not in the film: a new devnet test wallet signs in and the app's Faucet funds it; the same tab, the same account)
#   the ticket: 50 typed, 10x, Protect switched on, the figures, the press, DONE
#   Pro: the order book;  Portfolio: the protection row (auto-renew and its ceiling), the History row
# The pace leaves the film's camera time to move (1.15 s), land, and hold (2 s or more) between actions. At every
# landing it logs, in recording pixels: the target (the real DOM box of the whole component) and every text fragment
# and control on screen (so the film's frames can be checked never to cut one); and what the screen said. During the
# book's hold it snapshots the SOL perp market's account from public devnet three times, with the book as shown, so
# the book can be checked against the chain. Frames to <frames-dir>; one H.264 file and product4-marks.json to <out-dir>.
#   python3 film/capture/product4.py <new-profile-dir> <out-dir> <frames-dir> <sol-perp-market> <sol-oracle>
# film/capture/product5.py reads its page snippets (ATOMS, FIGS, LCA, DONE_ROW) from this file's source.
import asyncio, base64, json, os, re, subprocess, sys, time, urllib.request
from playwright.async_api import async_playwright

BASE = "https://ankyra.vercel.app"
VIEW = {"width": 1280, "height": 720}
DPR = 2
ARGS = ["--mute-audio"]
RPC = "https://api.devnet.solana.com"
profile, out, frames_dir, perp_market, sol_oracle, outcomes_file = sys.argv[1:7]
OUTCOMES = json.load(open(outcomes_file))
os.makedirs(out, exist_ok=True)
MOVE = 1.15  # the film camera's move between two targets (seconds), with a little room
if os.path.exists(profile) and os.listdir(profile):
    sys.exit("the profile must be new (one session on one new account): " + profile)

ATOMS = """() => {
  const vw = innerWidth, vh = innerHeight, out = [];
  // (each box also says whether it is really on screen: 1 if the element painted at its centre is its own, 0 if
  //  something covers it there, the sticky header or a clipping parent: an odometer's hidden digits, say)
  const mine = (el, x, y) => { const h = document.elementFromPoint(Math.min(vw - 1, Math.max(0, x)), Math.min(vh - 1, Math.max(0, y))); return !!h && (h === el || el.contains(h) || h.contains(el)); };
  const push = (r, k, el) => { if (r.width > 0.5 && r.height > 0.5 && r.right > 0 && r.bottom > 0 && r.left < vw && r.top < vh) out.push([r.left, r.top, r.width, r.height, k, mine(el, r.left + r.width / 2, r.top + r.height / 2) ? 1 : 0]); };
  const seen = (el) => { for (let e = el; e && e !== document.body; e = e.parentElement) { const s = getComputedStyle(e); if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity < 0.05) return false; } return true; };
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), rg = document.createRange();
  while (w.nextNode()) { const n = w.currentNode; if (!n.textContent.trim() || !n.parentElement || !seen(n.parentElement)) continue; rg.selectNodeContents(n); for (const r of rg.getClientRects()) push(r, 't', n.parentElement); }
  for (const e of document.querySelectorAll('button, input, a, [role=switch], [role=radio], canvas, img, svg')) { if (e.closest('svg') !== e && e.tagName.toLowerCase() === 'svg') continue; if (seen(e)) push(e.getBoundingClientRect(), e.tagName.toLowerCase(), e); }
  return out;
}"""
FIGS = """() => { const out = [], main = document.querySelector('main'); if (!main) return out;
  const parts = (el) => { const ps = [], w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), rg = document.createRange(); while (w.nextNode()) { const n = w.currentNode; if (!n.textContent.trim()) continue; rg.selectNodeContents(n); const q = rg.getBoundingClientRect(); ps.push({ text: n.textContent.trim(), rect: [q.left, q.top, q.width, q.height] }); } return ps; };
  for (const d of main.querySelectorAll('dl')) for (const row of d.children) { const r = row.getBoundingClientRect(); if (r.height > 0) out.push({ key: (row.querySelector('dt')?.innerText || row.innerText.split('\\n')[0]).trim(), rect: [r.left, r.top, r.width, r.height], text: row.innerText.replace(/\\n/g, ' | '), parts: parts(row) }); }
  for (const re of [/^Pays out if/, /^a position of/, /^Off\\. It lowers/]) { const el = [...main.querySelectorAll('*')].find((e) => e.children.length === 0 && re.test((e.innerText ?? e.textContent ?? '').trim())); if (el) { const r = el.getBoundingClientRect(); out.push({ key: re.source, rect: [r.left, r.top, r.width, r.height], text: el.innerText }); } }
  return out; }"""
LCA = """(els) => { els = els.filter(Boolean); let a = els[0]; while (a && !els.every((e) => a.contains(e))) a = a.parentElement;
  const r = a.getBoundingClientRect(); return { rect: [r.left, r.top, r.width, r.height], text: a.innerText, tag: a.tagName }; }"""
DONE_ROW = """(el) => { let a = el; while (a && a.parentElement && ![...a.querySelectorAll('a')].some((x) => /^Portfolio/.test(x.innerText.trim()))) a = a.parentElement;
  const r = a.getBoundingClientRect(); return { rect: [r.left, r.top, r.width, r.height], text: a.innerText, tag: a.tagName }; }"""
BOOK = """(sec) => { const hits = [...sec.querySelectorAll('*')].filter((e) => e.children.length === 0 && !e.closest('button, [role=tab], [role=tablist]') && /^(order book|asks|bids|spread)/i.test((e.innerText ?? e.textContent ?? '').trim()));
  let a = hits[0]; while (a && !hits.every((e) => a.contains(e))) a = a.parentElement;
  const r = a.getBoundingClientRect(); return { rect: [r.left, r.top, r.width, r.height], text: a.innerText, tag: a.tagName }; }"""


def rpc_account(addr):
    """the account as the chain has it now: public devnet, three tries; then the site's own RPC route (the same chain,
    read by the site's server, never through the page)"""
    err = None
    for url in (RPC, RPC, RPC, BASE + "/api/rpc"):
        try:
            return _rpc_account(addr, url)
        except Exception as e:  # noqa: BLE001
            err = e
            time.sleep(1.2)
    return {"error": str(err)[:200], "at": time.time()}


def rpc_many(addrs):
    """several accounts at one slot (the protection markets' books where the Portfolio is shown)"""
    err = None
    for url in (RPC, RPC, RPC, BASE + "/api/rpc"):
        try:
            body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "getMultipleAccounts", "params": [addrs, {"encoding": "base64", "commitment": "confirmed"}]}).encode()
            req = urllib.request.Request(url, data=body, headers={"content-type": "application/json", "user-agent": "film-check"})
            r = json.load(urllib.request.urlopen(req, timeout=20))["result"]
            return {"slot": r["context"]["slot"], "at": time.time(), "via": url, "accounts": {a: (v["data"][0] if v else None) for a, v in zip(addrs, r["value"])}}
        except Exception as e:  # noqa: BLE001
            err = e
            time.sleep(1.2)
    return {"error": str(err)[:200], "at": time.time()}


def _rpc_account(addr, url):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "getAccountInfo", "params": [addr, {"encoding": "base64", "commitment": "confirmed"}]}).encode()
    req = urllib.request.Request(url, data=body, headers={"content-type": "application/json", "user-agent": "film-check"})
    r = json.load(urllib.request.urlopen(req, timeout=15))["result"]
    return {"slot": r["context"]["slot"], "data": r["value"]["data"][0], "at": time.time(), "via": url}


class Rec:
    def __init__(self, ctx, pg):
        self.ctx, self.pg = ctx, pg
        os.makedirs(frames_dir, exist_ok=True)
        for f in os.listdir(frames_dir):
            os.remove(os.path.join(frames_dir, f))
        self.ts, self.marks, self.targets, self.said, self.book, self.oracle = [], {}, {}, {}, [], {}

    async def start(self):
        self.cdp = await self.ctx.new_cdp_session(self.pg)
        self.cdp.on("Page.screencastFrame", self.frame)
        await self.cdp.send("Page.startScreencast", {"format": "jpeg", "quality": 92, "maxWidth": 2560, "maxHeight": 1440, "everyNthFrame": 1})

    def frame(self, ev):
        with open(os.path.join(frames_dir, f"{len(self.ts):05d}.jpg"), "wb") as f:
            f.write(base64.b64decode(ev["data"]))
        self.ts.append(ev["metadata"]["timestamp"])
        asyncio.ensure_future(self.cdp.send("Page.screencastFrameAck", {"sessionId": ev["sessionId"]}))

    def mark(self, k):
        self.marks[k] = time.time()

    async def atoms(self):
        return [[round(a[0] * DPR), round(a[1] * DPR), round(a[2] * DPR), round(a[3] * DPR), a[4], a[5]] for a in await self.pg.evaluate(ATOMS)]

    async def land(self, name, box, phase="land"):
        """the camera's target (a whole component's DOM box) and everything else on screen, at this moment"""
        self.mark(f"{name}:{phase}")
        b = await box()
        t = self.targets.setdefault(name, {})
        t[phase] = {"at": time.time(), "rect": [round(v * DPR) for v in b["rect"]], "text": b["text"], "tag": b["tag"], "atoms": await self.atoms(), "figs": await self.figs()}

    async def figs(self):
        """the ticket's figures as shown now (each row's box in recording pixels, and its text)"""
        return [{**f, "rect": [round(v * DPR) for v in f["rect"]], "parts": [{**q, "rect": [round(v * DPR, 1) for v in q["rect"]]} for q in f.get("parts", [])]} for f in await self.pg.evaluate(FIGS)]

    async def stop(self):
        self.end = time.time()
        await self.cdp.send("Page.stopScreencast")
        await asyncio.sleep(0.4)

    def save(self):
        lst = os.path.join(frames_dir, "list.ffconcat")
        with open(lst, "w") as f:
            f.write("ffconcat version 1.0\n")
            for i, t in enumerate(self.ts):
                d = (self.ts[i + 1] if i + 1 < len(self.ts) else self.end) - t
                f.write(f"file '{i:05d}.jpg'\nduration {max(d, 0.001):.4f}\n")
            f.write(f"file '{len(self.ts) - 1:05d}.jpg'\n")
        dst = os.path.join(out, "product4.mp4")
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", lst, "-fps_mode", "cfr", "-r", "30",
                        "-vf", "scale=2560:1440:flags=lanczos,format=yuv420p", "-c:v", "libx264", "-preset", "slow", "-crf", "20",
                        "-movflags", "+faststart", dst], check=True)
        t0 = self.ts[0]
        rel = lambda x: round(x - t0, 3)
        for t in self.targets.values():
            for ph in t.values():
                ph["u"] = rel(ph.pop("at"))
        for s in self.book:
            s["u"] = rel(s["at"])
        for o in self.oracle.values():
            o["u"] = rel(o["at"])
        if getattr(self, "press_figs", None):
            self.press_figs["u"] = rel(self.press_figs.pop("at"))
        return {"file": dst, "t0_epoch": t0, "frames": len(self.ts), "duration": rel(self.end), "dpr": DPR, "size": [2560, 1440],
                "marks": {k: rel(v) for k, v in self.marks.items()}, "targets": self.targets, "said": self.said, "book": self.book,
                "oracle": self.oracle, "press_figs": getattr(self, "press_figs", None)}


async def text_of(pg, loc):
    return (await loc.first.inner_text()).replace("\n", " | ") if await loc.count() else None


async def main():
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(profile, headless=True, args=ARGS, viewport=VIEW, device_scale_factor=DPR)
        pg = ctx.pages[0] if ctx.pages else await ctx.new_page()
        head = pg.locator("[data-app] header")
        await pg.goto(BASE + "/trade/sol?loader=0", wait_until="networkidle")
        await pg.wait_for_timeout(6000)
        # (the signed-out ticket comes with a sample amount: cleared, so no figure is on screen before the user's own)
        a0 = pg.locator("input[inputmode=decimal]").first
        if await a0.count():
            await a0.click()
            await pg.keyboard.press("ControlOrMeta+A")
            await pg.keyboard.press("Backspace")
            await a0.evaluate("e => e.blur()")
            await pg.wait_for_timeout(1500)
        await pg.mouse.move(1270, 710)
        r = Rec(ctx, pg)
        bg = []
        await r.start()
        r.mark("A:start")
        try:
            # ── signed out: the app, then the sign-in dialog ─────────────────────────────────────────────────────────
            r.said["A:header"] = await text_of(pg, head)
            await pg.wait_for_timeout(2600)
            await head.get_by_role("button", name="Sign in").first.click()
            dlg = pg.get_by_role("dialog")
            await dlg.wait_for(timeout=20000)
            await pg.wait_for_timeout(700)
            await r.land("dialog", lambda: _union(pg, [dlg.get_by_role("heading").first, dlg.get_by_text("Nothing to install", exact=False).first]))
            r.said["dialog"] = await text_of(pg, dlg)
            await pg.wait_for_timeout(2000)
            r.mark("dialog:done")
            await pg.wait_for_timeout(int((MOVE + 0.4) * 1000))
            await dlg.get_by_role("button", name="Not now").click()
            await pg.wait_for_timeout(900)
            r.mark("A:end")

            # ── (not in the film) a new test wallet signs in, the Faucet funds it ──────────────────────────────────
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
            await amt.click()
            await pg.keyboard.press("ControlOrMeta+A")
            await pg.keyboard.press("Backspace")
            await pg.get_by_role("radio", name="5x", exact=True).click()
            sw = pg.get_by_role("switch", name="Protect").first
            await pg.wait_for_timeout(900)
            if await sw.get_attribute("aria-checked") == "true":
                await sw.click()
            await amt.evaluate("e => e.blur()")
            await pg.mouse.move(1270, 710)
            await pg.wait_for_timeout(2500)
            r.said["B:header"] = await text_of(pg, head)
            r.mark("B:start")

            # ── the ticket ──────────────────────────────────────────────────────────────────────────────────────────
            await pg.wait_for_timeout(1600)
            for _ in range(4):  # (the page comes up so the ticket's figures and its button are in frame)
                await pg.mouse.wheel(0, 60)
                await pg.wait_for_timeout(70)
            await pg.wait_for_timeout(900 + int(MOVE * 1000))
            lev = pg.get_by_role("radiogroup", name="Leverage")
            amount_box = lambda: _union(pg, [pg.get_by_text(re.compile(r"^amount$", re.I)).first, pg.get_by_text(re.compile(r"^a position of")).first, amt])
            await r.land("amount", amount_box)
            await pg.wait_for_timeout(600)
            await amt.click()
            await pg.keyboard.type("50", delay=240)
            await pg.wait_for_timeout(1900)
            await r.land("amount", amount_box, "done")
            await pg.wait_for_timeout(int(MOVE * 1000))
            lev_box = lambda: _union(pg, [pg.get_by_text(re.compile(r"^leverage$", re.I)).first, pg.get_by_text(re.compile(r"^above 10x", re.I)).first, lev])
            await r.land("leverage", lev_box)
            await pg.wait_for_timeout(600)
            await pg.get_by_role("radio", name="10x", exact=True).click()
            r.mark("leverage:click")
            await pg.wait_for_timeout(1800)
            await r.land("leverage", lev_box, "done")
            await pg.wait_for_timeout(int(MOVE * 1000))
            prot_box = lambda: _lca(pg, [sw, pg.get_by_text(re.compile(r"^(Pays out if|Off\. It lowers)")).first])
            await r.land("protect", prot_box)
            await pg.wait_for_timeout(700)
            await sw.click()
            r.mark("protect:click")
            await pg.wait_for_timeout(2000)
            await r.land("protect", prot_box, "done")
            r.said["protect"] = r.targets["protect"]["done"]["text"].replace("\n", " | ")
            await pg.wait_for_timeout(int(MOVE * 1000))
            figs_box = lambda: _lca(pg, [pg.locator("main dl").first])
            await r.land("figures", figs_box)
            bg.append(("quote", asyncio.create_task(asyncio.to_thread(rpc_account, sol_oracle))))
            body = await pg.locator("main").inner_text()
            k = body.lower().find("amount")
            r.said["ticket"] = body[max(0, k - 20):k + 900].replace("\n", " | ")
            await pg.wait_for_timeout(2500)
            await r.land("figures", figs_box, "done")
            await pg.wait_for_timeout(int(MOVE * 1000))
            btn = pg.get_by_role("button", name="Open long with protection")
            btn_box = lambda: _union(pg, [btn.first, pg.get_by_text("One signature opens", exact=False).first])
            await r.land("button", btn_box)
            await pg.wait_for_timeout(900)
            r.press_figs = {"at": time.time(), "figs": await r.figs(), "ticket": (await pg.locator("main").inner_text()).replace("\n", " | ")[:1600]}
            r.mark("press")
            await btn.click()
            bg.append(("press", asyncio.create_task(asyncio.to_thread(rpc_account, sol_oracle))))
            ok = pg.get_by_text("Position and protection opened", exact=False)
            for _ in range(160):
                if await ok.count():
                    break
                await pg.wait_for_timeout(200)
            r.mark("done:appeared")
            await pg.wait_for_timeout(600)
            b = await ok.first.bounding_box()
            if b and b["y"] + b["height"] > 640:
                for _ in range(int((b["y"] + b["height"] - 520) / 40) + 1):
                    await pg.mouse.wheel(0, 40)
                    await pg.wait_for_timeout(45)
            await pg.wait_for_timeout(900)
            done_box = lambda: _row(pg, ok)
            await r.land("done", done_box)
            r.said["done"] = r.targets["done"]["land"]["text"].replace("\n", " | ")
            r.said["done_header"] = await text_of(pg, head)
            await pg.wait_for_timeout(2700)
            await r.land("done", done_box, "done")

            # ── Pro: the order book ────────────────────────────────────────────────────────────────────────────────
            await pg.get_by_role("radio", name="Pro", exact=True).first.click()
            await pg.get_by_text("Reduce-only", exact=False).first.wait_for(timeout=20000)
            sec = pg.locator("section[aria-label='Order book and trades']")
            for _ in range(60):
                txt = await sec.inner_text()
                if len(re.findall(r"\b\d+\.\d{2}\b", txt)) >= 12:
                    break
                await pg.wait_for_timeout(250)
            await pg.wait_for_timeout(1200)
            r.mark("pro:full")
            r.said["pro_header"] = await text_of(pg, head)
            r.said["pro_main"] = (await pg.locator("main").inner_text()).replace("\n", " | ")[:2400]
            bg.append(("pro", asyncio.create_task(asyncio.to_thread(rpc_account, sol_oracle))))
            await pg.wait_for_timeout(1400 + int(MOVE * 1000))
            book_box = lambda: _book(pg, sec)
            await r.land("book", book_box)
            for i in range(3):
                shown = await sec.inner_text()
                snap = await asyncio.to_thread(rpc_account, perp_market)
                r.book.append({"at": time.time(), "shown": shown, "chain": snap})
                if i < 2:
                    await pg.wait_for_timeout(1100)
            await r.land("book", book_box, "done")
            await pg.wait_for_timeout(int(MOVE * 1000) + 600)
            r.mark("pro:out")

            # ── Portfolio: the protection row, the History row ──────────────────────────────────────────────────────
            await head.get_by_role("link", name="Portfolio").first.click()
            row = pg.get_by_text("Renews by itself, up to", exact=False).first
            await row.wait_for(timeout=30000)
            hist = pg.locator("ol > li", has_text="With protection").first
            await hist.wait_for(timeout=30000)
            await pg.wait_for_timeout(1500)
            r.mark("pf:full")
            bg.append(("portfolio", asyncio.create_task(asyncio.to_thread(rpc_account, sol_oracle))))
            bg.append(("outcomes", asyncio.create_task(asyncio.to_thread(rpc_many, OUTCOMES))))
            r.said["portfolio_top"] = (await pg.locator("main").inner_text())[:1600].replace("\n", " | ")
            r.said["equity"] = (await pg.eval_on_selector_all("main [role=text][aria-label]", "els => els.map((e) => e.getAttribute('aria-label'))") or [None])[0]
            r.said["positions"] = await text_of(pg, pg.locator("main tr", has_text="SOL long"))
            r.said["pf_header"] = await text_of(pg, head)
            await pg.wait_for_timeout(1400)
            li = row.locator("xpath=ancestor::li[1]")
            # one pan down, ending exactly where the last line of text above the "Protection" heading has just gone
            # under the sticky header (3 px past its edge): the gap between the sections, not a line, then meets the
            # header's edge, so nothing shows half under it
            heading = pg.get_by_role("heading", name="Protection", exact=True).first
            hb = await pg.evaluate("() => document.querySelector('[data-app] header').getBoundingClientRect().bottom")
            last_above = """(h) => { const top = h.getBoundingClientRect().top; let b = -1e9; const w = document.createTreeWalker(document.querySelector('main'), NodeFilter.SHOW_TEXT), rg = document.createRange();
              while (w.nextNode()) { const n = w.currentNode; if (!n.textContent.trim()) continue; rg.selectNodeContents(n); for (const q of rg.getClientRects()) if (q.bottom <= top + 0.5 && q.height < 40) b = Math.max(b, q.bottom); } return b; }"""
            b = await pg.evaluate(last_above, await heading.element_handle())
            for _ in range(max(0, int((b - (hb - 3)) / 60))):
                await pg.mouse.wheel(0, 60)
                await pg.wait_for_timeout(60)
            await settle(pg)
            b = await pg.evaluate(last_above, await heading.element_handle())
            await pg.evaluate(f"window.scrollBy({{top: {b - (hb - 3)}, behavior: 'instant'}})")
            await settle(pg)
            # (the page may end before that: then the nearest scroll the page allows at which no line of text crosses
            #  the header's edge; instant scrolls, measured again until nothing crosses)
            for _ in range(4):
                nudge = await pg.evaluate("""(hb) => { const lines = []; const w = document.createTreeWalker(document.querySelector('main'), NodeFilter.SHOW_TEXT), rg = document.createRange();
                  while (w.nextNode()) { const n = w.currentNode; if (!n.textContent.trim()) continue; rg.selectNodeContents(n); for (const q of rg.getClientRects()) if (q.height < 40 && q.width > 0) lines.push([q.top, q.bottom]); }
                  const down = document.documentElement.scrollHeight - innerHeight - scrollY;
                  const ok = (d) => lines.every(([t, b]) => b - d <= hb || t - d >= hb + 2);
                  for (let k = 0; k <= 400; k++) for (const d of [k, -k]) { if (d > down || scrollY + d < 0) continue; if (ok(d)) return d; }
                  return 0; }""", hb)
                if abs(nudge) < 0.5:
                    break
                await pg.evaluate(f"window.scrollBy({{top: {nudge}, behavior: 'instant'}})")
                await settle(pg)
            await pg.wait_for_timeout(100 + int(MOVE * 1000))
            r.said["pf_straddle"] = await pg.evaluate("""(hb) => { const out = []; const w = document.createTreeWalker(document.querySelector('main'), NodeFilter.SHOW_TEXT), rg = document.createRange();
              while (w.nextNode()) { const n = w.currentNode; if (!n.textContent.trim()) continue; rg.selectNodeContents(n); for (const r of rg.getClientRects()) if (r.height < 40 && r.top < hb + 2 && r.bottom > hb) out.push(n.textContent.trim().slice(0, 40)); }
              return { header_bottom: hb, straddling: out }; }""", hb)
            renew_box = lambda: _lca(pg, [li.first])
            await r.land("renew", renew_box)
            r.said["renew"] = r.targets["renew"]["land"]["text"].replace("\n", " | ")
            await pg.wait_for_timeout(2700)
            await r.land("renew", renew_box, "done")
            await pg.wait_for_timeout(int(MOVE * 1000))
            hist_box = lambda: _lca(pg, [hist])
            await r.land("history", hist_box)
            r.said["history"] = r.targets["history"]["land"]["text"].replace("\n", " | ")
            r.said["order_tx"] = await hist.locator("a[href*='/tx/']").first.get_attribute("href")
            await pg.wait_for_timeout(3100)
            await r.land("history", hist_box, "done")
            await pg.wait_for_timeout(int(MOVE * 1000) + 800)
            r.mark("end")
        except Exception as e:  # noqa: BLE001
            print("FAILED:", str(e)[:400])
        await r.stop()
        for key, task in bg:  # (the snapshots taken in the background, so no hold waited for the network)
            try:
                v = await task
            except Exception as e:  # noqa: BLE001
                v = {"error": str(e)[:200]}
            if key == "outcomes":
                r.said["outcomes_at_portfolio"] = v
            else:
                r.oracle[key] = v
        M = r.save()
        m = re.search(r"/tx/([1-9A-HJ-NP-Za-km-z]{60,})", M["said"].get("order_tx") or "")
        M["order_sig"] = m.group(1) if m else None
        json.dump(M, open(os.path.join(out, "product4-marks.json"), "w"))
        print(json.dumps({"duration": M["duration"], "frames": M["frames"], "marks": M["marks"], "order": M["order_sig"]}))
        for k in ("ticket", "done", "renew", "history", "equity", "positions"):
            print(f"  {k}: {M['said'].get(k)}"[:700])
        for k, t in M["targets"].items():
            print(f"  target {k}: " + ", ".join(f"{ph} {v['rect']} ({len(v['atoms'])} atoms)" for ph, v in t.items()))
        await ctx.close()


async def settle(pg):
    """until the page has stopped scrolling (a wheel's glide, a smooth scroll): the same position for 300 ms"""
    last, still = None, 0
    for _ in range(60):
        y = await pg.evaluate("scrollY")
        still = still + 1 if y == last else 0
        if still >= 6:
            return
        last = y
        await pg.wait_for_timeout(50)


async def _lca(pg, locs):
    hs = [await l.element_handle() for l in locs]
    return await pg.evaluate(LCA, hs)


async def _union(pg, locs):
    """the box around these whole elements (those present), and what they say"""
    rects, texts = [], []
    for l in locs:
        if await l.count():
            b = await l.bounding_box()
            if b:
                rects.append(b)
                texts.append((await l.evaluate("e => e.innerText ?? e.value ?? ''")) or "")
    x0, y0 = min(b["x"] for b in rects), min(b["y"] for b in rects)
    x1, y1 = max(b["x"] + b["width"] for b in rects), max(b["y"] + b["height"] for b in rects)
    return {"rect": [x0, y0, x1 - x0, y1 - y0], "text": " | ".join(texts), "tag": "union"}


async def _row(pg, ok):
    return await pg.evaluate(DONE_ROW, await ok.first.element_handle())


async def _book(pg, sec):
    return await pg.evaluate(BOOK, await sec.element_handle())


asyncio.run(main())

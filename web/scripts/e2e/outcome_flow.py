# E2E, outcome contracts: on the Markets page a test wallet buys Yes on one hourly line and No on
# another, the chain must hold both (Yes as a positive quantity, No as a negative one), and "Your contracts" must list
# them. Then the hour closes: the market settles on the first oracle push at or after its time and each position is
# paid (by the keeper, or by the app's own /api/settle if the keeper is late). Checked three ways, none of them the
# page's own arithmetic: the settlement price read from the oracle's ring (scripts/e2e/settlement.ts), the margin
# account's cash on chain before and after (scripts/e2e/account.ts), and Portfolio history's "Settled:" lines.
# Headless, muted; FILM_RPC names the devnet RPC the chain is read through. Takes until the hour closes plus a few
# minutes.
#   python3 web/scripts/e2e/outcome_flow.py <base url> <profile dir> [asset, default SOL]
import asyncio, json, os, re, subprocess, sys, time
from urllib.parse import urlparse
from playwright.async_api import async_playwright

BASE, PROFILE = sys.argv[1].rstrip("/"), sys.argv[2]
ASSET = sys.argv[3] if len(sys.argv) > 3 else "SOL"
WEB = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(WEB, ".shots", "e2e", "outcome")
os.makedirs(OUT, exist_ok=True)
# (each run keeps its own report and screenshots, named after its browser profile: two runs can overlap an hour)
TAG = os.path.basename(PROFILE.rstrip("/"))
REPORT = os.path.join(OUT, f"report-{TAG}.json")
report = {"steps": []}
SPEND = 3


def save():
    json.dump(report, open(REPORT, "w"), indent=1)


def step(name, ok, detail="", **extra):
    report["steps"].append({"step": name, "ok": bool(ok), "detail": str(detail)[:700], "at": time.strftime("%H:%M:%S"), **extra})
    save()
    print(("PASS " if ok else "FAIL ") + name + (f"  ({str(detail)[:240]})" if not ok and detail else ""), flush=True)
    return ok


def tsx(*args):
    r = subprocess.run(["npx", "tsx", *args], cwd=WEB, capture_output=True, text=True, timeout=120)
    try:
        return json.loads(r.stdout.strip().splitlines()[-1])
    except Exception:  # noqa: BLE001
        return {"error": (r.stderr or r.stdout)[-300:]}


def chain(owner):
    return tsx("scripts/e2e/account.ts", owner)


class Watch:
    def __init__(self, pg):
        self.errs, self.bad = [], []
        host = urlparse(BASE).hostname
        pg.on("console", lambda m: self.errs.append(m.text[:240]) if m.type == "error" else None)
        pg.on("pageerror", lambda e: self.errs.append("pageerror: " + str(e)[:240]))
        pg.on("response", lambda r: self.bad.append(f"{r.status} {r.request.method} {urlparse(r.url).path}") if r.status >= 400 and urlparse(r.url).hostname == host else None)
        pg.on("requestfailed", lambda r: self.bad.append(f"failed {urlparse(r.url).path} {r.failure}") if urlparse(r.url).hostname == host else None)

    def take(self):
        e, b = self.errs[:], self.bad[:]
        self.errs.clear()
        self.bad.clear()
        return e, b


async def shot(pg, name):
    f = os.path.join(OUT, f"{TAG}-" + re.sub(r"[^a-z0-9-]+", "-", name.lower()).strip("-") + ".png")
    await pg.screenshot(path=f, full_page=True)
    return os.path.relpath(f, WEB)


async def owner_of(pg):
    return await pg.evaluate("() => { try { return JSON.parse(localStorage.getItem('ankyra-session-devnet-v1') || '{}').address || null } catch (e) { return null } }")


async def sign_in(pg, w):
    await pg.goto(BASE + "/markets?testwallet=1", wait_until="networkidle")
    await pg.wait_for_timeout(2500)
    h = pg.locator("[data-app] header")
    if "in wallet" not in await h.inner_text():
        await h.get_by_role("button", name="Sign in").first.click()
        await pg.wait_for_timeout(800)
        await pg.get_by_role("button", name="Use a test wallet kept in this browser").click()
        for _ in range(40):
            await pg.wait_for_timeout(500)
            if "in wallet" in await h.inner_text():
                break
    bal = None
    for _ in range(40):
        m = re.search(r"\$([\d,]+\.\d\d) in wallet", await h.inner_text())
        if m:
            bal = float(m.group(1).replace(",", ""))
            break
        await pg.wait_for_timeout(500)
    if bal is not None and bal < 100:
        await h.get_by_role("button", name="Faucet").click()
        for _ in range(90):
            await pg.wait_for_timeout(500)
            if f"${bal + 1000:,.2f} in wallet" in await h.inner_text():
                break
    e, b = w.take()
    step("sign in with a test wallet, with test USDC", bal is not None and re.search(r"\$[1-9][\d,]*\.\d\d in wallet", await h.inner_text()), (await h.inner_text()).replace("\n", " | "), console=e, network=b)


async def markets_page(pg, fresh=False):
    # (fresh: a new load, so no note of an earlier order is on the page when this one's is awaited)
    if fresh or not pg.url.startswith(BASE + "/markets"):
        await pg.goto(BASE + "/markets", wait_until="networkidle")
    tab = pg.get_by_role("radio", name=ASSET, exact=True).first
    if await tab.count() and await tab.get_attribute("aria-checked") != "true":
        await tab.click()
    await pg.wait_for_timeout(5000)


def hourly_rows(pg):
    box = pg.locator("h2", has_text="Hourly questions").locator("xpath=following-sibling::div[1]")
    return box.locator(":scope > div").filter(has=pg.get_by_role("button", name=re.compile(r"^(Yes|No) at ")))


async def buy(pg, w, pick, avoid=None, tries=3):
    """Yes on the lowest strike with a Yes offer, No on the highest with a No offer (not `avoid`): with Yes below No,
    at least one of the two wins wherever the price settles (Yes above K1 wins above K1, No above K2 wins below K2,
    and K1 < K2 leaves no gap), so the run also sees a payout. Spend SPEND, wait for Done; returns (strike, label, ok)"""
    await markets_page(pg, fresh=True)
    rows = hourly_rows(pg)
    n = await rows.count()
    lines = []
    for i in range(n):
        r = rows.nth(i)
        name = (await r.inner_text()).split("\n")[0]
        if avoid and name == avoid:
            continue
        b = r.get_by_role("button", name=re.compile(rf"^{pick.capitalize()} at \d"))
        if await b.count() and await b.is_enabled():
            k = float(re.sub(r"[^\d.]", "", name.split("Above")[-1])) if "Above" in name else None
            if k is not None:
                lines.append((k, r, b, name))
    target = None
    if lines:
        k, r, b, name = (min if pick == "yes" else max)(lines, key=lambda x: x[0])
        target = (r, b, name)
    if not target:
        step(f"buy {pick}: an hourly line has an offer on that side", False, f"{n} lines")
        return None, None, False
    r, b, name = target
    await b.click()
    amt = pg.locator("#spend")
    await amt.fill(str(SPEND))
    o = pg.locator("section[aria-label=Order]")
    btn = o.get_by_role("button", name=re.compile(r"^Buy (Yes|No) for"))
    await btn.wait_for(timeout=15000)
    label = await btn.inner_text()
    await btn.click()
    txt = ""
    for _ in range(170):
        await pg.wait_for_timeout(700)
        txt = (await o.inner_text()).replace("\n", " | ")
        if re.search(r"\bdone\b", txt, re.I) or re.search(r"not sent", txt, re.I):
            break
    if tries > 1 and "Nothing was bought" in txt:
        # (the honest refusal of an order that found its offer re-priced, frequent on an hourly line in its last hour:
        #  a person tries again, and so does this, up to three times in all; every try is recorded)
        report.setdefault("retries", []).append({"at": time.strftime("%H:%M:%S"), "pick": pick, "said": txt[-200:]})
        save()
        await pg.wait_for_timeout(3000)
        return await buy(pg, w, pick, avoid, tries=tries - 1)
    e, b2 = w.take()
    ok = bool(re.search(r"\bdone\b", txt, re.I)) and not re.search(r"not sent", txt, re.I)
    step(f"buy {pick.capitalize()} on '{name}' ({label.strip()}): Done", ok, txt[-300:], console=e, network=b2, shot=await shot(pg, f"buy-{pick}"))
    strike = float(re.sub(r"[^\d.]", "", name.split("Above")[-1])) if "Above" in name else None
    return strike, name, ok


async def main():
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(PROFILE, headless=True, args=["--mute-audio"], viewport={"width": 1440, "height": 900})
        pg = ctx.pages[0] if ctx.pages else await ctx.new_page()
        w = Watch(pg)
        await sign_in(pg, w)
        me = await owner_of(pg)
        k_yes, name_yes, ok1 = await buy(pg, w, "yes")
        k_no, name_no, ok2 = await buy(pg, w, "no", avoid=name_yes)
        if not (ok1 and ok2):
            await ctx.close()
            return
        c0 = chain(me)
        legs = {round(l["strike"], 6): l for l in c0.get("legs", []) if l["asset"] == ASSET and l["series"] == "predict-hourly"}
        ly, ln = legs.get(round(k_yes, 6)), legs.get(round(k_no, 6))
        step("the chain holds both: Yes as a positive quantity, No as a negative one", bool(ly and ly["qty"] > 0 and ln and ln["qty"] < 0), f"yes {ly} | no {ln}")
        if not (ly and ln):
            await ctx.close()
            return
        await markets_page(pg)
        mine = (await pg.locator("h2", has_text="Your contracts").locator("xpath=following-sibling::ul[1]").inner_text()).replace("\n", " | ")
        step("Your contracts lists both, with the chain's quantities", str(int(ly["qty"])) in mine and str(int(abs(ln["qty"]))) in mine and name_yes.replace("?", "").split("Above")[-1].strip() in mine, mine[:400])
        expiry = ly["expiry"]
        print(f"waiting for the hour to close at {time.strftime('%H:%M:%S', time.localtime(expiry))} ...", flush=True)
        while time.time() < expiry + 15:
            await asyncio.sleep(min(60, max(1, expiry + 15 - time.time())))
            # (the page stays in use: the app's own settle help runs only while it is open)
            await pg.reload(wait_until="domcontentloaded")
        seen_settling = seen_settled = False
        paid = None
        for _ in range(36):
            await markets_page(pg)
            mine = (await pg.locator("main").inner_text()).replace("\n", " | ")
            seen_settling |= "Settling: waiting for the oracle price" in mine
            seen_settled |= bool(re.search(r"Settled at [\d,.]+, a price published \d+ s after the expiry", mine))
            c1 = chain(me)
            left = [l for l in c1.get("legs", []) if l["market"] in (ly["market"], ln["market"])]
            if not left:
                paid = c1
                break
            await asyncio.sleep(20)
        e, b = w.take()
        step("after the hour: the market settles and both positions are paid out (the chain no longer holds them)", paid is not None, f"seen settling {seen_settling}, settled {seen_settled}", console=e, network=b, shot=await shot(pg, "after-settlement"))
        if paid is None:
            await ctx.close()
            return
        s = tsx("scripts/e2e/settlement.ts", ASSET, str(expiry)).get("settlement")
        price = s["price"] if isinstance(s, dict) else None
        want = (ly["qty"] if price is not None and price > k_yes else 0) + (abs(ln["qty"]) if price is not None and price < k_no else 0)
        got = paid.get("collateral", 0) - c0.get("collateral", 0)
        step("the payout is what the oracle's settlement price says ($1 a winning contract), to the cent", price is not None and abs(got - want) < 0.01, f"settled on {price} (first push at or after {expiry}); Yes above {k_yes} x{ly['qty']}, No above {k_no} x{abs(ln['qty'])}: want ${want:.2f}, cash on chain +${got:.2f}")
        await pg.goto(BASE + "/portfolio", wait_until="networkidle")
        await pg.wait_for_timeout(6000)
        hist = (await pg.locator("main").inner_text()).replace("\n", " | ")
        lines = re.findall(r"Settled: [^|]*?(?:paid \$[\d,.]+|nothing paid|Paid \$[\d,.]+|Nothing paid)\.", hist)
        fmt = f"{price:,.2f}" if price is not None and ASSET == "SOL" else f"{price:,.0f}" if price is not None else "?"
        step("History has a Settled line for each, on the oracle's price, with what each paid", len([l for l in lines if f"settled on {fmt}" in l]) >= 2, " || ".join(lines)[:600], shot=await shot(pg, "history-settled"))
        await ctx.close()
    fails = [s for s in report["steps"] if not s["ok"]]
    print(f"\n{len(report['steps']) - len(fails)} of {len(report['steps'])} steps pass")


asyncio.run(main())

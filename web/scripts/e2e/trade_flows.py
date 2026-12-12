# E2E, signed in: a new test wallet on the local devnet build (the relay paying, Ankyra's RPC), headless
# and muted, at a desktop size. Each step records what the page said, the chain's account after it
# (scripts/e2e/account.ts), the console errors and the failed or 4xx/5xx requests while it ran, and a screenshot.
#   matrix   the Faucet; every Simple ticket SOL and BTC x long and short x 2x / 5x / 10x, opened, checked against the
#            chain (Portfolio's size and History's line) and closed; protected 20x (above the plain cap) opened with
#            Protect on, its renew switch off and on, the position closed with its protection; add margin (deposit)
#   pro      the Pro ticket at protected leverage above the plain cap (SOL 15x, BTC up to 30x) on its slider
#   inputs   the amount field with 0, a negative, letters, an exponent, two points, a size the book cannot fill
#   double   a double click on the ticket's button sends one order
#   broke    (a wallet never funded: the faucet is not used) the ticket offers test USDC instead of the order
#   phone    (the browser is a phone's, 375 px with touch) a plain long and a protected 20x short, opened and closed
#   smoke    one protected trade, end to end, and no console error or failed request (the production smoke)
# FILM_RPC names the devnet RPC the chain is read through:
#   python3 web/scripts/e2e/trade_flows.py <base url> <profile dir> <step...>   (default: matrix pro inputs double)
import asyncio, json, os, re, subprocess, sys, time
from urllib.parse import urlparse
from playwright.async_api import async_playwright

BASE = sys.argv[1].rstrip("/")
PROFILE = sys.argv[2]
PHONE = "phone" in sys.argv[3:]
STEPS = sys.argv[3:] or ["matrix", "pro", "inputs", "double"]
WEB = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(WEB, ".shots", "e2e", "trade")
os.makedirs(OUT, exist_ok=True)
# (E2E_TAG: runs side by side each keep their own report and screenshots: report-<tag>.json, <tag>-<name>.png)
TAG = os.environ.get("E2E_TAG", "")
REPORT = os.path.join(OUT, f"report-{TAG}.json" if TAG else "report.json")
report = json.load(open(REPORT)) if os.path.exists(REPORT) else {"steps": []}
ORDER = "section[aria-label=Order]"
# the honest refusal of a protection that could not be filled in full (the program's fill-or-kill; the market maker
# re-prices its books every tick): a person tries again, and so does this harness, once, and the report says so
REFUSED = "Protection could not be filled at this price. Nothing was opened. Try again."
report.setdefault("retries", [])


def save():
    json.dump(report, open(REPORT, "w"), indent=1)


def chain(owner):
    r = subprocess.run(["npx", "tsx", "scripts/e2e/account.ts", owner], cwd=WEB, capture_output=True, text=True, timeout=120)
    try:
        return json.loads(r.stdout.strip().splitlines()[-1])
    except Exception:  # noqa: BLE001
        return {"error": (r.stderr or r.stdout)[-300:]}


class Watch:
    """console errors and failed or 4xx/5xx requests while a step runs"""

    def __init__(self, pg):
        self.errs, self.bad = [], []
        pg.on("console", lambda m: self.errs.append(m.text[:240]) if m.type == "error" else None)
        pg.on("pageerror", lambda e: self.errs.append("pageerror: " + str(e)[:240]))
        pg.on("response", lambda r: self.bad.append(f"{r.status} {r.request.method} {urlparse(r.url).path}") if r.status >= 400 and urlparse(r.url).hostname in (urlparse(BASE).hostname,) else None)
        # (a request the page itself cancelled, net::ERR_ABORTED: the next navigation, or an AbortController for a read
        #  that was superseded: not a failure of our server; listed apart in the report, as in the other suites)
        pg.on("requestfailed", lambda r: (report.setdefault("listed_apart", []) if "ERR_ABORTED" in (r.failure or "") else self.bad).append(f"failed {urlparse(r.url).path} {r.failure}") if urlparse(r.url).hostname in (urlparse(BASE).hostname,) else None)

    def take(self):
        e, b = self.errs[:], self.bad[:]
        self.errs.clear()
        self.bad.clear()
        return e, b


def step(name, ok, detail="", **extra):
    rec = {"step": name, "ok": bool(ok), "detail": str(detail)[:600], "at": time.strftime("%H:%M:%S"), **extra}
    report["steps"].append(rec)
    save()
    print(("PASS " if ok else "FAIL ") + name + (f"  ({str(detail)[:200]})" if not ok and detail else ""), flush=True)
    return ok


async def shot(pg, name):
    f = os.path.join(OUT, (f"{TAG}-" if TAG else "") + re.sub(r"[^a-z0-9-]+", "-", name.lower()).strip("-") + ".png")
    await pg.screenshot(path=f)
    return os.path.relpath(f, WEB)


async def header(pg):
    return (await pg.locator("[data-app] header").inner_text()).replace("\n", " | ")


async def owner_of(pg):
    return await pg.evaluate("() => { try { return JSON.parse(localStorage.getItem('ankyra-session-devnet-v1') || '{}').address || null } catch (e) { return null } }")


async def order_text(pg):
    return (await pg.locator(ORDER).first.inner_text()).replace("\n", " | ")


async def settle_quote(pg, ms=1500, limit=20000):
    """wait until the order panel's text holds still for `ms`"""
    last, since, t0 = None, time.time(), time.time()
    while time.time() - t0 < limit / 1000:
        cur = await order_text(pg)
        if cur != last:
            last, since = cur, time.time()
        elif (time.time() - since) * 1000 >= ms:
            return cur
        await pg.wait_for_timeout(250)
    return last


ADDR = re.compile(r"[1-9A-HJ-NP-Za-km-z]{4}\u2026[1-9A-HJ-NP-Za-km-z]{4}")


async def sign_in(pg, w, fund=True):
    """a test wallet, signed in; funded from the Faucet when it holds under $500. Signed in = the header shows the
    wallet's address (a phone's header shows no balance: max-sm:hidden), and the balance is the chain's"""
    await pg.goto(BASE + "/trade/sol?testwallet=1", wait_until="networkidle")
    await pg.wait_for_timeout(2500)
    h = pg.locator("[data-app] header")
    if not ADDR.search(await h.inner_text()):
        await h.get_by_role("button", name="Sign in").first.click()
        await pg.wait_for_timeout(800)
        await pg.get_by_role("button", name="Use a test wallet kept in this browser").click()
        for _ in range(40):
            await pg.wait_for_timeout(500)
            if ADDR.search(await h.inner_text()):
                break
    e, b = w.take()
    me = await owner_of(pg)
    step("sign in with a test wallet", bool(ADDR.search(await h.inner_text())) and bool(me), await header(pg), console=e, network=b)
    bal = chain(me).get("wallet") if me else None
    if fund and bal is not None and bal < 500:
        await h.get_by_role("button", name="Faucet").click()
        c = {}
        for _ in range(45):
            await pg.wait_for_timeout(2000)
            c = chain(me)
            if c.get("wallet", 0) >= bal + 1000 - 0.01:
                break
        await pg.wait_for_timeout(1500)
        e, b = w.take()
        shown = f"${bal + 1000:,.2f} in wallet" in await h.inner_text() if not PHONE else True
        step("Faucet: $1,000 of test USDC arrives, and the chain agrees" + ("" if not PHONE else " (a phone's header shows no balance)"), shown and abs(c.get("wallet", 0) - (bal + 1000)) < 0.01, f"{await header(pg)} | chain wallet {c.get('wallet')}", console=e, network=b, shot=await shot(pg, "faucet"))
    elif bal is None:
        step("the wallet's balance can be read after sign-in", False, await header(pg))


async def ticket(pg, asset, side, amount, lev, protect):
    if not pg.url.startswith(f"{BASE}/trade/{asset.lower()}"):
        await pg.goto(f"{BASE}/trade/{asset.lower()}", wait_until="networkidle")
        await pg.wait_for_timeout(2500)
    simple = pg.get_by_role("radio", name="Simple", exact=True).first
    if await simple.count() and await simple.get_attribute("aria-checked") != "true":
        await simple.click()
        await pg.wait_for_timeout(800)
    o = pg.locator(ORDER).first
    await o.get_by_role("radiogroup", name="Direction").get_by_role("radio", name=side.capitalize()).click()
    amt = o.locator("input[inputmode=decimal]").first
    await amt.click()
    await pg.keyboard.press("ControlOrMeta+A")
    await pg.keyboard.type(str(amount))
    lv = o.get_by_role("radiogroup", name="Leverage").get_by_role("radio", name=f"{lev}x", exact=True)
    if not await lv.count():
        return None
    await lv.click()
    sw = o.get_by_role("switch", name="Protect")
    if await sw.count():
        on = await sw.get_attribute("aria-checked") == "true"
        if on != protect and await sw.is_enabled():
            await sw.click()
    return await settle_quote(pg)


async def submit_and_wait(pg, limit=120, retry=True):
    o = pg.locator(ORDER).first
    btn = o.locator("button").filter(has_text=re.compile(r"^Open (long|short)")).first
    for _ in range(20):
        if await btn.count() and await btn.is_enabled():
            break
        await pg.wait_for_timeout(500)
    if not await btn.count() or not await btn.is_enabled():
        return None, await order_text(pg)
    await btn.click()
    t0 = time.time()
    while time.time() - t0 < limit:
        await pg.wait_for_timeout(700)
        txt = await order_text(pg)
        if "DONE" in txt:
            return True, txt
        if re.search(r"did not go through|Try again|refused|failed", txt, re.I) and "Opening" not in txt:
            if retry and REFUSED in txt:
                report["retries"].append({"at": time.strftime("%H:%M:%S"), "where": pg.url, "said": REFUSED})
                save()
                await pg.wait_for_timeout(3000)
                return await submit_and_wait(pg, limit, retry=False)
            return False, txt
    return False, await order_text(pg)


async def portfolio_text(pg):
    await pg.goto(BASE + "/portfolio", wait_until="networkidle")
    await pg.wait_for_timeout(5000)
    return (await pg.locator("main").inner_text()).replace("\n", " | ")


async def close_from_portfolio(pg, asset, side):
    await pg.goto(BASE + "/portfolio", wait_until="networkidle")
    await pg.wait_for_timeout(4000)
    rows = pg.locator("main").get_by_role("button", name="Close", exact=True)
    n = await rows.count()
    if not n:
        return False, "no Close button"
    # (the row of this asset: the Close button whose row names it)
    target = None
    for i in range(n):
        row = rows.nth(i).locator("xpath=ancestor::*[self::tr or self::li or self::div][1]")
        if asset in (await row.inner_text()):
            target = rows.nth(i)
            break
    await (target or rows.first).click()
    grp = pg.get_by_role("group", name=f"Close the {asset} {side}")
    await grp.wait_for(timeout=15000)
    await grp.get_by_role("button", name=f"Close the {side}").click()
    # (this close's own receipt, "SOL short closed, and its protection sold back.": not an older History line, and not
    #  the instant between the button's "Closing" and the receipt appearing)
    t0 = time.time()
    while time.time() - t0 < 120:
        await pg.wait_for_timeout(800)
        txt = (await pg.locator("main").inner_text()).replace("\n", " | ")
        if re.search(rf"\b{asset} {side} closed\b", txt) and "Closing" not in txt:
            return True, txt
    return False, (await pg.locator("main").inner_text()).replace("\n", " | ")


def protection_sentence(txt):
    m = re.search(r"(and its protection sold back\.|Its \d+ protection contracts are kept[^|]*|Sold \d+ of \d+ protection contracts; \d+ kept[^|]*)", txt)
    return m.group(0) if m else "(no sentence about the protection)"


def protection_as_said(txt, legs, c):
    """the close's sentence about the protection against what the chain holds afterwards in those markets"""
    held = sum(abs(l["qty"]) for l in c.get("legs", []) if l["market"] in {x["market"] for x in legs})
    s = protection_sentence(txt)
    if s.startswith("and its protection sold back"):
        return held == 0
    m = re.match(r"Its (\d+) protection contracts are kept", s) or re.match(r"Sold \d+ of \d+ protection contracts; (\d+) kept", s)
    return bool(m) and held == int(m.group(1))


async def pro(pg, w):
    """the Pro ticket: protected leverage above the plain cap, set on its slider (SOL long 15x; BTC short at the most
    it offers up to 30x), opened, held to the chain (notional and protection), shown in Portfolio, closed"""
    me = await owner_of(pg)
    # (SOL with an order expiry of 1 min: place_protected_with_expiry; BTC with none: place_protected; both fill-or-kill)
    for asset, side, want, expiry in (("SOL", "long", 15, "1 min"), ("BTC", "short", 30, "None")):
        await pg.goto(f"{BASE}/trade/{asset.lower()}", wait_until="networkidle")
        await pg.wait_for_timeout(2500)
        mode = pg.get_by_role("radio", name="Pro", exact=True).first
        if await mode.get_attribute("aria-checked") != "true":
            await mode.click()
            await pg.wait_for_timeout(1500)
        t = pg.locator("aside[aria-label='Order ticket']")
        await t.get_by_role("radiogroup", name="Direction").get_by_role("radio", name=side.capitalize()).click()
        await t.get_by_role("radiogroup", name="Order type").get_by_role("radio", name="Market").click()
        rng = t.locator("input[type=range][aria-label=Leverage]")
        await rng.wait_for(timeout=15000)
        cap = float(await rng.get_attribute("max"))
        levx = min(want, cap)
        name = f"Pro: {asset} {side} {levx:g}x with protection, order expiry {expiry}"
        await t.get_by_role("radiogroup", name="Order expiry").get_by_role("radio", name=expiry, exact=True).click()
        await rng.evaluate("(el, v) => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, String(v)); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }", levx)
        notional = 20 * levx
        await t.get_by_label("Size", exact=True).fill(f"{notional:g}")
        await pg.wait_for_timeout(1500)
        sw = t.get_by_role("switch", name="Protect")
        step(f"{name}: Protect switches on by itself above the plain cap", await sw.get_attribute("aria-checked") == "true", await sw.get_attribute("aria-checked"))
        strikes = t.get_by_role("radiogroup", name="Protection strike").get_by_role("radio")
        if await strikes.count() and not await t.get_by_role("radiogroup", name="Protection strike").get_by_role("radio", checked=True).count():
            for i in range(await strikes.count()):
                if await strikes.nth(i).is_enabled():
                    await strikes.nth(i).click()
                    break
        btn = t.locator("button").filter(has_text=re.compile(r"^Open (long|short)"))
        for _ in range(40):
            if await btn.count() and await btn.first.is_enabled():
                break
            await pg.wait_for_timeout(500)
        if not (await btn.count() and await btn.first.is_enabled()):
            e, b = w.take()
            step(f"{name}: the ticket lets it open", False, (await t.inner_text()).replace("\n", " | ")[-400:], console=e, network=b, shot=await shot(pg, f"pro-{asset}-{side}"))
            continue
        txt = ""
        for attempt in range(2):
            await btn.first.click()
            for _ in range(170):
                await pg.wait_for_timeout(700)
                txt = (await t.inner_text()).replace("\n", " | ")
                if "DONE" in txt or "NOT SENT" in txt.upper():
                    break
            if attempt == 0 and REFUSED in txt:
                report["retries"].append({"at": time.strftime("%H:%M:%S"), "where": f"Pro {asset} {side}", "said": REFUSED})
                save()
                await pg.wait_for_timeout(3000)
                continue
            break
        e, b = w.take()
        c = chain(me)
        perp = next((p for p in c.get("perps", []) if p["asset"] == asset), None)
        legs = [l for l in c.get("legs", []) if l["asset"] == asset]
        got = abs(perp["size"]) * perp["entry"] if perp else 0
        ok = "DONE" in txt and perp and ((perp["size"] > 0) == (side == "long")) and bool(legs) and abs(got - notional) <= notional * 0.15
        step(f"{name}: opens; the chain holds the {side} (about ${notional:g} of {asset}) and its protection", ok, f"{txt[-240:]} | chain notional ${got:.2f}, legs {[(l['strike'], l['qty'], l['series']) for l in legs]}", console=e, network=b, shot=await shot(pg, f"pro-{asset}-{side}"))
        if not perp:
            continue
        pf = await portfolio_text(pg)
        dec = {"SOL": 3, "BTC": 4}[asset]
        shown = re.search(re.escape(f"{abs(perp['size']):.{dec}f}".rstrip("0").rstrip(".")) + rf" {asset}", pf)
        leg = legs[0] if legs else None
        strike = (f"{leg['strike']:,.2f}" if asset == "SOL" else f"{leg['strike']:,.0f}") if leg else "?"
        prot = bool(leg) and re.search(rf"protection on {asset} {side}", pf, re.I) and f"{int(abs(leg['qty']))} contracts" in pf and strike in pf
        step(f"{name}: Portfolio shows it as the chain has it, with its protection ({int(abs(leg['qty'])) if leg else '?'} contracts at {strike})", bool(shown) and bool(prot), pf[:500])
        ok, txt = await close_from_portfolio(pg, asset, side)
        e, b = w.take()
        c = chain(me)
        step(f"{name}: closes; the perp is gone on chain", ok and not any(p["asset"] == asset for p in c.get("perps", [])), f"{txt[-260:]}", console=e, network=b, shot=await shot(pg, f"pro-close-{asset}-{side}"))
        step(f"{name}: its protection is closed as the close says", protection_as_said(txt, legs, c), f"{protection_sentence(txt)} | chain holds {[(l['market'][:6], l['qty']) for l in c.get('legs', []) if l['market'] in {x['market'] for x in legs}]}")
    # back to Simple for the steps after this one
    await pg.goto(f"{BASE}/trade/sol", wait_until="networkidle")
    simple = pg.get_by_role("radio", name="Simple", exact=True).first
    if await simple.count() and await simple.get_attribute("aria-checked") != "true":
        await simple.click()


async def phone(pg, w):
    """at 375 px with touch (the context is a phone's): a plain SOL long and a protected 20x short opened from the ticket,
    held to the chain, shown in Portfolio, closed; no horizontal overflow on the way"""
    me = await owner_of(pg)
    over = lambda: pg.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
    for asset, side, lev, protect in (("SOL", "long", 2, False), ("SOL", "short", 20, True)):
        name = f"phone: {asset} {side} {lev}x{' with protection' if protect else ''}"
        q = await ticket(pg, asset, side, 20, lev, protect)
        if q is None:
            step(f"{name}: the ticket offers {lev}x", False, "no such leverage button")
            continue
        o_over = await over()
        done, txt = await submit_and_wait(pg)
        e, b = w.take()
        c = chain(me)
        perp = next((p for p in c.get("perps", []) if p["asset"] == asset), None)
        legs = [l for l in c.get("legs", []) if l["asset"] == asset]
        ok = bool(done) and perp and ((perp["size"] > 0) == (side == "long")) and (bool(legs) or not protect)
        step(f"{name}: opens from the ticket; the chain holds it", ok, f"{txt[-200:]} | chain {perp} legs {len(legs)}", console=e, network=b, shot=await shot(pg, f"phone-open-{side}"))
        pf = await portfolio_text(pg)
        p_over = await over()
        dec = {"SOL": 3, "BTC": 4}[asset]
        shown = perp and re.search(re.escape(f"{abs(perp['size']):.{dec}f}".rstrip("0").rstrip(".")) + rf" {asset}", pf)
        step(f"{name}: Portfolio shows it as the chain has it; no overflow at 375 px (ticket {o_over} px, Portfolio {p_over} px)", bool(shown) and o_over <= 0 and p_over <= 0, pf[:300] if not shown else "", shot=await shot(pg, f"phone-portfolio-{side}"))
        ok, txt = await close_from_portfolio(pg, asset, side)
        e, b = w.take()
        c = chain(me)
        step(f"{name}: closes from Portfolio; the chain no longer holds it", ok and not any(p["asset"] == asset for p in c.get("perps", [])), txt[-200:], console=e, network=b, shot=await shot(pg, f"phone-close-{side}"))
        if protect:
            step(f"{name}: its protection is closed as the close says", protection_as_said(txt, legs, c), protection_sentence(txt))


async def smoke(pg, w):
    """the production smoke: one protected trade on the Simple ticket, SOL long $20 at 20x, opened in one
    signature, held to the chain (the perp and its protection), its receipt giving the protection's price actually
    paid, shown in Portfolio with its protection and in History, closed with its protection; then the whole run,
    sign-in to close, without a console error or a failed request on our origin"""
    me = await owner_of(pg)
    asset, side, name = "SOL", "long", "smoke: SOL long 20x with protection"
    q = await ticket(pg, asset, side, 20, 20, True)
    if q is None:
        step(f"{name}: the ticket offers 20x", False, "no 20x button")
        return
    done, txt = await submit_and_wait(pg)
    e, b = w.take()
    c = chain(me)
    perp = next((p for p in c.get("perps", []) if p["asset"] == asset), None)
    legs = [l for l in c.get("legs", []) if l["asset"] == asset]
    step(f"{name}: opens in one signature; the chain holds the long and its protection", bool(done) and bool(perp) and perp["size"] > 0 and bool(legs), f"{txt[-240:]} | chain {perp} legs {[(l['strike'], l['qty'], l['series']) for l in legs]}", console=e, network=b, shot=await shot(pg, "smoke-open"))
    rc = re.search(r"Position and protection opened: (\d+) protection contracts at \$([\d.]+) each, \$([\d,]+\.\d\d)", txt)
    step(f"{name}: the receipt gives the protection's price actually paid", bool(rc) and bool(legs) and int(rc.group(1)) == int(sum(l["qty"] for l in legs)), txt[-240:])
    if not perp:
        return
    pf = await portfolio_text(pg)
    shown = re.search(re.escape(f"{abs(perp['size']):.3f}".rstrip("0").rstrip(".")) + rf" {asset}", pf)
    leg = legs[0] if legs else None
    prot = bool(leg) and re.search(rf"protection on {asset} {side}", pf, re.I) and f"{int(abs(leg['qty']))} contracts" in pf
    step(f"{name}: Portfolio shows it as the chain has it, with its protection", bool(shown) and bool(prot), pf[:400], shot=await shot(pg, "smoke-portfolio"))
    hist = re.search(rf"Opened a {side} of [\d.]+ {asset}", pf)
    step(f"{name}: History has the opening line", bool(hist), pf[-300:] if not hist else hist.group(0))
    ok, txt = await close_from_portfolio(pg, asset, side)
    e, b = w.take()
    c2 = chain(me)
    step(f"{name}: closes from Portfolio; the chain no longer holds it", ok and not any(p["asset"] == asset for p in c2.get("perps", [])), txt[-240:], console=e, network=b, shot=await shot(pg, "smoke-close"))
    step(f"{name}: its protection is closed as the close says", protection_as_said(txt, legs, c2), protection_sentence(txt))
    errs = [x for r in report["steps"] for x in (r.get("console") or [])]
    bad = [x for r in report["steps"] for x in (r.get("network") or [])]
    step("smoke: no console error and no failed request on our origin, from sign-in to close", not errs and not bad, {"console": errs[:5], "network": bad[:5]})


async def broke(pg, w):
    """a wallet with no test USDC: the ticket offers the faucet instead of the order, and says what it takes"""
    await pg.goto(BASE + "/trade/sol", wait_until="networkidle")
    await pg.wait_for_timeout(3000)
    q = await ticket(pg, "SOL", "long", 20, 2, False)
    o = pg.locator(ORDER).first
    btn = o.locator("button").filter(has_text=re.compile(r"^Open (long|short)")).first
    can = bool(await btn.count()) and await btn.is_enabled()
    txt = await order_text(pg)
    e, b = w.take()
    step("no test USDC: no order can be sent; the ticket offers 'Get test USDC' and says what the order takes and what the wallet holds", not can and "Get test USDC" in txt and re.search(r"takes \$[\d,.]+ from your wallet", txt) and "$0.00" in txt, txt[-300:], console=e, network=b, shot=await shot(pg, "broke"))


async def matrix(pg, w):
    me = await owner_of(pg)
    for asset in ("SOL", "BTC"):
        for side in ("long", "short"):
            for lev in (2, 5, 10):
                name = f"{asset} {side} {lev}x, Protect off"
                q = await ticket(pg, asset, side, 20, lev, False)
                if q is None:
                    step(f"{name}: the ticket offers {lev}x", False, "no such leverage button")
                    continue
                done, txt = await submit_and_wait(pg)
                e, b = w.take()
                c = chain(me)
                perp = next((p for p in c.get("perps", []) if p["asset"] == asset), None)
                size_ok = bool(perp) and ((perp["size"] > 0) == (side == "long"))
                step(f"{name}: opens (DONE), and the chain holds the {side}", bool(done) and size_ok, f"{txt[-220:]} | chain {perp}", console=e, network=b, shot=await shot(pg, f"open-{asset}-{side}-{lev}x"))
                pf = await portfolio_text(pg)
                # (the size as Portfolio writes it: SOL to 3 decimals, BTC to 4, trailing zeros dropped; lib/format size)
                dec = {"SOL": 3, "BTC": 4}[asset]
                shown = perp and re.search(re.escape(f"{abs(perp['size']):.{dec}f}".rstrip("0").rstrip(".")) + rf" {asset}", pf)
                step(f"{name}: Portfolio shows the position as the chain has it", bool(shown) and asset in pf, (pf[:300] if not shown else ""), shot=await shot(pg, f"portfolio-{asset}-{side}-{lev}x"))
                hist = re.search(rf"Opened a {side} of [\d.]+ {asset}", pf)
                step(f"{name}: History has the opening line", bool(hist), pf[-400:] if not hist else hist.group(0))
                ok, txt = await close_from_portfolio(pg, asset, side)
                e, b = w.take()
                c = chain(me)
                gone = not any(p["asset"] == asset for p in c.get("perps", []))
                step(f"{name}: closes, and the chain no longer holds it", ok and gone, f"{txt[-200:]} | chain perps {c.get('perps')}", console=e, network=b, shot=await shot(pg, f"close-{asset}-{side}-{lev}x"))
                pf = await portfolio_text(pg)
                hist = re.search(rf"Closed the {asset} {side}: (bought|sold) [\d.]+ {asset}", pf)
                step(f"{name}: History has the closing line", bool(hist), pf[-400:] if not hist else hist.group(0))
    # protected: 20x is above the plain caps (SOL 10x); Protect must be on, the renew switch works, close takes both
    for asset, side in (("SOL", "long"), ("SOL", "short")):
        name = f"{asset} {side} 20x with protection"
        q = await ticket(pg, asset, side, 20, 20, True)
        if q is None:
            step(f"{name}: the ticket offers 20x", False, "no 20x button")
            continue
        done, txt = await submit_and_wait(pg)
        e, b = w.take()
        c = chain(me)
        legs = [l for l in c.get("legs", []) if l["asset"] == asset]
        step(f"{name}: opens with its protection (perp and contracts on chain)", bool(done) and any(p["asset"] == asset for p in c.get("perps", [])) and bool(legs), f"{txt[-220:]} | legs {legs}", console=e, network=b, shot=await shot(pg, f"open-{asset}-{side}-20x-protected"))
        if not legs:
            continue
        await pg.goto(BASE + "/portfolio", wait_until="networkidle")
        await pg.wait_for_timeout(4000)
        sw = pg.get_by_role("switch", name="Renew this protection automatically").first
        if await sw.count():
            before = await sw.get_attribute("aria-checked")
            await sw.click()
            for _ in range(60):
                await pg.wait_for_timeout(1000)
                if await sw.get_attribute("aria-checked") != before:
                    break
            c2 = chain(me)
            leg2 = next((l for l in c2.get("legs", []) if l["market"] == legs[0]["market"]), {})
            e, b = w.take()
            step(f"{name}: renew switch off, and the chain's ceiling goes to 0", before == "true" and leg2.get("roll", -1) == 0, f"switch {before}->{await sw.get_attribute('aria-checked')} | chain roll {leg2.get('roll')}", console=e, network=b)
            await sw.click()
            for _ in range(60):
                await pg.wait_for_timeout(1000)
                if await sw.get_attribute("aria-checked") == "true":
                    break
            c3 = chain(me)
            leg3 = next((l for l in c3.get("legs", []) if l["market"] == legs[0]["market"]), {})
            e, b = w.take()
            step(f"{name}: renew switch on again, a ceiling on chain", leg3.get("roll", 0) > 0, f"chain roll {leg3.get('roll')}", console=e, network=b, shot=await shot(pg, f"renew-{asset}-{side}"))
        else:
            step(f"{name}: Portfolio shows the renew switch", False, "no switch")
        ok, txt = await close_from_portfolio(pg, asset, side)
        e, b = w.take()
        c = chain(me)
        step(f"{name}: closes; the perp is gone on chain", ok and not any(p["asset"] == asset for p in c.get("perps", [])), f"{txt[-260:]} | chain perps {c.get('perps')}", console=e, network=b, shot=await shot(pg, f"close-{asset}-{side}-20x"))
        step(f"{name}: its protection is closed as the close says (sold back: none left; kept: the chain holds what it says)", protection_as_said(txt, legs, c), f"{protection_sentence(txt)} | chain holds {[(l['market'][:6], l['qty']) for l in c.get('legs', []) if l['market'] in {x['market'] for x in legs}]}")
    # add margin: a deposit from the wallet into the margin account
    await pg.goto(BASE + "/portfolio", wait_until="networkidle")
    await pg.wait_for_timeout(4000)
    c0 = chain(me)
    form = pg.locator("main form").filter(has=pg.get_by_role("button", name="Deposit")).first
    if await form.count():
        await form.locator("input").first.fill("25")
        await form.get_by_role("button", name="Deposit").click()
        for _ in range(60):
            await pg.wait_for_timeout(1000)
            c1 = chain(me)
            if c1.get("collateral", 0) >= c0.get("collateral", 0) + 24.99:
                break
        e, b = w.take()
        step("add margin: a $25 deposit lands in the margin account", c1.get("collateral", 0) >= c0.get("collateral", 0) + 24.99, f"collateral {c0.get('collateral')} -> {c1.get('collateral')}", console=e, network=b, shot=await shot(pg, "deposit"))
        pf = await portfolio_text(pg)
        step("add margin: History has the deposit line", "$25.00 moved into your margin account." in pf, pf[-300:])
    else:
        step("add margin: Portfolio has a deposit form", False, "no form")


async def inputs(pg, w):
    await pg.goto(BASE + "/trade/sol", wait_until="networkidle")
    await pg.wait_for_timeout(3000)
    o = pg.locator(ORDER).first
    amt = o.locator("input[inputmode=decimal]").first
    # (the field takes digits and one point only: a minus sign or a letter typed is dropped, as a number field does, so
    #  '-5' leaves 5 and '1e9' leaves 19, both real amounts; what matters is that no negative, exponent or text gets
    #  through, and that an amount the book cannot fill is not sent)
    cases = (
        ("0", "no order for nothing", lambda v, can, t: not can),
        ("-5", "the minus sign is dropped: never a negative amount", lambda v, can, t: "-" not in v and v == "5"),
        ("abc", "letters are dropped: no amount, no order", lambda v, can, t: v == "" and not can),
        ("1e9", "no exponent gets through", lambda v, can, t: "e" not in v.lower() and v == "19"),
        ("1.2.3", "one decimal point at most", lambda v, can, t: v.count(".") <= 1),
        ("999999999", "far more than the book holds: not sent, the ticket offers the size it can fill", lambda v, can, t: not can and re.search(r"Lower the size to \$[\d,]+", t)),
    )
    for raw, want, ok_of in cases:
        await amt.click()
        await pg.keyboard.press("ControlOrMeta+A")
        await pg.keyboard.type(raw)
        await pg.wait_for_timeout(1500)
        val = await amt.input_value()
        txt = await order_text(pg)
        btn = o.locator("button").filter(has_text=re.compile(r"^Open (long|short)")).first
        can = bool(await btn.count()) and await btn.is_enabled()
        e, b = w.take()
        step(f"amount '{raw}': {want}", ok_of(val, can, txt) and not e, f"field '{val}' | {txt[:260]}", console=e, network=b, shot=await shot(pg, f"input-{raw}"))
    # the Pro ticket's fields keep the same: digits and the first point (its size, and a limit order's price)
    await pg.get_by_role("radio", name="Pro", exact=True).first.click()
    await pg.wait_for_timeout(1500)
    t = pg.locator("aside[aria-label='Order ticket']")
    await t.get_by_role("radiogroup", name="Order type").get_by_role("radio", name="Limit").click()
    await pg.wait_for_timeout(500)
    for label in ("Size", "Limit price"):
        f = t.get_by_label(label, exact=True)
        got = []
        for raw, kept in (("-5", "5"), ("abc", ""), ("1e9", "19"), ("1.2.3", "1.23")):
            await f.fill("")
            await f.press_sequentially(raw)
            got.append((raw, await f.input_value(), kept))
        e, b = w.take()
        step(f"Pro {label}: keeps digits and the first point only (-5, abc, 1e9, 1.2.3)", all(v == k for _, v, k in got) and not e, got, console=e, network=b)
    await t.get_by_label("Size", exact=True).fill("")
    await t.get_by_role("radiogroup", name="Order type").get_by_role("radio", name="Market").click()
    await pg.get_by_role("radio", name="Simple", exact=True).first.click()
    await pg.wait_for_timeout(1000)


async def double(pg, w):
    me = await owner_of(pg)
    before = chain(me)
    q = await ticket(pg, "SOL", "long", 15, 2, False)
    o = pg.locator(ORDER).first
    btn = o.locator("button").filter(has_text=re.compile(r"^Open (long|short)")).first
    await btn.dblclick()
    t0 = time.time()
    while time.time() - t0 < 120 and "DONE" not in await order_text(pg):
        await pg.wait_for_timeout(700)
    await pg.wait_for_timeout(6000)
    after = chain(me)
    sol = lambda c: next((p for p in c.get("perps", []) if p["asset"] == "SOL"), {"size": 0, "entry": 0})
    p0, p1 = sol(before), sol(after)
    # (one $15 order at 2x is about $30 of SOL; two would be about $60: the notional the chain added says which)
    added = abs(p1["size"]) * p1["entry"] - abs(p0["size"]) * p0["entry"]
    e, b = w.take()
    step("double click: one order, not two (the chain adds one $15 x 2 order, about $30 of SOL)", 24 <= added <= 36, f"SOL {p0['size']} -> {p1['size']} at {p1['entry']}: added ${added:.2f}", console=e, network=b, shot=await shot(pg, "double-click"))
    ok, txt = await close_from_portfolio(pg, "SOL", "long")
    w.take()


async def main():
    async with async_playwright() as p:
        size = {"viewport": {"width": 375, "height": 812}, "is_mobile": True, "has_touch": True, "device_scale_factor": 2} if PHONE else {"viewport": {"width": 1440, "height": 900}}
        ctx = await p.chromium.launch_persistent_context(PROFILE, headless=True, args=["--mute-audio"], **size)
        pg = ctx.pages[0] if ctx.pages else await ctx.new_page()
        w = Watch(pg)
        await sign_in(pg, w, fund="broke" not in STEPS)
        for s in STEPS:
            await {"matrix": matrix, "pro": pro, "inputs": inputs, "double": double, "broke": broke, "phone": phone, "smoke": smoke}[s](pg, w)
        await ctx.close()
    fails = [s for s in report["steps"] if not s["ok"]]
    if report["retries"]:
        print(f"retried after the honest protection refusal: {len(report['retries'])}")
    if report.get("listed_apart"):
        print("listed apart (cancelled by the page itself):", sorted(set(report["listed_apart"]))[:8])
    print(f"\n{len(report['steps']) - len(fails)} of {len(report['steps'])} steps pass")


asyncio.run(main())

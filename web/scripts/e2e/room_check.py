# E2E, the one-cent room on contract orders: the page is shown the outcome books' asks k cents
# below what they really are (the RPC answers rewritten in the browser), as if the book moved up k cents while the
# order was on its way. The program then sees the real book.
#   k = 1  the room (+1¢ over the quote's worst level) reaches the real price: the order fills, and what was paid is at
#          most the "at most" the ticket showed (and the receipt says the price actually paid)
#   k = 2  the room falls a cent short: refused whole, nothing on chain (fill-or-kill on protection; the guard on a
#          purchase)
# Each for a protected open (Simple ticket, SOL long 20x) and a contract bought on its own (Markets page, Yes on a
# weekly rung). --expect-refused is for a build without the room: there the same orders at k = 1 must be refused.
# Headless, muted; FILM_RPC names the devnet RPC the chain is read through.
#   python3 web/scripts/e2e/room_check.py <base url> <profile dir> [k ...] [--expect-refused]
import asyncio, base64, json, os, re, struct, subprocess, sys, time
from playwright.async_api import async_playwright

BASE, PROFILE = sys.argv[1].rstrip("/"), sys.argv[2]
KS = [int(a) for a in sys.argv[3:] if a.isdigit()] or [1, 2]
EXPECT_REFUSED = "--expect-refused" in sys.argv
WEB = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(WEB, ".shots", "e2e", "room")
os.makedirs(OUT, exist_ok=True)
TAG = os.path.basename(PROFILE.rstrip("/"))
REFUSED_PROTECTION = "Protection could not be filled at this price. Nothing was opened. Try again."
REFUSED_PURCHASE = "Nothing was bought: the offer moved before the order landed."
MARKET_LEN, ASKS_AT, ORDER_LEN = 8 + 216 + 64 * 2 * 64, 8 + 216 + 64 * 64, 64
checks = []
attempts = []


def check(name, ok, detail=""):
    checks.append({"name": name, "ok": bool(ok), "detail": str(detail)[:600]})
    print(("PASS " if ok else "FAIL ") + name + (f"  ({str(detail)[:260]})" if not ok and detail else ""), flush=True)


def chain(owner):
    r = subprocess.run(["npx", "tsx", "scripts/e2e/account.ts", owner], cwd=WEB, capture_output=True, text=True, timeout=120)
    try:
        return json.loads(r.stdout.strip().splitlines()[-1])
    except Exception:  # noqa: BLE001
        return {"error": (r.stderr or r.stdout)[-300:]}


def shift(b64, k):
    """an outcome market's data with every resting ask k ticks (cents) lower, never below 1; anything else: None"""
    raw = bytearray(base64.b64decode(b64))
    if len(raw) != MARKET_LEN or struct.unpack_from("<Q", raw, 8)[0] == 0:
        return None
    n = struct.unpack_from("<H", raw, 146)[0]
    for i in range(min(n, 64)):
        at = ASKS_AT + i * ORDER_LEN + 48
        struct.pack_into("<Q", raw, at, max(1, struct.unpack_from("<Q", raw, at)[0] - k))
    return base64.b64encode(bytes(raw)).decode()


def router(k, counter):
    async def rewrite(rt):
        resp = await rt.fetch()
        try:
            data = json.loads(await resp.text())
        except Exception:  # noqa: BLE001
            return await rt.fulfill(response=resp)
        for ans in data if isinstance(data, list) else [data]:
            res = ans.get("result") if isinstance(ans, dict) else None
            vals = [x.get("account") for x in res if isinstance(x, dict)] if isinstance(res, list) else res["value"] if isinstance(res, dict) and isinstance(res.get("value"), list) else [res["value"]] if isinstance(res, dict) and isinstance(res.get("value"), dict) else []
            for v in vals:
                if v and isinstance(v.get("data"), list) and v["data"][1] == "base64":
                    new = shift(v["data"][0], k)
                    if new:
                        v["data"][0] = new
                        counter["n"] += 1
        await rt.fulfill(response=resp, body=json.dumps(data), headers={**resp.headers, "content-type": "application/json"})

    async def route(rt):
        try:
            await rewrite(rt)
        except Exception:  # noqa: BLE001
            try:
                await rt.fallback()
            except Exception:  # noqa: BLE001
                pass
    return route


async def signed_in(ctx):
    pg = ctx.pages[0] if ctx.pages else await ctx.new_page()
    await pg.goto(BASE + "/trade/sol?testwallet=1", wait_until="networkidle")
    await pg.wait_for_timeout(2500)
    h = pg.locator("[data-app] header")
    if not re.search(r"[1-9A-HJ-NP-Za-km-z]{4}…[1-9A-HJ-NP-Za-km-z]{4}", await h.inner_text()):
        await h.get_by_role("button", name="Sign in").first.click()
        await pg.wait_for_timeout(800)
        await pg.get_by_role("button", name="Use a test wallet kept in this browser").click()
        await pg.wait_for_timeout(8000)
    me = await pg.evaluate("() => JSON.parse(localStorage.getItem('ankyra-session-devnet-v1') || '{}').address || null")
    c = chain(me)
    if c.get("wallet", 0) < 300:
        w0 = c.get("wallet", 0)
        await h.get_by_role("button", name="Faucet").click()
        for _ in range(45):
            await pg.wait_for_timeout(2000)
            if chain(me).get("wallet", 0) >= w0 + 1000 - 0.01:
                break
    return pg, me


def money(s):
    return float(s.replace("$", "").replace(",", ""))


async def protected_open(pg, me, k):
    """Simple ticket, SOL long $20 at 20x (protection required); returns what happened"""
    await pg.goto(BASE + "/trade/sol", wait_until="networkidle")
    await pg.wait_for_timeout(5000)
    o = pg.locator("section[aria-label=Order]").first
    simple = pg.get_by_role("radio", name="Simple", exact=True).first
    if await simple.get_attribute("aria-checked") != "true":
        await simple.click()
        await pg.wait_for_timeout(800)
    await o.get_by_role("radiogroup", name="Direction").get_by_role("radio", name="Long").click()
    amt = o.locator("input[inputmode=decimal]").first
    await amt.click()
    await pg.keyboard.press("ControlOrMeta+A")
    await pg.keyboard.type("20")
    await o.get_by_role("radiogroup", name="Leverage").get_by_role("radio", name="20x", exact=True).click()
    await pg.wait_for_timeout(3500)
    quote = (await o.inner_text()).replace("\n", " | ")
    m = re.search(r"Costs \$([\d,.]+)(?:, at most \$([\d,.]+))?\.", quote)
    c0 = chain(me)
    await o.locator("button").filter(has_text=re.compile(r"^Open long")).first.click()
    txt = ""
    for _ in range(170):
        await pg.wait_for_timeout(700)
        txt = (await o.inner_text()).replace("\n", " | ")
        if "DONE" in txt or REFUSED_PROTECTION in txt or "NOT SENT" in txt.upper():
            break
    await pg.screenshot(path=os.path.join(OUT, f"{TAG}-protect-k{k}.png"))
    c1 = chain(me)
    return {"quote": quote, "cost": money(m.group(1)) if m else None, "at_most": money(m.group(2)) if m and m.group(2) else (money(m.group(1)) if m else None), "txt": txt, "c0": c0, "c1": c1}


async def close_sol(pg):
    await pg.goto(BASE + "/portfolio", wait_until="networkidle")
    await pg.wait_for_timeout(4000)
    btn = pg.locator("main").get_by_role("button", name="Close", exact=True)
    if not await btn.count():
        return
    await btn.first.click()
    grp = pg.get_by_role("group", name=re.compile(r"Close the SOL (long|short)"))
    await grp.wait_for(timeout=15000)
    await grp.get_by_role("button", name=re.compile(r"^Close the (long|short)$")).click()
    for _ in range(120):
        await pg.wait_for_timeout(800)
        t = await pg.locator("main").inner_text()
        if re.search(r"\bSOL (long|short) closed\b", t) and "Closing" not in t:
            return


async def purchase(pg, me, k):
    """Markets page, SOL, Yes on the first weekly rung with an offer, $3; returns what happened"""
    await pg.goto(BASE + "/markets", wait_until="networkidle")
    await pg.wait_for_timeout(6000)
    target = None
    # (the ladder's heading is in a label style, upper case on screen: matched without regard to case)
    box = pg.locator("div.mt-6.border-t").filter(has_text=re.compile(r"weekly", re.I))
    # (a price button is labelled with the price in cents: "Yes at 22¢")
    cand = box.get_by_role("button", name=re.compile(r"^Yes at \d"))
    for i in range(await cand.count()):
        if await cand.nth(i).is_enabled():
            target = cand.nth(i)
            break
    if target is None:
        return {"error": "no weekly rung with a Yes offer"}
    await target.click()
    await pg.locator("#spend").fill("3")
    await pg.wait_for_timeout(1500)
    o = pg.locator("section[aria-label=Order]")
    panel = (await o.inner_text()).replace("\n", " | ")
    pay = re.search(r"You pay \| \$([\d,.]+)", panel)
    most = re.search(r"At most \| \$([\d,.]+)", panel)
    c0 = chain(me)
    await o.get_by_role("button", name=re.compile(r"^Buy (Yes|No) for")).click()
    txt = ""
    for _ in range(170):
        await pg.wait_for_timeout(700)
        txt = (await o.inner_text()).replace("\n", " | ")
        if re.search(r"\bdone\b", txt, re.I) or re.search(r"not sent", txt, re.I):
            break
    await pg.screenshot(path=os.path.join(OUT, f"{TAG}-buy-k{k}.png"))
    c1 = chain(me)
    return {"panel": panel, "pay": money(pay.group(1)) if pay else None, "at_most": money(most.group(1)) if most else None, "txt": txt, "c0": c0, "c1": c1}


def new_legs(c0, c1):
    before = {l["market"]: l for l in c0.get("legs", [])}
    out = []
    for l in c1.get("legs", []):
        b = before.get(l["market"])
        dq = l["qty"] - (b["qty"] if b else 0)
        if dq:
            out.append({"market": l["market"], "dq": dq, "dcost": round(l["cost"] - (b["cost"] if b else 0), 6), "strike": l["strike"], "series": l["series"]})
    return out


async def main():
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(PROFILE, headless=True, args=["--mute-audio"], viewport={"width": 1440, "height": 900})
        pg, me = await signed_in(ctx)
        perr = []
        pg.on("pageerror", lambda e: perr.append(str(e)[:200]))
        for k in KS:
            counter = {"n": 0}
            route = router(k, counter)
            # a protected open (k = 1 on the room build: up to three attempts, since the live book may also move a cent
            # while the order is on its way, which can only make it refuse; every attempt is recorded)
            tries = 3 if (k == 1 and not EXPECT_REFUSED) else 1
            for attempt in range(tries):
                await ctx.route("**/api/rpc", route)
                r = await protected_open(pg, me, k)
                await ctx.unroute_all(behavior="ignoreErrors")
                attempts.append({"case": f"protect k={k}", "attempt": attempt + 1, "opened": "DONE" in r["txt"]})
                if "DONE" in r["txt"]:
                    break
                await pg.wait_for_timeout(4000)
            legs = new_legs(r["c0"], r["c1"])
            opened = "DONE" in r["txt"]
            if EXPECT_REFUSED or k >= 2:
                check(f"protected open, book {k}¢ above the quote{' (a build without the room)' if EXPECT_REFUSED else ''}: refused whole, in plain words, nothing on chain", (not opened) and REFUSED_PROTECTION in r["txt"] and not legs and not any(x["asset"] == "SOL" for x in r["c1"].get("perps", [])), f"{r['txt'][-220:]} | new legs {legs} | rewritten {counter['n']}")
            else:
                paid = sum(x["dcost"] for x in legs)
                check(f"protected open, book {k}¢ above the quote: the room reaches it, it opens", opened and bool(legs), f"{r['txt'][-220:]} | rewritten {counter['n']}")
                check(f"protected open, book {k}¢ above the quote: paid ${paid:.2f} ≤ 'at most' ${r['at_most']} shown (quoted ${r['cost']})", opened and r["at_most"] is not None and paid <= r["at_most"] + 0.005, f"{legs} | quote {r['quote'][:240]}")
                m = re.search(r"Position and protection opened: (\d+) protection contracts at \$([\d.]+) each, \$([\d,]+\.\d\d)", r["txt"])
                check("protected open: the receipt says the price actually paid (the chain's figure, to the cent)", bool(m) and abs(money(m.group(3)) - paid) < 0.01, f"{r['txt'][-200:]} | chain paid {paid:.4f}")
                await close_sol(pg)
            # a contract bought on its own (the same attempts rule)
            for attempt in range(tries):
                await ctx.route("**/api/rpc", route)
                b = await purchase(pg, me, k)
                await ctx.unroute_all(behavior="ignoreErrors")
                ok_b = "error" not in b and bool(re.search(r"\bdone\b", b["txt"], re.I)) and not re.search(r"not sent", b["txt"], re.I)
                attempts.append({"case": f"purchase k={k}", "attempt": attempt + 1, "filled": ok_b})
                if ok_b or "error" in b:
                    break
                await pg.wait_for_timeout(4000)
            if "error" in b:
                check(f"purchase, book {k}¢ above the quote: a weekly rung with a Yes offer", False, b["error"])
                continue
            legs = new_legs(b["c0"], b["c1"])
            done = bool(re.search(r"\bdone\b", b["txt"], re.I)) and not re.search(r"not sent", b["txt"], re.I)
            if EXPECT_REFUSED or k >= 2:
                check(f"purchase, book {k}¢ above the quote{' (a build without the room)' if EXPECT_REFUSED else ''}: refused, nothing on chain", (not done) and not legs, f"{b['txt'][-220:]} | new legs {legs}")
            else:
                paid = sum(x["dcost"] for x in legs)
                check(f"purchase, book {k}¢ above the quote: the room reaches it, it fills", done and bool(legs), f"{b['txt'][-220:]}")
                check(f"purchase: paid ${paid:.2f} ≤ 'At most' ${b['at_most']} shown (You pay ${b['pay']})", done and b["at_most"] is not None and paid <= b["at_most"] + 0.005, f"{legs} | {b['panel'][:200]}")
                m = re.search(r"Bought (\d+) Yes at \$([\d.]+) each, \$([\d,]+\.\d\d)", b["txt"])
                check("purchase: the receipt says the price actually paid (the chain's figure, to the cent)", bool(m) and abs(money(m.group(3)) - paid) < 0.01, f"{b['txt'][-200:]} | chain paid {paid:.4f}")
        check("no page error", not perr, perr[:3])
        await ctx.close()
    print("attempts:", attempts)
    json.dump({"checks": checks, "attempts": attempts}, open(os.path.join(OUT, f"report-{TAG}.json"), "w"), indent=1)
    print(f"\n{sum(c['ok'] for c in checks)} of {len(checks)} checks pass")


asyncio.run(main())

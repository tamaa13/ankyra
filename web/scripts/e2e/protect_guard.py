# E2E, a protection that cannot fill: the page is shown the protection books' asks at 1 cent
# (the RPC answers rewritten in the browser: price_ticks of every resting ask on every outcome market), so the
# ticket quotes and sends a protection order that finds nothing to buy on chain. The margin account holds enough cash
# that the perp alone would pass the margin check: the case where, without a fill-or-kill on the protection, a 15x
# long could open unprotected. Expected: the order is refused as a whole, the
# ticket says "Protection could not be filled at this price. Nothing was opened. Try again.", and the chain holds no
# new position and no new contract. The program refuses it (fill-or-kill: ProtectionNotFilled) and the app has its
# own guard for it (lib/client/protectFill.ts): the same words whichever refuses. FILM_RPC names the devnet RPC the
# chain is read through.
#   python3 web/scripts/e2e/protect_guard.py <base url> <profile dir>
import asyncio, base64, json, os, re, struct, subprocess, sys, time
from urllib.parse import urlparse
from playwright.async_api import async_playwright

BASE, PROFILE = sys.argv[1].rstrip("/"), sys.argv[2]
WEB = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(WEB, ".shots", "e2e", "guard")
os.makedirs(OUT, exist_ok=True)
WORDS = "Protection could not be filled at this price. Nothing was opened. Try again."
# the Market account (program/client/src/idl/ankyra.json): 8 + 216 bytes of fields, then 64 bids and 64 asks of 64
# bytes each; strike_e6 at 8 (0 on a perp), ask_count (u16) at 146; an order's price_ticks at 48 within it
MARKET_LEN, ASKS_AT, ORDER_LEN = 8 + 216 + 64 * 2 * 64, 8 + 216 + 64 * 64, 64
checks = []


def check(name, ok, detail=""):
    checks.append({"name": name, "ok": bool(ok), "detail": str(detail)[:500]})
    print(("PASS " if ok else "FAIL ") + name + (f"  ({str(detail)[:240]})" if not ok and detail else ""), flush=True)


def chain(owner):
    r = subprocess.run(["npx", "tsx", "scripts/e2e/account.ts", owner], cwd=WEB, capture_output=True, text=True, timeout=120)
    try:
        return json.loads(r.stdout.strip().splitlines()[-1])
    except Exception:  # noqa: BLE001
        return {"error": (r.stderr or r.stdout)[-300:]}


def cheapen(b64):
    """an outcome market's data with every resting ask at 1 tick; anything else unchanged (None)"""
    raw = bytearray(base64.b64decode(b64))
    if len(raw) != MARKET_LEN or struct.unpack_from("<Q", raw, 8)[0] == 0:
        return None
    n = struct.unpack_from("<H", raw, 146)[0]
    for i in range(min(n, 64)):
        struct.pack_into("<Q", raw, ASKS_AT + i * ORDER_LEN + 48, 1)
    return base64.b64encode(bytes(raw)).decode()


async def main():
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(PROFILE, headless=True, args=["--mute-audio"], viewport={"width": 1440, "height": 900})
        pg = ctx.pages[0] if ctx.pages else await ctx.new_page()
        perr = []
        pg.on("pageerror", lambda e: perr.append(str(e)[:200]))
        await pg.goto(BASE + "/trade/sol?testwallet=1", wait_until="networkidle")
        await pg.wait_for_timeout(2500)
        h = pg.locator("[data-app] header")
        if "in wallet" not in await h.inner_text():
            await h.get_by_role("button", name="Sign in").first.click()
            await pg.wait_for_timeout(800)
            await pg.get_by_role("button", name="Use a test wallet kept in this browser").click()
            await pg.wait_for_timeout(8000)
        me = await pg.evaluate("() => JSON.parse(localStorage.getItem('ankyra-session-devnet-v1') || '{}').address || null")
        c0 = chain(me)
        # (a fresh wallet holds no test USDC: the Faucet first)
        if c0.get("wallet", 0) + c0.get("collateral", 0) < 250:
            w0 = c0.get("wallet", 0)
            await h.get_by_role("button", name="Faucet").click()
            for _ in range(45):
                await pg.wait_for_timeout(2000)
                c0 = chain(me)
                if c0.get("wallet", 0) >= w0 + 1000 - 0.01:
                    break
        # enough cash in the margin account for the perp alone ($400 at 20x needs $40 of initial margin without protection)
        if c0.get("collateral", 0) < 150:
            await pg.goto(BASE + "/portfolio", wait_until="networkidle")
            await pg.wait_for_timeout(4000)
            form = pg.locator("main form").filter(has=pg.get_by_role("button", name="Deposit")).first
            await form.locator("input").first.fill("200")
            await form.get_by_role("button", name="Deposit").click()
            for _ in range(60):
                await pg.wait_for_timeout(1000)
                if chain(me).get("collateral", 0) >= 150:
                    break
            c0 = chain(me)
        check("the margin account holds enough cash for the perp alone", c0.get("collateral", 0) >= 150, c0.get("collateral"))
        rewrote = {"n": 0}

        async def route(rt):
            try:
                await rewrite(rt)
            except Exception:  # noqa: BLE001
                # (a read still in flight when the page or the route goes away: nothing left to answer; or a read the
                #  rewrite could not fetch: the browser makes it itself)
                try:
                    await rt.fallback()
                except Exception:  # noqa: BLE001
                    pass

        async def rewrite(rt):
            resp = await rt.fetch()
            text = await resp.text()
            try:
                data = json.loads(text)
            except Exception:  # noqa: BLE001
                return await rt.fulfill(response=resp)
            for ans in data if isinstance(data, list) else [data]:
                res = ans.get("result") if isinstance(ans, dict) else None
                vals = []
                if isinstance(res, list):
                    vals = [x.get("account") for x in res if isinstance(x, dict)]
                elif isinstance(res, dict) and isinstance(res.get("value"), list):
                    vals = res["value"]
                elif isinstance(res, dict) and isinstance(res.get("value"), dict):
                    vals = [res["value"]]
                for v in vals:
                    if v and isinstance(v.get("data"), list) and v["data"][1] == "base64":
                        new = cheapen(v["data"][0])
                        if new:
                            v["data"][0] = new
                            rewrote["n"] += 1
            await rt.fulfill(response=resp, body=json.dumps(data), headers={**resp.headers, "content-type": "application/json"})

        await ctx.route("**/api/rpc", route)
        await pg.goto(BASE + "/trade/sol", wait_until="networkidle")
        await pg.wait_for_timeout(6000)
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
        await pg.wait_for_timeout(3000)
        quote = (await o.inner_text()).replace("\n", " | ")
        check("the page was shown the cheap asks (the simulation took)", rewrote["n"] > 0 and re.search(r"Protection cost \| \$\d", quote), f"{rewrote['n']} market reads rewritten | {quote[:300]}")
        btn = o.locator("button").filter(has_text=re.compile(r"^Open long"))
        await btn.first.click()
        txt = ""
        for _ in range(170):
            await pg.wait_for_timeout(700)
            txt = (await o.inner_text()).replace("\n", " | ")
            if WORDS in txt or "DONE" in txt:
                break
        await pg.screenshot(path=os.path.join(OUT, "guard.png"))
        check("the ticket says the protection could not be filled and nothing was opened", WORDS in txt and "DONE" not in txt, txt[-300:])
        await ctx.unroute_all(behavior="ignoreErrors")
        c1 = chain(me)
        sol = lambda c: next((x["size"] for x in c.get("perps", []) if x["asset"] == "SOL"), 0)
        legs = lambda c: sorted((l["market"], l["qty"]) for l in c.get("legs", []))
        check("the chain holds no new position and no new contract", sol(c1) == sol(c0) and legs(c1) == legs(c0), f"SOL {sol(c0)} -> {sol(c1)}; legs {legs(c0)} -> {legs(c1)}")
        check("no page error", not perr, perr[:3])
        await ctx.close()
    json.dump({"checks": checks}, open(os.path.join(OUT, "report.json"), "w"), indent=1)
    print(f"\n{sum(c['ok'] for c in checks)} of {len(checks)} checks pass")


asyncio.run(main())

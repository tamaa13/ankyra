# E2E, error paths with the network intercepted in the browser, on a signed-in test wallet:
#   rpc-down     every call to the app's RPC proxy (/api/rpc) answers 502: the page must say it cannot reach the
#                network, keep what it last knew or show none, never crash, and never let an order go
#   oracle-stale the proxy's answers pass, but the two PriceOracle accounts come back with a publish time an hour old:
#                the page must not price an order on it (no order placed), and say why
# Each: the page's own words, page errors (none allowed), the ticket's button state, a screenshot.
#   python3 web/scripts/e2e/error_paths.py <base url> <profile dir>
import asyncio, base64, json, os, re, struct, sys, time
from playwright.async_api import async_playwright

BASE, PROFILE = sys.argv[1].rstrip("/"), sys.argv[2]
WEB = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(WEB, ".shots", "e2e", "errors")
os.makedirs(OUT, exist_ok=True)
ORACLES = {"2ZtSwS3ZWkp5t1EfqjZqzF5m4qcKcvkuaUJygRnj9mVV", "H9ywJNPj2MgH6wbpeQiQ8zx1R3KcVNnTKLC4eq6AfXik"}
ORDER = "section[aria-label=Order]"
checks = []


def check(name, ok, detail=""):
    checks.append({"name": name, "ok": bool(ok), "detail": str(detail)[:500]})
    print(("PASS " if ok else "FAIL ") + name + (f"  ({str(detail)[:220]})" if not ok and detail else ""), flush=True)


async def signed_in(ctx):
    pg = ctx.pages[0] if ctx.pages else await ctx.new_page()
    await pg.goto(BASE + "/trade/sol?testwallet=1", wait_until="networkidle")
    await pg.wait_for_timeout(2500)
    h = pg.locator("[data-app] header")
    if "in wallet" not in await h.inner_text():
        await h.get_by_role("button", name="Sign in").first.click()
        await pg.wait_for_timeout(800)
        await pg.get_by_role("button", name="Use a test wallet kept in this browser").click()
        await pg.wait_for_timeout(8000)
    for _ in range(40):
        m = re.search(r"\$([\d,]+\.\d\d) in wallet", await h.inner_text())
        if m:
            if float(m.group(1).replace(",", "")) < 100:
                await h.get_by_role("button", name="Faucet").click()
                for _ in range(90):
                    await pg.wait_for_timeout(500)
                    if "$1,000.00 in wallet" in await h.inner_text():
                        break
            break
        await pg.wait_for_timeout(500)
    return pg


async def fill_ticket(pg):
    o = pg.locator(ORDER).first
    amt = o.locator("input[inputmode=decimal]").first
    await amt.click()
    await pg.keyboard.press("ControlOrMeta+A")
    await pg.keyboard.type("20")
    await o.get_by_role("radiogroup", name="Leverage").get_by_role("radio", name="2x", exact=True).click()
    await pg.wait_for_timeout(2500)
    btn = o.locator("button").filter(has_text=re.compile(r"^Open (long|short)")).first
    can = bool(await btn.count()) and await btn.is_enabled()
    return can, (await o.inner_text()).replace("\n", " | ")


async def main():
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(PROFILE, headless=True, args=["--mute-audio"], viewport={"width": 1440, "height": 900})
        pg = await signed_in(ctx)
        perr = []
        pg.on("pageerror", lambda e: perr.append(str(e)[:200]))
        # ── the RPC down ──────────────────────────────────────────────────────────────────────────────────────────
        async def down(route):
            await route.fulfill(status=502, content_type="application/json", body=json.dumps({"error": "upstream unavailable (simulated)"}))
        await ctx.route("**/api/rpc", down)
        await pg.goto(BASE + "/trade/sol", wait_until="domcontentloaded")
        await pg.wait_for_timeout(15000)
        body = (await pg.locator("body").inner_text()).replace("\n", " | ")
        can, txt = await fill_ticket(pg)
        await pg.screenshot(path=os.path.join(OUT, "rpc-down.png"))
        banner = await pg.locator("[role=status]").filter(has_text="Devnet is not answering").count()
        check("RPC down: the page says so in words, under the header (not only the header's dot)", banner > 0, body[:400])
        check("RPC down: no order can be sent", not can, txt[:300])
        check("RPC down: no page error", not perr, perr[:3])
        await ctx.unroute("**/api/rpc", down)
        # the network comes back: the page recovers by itself, without a reload
        back = False
        for _ in range(40):
            await pg.wait_for_timeout(1000)
            gone = await pg.locator("[role=status]").filter(has_text="Devnet is not answering").count() == 0
            priced = re.search(r"\d", (await pg.locator("h1").first.inner_text()) or "")
            if gone and priced:
                back = True
                break
        check("RPC back: the banner goes and the price comes, without a reload", back, (await pg.locator("body").inner_text())[:300].replace("\n", " | "))
        perr.clear()
        # ── the oracle stale ──────────────────────────────────────────────────────────────────────────────────────
        old = int(time.time()) - 3600

        async def stale(route):
            req = route.request
            try:
                payload = json.loads(req.post_data or "{}")
            except Exception:  # noqa: BLE001
                payload = {}
            calls = payload if isinstance(payload, list) else [payload]
            resp = await route.fetch()
            data = await resp.json()
            answers = data if isinstance(data, list) else [data]
            touched = False
            for call, ans in zip(calls, answers):
                if call.get("method") not in ("getMultipleAccounts", "getAccountInfo") or "result" not in ans:
                    continue
                keys = call["params"][0] if call["method"] == "getMultipleAccounts" else [call["params"][0]]
                vals = ans["result"]["value"] if call["method"] == "getMultipleAccounts" else [ans["result"]["value"]]
                for k, v in zip(keys, vals):
                    if k in ORACLES and v and isinstance(v.get("data"), list):
                        raw = bytearray(base64.b64decode(v["data"][0]))
                        raw[48:56] = struct.pack("<q", old)
                        v["data"][0] = base64.b64encode(bytes(raw)).decode()
                        touched = True
            await route.fulfill(response=resp, body=json.dumps(data), headers={**resp.headers, "content-type": "application/json"})
            if touched:
                stale.count += 1
        stale.count = 0
        await ctx.route("**/api/rpc", stale)
        await pg.goto(BASE + "/trade/sol", wait_until="domcontentloaded")
        await pg.wait_for_timeout(15000)
        body = (await pg.locator("body").inner_text()).replace("\n", " | ")
        can, txt = await fill_ticket(pg)
        await pg.screenshot(path=os.path.join(OUT, "oracle-stale.png"))
        check("oracle stale: the oracle's answers were rewritten (the simulation took)", stale.count > 0, stale.count)
        said = await pg.locator("[role=status]").filter(has_text=re.compile(r"SOL price not updated since \d\d:\d\d")).count()
        check("oracle stale: the page says the SOL price is not updated, since when, and what waits", said > 0 and "at most 5 minutes old" in body, body[:400])
        await pg.set_viewport_size({"width": 375, "height": 812})
        await pg.wait_for_timeout(800)
        check("oracle stale: the line shows on a phone too", await pg.locator("[role=status]").filter(has_text="SOL price not updated").first.is_visible())
        await pg.set_viewport_size({"width": 1440, "height": 900})
        check("oracle stale: no order can be priced on it", not can, txt[:300])
        check("oracle stale: no page error", not perr, perr[:3])
        await ctx.unroute("**/api/rpc", stale)
        await ctx.close()
    json.dump({"checks": checks}, open(os.path.join(OUT, "report.json"), "w"), indent=1)
    print(f"\n{sum(c['ok'] for c in checks)} of {len(checks)} checks pass")


asyncio.run(main())

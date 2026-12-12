"""
What one open tab asks of the RPC proxy (/api/rpc), by method, and what that costs in the RPC provider's credits per
hour (a program-account scan counts 10, every other call 1: the plan this runs on).

  python3 scripts/rpc-credits.py <base-url (a devnet build)> <seconds> [path=/trade/sol] [pro] [hidden] [idle] [stats]

  idle     no pointer or key input during the count (otherwise the pointer is moved every few seconds, as someone
           reading and using the page would)
  hidden   the tab is put in the background (visibilitychange) before the count
  pro      the Trade page's Pro screen
  stats    also print what the proxy itself sent upstream and what it answered from its memory (GET /api/rpc: a
           development build, or ANKYRA_RPC_TALLY=1). Run several of these at once to see what visitors share.

Needs Playwright for Python with Chromium. The first 12 s after the page loads are not counted (its first reads are
not the steady state). The README's figures ("What an open tab costs") were measured with it, signed out.
"""
import asyncio
import collections
import json
import sys
import urllib.request

from playwright.async_api import async_playwright

base, secs = sys.argv[1], int(sys.argv[2])
rest = sys.argv[3:]
path = next((a[5:] for a in rest if a.startswith("path=")), "/trade/sol")
WEIGHT = {"getProgramAccounts": 10}
HIDE = "() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); }"


def route_stats():
    try:
        with urllib.request.urlopen(base + "/api/rpc", timeout=5) as r:
            return json.loads(r.read().decode())
    except Exception as e:  # noqa: BLE001
        return {"error": str(e)[:80]}


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx = await b.new_context(viewport={"width": 1440, "height": 900})
        if "pro" in rest:
            await ctx.add_init_script("try { localStorage.setItem('ankyra-mode', 'pro') } catch (e) {}")
        pg = await ctx.new_page()
        seen = collections.Counter()
        counting = {"on": False}

        def on_req(r):
            if counting["on"] and "/api/rpc" in r.url and r.method == "POST":
                try:
                    j = r.post_data_json
                    for c in j if isinstance(j, list) else [j]:
                        seen[c.get("method", "?")] += 1
                except Exception:  # noqa: BLE001
                    seen["?"] += 1

        pg.on("request", on_req)
        await pg.goto(base + path, wait_until="domcontentloaded")
        await pg.wait_for_timeout(12000)  # (the page's first reads are not the steady state)
        if "hidden" in rest:
            await pg.evaluate(HIDE)
            await pg.wait_for_timeout(1000)
        before = route_stats() if "stats" in rest else None
        counting["on"] = True
        t = 0
        while t < secs:
            if "idle" not in rest and "hidden" not in rest:
                await pg.mouse.move(300 + (t * 37) % 600, 300 + (t * 17) % 300)
            await pg.wait_for_timeout(5000)
            t += 5
        counting["on"] = False
        after = route_stats() if "stats" in rest else None
        credits = sum(n * WEIGHT.get(m, 1) for m, n in seen.items())
        per_hour = credits * 3600 / secs
        what = ", ".join(a for a in rest if not a.startswith("path=")) or "in use"
        print(f"{path} ({what}), {secs} s: the tab asked {sum(seen.values())} times {dict(seen)} = {credits} credits if each reached the provider -> {per_hour:,.0f} an hour, {per_hour * 24:,.0f} a day")
        if before and after and "upstream" in after:
            up = {m: after["upstream"].get(m, 0) - before.get("upstream", {}).get(m, 0) for m in after["upstream"]}
            up = {m: n for m, n in up.items() if n}
            c = sum(n * WEIGHT.get(m, 1) for m, n in up.items())
            saved = sum(after.get("saved", {}).values()) - sum(before.get("saved", {}).values())
            print(f"    the route sent upstream {sum(up.values())} calls {up} = {c} credits -> {c * 3600 / secs:,.0f} an hour, {c * 86400 / secs:,.0f} a day; answered {saved} from its memory")
        await ctx.close()
        await b.close()


asyncio.run(main())

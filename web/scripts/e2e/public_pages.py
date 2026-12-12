# E2E, the public part: every page a visitor can open without signing in, at a desktop and a phone size.
# Per page: its HTTP status, console errors, failed or 4xx/5xx requests (other than the 404 page's own), horizontal
# overflow at 375 px. The landing's and the docs' internal links and anchors resolve; the landing's live price and
# CoinGecko's attribution; the 10 October page; OG and Twitter meta with an image that loads; the 404 page.
# Headless, muted. Writes web/.shots/e2e/public/report.json and screenshots beside it.
#   python3 web/scripts/e2e/public_pages.py [base url, default http://localhost:3201]
import asyncio, json, os, re, sys, time
from urllib.parse import urljoin, urlparse
from playwright.async_api import async_playwright

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://localhost:3201").rstrip("/")
WEB = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(WEB, ".shots", "e2e", "public")
os.makedirs(OUT, exist_ok=True)
VIEWS = {"desktop": {"viewport": {"width": 1440, "height": 900}, "device_scale_factor": 1}, "phone": {"viewport": {"width": 375, "height": 812}, "device_scale_factor": 2, "is_mobile": True, "has_touch": True}}
# (the oracle and price reads answer slowly at times; a page has this long to settle before it is judged)
SETTLE_MS = 6000

report = {"base": BASE, "pages": [], "links": [], "checks": []}


def check(name, ok, detail=""):
    report["checks"].append({"name": name, "ok": bool(ok), "detail": str(detail)[:400]})
    print(("PASS " if ok else "FAIL ") + name + (f"  ({str(detail)[:160]})" if detail and not ok else ""))


async def visit(ctx, path, view, expect_status=200, shot=None):
    pg = await ctx.new_page()
    errs, bad = [], []
    pg.on("console", lambda m: errs.append(m.text[:240]) if m.type == "error" else None)
    pg.on("pageerror", lambda e: errs.append("pageerror: " + str(e)[:240]))
    third = []
    ours = lambda u: urlparse(u).netloc == urlparse(BASE).netloc
    # (our origin's failures count; a third party's are listed apart: e.g. Privy's sign-in frame posting its CSP reports
    #  to its own collector, which Chromium drops (ERR_BLOCKED_BY_ORB): not our server, not our code)
    pg.on("response", lambda r: (bad if ours(r.url) else third).append(f"{r.status} {urlparse(r.url).netloc}{urlparse(r.url).path}") if r.status >= 400 and not (expect_status == 404 and urlparse(r.url).path == path) else None)
    # (a request the page itself cancelled, net::ERR_ABORTED, is not a failure of our server: listed apart)
    pg.on("requestfailed", lambda r: (third if (not ours(r.url) or "ERR_ABORTED" in (r.failure or "")) else bad).append(f"failed {urlparse(r.url).netloc}{urlparse(r.url).path} {r.failure}") if not r.url.startswith("data:") else None)
    resp = await pg.goto(BASE + path, wait_until="networkidle", timeout=60000)
    await pg.wait_for_timeout(SETTLE_MS)
    overflow = await pg.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
    title = await pg.title()
    # (the browser logs the 404 page's own status as a console error: that one is the page doing its job)
    if expect_status == 404:
        errs = [e for e in errs if "status of 404" not in e]
    rec = {"path": path, "view": view, "status": resp.status if resp else None, "title": title, "console_errors": errs, "bad_requests": bad, "third_party_failures": third, "overflow_px": overflow}
    report["pages"].append(rec)
    if shot:
        await pg.screenshot(path=os.path.join(OUT, f"{shot}-{view}.png"), full_page=False)
    return pg, rec


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--mute-audio"])
        for view, opts in VIEWS.items():
            ctx = await b.new_context(**opts)
            # the landing: links, anchors, live price, attribution, meta
            pg, rec = await visit(ctx, "/", view, shot="landing")
            links = await pg.evaluate("() => [...document.querySelectorAll('a[href]')].map(a => a.getAttribute('href'))")
            ids = set(await pg.evaluate("() => [...document.querySelectorAll('[id]')].map(e => e.id)"))
            if view == "desktop":
                # (the live price is read only once its block is on screen: the page saves the RPC until then)
                await pg.evaluate("() => document.getElementById('settlement')?.scrollIntoView({ block: 'center' })")
                await pg.wait_for_timeout(8000)
                price_block = await pg.evaluate("() => { const s = document.getElementById('settlement'); return s ? s.innerText : '' }")
                check("landing: the live price shows, from the oracle or CoinGecko", re.search(r"(in the program\u2019s oracle|on CoinGecko, the price)", price_block) and re.search(r"updated (just now|\d+ s ago)", price_block), price_block[-240:])
                credits = await pg.evaluate("() => [...document.querySelectorAll('a')].filter(a => a.textContent.trim() === 'Price data by CoinGecko').map(a => a.href)")
                check("landing: 'Price data by CoinGecko' links to CoinGecko (live price and footer)", len(credits) >= 2 and all(c.startswith("https://www.coingecko.com") for c in credits), credits)
                meta = await pg.evaluate("""() => Object.fromEntries([...document.querySelectorAll('meta[property], meta[name]')].map(m => [m.getAttribute('property') || m.getAttribute('name'), m.getAttribute('content')]))""")
                for k in ("og:title", "og:description", "og:image", "twitter:card", "twitter:image", "description"):
                    check(f"landing meta: {k}", bool(meta.get(k)), meta.get(k))
                check("landing meta: the title names Ankyra", "Ankyra" in rec["title"], rec["title"])
                check("landing meta: og:image is the site's own address", (meta.get("og:image") or "").startswith("https://ankyra.vercel.app/"), meta.get("og:image"))
                img = await pg.request.get(BASE + urlparse(meta.get("og:image") or "/opengraph-image.png").path)
                check("landing meta: the preview image loads (200, image/png)", img.status == 200 and "image/png" in img.headers.get("content-type", ""), f"{img.status} {img.headers.get('content-type')}")
                icons = await pg.evaluate("() => [...document.querySelectorAll('link[rel*=icon]')].map(l => l.getAttribute('href'))")
                for href in icons:
                    r = await pg.request.get(urljoin(BASE + "/", href))
                    check(f"landing: icon {href} loads", r.status == 200, r.status)
                internal = sorted({h for h in links if h and (h.startswith("/") or h.startswith("#"))})
                for h in internal:
                    path, _, frag = h.partition("#")
                    if path:
                        r = await pg.request.get(BASE + path)
                        ok = r.status == 200
                        if ok and frag:
                            html = await r.text()
                            ok = f'id="{frag}"' in html
                        report["links"].append({"from": "/", "href": h, "ok": ok, "status": r.status})
                        check(f"landing link {h}", ok, r.status)
                    elif frag:
                        check(f"landing anchor {h}", frag in ids, "no element with that id")
                external = sorted({h for h in links if h and h.startswith("http")})
                report["links"] += [{"from": "/", "href": h, "external": True} for h in external]
            await pg.close()
            # the app's pages, signed out
            for path, shot in (("/trade/sol", "trade-sol"), ("/trade/btc", "trade-btc"), ("/markets", "markets"), ("/portfolio", "portfolio")):
                pg, rec = await visit(ctx, path, view, shot=shot)
                if view == "desktop" and path == "/trade/sol":
                    credit = await pg.evaluate("() => [...document.querySelectorAll('a')].filter(a => a.textContent.trim() === 'Price data by CoinGecko').length")
                    check("trade: the CoinGecko attribution is on the page (chart and footer)", credit >= 2, credit)
                    legend = await pg.evaluate("() => [...document.querySelectorAll('p')].map(p => p.innerText).find(t => /candles/.test(t)) || ''")
                    check("trade: the chart says where its candles come from (CoinGecko)", "CoinGecko" in legend, legend)
                await pg.close()
            # the docs: the index, every page it links, and the anchors inside them
            pg, rec = await visit(ctx, "/docs", view, shot="docs")
            doc_links = sorted({h for h in await pg.evaluate("() => [...document.querySelectorAll('a[href^=\"/docs/\"]')].map(a => a.getAttribute('href'))") if h})
            await pg.close()
            if view == "desktop":
                check("docs: the index lists pages", len(doc_links) >= 10, len(doc_links))
            for h in doc_links if view == "desktop" else [h for h in doc_links if "10-october" in h or h.endswith("/introduction")]:
                path, _, frag = h.partition("#")
                pg, rec = await visit(ctx, path, view, shot=None if "10-october" not in path else "oct10")
                if frag:
                    has = await pg.evaluate(f"() => !!document.getElementById({json.dumps(frag)})")
                    check(f"docs anchor {h}", has)
                if view == "desktop":
                    inner = sorted({x for x in await pg.evaluate("() => [...document.querySelectorAll('article a[href], main a[href]')].map(a => a.getAttribute('href'))") if x and (x.startswith("/") or x.startswith("#"))})
                    for x in inner:
                        p2, _, f2 = x.partition("#")
                        if not p2:
                            ok = await pg.evaluate(f"() => !!document.getElementById({json.dumps(f2)})")
                            report["links"].append({"from": path, "href": x, "ok": ok})
                            if not ok:
                                check(f"docs link {path} -> {x}", False, "no element with that id")
                        else:
                            r = await pg.request.get(BASE + p2)
                            ok = r.status == 200 and (not f2 or f'id="{f2}"' in await r.text())
                            report["links"].append({"from": path, "href": x, "ok": ok, "status": r.status})
                            if not ok:
                                check(f"docs link {path} -> {x}", False, r.status)
                await pg.close()
            if view == "desktop":
                pg, rec = await visit(ctx, "/docs/10-october-2025", view)
                text = await pg.evaluate("() => document.body.innerText")
                check("10 October page: the figures render ($1.60, 162.39, +$10.95)", all(x in text for x in ("$1.60", "$162.39", "$10.95")), "")
                await pg.close()
            # the 404 page
            pg, rec = await visit(ctx, "/this-page-does-not-exist", view, expect_status=404, shot="404")
            check(f"404 ({view}): status 404 and the site's own page", rec["status"] == 404 and "Ankyra" in (await pg.evaluate("() => document.body.innerText")), rec["status"])
            await pg.close()
            await ctx.close()
        await b.close()
    for rec in report["pages"]:
        tag = f"{rec['path']} ({rec['view']})"
        if rec["path"] != "/this-page-does-not-exist":
            check(f"{tag}: status 200", rec["status"] == 200, rec["status"])
        check(f"{tag}: no console error", not rec["console_errors"], rec["console_errors"][:3])
        check(f"{tag}: no failed or 4xx/5xx request", not rec["bad_requests"], rec["bad_requests"][:4])
        if rec["view"] == "phone":
            check(f"{tag}: no horizontal overflow at 375 px", rec["overflow_px"] <= 0, f"{rec['overflow_px']} px")
    report["third_party_failures"] = sorted({x for rec in report["pages"] for x in rec.get("third_party_failures", [])})
    if report["third_party_failures"]:
        print("third-party failures (listed, not counted):", report["third_party_failures"])
    fails = [c for c in report["checks"] if not c["ok"]]
    report["summary"] = {"checks": len(report["checks"]), "failed": len(fails), "at": time.strftime("%Y-%m-%d %H:%M:%S")}
    json.dump(report, open(os.path.join(OUT, "report.json"), "w"), indent=1)
    print(f"\n{len(report['checks']) - len(fails)} of {len(report['checks'])} checks pass")


asyncio.run(main())

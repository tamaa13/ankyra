# E2E, sign-in as far as a headless browser can go: the dialog's three ways in, without sending anything
# real. Email: the field and its button (a malformed address keeps the button from sending; no code is requested, so
# no mail goes anywhere). Google: the button hands over to Google (a popup on accounts.google.com, closed at once).
# Connect a wallet: the list of wallets (none installed here: each offers to get it). Then a test wallet signs in and
# the signed-in pages are checked at 375 px for horizontal overflow, with their console errors and failed requests.
#   python3 web/scripts/e2e/signin_checks.py <base url> <profile dir>
import asyncio, json, os, re, sys
from urllib.parse import urlparse
from playwright.async_api import async_playwright

BASE, PROFILE = sys.argv[1].rstrip("/"), sys.argv[2]
WEB = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(WEB, ".shots", "e2e", "signin")
os.makedirs(OUT, exist_ok=True)
checks = []
apart = []


def check(name, ok, detail=""):
    checks.append({"name": name, "ok": bool(ok), "detail": str(detail)[:400]})
    print(("PASS " if ok else "FAIL ") + name + (f"  ({str(detail)[:200]})" if not ok and detail else ""), flush=True)


def watch(pg):
    errs, bad, third = [], [], []
    ours = lambda u: urlparse(u).netloc == urlparse(BASE).netloc
    pg.on("console", lambda m: errs.append(m.text[:200]) if m.type == "error" else None)
    pg.on("pageerror", lambda e: errs.append("pageerror: " + str(e)[:200]))
    pg.on("response", lambda r: (bad if ours(r.url) else third).append(f"{r.status} {urlparse(r.url).netloc}{urlparse(r.url).path}") if r.status >= 400 else None)
    # (a request the page itself cancelled, net::ERR_ABORTED: the next navigation, or an AbortController for a read
    #  that was superseded: not a failure of our server; kept apart, in `third`, with its reason)
    pg.on("requestfailed", lambda r: (third if (not ours(r.url) or "ERR_ABORTED" in (r.failure or "")) else bad).append(f"failed {urlparse(r.url).netloc}{urlparse(r.url).path} {r.failure}") if not r.url.startswith("data:") else None)
    return errs, bad, third


async def open_dialog(pg):
    await pg.goto(BASE + "/trade/sol", wait_until="networkidle")
    await pg.wait_for_timeout(3000)
    await pg.locator("[data-app] header").get_by_role("button", name="Sign in").first.click()
    dlg = pg.get_by_role("dialog")
    await dlg.wait_for(timeout=15000)
    await pg.wait_for_timeout(1500)
    return dlg


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--mute-audio"])
        for view, opts in (("desktop", {"viewport": {"width": 1440, "height": 900}}), ("phone", {"viewport": {"width": 375, "height": 812}, "is_mobile": True, "has_touch": True, "device_scale_factor": 2})):
            ctx = await b.new_context(**opts)
            pg = await ctx.new_page()
            errs, bad, third = watch(pg)
            dlg = await open_dialog(pg)
            text = (await dlg.inner_text()).replace("\n", " | ")
            check(f"dialog ({view}): the three ways in are offered", all(x in text for x in ("Continue with Google", "Email me a code", "Connect a wallet", "Not now")), text)
            await pg.screenshot(path=os.path.join(OUT, f"dialog-{view}.png"))
            email = dlg.get_by_role("textbox").first
            send = dlg.get_by_role("button", name="Email me a code")
            await email.fill("not-an-address")
            await pg.wait_for_timeout(400)
            await send.click()
            await pg.wait_for_timeout(1200)
            after = (await dlg.inner_text()).replace("\n", " | ")
            check(f"email ({view}): a malformed address is refused before anything is sent", "code" not in after.lower().split("email me a code")[-1] or re.search(r"valid|address", after, re.I), after[:300])
            await email.fill("")
            if view == "desktop":
                # (Privy hands over to Google in the same tab: its oauth/init, then Google's own sign-in page, which a
                #  real account would finish; nobody's account is used here)
                await dlg.get_by_role("button", name="Continue with Google").click()
                try:
                    await pg.wait_for_url(re.compile(r"https://accounts\.google\.com/"), timeout=20000)
                    check("Google: the button hands over to Google's sign-in (with Privy's callback)", True, pg.url[:120])
                except Exception as e:  # noqa: BLE001
                    check("Google: the button hands over to Google's sign-in (with Privy's callback)", False, f"{pg.url[:120]} {str(e)[:120]}")
                # (Google's page is not ours: its console and requests are not counted)
                errs.clear(); bad.clear(); third.clear()
                dlg = await open_dialog(pg)
            await dlg.get_by_role("button", name="Connect a wallet").click()
            await pg.wait_for_timeout(1500)
            wtext = (await pg.get_by_role("dialog").inner_text()).replace("\n", " | ")
            check(f"connect a wallet ({view}): the wallets are listed", re.search(r"Phantom|Solflare|Backpack", wtext), wtext[:300])
            await pg.screenshot(path=os.path.join(OUT, f"wallets-{view}.png"))
            overflow = await pg.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
            if view == "phone":
                check("dialog (phone): no horizontal overflow at 375 px", overflow <= 0, f"{overflow} px")
            check(f"dialog ({view}): no console error", not errs, errs[:3])
            check(f"dialog ({view}): no failed request on our origin", not bad, bad[:3])
            await ctx.close()
        # signed in with a test wallet, at 375 px: every app page, no overflow, no console error
        ctx = await p.chromium.launch_persistent_context(PROFILE, headless=True, args=["--mute-audio"], viewport={"width": 375, "height": 812}, is_mobile=True, has_touch=True, device_scale_factor=2)
        pg = ctx.pages[0] if ctx.pages else await ctx.new_page()
        errs, bad, third = watch(pg)
        await pg.goto(BASE + "/trade/sol?testwallet=1", wait_until="networkidle")
        await pg.wait_for_timeout(2500)
        h = pg.locator("[data-app] header")
        if "in wallet" not in await h.inner_text():
            await h.get_by_role("button", name="Sign in").first.click()
            await pg.wait_for_timeout(800)
            await pg.get_by_role("button", name="Use a test wallet kept in this browser").click()
            await pg.wait_for_timeout(8000)
        check("phone: a test wallet signs in", "in wallet" in await h.inner_text() or await pg.evaluate("() => !!localStorage.getItem('ankyra-session-devnet-v1')"), (await h.inner_text())[:200])
        for path in ("/trade/sol", "/trade/btc", "/markets", "/portfolio"):
            await pg.goto(BASE + path, wait_until="networkidle")
            await pg.wait_for_timeout(5000)
            overflow = await pg.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
            await pg.screenshot(path=os.path.join(OUT, "signed-in-phone" + path.replace("/", "-") + ".png"), full_page=True)
            check(f"signed in, phone {path}: no horizontal overflow at 375 px", overflow <= 0, f"{overflow} px")
        check("signed in, phone: no console error", not errs, errs[:3])
        check("signed in, phone: no failed request on our origin", not bad, bad[:3])
        if third:
            print("listed apart (other origins, or cancelled by the page itself):", sorted(set(third))[:8])
            apart.extend(sorted(set(third)))
        await ctx.close()
        await b.close()
    json.dump({"checks": checks, "listed_apart": apart}, open(os.path.join(OUT, "report.json"), "w"), indent=1)
    print(f"\n{sum(c['ok'] for c in checks)} of {len(checks)} checks pass")


asyncio.run(main())

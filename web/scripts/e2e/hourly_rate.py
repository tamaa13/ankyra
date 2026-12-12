# E2E, how often a purchase on an hourly line is refused (with the one-cent room, more than one refusal in five
# attempts is a FAIL). Five purchases of $1 on the current hourly set, Yes and No in turn across its lines, each
# from a freshly loaded Markets page, nothing simulated: the live book. Each filled one is held to the chain (the
# contracts, and what was paid against the "At most" shown and against the receipt); each refusal must have left the
# chain as it was. FILM_RPC names the devnet RPC the chain is read through.
#   python3 web/scripts/e2e/hourly_rate.py <base url> <profile dir> [attempts, default 5]
import asyncio, json, os, re, subprocess, sys, time
from playwright.async_api import async_playwright

BASE, PROFILE = sys.argv[1].rstrip("/"), sys.argv[2]
N = int(sys.argv[3]) if len(sys.argv) > 3 else 5
WEB = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(WEB, ".shots", "e2e", "hourly")
os.makedirs(OUT, exist_ok=True)
TAG = os.path.basename(PROFILE.rstrip("/"))
checks, tries = [], []


def check(name, ok, detail=""):
    checks.append({"name": name, "ok": bool(ok), "detail": str(detail)[:600]})
    print(("PASS " if ok else "FAIL ") + name + (f"  ({str(detail)[:260]})" if not ok and detail else ""), flush=True)


def chain(owner):
    r = subprocess.run(["npx", "tsx", "scripts/e2e/account.ts", owner], cwd=WEB, capture_output=True, text=True, timeout=120)
    try:
        return json.loads(r.stdout.strip().splitlines()[-1])
    except Exception:  # noqa: BLE001
        return {"error": (r.stderr or r.stdout)[-300:]}


def legs_delta(c0, c1):
    before = {l["market"]: l for l in c0.get("legs", [])}
    out = []
    for l in c1.get("legs", []):
        b = before.get(l["market"])
        dq = l["qty"] - (b["qty"] if b else 0)
        if dq:
            out.append({"market": l["market"], "dq": dq, "dcost": round(l["cost"] - (b["cost"] if b else 0), 6)})
    return out


async def main():
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(PROFILE, headless=True, args=["--mute-audio"], viewport={"width": 1440, "height": 900})
        pg = ctx.pages[0] if ctx.pages else await ctx.new_page()
        perr = []
        pg.on("pageerror", lambda e: perr.append(str(e)[:200]))
        await pg.goto(BASE + "/markets?testwallet=1", wait_until="networkidle")
        await pg.wait_for_timeout(2500)
        h = pg.locator("[data-app] header")
        if not re.search(r"[1-9A-HJ-NP-Za-km-z]{4}\u2026[1-9A-HJ-NP-Za-km-z]{4}", await h.inner_text()):
            await h.get_by_role("button", name="Sign in").first.click()
            await pg.wait_for_timeout(800)
            await pg.get_by_role("button", name="Use a test wallet kept in this browser").click()
            await pg.wait_for_timeout(8000)
        me = await pg.evaluate("() => JSON.parse(localStorage.getItem('ankyra-session-devnet-v1') || '{}').address || null")
        if chain(me).get("wallet", 0) < 50:
            await h.get_by_role("button", name="Faucet").click()
            for _ in range(45):
                await pg.wait_for_timeout(2000)
                if chain(me).get("wallet", 0) >= 50:
                    break
        for i in range(N):
            pick = "Yes" if i % 2 == 0 else "No"
            await pg.goto(BASE + "/markets", wait_until="networkidle")
            await pg.wait_for_timeout(6000)
            box = pg.locator("div.mt-6.border-t").filter(has_text=re.compile(r"closes \d\d:\d\d", re.I))
            btns = box.get_by_role("button", name=re.compile(rf"^{pick} at \d"))
            enabled = [j for j in range(await btns.count()) if await btns.nth(j).is_enabled()]
            if not enabled:
                tries.append({"attempt": i + 1, "pick": pick, "result": "no offer"})
                continue
            b = btns.nth(enabled[i // 2 % len(enabled)])
            label = await b.get_attribute("aria-label")
            await b.click()
            await pg.locator("#spend").fill("1")
            await pg.wait_for_timeout(1500)
            o = pg.locator("section[aria-label=Order]")
            panel = (await o.inner_text()).replace("\n", " | ")
            most = re.search(r"At most \| \$([\d,]+\.\d\d)", panel)
            c0 = chain(me)
            buy = o.get_by_role("button", name=re.compile(r"^Buy (Yes|No) for"))
            if not await buy.count():
                tries.append({"attempt": i + 1, "pick": pick, "line": label, "result": "no buy button", "panel": panel[-200:]})
                continue
            await buy.click()
            txt = ""
            for _ in range(170):
                await pg.wait_for_timeout(700)
                txt = (await o.inner_text()).replace("\n", " | ")
                if re.search(r"\bdone\b", txt, re.I) or re.search(r"not sent", txt, re.I):
                    break
            c1 = chain(me)
            d = legs_delta(c0, c1)
            done = bool(re.search(r"\bdone\b", txt, re.I)) and not re.search(r"not sent", txt, re.I)
            said = re.search(r"(Bought [^|]*?|Nothing was bought[^|]*?|Protection could not[^|]*?)(?= \| |$)", txt)
            rec = {"attempt": i + 1, "at": time.strftime("%H:%M:%S"), "pick": pick, "line": label, "result": "filled" if done else "refused", "at_most": most.group(1) if most else None, "chain": d, "said": said.group(1) if said else txt[-300:]}
            if done:
                # (what the buyer paid: a Yes leg's cost is its price; a No is held as Yes sold, its cost the premium
                #  received, negative, and the buyer pays $1 less that premium a contract)
                paid = sum((abs(x["dq"]) + x["dcost"]) if x["dq"] < 0 else x["dcost"] for x in d)
                m = re.search(rf"Bought (\d+) {pick} at \$([\d.]+) each, \$([\d,]+\.\d\d)", txt)
                rec["ok"] = bool(d) and most is not None and paid <= float(most.group(1).replace(",", "")) + 0.005 and bool(m) and abs(float(m.group(3).replace(",", "")) - paid) < 0.01
                rec["paid"] = round(paid, 4)
            else:
                rec["ok"] = not d
            tries.append(rec)
            print(json.dumps({k: rec[k] for k in ("attempt", "pick", "line", "result", "ok") if k in rec}), flush=True)
        refused = sum(1 for t in tries if t.get("result") == "refused")
        attempted = sum(1 for t in tries if t.get("result") in ("filled", "refused"))
        check(f"hourly purchases: {refused} refused of {attempted} attempted (FAIL above 1 in 5)", attempted >= N and refused <= 1, tries)
        check("every filled purchase: the chain holds it, paid ≤ 'At most', and the receipt gives the paid price to the cent", all(t.get("ok") for t in tries if t.get("result") == "filled"), [t for t in tries if t.get("result") == "filled" and not t.get("ok")])
        check("every refusal left the chain as it was", all(t.get("ok") for t in tries if t.get("result") == "refused"), [t for t in tries if t.get("result") == "refused" and not t.get("ok")])
        check("no page error", not perr, perr[:3])
        await ctx.close()
    json.dump({"checks": checks, "tries": tries}, open(os.path.join(OUT, f"report-{TAG}.json"), "w"), indent=1)
    print(f"\n{sum(c['ok'] for c in checks)} of {len(checks)} checks pass")


asyncio.run(main())

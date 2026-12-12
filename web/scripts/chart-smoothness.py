"""
How smoothly the Trade chart plays under a hand: timed frame by frame (requestAnimationFrame) in a real browser while
  - it is left alone (live prices arriving),
  - the pointer sweeps across the plot (the crosshair, its tags and the readout following it),
  - the chart is dragged back and forth through its history,
  - the wheel zooms it in and out.
On the phone set-up the same four are done by touch: a press-and-hold that is then moved (the crosshair), a sideways
drag, and a pinch.

  python3 scripts/chart-smoothness.py [url] [--seconds 5] [--headed]

The Trade page has a Simple screen and a Pro screen (the Simple|Pro switch, kept in this browser as "ankyra-mode").
The hand's parts are measured on the Pro screen, where the chart has its crosshair, its candle sizes and its history
to go back through; the script chooses it before the page loads. --simple measures the Simple screen instead, where
the chart is fixed: there only the part left alone and the layout shift mean anything.

Needs Playwright for Python with Chromium (pip install playwright; playwright install chromium). Runs three times, as
scripts/hero-smoothness.py does: a 1440x900 desktop, the same with the CPU slowed four times, and a 390x844 phone
(touch, three device pixels per pixel, CPU slowed four times as a phone's is). For each part it prints the average
frames per second, the share of frames that took over 20 ms, the worst frame, and how many times the chart drew
(window.__ankyraChart.draws, set by src/components/trade/chartCanvas.ts: it draws only when something changed, so a
low number while left alone is right, and a number near the frame count under a hand shows the hand was followed).
The pass line: 55 fps or more on average, under 3% of frames over 20 ms, worst under 50 ms.

It also says how much the page moved while it loaded: the layout shift over the first 10 seconds of a cold load,
signed out (the sum of the browser's own 'layout-shift' entries that no input caused; what Lighthouse calls CLS).
The pass line for that: under 0.02. The same check runs on any pages by themselves, on a 1440x900 desktop and a
390x844 phone, with nothing slowed:

  python3 scripts/chart-smoothness.py --cls http://localhost:3200/markets http://localhost:3200/portfolio [--shifts] [--pro]

(--pro: with the Pro screen chosen; without it the page is as a first visit finds it, Simple.)

--shifts lists each shift: when, how much, and which elements moved from where to where.

Run it against a production build (next build, next start): a development server compiles and checks as it goes, and
its numbers say little. Chromium draws with the GPU here (the script says which renderer it got).
"""
import argparse
import asyncio
import math
import statistics

from playwright.async_api import async_playwright

ap = argparse.ArgumentParser()
ap.add_argument("url", nargs="?", default="http://localhost:3200/trade/sol")
ap.add_argument("--seconds", type=float, default=5.0, help="how long each part lasts")
ap.add_argument("--headed", action="store_true")
ap.add_argument("--cls", nargs="+", metavar="URL", help="only measure the layout shift of these pages' first 10 s")
ap.add_argument("--shifts", action="store_true", help="list every layout shift and what moved")
ap.add_argument("--pro", action="store_true", help="with --cls: measure with the Pro screen chosen")
ap.add_argument("--simple", action="store_true", help="measure the Simple screen (the chart fixed): left alone and layout shift only")
args = ap.parse_args()

RECORD = """
() => {
  window.__ft = [];
  window.__d0 = (window.__ankyraChart || {}).draws || 0;
  let last = 0;
  const loop = (t) => { if (last) window.__ft.push(t - last); last = t; window.__rec = requestAnimationFrame(loop); };
  window.__rec = requestAnimationFrame(loop);
}
"""
STOP = "() => { cancelAnimationFrame(window.__rec); const f = window.__ft; window.__ft = []; return { ft: f, draws: ((window.__ankyraChart || {}).draws || 0) - window.__d0 }; }"
RENDERER = """
() => { try { const g = document.createElement('canvas').getContext('webgl'); const e = g.getExtension('WEBGL_debug_renderer_info'); return g.getParameter(e.UNMASKED_RENDERER_WEBGL); } catch (e) { return 'unknown'; } }
"""
# the page's layout shifts so far, as the browser recorded them (buffered: those from before this ran are included)
SHIFTS = """
(until) => new Promise((done) => {
  const name = (n) => {
    const el = n && (n.nodeType === 1 ? n : n.parentElement);
    if (!el) return '(gone)';
    const cls = typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\\s+/).slice(0, 3).join('.') : '';
    return (el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + cls).slice(0, 70) + ' "' + (el.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 28) + '"';
  };
  const out = [];
  const po = new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      if (e.hadRecentInput || e.startTime > until) continue;
      out.push({ at: Math.round(e.startTime), value: e.value, moved: (e.sources || []).slice(0, 4).map((s) => name(s.node) + ' y ' + Math.round(s.previousRect.y) + '>' + Math.round(s.currentRect.y) + ' h ' + Math.round(s.previousRect.height) + '>' + Math.round(s.currentRect.height)) });
    }
  });
  po.observe({ type: 'layout-shift', buffered: true });
  setTimeout(() => { po.disconnect(); done(out); }, 200);
})
"""
CLS_LINE = 0.02
failed = []
# the Pro screen, chosen before the page loads (lib/mode.ts: localStorage "ankyra-mode")
CHOOSE_PRO = "try { localStorage.setItem('ankyra-mode', 'pro') } catch (e) {}"


async def shift_report(page, setup, label):
    """the layout shift of the page's first 10 s; call it once 10 s have passed since the page began to load"""
    shifts = await page.evaluate(SHIFTS, 10000)
    total = sum(x["value"] for x in shifts)
    ok = total < CLS_LINE
    if not ok:
        failed.append(f"{setup}: layout shift {label}")
    print(f"  layout shift over the first 10 s{label}: {total:.4f} in {len(shifts)} shift{'' if len(shifts) == 1 else 's'}{'' if ok else '  <-- over ' + str(CLS_LINE)}")
    if args.shifts or not ok:
        for x in shifts:
            print(f"    at {x['at']} ms: {x['value']:.4f}")
            for m in x["moved"]:
                print(f"      {m}")
    return total


async def cls_only(browser, url):
    """a cold load, signed out, nothing slowed: a 1440x900 desktop and a 390x844 phone"""
    print(url)
    for name, viewport, scale, mobile in (("desktop 1440x900", {"width": 1440, "height": 900}, 1, False), ("phone 390x844", {"width": 390, "height": 844}, 3, True)):
        ctx = await browser.new_context(viewport=viewport, device_scale_factor=scale, is_mobile=mobile, has_touch=mobile)
        if args.pro:
            await ctx.add_init_script(CHOOSE_PRO)
        page = await ctx.new_page()
        await page.goto(url, wait_until="commit")
        await page.wait_for_timeout(10300)
        await shift_report(page, f"{url} {name}", f", {name}{', Pro' if args.pro else ''}")
        await ctx.close()



def report(setup, name, got):
    ft = got["ft"][1:]  # (the first frame after starting the recorder spans whatever came before it)
    if not ft:
        print(f"  {name}: no frames recorded")
        failed.append(f"{setup}: {name}")
        return
    avg = statistics.fmean(ft)
    over = sum(1 for x in ft if x > 20.0)
    fps = 1000 / avg
    worst = max(ft)
    ok = fps >= 55 and over / len(ft) < 0.03 and worst < 50
    if not ok:
        failed.append(f"{setup}: {name}")
    print(f"  {name}: {len(ft)} frames | avg {fps:.1f} fps | over 20 ms: {over} ({100 * over / len(ft):.1f}%) | worst {worst:.1f} ms | chart drew {got['draws']} times{'' if ok else '  <-- under the pass line'}")


async def run(browser, name, viewport, scale, mobile, throttle):
    ctx = await browser.new_context(viewport=viewport, device_scale_factor=scale, is_mobile=mobile, has_touch=mobile)
    if not args.simple:
        await ctx.add_init_script(CHOOSE_PRO)
    page = await ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)[:200]))
    cdp = await ctx.new_cdp_session(page)
    if throttle > 1:
        await cdp.send("Emulation.setCPUThrottlingRate", {"rate": throttle})
    await page.goto(args.url, wait_until="commit")
    await page.wait_for_timeout(10300)
    print(f"{name} ({viewport['width']}x{viewport['height']} at {scale}x, CPU {'slowed ' + str(throttle) + ' times' if throttle > 1 else 'as it is'}; renderer: {await page.evaluate(RENDERER)})")
    await shift_report(page, name, "")
    # the chart is up once it has drawn its candles
    await page.wait_for_function("() => (window.__ankyraChart || {}).draws > 0", timeout=60000)
    await page.wait_for_timeout(1000)
    cv = page.locator("canvas[role=img]").first
    await cv.scroll_into_view_if_needed()
    await page.wait_for_timeout(400)
    b = await cv.bounding_box()
    # (the plot: the canvas without its axis on the right and its time labels underneath)
    x0, x1 = b["x"] + 12, b["x"] + b["width"] - 80
    ym = b["y"] + b["height"] * 0.5
    n = int(args.seconds * 60)

    await page.evaluate(RECORD)
    await page.wait_for_timeout(int(args.seconds * 1000))
    report(name, f"left alone, {args.seconds:.0f} s", await page.evaluate(STOP))
    if args.simple:
        # (the Simple screen's chart is not moved or read by hand: there is nothing more to time)
        await ctx.close()
        return

    if not mobile:
        # the pointer sweeps across the plot and back, rising and falling as it goes
        await page.mouse.move(x0, ym)
        await page.evaluate(RECORD)
        for i in range(n):
            t = i / n
            await page.mouse.move(x0 + (x1 - x0) * (0.5 - 0.5 * math.cos(t * 4 * math.pi)), ym + b["height"] * 0.3 * math.sin(t * 6 * math.pi))
            await asyncio.sleep(1 / 60)
        report(name, f"pointer sweeping the plot, {args.seconds:.0f} s", await page.evaluate(STOP))

        # dragged back through the history and forward again
        await page.mouse.move(x0 + 40, ym)
        await page.mouse.down()
        await page.evaluate(RECORD)
        for i in range(n):
            t = i / n
            await page.mouse.move(x0 + 40 + (x1 - x0 - 80) * (0.5 - 0.5 * math.cos(t * 4 * math.pi)), ym)
            await asyncio.sleep(1 / 60)
        got = await page.evaluate(STOP)
        await page.mouse.up()
        report(name, f"dragging through the history, {args.seconds:.0f} s", got)

        # the wheel: out, in, out, in
        await page.mouse.move((x0 + x1) / 2, ym)
        await page.evaluate(RECORD)
        for i in range(n):
            await page.mouse.wheel(0, 30 if (i // (n // 4 or 1)) % 2 == 0 else -30)
            await asyncio.sleep(1 / 60)
        report(name, f"zooming with the wheel, {args.seconds:.0f} s", await page.evaluate(STOP))
    else:
        touch = lambda kind, pts: cdp.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": pts})
        # press and hold, then move: the crosshair follows the finger
        await touch("touchStart", [{"x": x0 + 30, "y": ym}])
        await page.wait_for_timeout(600)
        await page.evaluate(RECORD)
        for i in range(n):
            t = i / n
            await touch("touchMove", [{"x": x0 + 30 + (x1 - x0 - 60) * (0.5 - 0.5 * math.cos(t * 4 * math.pi)), "y": ym + b["height"] * 0.25 * math.sin(t * 6 * math.pi)}])
            await asyncio.sleep(1 / 60)
        got = await page.evaluate(STOP)
        await touch("touchEnd", [])
        report(name, f"press-and-hold, then moving (the crosshair), {args.seconds:.0f} s", got)

        # a sideways drag, back through the history and forward
        await page.wait_for_timeout(300)
        await touch("touchStart", [{"x": x0 + 30, "y": ym}])
        await page.evaluate(RECORD)
        for i in range(n):
            t = i / n
            await touch("touchMove", [{"x": x0 + 30 + (x1 - x0 - 60) * (0.5 - 0.5 * math.cos(t * 4 * math.pi)), "y": ym}])
            await asyncio.sleep(1 / 60)
        got = await page.evaluate(STOP)
        await touch("touchEnd", [])
        report(name, f"dragging through the history, {args.seconds:.0f} s", got)

        # a pinch: together and apart
        await page.wait_for_timeout(300)
        cx = (x0 + x1) / 2
        await touch("touchStart", [{"x": cx - 110, "y": ym, "id": 1}, {"x": cx + 110, "y": ym, "id": 2}])
        await page.evaluate(RECORD)
        for i in range(n):
            d = 70 + 40 * math.cos(i / n * 4 * math.pi)
            await touch("touchMove", [{"x": cx - d, "y": ym, "id": 1}, {"x": cx + d, "y": ym, "id": 2}])
            await asyncio.sleep(1 / 60)
        got = await page.evaluate(STOP)
        await touch("touchEnd", [])
        report(name, f"pinching, {args.seconds:.0f} s", got)
    for e in errors[:3]:
        print("  page error:", e)
    await ctx.close()


async def main():
    async with async_playwright() as p:
        # the full Chromium (not the headless shell), so the page is drawn with the GPU as on a real screen
        browser = await p.chromium.launch(channel="chromium", headless=not args.headed, args=["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-gpu-rasterization"])
        if args.cls:
            for url in args.cls:
                await cls_only(browser, url)
        else:
            await run(browser, "desktop", {"width": 1440, "height": 900}, 1, False, 1)
            await run(browser, "desktop, slow CPU", {"width": 1440, "height": 900}, 1, False, 4)
            await run(browser, "phone", {"width": 390, "height": 844}, 3, True, 4)
        await browser.close()
    print("PASS: everything is within its pass line" if not failed else "OUTSIDE THE PASS LINE: " + "; ".join(failed))


asyncio.run(main())

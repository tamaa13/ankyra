"""
How smoothly the landing's story plays: the opening every load of the page sees, the chart left alone, then one slow
scripted scroll from the top of the page to the end of the film, timed frame by frame (requestAnimationFrame) in a
real browser.
The opening is timed from the moment it starts drawing to the end of the words coming in (the page's own loading
before that is not the opening's doing).

  python3 scripts/hero-smoothness.py [url] [--seconds 16] [--headed]

Needs Playwright for Python with Chromium (pip install playwright; playwright install chromium). Runs three times:
a 1440x900 desktop, the same with the CPU slowed four times, and a 390x844 phone (touch, three device pixels per
pixel, CPU slowed four times as a phone's is). For each it prints the average frames per second, the share of
frames that took over 20 ms, the worst frame, and the film's own counters (window.__ankyraStory, set by
src/components/landing/HeroStory.tsx):
  waited   frames in which the film was on screen and more than one frame behind the scroll because the frames ahead
           were not decoded yet (it holds; it never skips)
  blank    frames in which the film was on screen with nothing drawn (must be 0)
The pass line: 55 fps or more on average, under 3% of frames over 20 ms, worst under 50 ms, 0 blank.

Chromium draws with the GPU here (the script says which renderer it got: a software renderer makes every number
worse and says little about a real screen). --headed opens a window, for watching it.
"""
import argparse
import asyncio
import json
import statistics

from playwright.async_api import async_playwright

ap = argparse.ArgumentParser()
ap.add_argument("url", nargs="?", default="http://localhost:3200/")
ap.add_argument("--seconds", type=float, default=16.0, help="how long the scroll through the story takes")
ap.add_argument("--headed", action="store_true")
args = ap.parse_args()

RECORD = """
() => {
  window.__ft = [];
  let last = 0;
  const loop = (t) => { if (last) window.__ft.push(t - last); last = t; window.__rec = requestAnimationFrame(loop); };
  window.__rec = requestAnimationFrame(loop);
}
"""
STOP = "() => { cancelAnimationFrame(window.__rec); const f = window.__ft; window.__ft = []; return f; }"
SCROLL = """
(seconds) => new Promise((done) => {
  const t = document.querySelector('.story-track');
  const r = t.getBoundingClientRect();
  const top = r.top + window.scrollY, span = r.height - window.innerHeight;
  const t0 = performance.now();
  const step = (now) => {
    const k = Math.min(1, (now - t0) / (seconds * 1000));
    window.scrollTo(0, top + span * k);
    if (k < 1) requestAnimationFrame(step); else setTimeout(done, 700);
  };
  requestAnimationFrame(step);
})
"""
# (from the document's first moment, so the opening is on record whenever it starts)
RECORD_ALL = "(() => { window.__ot = []; const loop = (t) => { window.__ot.push(t); requestAnimationFrame(loop); }; requestAnimationFrame(loop); })()"
OPENING = """
() => {
  const s = window.__ankyraStory;
  if (!s || !s.openingAt || !s.openingEnd) return null;
  const t = window.__ot.filter((x) => x >= s.openingAt && x <= s.openingEnd + 900);
  const ft = [];
  for (let i = 1; i < t.length; i += 1) ft.push(t[i] - t[i - 1]);
  return { ft, took: s.openingEnd - s.openingAt, loader: document.documentElement.dataset.loader, locked: 'lock' in document.documentElement.dataset };
}
"""
RENDERER = """
() => { try { const g = document.createElement('canvas').getContext('webgl'); const e = g.getExtension('WEBGL_debug_renderer_info'); return g.getParameter(e.UNMASKED_RENDERER_WEBGL); } catch (e) { return 'unknown'; } }
"""


def report(name, ft, counters=None, whole=False):
    print(line_of(name, ft, counters, whole))


def line_of(name, ft, counters=None, whole=False):
    if not ft:
        return f"  {name}: no frames recorded"
    # (the first frame after starting the recorder spans whatever came before it)
    if not whole:
        ft = ft[1:]
    avg = statistics.fmean(ft)
    over = sum(1 for x in ft if x > 20.0)
    line = f"  {name}: {len(ft)} frames | avg {1000 / avg:.1f} fps | over 20 ms: {over} ({100 * over / len(ft):.1f}%) | worst {max(ft):.1f} ms"
    if counters is not None:
        line += f" | film: painted {counters.get('painted')}, waited {counters.get('waited')}, blank {counters.get('blank')}"
    return line


async def capture_opening(browser, viewport, scale, mobile, throttle):
    """a plain load of the page: the opening plays. Returns its line."""
    ctx = await browser.new_context(viewport=viewport, device_scale_factor=scale, is_mobile=mobile, has_touch=mobile)
    await ctx.add_init_script(RECORD_ALL)
    page = await ctx.new_page()
    if throttle > 1:
        cdp = await ctx.new_cdp_session(page)
        await cdp.send("Emulation.setCPUThrottlingRate", {"rate": throttle})
    await page.goto(args.url, wait_until="load")
    try:
        await page.wait_for_function("() => window.__ankyraStory && window.__ankyraStory.openingEnd > 0", timeout=20000)
        await page.wait_for_timeout(1100)
        o = await page.evaluate(OPENING)
        line = line_of(f"the opening ({o['took'] / 1000:.2f} s, then the words)", o["ft"], whole=True)
        if o["loader"] != "in" or o["locked"]:
            line += f"\n  the opening did not hand the page back: data-loader={o['loader']}, locked={o['locked']}"
    except Exception as e:  # noqa: BLE001
        line = "  the opening: did not play: " + str(e)[:120]
    await ctx.close()
    return line


async def run(browser, name, viewport, scale, mobile, throttle):
    # (the opening by itself, before this set-up's other page exists: two pages loading at once time each other)
    first = await capture_opening(browser, viewport, scale, mobile, throttle)
    ctx = await browser.new_context(viewport=viewport, device_scale_factor=scale, is_mobile=mobile, has_touch=mobile)
    page = await ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)[:200]))
    if throttle > 1:
        cdp = await ctx.new_cdp_session(page)
        await cdp.send("Emulation.setCPUThrottlingRate", {"rate": throttle})
    # (?loader=0: the opening, measured above, is switched off for the rest)
    await page.goto(args.url + ("&" if "?" in args.url else "?") + "loader=0", wait_until="load")
    print(f"{name} ({viewport['width']}x{viewport['height']} at {scale}x, CPU {'slowed ' + str(throttle) + ' times' if throttle > 1 else 'as it is'}; renderer: {await page.evaluate(RENDERER)})")
    print(first)
    await page.wait_for_timeout(1200)
    # the chart left alone: the evening adds a candle every 1.3 s
    await page.evaluate(RECORD)
    await page.wait_for_timeout(6000)
    report("left alone, 6 s", await page.evaluate(STOP))
    # the scroll through the story
    await page.evaluate("() => { const s = window.__ankyraStory; if (s) { s.painted = 0; s.waited = 0; s.blank = 0; } }")
    await page.evaluate(RECORD)
    await page.evaluate(SCROLL, args.seconds)
    ft = await page.evaluate(STOP)
    counters = json.loads(await page.evaluate("() => JSON.stringify(window.__ankyraStory || {})"))
    report(f"scroll through the story, {args.seconds:.0f} s", ft, counters)
    for e in errors[:3]:
        print("  page error:", e)
    await ctx.close()


async def main():
    async with async_playwright() as p:
        # the full Chromium (not the headless shell), so the page is drawn with the GPU as on a real screen
        browser = await p.chromium.launch(channel="chromium", headless=not args.headed, args=["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-gpu-rasterization"])
        # (once, unmeasured: a browser's very first page load pays for starting its own processes)
        warm = await browser.new_page()
        await warm.goto(args.url, wait_until="load")
        await warm.wait_for_timeout(1500)
        await warm.close()
        await run(browser, "desktop", {"width": 1440, "height": 900}, 1, False, 1)
        await run(browser, "desktop, slow CPU", {"width": 1440, "height": 900}, 1, False, 4)
        await run(browser, "phone", {"width": 390, "height": 844}, 3, True, 4)
        await browser.close()


asyncio.run(main())

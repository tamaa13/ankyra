# A contact sheet of the film at given seconds (paused frames, muted Chromium): the review of a cut without playing it.
#   python3 film/capture/frames.py <player-url> <out.png> [t1,t2,...]
import asyncio, sys
from playwright.async_api import async_playwright
from PIL import Image

url, out = sys.argv[1], sys.argv[2]
TS = [float(x) for x in sys.argv[3].split(",")] if len(sys.argv) > 3 else [1.2, 4.0, 7.5, 11.0, 14.8, 19.5, 22.0, 25.2, 30.0, 47.0, 52.0, 61.0, 67.0, 72.0, 82.0, 100.0, 107.0, 112.5, 117.5, 122.5, 133.0, 137.0, 146.0, 152.0, 157.0]


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--mute-audio", "--autoplay-policy=no-user-gesture-required"])
        pg = await b.new_page(viewport={"width": 1920, "height": 1172})
        errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)[:160]))
        await pg.goto(url + "?t=0.01", wait_until="networkidle")
        await pg.evaluate("document.fonts.ready")
        shots = []
        for t in TS:
            await pg.evaluate(f"window.__film.seek({t})")
            # (until every video on screen has finished seeking and has its frame, at most five seconds)
            await pg.evaluate("""() => new Promise((done) => { const t0 = performance.now(); (function check() {
                const on = [...document.querySelectorAll('video')].filter((v) => v.closest('.layer').style.display !== 'none');
                if (on.every((v) => !v.seeking && v.readyState >= 2) || performance.now() - t0 > 5000) done(); else setTimeout(check, 40); })(); })""")
            await pg.wait_for_timeout(250)
            path = f"{out}.{t:06.2f}.png"
            await pg.locator("#frame").screenshot(path=path)
            shots.append(path)
        print("errors:", errs[:3])
        await b.close()
    ims = [Image.open(s).resize((384, 216)) for s in shots]
    cols = 5
    rows = (len(ims) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * 388, rows * 220), (13, 13, 14))
    for i, im in enumerate(ims):
        sheet.paste(im, ((i % cols) * 388 + 2, (i // cols) * 220 + 2))
    sheet.save(out)
    print("sheet:", out)


asyncio.run(main())

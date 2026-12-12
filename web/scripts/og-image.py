# Photographs the page scripts/og-image.ts writes into src/app/opengraph-image.png (1200 x 630), once its fonts have
# loaded, and keeps it small (a palette PNG: the image is two inks on paper). Also writes the same image at 500 px wide
# next to it in .shots/review, the size X and Discord show a link preview at, to judge legibility.
#   python3 scripts/og-image.py <page.html>
import asyncio
import sys

from PIL import Image
from playwright.async_api import async_playwright

page_file = sys.argv[1]
OUT = "src/app/opengraph-image.png"


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--mute-audio"])
        pg = await b.new_page(viewport={"width": 1200, "height": 630}, device_scale_factor=1)
        await pg.goto("file://" + page_file, wait_until="networkidle")
        await pg.evaluate("document.fonts.ready")
        fonts = await pg.evaluate("[...document.fonts].filter(f => f.status === 'loaded').map(f => f.family + ' ' + f.weight)")
        print("fonts loaded:", fonts)
        await pg.screenshot(path=OUT)
        await b.close()
    im = Image.open(OUT).convert("RGB")
    im.quantize(colors=64, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE).save(OUT, optimize=True)
    # (the same image for X's card, so a client that looks only for twitter:image finds it)
    import shutil

    shutil.copyfile(OUT, "src/app/twitter-image.png")
    small = im.resize((500, 263), Image.Resampling.LANCZOS)
    small.save(".shots/review/og-500.png")
    import os

    print(OUT, os.path.getsize(OUT), "bytes;", ".shots/review/og-500.png for the preview size")


asyncio.run(main())

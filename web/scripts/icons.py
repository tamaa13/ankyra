# The raster icons, drawn from the Wordmark's mark (components/shell/Wordmark.tsx: on a 12 x 18 grid, a wick 1.5 wide
# from the top to 15, through a body 7.5 by 6.2, ending in an anchor's crown: the lower half of a ring of radius 5.25
# and width 1.5 centred at 6, 11.6), in ink on the paper ground. The crown is a curve, so each icon is drawn eight
# times larger and scaled down. (src/app/icon.svg is the same mark for browsers that take an SVG; it follows the light
# or dark tab bar.)
#   python3 scripts/icons.py      writes src/app/icon.png (32), src/app/apple-icon.png (180), public/favicon.ico (16, 32)
from PIL import Image, ImageDraw

PAPER = (246, 245, 241, 255)  # --paper
INK = (23, 23, 26, 255)  # --ink
SS = 8  # drawn this many times larger, then scaled down


def tile(size, radius, height, top):
    """the mark `height` tall from `top`, centred on a paper tile with corners of `radius` (0: square)"""
    S = size * SS
    im = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    if radius:
        d.rounded_rectangle([0, 0, S - 1, S - 1], radius=radius * SS, fill=PAPER)
    else:
        d.rectangle([0, 0, S - 1, S - 1], fill=PAPER)
    u = height * SS / 18  # one grid unit
    x0 = (S - 12 * u) / 2
    y0 = top * SS
    X = lambda gx: x0 + gx * u
    Y = lambda gy: y0 + gy * u
    # the crown: the lower half of the outer disc, then the inner disc's lower half cut back to paper
    cx, cy = X(6), Y(11.6)
    d.pieslice([cx - 5.25 * u, cy - 5.25 * u, cx + 5.25 * u, cy + 5.25 * u], 0, 180, fill=INK)
    d.pieslice([cx - 3.75 * u, cy - 3.75 * u, cx + 3.75 * u, cy + 3.75 * u], 0, 180, fill=PAPER)
    # the wick and the body, over it
    d.rectangle([X(5.25), Y(0), X(6.75), Y(15)], fill=INK)
    d.rectangle([X(2.25), Y(2.2), X(9.75), Y(8.4)], fill=INK)
    return im.resize((size, size), Image.Resampling.LANCZOS)


icon32 = tile(32, 6, 24, 4)
icon16 = tile(16, 3, 12, 2)
apple = tile(180, 0, 108, 36)
icon32.save("src/app/icon.png", optimize=True)
apple.convert("RGB").save("src/app/apple-icon.png", optimize=True)
icon32.save("public/favicon.ico", sizes=[(16, 16), (32, 32)], append_images=[icon16])
print("wrote src/app/icon.png, src/app/apple-icon.png, public/favicon.ico")

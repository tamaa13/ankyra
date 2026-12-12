"""
Film frames for the page (system Python with Pillow).

  python3 film_encode.py            flatten every rendered frame over the hero's ground (#0f0f0f) and write WebP into
                                    web/public/hero/film/d (desktop, 1600x1000) and /m (phone, 720x1080)
  python3 film_encode.py sheet      a contact sheet of every 10th desktop frame and every 5th phone frame
  python3 film_encode.py check      frame-to-frame difference along the film: flags pops and flicker

The film the page plays is the opening (oNNN.png, written by candles.py --shot open) followed by the first cut from
its 20:59 frame on (fNNN.png, written by candles.py --shot film): 36 + 97 frames for the desktop, 18 + 49 for the
phone. Frames are read from .render/film/{desktop,mobile}/ (transparent film) and numbered in that order. Only frames
that exist are encoded, so it can run while a render is going and again when it is done. Files left over from a
longer cut are removed.
"""
import glob
import os
import sys

from PIL import Image, ImageChops, ImageDraw, ImageFont, ImageStat

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, ".render", "film")
DST = os.path.normpath(os.path.join(HERE, "..", "..", "public", "hero", "film"))
BG = (15, 15, 15)
SETS = (("desktop", "d", 82), ("mobile", "m", 80))
OPEN = {"desktop": 36, "mobile": 18}            # frames of the opening (candles.py OPEN)
REST = {"desktop": 54, "mobile": 27}            # the first cut's frame the opening ends on (its progress 0.36)
CUT = {"desktop": 151, "mobile": 76}            # frames of the first cut


def sequence(name):
    """the film's frames in order: (number in the film, path of the rendered frame)"""
    d = os.path.join(SRC, name)
    paths = [os.path.join(d, f"o{i:03d}.png") for i in range(OPEN[name])] + [os.path.join(d, f"f{i:03d}.png") for i in range(REST[name], CUT[name])]
    return list(enumerate(paths))


def flat(path):
    im = Image.open(path).convert("RGBA")
    bg = Image.new("RGBA", im.size, (*BG, 255))
    bg.alpha_composite(im)
    return bg.convert("RGB")


def encode():
    for name, short, q in SETS:
        out = os.path.join(DST, short)
        os.makedirs(out, exist_ok=True)
        total, n = 0, 0
        seq = sequence(name)
        for i, p in seq:
            if not os.path.exists(p):
                continue
            dst = os.path.join(out, f"{i:03d}.webp")
            # (always written again: a number names a different frame whenever the film is cut again)
            flat(p).save(dst, "WEBP", quality=q, method=6)
            total += os.path.getsize(dst)
            n += 1
        for old in glob.glob(os.path.join(out, "[0-9][0-9][0-9].webp")):
            if int(os.path.basename(old)[:3]) >= len(seq):
                os.remove(old)
        if n:
            print(f"{name}: {n} of {len(seq)} frames, {total / 1024:.0f} KB in all, {total / n / 1024:.1f} KB a frame -> {out}")


def sheet():
    f = ImageFont.truetype("/System/Library/Fonts/SFNSMono.ttf", 13) if os.path.exists("/System/Library/Fonts/SFNSMono.ttf") else ImageFont.load_default()
    for name, step, tw, th, cols in (("desktop", 10, 480, 300, 4), ("mobile", 5, 240, 360, 8)):
        ps = [p for _, p in sequence(name) if os.path.exists(p)][::step]
        if not ps:
            continue
        rows = (len(ps) + cols - 1) // cols
        im = Image.new("RGB", (cols * (tw + 2) - 2, rows * (th + 2) - 2), (34, 34, 35))
        dr = ImageDraw.Draw(im)
        for i, p in enumerate(ps):
            x, y = (i % cols) * (tw + 2), (i // cols) * (th + 2)
            im.paste(flat(p).resize((tw, th), Image.LANCZOS), (x, y))
            dr.text((x + 8, y + 6), os.path.basename(p)[:4], fill=(150, 148, 143), font=f)
        out = os.path.join(SRC, f"sheet-{name}.png")
        im.save(out)
        print(out)


def check():
    """Mean absolute difference between consecutive frames (0..255). A film that moves smoothly changes smoothly: a
    frame whose difference is far above its neighbours' is a pop; one that differs although nothing moves is flicker."""
    for name, _, _ in SETS:
        ps = [p for _, p in sequence(name) if os.path.exists(p)]
        if len(ps) < 3:
            continue
        small = [flat(p).convert("L").resize((400, 250) if name == "desktop" else (240, 360), Image.BILINEAR) for p in ps]
        d = [ImageStat.Stat(ImageChops.difference(a, b)).mean[0] for a, b in zip(small, small[1:])]
        flagged = [i + 1 for i in range(1, len(d) - 1) if d[i] > 2.2 * max(d[i - 1], d[i + 1], 0.05)]
        print(f"{name}: {len(ps)} frames | mean step {sum(d) / len(d):.3f} | largest {max(d):.3f} at film frame {d.index(max(d)) + 1} | possible pops at {flagged or 'none'}")


if __name__ == "__main__":
    {"sheet": sheet, "check": check}.get(sys.argv[1] if len(sys.argv) > 1 else "", encode)()

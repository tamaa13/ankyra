# The voices' captions made readable on any footage, baked into each clip:
#   - where the caption goes, per clip, for its whole duration: centred on the speech unless footage text (a headline,
#     a tweet, a logo, a ticker) is under or right around it on any frame; then the lower third; if that is not clean
#     either, the upper third; else the place with the least text under it;
#   - the clip's black and white (the player's filter: grayscale, contrast 1.08, brightness 1.03) baked into it, so
#     the phone does not filter video live; a bright clip darkened a step;
#   - under each phrase, a feathered local scrim: the footage blurred a little and darkened, just enough for white
#     text to read at 7:1 on the phrase's worst frame (black at 35% to 68%), crossfading between phrases.
# Writes player/media/<clip>-c.mp4 (H.264, 1280 x 720, no sound: the film's sound is its own track) and
# film/captions-plan.json (position, darkening, scrim per phrase), which timeline5.py reads.
#   python3 film/tools/captionfix.py
import json, math, os, subprocess, sys
import numpy as np
from PIL import Image, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
FILM = os.path.dirname(HERE)
sys.path.insert(0, HERE)
from captions import SW, SH, TL, frames, lin  # noqa: E402

BOXES = json.load(open(os.path.join(FILM, "caption-boxes.json")))  # (each phrase's glyph box, centred)
VW, VH = 1280, 720
K = VW / SW
POS = {"mid": 540, "low": 828, "high": 252}  # (the caption line's centre, stage pixels)
TEXT_EDGES = 0.025  # (more edge than this under the caption: footage text or graphics, not a face or a wall)
TARGET = 80.0  # (sRGB level under the letters: relative luminance 0.08, 8:1 with white, so 7:1 holds once encoded)
A_MIN, A_MAX = 0.35, 0.72
BLUR = 5  # (video pixels: softens what is under the caption, not a blur effect)


def box_at(b, pos):
    """the phrase's glyph box with its line at a position (stage pixels)"""
    x, y, w, h = b[:4]
    return [x, POS[pos] - h / 2, w, h]


def edges(reg):
    gy, gx = np.abs(np.diff(reg, axis=0)), np.abs(np.diff(reg, axis=1))
    return float(((gy[:, :-1] > 40) | (gx[:-1, :] > 40)).mean())


def vbox(b, mx=0.0, my=0.0):
    """stage box (+ margins) to video pixel bounds"""
    return (max(0, int((b[0] - mx) * K)), max(0, int((b[1] - my) * K)), min(VW, int(math.ceil((b[0] + b[2] + mx) * K))), min(VH, int(math.ceil((b[1] + b[3] + my) * K))))


def mask_for(b):
    """the scrim's shape: the glyph box with room around it, feathered (0..1, video pixels)"""
    x0, y0, x1, y1 = vbox(b, 0.42 * b[3], 0.30 * b[3])
    m = Image.new("L", (VW, VH), 0)
    m.paste(255, (x0, y0, x1, y1))
    return np.asarray(m.filter(ImageFilter.GaussianBlur(radius=0.22 * b[3] * K)), dtype=np.float32) / 255.0


YS = list(range(150, 931, 10))  # (the caption line's centre, stage pixels: every height it could go)


def dirty(fr, c, spans, y):
    """the first frame where footage text is under or right around any phrase's caption at height y (or None)"""
    for i, (n0, n1) in enumerate(spans):
        b = BOXES[f"{c['id']}:{i}"]
        x0, y0, x1, y1 = vbox([b[0], y - b[3] / 2, b[2], b[3]], 40, 24)
        for n in range(n0, n1):
            if edges(fr[n, y0:y1, x0:x1]) > TEXT_EDGES:
                return n
    return None


def plan():
    out = {}
    for c in TL["clips"]:
        fps, fr = frames(c["id"])
        spans = []
        for i, ph in enumerate(c["phrases"]):
            t1 = c["phrases"][i + 1]["t"] if i + 1 < len(c["phrases"]) else c["dur"]
            spans.append((int(ph["t"] * fps), min(len(fr), int(math.ceil(t1 * fps)))))
        # the height nearest the centre where no footage text is under any phrase, on any frame; if there is none, the
        # one clean the longest, the footage held on its last clean frame from there (the Decrypt article: Coin
        # Bureau's camera pans up over a still card until it fills the frame)
        first_dirty = {y: dirty(fr, c, spans, y) for y in YS}
        clean = [y for y in YS if first_dirty[y] is None]
        hold = None
        if clean:
            y = min(clean, key=lambda v: abs(v - 540))
        else:
            y = max(YS, key=lambda v: (first_dirty[v], -abs(v - 540)))
            hold = first_dirty[y] - 1
            fr = fr.copy()
            fr[hold + 1:] = fr[hold]
        POS["clip"] = y
        pos = "clip"
        score = {"y": y, "held_from_frame": hold, "held_from_s": round(hold / fps, 3) if hold is not None else None}
        # a bright clip: a step darker overall (mean light under the captions above a mid grey)
        light = float(np.mean([lin(fr[n0:n1, vbox(box_at(BOXES[f"{c['id']}:{i}"], pos))[1]:vbox(box_at(BOXES[f"{c['id']}:{i}"], pos))[3], :]).mean() for i, (n0, n1) in enumerate(spans)]))
        step = 0.86 if light > 0.3 else 1.0
        phr = []
        for i, (n0, n1) in enumerate(spans):
            b = box_at(BOXES[f"{c['id']}:{i}"], pos)
            x0, y0, x1, y1 = vbox(b)
            p90 = max(float(np.percentile(np.asarray(Image.fromarray((fr[n] * step).clip(0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(BLUR)), dtype=np.float32)[y0:y1, x0:x1], 90)) for n in range(n0, n1))
            a = min(A_MAX, max(A_MIN, 1 - TARGET / max(p90, 1.0)))
            phr.append({"i": i, "text": c["phrases"][i]["text"], "box": [round(v, 1) for v in b], "p90_srgb": round(p90, 1), "alpha": round(a, 3)})
        out[c["id"]] = {"y": y, "hold_from": hold, **score, "step": step, "light": round(light, 3), "phrases": phr}
        print(f"{c['id']:15s} caption at y {y}{'' if hold is None else f', footage held from {hold / fps:.2f} s (frame {hold})'}; darkened {step}; scrim " + ", ".join(f"{p['alpha']:.2f}" for p in phr))
    json.dump(out, open(os.path.join(FILM, "captions-plan.json"), "w"), indent=1)
    return out


def bake(P):
    for c in TL["clips"]:
        pc = P[c["id"]]
        fps, fr = frames(c["id"])
        if pc["hold_from"] is not None:
            fr = fr.copy()
            fr[pc["hold_from"] + 1:] = fr[pc["hold_from"]]
        masks = [mask_for(p["box"]) for p in pc["phrases"]]
        starts = [int(ph["t"] * fps) for ph in c["phrases"]]
        xf = max(1, round(0.15 * fps))  # (around a phrase change, the scrim covers both phrases' boxes, at the darker)
        dst = os.path.join(FILM, "player", "media", f"{c['id']}-c.mp4")
        enc = subprocess.Popen(["ffmpeg", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "gray", "-s", f"{VW}x{VH}", "-r", str(fps), "-i", "-",
                                "-vf", "format=yuv420p", "-c:v", "libx264", "-preset", "slow", "-crf", "17", "-g", str(max(1, round(fps / 2))), "-colorspace", "bt709", "-color_primaries", "bt709",
                                "-color_trc", "bt709", "-color_range", "tv", "-movflags", "+faststart", "-an", dst], stdin=subprocess.PIPE)
        for n in range(len(fr)):
            img = (fr[n] * pc["step"]).clip(0, 255)
            i = max(j for j, s0 in enumerate(starts) if s0 <= n) if n >= starts[0] else 0
            m, a = masks[i], pc["phrases"][i]["alpha"]
            for j in (i - 1, i + 1):  # (a change just before or just after: both boxes, the darker scrim)
                if 0 < j < len(starts) and abs(n - starts[max(i, j)]) <= xf or j == i - 1 and j >= 0 and n - starts[i] <= xf:
                    if 0 <= j < len(masks):
                        m = np.maximum(m, masks[j])
                        a = max(a, pc["phrases"][j]["alpha"])
            blur = np.asarray(Image.fromarray(img.astype(np.uint8)).filter(ImageFilter.GaussianBlur(BLUR)), dtype=np.float32)
            out = (img * (1 - m) + blur * m) * (1 - a * m)
            enc.stdin.write(out.clip(0, 255).astype(np.uint8).tobytes())
        enc.stdin.close()
        enc.wait()
        print("baked", dst, os.path.getsize(dst) // 1000, "kB")


if __name__ == "__main__":
    bake(plan())

# The voices' captions against the footage under them (a caption over footage text is unreadable: "in crypto history"
# over the Decrypt headline in the Coin Bureau clip, for one). For every phrase: its box as the player lays it out (the text's
# own glyph box, in the stage's 1920 x 1080 pixels), and on every frame of the footage while it shows, the footage under
# that box as the film shows it (the clip's frames, black and white as the player's filter makes them, with any
# treatment the clip has): the background's luminance (WCAG relative luminance, its 90th percentile under the text:
# the light parts the letters must stand on), the contrast of white text on it ((1 + 0.05) / (L + 0.05)), and how much
# footage text is under it (edge density). The worst frame of each phrase is the one with the lightest background.
#   python3 film/tools/captions.py measure <out.json> [<media-suffix>]   (needs the player's layout: serves film/player)
#   python3 film/tools/captions.py sheet <in.json> <sheet.png>
import asyncio, json, math, os, subprocess, sys, time
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
FILM = os.path.dirname(HERE)
TL = json.load(open(os.path.join(FILM, "player", "timeline.json")))
SW, SH = 1920, 1080


def lin(v):
    """sRGB 0..255 to linear light (WCAG relative luminance for grey)"""
    c = v / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def frames(clip, suffix=""):
    """the clip's frames as the player shows them: grey, then the player's own filter on it if the clip is untreated
    (grayscale, contrast 1.08 around the middle, brightness 1.03); returns (fps, [H x W uint8 arrays]) at 1280 x 720"""
    src = os.path.join(FILM, "player", "media", f"{clip}{suffix}.mp4")
    w, h = 1280, 720
    raw = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", src, "-vf", f"scale={w}:{h},format=gray", "-f", "rawvideo", "-"], capture_output=True, check=True).stdout
    fps = eval(subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=r_frame_rate", "-of", "csv=p=0", src], capture_output=True, text=True).stdout.strip())
    arr = np.frombuffer(raw, dtype=np.uint8).reshape(-1, h, w).astype(np.float32)
    if not suffix:  # (the player's CSS filter, for the untreated clips)
        arr = np.clip(((arr / 255.0 - 0.5) * 1.08 + 0.5) * 1.03, 0, 1) * 255
    return fps, arr


async def boxes():
    """each phrase's text box in the stage's pixels, from the player itself"""
    from playwright.async_api import async_playwright
    srv = subprocess.Popen([sys.executable, os.path.join(HERE, "serve.py"), os.path.join(FILM, "player"), "3295"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1.2)
    out = {}
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(args=["--mute-audio"])
            pg = await b.new_page(viewport={"width": 1920, "height": 1172})
            await pg.goto("http://127.0.0.1:3295/?t=0.01", wait_until="load")
            await pg.evaluate("document.fonts.ready")
            await pg.wait_for_timeout(1200)
            for c in TL["clips"]:
                for i, ph in enumerate(c["phrases"]):
                    t_end = c["phrases"][i + 1]["t"] if i + 1 < len(c["phrases"]) else c["dur"]
                    await pg.evaluate(f"window.__film.seek({c['at'] + (ph['t'] + t_end) / 2})")
                    await pg.wait_for_timeout(120)
                    r = await pg.evaluate("""() => { const e = [...document.querySelectorAll('.cap')].filter((x) => x.closest('.layer').style.display !== 'none').sort((p, q) => +getComputedStyle(q).opacity - +getComputedStyle(p).opacity)[0];
                      const rg = document.createRange(); rg.selectNodeContents(e); const q = rg.getBoundingClientRect(); const s = document.getElementById('stage').getBoundingClientRect();
                      const k = s.width / 1920; return [(q.left - s.left) / k, (q.top - s.top) / k, q.width / k, q.height / k, e.textContent]; }""")
                    out[f"{c['id']}:{i}"] = r
            await b.close()
    finally:
        srv.terminate()
    return out


def measure(out_path, suffix=""):
    bx = asyncio.run(boxes())
    rows = []
    for c in TL["clips"]:
        fps, fr = frames(c["id"], suffix)
        for i, ph in enumerate(c["phrases"]):
            t_end = c["phrases"][i + 1]["t"] if i + 1 < len(c["phrases"]) else c["dur"]
            x, y, w, h, text = bx[f"{c['id']}:{i}"]
            k = 1280 / SW  # (stage to video pixels: both 16:9, the video covers the stage)
            x0, y0, x1, y1 = int(x * k), int(y * k), int(math.ceil((x + w) * k)), int(math.ceil((y + h) * k))
            worst = None
            per = []
            # (the phrase fully on screen: after its 0.18 s rise, before its 0.08 s fade into the next; in the fades
            #  the scrim covers both phrases' boxes at the darker of the two, checked apart below)
            span = range(int(math.ceil((ph["t"] + (0.18 if i or suffix else 0)) * fps)), min(len(fr), int((t_end - (0.08 if i + 1 < len(c["phrases"]) else 0)) * fps)))
            for n in span:
                reg = fr[n, y0:y1, x0:x1]
                L = lin(reg)
                p90 = float(np.percentile(L, 90))
                gy, gx = np.abs(np.diff(reg, axis=0)), np.abs(np.diff(reg, axis=1))
                edges = float(((gy[:, :-1] > 40) | (gx[:-1, :] > 40)).mean())
                cr = 1.05 / (p90 + 0.05)
                per.append((n, p90, edges, cr))
                if worst is None or p90 > worst[1]:
                    worst = (n, p90, edges, cr)
            mean_edges = float(np.mean([q[2] for q in per])) if per else 0.0
            rows.append({"clip": c["id"], "i": i, "text": ph["text"], "t": [c["at"] + ph["t"], c["at"] + t_end], "box_stage": [round(x, 1), round(y, 1), round(w, 1), round(h, 1)],
                         "worst_frame": worst[0], "worst_t": round(c["at"] + worst[0] / fps, 3), "bg_p90": round(worst[1], 4), "contrast": round(worst[3], 2),
                         "edges_worst": round(worst[2], 4), "edges_max": round(max(q[2] for q in per), 4), "edges_mean": round(mean_edges, 4), "frames": len(per),
                         "min_contrast_frames_below_7": sum(1 for q in per if q[3] < 7)})
            print(f"{c['id']:15s} {ph['text']:32s} worst {rows[-1]['worst_t']:6.2f}s  bg p90 {worst[1]:.3f}  contrast {worst[3]:5.2f}:1  text under it (edges) max {rows[-1]['edges_max']:.3f}  frames <7:1 {rows[-1]['min_contrast_frames_below_7']}/{len(per)}")
    json.dump(rows, open(out_path, "w"), indent=1)


async def player_frames(times, out_dir):
    """the film as the player shows it at these times (1920 x 1080)"""
    from playwright.async_api import async_playwright
    srv = subprocess.Popen([sys.executable, os.path.join(HERE, "serve.py"), os.path.join(FILM, "player"), "3297"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1.2)
    paths = []
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(args=["--mute-audio"])
            pg = await b.new_page(viewport={"width": 1920, "height": 1172})
            await pg.goto("http://127.0.0.1:3297/?t=0.01", wait_until="load")
            await pg.evaluate("document.fonts.ready")
            await pg.wait_for_timeout(1200)
            for k, t in enumerate(times):
                await pg.evaluate(f"window.__film.seek({t})")
                await pg.wait_for_timeout(250)
                await pg.evaluate("""() => new Promise((done) => { const t0 = performance.now(); (function check() {
                  const on = [...document.querySelectorAll('video')].filter((v) => v.closest('.layer').style.display !== 'none');
                  if (on.every((v) => !v.seeking && v.readyState >= 2) || performance.now() - t0 > 6000) done(); else setTimeout(check, 40); })(); })""")
                await pg.wait_for_timeout(300)
                path = os.path.join(out_dir, f"cap-{k:02d}.png")
                await pg.locator("#frame").screenshot(path=path)
                paths.append(path)
            await b.close()
    finally:
        srv.terminate()
    return paths


def sheet(in_path, out_path, suffix=""):
    """each phrase at its worst frame as the film shows it (the player's own frame, the caption on the footage), with
    the contrast of its letters against the footage under them"""
    rows = json.load(open(in_path))
    shots = asyncio.run(player_frames([r["worst_t"] + 0.01 for r in rows], os.path.dirname(os.path.abspath(out_path))))
    cache = {}
    w, h, cap = 960, 540, 64
    S = Image.new("RGB", (2 * w, ((len(rows) + 1) // 2) * (h + cap)), (246, 245, 241))
    d = ImageDraw.Draw(S)
    font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 24)
    for j, r in enumerate(rows):
        im = Image.open(shots[j]).convert("RGB").resize((w, h), Image.LANCZOS)
        x, y = (j % 2) * w, (j // 2) * (h + cap)
        S.paste(im, (x, y))
        ok = r["contrast"] >= 7
        d.text((x + 12, y + h + 6), f"{r['worst_t']:.2f} s  \"{r['text']}\"", fill=(23, 23, 26), font=font)
        d.text((x + 12, y + h + 34), f"{'OK' if ok else 'LOW'}  {r['contrast']:.1f}:1 at its worst frame  ·  text under it {r['edges_max']:.3f}", fill=(23, 23, 26) if ok else (181, 43, 32), font=font)
    S.save(out_path)
    print("sheet:", out_path)


if __name__ == "__main__":
    if sys.argv[1] == "measure":
        measure(sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else "")
    else:
        sheet(sys.argv[2], sys.argv[3], sys.argv[4] if len(sys.argv) > 4 else "")

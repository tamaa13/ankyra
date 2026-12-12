# The landing check: each landing must contain the element that changes at that moment, be rendered from native
# pixels at the final output size, and hold up at phone size. For each landing of the film's product:
#   - the frame, against the page's own boxes logged at that moment (film/capture/product5.py): the target inside it
#     with 5% padding or more on every side; no word, number or control crossing its edge (each wholly in or wholly
#     out); no line half under the sticky header; no figure that differs from what the order did; the app's header
#     bar out of it (all but the sign-in dialog); what changes at that moment inside it; 2x or more;
#   - the film as it plays it (the player, rendered at 3840 x 2160): the same picture as Chrome's own render of that
#     frame (mean difference in 0..255 levels) and as sharp (edge energy, film / Chrome's render);
#   - the film on a phone (844 x 390 at device scale 3, the player full width in landscape): its sharpness against the
#     frame shrunk with care (an ideal), against Chrome showing the native frame as an image at the same size (what the
#     phone's browser can do with those pixels), and the film's own against the latter (95% or more to pass).
# Writes the landed sheet at phone size (one image per landing, and all of them on one sheet) and a report.
#   python3 film/tools/check5.py <out-dir>
import asyncio, base64, io, json, os, subprocess, sys, time
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont, ImageStat
from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
FILM = os.path.dirname(HERE)
sys.path.insert(0, HERE)
from framesolve import GAP, HEADER, clip, inside, outside, usable  # noqa: E402

OUT = sys.argv[1]
os.makedirs(OUT, exist_ok=True)
TL = json.load(open(os.path.join(FILM, "player", "timeline.json")))
# (FILM_CAPTURE: the take's folder under clips/, by default captures-v5i)
R = json.load(open(os.path.join(FILM, "clips", os.environ.get("FILM_CAPTURE", "captures-v5i"), "product5-marks.json")))
prod = next(s for s in TL["scenes"] if s["id"] == "product")
final = {f["key"]: f["text"] for f in R["press_figs"]["figs"]}
PORT = 3291
READY = """() => new Promise((done) => { const t0 = performance.now(); (function check() {
  const on = [...document.querySelectorAll('video')].filter((v) => v.closest('.layer').style.display !== 'none');
  if (on.every((v) => !v.seeking && v.readyState >= 2) || performance.now() - t0 > 8000) done(); else setTimeout(check, 40); })(); })"""


PAINTED = """() => Promise.all([...document.querySelectorAll('video')].filter((v) => v.closest('.layer').style.display !== 'none' && v.closest('.slot') && +getComputedStyle(v.closest('.slot')).opacity > 0)
  .map((v) => new Promise((done) => { if (!v.requestVideoFrameCallback) return done(); const k = setTimeout(done, 1500); v.requestVideoFrameCallback(() => { clearTimeout(k); done(); }); v.currentTime = v.currentTime; })))"""
DIALOG_BACKDROP = R["said"].get("dialog_backdrop_frame", 47)  # (as film/tools/timeline5.py)


def dialog_ref(f, fr):
    """the dialog's frames as the film has them: the backdrop as the page drew it, the dialog as Chrome rendered it"""
    bd = Image.open(os.path.join(R["frames_dir"], "wide", f"{DIALOG_BACKDROP:05d}.jpg")).convert("RGB")
    card = R["said"]["dialog_rect"]
    k0 = bd.size[0] / 1280
    soft = bd.crop(tuple(round(v * k0) for v in (fr[0], fr[1], fr[0] + fr[2], fr[1] + fr[2] * 9 / 16))).resize((3840, 2160), Image.LANCZOS)
    sharp = fit(Image.open(f))
    k = 3840 / fr[2]
    box = (max(0, int((card[0] - fr[0]) * k) - 1), max(0, int((card[1] - fr[1]) * k) - 1), min(3840, int((card[0] + card[2] - fr[0]) * k) + 2), min(2160, int((card[1] + card[3] - fr[1]) * k) + 2))
    soft.paste(sharp.crop(box), box[:2])
    return soft


def edge(im):
    """edge energy: the mean of the luma's edges (a sharper picture of the same scene has more)"""
    return ImageStat.Stat(im.convert("L").filter(ImageFilter.FIND_EDGES)).mean[0]


def diff(a, b):
    """the mean difference of two pictures, in 0..255 levels"""
    return sum(ImageStat.Stat(ImageChops.difference(a.convert("RGB"), b.convert("RGB"))).mean) / 3


def fit(im, size=(3840, 2160)):
    """a native render a few pixels short (the clip's rounding), padded with its edge as timeline5.py pads the film's
    media"""
    im = im.convert("RGB")
    if im.size == size:
        return im
    out = Image.new("RGB", size)
    out.paste(im, (0, 0))
    if im.size[0] < size[0]:
        out.paste(im.crop((im.size[0] - 1, 0, im.size[0], im.size[1])).resize((size[0] - im.size[0], im.size[1])), (im.size[0], 0))
    if im.size[1] < size[1]:
        out.paste(out.crop((0, im.size[1] - 1, size[0], im.size[1])).resize((size[0], size[1] - im.size[1])), (0, im.size[1]))
    return out


def frame_rules(L):
    n = L["target"]
    tg = R["targets"][n]
    fr = tg["frame"]
    Lf, Tf, W = fr
    H = W * 9 / 16
    rect = tg["land"]["rect"]
    scrolled = n != "dialog"
    checks = {}
    pads = [(rect[0] - Lf) / W, (Lf + W - rect[0] - rect[2]) / W, (rect[1] - Tf) / H, (Tf + H - rect[1] - rect[3]) / H]
    checks["target inside, padding 5% or more"] = min(pads) >= 0.05 - 1e-3
    cut, straddle, nonfinal, changes_out = [], [], [], []
    # (a still shows the page as it was when it was taken, at landing; a burst shows it from landing to its end)
    for ph in ("land", "done") if "burst" in tg else ("land",):
        if ph not in tg:
            continue
        rec = tg[ph]
        keep, strad = usable(rec["atoms"], scrolled)
        cut += [a for a in keep if not inside(a, Lf, Tf, W, H, gap=tg.get("gap", GAP) * W) and not outside(a, Lf, Tf, W, H)]
        straddle += [a for a in strad if not outside(a, Lf, Tf, W, H)]
        if rec["u"] > R["marks"]["press"]:
            nonfinal += [f["rect"] for f in rec.get("figs", []) if final.get(f["key"]) not in (None, f["text"]) and not outside(f["rect"], Lf, Tf, W, H)]
        if ph == "land":
            changes_out += [c for c in rec.get("changes", []) if not inside(c, Lf, Tf, W, H)]
    checks["no word, number or control cut by the edge, or against it"] = not cut
    checks["no line half under the header"] = not straddle
    checks["no figure that differs from the order's"] = not nonfinal
    checks["header bar out of frame"] = (not scrolled) or Tf >= HEADER - 0.25
    checks["what changes is in frame"] = not changes_out and bool(tg["land"].get("changes"))
    checks["2x or more"] = 1280 / W >= 2.0
    return checks, {"zoom": round(1280 / W, 2), "padding_lrtb_pct": [round(p * 100, 1) for p in pads], "cut": len(cut), "changes": len(tg["land"].get("changes", [])), "frame": fr, "clearance_pct": round(tg.get("gap", GAP) * 100, 1)}


ARROW_BOX, HAND_BOX = (-1.0, -1.0, 14.0, 22.0), (-6.5, -1.0, 18.0, 24.0)  # (as film/tools/timeline5.py)


def cursor_at(t):
    """the cursor's sample at film time t (the player's own lookup), or None"""
    for g in prod["segs"]:
        if g.get("cursor") and g["a"] <= t < g["b"]:
            c = g["cursor"]
            return g, c[max(0, min(len(c) - 1, int((t - g["a"]) * 60 + 1e-6)))]
    return None, None


def cursor_boxes(c):
    """the cursor's box and its ring's, in the stage's pixels"""
    out = []
    if c and c[5] > 0.001:
        b = HAND_BOX if c[4] else ARROW_BOX
        out.append([c[1] + b[0] * c[3], c[2] + b[1] * c[3], b[2] * c[3], b[3] * c[3]])
    if c and c[10] > 0.001:
        out.append([c[6] - c[8] - c[9], c[7] - c[8] - c[9], 2 * (c[8] + c[9]), 2 * (c[8] + c[9])])
    return out


def overlap(a, b):
    return a[0] < b[0] + b[2] and b[0] < a[0] + a[2] and a[1] < b[1] + b[3] and b[1] < a[1] + a[3]


def mask(im, t, k):
    """the picture with the cursor and its ring painted out (paper), for the pixel checks: they measure the frames"""
    g, c = cursor_at(t)
    im = im.copy()
    d = ImageDraw.Draw(im)
    for b in cursor_boxes(c):
        d.rectangle([b[0] * k - 4, b[1] * k - 4, (b[0] + b[2]) * k + 4, (b[1] + b[3]) * k + 4], fill=(246, 245, 241))
    return im


def guard_check():
    """the cursor never covers a guarded figure (the liquidation price before and after, the cost a day, DONE) nor
    the amount typed: every sample of its track, against each figure while its image is on screen"""
    n, hits = 0, []
    for g in prod["segs"]:
        for c in g.get("cursor", []):
            if c[5] <= 0.01:
                continue
            for gd in g.get("guard", []):
                if gd["from"] <= c[0] < gd["to"]:
                    n += 1
                    if any(overlap(b, gd["box"]) for b in cursor_boxes(c)[:1]):
                        hits.append(f"{g['name']} {c[0]:.2f}: {gd['what']}")
    return n, hits


def first_image(n):
    tg = R["targets"][n]
    return tg["burst"][0]["file"] if "burst" in tg else tg["land"]["still"]["file"]


async def main():
    srv = subprocess.Popen([sys.executable, os.path.join(HERE, "serve.py"), os.path.join(FILM, "player"), str(PORT)])
    time.sleep(1.5)
    rows = []
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(args=["--mute-audio"])
            desk = await (await b.new_context(viewport={"width": 1920, "height": 1172}, device_scale_factor=2)).new_page()
            phone_ctx = await b.new_context(viewport={"width": 844, "height": 390}, device_scale_factor=3, is_mobile=True, has_touch=True)
            phone = await phone_ctx.new_page()
            phone_img = await phone_ctx.new_page()
            for pg in (desk, phone):
                await pg.goto(f"http://127.0.0.1:{PORT}/?t=0.01", wait_until="load")
                await pg.evaluate("document.fonts.ready")
                await pg.wait_for_timeout(1500)

            async def shot(pg, t, path):
                # (seeked, then painted: the frame a video shows can lag its seek by a paint, so wait for the
                #  video's own next frame callback before taking the picture)
                await pg.evaluate(f"window.__film.seek({t})")
                await pg.wait_for_timeout(200)
                await pg.evaluate(READY)
                await pg.evaluate(PAINTED)
                await pg.wait_for_timeout(300)
                await pg.locator("#frame").screenshot(path=path)
                return Image.open(path).convert("RGB")

            for L in prod["landings"]:
                n = L["target"]
                checks, info = frame_rules(L)
                if n == "dialog":
                    ref_first = ref_last = dialog_ref(L["still"], R["targets"][n]["frame"])
                else:
                    ref_first, ref_last = fit(Image.open(first_image(n))), fit(Image.open(L["still"]))
                # the film at the landing's first and last moment, at 3840 x 2160: Chrome's own render of the frame
                a = mask(await shot(desk, L["t"] + 0.02, os.path.join(OUT, f"{n}.desk.first.png")), L["t"] + 0.02, 2.0)
                z = mask(await shot(desk, L["until"] - 0.02, os.path.join(OUT, f"{n}.desk.last.png")), L["until"] - 0.02, 2.0)
                ref_first, ref_last = mask(ref_first, L["t"] + 0.02, 2.0), mask(ref_last, L["until"] - 0.02, 2.0)
                d_first, d_last = diff(a, ref_first), diff(z, ref_last)
                sharp_desk = edge(z) / edge(ref_last)
                checks["the film shows Chrome's own render of this frame (3840 x 2160)"] = a.size == (3840, 2160) and d_first < 3.0 and d_last < 3.0
                checks["as sharp as Chrome's render (3840 x 2160)"] = sharp_desk >= 0.9
                # on a phone: against the frame shrunk with care (an ideal), and against Chrome itself showing the
                # native frame as an image at the same size (what a phone's browser can do with those pixels)
                ph_shown = await shot(phone, L["until"] - 0.02, os.path.join(OUT, f"{n}.phone.png"))
                ph = mask(ph_shown, L["until"] - 0.02, ph_shown.size[0] / 1920)
                ref_ph = ref_last.resize(ph.size, Image.LANCZOS)
                sharp_phone = edge(ph) / edge(ref_ph)
                buf = io.BytesIO()
                ref_last.save(buf, "PNG")
                css = (ph.size[0] / 3, ph.size[1] / 3)
                await phone_img.set_content(f'<body style="margin:0;background:#000"><img id="f" style="display:block;width:{css[0]}px;height:{css[1]}px" src="data:image/png;base64,{base64.b64encode(buf.getvalue()).decode()}"></body>')
                await phone_img.wait_for_timeout(300)
                await phone_img.locator("#f").screenshot(path=os.path.join(OUT, f"{n}.phone-still.png"))
                base = Image.open(os.path.join(OUT, f"{n}.phone-still.png")).convert("RGB")
                sharp_base = edge(base) / edge(ref_ph)
                rel_phone = edge(ph) / edge(base.resize(ph.size, Image.LANCZOS) if base.size != ph.size else base)
                checks["on a phone, as sharp as Chrome shows the native frame (95% or more)"] = rel_phone >= 0.95
                ok = all(checks.values())
                rows.append({"target": n, "t": L["t"], "until": L["until"], **info, "diff_first": round(d_first, 2), "diff_last": round(d_last, 2),
                             "sharpness_desk": round(sharp_desk, 3), "sharpness_phone": round(sharp_phone, 3), "sharpness_phone_still": round(sharp_base, 3),
                             "phone_vs_still": round(rel_phone, 3), "phone_px": list(ph.size), "checks": checks, "ok": ok})
                bad = [k for k, v in checks.items() if not v]
                print(f"{'PASS' if ok else 'FAIL'}  {n:9s} t={L['t']:6.2f}–{L['until']:6.2f} zoom {info['zoom']:4.2f} clear {info['clearance_pct']}% padding {info['padding_lrtb_pct']}  diff {d_first:.2f}/{d_last:.2f}  sharpness 4K {sharp_desk:.3f}; phone {sharp_phone:.3f} of ideal, the still shown by Chrome {sharp_base:.3f}, film/still {rel_phone:.3f} ({ph.size[0]}x{ph.size[1]}){'  ' + '; '.join(bad) if bad else ''}")
            await b.close()
    finally:
        srv.terminate()
    n, hits = guard_check()
    rows.append({"target": "(the cursor)", "samples_checked": n, "covers": hits, "ok": not hits})
    print(f"{'PASS' if not hits else 'FAIL'}  the cursor: {n} samples against the figures it must not cover, {len(hits)} covering{': ' + '; '.join(hits[:6]) if hits else ''}")
    json.dump(rows, open(os.path.join(OUT, "check5.json"), "w"), indent=1)
    rows = rows[:-1]
    # the landed sheet at phone size: each landing as the phone showed it, two to a row at full phone resolution
    ims = [(Image.open(os.path.join(OUT, f"{r['target']}.phone.png")).convert("RGB"), r) for r in rows]
    w, h = ims[0][0].size
    cap = 110
    cols = 2
    sheet = Image.new("RGB", (cols * w, ((len(ims) + cols - 1) // cols) * (h + cap)), (246, 245, 241))
    dr = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 44)
    except Exception:  # noqa: BLE001
        font = ImageFont.load_default()
    for i, (im, r) in enumerate(ims):
        x, y = (i % cols) * w, (i // cols) * (h + cap)
        sheet.paste(im, (x, y))
        dr.text((x + 24, y + h + 14), f"{r['target']}  {'PASS' if r['ok'] else 'FAIL'}  zoom {r['zoom']}  on the phone {r['phone_vs_still']:.2f} as sharp as Chrome shows the native frame", fill=(23, 23, 26), font=font)
        dr.text((x + 24, y + h + 62), f"padding L{r['padding_lrtb_pct'][0]} R{r['padding_lrtb_pct'][1]} T{r['padding_lrtb_pct'][2]} B{r['padding_lrtb_pct'][3]}%  cut {r['cut']}  changes in frame {r['changes']}", fill=(90, 90, 92), font=font)
    sheet.save(os.path.join(OUT, "landed-phone.png"))
    sheet.resize((sheet.size[0] // 3, sheet.size[1] // 3), Image.LANCZOS).save(os.path.join(OUT, "landed-phone-small.png"))
    print(f"{sum(r['ok'] for r in rows)}/{len(rows)} landings pass; sheet: {os.path.join(OUT, 'landed-phone.png')}")


asyncio.run(main())

# The film's master, rendered from the player exactly as it plays.
# A copy of film/player (the same page, code and media; film/player itself is not touched) with one difference, for
# stepping frame by frame: paused, the player re-seeks a video only when it is 0.04 s off, more than a frame at 30 a
# second; the copy seeks it exactly. For each frame n, 30 a second (the player's native rate: the product's frames
# and its cursor are on a 30-a-second clock, the voices' clips are 24 to 30): the player set to n / 30, every video
# on screen seeked to its frame and painted, the stage taken at 3840 x 2160 (1920 x 1080 CSS at device scale 2).
# Three workers, each a third of the frames piped into its own encoder (H.264 High, CRF 16, yuv420p BT.709, each third
# starting on a key frame), joined without re-encoding; then the film's one sound track (film/audio/track.wav, 48 kHz)
# as AAC 320 kbps; then the 1080p copy (about 12 Mbps).
# Each frame has a watchdog, because a headless page can hang on one frame indefinitely: not ready within 5 s, the page
# is reloaded at that time and the frame tried again, three times at most, then the render stops with its number.
# A log, line by line: film/out/render.log.
#   python3 film/tools/render.py test <t,t,...>     (a few frames as PNG, to check)
#   python3 film/tools/render.py all
#   python3 film/tools/render.py part <k>            (one third again, in three workers of its own)
#   python3 film/tools/render.py finish              (join the thirds, the sound, the 1080p copy)
import asyncio, base64, json, os, shutil, subprocess, sys, time
from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
FILM = os.path.dirname(HERE)
OUT = os.path.join(FILM, "out")
COPY = os.path.join(OUT, "player-render")
FPS = 30
TL = json.load(open(os.path.join(FILM, "player", "timeline.json")))
N = int(round(TL["duration"] * FPS))
WORKERS = 3
# (every video on screen seeked and its frame decoded; then two short timers, not animation frames: a headless page
#  that stops issuing animation frames must not hold the render)
READY = """() => new Promise((done) => { (function check() {
  const vis = (e) => e.closest('.layer') && e.closest('.layer').style.display !== 'none';
  const on = [...document.querySelectorAll('video')].filter(vis);
  const imgs = [...document.querySelectorAll('img')].filter(vis);
  if (on.every((v) => !v.seeking && v.readyState >= 2) && imgs.every((i) => i.complete && i.naturalWidth > 0)) setTimeout(() => setTimeout(() => done(on.length), 16), 16); else setTimeout(check, 8); })(); })"""
STATE = """() => [...document.querySelectorAll('video')].filter((v) => v.closest('.layer') && v.closest('.layer').style.display !== 'none')
  .map((v) => `${v.getAttribute('src')}: seeking ${v.seeking}, readyState ${v.readyState}, at ${v.currentTime.toFixed(3)} of ${(v.duration || 0).toFixed(3)}`).join('; ')"""
LOG = open(os.path.join(OUT, "render.log"), "a", buffering=1) if os.path.isdir(OUT) else None


def log(*a):
    line = " ".join(str(x) for x in a)
    print(line, flush=True)
    if LOG:
        LOG.write(time.strftime("%H:%M:%S ") + line + "\n")


def make_copy():
    """film/player, copied for the render (the media and assets linked, not copied), with the exact seek"""
    if os.path.exists(COPY):
        shutil.rmtree(COPY)
    os.makedirs(COPY)
    # (every file the player loads: gecko.json too, the oracle scene's figures, without which that scene is skipped
    #  and the render would carry six seconds of blank paper; a file missing stops the render here)
    for f in ("index.html", "film.css", "timeline.json", "data.json", "gecko.json"):
        if not os.path.exists(os.path.join(FILM, "player", f)):
            sys.exit(f"film/player/{f} is missing: the render would not be the film")
        shutil.copy(os.path.join(FILM, "player", f), COPY)
    for d in ("media", "assets"):
        os.symlink(os.path.join(FILM, "player", d), os.path.join(COPY, d))
    js = open(os.path.join(FILM, "player", "film.js")).read()
    a = "if (Math.abs(v.currentTime - want) > 0.04) v.currentTime = want;"
    assert js.count(a) == 1
    open(os.path.join(COPY, "film.js"), "w").write(js.replace(a, "if (Math.abs(v.currentTime - want) > 1e-4) v.currentTime = want;"))


async def page(p, port, t=0.01):
    b = await p.chromium.launch(args=["--mute-audio"])
    pg = await b.new_page(viewport={"width": 1920, "height": 1172}, device_scale_factor=2)
    await pg.goto(f"http://127.0.0.1:{port}/?t={max(0.01, t):.3f}&media=full", wait_until="load")
    # (the player is up once its script has read the timeline and set window.__film; three pages loading 4K media at
    #  once can take longer than a fixed wait)
    await pg.wait_for_function("typeof window.__film === 'object' && document.fonts.status === 'loaded'", timeout=60000)
    # (every image of the page loaded: a card missing from the wall must stop the render, not go into the film)
    await pg.wait_for_function("[...document.images].every((i) => i.complete && i.naturalWidth > 0)", timeout=60000)
    await pg.wait_for_timeout(800)
    cdp = await pg.context.new_cdp_session(pg)
    box = await pg.locator("#frame").bounding_box()
    return b, pg, cdp, {"x": box["x"], "y": box["y"], "width": box["width"], "height": box["height"], "scale": 1}


async def shot(pg, cdp, clip, t):
    """the stage at film time t, at 3840 x 2160 (Playwright's own screenshot of the element, at the page's device scale:
    the path film/tools/check5.py validated against Chrome's native renders)"""
    await pg.evaluate(f"window.__film.seek({t})")
    await pg.evaluate(READY)
    return await pg.locator("#frame").screenshot(type="png")


async def guarded(p, port, st, n):
    """frame n, with the watchdog: 5 s, else reload the page at that time and try again; three tries, then stop"""
    t = n / FPS
    for attempt in range(1, 4):
        t0 = time.time()
        try:
            data = await asyncio.wait_for(shot(st["pg"], st["cdp"], st["clip"], t), timeout=5.0)
            if time.time() - t0 > 2.0:
                log(f"  frame {n} (t {t:.3f}) slow: {time.time() - t0:.1f} s")
            return data
        except Exception as err:  # noqa: BLE001  (a timeout, or the page failing: either way, reload and try again)
            try:
                state = await asyncio.wait_for(st["pg"].evaluate(STATE), timeout=2.0)
            except Exception as e:  # noqa: BLE001
                state = f"(the page did not answer: {type(e).__name__})"
            why = "not ready in 5 s" if isinstance(err, asyncio.TimeoutError) else f"{type(err).__name__}: {str(err)[:120]}"
            log(f"  frame {n} (t {t:.3f}) {why}, try {attempt}: {state}")
            try:
                await asyncio.wait_for(st["browser"].close(), timeout=10.0)
            except Exception:  # noqa: BLE001
                pass
            st["browser"], st["pg"], st["cdp"], st["clip"] = await page(p, port, t)
    raise RuntimeError(f"frame {n} (t {t:.3f}) failed 3 times; stopping")


async def worker(p, port, n0, n1, dst, log):
    b, pg, cdp, clip = await page(p, port, n0 / FPS)
    st = {"browser": b, "pg": pg, "cdp": cdp, "clip": clip}
    enc = subprocess.Popen(["ffmpeg", "-loglevel", "error", "-y", "-f", "image2pipe", "-framerate", str(FPS), "-c:v", "png", "-i", "-",
                            "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p", "-c:v", "libx264", "-profile:v", "high", "-preset", "slow", "-crf", "16",
                            "-g", str(FPS * 2), "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv", "-an", dst], stdin=subprocess.PIPE)
    t0 = time.time()
    for n in range(n0, n1):
        data = await guarded(p, port, st, n)
        await asyncio.to_thread(enc.stdin.write, data)
        if (n - n0) % 100 == 0:
            log(f"  frames {n0}..{n1}: {n - n0} done, {(time.time() - t0) / max(1, n - n0):.2f} s a frame")
    enc.stdin.close()
    await asyncio.to_thread(enc.wait)
    await st["browser"].close()
    log(f"  frames {n0}..{n1}: written {dst}")


async def main():
    os.makedirs(OUT, exist_ok=True)
    make_copy()
    port = 3298
    srv = subprocess.Popen([sys.executable, os.path.join(HERE, "serve.py"), COPY, str(port)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1.2)
    try:
        async with async_playwright() as p:
            if sys.argv[1] == "test":
                b, pg, cdp, clip = await page(p, port)
                for t in [float(x) for x in sys.argv[2].split(",")]:
                    open(os.path.join(OUT, f"test-{t:.3f}.png"), "wb").write(await shot(pg, cdp, clip, t))
                await b.close()
                return
            cuts = [round(N * k / WORKERS / (FPS * 2)) * FPS * 2 for k in range(WORKERS)] + [N]  # (each third on a key frame)
            parts = [os.path.join(OUT, f"part{k}.mp4") for k in range(WORKERS)]
            t0 = time.time()
            if sys.argv[1] == "all":
                await asyncio.gather(*[worker(p, port, cuts[k], cuts[k + 1], parts[k], log) for k in range(WORKERS)])
            elif sys.argv[1] == "part":
                # (one third again, in three workers of its own; its pieces joined into it)
                k = int(sys.argv[2])
                a, b = cuts[k], cuts[k + 1]
                sub = [a + (b - a) * j // 3 for j in range(3)] + [b]
                subs = [os.path.join(OUT, f"part{k}{'abc'[j]}.mp4") for j in range(3)]
                log(f"part {k}: frames {a}..{b} (t {a / FPS:.2f}-{b / FPS:.2f}) in three workers: {sub}")
                await asyncio.gather(*[worker(p, port, sub[j], sub[j + 1], subs[j], log) for j in range(3)])
                lst = os.path.join(OUT, f"part{k}.txt")
                open(lst, "w").write("".join(f"file '{os.path.basename(x)}'\n" for x in subs))
                subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", lst, "-c", "copy", parts[k]], check=True)
                for x in subs + [lst]:
                    os.remove(x)
            log(f"rendered in {time.time() - t0:.0f} s")
            if sys.argv[1] != "all":
                return
    finally:
        srv.terminate()
    finish()


def finish():
    """the thirds joined (no re-encoding), the film's sound as AAC 320 kbps, and the 1080p copy"""
    parts = [os.path.join(OUT, f"part{k}.mp4") for k in range(WORKERS)]
    lst = os.path.join(OUT, "parts.txt")
    open(lst, "w").write("".join(f"file '{os.path.basename(x)}'\n" for x in parts))
    video = os.path.join(OUT, "video-4k.mp4")
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", lst, "-c", "copy", video], check=True)
    wav = os.path.join(FILM, "audio", "track.wav")
    m4k = os.path.join(OUT, "ankyra-pitch-4k.mp4")
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", video, "-i", wav, "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-af", "apad", "-c:a", "aac", "-b:a", "320k", "-ar", "48000",
                    "-shortest", "-movflags", "+faststart", m4k], check=True)  # (the track padded with silence to the last frame)
    m1080 = os.path.join(OUT, "ankyra-pitch-1080p.mp4")
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", m4k, "-map", "0:v", "-map", "0:a", "-vf", "scale=1920:1080:flags=lanczos", "-c:v", "libx264", "-profile:v", "high", "-preset", "slow",
                    "-b:v", "12M", "-maxrate", "16M", "-bufsize", "24M", "-pix_fmt", "yuv420p", "-g", str(FPS * 2), "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
                    "-color_range", "tv", "-c:a", "copy", "-movflags", "+faststart", m1080], check=True)
    os.remove(video)
    os.remove(lst)
    log("written:", m4k, m1080)


if __name__ == "__main__":
    if sys.argv[1] == "finish":
        finish()
    else:
        asyncio.run(main())

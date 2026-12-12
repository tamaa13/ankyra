# The voiced clips: for each, the words' span from whisper.cpp, each edge moved to the quietest 10 ms within a small
# window (so no word is cut), then the audio stem cut from the source at 48 kHz. Prints the cut points; writes
# film/audio/stems/<id>.wav and film/tools/cuts.json (the seconds the picture is cut at too).
#   python3 film/tools/cuts.py
import json, subprocess
import numpy as np
import soundfile as sf

C = "film/clips/"
CLIPS = [
    # id, 16 kHz transcript wav, source audio, words start, words end, search window before / after
    ("clip-shin", C + "unchained1.wav", None, 74.83, 79.52, 0.30, 0.35),
    ("clip-qureshi", C + "unchained2.wav", None, 131.48, 134.82, 0.30, 0.30),
    ("clip-turner", C + "coinbureau.wav", C + "coinbureau.m4a", 16.40, 20.40, 0.30, 0.15),
    ("clip-bambra", C + "coindesk-C19tevnK1Rk.wav", C + "src/coindesk.mp4", 116.08, 117.57, 0.20, 0.18),
    ("clip-bloomberg", C + "bloomberg21.wav", None, 26.04, 28.45, 0.25, 0.20),
]


def quietest(x, sr, a, b):
    best, t = (a, 9), a
    while t < b:
        i, j = int(t * sr), int((t + 0.01) * sr)
        db = 20 * np.log10(np.sqrt(np.mean(x[i:j] ** 2)) + 1e-9)
        if db < best[1]:
            best = (round(t, 2), db)
        t += 0.01
    return best


def source(name):
    import glob
    for ext in ("m4a", "webm", "opus", "mp3"):
        g = glob.glob(f"{C}{name}.{ext}")
        if g:
            return g[0]
    return None


out = {}
for cid, wav, src, s, e, wb, wa in CLIPS:
    if s is None:
        continue
    x, sr = sf.read(wav)
    a = quietest(x, sr, s - wb, s + 0.02)
    b = quietest(x, sr, e - 0.02, e + wa)
    src = src or source(wav.split("/")[-1].rsplit(".", 1)[0])
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-ss", str(a[0]), "-to", str(b[0]), "-i", src, "-vn", "-ac", "2", "-ar", "48000", f"film/audio/stems/{cid}.wav"], check=True)
    out[cid] = {"from": a[0], "to": b[0], "dur": round(b[0] - a[0], 2), "src": src}
    print(f"{cid}: {a[0]:.2f} ({a[1]:.0f} dB) -> {b[0]:.2f} ({b[1]:.0f} dB), {b[0] - a[0]:.2f} s, from {src}")
json.dump(out, open("film/tools/cuts.json", "w"), indent=1)

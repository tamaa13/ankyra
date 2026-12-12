# The wall: cards drop onto black and pile up into a dense collage. Its cards are stills from the
# news footage already used and credited in the film (film/CREDITS.md), black and white: a frame from about every
# nine seconds of each long source (key frames only, so it is quick), then the most different ones of each source
# (greedy farthest-point on 32 x 18 thumbnails), never a near-black frame. Writes film/player/media/wall3/NN.jpg and
# film/player/media/wall3.json (which source and time each came from, for CREDITS.md).
#   python3 film/tools/wall3.py [per-source]
import glob, json, os, subprocess, sys, tempfile
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
FILM = os.path.dirname(HERE)
SRC = ["bloomberg", "cnbc", "coinbureau", "coindesk"]
PER = int(sys.argv[1]) if len(sys.argv) > 1 else 7
OUT = os.path.join(FILM, "player", "media", "wall3")
os.makedirs(OUT, exist_ok=True)
for f in glob.glob(os.path.join(OUT, "*.jpg")):
    os.remove(f)

picked = []
for name in SRC:
    src = os.path.join(FILM, "clips", "src", name + ".mp4")
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(["ffmpeg", "-loglevel", "error", "-skip_frame", "nokey", "-i", src, "-vf", "select='isnan(prev_selected_t)+gte(t-prev_selected_t\\,9)',showinfo,scale=640:360,format=gray",
                        "-fps_mode", "vfr", "-q:v", "3", os.path.join(tmp, "%04d.jpg")], check=True, capture_output=True)
        info = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-skip_frame", "nokey", "-i", src, "-vf", "select='isnan(prev_selected_t)+gte(t-prev_selected_t\\,9)',showinfo", "-f", "null", "-"], capture_output=True, text=True).stderr
        times = [float(x.split("pts_time:")[1].split()[0]) for x in info.splitlines() if "pts_time:" in x]
        files = sorted(glob.glob(os.path.join(tmp, "*.jpg")))
        thumbs, keep = [], []
        for i, f in enumerate(files):
            im = Image.open(f)
            a = np.asarray(im.resize((32, 18))).astype(float)
            dur = times[-1] if times else 0
            t = times[i] if i < len(times) else 0
            # (not near-black, not the first or last few seconds: titles and end slates)
            if a.mean() < 40 or t < 8 or t > dur - 8:
                continue
            thumbs.append(a.ravel() / 255)
            keep.append((f, t))
        if not keep:
            continue
        X = np.array(thumbs)
        chosen = [int(np.argmax(X.std(axis=1)))]
        while len(chosen) < min(PER, len(keep)):
            d = np.min([np.abs(X - X[c]).mean(axis=1) for c in chosen], axis=0)
            chosen.append(int(np.argmax(d)))
        for c in sorted(chosen):
            f, t = keep[c]
            k = len(picked)
            Image.open(f).save(os.path.join(OUT, f"{k:02d}.jpg"), quality=80)
            picked.append({"file": f"wall3/{k:02d}.jpg", "src": name, "t": round(t, 1)})
# Not news: ads and memes inside the sources (CoinDesk's and Coin Bureau's sponsors), b-roll, near-duplicates
EXCLUDE = {("coinbureau", 237.0), ("coinbureau", 438.6), ("coinbureau", 570.6), ("coindesk", 27.0), ("coindesk", 36.0),
           ("coindesk", 693.0), ("coindesk", 747.0), ("coindesk", 675.0), ("bloomberg", 235.4), ("bloomberg", 247.4)}
kept = []
for p in picked:
    path = os.path.join(FILM, "player", "media", p["file"])
    if (p["src"], p["t"]) in EXCLUDE:
        os.remove(path)
    else:
        kept.append(p)
# and a frame from each voice clip and each wall clip (wall-*.mp4: the same footage, already credited)
for f in sorted(glob.glob(os.path.join(FILM, "player", "media", "clip-*.mp4")) + glob.glob(os.path.join(FILM, "player", "media", "wall-*.mp4"))):
    d = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f], capture_output=True, text=True).stdout)
    k = len(picked) + len(kept)
    dst = os.path.join(OUT, f"x{k:02d}.jpg")
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-ss", f"{d * 0.4:.2f}", "-i", f, "-frames:v", "1", "-vf", "scale=640:360,format=gray", "-q:v", "3", dst], check=True)
    kept.append({"file": f"wall3/x{k:02d}.jpg", "src": os.path.basename(f)[:-4], "t": round(d * 0.4, 1)})
picked = kept
json.dump(picked, open(os.path.join(FILM, "player", "media", "wall3.json"), "w"), indent=1)
print(len(picked), "stills:", ", ".join(f"{p['src']}@{p['t']}" for p in picked))
sheet = Image.new("L", (6 * 320, ((len(picked) + 5) // 6) * 180))
for i, p in enumerate(picked):
    sheet.paste(Image.open(os.path.join(FILM, "player", "media", p["file"])).resize((320, 180)), ((i % 6) * 320, (i // 6) * 180))
sheet.save(os.path.join(FILM, "clips", "wall3-sheet.png"))

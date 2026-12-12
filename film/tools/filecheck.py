# The final files checked as files, not as the player. Analysis only: nothing is played.
#   - ffprobe: both streams, codecs, size, frame rate, duration (3:00 or less), each stream's start (A/V at 0);
#   - a contact sheet from the 4K file, one frame a second;
#   - blackdetect and freezedetect over the 4K file, each run named by the scene of the timeline it falls in (only the
#     film's own holds: lines on paper after their reveal, the product's still holds, the black after the wall, the
#     held Decrypt article, the mark and the end card);
#   - EBU R128 on each file's own sound: integrated loudness, true peak, range;
#   - size and sha256 of each file.
#   python3 film/tools/filecheck.py   → film/out/checks.json, film/out/contact-4k.png
import hashlib, json, os, re, subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
FILM = os.path.dirname(HERE)
OUT = os.path.join(FILM, "out")
TL = json.load(open(os.path.join(FILM, "player", "timeline.json")))
FILES = {"4k": os.path.join(OUT, "ankyra-pitch-4k.mp4"), "1080p": os.path.join(OUT, "ankyra-pitch-1080p.mp4")}


def probe(f):
    r = json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=index,codec_type,codec_name,profile,width,height,r_frame_rate,pix_fmt,color_space,color_range,start_time,duration,bit_rate,sample_rate,channels,nb_frames",
                                   "-show_entries", "format=duration,size,bit_rate", "-of", "json", f], capture_output=True, text=True).stdout)
    return r


def loud(f):
    err = subprocess.run(["ffmpeg", "-nostats", "-i", f, "-map", "0:a", "-af", "ebur128=peak=true", "-f", "null", "-"], capture_output=True, text=True).stderr
    tail = err[err.rfind("Summary:"):]
    g = lambda pat: float(re.search(pat, tail, re.S).group(1))
    return {"integrated_lufs": g(r"I:\s+(-?[\d.]+) LUFS"), "lra_lu": g(r"LRA:\s+(-?[\d.]+) LU"), "true_peak_dbtp": g(r"True peak:.*?Peak:\s+(-?[\d.]+) dBFS")}


def scene_at(t):
    for s in TL["scenes"]:
        if s["from"] <= t < s["to"]:
            return s["id"] + (f" \"{s['text']}\"" if s.get("text") else "")
    return "?"


def runs(f):
    """black and frozen stretches of the picture (analysed at 960 wide)"""
    err = subprocess.run(["ffmpeg", "-nostats", "-i", f, "-map", "0:v", "-vf", "scale=960:-2,blackdetect=d=0.2:pix_th=0.08,freezedetect=n=0.001:d=0.5", "-f", "null", "-"], capture_output=True, text=True).stderr
    black = [{"from": float(a), "to": float(b), "dur": float(c)} for a, b, c in re.findall(r"black_start:([\d.]+) black_end:([\d.]+) black_duration:([\d.]+)", err)]
    fs = [float(x) for x in re.findall(r"freeze_start: ([\d.]+)", err)]
    fe = [float(x) for x in re.findall(r"freeze_end: ([\d.]+)", err)]
    frz = [{"from": a, "to": b, "dur": round(b - a, 3)} for a, b in zip(fs, fe)]
    for r in black + frz:
        r["scene"] = scene_at(r["from"] + 0.01)
        r["scene_end"] = scene_at(r["to"] - 0.01)
    return black, frz


def sha(f):
    h = hashlib.sha256()
    with open(f, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main():
    out = {}
    for k, f in FILES.items():
        p = probe(f)
        st = {s["codec_type"]: s for s in p["streams"]}
        out[k] = {"file": f, "size_bytes": os.path.getsize(f), "sha256": sha(f), "probe": p, "loudness": loud(f),
                  "duration_s": float(p["format"]["duration"]), "both_streams": set(st) == {"video", "audio"},
                  "starts": {kk: float(v.get("start_time", 0)) for kk, v in st.items()}}
        v, a = st["video"], st["audio"]
        print(f"{k}: {os.path.getsize(f) / 1e6:.1f} MB  sha256 {out[k]['sha256']}")
        print(f"   video {v['codec_name']} {v.get('profile')} {v['width']}x{v['height']} {v['r_frame_rate']} {v['pix_fmt']} {v.get('color_space')}/{v.get('color_range')} frames {v.get('nb_frames')} start {v.get('start_time')} dur {v.get('duration')}")
        print(f"   audio {a['codec_name']} {a.get('profile')} {a['sample_rate']} Hz {a['channels']} ch {int(a.get('bit_rate', 0)) // 1000} kbps start {a.get('start_time')} dur {a.get('duration')}")
        print(f"   file {out[k]['duration_s']:.3f} s ({int(out[k]['duration_s'] // 60)}:{out[k]['duration_s'] % 60:06.3f}), both streams {out[k]['both_streams']}; loudness {out[k]['loudness']}")
    black, frz = runs(FILES["4k"])
    out["black"], out["freeze"] = black, frz
    print("black (4K):")
    for r in black:
        print(f"   {r['from']:7.2f}-{r['to']:7.2f} ({r['dur']:.2f} s)  {r['scene']}{'' if r['scene'] == r['scene_end'] else ' -> ' + r['scene_end']}")
    print("held still (4K, 0.5 s or more):")
    for r in frz:
        print(f"   {r['from']:7.2f}-{r['to']:7.2f} ({r['dur']:.2f} s)  {r['scene']}{'' if r['scene'] == r['scene_end'] else ' -> ' + r['scene_end']}")
    sheet = os.path.join(OUT, "contact-4k.png")
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", FILES["4k"], "-vf", "fps=1,scale=384:-2,tile=10x12:padding=4:color=white", "-frames:v", "1", sheet], check=True)
    out["contact_sheet"] = sheet
    json.dump(out, open(os.path.join(OUT, "checks.json"), "w"), indent=1)
    print("contact sheet:", sheet)


if __name__ == "__main__":
    main()

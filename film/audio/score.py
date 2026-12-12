"""
The pitch film: the soundtrack, one pre-rendered track on the film's timeline (film/player/timeline.json).

  python3 film/audio/score.py            # -> film/audio/track.wav (48 kHz) + film/player/media/track.m4a (AAC)
  python3 film/audio/score.py --check    # + per-section loudness and film/audio/track_check.png (analysis only:
                                         #   nothing is ever played on this machine)

Two parts: the problem under the news clips, then a product launch once the film turns to the product:
  part 1, the problem (0:00 to "The position didn't."): an original bed synthesised here with numpy/scipy and a fixed
    seed: a low drone, a quiet ticking pulse, a few low piano notes; sub hits on the wick and on "LIQUIDATED"; ducked
    15 dB under the voices; near silence in the black after the wall;
  the turn: a riser through the two answer lines into a hit on the mark;
  part 2, the answer: "Upbeat Corporate" by The_Mountain (Pixabay), from its first downbeat on that hit, building to
    the proof and resolving on the end card with its own final chord (launch() below; film/CREDITS.md).
Plus sound effects made here (ticks on numbers and cards, clicks on the UI, whooshes on scene changes, the hits, the
riser) and the news clips' own sound. Mastered to -16 LUFS integrated, true peak under -1 dBTP.
"""
import argparse
import math
import os
import shutil
import subprocess

import numpy as np
import soundfile as sf
from scipy import signal

HERE = os.path.dirname(os.path.abspath(__file__))
SR = 48000
BPM = 84.0
BEAT = 60.0 / BPM
SEED = 20261114

# ----------------------------------------------------------------------------- the cue list (seconds)
import json

TIMELINE = json.load(open(os.path.join(HERE, "..", "player", "timeline.json")))
CUES = {k: float(v) for k, v in TIMELINE["cues"].items()}
TARGET_LUFS = -16.0
TP_CEILING = -1.2      # dBTP, a little under the -1 dBTP spec


def midi(name):
    names = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
    n = names[name[0]]
    i = 1
    while i < len(name) and name[i] in "b#":
        n += -1 if name[i] == "b" else 1
        i += 1
    return 12 * (int(name[i:]) + 1) + n


def hz(m):
    return 440.0 * 2 ** ((m - 69) / 12)


def notes(s):
    return [midi(x) for x in s.split()]


# chords: (pad voicing, bass root)
CH = {
    "Cm9": (notes("Eb3 G3 Bb3 D4"), midi("C2")),
    "Abmaj7": (notes("Eb3 G3 C4 Eb4"), midi("Ab1")),
    "Eb/G": (notes("Eb3 Bb3 D4 G4"), midi("G1")),
    "Fm9": (notes("Eb3 Ab3 C4 G4"), midi("F1")),
    "Gsus4": (notes("D3 G3 C4 D4"), midi("G1")),
    "G": (notes("D3 G3 B3 D4"), midi("G1")),
    "Ebmaj9": (notes("D3 G3 Bb3 F4"), midi("Eb2")),
    "Bb/D": (notes("D3 F3 Bb3 D4"), midi("D2")),
    "Abmaj9": (notes("G3 Bb3 C4 Eb4"), midi("Ab1")),
    "Bbsus4": (notes("Eb3 F3 Bb3 Eb4"), midi("Bb1")),
    "Bb": (notes("D3 F3 Bb3 D4"), midi("Bb1")),
    "Ebmaj96": (notes("D3 G3 Bb3 C4 F4"), midi("Eb2")),
}


# ----------------------------------------------------------------------------- voices
class Bus:
    def __init__(self, seconds):
        self.n = int(seconds * SR) + SR * 6
        self.x = np.zeros((self.n, 2))

    def add(self, t, sig, pan=0.0, gain=1.0):
        i = int(round(t * SR))
        if i >= self.n:
            return
        sig = sig[: self.n - i]
        a = (pan + 1) * math.pi / 4                          # constant-power pan
        self.x[i:i + len(sig), 0] += sig * math.cos(a) * gain
        self.x[i:i + len(sig), 1] += sig * math.sin(a) * gain


def piano(m, vel=0.5, dur=None, rng=None):
    """Soft additive piano: inharmonic partials, faster decay up the series, felt-soft attack."""
    f0 = hz(m)
    dur = dur or min(7.0, 2.5 + 3.5 * (1 - (m - 40) / 60))
    n = int(dur * SR)
    t = np.arange(n) / SR
    B = 0.00035 * (1 + (m - 60) / 48)                        # inharmonicity
    out = np.zeros(n)
    bright = 0.55 + 0.6 * vel                                # softer touch = darker
    for k in range(1, 13):
        fk = f0 * k * math.sqrt(1 + B * k * k)
        if fk > 9000:
            break
        amp = (1.0 / k ** (1.6 - 0.5 * bright)) * (0.6 if k == 2 else 1.0)
        dec = (0.55 + 0.32 * k) * (1 + (m - 60) / 70)        # 1/s, higher partials die sooner
        detune = 1 + (rng.uniform(-0.0006, 0.0006) if rng is not None else 0)
        out += amp * np.exp(-dec * t) * np.sin(2 * math.pi * fk * detune * t + (rng.uniform(0, 6.28) if rng is not None else 0))
    att = 1 - np.exp(-t / 0.006)                             # ~6 ms felt attack
    rel = np.clip((dur - t) / 0.4, 0, 1)
    thump = np.exp(-t / 0.012) * np.sin(2 * math.pi * f0 * 0.5 * t) * 0.15
    return (out * att * rel + thump * (t < 0.06)) * vel * 0.27


def pad(chord_notes, dur, cutoff, rng, attack=1.8, release=2.6):
    """Detuned additive voices (odd-weighted, warm) through a 2-pole low-pass; returns stereo."""
    n = int((dur + release) * SR)
    t = np.arange(n) / SR
    L, R = np.zeros(n), np.zeros(n)
    for vi, m in enumerate(chord_notes):
        for d, side in ((-6.0, -1), (0.0, 0), (6.5, 1)):     # cents
            f = hz(m) * 2 ** (d / 1200)
            ph = rng.uniform(0, 6.28)
            vib = 1 + 0.0015 * np.sin(2 * math.pi * rng.uniform(0.15, 0.3) * t + ph)
            v = np.zeros(n)
            for k in range(1, 10):
                if f * k > 3500:
                    break
                v += (1.0 / k ** 1.7) * (1.0 if k % 2 else 0.55) * np.sin(2 * math.pi * f * k * vib * t + ph * k)
            p = 0.25 * side + 0.15 * (vi - len(chord_notes) / 2) / len(chord_notes)
            L += v * math.cos((p + 1) * math.pi / 4)
            R += v * math.sin((p + 1) * math.pi / 4)
    env = np.minimum(1, t / attack) * np.clip((dur + release - t) / release, 0, 1)
    env = env * env * (3 - 2 * env)
    b, a = signal.butter(2, cutoff / (SR / 2))
    L, R = signal.lfilter(b, a, L * env), signal.lfilter(b, a, R * env)
    hb, ha = signal.butter(1, 120 / (SR / 2), btype="high")      # keep the low-mids clear for the sub
    L, R = signal.lfilter(hb, ha, L), signal.lfilter(hb, ha, R)
    return np.stack([L, R], 1) * (0.042 / len(chord_notes))


def sub(m, dur, rel=0.6):
    """Sine on the root. Short release: overlapping subs a semitone apart would beat (an audible 'wah')."""
    n = int((dur + rel) * SR)
    t = np.arange(n) / SR
    env = np.minimum(1, t / 0.35) * np.clip((dur + rel - t) / rel, 0, 1)
    env = env * env * (3 - 2 * env)
    return np.sin(2 * math.pi * hz(m) * t) * env * 0.075


def pulse_tick(m, accent, rng):
    """A felted tick: a short low sine 'tok' plus a whisper of band-passed noise."""
    n = int(0.45 * SR)
    t = np.arange(n) / SR
    tone = np.sin(2 * math.pi * hz(m) * t) * np.exp(-t / 0.09) * (1 - np.exp(-t / 0.004))
    noise = rng.standard_normal(n) * np.exp(-t / 0.012)
    b, a = signal.butter(2, [1800 / (SR / 2), 4200 / (SR / 2)], btype="band")
    noise = signal.lfilter(b, a, noise) * 0.25
    return (tone + noise) * (0.05 if accent else 0.032)


def reverb_ir(rng, seconds=3.2, rt60=2.6):
    n = int(seconds * SR)
    t = np.arange(n) / SR
    ir = np.zeros((n, 2))
    bands = [(0, 400, 1.15), (400, 2000, 1.0), (2000, 8000, 0.65), (8000, 20000, 0.4)]   # (lo, hi, rt60 scale)
    for c in range(2):
        noise = rng.standard_normal(n)
        acc = np.zeros(n)
        for lo, hi, k in bands:
            if lo == 0:
                b, a = signal.butter(2, hi / (SR / 2))
            elif hi >= SR / 2:
                b, a = signal.butter(2, lo / (SR / 2), btype="high")
            else:
                b, a = signal.butter(2, [lo / (SR / 2), hi / (SR / 2)], btype="band")
            acc += signal.lfilter(b, a, noise) * np.exp(-6.91 * t / (rt60 * k))
        acc *= np.minimum(1, t / 0.02)                       # 20 ms soft onset (pre-delay feel)
        ir[:, c] = acc
    return ir / np.sqrt((ir ** 2).sum() / 2)


# ----------------------------------------------------------------------------- the score
def compose():
    """Part 1, the problem (0:00 to the answer lines): tense and sparse. A low drone, a quiet ticking pulse,
    a few low piano notes; the sub hits on the wick and on "LIQUIDATED" are effects (clips_and_sfx). It thins out
    under the two answer lines, where the riser takes over, and is gone by the hit on the mark."""
    rng = np.random.default_rng(SEED)
    C = CUES
    total = C["end"]
    dry, wet = Bus(total), Bus(total)

    def P(t, name, vel, pan=None, rv=0.45, dur=None):
        m = midi(name) if isinstance(name, str) else name
        s = piano(m, vel, dur, rng)
        pn = pan if pan is not None else max(-0.5, min(0.5, (m - 64) / 40))
        dry.add(t, s, pn)
        wet.add(t, s, pn, rv)

    def chord(t, name, dur, cutoff, gain=1.0, attack=1.8):
        voices, root = CH[name]
        s = pad(voices, dur, cutoff, rng, attack=attack) * gain
        i = int(t * SR)
        k = min(len(s), dry.n - i)
        dry.x[i:i + k] += s[:k] * 0.7
        wet.x[i:i + k] += s[:k] * 0.55
        return root

    def bass(t, root, dur, gain=1.0):
        s = sub(root + 12 if root < midi("C2") else root, dur) * gain
        dry.add(t, s, 0.0)

    def pulse(t0, t1, root, level=1.0):
        k, t = 0, t0
        while t < t1 - 1e-6:
            tick = pulse_tick(root + 24, k % 4 == 0, rng) * level
            dry.add(t, tick, 0.12)
            wet.add(t, tick, 0.12, 0.18)
            k += 1
            t += BEAT

    end1 = C["warm"] + 1.0  # (the drone lets go under the first answer line; its release is over before the hit)
    root = chord(0.2, "Cm9", end1 - 0.2, 420, gain=0.5, attack=5.0)
    chord(C["pulse"], "Cm9", C["build"] - C["pulse"] + 0.6, 560, gain=0.35, attack=2.5)  # (a little more under the wall)
    bass(6.0, root, end1 - 6.0, gain=0.45)
    pulse(5.5, C["warm"], root, level=0.32)  # the ticking pulse, from the first voice to the answer lines
    for t0, n, v in ((0.9, "C3", 0.30), (9.0, "G2", 0.26), (C["pulse"] + 0.2, "Eb3", 0.26), (C["build"] + 0.3, "C3", 0.30), (C["hold"] + 0.2, "G2", 0.28)):
        P(t0, n, v, dur=5.0)
    return dry, wet, rng


# ----------------------------------------------------------------------------- part 2, the answer: the launch track
# "Upbeat Corporate" by The_Mountain (Pixabay, Pixabay Content License; not Content ID registered: film/CREDITS.md).
# Measured, never played: 120.00 BPM, beats at 0.198 + 0.5 k s, bars at 0.198 + 2 k s (its sections change on those:
# 18.198 s, 82.198 s); the groove's first full downbeat at 2.198 s; its final chord on the 96.198 s downbeat, then its
# own ring-out (about -42 dBFS by 100.7 s).
TRACK = os.path.join(HERE, "..", "clips", "music", "the_mountain-upbeat-corporate-576594.mp3")
T_DOWN, T_LAST_BAR = 2.198, 94.198


def launch(n):
    """the track from its first downbeat on the hit on the mark, building (its own step up at 18 s, and the gain rising
    2.5 dB) to the proof's result; then, on a bar line, its last bar and final chord, which lands just after the end
    card appears and rings out to the film's end"""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", TRACK, "-ac", "2", "-ar", str(SR), "-f", "f32le", "-"], capture_output=True, check=True).stdout
    x = np.frombuffer(raw, np.float32).reshape(-1, 2).astype(np.float64)
    out = np.zeros((n, 2))
    mark, endc = CUES["mark"], CUES["endcard"]
    m = round((endc + 0.4 - mark - 2.0) / 2.0)
    final = mark + 2.0 * m + 2.0  # (the final chord: on a bar line of the running track)
    splice = final - 2.0
    xf = int(0.03 * SR)
    a, b = int(mark * SR), int(splice * SR)
    s1 = x[int(T_DOWN * SR): int(T_DOWN * SR) + (b - a) + xf].copy()
    s1[-xf:] *= np.linspace(1, 0, xf)[:, None]
    s1[: int(0.02 * SR)] *= np.linspace(0, 1, int(0.02 * SR))[:, None]
    out[a:a + len(s1)] += s1[: n - a]
    s2 = x[int(T_LAST_BAR * SR):].copy()
    s2[:xf] *= np.linspace(0, 1, xf)[:, None]
    k = min(len(s2), n - b)
    out[b:b + k] += s2[:k]
    t = np.arange(n) / SR
    gdb = np.interp(t, [mark, CUES["result"]], [-2.5, 0.0])
    out *= (10 ** (gdb / 20))[:, None]
    return out, final


# ----------------------------------------------------------------------------- loudness
def k_weight(x):
    b1, a1 = [1.53512485958697, -2.69169618940638, 1.19839281085285], [1.0, -1.69065929318241, 0.73248077421585]
    b2, a2 = [1.0, -2.0, 1.0], [1.0, -1.99004745483398, 0.99007225036621]
    return signal.lfilter(b2, a2, signal.lfilter(b1, a1, x, axis=0), axis=0)


def lufs(x):
    """Integrated loudness (ITU-R BS.1770-4) of a 48 kHz stereo signal."""
    y = k_weight(x)
    blk, hop = int(0.4 * SR), int(0.1 * SR)
    ms = np.array([(y[i:i + blk] ** 2).mean(0).sum() for i in range(0, len(y) - blk, hop)])
    lk = -0.691 + 10 * np.log10(ms + 1e-12)
    g = ms[lk > -70]
    rel = -0.691 + 10 * np.log10(g.mean()) - 10
    g = g[-0.691 + 10 * np.log10(g + 1e-12) > rel]
    return -0.691 + 10 * np.log10(g.mean())


def true_peak_db(x):
    up = signal.resample_poly(x, 4, 1, axis=0)
    return 20 * np.log10(np.abs(up).max() + 1e-12)


def master(mix):
    # gentle glue: a slow RMS-follow compressor (2:1 above -24 dBFS), then loudness + true-peak
    env = np.sqrt(signal.lfilter([0.0005], [1, -0.9995], (mix ** 2).mean(1)) + 1e-12)
    lvl = 20 * np.log10(env)
    gain_db = np.where(lvl > -24, -(lvl + 24) * 0.5, 0.0)
    mix = mix * (10 ** (gain_db / 20))[:, None]
    # loudness first, then a look-ahead peak limiter that never lets a sample past the ceiling (a minimum filter of the
    # gain each sample needs, over +-10 ms, then a 10 ms average of that: the average of values that are each at most
    # the need here stays at most the need here). The hits are short; the limiter only touches them.
    from scipy.ndimage import minimum_filter1d, uniform_filter1d

    ceiling = TP_CEILING - 0.6
    for _ in range(4):
        mix = mix * 10 ** ((TARGET_LUFS - lufs(mix)) / 20)
        c = 10 ** (ceiling / 20)
        need = np.minimum(1.0, c / np.maximum(np.abs(mix).max(1), 1e-9))
        r = int(0.010 * SR)
        g = uniform_filter1d(minimum_filter1d(need, size=2 * r + 1, mode="nearest"), size=r, mode="nearest")
        mix = mix * np.minimum(g, need)[:, None]
        if true_peak_db(mix) <= TP_CEILING:
            break
        ceiling -= 0.5
    return mix


# ----------------------------------------------------------------------------- sound effects (made here)
def _env(n, attack, decay):
    t = np.arange(n) / SR
    return np.minimum(1, t / max(attack, 1e-4)) * np.exp(-t / decay)


def sfx(kind, rng, d=1.6):
    if kind == "hit":  # a hard, low hit: a falling sine, a body of low noise, a click on top
        n = int(0.9 * SR)
        t = np.arange(n) / SR
        f = 38 + 70 * np.exp(-t / 0.06)
        body = np.sin(2 * np.pi * np.cumsum(f) / SR) * _env(n, 0.002, 0.28)
        b, a = signal.butter(2, 900 / (SR / 2))
        noise = signal.lfilter(b, a, rng.standard_normal(n)) * _env(n, 0.001, 0.07) * 0.9
        return (body * 0.95 + noise) * 0.9
    if kind == "thud":  # muted: lower, softer, no click
        n = int(0.7 * SR)
        t = np.arange(n) / SR
        f = 34 + 40 * np.exp(-t / 0.08)
        b, a = signal.butter(2, 300 / (SR / 2))
        return (np.sin(2 * np.pi * np.cumsum(f) / SR) * _env(n, 0.006, 0.22) + signal.lfilter(b, a, rng.standard_normal(n)) * _env(n, 0.003, 0.05) * 0.5) * 0.7
    if kind == "tick":  # a short, dry tick for a number
        n = int(0.03 * SR)
        b, a = signal.butter(2, [2500 / (SR / 2), 9000 / (SR / 2)], btype="band")
        return signal.lfilter(b, a, rng.standard_normal(n)) * _env(n, 0.0003, 0.004) * 0.55
    if kind == "click":  # a soft UI click
        n = int(0.05 * SR)
        t = np.arange(n) / SR
        b, a = signal.butter(2, [1500 / (SR / 2), 6000 / (SR / 2)], btype="band")
        return (signal.lfilter(b, a, rng.standard_normal(n)) * _env(n, 0.0005, 0.006) * 0.5 + np.sin(2 * np.pi * 1800 * t) * _env(n, 0.0005, 0.004) * 0.12) * 0.8
    if kind == "whoosh":  # a short air movement on a cut: band-passed noise sweeping up, then down
        n = int(0.45 * SR)
        x = rng.standard_normal(n)
        out = np.zeros(n)
        for k in range(0, n, 512):
            u = k / n
            fc = 500 + 2600 * math.sin(math.pi * u)
            b, a = signal.butter(2, [max(80, fc * 0.6) / (SR / 2), min(SR / 2 - 100, fc * 1.6) / (SR / 2)], btype="band")
            out[k:k + 512] = signal.lfilter(b, a, x[k:k + 512])
        return out * np.sin(np.pi * np.linspace(0, 1, n)) ** 2 * 0.22
    if kind == "riser":  # into the tagline: noise and a tone rising, getting louder, cut at the line
        n = int(d * SR)
        t = np.arange(n) / SR
        f = 220 * (6 ** (t / d))
        tone = np.sin(2 * np.pi * np.cumsum(f) / SR) * 0.12
        b, a = signal.butter(2, 1200 / (SR / 2), btype="high")
        air = signal.lfilter(b, a, rng.standard_normal(n)) * 0.16
        return (tone + air) * (t / d) ** 2.2 * 0.9
    raise ValueError(kind)


def clips_and_sfx(n, rng):
    """the news clips' own sound (where they play) and the effects, as one stereo bus; and how much the music
    gives way (a gain per sample: down 15 dB under the clips, with quarter-second ramps)"""
    bus = Bus(n / SR)
    duck = np.ones(n)
    for c in TIMELINE["clips"]:
        x, sr = sf.read(os.path.join(HERE, "stems", c["id"] + ".wav"))
        if sr != SR:
            x = signal.resample_poly(x, SR, sr, axis=0)
        x = x if x.ndim == 2 else np.stack([x, x], 1)
        x = x / (np.abs(x).max() + 1e-9) * 0.7
        fade = int(0.01 * SR)
        x[:fade] *= np.linspace(0, 1, fade)[:, None]
        x[-fade:] *= np.linspace(1, 0, fade)[:, None]
        i = int(c["at"] * SR)
        k = min(len(x), n - i)
        bus.x[i:i + k] += x[:k]
        a, b = c["at"] - 0.25, c["at"] + c["dur"] + 0.25
        ia, ib = int(a * SR), int(b * SR)
        ramp = int(0.25 * SR)
        low = 10 ** (-15 / 20)
        duck[ia:ia + ramp] = np.minimum(duck[ia:ia + ramp], np.linspace(1, low, ramp))
        duck[ia + ramp:ib - ramp] = low
        duck[ib - ramp:ib] = np.minimum(duck[ib - ramp:ib], np.linspace(low, 1, ramp))
    # the black after the wall is near-silent: the music all but stops and the hit rings in it
    for sc in TIMELINE.get("scenes", []):
        if sc.get("kind") == "black":
            ia, ib, r = int((sc["from"] + 0.02) * SR), int((sc["to"] - 0.05) * SR), int(0.08 * SR)
            low = 10 ** (-26 / 20)
            duck[ia:ia + r] = np.minimum(duck[ia:ia + r], np.linspace(1, low, r))
            duck[ia + r:ib - r] = np.minimum(duck[ia + r:ib - r], low)
            duck[ib - r:ib] = np.minimum(duck[ib - r:ib], np.linspace(low, 1, r))
    for e in TIMELINE["sfx"]:
        s = sfx(e["k"], rng, e.get("d", 1.6))
        gain = {"hit": 1.0, "thud": 0.9, "tick": 0.8, "click": 0.8, "whoosh": 0.9, "riser": 1.0}[e["k"]]
        bus.add(e["t"], s, 0.0, gain)
    return bus.x[:n], duck


def render(check=False):
    dry, wet, rng = compose()
    ir = reverb_ir(rng)
    room = np.stack([signal.fftconvolve(wet.x[:, c], ir[:, c])[: wet.n] for c in range(2)], 1)
    mix = dry.x + room * 0.55
    hp_b, hp_a = signal.butter(2, 28 / (SR / 2), btype="high")
    mix = signal.lfilter(hp_b, hp_a, mix, axis=0)
    n = int(CUES["end"] * SR)
    mix = mix[:n]
    fx, duck = clips_and_sfx(n, np.random.default_rng(SEED + 1))
    # part 2 at the voices' loudness: the clips are the reference (they are what part 1 is heard at)
    track, final = launch(n)
    voices = np.zeros(n, bool)
    for c in TIMELINE["clips"]:
        voices[int(c["at"] * SR): int((c["at"] + c["dur"]) * SR)] = True
    ref = lufs(fx[voices]) if voices.any() else -18.0
    a, z = int(CUES["mark"] * SR), int(CUES["endcard"] * SR)
    track *= 10 ** ((ref + 0.5 - lufs(track[a:z])) / 20)
    print(f"launch track: from {CUES['mark']:.2f} s, final chord at {final:.2f} s; part 2 set {ref + 0.5:.1f} LUFS (voices {ref:.1f})")
    mix = mix * duck[:, None] + fx + track
    fade = int(2.5 * SR)
    mix[-fade:] *= np.linspace(1, 0, fade)[:, None] ** 2
    mix[: int(0.02 * SR)] *= np.linspace(0, 1, int(0.02 * SR))[:, None]
    mix = master(mix)
    wav = os.path.join(HERE, "track.wav")
    sf.write(wav, mix, SR, subtype="PCM_24")
    m4a = os.path.join(HERE, "..", "player", "media", "track.m4a")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", wav, "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", m4a], check=True)
    print(f"track.wav: {len(mix) / SR:.2f}s, {lufs(mix):.2f} LUFS integrated, true peak {true_peak_db(mix):.2f} dBTP, "
          f"sample peak {20 * np.log10(np.abs(mix).max()):.2f} dBFS")
    if check:
        report(mix)


def report(mix):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    names = list(CUES)
    print("per section (RMS dBFS, short-term loudness of the section):")
    for a, b in zip(names[:-1], names[1:]):
        s = mix[int(CUES[a] * SR): int(CUES[b] * SR)]
        rms = 20 * np.log10(np.sqrt((s ** 2).mean()) + 1e-12)
        print(f"  {a:8s} {CUES[a]:5.1f}-{CUES[b]:5.1f}s  RMS {rms:6.1f} dBFS   loudness {lufs(s) if len(s) > SR else float('nan'):6.1f} LUFS")
    f, t, S = signal.spectrogram(mix.mean(1), SR, nperseg=4096, noverlap=3072)
    fig, ax = plt.subplots(2, 1, figsize=(14, 7), gridspec_kw={"height_ratios": [3, 1]})
    ax[0].pcolormesh(t, f, 10 * np.log10(S + 1e-12), shading="auto", cmap="magma", vmin=-130, vmax=-40)
    ax[0].set_yscale("symlog", linthresh=100)
    ax[0].set_ylim(20, 16000)
    ax[0].set_title("The film's soundtrack: spectrogram")
    env = np.sqrt(signal.lfilter([0.002], [1, -0.998], (mix ** 2).mean(1)))
    tt = np.arange(len(env)) / SR
    ax[1].plot(tt[::480], 20 * np.log10(env[::480] + 1e-9), lw=0.8)
    for k, v in CUES.items():
        ax[0].axvline(v, color="w", lw=0.5, alpha=0.5)
        ax[1].axvline(v, color="k", lw=0.5, alpha=0.4)
        ax[1].text(v + 0.3, -18, k, fontsize=8)
    ax[1].set_ylim(-60, -10)
    ax[1].set_ylabel("RMS dBFS")
    ax[1].set_xlim(0, CUES["end"])
    ax[0].set_xlim(0, CUES["end"])
    plt.tight_layout()
    out = os.path.join(HERE, "track_check.png")
    plt.savefig(out, dpi=80)
    print("check:", out)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    render(ap.parse_args().check)

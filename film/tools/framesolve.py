# The camera's frame for one landing, from the page's DOM boxes (CSS pixels of the 1280 x 720 window): the tightest
# 16:9 frame that holds the whole target, centred, with even padding (9% of the frame where the neighbours allow it,
# never under 5%); that no word, number or control crosses (each is wholly in, clear of the edge by 2% of the frame's
# width, or wholly out); that shows none of the excluded boxes (figures that differ from what the order did; the app's
# header bar on a ticket shot); 2x or more; and that stays inside the window, except
# below the page's foot where `over_bottom` allows (filled with the page's own paper).
# Used by the capture (film/capture/product5.py: it must know the frame to render that region at full resolution),
# the film's timeline (film/tools/timeline5.py) and the landing check (film/tools/check5.py).
import numpy as np

VW, VH = 1280, 720
HEADER = 65  # the sticky header's foot (64 px + its 1 px rule)
GAP = 0.02  # (what is in the frame keeps clear of its edge by 2% of the frame's width: nothing sits against it)
TOL = 0.25


def clip(a):
    """the part of a box inside the window (what runs past the window's own edge is the page's cut, not the camera's)"""
    x0, y0 = max(0.0, a[0]), max(0.0, a[1])
    return [x0, y0, max(0.0, min(VW, a[0] + a[2]) - x0), max(0.0, min(VH, a[1] + a[3]) - y0)]


def inside(a, L, T, W, H, tol=TOL, gap=0.0):
    """wholly inside the frame, `gap` pixels or more from its edge"""
    a = clip(a)
    return a[0] >= L + gap - tol and a[1] >= T + gap - tol and a[0] + a[2] <= L + W - gap + tol and a[1] + a[3] <= T + H - gap + tol


def outside(a, L, T, W, H, tol=TOL):
    a = clip(a)
    return a[2] <= 0 or a[3] <= 0 or a[0] + a[2] <= L + tol or a[0] >= L + W - tol or a[1] + a[3] <= T + tol or a[1] >= T + H - tol


def usable(atoms, scrolled):
    """the boxes that count: text and controls that are on screen (a chart's or an image's drawing may run off the
    edge; its own labels are text and count); a line half under the sticky header is a cut row: returned apart"""
    keep, straddle = [], []
    for a in atoms:
        if a[4] in ("svg", "canvas", "img") or (len(a) > 5 and a[5] == 0):
            continue
        if scrolled and a[1] < HEADER - 0.5 and a[1] + a[3] > HEADER + 0.5:
            straddle.append(a[:4])
            continue
        keep.append(a)
    return keep, straddle


def boxes(xs):
    """boxes as four arrays (left, top, right, bottom), each clipped to the window; empty ones dropped"""
    b = np.array([clip(a) for a in xs] or [[0.0, 0.0, 0.0, 0.0]], dtype=float)
    b = b[(b[:, 2] > 0) & (b[:, 3] > 0)]
    return b[:, 0], b[:, 1], b[:, 0] + b[:, 2], b[:, 1] + b[:, 3]


def solve(tgt, atoms, excl=(), over_bottom=0.0, zmax=2.6, zmin=2.0, no_header=False, scrolled=False, gap=GAP):
    """(L, T, W) of the frame in CSS pixels, its padding [x, y] as fractions, and whether it fell back to the window.
    At each width, every candidate position is tested against every box at once: a box is fine wholly inside (with the
    clearance) or wholly outside; an excluded box only wholly outside"""
    keep, straddle = usable(atoms, scrolled)
    excl = list(excl) + straddle + ([[0, 0, VW, HEADER]] if no_header else [])
    ax0, ay0, ax1, ay1 = boxes(keep)
    ex0, ey0, ex1, ey1 = boxes(excl)
    for pad in (0.09, 0.08, 0.07, 0.06, 0.05):
        W = max(tgt[2] / (1 - 2 * pad), tgt[3] / (1 - 2 * pad) * 16 / 9, VW / zmax)
        while W <= VW / zmin + 0.01:
            H, g = W * 9 / 16, gap * W
            cl, ct = tgt[0] + tgt[2] / 2 - W / 2, tgt[1] + tgt[3] / 2 - H / 2
            sx, sy = max(0.0, (W * (1 - 2 * pad) - tgt[2]) / 2), max(0.0, (H * (1 - 2 * pad) - tgt[3]) / 2)
            dx = np.unique(np.concatenate([np.arange(-int(sx), int(sx) + 1, 2), [0]])).astype(float)
            dy = np.unique(np.concatenate([np.arange(-int(sy), int(sy) + 1, 2), [0]])).astype(float)
            Ls, Ts = cl + dx, ct + dy
            okL = (Ls >= -TOL) & (Ls + W <= VW + TOL)
            okT = (Ts >= -TOL) & (Ts + H <= VH + over_bottom + TOL)
            dx, Ls, dy, Ts = dx[okL], Ls[okL], dy[okT], Ts[okT]
            if len(Ls) and len(Ts):
                L_, T_ = Ls[:, None], Ts[:, None]
                inx = (ax0 >= L_ + g - TOL) & (ax1 <= L_ + W - g + TOL)
                outx = (ax1 <= L_ + TOL) | (ax0 >= L_ + W - TOL)
                iny = (ay0 >= T_ + g - TOL) & (ay1 <= T_ + H - g + TOL)
                outy = (ay1 <= T_ + TOL) | (ay0 >= T_ + H - TOL)
                bad = (~outx[:, None, :] & ~outy[None, :, :] & ~(inx[:, None, :] & iny[None, :, :])).any(axis=2)
                eoutx = (ex1 <= L_ + TOL) | (ex0 >= L_ + W - TOL)
                eouty = (ey1 <= T_ + TOL) | (ey0 >= T_ + H - TOL)
                ebad = (~eoutx[:, None, :] & ~eouty[None, :, :]).any(axis=2)
                ok = ~bad & ~ebad
                if ok.any():
                    dist = np.abs(dx)[:, None] + np.abs(dy)[None, :]
                    i, j = np.unravel_index(np.argmin(np.where(ok, dist, np.inf)), ok.shape)
                    L, T = max(0.0, float(Ls[i])), max(0.0, float(Ts[j]))
                    return {"frame": [round(L, 2), round(T, 2), round(W, 2)], "pad": [round(min(tgt[0] - L, L + W - tgt[0] - tgt[2]) / W, 4), round(min(tgt[1] - T, T + H - tgt[1] - tgt[3]) / H, 4)], "full": False}
            W += 2
    return {"frame": [0.0, 0.0, float(VW)], "pad": [round(min(tgt[0], VW - tgt[0] - tgt[2]) / VW, 4), round(min(tgt[1], VH - tgt[1] - tgt[3]) / VH, 4)], "full": True}

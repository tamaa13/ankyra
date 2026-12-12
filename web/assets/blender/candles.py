"""
The hero: the evening of 10 Oct 2025 as a row of machined candles.

The object is the REAL SOL/USD tape (Coinbase 1-minute candles, the bots' fixture) grouped into 10- or 15-minute
candles, 20:00-22:00 UTC. Nothing is moved for effect:
  body      a square bar from open to close: brushed aluminium when the candle closed up, graphite when it closed down
  wicks     polished steel pins from the body to the candle's high and low
  pin       each candle is carried by a dark graduated pin (a groove every dollar, deeper every five)
  blade     smoked glass at the price where the bare 10x long is liquidated (levels.json: 193.55); the row passes
            through a slot in it
  base      a ground steel block whose top is the price where the PROTECTED long would be liquidated (162.40)
The night's low (176.85) is the tip of one polished pin. It ends above the steel with the dark pin showing between:
that clearance is the room the protection bought, and it is drawn to scale like everything else.

Levels come from levels.json (written by web/scripts/hero-levels.ts from the same evidence the landing quotes), so
the picture and the page cannot disagree.

Monochrome. Studio softboxes only: no emissive material, no bloom, no glare, no compositing. Self-contained: needs
only Blender (5.x), this folder and the bots' fixture (bots/fixtures).

  blender -b --factory-startup -P candles.py -- --shot film                       the scroll film, 151 frames, 1600x1000
  blender -b --factory-startup -P candles.py -- --shot film --portrait            the same film framed for a phone, 720x1080
  blender -b --factory-startup -P candles.py -- --shot board                      the six storyboard frames
  blender -b --factory-startup -P candles.py -- --shot final --draft              quick look (low samples, half size)
  (film frames are skipped if they exist: add --overwrite, or --start / --end for a range)
"""
import argparse
import json
import math
import os
import sys

import bmesh
import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
FIXTURE = os.path.normpath(os.path.join(HERE, "..", "..", "..", "bots", "fixtures", "replay-2025-10-10.coinbase.json"))
LEVELS = json.load(open(os.path.join(HERE, "levels.json")))
T0, T1 = 1760126400, 1760133600          # 20:00 -> 22:00 UTC

# linear RGB, all neutral
ALU = (0.62, 0.625, 0.635)
GRAPHITE = (0.085, 0.086, 0.090)
STEEL = (0.56, 0.565, 0.575)
PIN = (0.050, 0.051, 0.054)
COOL = (0.97, 0.985, 1.0)

# the scene is built ten times life size (a 44 cm object is 4.4 units) so light sizes and distances stay round numbers


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--shot", default="final")
    ap.add_argument("--minutes", type=int, default=15, help="candle length")
    ap.add_argument("--support", default="stand", choices=["hang", "stand"], help="candles stand on pins (the film's), or hang from twin rails")
    ap.add_argument("--portrait", action="store_true", help="the mobile framing (720x1080 unless --res is given)")
    ap.add_argument("--frames", type=int, default=151, help="film length; progress = frame / (frames - 1)")
    ap.add_argument("--start", type=int, default=0)
    ap.add_argument("--end", type=int, default=-1)
    ap.add_argument("--overwrite", action="store_true")
    ap.add_argument("--progress", type=float, default=None, help="override the camera progress of the shot (0 front .. 1 tilt)")
    ap.add_argument("--res", default="")
    ap.add_argument("--samples", type=int, default=320)
    ap.add_argument("--draft", action="store_true")
    ap.add_argument("--exposure", type=float, default=0.0)
    ap.add_argument("--fill", type=float, default=0.0, help="share of the frame width the whole object takes in the last frame (0 = 0.62 landscape, 0.90 portrait)")
    ap.add_argument("--out", default=os.path.join(HERE, ".render", "candles"))
    ap.add_argument("--tag", default="")
    ap.add_argument("--cpu", action="store_true")
    return ap.parse_args(argv)


# ----------------------------------------------------------------------------- data
def load(minutes):
    d = json.load(open(FIXTURE))
    col = {k: i for i, k in enumerate(d["columns"])}
    rows = [r for r in d["assets"]["SOL"]["candles"] if T0 <= r[col["t"]] < T1]
    out, step, t = [], minutes * 60, T0
    while t < T1:
        rs = [r for r in rows if t <= r[col["t"]] < t + step]
        out.append(dict(t=t, o=rs[0][col["open"]], h=max(r[col["high"]] for r in rs), l=min(r[col["low"]] for r in rs), c=rs[-1][col["close"]]))
        t += step
    return out


# ----------------------------------------------------------------------------- mesh helpers
def link(ob):
    bpy.context.scene.collection.objects.link(ob)
    return ob


def mesh_obj(name, bm, mat=None):
    me = bpy.data.meshes.new(name)
    bm.normal_update()
    bm.to_mesh(me)
    bm.free()
    ob = link(bpy.data.objects.new(name, me))
    if mat is not None:
        me.materials.append(mat)
    return ob


def finish(ob, bevel=0.0, segs=3, deg=30.0):
    """Smooth shading with hard edges kept, and every hard edge bevelled with hardened normals."""
    me = ob.data
    for p in me.polygons:
        p.use_smooth = True
    me.set_sharp_from_angle(angle=math.radians(deg))
    if bevel:
        m = ob.modifiers.new("bevel", "BEVEL")
        m.width, m.segments = bevel, segs
        m.limit_method, m.angle_limit = "ANGLE", math.radians(deg)
        m.use_clamp_overlap = True
        m.harden_normals = True
        m.miter_outer = "MITER_ARC"
    return ob


def box(name, lo, hi, mat, bevel=0.0, segs=3):
    bm = bmesh.new()
    c = [(lo[i] + hi[i]) / 2 for i in range(3)]
    s = [hi[i] - lo[i] for i in range(3)]
    bmesh.ops.create_cube(bm, size=1.0, matrix=Matrix.Translation(c) @ Matrix.Diagonal((s[0], s[1], s[2], 1.0)))
    return finish(mesh_obj(name, bm, mat), bevel, segs)


def boxes(name, items):
    """Many boxes in one mesh (lo, hi pairs): one cutter for a whole engraved scale."""
    bm = bmesh.new()
    for lo, hi in items:
        c = [(lo[i] + hi[i]) / 2 for i in range(3)]
        sz = [hi[i] - lo[i] for i in range(3)]
        bmesh.ops.create_cube(bm, size=1.0, matrix=Matrix.Translation(c) @ Matrix.Diagonal((sz[0], sz[1], sz[2], 1.0)))
    return mesh_obj(name, bm)


def rounded(w, h, r, n=10, cx=0.0, cy=0.0):
    pts = []
    for ox, oy, a0 in ((w / 2 - r, h / 2 - r, 0), (-w / 2 + r, h / 2 - r, 90), (-w / 2 + r, -h / 2 + r, 180), (w / 2 - r, -h / 2 + r, 270)):
        for i in range(n + 1):
            a = math.radians(a0 + 90 * i / n)
            pts.append((cx + ox + r * math.cos(a), cy + oy + r * math.sin(a)))
    return pts


def prism(name, pts, z0, z1, mat=None):
    """A closed prism over a counter-clockwise outline."""
    bm = bmesh.new()
    bot = [bm.verts.new((x, y, z0)) for x, y in pts]
    top = [bm.verts.new((x, y, z1)) for x, y in pts]
    bm.faces.new(bot[::-1])
    bm.faces.new(top)
    n = len(pts)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((bot[i], bot[j], top[j], top[i]))
    return mesh_obj(name, bm, mat)


def lathe(name, prof, x, y, mat, segs=48, deg=35.0):
    """Turned part: a profile of (radius, z) from bottom to top, revolved about the vertical through (x, y)."""
    bm = bmesh.new()
    rings = [[bm.verts.new((x + r * math.cos(2 * math.pi * i / segs), y + r * math.sin(2 * math.pi * i / segs), z)) for i in range(segs)] for r, z in prof]
    for a, b in zip(rings, rings[1:]):
        for i in range(segs):
            j = (i + 1) % segs
            bm.faces.new((a[i], a[j], b[j], b[i]))
    bm.faces.new(rings[0][::-1])
    bm.faces.new(rings[-1])
    return finish(mesh_obj(name, bm, mat), deg=deg)


def cut(ob, cutters):
    """Boolean difference, applied. Cutters are removed."""
    for c in cutters:
        m = ob.modifiers.new("cut", "BOOLEAN")
        m.operation, m.object, m.solver = "DIFFERENCE", c, "EXACT"
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    old = ob.data
    ob.modifiers.clear()
    ob.data = me
    bpy.data.meshes.remove(old)
    for c in cutters:
        cm = c.data
        bpy.data.objects.remove(c, do_unlink=True)
        bpy.data.meshes.remove(cm)
    return ob


# ----------------------------------------------------------------------------- materials
def new_mat(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    return m, nt, nt.nodes.new("ShaderNodeOutputMaterial")


def principled(nt, base, metal=0.0, rough=0.5, aniso=0.0, trans=0.0, ior=1.5):
    b = nt.nodes.new("ShaderNodeBsdfPrincipled")
    b.inputs["Base Color"].default_value = (*base, 1.0)
    b.inputs["Metallic"].default_value = metal
    b.inputs["Roughness"].default_value = rough
    b.inputs["IOR"].default_value = ior
    b.inputs["Anisotropic"].default_value = aniso
    b.inputs["Transmission Weight"].default_value = trans
    return b


def mat_metal(name, base, rough):
    m, nt, out = new_mat(name)
    nt.links.new(principled(nt, base, 1.0, rough).outputs[0], out.inputs["Surface"])
    return m


def mat_brushed(name, base, rough, axis, aniso=0.65, streak=900.0, rvar=0.05, bump=0.006):
    """Brushed metal: anisotropic highlights along `axis` (0 X, 1 Y, 2 Z), with fine streaks in roughness and relief."""
    m, nt, out = new_mat(name)
    L = nt.links.new
    b = principled(nt, base, 1.0, rough, aniso)
    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    sc = [streak] * 3
    sc[axis] = 1.2
    mp.inputs["Scale"].default_value = sc
    nz = nt.nodes.new("ShaderNodeTexNoise")
    nz.inputs["Scale"].default_value = 1.0
    nz.inputs["Detail"].default_value = 8.0
    nz.inputs["Roughness"].default_value = 0.55
    L(tc.outputs["Object"], mp.inputs["Vector"])
    L(mp.outputs["Vector"], nz.inputs["Vector"])
    tv = [0.03, 0.05, 0.04]                  # never exactly parallel to a face normal
    tv[axis] = 1.0
    cx = nt.nodes.new("ShaderNodeCombineXYZ")
    for k, v in zip("XYZ", tv):
        cx.inputs[k].default_value = v
    L(cx.outputs[0], b.inputs["Tangent"])
    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.inputs["From Min"].default_value, mr.inputs["From Max"].default_value = 0.3, 0.7
    mr.inputs["To Min"].default_value, mr.inputs["To Max"].default_value = max(0.02, rough - rvar), rough + rvar
    L(nz.outputs["Fac"], mr.inputs["Value"])
    L(mr.outputs["Result"], b.inputs["Roughness"])
    bp = nt.nodes.new("ShaderNodeBump")
    bp.inputs["Strength"].default_value = bump
    bp.inputs["Distance"].default_value = 0.001
    L(nz.outputs["Fac"], bp.inputs["Height"])
    L(bp.outputs["Normal"], b.inputs["Normal"])
    L(b.outputs[0], out.inputs["Surface"])
    return m


def mat_smoke(name):
    m, nt, out = new_mat(name)
    nt.links.new(principled(nt, (0.115, 0.118, 0.125), 0.0, 0.025, trans=1.0, ior=1.48).outputs[0], out.inputs["Surface"])
    return m


def mat_frost(name):
    """The blade's cut edge: ground glass, lighter than the smoked body and not see-through."""
    m, nt, out = new_mat(name)
    nt.links.new(principled(nt, (0.30, 0.31, 0.33), 0.0, 0.42, trans=0.85, ior=1.48).outputs[0], out.inputs["Surface"])
    return m


def mat_plain(name, base, rough):
    m, nt, out = new_mat(name)
    nt.links.new(principled(nt, base, 0.0, rough).outputs[0], out.inputs["Surface"])
    return m


def materials():
    return {
        "up": mat_brushed("aluminium", ALU, 0.35, 2),
        "up_x": mat_brushed("aluminium_plate", ALU, 0.38, 2, streak=700.0),
        "down": mat_brushed("graphite", GRAPHITE, 0.46, 2),
        "base": mat_brushed("steel_ground", STEEL, 0.16, 0, aniso=0.45, streak=2200.0, rvar=0.025, bump=0.0025),
        "wick": mat_metal("steel_polished", (0.66, 0.665, 0.675), 0.12),
        "pin": mat_metal("pin_dark", PIN, 0.34),
        "saddle": mat_brushed("steel_satin", STEEL, 0.30, 1, aniso=0.4, streak=1600.0, rvar=0.03, bump=0.003),
        "black": mat_metal("black_oxide", (0.020, 0.020, 0.022), 0.30),
        "glass": mat_smoke("smoked_glass"),
        "ground_glass": mat_frost("ground_glass_edge"),
    }


# ----------------------------------------------------------------------------- the object
class Layout:
    def __init__(self, cs, support="hang"):
        n = len(cs)
        self.support = support
        self.cs = cs
        self.n = n
        self.pitch = 3.6 / n                      # the row is the same length whatever the candle count
        self.w = self.pitch * 0.70                # body width and depth
        self.k = 0.042                            # scene units per dollar
        self.r_wick = self.w * 0.15
        self.r_pin = self.w * 0.105
        self.x = [(i - (n - 1) / 2) * self.pitch for i in range(n)]
        self.z_liq = self.Z(LEVELS["bare"])
        self.x_post = self.x[-1] + self.pitch * 0.5 + 0.26
        self.post = 0.055                         # half the post's section
        self.depth = 0.82                         # base depth
        self.base_h = 0.26
        self.slot = self.w + 0.07                 # the gap the row passes through, in the blade and between the rails
        self.glass_t = 0.034
        self.r_rail = 0.034
        self.y_rail = self.slot / 2 + self.r_rail + 0.012
        self.z_rail = self.Z(max(c["h"] for c in cs)) + 0.17 + self.r_rail    # the rails' axis, clear of the highest wick
        self.low = min(range(n), key=lambda i: cs[i]["l"])

    def Z(self, p):
        return (p - LEVELS["covered"]) * self.k   # the base's top is the protected liquidation level


def rod_x(name, x0, x1, y, z, r, mat, bevel=0.006):
    """A round bar along X."""
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=48, radius1=r, radius2=r, depth=x1 - x0, matrix=Matrix.Translation(((x0 + x1) / 2, y, z)) @ Matrix.Rotation(math.pi / 2, 4, "Y"))
    return finish(mesh_obj(name, bm, mat), bevel, 2, deg=40.0)


def screw(name, x, y, z, r, mat):
    """A small cap screw head standing on z."""
    return lathe(name, [(r, z), (r, z + r * 0.62), (r * 0.72, z + r * 0.82), (r * 0.42, z + r * 0.82), (r * 0.42, z + r * 0.40), (0.0, z + r * 0.40)], x, y, mat, segs=24)


def build_static(L, M):
    """Everything that never moves: base, end plates (or posts), blade, and the rails the candles hang from (or the
    pins they stand on)."""
    objs = []
    hang = L.support == "hang"
    half = L.x_post + (0.20 if hang else 0.26)
    base = prism("base", rounded(2 * half, L.depth, 0.05), -L.base_h, 0.0, M["base"])
    # engraved along the front of the base's top: the time rule. A tick a minute, longer every five, longest where a
    # candle begins.
    yf = -L.depth / 2
    step = (T1 - T0) // 60 // L.n                 # minutes per candle
    ticks = []
    for m in range(0, (T1 - T0) // 60 + 1):
        x = L.x[0] - L.pitch / 2 + m * L.pitch / step
        ln, w = (0.105, 0.0075) if m % step == 0 else (0.062, 0.005) if m % 5 == 0 else (0.034, 0.0036)
        ticks.append(((x - w / 2, yf + 0.045, -0.0055), (x + w / 2, yf + 0.045 + ln, 0.02)))
    cut(base, [boxes("ticks", ticks)])
    objs.append(finish(base, 0.018))
    # a shadow gap under the base: it stands on a recessed foot
    objs.append(finish(prism("foot", rounded(2 * half - 0.10, L.depth - 0.10, 0.03), -L.base_h - 0.03, -L.base_h, M["black"]), 0.004))

    for i, c in enumerate([] if hang else L.cs):
        x, r = L.x[i], L.r_pin
        top = L.Z(c["l"]) + 0.03                  # the pin ends inside the candle's lower wick
        objs.append(lathe(f"pin{i}", graduated(L, r, 0.0, top), x, 0.0, M["pin"]))
        rc = r * 2.1                              # where the pin enters the base: a turned collar
        objs.append(lathe(f"collar{i}", [(rc, 0.0), (rc, 0.012), (rc - 0.008, 0.020), (r * 1.25, 0.020), (r * 1.25, 0.0)], x, 0.0, M["wick"]))
    # the datum of the night's low, engraved on the base right under it: two fine rings and a centre
    xi = L.x[L.low]
    if hang:
        objs.append(lathe("datum_c", [(0.011, -0.001), (0.011, 0.0012), (0.0, 0.0012)], xi, 0.0, M["black"], segs=32))
    for k, rr in enumerate((L.r_wick * 2.2, L.r_wick * 3.0)):
        objs.append(lathe(f"datum{k}", [(rr, -0.001), (rr, 0.0012), (rr - 0.006, 0.0012), (rr - 0.006, -0.001)], xi, 0.0, M["black"], segs=96))

    zl, t = L.z_liq, L.glass_t
    b_half = L.slot / 2 + 0.19                    # half the blade's depth

    if hang:
        # two end plates carry everything: the blade sits in a seat milled in their inner faces, the rails pass through
        th, yc = 0.042, 0.33                      # half thickness, half depth
        z_top = L.z_rail + 0.105
        g_half = L.x_post - th + 0.016
        for s in (-1, 1):
            xp = s * L.x_post
            plate = box(f"plate{s}", (xp - th, -yc, 0.0), (xp + th, yc, z_top), M["up_x"])
            inner = xp - s * th
            cuts = [box(f"seat{s}", (min(inner, inner + s * 0.02) - 0.001, -b_half - 0.004, zl - t / 2 - 0.002), (max(inner, inner + s * 0.02) + 0.001, b_half + 0.004, zl + t / 2 + 0.002), None)]
            if s < 0:
                # the left plate's front edge is the price rule: a groove every dollar, longer every five
                g, p = [], math.ceil(LEVELS["covered"] + 1.2)
                while L.Z(p) < z_top - 0.05:
                    z = L.Z(p)
                    ln, w = (2 * th + 0.02, 0.0075) if p % 5 == 0 else (th + 0.004, 0.0042)
                    g.append(((xp + th - ln, -yc - 0.01, z - w / 2), (xp + th + 0.01, -yc + 0.0055, z + w / 2)))
                    p += 1
                cuts.append(boxes("rule", g))
            cut(plate, cuts)
            objs.append(finish(plate, 0.012))
            for sy in (-1, 1):
                # a retaining collar where each rail leaves the plate
                x0, x1 = sorted((xp + s * th, xp + s * (th + 0.022)))
                objs.append(rod_x(f"collar{s}{sy}", x0, x1, sy * L.y_rail, L.z_rail, L.r_rail * 1.5, M["black"], 0.005))
        xr = L.x_post + th + 0.045
        for sy in (-1, 1):
            objs.append(rod_x(f"rail{sy}", -xr, xr, sy * L.y_rail, L.z_rail, L.r_rail, M["wick"]))
    else:
        # two posts, each with a bracket that clamps the blade's end
        ps = L.post
        g_half = L.x_post - ps - 0.012
        z_top = zl + t / 2 + 0.024
        for s in (-1, 1):
            xp = s * L.x_post
            objs.append(box(f"post{s}", (xp - ps, -ps, 0.0), (xp + ps, ps, z_top), M["base"], 0.008))
            objs.append(box(f"flange{s}", (xp - 0.135, -0.135, 0.0), (xp + 0.135, 0.135, 0.022), M["base"], 0.006))
            for ax in (-1, 1):
                for ay in (-1, 1):
                    objs.append(screw(f"fs{s}{ax}{ay}", xp + ax * 0.098, ay * 0.098, 0.022, 0.017, M["black"]))
            inner = s * (L.x_post - ps)
            x0, x1 = sorted((inner - s * 0.17, inner))
            # (a hair of air between the blade and what clamps it: coincident faces under glass flicker)
            objs.append(box(f"shelf{s}", (x0, -0.13, zl - t / 2 - 0.034), (x1, 0.13, zl - t / 2 - 0.0008), M["black"], 0.006))
            objs.append(box(f"clamp{s}", (x0, -0.13, zl + t / 2 + 0.0008), (x1, 0.13, zl + t / 2 + 0.024), M["black"], 0.006))
            for sy in (-1, 1):
                objs.append(screw(f"cs{s}{sy}", (x0 + x1) / 2, sy * 0.075, zl + t / 2 + 0.024, 0.02, M["wick"]))

    # the blade: smoked glass at the bare liquidation price, slotted so the row passes through it
    blade = prism("blade", rounded(2 * g_half, 2 * b_half, 0.012 if hang else 0.03), zl - t / 2, zl + t / 2, M["glass"])
    cut(blade, [prism("slot", rounded(2 * (L.x[-1] + L.w / 2 + 0.06), L.slot, L.slot * 0.2), zl - 0.1, zl + 0.1)])
    # its cut edges are ground, as on real glass: fine pale lines around the plate and around the slot
    blade.data.materials.append(M["ground_glass"])
    edge = len(blade.data.materials) - 1
    for f in blade.data.polygons:
        if abs(f.normal.z) < 0.5:
            f.material_index = edge
    objs.append(finish(blade, 0.004, 2))
    return objs


def graduated(L, r, z0, z1):
    """Profile of a pin that is also a rule: a groove every dollar, deeper and wider every five."""
    prof = [(r, z0)]
    p = math.ceil(LEVELS["covered"] + z0 / L.k + 0.4)
    while L.Z(p) < z1 - 0.04:
        z = L.Z(p)
        d, w = (0.16 * r, 0.010) if p % 5 == 0 else (0.055 * r, 0.004)
        prof += [(r, z - w / 2), (r - d, z), (r, z + w / 2)]
        p += 1
    prof.append((r, z1))
    return prof


def build_candle(L, M, i):
    """One candle as a rigid group (its objects move together): body, two wick pins and, when it hangs, the rod and
    the saddle that rests across the rails."""
    c = L.cs[i]
    x, w = L.x[i], L.w / 2
    b0, b1 = sorted((L.Z(c["o"]), L.Z(c["c"])))
    if b1 - b0 < 0.044:                           # a candle that closed where it opened is still a plate you can see
        mid = (b0 + b1) / 2
        b0, b1 = mid - 0.022, mid + 0.022
    objs = [box(f"body{i}", (x - w, -w, b0), (x + w, w, b1), M["up"] if c["c"] >= c["o"] else M["down"], min(0.016, (b1 - b0) * 0.3))]
    r, ch = L.r_wick, 0.009
    zl, zh = L.Z(c["l"]), L.Z(c["h"])
    if b0 - zl > 0.012:
        objs.append(lathe(f"wick_lo{i}", [(r - ch, zl), (r, zl + ch), (r, b0 + 0.004)], x, 0.0, M["wick"]))
    if zh - b1 > 0.012:
        objs.append(lathe(f"wick_hi{i}", [(r, b1 - 0.004), (r, zh - ch), (r - ch, zh)], x, 0.0, M["wick"]))
    # a turned boss where a pin leaves the body
    if b0 - zl > 0.012:
        objs.append(lathe(f"boss_lo{i}", [(0.0, b0 - 0.010), (r * 1.12, b0 - 0.010), (r * 1.22, b0 - 0.004), (r * 1.22, b0)], x, 0.0, M["pin"], segs=32))
    if zh - b1 > 0.012 or L.support == "hang":
        objs.append(lathe(f"boss_hi{i}", [(r * 1.22, b1), (r * 1.22, b1 + 0.004), (r * 1.12, b1 + 0.010), (0.0, b1 + 0.010)], x, 0.0, M["pin"], segs=32))
    if L.support == "hang":
        top = max(zh, b1)
        objs.append(lathe(f"rod{i}", [(L.r_pin, top - 0.02), (L.r_pin, L.z_rail)], x, 0.0, M["pin"], segs=32))
        yo = L.y_rail + L.r_rail + 0.028
        z0, z1 = L.z_rail - 0.006, L.z_rail + L.r_rail + 0.040
        objs.append(box(f"saddle{i}", (x - 0.058, -yo, z0), (x + 0.058, yo, z1), M["saddle"], 0.010))
        for sy in (-1, 1):
            objs.append(screw(f"ss{i}{sy}", x, sy * L.y_rail, z1, 0.016, M["black"]))
    return objs


# ----------------------------------------------------------------------------- studio
def studio(zmin, cz):
    sc = bpy.context.scene
    w = bpy.data.worlds.new("dark")
    w.use_nodes = True
    w.node_tree.nodes["Background"].inputs[0].default_value = (0.014, 0.014, 0.016, 1.0)
    sc.world = w
    t = (0.0, 0.0, cz)

    def soft(name, pos, sx, sy, watts, shadow=True, grad=None):
        """A softbox. grad = (axis 0|1, lo, hi): its face fades from full at `hi` to dark at `lo` along that axis
        (parametric 0..1), the way a graduated diffuser does, so mirrored surfaces show a falloff."""
        ld = bpy.data.lights.new(name, "AREA")
        ld.shape, ld.size, ld.size_y = "RECTANGLE", sx, sy
        ld.energy, ld.color, ld.use_shadow = watts, COOL, shadow
        if grad:
            ld.use_nodes = True
            nt = ld.node_tree
            em = next(n for n in nt.nodes if n.bl_idname == "ShaderNodeEmission")
            geo = nt.nodes.new("ShaderNodeNewGeometry")
            sep = nt.nodes.new("ShaderNodeSeparateXYZ")
            mr = nt.nodes.new("ShaderNodeMapRange")
            mr.interpolation_type = "SMOOTHERSTEP"
            mr.inputs["From Min"].default_value, mr.inputs["From Max"].default_value = grad[1], grad[2]
            mr.inputs["To Min"].default_value, mr.inputs["To Max"].default_value = 0.02, 1.0
            nt.links.new(geo.outputs["Parametric"], sep.inputs[0])
            nt.links.new(sep.outputs["XYZ"[grad[0]]], mr.inputs["Value"])
            nt.links.new(mr.outputs["Result"], em.inputs["Strength"])
        ob = link(bpy.data.objects.new(name, ld))
        ob.location = pos
        ob.rotation_euler = (Vector(t) - Vector(pos)).to_track_quat("-Z", "Y").to_euler()
        ob.visible_camera = False
        return ob

    soft("top", (-1.2, 0.8, cz + 8.5), 10.0, 8.0, 640.0, grad=(0, 0.95, 0.15))
    soft("key", (-8.0, -6.5, cz + 4.5), 7.0, 7.0, 860.0, grad=(1, 0.0, 0.7))
    soft("back", (3.5, 10.0, cz + 6.5), 11.0, 6.0, 430.0, shadow=False, grad=(0, 0.05, 0.85))
    soft("front", (4.0, -11.0, cz + 0.6), 8.0, 5.0, 230.0, shadow=False)
    # low behind the object: what the blade and the base's top mirror when the camera is near eye level
    soft("horizon", (1.0, 13.0, cz + 1.2), 16.0, 4.5, 260.0, shadow=False, grad=(1, 0.0, 0.9))
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0, matrix=Matrix.Translation((0, 0, zmin - 0.01)) @ Matrix.Diagonal((80.0, 80.0, 0.02, 1.0)))
    g = mesh_obj("ground", bm, mat_plain("ground", (0.5, 0.5, 0.5), 0.9))
    g.is_shadow_catcher = True


# The camera along the scroll: (progress, elevation, yaw, target x, target z, width of the frame at the target).
# It opens close on the calm candles and pulls back and up as the crash arrives; the last key frames the whole object
# (its target and distance are fitted to the finished object's bounding box).
CAM = [
    (0.00, 8.0, -9.0, -0.95, 1.80, 3.3),         # calm: close on the first candles
    (0.12, 8.0, -9.0, -0.95, 1.80, 3.3),         # (held while they arrive)
    (0.20, 10.0, -11.0, -0.55, 1.95, 3.6),       # the first crash candle comes down
    (0.36, 12.0, -14.0, -0.32, 1.52, 3.0),       # 20:59: its wick reaches the glass (close)
    (0.56, 20.0, -18.0, -0.10, 1.32, 5.0),       # the fall goes through the glass
    (0.74, 27.0, -22.0, 0.02, 1.10, 6.3),        # the low stops above the steel
    (1.00, 35.0, -27.0, None, None, None),       # the whole object
]
# the same beats framed for a phone held upright: narrower, taller, so the base and the gap are in frame early
CAM_PORTRAIT = [
    (0.00, 8.0, -9.0, -0.98, 1.50, 2.35),
    (0.12, 8.0, -9.0, -0.98, 1.50, 2.35),
    (0.20, 10.0, -11.0, -0.66, 1.55, 2.35),
    (0.36, 12.0, -14.0, -0.34, 1.36, 2.05),
    (0.56, 20.0, -18.0, 0.30, 1.16, 3.0),         # centred on the fall, not on the row: the ends are out of frame
    (0.74, 27.0, -22.0, 0.38, 1.02, 3.5),
    (1.00, 35.0, -27.0, None, None, None),
]
TAN_HALF = 18.0 / 110.0                          # 110 mm lens on a 36 mm sensor


def smoother(x):
    x = min(1.0, max(0.0, x))
    return x * x * x * (x * (x * 6 - 15) + 10)


def make_camera(res):
    cd = bpy.data.cameras.new("cam")
    cd.lens, cd.sensor_width, cd.clip_start, cd.clip_end = 110.0, 36.0, 0.05, 600.0   # (the opening is a macro: nothing near may be clipped)
    cam = link(bpy.data.objects.new("cam", cd))
    bpy.context.scene.camera = cam
    return cam


def direction(el, yaw):
    el, yaw = math.radians(el), math.radians(yaw)
    return Vector((math.sin(yaw) * math.cos(el), -math.cos(yaw) * math.cos(el), math.sin(el)))


def fit(cam, pts, res, fill, el, yaw):
    """Target, distance and lens shift that put the whole finished object in frame at `fill` of its width."""
    sc = bpy.context.scene
    lo = Vector([min(p[i] for p in pts) for i in range(3)])
    hi = Vector([max(p[i] for p in pts) for i in range(3)])
    c = (lo + hi) / 2
    d = direction(el, yaw)

    def place(dist):
        cam.location = c + d * dist
        cam.rotation_euler = (c - cam.location).to_track_quat("-Z", "Y").to_euler()
        cam.data.shift_x = cam.data.shift_y = 0.0
        bpy.context.view_layer.update()
        v = [world_to_camera_view(sc, cam, p) for p in pts]
        xs, ys = [p.x for p in v], [p.y for p in v]
        return max(xs) - min(xs), max(ys) - min(ys), (max(xs) + min(xs)) / 2, (max(ys) + min(ys)) / 2

    a, b = 2.0, 600.0
    for _ in range(44):
        m = (a + b) / 2
        w, h, _, _ = place(m)
        if w > fill or h > (0.70 if res[0] >= res[1] else 0.80):
            a = m
        else:
            b = m
    _, _, mx, my = place(b)
    big = max(res)                                # lens shift is in units of the longer side
    return c, b, (mx - 0.5) * res[0] / big, (my - 0.5) * res[1] / big


_keys = {}


def aim(cam, pts, res, fill, progress):
    """Place the camera for a scroll progress 0..1, easing between the keys (it comes to rest on each beat)."""
    portrait = res[0] < res[1]
    if portrait not in _keys:
        keys = []
        across = TAN_HALF * min(1.0, res[0] / res[1])     # half the frame's width per unit of distance
        for s, el, yaw, tx, tz, wf in (CAM_PORTRAIT if portrait else CAM):
            if tx is None:
                c, dist, sx, sy = fit(cam, pts, res, fill, el, yaw)
            else:
                c, dist, sx, sy = Vector((tx, 0.0, tz)), wf / (2 * across), 0.0, 0.0
            keys.append((s, el, yaw, c, dist, sx, sy))
        _keys[portrait] = keys
    keys = _keys[portrait]
    progress = min(1.0, max(0.0, progress))
    k = max(i for i in range(len(keys) - 1) if keys[i][0] <= progress)
    a, b = keys[k], keys[k + 1]
    e = smoother((progress - a[0]) / (b[0] - a[0]))
    mix = lambda x, y: x + (y - x) * e
    el, yaw, dist = mix(a[1], b[1]), mix(a[2], b[2]), mix(a[4], b[4])
    c = a[3].lerp(b[3], e)
    cam.location = c + direction(el, yaw) * dist
    cam.rotation_euler = (c - cam.location).to_track_quat("-Z", "Y").to_euler()
    cam.data.shift_x, cam.data.shift_y = mix(a[5], b[5]), mix(a[6], b[6])
    bpy.context.view_layer.update()


# The opening. The page reaches the film by diving into its own chart of candles, onto one candle:
# the 20:45 one, whose wick dips under the liquidation price. So the film opens on that. The rig stands as it does at
# 20:59 (the first four candles in place); the camera starts straight on and so close that the underside of that
# candle's body and its wick fill the frame, then pulls back to the first cut's 20:59 view (its key at 0.36), and the
# first cut carries on from there. The film the page plays is OPEN frames of this, then the first cut from REST_S on.
OPEN = {False: 36, True: 18}                     # frames of the opening: landscape, portrait
REST_S = 0.36                                    # the first cut's progress the opening ends on
CRASH = 3                                        # the candle the page dives onto


def crash_junction(L):
    """where the crash candle's wick leaves its body: the point the page's dive ends on"""
    c = L.cs[CRASH]
    return Vector((L.x[CRASH], 0.0, min(L.Z(c["o"]), L.Z(c["c"]))))


def macro(L, portrait):
    """The opening's first view: the target and the width of the frame there. The wick is a third of the frame's
    width, so the body is wider than the frame. The body's underside sits just above the middle of a landscape frame
    (48% down) and low in a portrait one (84% down, that frame being one and a half times as tall), with the wick
    running out of the bottom. In both the wick's tip and the glass are out of frame (the glass's front edge is
    nearer the camera, so it looks higher than it is: a drafted frame is how these two numbers were found). The page's
    own candle is drawn to another price scale, and its tip is out of frame there too, so nothing shows the
    difference when one takes over from the other."""
    width = 2 * L.r_wick / 0.33
    h = width * (1.5 if portrait else 0.625)
    j = crash_junction(L)
    return Vector((j.x, 0.0, j.z + (0.34 * h if portrait else -0.02 * h))), width


def aim_open(cam, L, pts, res, fill, u):
    """The camera of the opening, u = 0 (the macro) .. 1 (the first cut's key at REST_S). The distance grows by a
    ratio, as a pull-back should, and the junction drifts evenly across the frame from where it starts to where the
    first cut has it."""
    portrait = res[0] < res[1]
    aim(cam, pts, res, fill, REST_S)             # (builds the keys)
    end = next(k for k in _keys[portrait] if abs(k[0] - REST_S) < 1e-9)
    across = TAN_HALF * min(1.0, res[0] / res[1])
    c0, w0 = macro(L, portrait)
    d0, d1 = w0 / (2 * across), end[4]
    j = crash_junction(L)
    e = smoother(u)
    dist = math.exp(math.log(d0) + (math.log(d1) - math.log(d0)) * e)
    # the target, as an offset from the junction in units of the frame's width: that offset goes evenly from start to end
    o0, o1 = (c0 - j) / (2 * across * d0), (end[3] - j) / (2 * across * d1)
    c = j + (o0 + (o1 - o0) * e) * (2 * across * dist)
    el, yaw = end[1] * e, end[2] * e
    cam.location = c + direction(el, yaw) * dist
    cam.rotation_euler = (c - cam.location).to_track_quat("-Z", "Y").to_euler()
    cam.data.shift_x, cam.data.shift_y = end[5] * e, end[6] * e
    bpy.context.view_layer.update()


def setup_render(args, res):
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    cy = sc.cycles
    cy.device = "CPU"
    if not args.cpu:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.compute_device_type = "METAL"
        try:
            prefs.refresh_devices()
        except Exception:
            prefs.get_devices()
        for dv in prefs.devices:
            dv.use = dv.type == "METAL"
        if any(dv.use for dv in prefs.devices):
            cy.device = "GPU"
    cy.samples = 48 if args.draft else args.samples
    cy.use_adaptive_sampling = True
    cy.adaptive_threshold = 0.03 if args.draft else 0.008
    cy.use_denoising = True
    cy.denoiser = "OPENIMAGEDENOISE"
    cy.denoising_input_passes = "RGB_ALBEDO_NORMAL"
    cy.denoising_prefilter = "ACCURATE"
    cy.max_bounces, cy.diffuse_bounces, cy.glossy_bounces, cy.transmission_bounces, cy.transparent_max_bounces = 14, 3, 8, 14, 24
    cy.caustics_reflective = cy.caustics_refractive = False
    cy.sample_clamp_indirect = 4.0
    cy.film_transparent_glass = False
    r = sc.render
    r.film_transparent = True
    r.resolution_x, r.resolution_y, r.resolution_percentage = res[0], res[1], 50 if args.draft else 100
    r.use_persistent_data = True
    r.image_settings.file_format = "PNG"
    r.image_settings.color_mode = "RGBA"
    r.image_settings.compression = 15
    vs = sc.view_settings
    vs.view_transform = "AgX"
    looks = [e.identifier for e in type(vs).bl_rna.properties["look"].enum_items]
    vs.look = next((l for l in looks if "Medium High" in l), "None")
    vs.exposure = args.exposure
    vs.gamma = 1.0


# ----------------------------------------------------------------------------- the storyboard
def board(n):
    """Six beats of the 15-minute row. Each: camera progress, and for every candle how far above its place it is
    (None = not yet in frame). Candles are lowered between the rails from above, left to right, until their saddle
    lands; a candle in place does not move again."""
    assert n == 8, "the storyboard is written for 15-minute candles"

    def upto(k, moving=None, lift=0.0):
        s = [0.0 if i < k else None for i in range(n)]
        if moving is not None:
            s[moving] = lift
        return s

    return [
        ("1-calm", 0.00, upto(3)),                       # 20:00-20:45, three quiet candles
        ("2-crash-start", 0.20, upto(3, 3, 0.50)),       # the 20:45 candle on its way down
        ("3-wick-reaches-glass", 0.36, upto(4)),         # 20:59: low 193.06, under the bare liquidation price 193.55
        ("4-through-glass", 0.56, upto(5, 5, 0.35)),     # 21:00 is through; the 21:15 candle is passing the glass
        ("5-held", 0.74, upto(6)),                       # the low 176.85 hangs above the steel (162.40)
        ("6-final", 1.00, upto(n)),                      # the rebound, and the whole row
    ]


# ----------------------------------------------------------------------------- the film
# When each candle is lowered onto its pin, in scroll progress (start, in place). The beats sit on the camera keys:
# 0.12 calm complete, 0.20 the first crash candle on its way, 0.36 its wick at the glass, 0.56 the fall through the
# glass, 0.66-0.78 the low held above the steel, 1.00 the whole row.
ARRIVE = [(0.00, 0.06), (0.03, 0.09), (0.06, 0.12), (0.12, 0.36), (0.38, 0.50), (0.46, 0.66), (0.78, 0.88), (0.84, 0.94)]
DROP = 2.2                                       # how far above its place a candle starts: out of frame


def film_state(s, n):
    assert n == len(ARRIVE), "the film is timed for 15-minute candles"
    out = []
    for a, b in ARRIVE:
        if s < a:
            out.append(None)
        elif s >= b:
            out.append(0.0)
        else:
            t = (s - a) / (b - a)
            out.append(DROP * (1.0 - t) ** 3)    # eases into place: fast at first, slow as it lands
    return out


def main():
    args = parse_args()
    res = tuple(int(v) for v in (args.res or ("720x1080" if args.portrait else "1600x1000")).split("x"))
    fill = args.fill or (0.90 if res[0] < res[1] else 0.62)
    os.makedirs(args.out, exist_ok=True)
    for ob in list(bpy.data.objects):
        bpy.data.objects.remove(ob, do_unlink=True)
    setup_render(args, res)
    M = materials()
    L = Layout(load(args.minutes), args.support)
    static = build_static(L, M)
    candles = [build_candle(L, M, i) for i in range(L.n)]
    bpy.context.view_layer.update()
    # frame on the finished object, so the framing never depends on which candles have arrived
    pts = [ob.matrix_world @ Vector(c) for ob in static + [o for g in candles for o in g] for c in ob.bound_box]
    zs = [p.z for p in pts]
    studio(-L.base_h - 0.03, (min(zs) + max(zs)) / 2)
    cam = make_camera(res)

    def shoot(path, progress, state, opening=False):
        for i, group in enumerate(candles):
            for ob in group:
                ob.hide_render = state[i] is None
                ob.location.z = state[i] or 0.0
        if opening:
            aim_open(cam, L, pts, res, fill, progress)
        else:
            aim(cam, pts, res, fill, progress)
        bpy.context.scene.render.filepath = path
        bpy.ops.render.render(write_still=True)
        print("[candles] wrote", path, flush=True)

    if args.shot == "track":
        # No rendering: where the things the page labels sit in every frame, as fractions of the frame (x right, y
        # down), for the desktop and the phone framing. The page draws its numbers there, so no text is in the film.
        low, first = L.low, 3
        zl, b_half = L.z_liq, L.slot / 2 + 0.19
        sc = bpy.context.scene
        doc = {}
        for name, r, n_cut in (("desktop", (1600, 1000), 151), ("mobile", (720, 1080), 76)):
            sc.render.resolution_x, sc.render.resolution_y, sc.render.resolution_percentage = r[0], r[1], 100
            f_ = args.fill or (0.90 if r[0] < r[1] else 0.62)
            n_open = OPEN[r[0] < r[1]]
            rest = round(REST_S * (n_cut - 1))       # the first cut's frame the opening ends on
            n = n_open + n_cut - rest
            keys = ("glass", "glassEnd", "wick", "low", "steel", "base", "wickL", "wickR", "bodyB")
            pts3 = {k: [] for k in keys}
            cj = crash_junction(L)
            for f in range(n):
                if f < n_open:
                    st = film_state(REST_S, L.n)
                    aim_open(cam, L, pts, r, f_, f / n_open)
                else:
                    s_ = (rest + f - n_open) / (n_cut - 1)
                    st = film_state(s_, L.n)
                    aim(cam, pts, r, f_, s_)
                where = {
                    # the blade's front edge: beside the first crash candle (for the close frames) and past the last
                    # candle (for the wide ones), so the figure never sits on a candle
                    "glass": Vector((L.x[first] + 0.55, -b_half, zl)),
                    "glassEnd": Vector((L.x[-1] + 0.30, -b_half, zl)),
                    "wick": None if st[first] is None else Vector((L.x[first], 0.0, L.Z(L.cs[first]["l"]) + st[first])),
                    "low": None if st[low] is None else Vector((L.x[low], 0.0, L.Z(L.cs[low]["l"]) + st[low])),
                    "steel": Vector((L.x[low], 0.0, 0.0)),
                    # under the base's front, below the low: where the steel's own figure is written, on the dark ground
                    "base": Vector((L.x[low], -L.depth / 2, -L.base_h - 0.03)),
                    # the crash candle where the page's dive lands on it: the two sides of its wick just under the
                    # body, and the middle of the body's lower front edge
                    "wickL": Vector((cj.x - L.r_wick, 0.0, cj.z - 0.02)),
                    "wickR": Vector((cj.x + L.r_wick, 0.0, cj.z - 0.02)),
                    "bodyB": Vector((cj.x, -L.w / 2, cj.z)),
                }
                for k, v in where.items():
                    if v is None:
                        pts3[k].append(None)
                    else:
                        q = world_to_camera_view(sc, cam, v)
                        pts3[k].append([round(q.x, 4), round(1.0 - q.y, 4)])
            doc[name] = {"frames": n, "open": n_open, "w": r[0], "h": r[1], "points": pts3}
        doc["note"] = "Written by web/assets/blender/candles.py --shot track. Do not edit by hand."
        doc["arrive"] = ARRIVE
        path = os.path.normpath(os.path.join(HERE, "..", "..", "src", "content", "hero-film.json"))
        json.dump(doc, open(path, "w"), separators=(",", ":"))
        print("[candles] wrote", path, flush=True)
        return
    if args.shot == "open":
        # the opening's frames: oNNN.png beside the first cut's fNNN.png
        portrait = res[0] < res[1]
        out = os.path.join(HERE, ".render", "film", "mobile" if portrait else "desktop")
        os.makedirs(out, exist_ok=True)
        n = OPEN[portrait]
        last = n - 1 if args.end < 0 else args.end
        for f in range(args.start, last + 1):
            path = os.path.join(out, f"o{f:03d}{args.tag}.png")
            if os.path.exists(path) and not args.overwrite:
                continue
            shoot(path, f / n, film_state(REST_S, L.n), opening=True)
        return
    if args.shot == "film":
        out = os.path.join(HERE, ".render", "film", "mobile" if res[0] < res[1] else "desktop")
        os.makedirs(out, exist_ok=True)
        last = args.frames - 1 if args.end < 0 else args.end
        for f in range(args.start, last + 1):
            path = os.path.join(out, f"f{f:03d}.png")
            if os.path.exists(path) and not args.overwrite:
                continue
            s = f / (args.frames - 1)
            shoot(path, s, film_state(s, L.n))
        return
    frames = board(L.n)
    if args.shot != "board":
        frames = [f for f in frames if args.shot in f[0]] or [frames[-1]]
    for name, progress, state in frames:
        shoot(os.path.join(args.out, f"{name}{args.tag}.png"), progress if args.progress is None else args.progress, state)


main()

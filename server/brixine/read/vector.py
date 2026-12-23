"""Geometry straight from a CAD file's layers (DXF, or DWG converted to DXF): no image reading.

Walls come from the wall layer, windows from the glazing/window layer and doors from the door
layer's arcs, all already in page pixels (ingest/cad.py). We draw them into a mask only to find
the closed rooms; wall positions, window positions and door widths are the file's own numbers.
"""
from __future__ import annotations

import math

import numpy as np
from PIL import Image, ImageDraw

from . import geometry as G


def _seg_dir(s):
    dx, dy = s[2] - s[0], s[3] - s[1]
    L = math.hypot(dx, dy) or 1.0
    return dx / L, dy / L


def double_line_spacing(walls: list[list[float]], ppm: float | None) -> float | None:
    """If most wall lines have a parallel partner 80-500 mm away, the walls are drawn as two face lines:
    return their usual spacing in px. None for single (centre) lines."""
    lo, hi = (0.08 * ppm, 0.5 * ppm) if ppm else (3.0, 40.0)
    gaps, paired = [], 0
    hv = [s for s in walls if abs(s[0] - s[2]) < 0.5 or abs(s[1] - s[3]) < 0.5]
    for s in hv:
        horiz = abs(s[1] - s[3]) < 0.5
        best = None
        for o in hv:
            if o is s or (abs(o[1] - o[3]) < 0.5) != horiz:
                continue
            if horiz:
                d = abs(o[1] - s[1])
                ov = min(max(s[0], s[2]), max(o[0], o[2])) - max(min(s[0], s[2]), min(o[0], o[2]))
            else:
                d = abs(o[0] - s[0])
                ov = min(max(s[1], s[3]), max(o[1], o[3])) - max(min(s[1], s[3]), min(o[1], o[3]))
            if lo <= d <= hi and ov > 0 and (best is None or d < best):
                best = d
        if best is not None:
            paired += 1
            gaps.append(best)
    if hv and paired >= 0.5 * len(hv):
        gaps.sort()
        return gaps[len(gaps) // 2]
    return None


def door_chords(arcs: list[dict], walls: list[list[float]]) -> list[dict]:
    """Each door arc -> the closed position of its leaf (hinge to the arc end that lies along the wall)."""
    out = []
    for a in arcs:
        cx, cy, r = a["c"][0], a["c"][1], a["r"]
        ends = []
        for ang in (a["a0"], a["a1"]):
            th = math.radians(ang)
            ends.append((cx + r * math.cos(th), cy - r * math.sin(th)))   # CAD y up -> image y down
        near = [s for s in walls if min(math.hypot(s[0] - cx, s[1] - cy), math.hypot(s[2] - cx, s[3] - cy)) <= 0.25 * r]
        best = None
        for e in ends:
            ux, uy = (e[0] - cx) / r, (e[1] - cy) / r
            score = max((abs(ux * d[0] + uy * d[1]) for d in map(_seg_dir, near)), default=0.0)
            if best is None or score > best[0]:
                best = (score, e)
        if best:
            out.append({"a": [cx, cy], "b": [best[1][0], best[1][1]], "width": r, "aligned": best[0] > 0.95})
    return out


def measure_cad(hints: dict, width: int, height: int) -> dict:
    walls = hints.get("wall_segments") or []
    if not walls:
        return {"ok": False, "reason": "no_wall_layer", "diag": {"source": "dxf"}, "rooms": [], "walls": [],
                "openings": [], "page": {"width": width, "height": height}}
    sc = hints.get("scale") or {}
    ppu = sc.get("px_per_unit")
    ppm = None
    if ppu:
        ppm = ppu * {"mm": 1000, "m": 1, "ft": 3.28084}.get(sc.get("units"), 0) or None
    spacing = double_line_spacing(walls, ppm)
    # The file's own lines are the wall faces (double lines) or centre lines (single lines). We draw them
    # thin so areas are the drawing's own: inside faces for double lines, centre lines for single lines.
    t = 3
    diag_lines = "double" if spacing else "single"
    def draw(segs, w):
        im = Image.new("L", (width, height), 0)
        d = ImageDraw.Draw(im)
        for s in segs:
            d.line([(s[0], s[1]), (s[2], s[3])], fill=255, width=w)
        return np.asarray(im) > 0
    wall_m = draw(walls, t)
    # square off the line ends so corners close (Pillow draws butt ends)
    wall_m = wall_m | G.seal_seams(wall_m, int(spacing) + 2 if spacing else t)
    win_m = draw(hints.get("window_segments") or [], t) & ~wall_m
    chords = door_chords(hints.get("door_arcs") or [], walls)
    door_m = draw([[c["a"][0], c["a"][1], c["b"][0], c["b"][1]] for c in chords], t) & ~wall_m
    thin = draw(hints.get("door_lines") or [], 1)
    closed = wall_m | win_m | door_m
    closed = closed | G.seal_seams(closed, max(3, t // 2))
    diag = {"source": "dxf", "wall_lines": diag_lines, "wall_px": t, "doors": len(chords), "windows": len(hints.get("window_segments") or [])}
    details = [{"bbox": [int(min(c["a"][0], c["b"][0])) - t, int(min(c["a"][1], c["b"][1])) - t,
                         int(max(c["a"][0], c["b"][0])) + t, int(max(c["a"][1], c["b"][1])) + t],
                "evidence": 1.0 if c["aligned"] else 0.6, "hinge": 0, "side": None, "leaves": 1} for c in chords]
    empty = np.zeros_like(closed)
    geo = G.finish(closed, wall_m, thin, door_m, win_m, empty, empty, k=1.0, t=t, t_min=t, diag=diag,
                   page=(width, height), ppm=ppm, door_info=details)
    geo["walls"] = [{"a": [s[0], s[1]], "b": [s[2], s[3]], "thickness": float(t), "exterior": None,
                     "length_px": round(math.hypot(s[2] - s[0], s[3] - s[1]), 1)} for s in walls
                    if math.hypot(s[2] - s[0], s[3] - s[1]) >= 2]
    return geo

"""Scale from the drawing itself: dimension numbers matched to the dimension lines measured in code.

For each dimension label (text + position, read from the file or by the AI) we look for the
dimension line next to it in the page image, measure it between its extension lines/ticks,
and divide. Candidates that agree make a confident scale; disagreement or a single unchecked
reading becomes a question. Nothing here takes a length from the AI.
"""
from __future__ import annotations

import statistics

import numpy as np

from . import geometry as G
from .text import parse_length, parse_size, to_mm

AGREE = 0.02          # two readings within 2 % agree
OUTLINE_AGREE = 0.03  # a dimension line within 3 % of the building outline confirms it


def dark_mask(gray: np.ndarray) -> np.ndarray:
    thr = int(min(225, max(90, G.otsu(gray) + 50)))
    return gray < thr


def _closed_run(row: np.ndarray, x: int, max_gap: int) -> tuple[int, int] | None:
    """The run through (or nearest to) x after closing gaps up to max_gap (the text often breaks the line)."""
    s, e = G.runs(row)
    if not len(s):
        return None
    # join runs separated by small gaps
    js, je = [int(s[0])], [int(e[0])]
    for a, b in zip(s[1:], e[1:]):
        if a - je[-1] <= max_gap:
            je[-1] = int(b)
        else:
            js.append(int(a))
            je.append(int(b))
    best = None
    for a, b in zip(js, je):
        d = 0 if a <= x < b else min(abs(x - a), abs(x - b + 1))
        if best is None or (d, -(b - a)) < (best[0], -(best[2] - best[1])):
            best = (d, a, b)
    return (best[1], best[2]) if best and best[0] <= max_gap else None


def _ticks(dark: np.ndarray, r: int, a: int, b: int, horiz: bool, reach: int) -> list[int]:
    """Positions along a dimension line where a short stroke crosses it (extension lines, ticks, arrows)."""
    out = []
    for p in range(a, b):
        if horiz:
            col = dark[max(0, r - reach):r + reach + 1, p]
        else:
            col = dark[p, max(0, r - reach):r + reach + 1]
        if col.size and col.mean() > 0.7:
            out.append(p)
    return out


def find_line(dark: np.ndarray, x: float, y: float, horiz: bool, *, text_len: int = 4) -> dict | None:
    """The dimension line for a label at (x, y), running horizontally or vertically. Page pixels."""
    H, W = dark.shape
    D = dark if horiz else dark.T
    cx, cy = (int(round(x)), int(round(y))) if horiz else (int(round(y)), int(round(x)))
    span = max(W, H)
    search = max(6, int(0.035 * span))            # how far from the text the line may sit
    max_gap = max(8, int(0.012 * span * max(2, text_len)))   # the gap the text leaves in the line
    best = None
    for r in range(max(0, cy - search), min(D.shape[0], cy + search + 1)):
        run = _closed_run(D[r], cx, max_gap)
        if not run:
            continue
        a, b = run
        L = b - a
        if L < 0.08 * span or not (a - 2 <= cx <= b + 2):
            continue
        # the text should sit roughly in the middle third of its dimension line
        centred = abs((a + b) / 2 - cx) <= 0.35 * L
        if not centred:
            continue
        key = (L, -abs(r - cy))
        if best is None or key > best[0]:
            best = (key, r, a, b)
    if not best:
        return None
    _, r, a, b = best
    reach = max(3, int(0.006 * span))
    ticks = _ticks(D, r, a, b, True, reach)
    ends_from = "line ends"
    if len(ticks) >= 2:
        lo, hi = ticks[0], ticks[-1]
        if (hi - lo) >= 0.85 * (b - a):          # extension lines near both ends: measure between them
            a, b, ends_from = lo, hi + 1, "extension lines"
    pa, pb = ((a, r), (b, r)) if horiz else ((r, a), (r, b))
    return {"a": [float(pa[0]), float(pa[1])], "b": [float(pb[0]), float(pb[1])], "length": float(b - a),
            "horizontal": horiz, "ends": ends_from}


def _value(label: dict, units_hint: str | None) -> tuple[float, str] | None:
    v = parse_length(label["text"])
    if not v:
        return None
    value, unit = v
    if unit == "?":
        if units_hint in ("mm", "m", "ft"):
            unit = units_hint
        else:
            return None
    return value, unit


def dimension_candidates(gray: np.ndarray, labels: list[dict], units_hint: str | None,
                         walls_bbox: list[float] | None) -> tuple[list[dict], list[dict]]:
    """Returns (dimensions for the plan, scale candidates in px per mm)."""
    dark = dark_mask(gray)
    dims, cands = [], []
    for i, lb in enumerate(labels):
        if lb.get("kind") != "dimension":
            continue
        v = _value(lb, units_hint)
        if not v or v[0] <= 0:
            continue
        mm = to_mm(*v)
        found = [ln for ln in (find_line(dark, lb["x"], lb["y"], True, text_len=len(lb["text"])),
                               find_line(dark, lb["x"], lb["y"], False, text_len=len(lb["text"]))) if ln]
        if not found:
            continue
        ln = max(found, key=lambda d: d["length"])
        did = f"d{len(dims) + 1}"
        outline = None
        if walls_bbox:
            x0, y0, x1, y1 = walls_bbox
            span = (x1 - x0) if ln["horizontal"] else (y1 - y0)
            if span > 0:
                outline = abs(ln["length"] - span) / span <= OUTLINE_AGREE
        dims.append({"id": did, "a": ln["a"], "b": ln["b"], "text": lb["text"], "value": v[0], "unit": v[1],
                     "measured_px": round(ln["length"], 1), "ends": ln["ends"], "matches_outline": outline,
                     "source": lb.get("source", "ai")})
        cands.append({"dimension_id": did, "text": lb["text"], "unit": v[1], "px_per_mm": ln["length"] / mm,
                      "weight": 1.0 + (0.5 if outline else 0.0) + (0.25 if ln["ends"] == "extension lines" else 0.0)})
    return dims, cands


def size_label_candidates(labels: list[dict], rooms: list[dict], thickness_px: float) -> list[dict]:
    """'3.0 x 3.6' inside a room vs the room's measured inside size. Only used when both sides agree."""
    out = []
    for lb in labels:
        if lb.get("kind") != "size":
            continue
        sz = parse_size(lb["text"])
        room = room_at(rooms, lb["x"], lb["y"])
        if not sz or not room:
            continue
        (a, ua), (b, _) = sz
        a_mm, b_mm = to_mm(a, ua), to_mm(b, ua)
        if not a_mm or not b_mm:
            continue
        x0, y0, x1, y1 = room["bbox"]
        w, h = x1 - x0, y1 - y0
        if room.get("rect_fill", 1) < 0.9:      # not a rectangle: its box isn't its size
            continue
        best = None
        for p, q in ((a_mm, b_mm), (b_mm, a_mm)):
            s1, s2 = w / p, h / q
            diff = abs(s1 - s2) / max(s1, s2)
            if best is None or diff < best[0]:
                best = (diff, (s1 + s2) / 2)
        if best and best[0] <= 0.05:
            out.append({"dimension_id": None, "text": lb["text"], "unit": ua, "px_per_mm": best[1], "weight": 0.6,
                        "room": room["id"]})
    return out


def room_at(rooms: list[dict], x: float, y: float) -> dict | None:
    for r in rooms:
        if point_in_poly(x, y, r["polygon"]):
            return r
    return None


def point_in_poly(x: float, y: float, poly: list) -> bool:
    inside = False
    n = len(poly)
    for i in range(n):
        (x1, y1), (x2, y2) = poly[i], poly[(i + 1) % n]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / ((y2 - y1) or 1e-9) + x1:
            inside = not inside
    return inside


def resolve(cands: list[dict]) -> dict:
    """Combine candidates: {px_per_mm, confidence, agree, spread, basis}. px_per_mm None if there are none."""
    if not cands:
        return {"px_per_mm": None, "confidence": 0.0, "spread": 0.0, "basis": "No dimension on the drawing could be measured"}
    vals = [c["px_per_mm"] for c in cands]
    med = statistics.median(vals)
    spread = max(abs(v - med) / med for v in vals)
    agreeing = [c for c in cands if abs(c["px_per_mm"] - med) / med <= AGREE]
    w = sum(c["weight"] for c in agreeing)
    value = sum(c["px_per_mm"] * c["weight"] for c in agreeing) / w if w else med
    if len(agreeing) >= 2 and spread <= AGREE * 2:
        conf, basis = 0.95, f"{len(agreeing)} dimensions on the drawing agree"
    elif len(agreeing) >= 2:
        conf, basis = 0.75, f"{len(agreeing)} of {len(cands)} dimensions agree; the others don't"
    elif cands[0]["weight"] >= 1.5:
        conf, basis = 0.85, "One dimension, and it matches the building outline measured in the image"
    else:
        conf, basis = 0.6, "Only one dimension could be measured, with nothing to check it against"
    return {"px_per_mm": value, "confidence": conf, "spread": spread, "basis": basis}


# ------------------------------------------------------------------ where text really is
def text_blobs(gray: np.ndarray) -> list[dict]:
    """Words and short lines of text found in the image (character-sized marks lined up), in page pixels."""
    H, W = gray.shape
    dark = dark_mask(gray)
    lab, n, counts, bb = G.components(dark)
    span = max(W, H)
    hmin, hmax = max(4, int(0.005 * span)), int(0.035 * span)
    chars = []
    for i in range(1, n + 1):
        x0, y0, x1, y1 = int(bb[i, 0]), int(bb[i, 1]), int(bb[i, 2]) + 1, int(bb[i, 3]) + 1
        h, w = y1 - y0, x1 - x0
        if hmin <= h <= hmax and 1 <= w <= 1.6 * h and counts[i] >= 4:
            chars.append([x0, y0, x1, y1])
    chars.sort(key=lambda c: (c[1], c[0]))
    lines: list[list] = []
    for c in sorted(chars, key=lambda c: c[0]):
        h = c[3] - c[1]
        for ln in lines:
            lh = ln[3] - ln[1]
            ov = min(ln[3], c[3]) - max(ln[1], c[1])
            if ov >= 0.5 * min(lh, h) and abs(lh - h) <= 0.6 * max(lh, h) and 0 <= c[0] - ln[2] <= 0.9 * max(lh, h):
                ln[0], ln[1], ln[2], ln[3] = min(ln[0], c[0]), min(ln[1], c[1]), max(ln[2], c[2]), max(ln[3], c[3])
                ln[4] += 1
                break
        else:
            lines.append([c[0], c[1], c[2], c[3], 1])
    out = []
    for x0, y0, x1, y1, k in lines:
        if k >= 2:
            out.append({"x": (x0 + x1) / 2, "y": (y0 + y1) / 2, "w": x1 - x0, "h": y1 - y0, "chars": k})
    return out


def snap_labels(labels: list[dict], blobs: list[dict], width: int, height: int) -> int:
    """Move each AI label to the text actually printed near it (same length, closest). Returns how many moved.

    The AI is good at reading text and rough at placing it; the image itself says where the text is.
    Vertical text (e.g. a dimension along the left side) isn't found as a blob and is left as it is.
    """
    diag = (width * width + height * height) ** 0.5
    R = 0.09 * diag
    pairs = []
    for i, lb in enumerate(labels):
        n = max(1, len(lb["text"].replace(" ", "")))
        for j, b in enumerate(blobs):
            d = ((lb["x"] - b["x"]) ** 2 + (lb["y"] - b["y"]) ** 2) ** 0.5
            if d > R:
                continue
            fit = abs(np.log(max(1, b["chars"]) / n))      # same number of characters
            pairs.append((d / R + 1.2 * fit, i, j))
    pairs.sort()
    done_l, done_b, moved = set(), set(), 0
    for score, i, j in pairs:
        if i in done_l or j in done_b or score > 1.6:
            continue
        done_l.add(i)
        done_b.add(j)
        b = blobs[j]
        lb = labels[i]
        if abs(lb["x"] - b["x"]) > 1 or abs(lb["y"] - b["y"]) > 1:
            lb["ai_xy"] = [lb["x"], lb["y"]]
            lb["x"], lb["y"] = round(b["x"], 1), round(b["y"], 1)
            moved += 1
        lb["placed"] = "image"
    return moved

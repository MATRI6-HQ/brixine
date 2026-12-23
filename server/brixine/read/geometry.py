"""Plan geometry measured in code from a picture of the plan: walls, rooms, door and window gaps.

No AI here. The model never produces coordinates that become walls or rooms (reader v2).

Input is a "wall picture": either a raster plan (walls = the thick dark strokes) or a mask
drawn from CAD wall layers. Everything runs on numpy + Pillow, on one page, inside the
ingest sandbox (time and memory limited).

Steps
 1. walls      dark strokes at least ~0.6 x wall thickness wide (text, furniture and hatching are thinner)
 2. gaps       a gap in a wall line is bridged when both sides continue as wall along that line:
               short gaps are doors, longer gaps drawn with thin lines along the wall are windows
 3. rooms      closed free space that doesn't touch the page edge
 4. vectors    room outlines (polygons), wall centre lines, openings on walls

Coordinates returned are page-image pixels (the image the user sees), origin top-left.
"""
from __future__ import annotations

import math

import numpy as np
from PIL import Image

WORK_LONG_EDGE = 1500     # px; small images are enlarged, big ones reduced, before measuring
MIN_ROOM_SHARE = 0.002    # rooms smaller than this share of the page are ignored (unless a scale says otherwise)


# ----------------------------------------------------------------------------- mask helpers
def _count1d(m: np.ndarray, n: int, axis: int) -> np.ndarray:
    """How many True pixels in a centred window of n along axis (O(N), any n)."""
    n = max(1, int(n))
    lo, hi = n // 2, n - 1 - n // 2
    a = np.moveaxis(m.astype(np.int32), axis, -1)
    c = np.cumsum(np.pad(a, [(0, 0)] * (a.ndim - 1) + [(lo + 1, hi)]), axis=-1)
    out = c[..., n:] - c[..., :-n]
    return np.moveaxis(out, -1, axis)


def erode(m: np.ndarray, n: int) -> np.ndarray:
    if n <= 1:
        return m.copy()
    return (_count1d(_count1d(m, n, 1) == n, n, 0) == n)


def dilate(m: np.ndarray, n: int) -> np.ndarray:
    if n <= 1:
        return m.copy()
    return (_count1d(_count1d(m, n, 1) > 0, n, 0) > 0)


def runs(row: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Start (inclusive) and end (exclusive) of each True run in a 1-D bool array."""
    d = np.diff(np.concatenate(([0], row.view(np.int8) if row.dtype == bool else row.astype(np.int8), [0])))
    return np.nonzero(d == 1)[0], np.nonzero(d == -1)[0]


def label(mask: np.ndarray) -> tuple[np.ndarray, int]:
    """4-connected components. Run-length union-find: fast enough in pure Python for one page."""
    H, W = mask.shape
    d = np.diff(np.pad(mask.view(np.int8) if mask.dtype == bool else mask.astype(np.int8), ((0, 0), (1, 1))), axis=1)
    st = np.argwhere(d == 1)
    en = np.argwhere(d == -1)
    n = len(st)
    lab = np.zeros((H, W), np.int32)
    if n == 0:
        return lab, 0
    rows, s, e = st[:, 0], st[:, 1], en[:, 1]
    parent = list(range(n))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    first = np.searchsorted(rows, np.arange(H + 1))
    sl, el = s.tolist(), e.tolist()
    for r in range(1, H):
        i, i1, j, j1 = int(first[r - 1]), int(first[r]), int(first[r]), int(first[r + 1])
        while i < i1 and j < j1:
            if sl[i] < el[j] and sl[j] < el[i]:
                a, b = find(i), find(j)
                if a != b:
                    parent[max(a, b)] = min(a, b)
            if el[i] < el[j]:
                i += 1
            else:
                j += 1
    roots = [find(i) for i in range(n)]
    ids, compact = {}, []
    for rt in roots:
        if rt not in ids:
            ids[rt] = len(ids) + 1
        compact.append(ids[rt])
    for k in range(n):
        lab[rows[k], sl[k]:el[k]] = compact[k]
    return lab, len(ids)


def otsu(gray: np.ndarray) -> int:
    hist = np.bincount(gray.ravel(), minlength=256).astype(np.float64)
    w = np.cumsum(hist)
    mu = np.cumsum(hist * np.arange(256))
    total, mt = w[-1], mu[-1]
    with np.errstate(divide="ignore", invalid="ignore"):
        between = (mt * w - mu * total) ** 2 / (w * (total - w))
    b = between[:-1]
    if not np.isfinite(b).any():      # a single grey level (blank page)
        return 128
    return int(np.nanargmax(b))


def run_length_map(mask: np.ndarray, axis: int) -> np.ndarray:
    """Length of the run each True pixel belongs to, along axis (0 = vertical, 1 = horizontal)."""
    m = mask if axis == 1 else mask.T
    H, W = m.shape
    flat = np.zeros((H, W + 1), bool)
    flat[:, :W] = m
    f = flat.ravel()
    d = np.diff(np.concatenate(([False], f, [False])).view(np.int8))
    s, e = np.nonzero(d == 1)[0], np.nonzero(d == -1)[0]
    out = np.zeros(f.size, np.int32)
    if len(s):
        L = e - s
        idx = np.repeat(np.arange(len(s)), L)
        pos = np.arange(L.sum()) - np.repeat(np.cumsum(L) - L, L) + np.repeat(s, L)
        out[pos] = L[idx]
    out = out.reshape(H, W + 1)[:, :W]
    return out if axis == 1 else out.T


def components(mask: np.ndarray):
    """label() plus per-component pixel count and bbox (x0, y0, x1, y1 inclusive), all vectorised."""
    lab, n = label(mask)
    counts = np.bincount(lab.ravel(), minlength=n + 1)
    big = np.iinfo(np.int32).max
    x0 = np.full(n + 1, big, np.int64); y0 = np.full(n + 1, big, np.int64)
    x1 = np.full(n + 1, -1, np.int64); y1 = np.full(n + 1, -1, np.int64)
    ys, xs = np.nonzero(lab)
    ids = lab[ys, xs]
    np.minimum.at(x0, ids, xs); np.minimum.at(y0, ids, ys)
    np.maximum.at(x1, ids, xs); np.maximum.at(y1, ids, ys)
    return lab, n, counts, np.stack([x0, y0, x1, y1], 1)


# ----------------------------------------------------------------------------- 1. walls
def straighten(img: Image.Image) -> tuple[Image.Image, float]:
    """Rotate a slightly skewed scan so walls are horizontal/vertical. Returns (image, degrees)."""
    small = img.copy()
    small.thumbnail((700, 700))
    g = np.asarray(small)
    dark = g < min(200, otsu(g))
    if dark.mean() < 0.002:
        return img, 0.0
    best, best_a = -1.0, 0.0
    for a in np.arange(-4.0, 4.01, 0.25):
        r = np.asarray(Image.fromarray((dark * 255).astype(np.uint8)).rotate(a, resample=Image.Resampling.NEAREST)) > 0
        score = float((r.sum(1).astype(np.float64) ** 2).sum() + (r.sum(0).astype(np.float64) ** 2).sum())
        if score > best:
            best, best_a = score, float(a)
    if abs(best_a) < 0.3:
        return img, 0.0
    return img.rotate(best_a, resample=Image.Resampling.BICUBIC, fillcolor=255, expand=False), best_a


def wall_thickness(dark: np.ndarray) -> tuple[int, dict]:
    """Opening size that keeps walls and drops text, lines and furniture.

    For every dark pixel take the shorter of its horizontal and vertical run: that is the local
    stroke width. Lines and text are a few px wide; walls are the widest common strokes.
    `thickness` is the typical (inner) wall width; the opening is ~0.6 of it so inner walls survive.
    """
    T = np.minimum(run_length_map(dark, 0), run_length_map(dark, 1))[dark]
    if T.size == 0:
        return 3, {"opening": 3, "thickness": 3}
    hist = np.bincount(np.minimum(T, 200), minlength=8).astype(np.int64)
    mass = hist * np.arange(len(hist))                 # weight by pixels
    total = int(mass[4:].sum()) or 1
    # wall widths are peaks of the stroke-width histogram; inner walls are the thinnest strong peak
    peaks = [v for v in range(5, len(hist) - 1)
             if hist[v] >= hist[v - 1] and hist[v] >= hist[v + 1] and mass[v - 1:v + 2].sum() >= 0.05 * total]
    t = peaks[0] if peaks else int(np.percentile(T, 90))
    n_open = max(3, int(round(0.6 * t)))
    return n_open, {"opening": n_open, "thickness": int(t), "stroke_hist": hist[:60].tolist()}


def solid_walls(dark: np.ndarray, n_open: int, min_len: int, t: int = 8) -> np.ndarray:
    """Thick strokes long enough to be walls (text, symbols and furniture are thinner or shorter)."""
    walls = dilate(erode(dark, n_open), n_open)
    lab, n, counts, bb = components(walls)
    if n == 0:
        return walls
    span = np.maximum(bb[:, 2] - bb[:, 0], bb[:, 3] - bb[:, 1])
    keep = span >= min_len
    keep[0] = False
    return keep[lab]


# ----------------------------------------------------------------------------- 2. gaps (doors, windows)
def _side_len(row: np.ndarray, at: int, step: int, limit: int) -> int:
    n, i = 0, at
    while 0 <= i < len(row) and row[i] and n < limit:
        n += 1
        i += step
    return n


_ARC_A = (math.pi / 2) * np.arange(1, 17) / 16
_ARC_C, _ARC_S = np.cos(_ARC_A), np.sin(_ARC_A)
_LEAF_F = np.arange(2, 9) / 9


def _arc_score(thin: np.ndarray, hinge, along, side, r: float) -> float:
    """Share of a door symbol (leaf + quarter arc) found in the thin lines.

    hinge: (x, y); along: unit vector from the hinge across the gap; side: unit normal (which side it swings to).
    """
    H, W = thin.shape
    xs = np.concatenate([hinge[0] + r * (_ARC_C * along[0] + _ARC_S * side[0]), hinge[0] + side[0] * r * _LEAF_F])
    ys = np.concatenate([hinge[1] + r * (_ARC_C * along[1] + _ARC_S * side[1]), hinge[1] + side[1] * r * _LEAF_F])
    xi, yi = np.rint(xs).astype(np.int64), np.rint(ys).astype(np.int64)
    ok = (xi >= 0) & (xi < W) & (yi >= 0) & (yi < H)
    return float(thin[yi[ok], xi[ok]].sum()) / len(xs)


def _arc_scores(thin: np.ndarray, hx, hy, ax, ay, sx, sy, r) -> np.ndarray:
    """_arc_score for many hinge/direction/radius combinations at once (1-D arrays of equal length)."""
    H, W = thin.shape
    col = lambda v: np.asarray(v, float)[:, None]
    hx, hy, ax, ay, sx, sy, r = map(col, (hx, hy, ax, ay, sx, sy, r))
    xs = np.concatenate([hx + r * (_ARC_C * ax + _ARC_S * sx), hx + sx * r * _LEAF_F], axis=1)
    ys = np.concatenate([hy + r * (_ARC_C * ay + _ARC_S * sy), hy + sy * r * _LEAF_F], axis=1)
    xi, yi = np.rint(xs).astype(np.int64), np.rint(ys).astype(np.int64)
    ok = (xi >= 0) & (xi < W) & (yi >= 0) & (yi < H)
    hit = np.zeros(xi.shape, bool)
    hit[ok] = thin[yi[ok], xi[ok]]
    return hit.mean(axis=1)


def door_evidence(thin_d: np.ndarray, x0, y0, x1, y1, horiz: bool) -> tuple[float, dict]:
    """Best door-symbol match for a gap: one leaf hinged at either end, or a double door.

    Door frames are often drawn a little inside the wall line, so the hinge may sit up to a
    quarter of the gap away from the gap's corner; we search those positions too.
    """
    g = (x1 - x0) if horiz else (y1 - y0)
    lines = [(y0 + y1) / 2, y0, y1] if horiz else [(x0 + x1) / 2, x0, x1]
    sides = [(0, -1), (0, 1)] if horiz else [(-1, 0), (1, 0)]
    rows, meta = [], []          # single leaf: (hx, hy, ax, ay, sx, sy, r)
    pairs = []                   # double door: two leaves of radius g/2
    for side in sides:
        for c in lines:
            for sh in (0.0, 0.12, 0.25):
                cc = c + (side[1] if horiz else side[0]) * sh * g
                ends = [((x0, cc), (1, 0)), ((x1, cc), (-1, 0))] if horiz else [((cc, y0), (0, 1)), ((cc, y1), (0, -1))]
                for i, (h, al) in enumerate(ends):
                    for inset in (0.0, 0.1, 0.2):
                        hh = (h[0] + al[0] * inset * g, h[1] + al[1] * inset * g)
                        for f in (0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1.0):
                            rows.append((hh[0], hh[1], al[0], al[1], side[0], side[1], g * f))
                            meta.append({"hinge": i, "side": side, "leaves": 1})
                (h0, a0), (h1, a1) = ends
                pairs.append(((h0[0], h0[1], a0[0], a0[1], side[0], side[1], g / 2),
                              (h1[0], h1[1], a1[0], a1[1], side[0], side[1], g / 2), side))
    sc = _arc_scores(thin_d, *zip(*rows))
    k = int(np.argmax(sc))
    best, info = float(sc[k]), meta[k]
    if pairs:
        a = _arc_scores(thin_d, *zip(*[p[0] for p in pairs]))
        b = _arc_scores(thin_d, *zip(*[p[1] for p in pairs]))
        d = np.minimum(a, b)
        j = int(np.argmax(d))
        if d[j] > best:
            best, info = float(d[j]), {"hinge": None, "side": pairs[j][2], "leaves": 2}
    return best, info


DOOR_EVIDENCE = 0.55
_DEBUG = bool(__import__('os').environ.get('BRIXINE_GEO_DEBUG'))
WINDOW_COVER = 0.8


def _line_count(thin: np.ndarray, x0, y0, x1, y1, horiz: bool) -> np.ndarray:
    """For each position along a gap: how many separate thin lines cross the wall band there."""
    sub = thin[max(0, y0 - 1):y1 + 1, max(0, x0 - 1):x1 + 1] if horiz else thin[max(0, y0 - 1):y1 + 1, max(0, x0 - 1):x1 + 1].T
    # sub rows = across the band, cols = along the gap
    a = sub.view(np.int8) if sub.dtype == bool else sub.astype(np.int8)
    starts = np.diff(np.vstack([np.zeros((1, a.shape[1]), np.int8), a]), axis=0) == 1
    cnt = starts.sum(axis=0)
    off = 1 if (x0 if horiz else y0) > 0 else 0
    return cnt[off:off + ((x1 - x0) if horiz else (y1 - y0))]


def _stretches(flags: np.ndarray, min_len: float, join: int = 2):
    """Runs of True allowing small breaks."""
    f = flags.copy()
    if join and f.any():
        d = _count1d(f[None, :], 2 * join + 1, 1)[0] > 0              # dilate, then erode: close small breaks
        f = (_count1d((~d)[None, :], 2 * join + 1, 1)[0] == 0) | flags
    s, e = runs(f)
    return [(int(a), int(b)) for a, b in zip(s, e) if b - a >= min_len]


def bridge(walls: np.ndarray, thin: np.ndarray, t: int, door_max: int, window_max: int, t_min: int = 3):
    """Close wall gaps that are doors or windows. Open passages (no door symbol) stay open.

    window: two or more thin lines run along the wall line;  door: an open gap with a door symbol
    (leaf + arc) beside it. Anything else is left open and the rooms on both sides stay joined.
    Returns (closed, door mask, window mask, door details).
    """
    long_side = max(6, int(1.5 * t))
    min_side = max(3, t_min - 1)
    thin_d = dilate(thin, 3)
    doors = np.zeros_like(walls)
    wins = np.zeros_like(walls)
    details = []
    for axis in (1, 0):            # 1: gaps along rows (horizontal walls), 0: along columns (vertical walls)
        short = np.zeros_like(walls)   # door-sized gaps
        wide = np.zeros_like(walls)    # longer gaps: windows only
        Wm = walls if axis == 1 else walls.T
        S = short if axis == 1 else short.T
        L = wide if axis == 1 else wide.T
        for r in range(Wm.shape[0]):
            row = Wm[r]
            if not row.any():
                continue
            s, e = runs(row)
            if len(s) < 2:
                continue
            gaps = s[1:] - e[:-1]
            la, lb = (e - s)[:-1], (e - s)[1:]
            lo = np.minimum(la, lb)
            hi = np.maximum(la, lb)
            for k in np.nonzero((lo >= min_side) & (hi >= long_side) & (gaps <= door_max))[0]:
                S[r, e[k]:s[k + 1]] = True
            for k in np.nonzero((lo >= long_side) & (gaps > door_max) & (gaps <= window_max))[0]:
                L[r, e[k]:s[k + 1]] = True
        horiz = axis == 1
        for cand, can_be_door in ((short, True), (wide, False)):
            lab, n, counts, bb = components(cand)
            for i in range(1, n + 1):
                x0, y0, x1, y1 = int(bb[i, 0]), int(bb[i, 1]), int(bb[i, 2]) + 1, int(bb[i, 3]) + 1
                thick, length = (y1 - y0, x1 - x0) if horiz else (x1 - x0, y1 - y0)
                if thick > 3 * t + 2 or thick < max(2, 0.35 * t_min) or length < 0.5 * t_min:
                    continue
                cnt = _line_count(thin, x0, y0, x1, y1, horiz)
                used = np.zeros(length, bool)
                for a, b in _stretches(cnt >= 2, max(1.2 * thick, 0.8 * t_min)):
                    used[a:b] = True
                    if horiz:
                        wins[y0:y1, x0 + a:x0 + b] = True
                    else:
                        wins[y0 + a:y0 + b, x0:x1] = True
                if not can_be_door:
                    continue
                for a, b in _stretches(~used, max(0.5 * t_min, 4), join=0):
                    bx0, by0, bx1, by1 = (x0 + a, y0, x0 + b, y1) if horiz else (x0, y0 + a, x1, y0 + b)
                    score, info = door_evidence(thin_d, bx0, by0, bx1, by1, horiz)
                    if _DEBUG:
                        print("door?", (bx0, by0, bx1, by1), round(score, 2), "cand", (x0, y0, x1, y1), "used", int(used.sum()))
                    if score >= DOOR_EVIDENCE:
                        doors[by0:by1, bx0:bx1] = True
                        details.append({"bbox": [bx0, by0, bx1, by1], "evidence": round(score, 2), **info})
    wins |= window_runs(walls | doors | wins, thin, t, t_min, window_max)
    closed = walls | doors | wins
    return closed, doors, wins, details


def unsure_gaps(walls: np.ndarray, t: int, door_max: int, window_max: int, t_min: int = 3) -> np.ndarray:
    """Gaps between proper wall runs, closed without knowing what they are (shown as 'please check')."""
    out = np.zeros_like(walls)
    long_side = max(6, int(1.5 * t))
    across_max = 3 * t + 2
    for axis in (1, 0):
        cand = np.zeros_like(walls)
        Wm = walls if axis == 1 else walls.T
        C = cand if axis == 1 else cand.T
        # thickness of the wall across this axis at each pixel: a wall running along the gap is thin
        # across it; a wall running across the gap (a room's side wall) is long
        across = run_length_map(walls, 0 if axis == 1 else 1)
        A = across if axis == 1 else across.T
        for r in range(Wm.shape[0]):
            s, e = runs(Wm[r])
            if len(s) < 2:
                continue
            gaps = s[1:] - e[:-1]
            la, lb = (e - s)[:-1], (e - s)[1:]
            along_a = A[r, e[:-1] - 1] <= across_max
            along_b = A[r, s[1:]] <= across_max
            ok = (np.minimum(la, lb) >= long_side) & (gaps <= window_max) & along_a & along_b
            for k in np.nonzero(ok)[0]:
                C[r, e[k]:s[k + 1]] = True
        # keep only bands at least ~0.6 t thick across the gap (drops slivers along room edges)
        nb = max(2, int(0.6 * t))
        perp = 0 if axis == 1 else 1
        cand = _count1d(_count1d(cand, nb, perp) == nb, nb, perp) > 0
        lab, n, counts, bb = components(cand)
        horiz = axis == 1
        H, W = walls.shape
        for i in range(1, n + 1):
            x0, y0, x1, y1 = int(bb[i, 0]), int(bb[i, 1]), int(bb[i, 2]) + 1, int(bb[i, 3]) + 1
            thick = (y1 - y0) if horiz else (x1 - x0)
            if not (max(2, 0.6 * t) <= thick <= 3 * t + 2):
                if _DEBUG and counts[i] > 200:
                    print("unsure thick-reject", (x0, y0, x1, y1), thick)
                continue
            # a gap in a wall line has, at one end at least, the same wall carrying straight on
            # (a strip between two parallel walls ends on walls running across it at both ends)
            def collinear_end(pos: int) -> bool:
                """The wall carries straight on here: solid across the band, and not part of a wall running across."""
                if horiz:
                    if not 0 <= pos < W:
                        return False
                    line, mid, core = walls[:, pos], (y0 + y1) // 2, walls[y0:y1, pos].mean()
                else:
                    if not 0 <= pos < H:
                        return False
                    line, mid, core = walls[pos, :], (x0 + x1) // 2, walls[pos, x0:x1].mean()
                if core <= 0.7 or not line[mid]:
                    return False
                s_, e_ = runs(line)
                k_ = int(np.searchsorted(s_, mid, side="right")) - 1
                return (e_[k_] - s_[k_]) <= 2.5 * max(thick, t)
            off = max(2, t // 2 + 2)     # step past rounded or ragged wall ends
            a, b = (x0 - off, x1 + off - 1) if horiz else (y0 - off, y1 + off - 1)
            if _DEBUG:
                print("unsure?", (x0, y0, x1, y1), thick, collinear_end(a), collinear_end(b))
            if collinear_end(a) or collinear_end(b):
                out[y0:y1, x0:x1] = True
    return out


def bridge_all(walls, thin, t, door_max, window_max, t_min=3, passes=2):
    """Bridge, then bridge again treating the windows/doors just found as wall (a door next to a window)."""
    base = walls
    doors = np.zeros_like(walls)
    wins = np.zeros_like(walls)
    details: list = []
    for _ in range(passes):
        closed, d, w, det = bridge(base, thin & ~(doors | wins), t, door_max, window_max, t_min)
        new_d, new_w = d & ~doors & ~wins, w & ~doors & ~wins
        if not new_d.any() and not new_w.any():
            break
        doors |= new_d
        wins |= new_w
        details += [x for x in det if x not in details]
        base = walls | doors | wins
    closed = walls | doors | wins
    return closed | seal_seams(closed, max(3, t // 2)), doors, wins, details


def seal_seams(closed: np.ndarray, gap: int) -> np.ndarray:
    """Fill hairline breaks (<= gap px) along a closed line: mullions, JPEG noise, joins between pieces."""
    out = np.zeros_like(closed)
    for axis in (1, 0):
        C = closed if axis == 1 else closed.T
        O = out if axis == 1 else out.T
        for r in range(C.shape[0]):
            row = C[r]
            if not row.any():
                continue
            s, e = runs(row)
            if len(s) < 2:
                continue
            g = s[1:] - e[:-1]
            lo = np.minimum((e - s)[:-1], (e - s)[1:])
            for k in np.nonzero((g <= gap) & (lo >= 2 * gap))[0]:
                O[r, e[k]:s[k + 1]] = True
    return out


def window_runs(walls: np.ndarray, thin: np.ndarray, t: int, t_min: int, max_len: int) -> np.ndarray:
    """Windows that run from a wall to a corner (or to another window): carry each wall band on
    along its line while two or more thin lines continue inside the band."""
    out = np.zeros_like(walls)
    H, W = walls.shape
    for x1, y1, x2, y2, L in wall_lines(walls, t_lo=max(2, t_min - 1), t_hi=int(2.6 * t) + 2, min_len=max(2 * t, 12)):
        horizontal = abs(y1 - y2) < 1
        c = y1 if horizontal else x1
        lo, hi = int(math.floor(c - L / 2)), int(math.ceil(c + L / 2))
        lo, hi = max(0, lo), min(H if horizontal else W, hi)
        if hi - lo < 2:
            continue
        for start, step in (((x1 if horizontal else y1), -1), ((x2 if horizontal else y2), +1)):
            pos = int(round(start))
            limit = W if horizontal else H
            # step off the wall end first
            n = 0
            while 0 <= pos < limit and n < t and (walls[lo:hi, pos] if horizontal else walls[pos, lo:hi]).any():
                pos += step
                n += 1
            begin, length, miss = pos, 0, 0
            while 0 <= pos < limit and length < max_len:
                col = thin[max(0, lo - 1):hi + 1, pos] if horizontal else thin[pos, max(0, lo - 1):hi + 1]
                lines = int(np.count_nonzero(np.diff(np.concatenate(([0], col.view(np.int8), [0]))) == 1))
                if lines < 2:
                    miss += 1
                    if miss > 6:   # small holes: next to walls, window mullions
                        pos -= step * (miss - 1)
                        length -= miss - 1
                        break
                else:
                    miss = 0
                pos += step
                length += 1
            if length >= max(1.5 * (hi - lo), t):
                a, b = (begin, pos) if step > 0 else (pos + 1, begin + 1)
                if horizontal:
                    out[lo:hi, a:b] = True
                else:
                    out[a:b, lo:hi] = True
    return out


# ----------------------------------------------------------------------------- 3. rooms
def trace(mask: np.ndarray) -> list[tuple[float, float]]:
    """Outer boundary of a blob as a polygon on pixel corners (clockwise, image coords)."""
    m = np.pad(mask, 1)
    H, W = m.shape
    edges: dict[tuple[int, int], list[tuple[int, int]]] = {}

    def add(ax, ay, bx, by):
        edges.setdefault((ax, ay), []).append((bx, by))
    inside = m[1:-1, 1:-1]
    up = inside & ~m[:-2, 1:-1]
    dn = inside & ~m[2:, 1:-1]
    lf = inside & ~m[1:-1, :-2]
    rt = inside & ~m[1:-1, 2:]
    for y, x in zip(*np.nonzero(up)):
        add(x, y, x + 1, y)
    for y, x in zip(*np.nonzero(rt)):
        add(x + 1, y, x + 1, y + 1)
    for y, x in zip(*np.nonzero(dn)):
        add(x + 1, y + 1, x, y + 1)
    for y, x in zip(*np.nonzero(lf)):
        add(x, y + 1, x, y)
    loops = []
    while edges:
        start = next(iter(edges))
        loop = [start]
        cur = start
        prev_dir = None
        while True:
            outs = edges.get(cur)
            if not outs:
                break
            if len(outs) > 1 and prev_dir is not None:   # pinch point: turn right first
                def turn(p):
                    d = (p[0] - cur[0], p[1] - cur[1])
                    return (prev_dir[0] * d[1] - prev_dir[1] * d[0])
                outs.sort(key=turn, reverse=True)
            nxt = outs.pop(0)
            if not outs:
                del edges[cur]
            prev_dir = (nxt[0] - cur[0], nxt[1] - cur[1])
            cur = nxt
            if cur == start:
                break
            loop.append(cur)
        if len(loop) >= 4:
            loops.append(loop)
    if not loops:
        return []
    best = max(loops, key=lambda L: abs(_area(L)))
    return [(float(x), float(y)) for x, y in _corners(best)]


def _area(pts) -> float:
    s = 0.0
    for i, p in enumerate(pts):
        q = pts[(i + 1) % len(pts)]
        s += p[0] * q[1] - q[0] * p[1]
    return s / 2.0


def _corners(loop):
    """Drop points in the middle of straight runs."""
    out = []
    n = len(loop)
    for i in range(n):
        a, b, c = loop[i - 1], loop[i], loop[(i + 1) % n]
        if (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) != 0:
            out.append(b)
    return out


def simplify(pts, eps: float):
    """Douglas-Peucker on a closed polygon."""
    if len(pts) < 5:
        return pts
    # split at the two farthest-apart points
    i0 = 0
    far = max(range(len(pts)), key=lambda i: (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2)

    def dp(seg):
        if len(seg) < 3:
            return seg
        a, b = seg[0], seg[-1]
        L = math.hypot(b[0] - a[0], b[1] - a[1]) or 1e-9
        dmax, idx = 0.0, 0
        for i in range(1, len(seg) - 1):
            p = seg[i]
            d = abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / L
            if d > dmax:
                dmax, idx = d, i
        if dmax <= eps:
            return [a, b]
        return dp(seg[:idx + 1])[:-1] + dp(seg[idx:])
    first = dp(pts[i0:far + 1])
    second = dp(pts[far:] + [pts[0]])
    out = first[:-1] + second[:-1]
    return out if len(out) >= 3 else pts


def square_up(poly, tol: float):
    """Snap nearly horizontal/vertical edges exactly (scans and rendering leave 1 px steps)."""
    p = [list(v) for v in poly]
    n = len(p)
    for i in range(n):
        a, b = p[i], p[(i + 1) % n]
        if abs(a[1] - b[1]) <= tol and abs(a[0] - b[0]) > abs(a[1] - b[1]):
            y = (a[1] + b[1]) / 2
            a[1] = b[1] = y
        elif abs(a[0] - b[0]) <= tol and abs(a[1] - b[1]) > abs(a[0] - b[0]):
            x = (a[0] + b[0]) / 2
            a[0] = b[0] = x
    # drop duplicate / collinear points created by snapping
    out = []
    for v in p:
        if not out or (abs(v[0] - out[-1][0]) > 1e-6 or abs(v[1] - out[-1][1]) > 1e-6):
            out.append(v)
    if len(out) > 1 and out[0] == out[-1]:
        out.pop()
    clean = []
    m = len(out)
    for i in range(m):
        a, b, c = out[i - 1], out[i], out[(i + 1) % m]
        if abs((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) > 1e-6:
            clean.append(b)
    return clean if len(clean) >= 3 else out


# ----------------------------------------------------------------------------- 4. wall centre lines
def wall_lines(mask: np.ndarray, t_lo: int, t_hi: int, min_len: int):
    """Horizontal and vertical wall runs -> [(x1, y1, x2, y2, thickness)] in working px."""
    out = []
    for horizontal in (True, False):
        M = mask.T if horizontal else mask        # rows of M = columns of the image for horizontal walls
        pieces: dict[int, list[list[float]]] = {}
        for i in range(M.shape[0]):
            s, e = runs(M[i])
            for a, b in zip(s.tolist(), e.tolist()):
                L = b - a
                if t_lo <= L <= t_hi:
                    c = (a + b - 1) / 2
                    key = int(round(c / 2))
                    lst = pieces.setdefault(key, [])
                    if lst and i - lst[-1][1] <= 2 and abs(lst[-1][2] - c) <= 2:
                        seg = lst[-1]
                        seg[1] = i
                        seg[2] = (seg[2] * seg[4] + c) / (seg[4] + 1)
                        seg[3] = max(seg[3], L)
                        seg[4] += 1
                    else:
                        lst.append([i, i, c, L, 1])           # start, end, centre, thickness, count
        segs = [s for lst in pieces.values() for s in lst]
        # merge pieces that are collinear and touch (bins can split one wall)
        segs.sort(key=lambda s: (s[2], s[0]))
        merged: list[list[float]] = []
        for sg in segs:
            for m in merged[-6:]:
                if abs(m[2] - sg[2]) <= max(2, m[3] / 3) and sg[0] <= m[1] + 3 and sg[1] >= m[0] - 3:
                    m[0], m[1] = min(m[0], sg[0]), max(m[1], sg[1])
                    m[3] = max(m[3], sg[3])
                    break
            else:
                merged.append(list(sg))
        for a, b, c, L, _ in merged:
            if b - a + 1 < max(min_len, 2 * L):
                continue
            # extend into junctions so walls meet at centre lines
            a2, b2 = a, b
            ci = int(round(c))
            line = mask[ci] if horizontal else mask[:, ci]
            while a2 > 0 and line[int(a2) - 1] and a - a2 < t_hi:
                a2 -= 1
            while b2 < len(line) - 1 and line[int(b2) + 1] and b2 - b < t_hi:
                b2 += 1
            if horizontal:
                out.append((a2, c + 0.5, b2 + 1, c + 0.5, L))
            else:
                out.append((c + 0.5, a2, c + 0.5, b2 + 1, L))
    return out


# ----------------------------------------------------------------------------- driver
def measure(gray: Image.Image, *, wall_mask: np.ndarray | None = None, thin_mask: np.ndarray | None = None,
            px_per_m: float | None = None, deskew: bool = True) -> dict:
    """Measure one plan picture. `gray` is the page image ('L').

    For CAD inputs pass `wall_mask`/`thin_mask` (same size as `gray`) drawn from the layers, and
    `px_per_m` (page px per metre) when the file's units are known.
    Returns a JSON-able dict in page-image pixels.
    """
    W0, H0 = gray.size
    k = WORK_LONG_EDGE / max(W0, H0)
    k = max(1.0, min(3.0, k)) if max(W0, H0) < WORK_LONG_EDGE else max(0.5, k)
    angle = 0.0
    if wall_mask is None and deskew:
        gray, angle = straighten(gray)
    work = gray.resize((round(W0 * k), round(H0 * k)), Image.Resampling.LANCZOS) if k != 1 else gray
    g = np.asarray(work)
    H, W = g.shape
    diag = {"work_scale": round(k, 4), "deskew_deg": angle}

    if wall_mask is None:
        thr = int(min(200, max(70, otsu(g))))
        dark = g < thr
        n_open, info = wall_thickness(dark)
        t = max(3, info["thickness"])
        min_len = max(6 * t, int(0.03 * max(W, H)))
        walls = solid_walls(dark, n_open, min_len=min_len, t=t)
        # lighter strokes: thin lines (door arcs, window lines) and faint walls survive a lighter threshold
        light_thr = int(min(225, thr + 50))
        light = g < light_thr
        light_walls = solid_walls(light, n_open, min_len=min_len, t=t)
        faint = light_walls & ~dilate(walls, 3)          # walls drawn in a lighter grey (reported)
        walls = walls | light_walls
        walls = walls | seal_seams(walls, 2)
        thin = light & ~dilate(walls, 3)
        diag.update(threshold=thr, light_threshold=light_thr, faint_px=int(faint.sum()), **info)
    else:
        def fit(m):
            im = Image.fromarray((m * 255).astype(np.uint8)).resize((W, H), Image.Resampling.NEAREST)
            return np.asarray(im) > 127
        walls = fit(wall_mask)
        thin = fit(thin_mask) if thin_mask is not None else np.zeros_like(walls)
        faint = np.zeros_like(walls)
        _, info = wall_thickness(walls)
        t = max(3, info["thickness"])
        diag.update(**info)

    if not walls.any():
        return {"ok": False, "reason": "no_walls", "diag": diag, "rooms": [], "walls": [], "openings": [],
                "page": {"width": W0, "height": H0}}

    ppm = px_per_m * k if px_per_m else None
    door_max = int(1.4 * ppm) if ppm else int(0.09 * max(W, H))
    window_max = int(3.2 * ppm) if ppm else 4 * door_max
    closed, doors, wins, door_info = bridge_all(walls, thin, t, door_max, window_max, t_min=n_open_or(info))
    low_detail = int(thin.sum()) < 0.04 * int(walls.sum())
    unsure = np.zeros_like(walls)
    if low_detail:   # blurry / simplified drawing: door and window symbols can't be seen
        unsure = unsure_gaps(closed, t, door_max, window_max, t_min=n_open_or(info))
        closed = closed | unsure
    diag["low_detail"] = low_detail
    return finish(closed, walls, thin, doors, wins, unsure, faint, k=k, t=t, t_min=n_open_or(info), diag=diag,
                  page=(W0, H0), ppm=ppm, door_info=door_info)


def finish(closed, walls, thin, doors, wins, unsure, faint, *, k: float, t: int, t_min: int, diag: dict,
           page: tuple[int, int], ppm: float | None, door_info: list) -> dict:
    """Rooms, wall centre lines and openings from a closed wall mask (working pixels; k = work / page)."""
    H, W = closed.shape
    W0, H0 = page
    free = ~closed
    lab, n, counts, bbs = components(free)
    border = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]])).tolist())
    min_area = (0.8 * ppm * ppm) if ppm else MIN_ROOM_SHARE * W * H
    ys, xs = np.nonzero(walls)
    wb = (int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max()))
    inner_area = (wb[2] - wb[0]) * (wb[3] - wb[1])
    rooms = []
    room_lab = np.zeros_like(lab)
    for i in range(1, n + 1):
        if i in border or counts[i] < min_area or counts[i] > 0.7 * inner_area:
            continue
        x0, y0, x1, y1 = int(bbs[i, 0]), int(bbs[i, 1]), int(bbs[i, 2]) + 1, int(bbs[i, 3]) + 1
        m = lab[y0:y1, x0:x1] == i
        yy, xx = np.nonzero(m)
        yy, xx = yy + y0, xx + x0
        poly = trace(m)
        if len(poly) < 3:
            continue
        poly = square_up(simplify([(x + x0, y + y0) for x, y in poly], eps=max(1.0, 0.25 * t)), tol=max(1.5, 0.3 * t))
        rid = len(rooms) + 1
        room_lab[y0:y1, x0:x1][m] = rid
        rooms.append({"id": rid, "polygon": [[round(x / k, 1), round(y / k, 1)] for x, y in poly],
                      "area_px": round(float(counts[i]) / (k * k), 1),
                      "bbox": [round(x0 / k, 1), round(y0 / k, 1), round(x1 / k, 1), round(y1 / k, 1)],
                      "centroid": [round(float(xx.mean()) / k, 1), round(float(yy.mean()) / k, 1)],
                      "rect_fill": round(float(counts[i]) / ((x1 - x0) * (y1 - y0)), 3)})

    outside = np.isin(lab, np.array(sorted(border))) if border else np.zeros_like(walls)
    segs = wall_lines(closed, t_lo=max(2, int(0.5 * t_min)), t_hi=int(2.6 * t) + 2, min_len=max(2 * t, 12))
    walls_out = []
    for x1, y1, x2, y2, L in segs:
        ext = _is_exterior(outside, x1, y1, x2, y2, L)
        walls_out.append({"a": [round(x1 / k, 1), round(y1 / k, 1)], "b": [round(x2 / k, 1), round(y2 / k, 1)],
                          "thickness": round(L / k, 1), "exterior": ext,
                          "length_px": round(math.hypot(x2 - x1, y2 - y1) / k, 1)})

    openings = []
    for kind, m in (("door", doors), ("window", wins), ("opening", unsure)):
        for x0, y0, x1, y1 in _merge_pieces(m, gap=6):
            horiz = (x1 - x0) >= (y1 - y0)
            if max(x1 - x0, y1 - y0) < (2 * t if kind == "door" else 1.5 * t):
                continue        # too short to be a door or window: a jamb, a corner sliver
            det = {}
            if kind == "door":
                inside = [d for d in door_info if d["bbox"][0] >= x0 - 3 and d["bbox"][1] >= y0 - 3
                          and d["bbox"][2] <= x1 + 3 and d["bbox"][3] <= y1 + 3]
                det = max(inside, key=lambda d: d["evidence"], default={})
            horiz = (x1 - x0) >= (y1 - y0)
            cy, cx = (y0 + y1) / 2, (x0 + x1) / 2
            a = [x0 / k, cy / k] if horiz else [cx / k, y0 / k]
            b = [x1 / k, cy / k] if horiz else [cx / k, y1 / k]
            beside = _rooms_beside(room_lab, outside, x0, y0, x1, y1, horiz, t)
            if beside[0] is None and beside[1] is None:
                continue        # not between rooms or between a room and outside
            if beside[0] is not None and beside[0] == beside[1]:
                continue        # both sides the same room: furniture or a fixture, not an opening
            openings.append({"kind": kind, "a": [round(v, 1) for v in a], "b": [round(v, 1) for v in b],
                             "width_px": round(((x1 - x0) if horiz else (y1 - y0)) / k, 1),
                             "rooms": beside,
                             "evidence": det.get("evidence"), "leaves": det.get("leaves"), "hinge": det.get("hinge"),
                             "swing_side": det.get("side")})

    return {"ok": True, "diag": diag, "page": {"width": W0, "height": H0}, "wall_thickness_px": round(t / k, 1),
            "walls_bbox": [round(v / k, 1) for v in wb], "rooms": rooms, "walls": walls_out, "openings": openings,
            "_room_lab": room_lab, "_k": k, "_thin": thin, "_walls": walls, "_outside": outside,
            "_doors": doors, "_wins": wins, "_faint": faint, "_unsure": unsure, "_closed": closed}


def _merge_pieces(m: np.ndarray, gap: int) -> list:
    """Bounding boxes of an opening mask, joining collinear pieces split by a jamb or mullion line."""
    _, n, _, bb = components(m)
    boxes = [[int(bb[i, 0]), int(bb[i, 1]), int(bb[i, 2]) + 1, int(bb[i, 3]) + 1] for i in range(1, n + 1)]
    merged = True
    while merged:
        merged = False
        for i in range(len(boxes)):
            for j in range(i + 1, len(boxes)):
                a, b = boxes[i], boxes[j]
                ah, bh = (a[2] - a[0]) >= (a[3] - a[1]), (b[2] - b[0]) >= (b[3] - b[1])
                if ah != bh:
                    continue
                lo, hi = (1, 3) if ah else (0, 2)          # the across-the-wall span
                al, ar = (0, 2) if ah else (1, 3)          # the along-the-wall span
                overlap = min(a[hi], b[hi]) - max(a[lo], b[lo])
                gap_ = max(a[al], b[al]) - min(a[ar], b[ar])
                along_overlap = min(a[ar], b[ar]) - max(a[al], b[al])
                across_gap = max(a[lo], b[lo]) - min(a[hi], b[hi])
                collinear = overlap > 0.5 * min(a[hi] - a[lo], b[hi] - b[lo]) and gap_ <= gap
                parallel = (along_overlap > 0.5 * min(a[ar] - a[al], b[ar] - b[al]) and across_gap <= 2 * gap)
                if collinear or parallel:
                    boxes[i] = [min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3])]
                    del boxes[j]
                    merged = True
                    break
            if merged:
                break
    return [tuple(b) for b in boxes]


def n_open_or(info: dict) -> int:
    return int(info.get("opening") or 3)


def _is_exterior(outside: np.ndarray, x1, y1, x2, y2, L) -> bool:
    H, W = outside.shape
    mx, my = (x1 + x2) / 2, (y1 + y2) / 2
    off = L / 2 + 3
    pts = [(mx, my - off), (mx, my + off)] if abs(y1 - y2) < 1 else [(mx - off, my), (mx + off, my)]
    for x, y in pts:
        xi, yi = int(round(x)), int(round(y))
        if 0 <= xi < W and 0 <= yi < H and outside[yi, xi]:
            return True
    return False


def _rooms_beside(room_lab, outside, x0, y0, x1, y1, horiz, t) -> list:
    """Room ids (or 'outside') on the two sides of an opening."""
    H, W = room_lab.shape
    cx, cy = (x0 + x1) // 2, (y0 + y1) // 2
    off = int(t) + 4
    pts = [(cx, y0 - off), (cx, y1 + off)] if horiz else [(x0 - off, cy), (x1 + off, cy)]
    out = []
    for x, y in pts:
        if 0 <= x < W and 0 <= y < H:
            v = int(room_lab[y, x])
            out.append(v if v else ("outside" if outside[y, x] else None))
        else:
            out.append("outside")
    return out


def strip_private(geo: dict) -> dict:
    return {k: v for k, v in geo.items() if not k.startswith("_")}

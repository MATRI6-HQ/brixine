"""Structure check: do the walls, doors and windows of an AI image sit where the 3D view put them?

The browser sends an ID mask with each 3D view (one flat colour per class: wall, floor, ceiling, door,
window, furniture). The structure lines are the borders between two building classes: wall/floor,
wall/ceiling, the outline of every door and window. They don't include furniture outlines, which
the AI may change.

For each structure-line pixel we look for an edge in the AI image within a few pixels running the same
way (same orientation, within about 30 degrees). The score is the share of structure-line pixels found,
overall and for doors and windows on their own, so a moved or missing door is caught even when the
walls match. Plain numpy (no scipy on the server), about 30 ms per image.
"""
from __future__ import annotations

import io
from dataclasses import dataclass, field

import numpy as np
from PIL import Image

# class colours of the browser's ID mask (js/model3d/viewer.js CLASS_COLOR)
CLASSES = {"background": (0, 0, 0), "wall": (255, 0, 0), "floor": (0, 255, 0), "ceiling": (0, 0, 255),
           "door": (255, 255, 0), "window": (0, 255, 255), "furniture": (255, 0, 255)}
NAMES = list(CLASSES)                    # index = label
STRUCT = [1, 2, 3, 4, 5]                 # wall, floor, ceiling, door, window
DOOR, WINDOW = 4, 5
WORK_W = 384                             # the check runs at this width
BINS = 8                                 # orientation bins over 180 degrees
REACH = 3                                # px at WORK_W (~1% of the width) an edge may be off by
MIN_PX = 40                              # fewer door/window line pixels than this: not scored on their own


@dataclass
class Result:
    score: float                         # share of all structure lines found in the AI image
    doors: float | None
    windows: float | None
    passed: bool
    pixels: int
    reasons: list[str] = field(default_factory=list)
    overlay: bytes | None = None         # PNG: structure lines, green = found, red = missing
    skipped: bool = False                # too little of the building in view to compare

    def as_dict(self) -> dict:
        return {"score": round(self.score, 3), "doors": None if self.doors is None else round(self.doors, 3),
                "windows": None if self.windows is None else round(self.windows, 3), "passed": self.passed,
                "pixels": self.pixels, "reasons": self.reasons, "skipped": self.skipped}


def labels_from_mask(mask: Image.Image, size: tuple[int, int] | None = None) -> np.ndarray:
    """Mask image -> label per pixel (nearest class colour)."""
    if size:
        mask = mask.resize(size, Image.NEAREST)
    a = np.asarray(mask.convert("RGB"), dtype=np.int32)
    pal = np.array(list(CLASSES.values()), dtype=np.int32)
    d = ((a[:, :, None, :] - pal[None, None, :, :]) ** 2).sum(-1)
    return d.argmin(-1).astype(np.uint8)


def mask_purity(mask: Image.Image) -> float:
    """Share of mask pixels that are exactly one of the class colours (a real mask is ~1.0)."""
    small = mask.convert("RGB").resize((min(mask.width, 400), max(1, round(mask.height * min(mask.width, 400) / mask.width))), Image.NEAREST)
    a = np.asarray(small, dtype=np.int32)
    pal = np.array(list(CLASSES.values()), dtype=np.int32)
    exact = (a[:, :, None, :] == pal[None, None, :, :]).all(-1).any(-1)
    return float(exact.mean())


def _blur(a: np.ndarray, sigma: float) -> np.ndarray:
    r = max(1, int(3 * sigma))
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2)
    k /= k.sum()
    p = np.pad(a, ((r, r), (0, 0)), mode="edge")
    a = sum(k[i] * p[i:i + a.shape[0]] for i in range(2 * r + 1))
    p = np.pad(a, ((0, 0), (r, r)), mode="edge")
    return sum(k[i] * p[:, i:i + a.shape[1]] for i in range(2 * r + 1))


def _sobel(a: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    p = np.pad(a, 1, mode="edge")
    gx = (p[:-2, 2:] + 2 * p[1:-1, 2:] + p[2:, 2:]) - (p[:-2, :-2] + 2 * p[1:-1, :-2] + p[2:, :-2])
    gy = (p[2:, :-2] + 2 * p[2:, 1:-1] + p[2:, 2:]) - (p[:-2, :-2] + 2 * p[:-2, 1:-1] + p[:-2, 2:])
    return gx, gy


def _dilate(m: np.ndarray, r: int) -> np.ndarray:
    out = m.copy()
    h, w = m.shape
    p = np.pad(m, r)
    for dy in range(-r, r + 1):
        for dx in range(-r, r + 1):
            if dy * dy + dx * dx <= r * r + 1:
                out |= p[r + dy:r + dy + h, r + dx:r + dx + w]
    return out


def _bins(theta: np.ndarray) -> np.ndarray:
    return (np.floor((theta % np.pi) / np.pi * BINS).astype(np.int32)) % BINS


def structure_lines(lab: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """(line pixels, their orientation bin, which line pixels touch a door/window: 0 none, 4 door, 5 window)."""
    s = np.isin(lab, STRUCT)
    line = np.zeros(lab.shape, bool)
    kind = np.zeros(lab.shape, np.uint8)
    for a, b, sl_a, sl_b in (((slice(None), slice(1, None)), (slice(None), slice(None, -1)), None, None),
                             ((slice(1, None), slice(None)), (slice(None, -1), slice(None)), None, None)):
        la, lb = lab[a], lab[b]
        d = (la != lb) & s[a] & s[b]
        line[b] |= d
        for k in (DOOR, WINDOW):
            hit = d & ((la == k) | (lb == k))
            kind[b][hit] = k
    # orientation from the structure tensor of the class images (robust at corners)
    jxx = jxy = jyy = 0
    for c in STRUCT:
        gx, gy = _sobel(_blur((lab == c).astype(np.float32), 1.2))
        jxx, jxy, jyy = jxx + gx * gx, jxy + gx * gy, jyy + gy * gy
    theta = 0.5 * np.arctan2(2 * jxy, jxx - jyy)       # direction of the gradient (across the line)
    return line, _bins(theta), kind


def image_edges(img: Image.Image, size: tuple[int, int]) -> np.ndarray:
    """Per orientation bin, where the image has an edge (dilated by REACH, neighbouring bins allowed)."""
    g = np.asarray(img.convert("L").resize(size, Image.BILINEAR), dtype=np.float32) / 255.0
    gx, gy = _sobel(_blur(g, 1.0))
    mag = np.hypot(gx, gy)
    # a low bar: soft lines (cream wall on a white ceiling) count, and orientation keeps texture out
    edge = (mag > np.percentile(mag, 75)) & (mag > 0.03)
    b = _bins(np.arctan2(gy, gx))
    per = np.stack([_dilate(edge & (b == k), REACH) for k in range(BINS)])
    return per | np.roll(per, 1, 0) | np.roll(per, -1, 0)


# Calibrated on our own 3D views (no FLUX output was available): the same view blurred, recoloured or
# noisy scores 0.90+; a mirrored view or another room's view scores under 0.57 with doors/windows
# under 0.56; a 6% shift mostly fails. Env: BRIXINE_STRUCTURE_MIN, BRIXINE_STRUCTURE_MIN_OPENING.
DEFAULT_MIN, DEFAULT_MIN_OPENING = 0.65, 0.5


def check(mask_png: bytes, image: bytes, *, min_score: float = DEFAULT_MIN, min_opening: float = DEFAULT_MIN_OPENING, overlay: bool = True) -> Result:
    mask = Image.open(io.BytesIO(mask_png))
    img = Image.open(io.BytesIO(image))
    size = (WORK_W, max(1, round(WORK_W * mask.height / mask.width)))
    lab = labels_from_mask(mask, size)
    line, lbin, kind = structure_lines(lab)
    n = int(line.sum())
    if n < 200:   # almost no building in view (e.g. facing furniture): nothing to compare
        return Result(1.0, None, None, True, n, [], skipped=True)
    per = image_edges(img, size)
    ys, xs = np.nonzero(line)
    found = per[lbin[ys, xs], ys, xs]
    score = float(found.mean())

    def part(k):
        sel = kind[ys, xs] == k
        return float(found[sel].mean()) if sel.sum() >= MIN_PX else None

    doors, windows = part(DOOR), part(WINDOW)
    reasons = []
    if score < min_score:
        reasons.append(f"Only {score:.0%} of the wall, floor and ceiling lines match the 3D view.")
    if doors is not None and doors < min_opening:
        reasons.append(f"The doors don't line up with the 3D view ({doors:.0%} of their outline matches).")
    if windows is not None and windows < min_opening:
        reasons.append(f"The windows don't line up with the 3D view ({windows:.0%} of their outline matches).")
    png = None
    if overlay:
        rgba = np.zeros(lab.shape + (4,), np.uint8)
        rgba[ys[found], xs[found]] = (60, 200, 120, 255)
        rgba[ys[~found], xs[~found]] = (235, 70, 50, 255)
        out = io.BytesIO()
        Image.fromarray(rgba, "RGBA").save(out, "PNG", optimize=True)
        png = out.getvalue()
    return Result(score, doors, windows, not reasons, n, reasons, png)

"""Small 2D helpers for plans. Coordinates are page-image pixels, origin top-left.

The same maths lives in js/plan-editor/geometry.js so the editor shows exactly
what the server stores.
"""
from __future__ import annotations

import math
from typing import Iterable, Sequence

Point = Sequence[float]


def dist(a: Point, b: Point) -> float:
    return math.hypot(b[0] - a[0], b[1] - a[1])


def shoelace(poly: Iterable[Point]) -> float:
    pts = list(poly)
    if len(pts) < 3:
        return 0.0
    s = 0.0
    for i, p in enumerate(pts):
        q = pts[(i + 1) % len(pts)]
        s += p[0] * q[1] - q[0] * p[1]
    return abs(s) / 2.0


def project(p: Point, a: Point, b: Point) -> tuple[float, float]:
    """Return (t, distance) of point p projected on segment a-b, t clamped to [0, 1]."""
    dx, dy = b[0] - a[0], b[1] - a[1]
    L2 = dx * dx + dy * dy
    if L2 == 0:
        return 0.0, dist(p, a)
    t = max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2))
    q = (a[0] + t * dx, a[1] + t * dy)
    return t, dist(p, q)


def lerp(a: Point, b: Point, t: float) -> list[float]:
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]


AREA_UNIT = {"m": "m²", "mm": "m²", "ft": "ft²"}


def area_from_px(px2: float, scale: dict | None, units: str | None) -> float | None:
    """Pixel area -> real area (m² for metric plans, ft² for imperial). None without a scale."""
    ppu = (scale or {}).get("px_per_unit")
    if not ppu or not units:
        return None
    a = px2 / (ppu * ppu)
    if units == "mm":
        a /= 1_000_000
    return round(a, 2)


def opening_segment(plan: dict, o: dict) -> tuple[list[float], list[float]] | None:
    """Endpoints of a door/window. Attached openings follow their wall."""
    if o.get("wall_id"):
        w = next((w for w in plan.get("walls", []) if w["id"] == o["wall_id"]), None)
        if w:
            L = dist(w["a"], w["b"]) or 1
            half = (o.get("width") or 0) / 2 / L
            t = o.get("t", 0.5)
            return lerp(w["a"], w["b"], max(0, t - half)), lerp(w["a"], w["b"], min(1, t + half))
    if o.get("a") and o.get("b"):
        return list(o["a"]), list(o["b"])
    return None


def recompute_areas(plan: dict) -> dict:
    """Fill room.area / plan.area_unit from polygons and scale. Mutates and returns plan."""
    units = plan.get("units")
    plan["area_unit"] = AREA_UNIT.get(units or "", None)
    for r in plan.get("rooms", []):
        r["area"] = area_from_px(shoelace(r.get("polygon", [])), plan.get("scale"), units)
    return plan

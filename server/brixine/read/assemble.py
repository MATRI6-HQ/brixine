"""Measured geometry + text labels -> the canonical plan (brixine.plan/1).

Confidence here is evidence, not the AI's opinion of itself:
  walls     measured in the image or file
  rooms     closed by walls (measured); the name confidence comes from the label
  doors     how well the door symbol (leaf + swing arc) matched; CAD doors come from the door layer
  windows   two or more thin lines inside the wall line; CAD windows come from the glazing layer
  openings  a wall gap we closed without seeing what it is -> asked about
  scale     how many measured dimensions agree
"""
from __future__ import annotations

import math

from ..extract.normalize import _attach
from ..extract.schema import PLAN_SCHEMA_VERSION
from ..plans.geometry import recompute_areas, shoelace
from . import standards
from .measure import point_in_poly
from .text import parse_area, read_name, tidy

UNIT_PER_MM = {"mm": 1.0, "m": 0.001, "ft": 1 / 304.8}
MIN_ROOM_M2 = 1.0           # smaller closed shapes are fittings (a sink, a shaft symbol), not rooms


def _r(v: float) -> float:
    return round(float(v), 1)


def build(geo: dict, labels: list[dict], *, width: int, height: int, page: int, units: str | None,
          scale: dict, dimensions: list[dict], is_floor_plan: bool = True, source: str = "image",
          reader: dict | None = None, notes: list[str] | None = None) -> dict:
    """scale: {px_per_unit, source, confidence, basis, candidates} in `units`."""
    plan: dict = {
        "schema_version": PLAN_SCHEMA_VERSION,
        "image": {"width": width, "height": height, "page": page},
        "is_floor_plan": is_floor_plan,
        "units": units,
        "scale": scale,
        "north": {"angle_deg": None, "confidence": 0.0},
        "walls": [], "rooms": [], "openings": [], "dimensions": dimensions,
        "notes": list(notes or []), "answers": [], "warnings": [],
        "reader": reader or {},
    }
    ppu = scale.get("px_per_unit")
    px_per_m2 = None
    if ppu and units:
        px_per_m = ppu * {"mm": 1000, "m": 1, "ft": 3.28084}[units]
        px_per_m2 = px_per_m * px_per_m

    # ---- walls (pieces split by doors and windows are joined back into whole walls)
    for i, w in enumerate(merge_walls(geo.get("walls", []), 0.12 * max(width, height))):
        plan["walls"].append({"id": f"w{i + 1}", "a": [_r(w["a"][0]), _r(w["a"][1])], "b": [_r(w["b"][0]), _r(w["b"][1])],
                              "thickness": _r(max(1.0, w.get("thickness") or 1.0)), "exterior": bool(w.get("exterior")),
                              "confidence": 0.95 if source == "dxf" else 0.9})

    # ---- rooms, named from the labels inside them
    room_labels = [lb for lb in labels if lb["kind"] == "room"]
    area_labels = [lb for lb in labels if lb["kind"] == "area"]
    used: set[int] = set()
    small = 0
    for g in geo.get("rooms", []):
        poly = [[_r(x), _r(y)] for x, y in g["polygon"]]
        if px_per_m2 and shoelace(poly) / px_per_m2 < MIN_ROOM_M2:
            small += 1
            continue
        inside = [i for i, lb in enumerate(room_labels) if point_in_poly(lb["x"], lb["y"], poly)]
        used.update(inside)
        reads = [read_name(room_labels[i]["text"]) for i in inside]
        label_conf = min([room_labels[i].get("confidence", 0.9) for i in inside], default=0.0)
        if not reads:
            name, alts, nconf = "", [], 0.3
        elif len(reads) == 1:
            name, alts = reads[0]["name"], reads[0]["alternatives"]
            nconf = min(reads[0]["confidence"], label_conf)
        else:   # one closed space with several names: an open plan. We don't split it without walls.
            names = list(dict.fromkeys(r["name"] for r in reads))
            name, alts, nconf = " / ".join(names)[:80], names[:4], 0.55
            plan["notes"].append(f"One open space carries the names {', '.join(names)}. Brixine keeps it as one room "
                                 "because no wall separates them; you can split it in the editor.")
        la = None
        for lb in area_labels:
            if point_in_poly(lb["x"], lb["y"], poly):
                pa = parse_area(lb["text"])
                if pa:
                    la = pa[0]
        rid = f"r{len(plan['rooms']) + 1}"
        plan["rooms"].append({"id": rid, "name": name, "name_alternatives": alts, "polygon": poly,
                              "label_area": la, "area": None, "area_override": None,
                              "confidence": 0.9, "name_confidence": round(nconf, 3)})
    if small:
        plan["notes"].append(f"{small} small closed shape(s) under {MIN_ROOM_M2:g} m² (fittings such as a sink) were not counted as rooms.")

    # labels with no closed room around them: semi-open or open spaces (porch, sit-out, dirty kitchen)
    loose = [tidy(room_labels[i]["text"]) for i in range(len(room_labels)) if i not in used]
    loose = [n for n in dict.fromkeys(loose) if read_name(n)["is_room"]]
    if loose:
        plan["warnings"].append({
            "code": "not_enclosed", "level": "info", "target": {"type": "page"},
            "text": f"Labelled on the drawing but not closed by walls, so not measured: {', '.join(loose)}. "
                    "Draw them in the editor if you want them counted.",
            "source": "Brixine", "verified": True})

    # ---- openings
    n = 0
    for o in geo.get("openings", []):
        kind = o["kind"]
        if kind == "door":
            ev = o.get("evidence")
            conf = 0.95 if source == "dxf" else min(0.95, float(ev)) if ev is not None else 0.6
        elif kind == "window":
            conf = 0.95 if source == "dxf" else 0.85
        else:
            conf = 0.35
        n += 1
        raw = {"x1": o["a"][0], "y1": o["a"][1], "x2": o["b"][0], "y2": o["b"][1], "confidence": conf,
               "swing": "unknown"}
        item = _attach(plan["walls"], "door" if kind == "door" else "window", f"o{n}", raw, width, height)
        item["kind"] = kind
        plan["openings"].append(item)

    recompute_areas(plan)
    plan["warnings"] += standards.check(plan)
    return plan


def scale_in_units(px_per_mm: float | None, units: str | None) -> float | None:
    if not px_per_mm or not units:
        return None
    return round(px_per_mm / UNIT_PER_MM[units], 6)


def merge_walls(walls: list[dict], max_gap: float) -> list[dict]:
    """Join horizontal/vertical wall pieces that lie on one line with gaps up to max_gap (door/window gaps)."""
    hv, other = {"h": [], "v": []}, []
    for w in walls:
        (x1, y1), (x2, y2) = w["a"], w["b"]
        if abs(y1 - y2) <= 1:
            hv["h"].append([min(x1, x2), max(x1, x2), (y1 + y2) / 2, w])
        elif abs(x1 - x2) <= 1:
            hv["v"].append([min(y1, y2), max(y1, y2), (x1 + x2) / 2, w])
        else:
            other.append(w)
    out = []
    for axis, items in hv.items():
        items.sort(key=lambda s: (s[2], s[0]))
        groups: list[list] = []
        for s in items:
            tol = max(2.0, 0.5 * (s[3].get("thickness") or 2))
            g = next((g for g in groups if abs(g[2] - s[2]) <= tol and s[0] - g[1] <= max_gap and s[1] >= g[0] - max_gap), None)
            if g:
                g[0], g[1] = min(g[0], s[0]), max(g[1], s[1])
                g[3].append(s[3])
            else:
                groups.append([s[0], s[1], s[2], [s[3]]])
        for lo, hi, c, ws in groups:
            th = max(w.get("thickness") or 1 for w in ws)
            ext = any(w.get("exterior") for w in ws)
            a, b = ([lo, c], [hi, c]) if axis == "h" else ([c, lo], [c, hi])
            out.append({"a": a, "b": b, "thickness": th, "exterior": ext})
    return out + other

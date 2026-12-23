"""Checks against India's National Building Code (NBC 2016). Warnings only: nothing is blocked or changed.

Status of every rule (23 Dec 2026): the minimum values below are the ones widely quoted from
NBC 2016 (Part 3 "Development Control Rules and General Building Requirements"), but we have
NOT checked them against the official BIS text, and secondary sources disagree on the clause
numbers. Each rule therefore carries verified=False, and the warning says so. Local building
bye-laws (and IS 8888 for low-income housing) can set different values and take precedence.
"""
from __future__ import annotations

import math

from ..plans.geometry import opening_segment
from .text import name_key

SOURCE = "National Building Code of India 2016 (BIS), Part 3"
UNVERIFIED = "value as commonly quoted from NBC 2016; clause not yet checked against the official text"

# kind -> (min area m², min width m, label). Habitable rooms: one room in the home must be 9.5 m²,
# the others 7.5 m² (the 9.5 m² rule is applied to the largest habitable room only).
RULES = {
    "habitable_main": (9.5, 2.4, "the largest habitable room"),
    "habitable": (7.5, 2.1, "a habitable room"),
    "kitchen": (5.0, 1.8, "a kitchen"),
    "bath": (1.8, 1.2, "a bathroom"),
    "wc": (1.1, 0.9, "a WC"),
    "bath_wc": (2.8, 1.2, "a combined bathroom and WC"),
}
CORRIDOR_MIN_WIDTH = 1.0        # m, residential passage (same status: unverified)

# Door widths (clear opening, m). These are common Indian residential practice, often quoted
# alongside NBC 2016 (Part 3, and its accessibility annex for the 0.9 m door). We have NOT found
# them as requirements in the official text for homes, so they are advice only.
DOOR_SOURCE = "Common Indian residential practice (often quoted with NBC 2016)"
DOOR_UNVERIFIED = "typical value, not a requirement we could confirm in the official NBC 2016 text"
DOOR_RULES = {
    "entrance": (1.0, "the main entrance door"),
    "room": (0.9, "a room door"),
    "bath": (0.75, "a bathroom or WC door"),
}

HABITABLE = {"bedroom", "bed", "masterbedroom", "mbr", "mbed", "br", "guestroom", "childrenroom", "kidsroom",
             "living", "livingroom", "livingarea", "lr", "liv", "drawingroom", "drawing", "hall", "lounge",
             "family", "familyroom", "dining", "din", "dr", "diningarea", "study", "office"}
KITCHEN = {"kitchen", "kit", "k", "drykitchen", "wetkitchen", "dirtykitchen"}
BATH = {"bath", "bathroom", "bth", "ba"}
WC = {"wc", "toilet", "tlt", "powder", "pdr", "powderroom"}
BATH_WC = {"tb", "toiletbath", "commontoilet", "attachedtoilet"}


def room_kind(name: str) -> str | None:
    key, _ = name_key(name)
    if key in BATH_WC:
        return "bath_wc"
    if key in KITCHEN:
        return "kitchen"
    if key in BATH:
        return "bath"
    if key in WC:
        return "wc"
    if key in HABITABLE or any(h in key for h in ("bedroom", "living", "dining", "drawing")):
        return "habitable"
    return None


def _to_m(v: float, units: str | None) -> float | None:
    return {"mm": v / 1000, "m": v, "ft": v * 0.3048}.get(units or "")


def _width_m(room: dict, plan: dict) -> float | None:
    """Narrowest side of the room's box (in metres) for rectangular rooms; None if not rectangular or no scale."""
    ppu = (plan.get("scale") or {}).get("px_per_unit")
    if not ppu or len(room["polygon"]) != 4:     # only rectangles: a box isn't the width of an L shape
        return None
    xs = [p[0] for p in room["polygon"]]
    ys = [p[1] for p in room["polygon"]]
    w = min(max(xs) - min(xs), max(ys) - min(ys)) / ppu
    return _to_m(w, plan.get("units"))


def check(plan: dict) -> list[dict]:
    """Warnings for rooms below the minimums. Needs a scale; returns [] without one."""
    if not (plan.get("scale") or {}).get("px_per_unit") or plan.get("area_unit") not in ("m²", "ft²"):
        return []
    to_m2 = 1.0 if plan["area_unit"] == "m²" else 0.092903
    rooms = [(r, room_kind(r["name"]), (r.get("area_override") or r.get("area") or 0) * to_m2) for r in plan["rooms"]]
    habitable = [x for x in rooms if x[1] == "habitable"]
    main = max(habitable, key=lambda x: x[2])[0]["id"] if habitable else None
    out = []
    for r, kind, area in rooms:
        if not kind or area <= 0:
            continue
        rule = "habitable_main" if (kind == "habitable" and r["id"] == main) else kind
        min_area, min_width, label = RULES[rule]
        if area < min_area - 0.05:
            out.append(_warn("min_area", r, f"{r['name']} measures {area:.1f} m²; NBC 2016 asks at least {min_area} m² "
                                             f"for {label}.", min_area, area))
        w = _width_m(r, plan)
        if w is not None and w < min_width - 0.02:
            out.append(_warn("min_width", r, f"{r['name']} is {w:.2f} m wide; NBC 2016 asks at least {min_width} m "
                                             f"for {label}.", min_width, w))
    return out


def _warn(code: str, room: dict, text: str, required: float, measured: float) -> dict:
    return {"code": code, "level": "warning", "target": {"type": "room", "id": room["id"]}, "text": text,
            "required": required, "measured": round(measured, 2), "source": SOURCE, "verified": False,
            "note": UNVERIFIED}


# ---------------------------------------------------------------- doors
def _inside(pt, poly) -> bool:
    x, y, hit = pt[0], pt[1], False
    for i in range(len(poly)):
        (x1, y1), (x2, y2) = poly[i][:2], poly[i - 1][:2]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / ((y2 - y1) or 1e-12) + x1:
            hit = not hit
    return hit


def _door_sides(plan: dict, door: dict, seg, wall: dict | None) -> list[dict | None]:
    """The room on each side of a door (None = outside / no room)."""
    (ax, ay), (bx, by) = seg
    L = math.hypot(bx - ax, by - ay) or 1
    nx, ny = -(by - ay) / L, (bx - ax) / L
    cx, cy = (ax + bx) / 2, (ay + by) / 2
    off = (wall or {}).get("thickness", 0) / 2 + max(L * 0.35, 4)
    sides = []
    for s in (1, -1):
        p = (cx + nx * off * s, cy + ny * off * s)
        sides.append(next((r for r in plan["rooms"] if len(r["polygon"]) >= 3 and _inside(p, r["polygon"])), None))
    return sides


def door_kind(plan: dict, door: dict) -> str | None:
    seg = opening_segment(plan, door)
    if not seg:
        return None
    wall = next((w for w in plan["walls"] if w["id"] == door.get("wall_id")), None)
    sides = _door_sides(plan, door, seg, wall)
    kinds = [room_kind(r["name"]) if r else None for r in sides]
    if any(k in ("bath", "wc", "bath_wc") for k in kinds):
        return "bath"
    outside = sides.count(None)
    return "room" if outside == 0 else "entrance" if outside == 1 else None


def check_doors(plan: dict) -> list[dict]:
    """Doors narrower than the usual widths. Needs a scale. The widest outside door counts as the entrance."""
    if not (plan.get("scale") or {}).get("px_per_unit") or plan.get("units") not in ("m", "mm", "ft"):
        return []
    ppu = plan["scale"]["px_per_unit"]
    doors = []
    for o in plan["openings"]:
        if o.get("kind") != "door":
            continue
        k = door_kind(plan, o)
        w = _to_m((o.get("width") or 0) / ppu, plan["units"])
        if k and w:
            doors.append((o, k, w))
    entrances = [d for d in doors if d[1] == "entrance"]
    main = max(entrances, key=lambda d: d[2])[0]["id"] if entrances else None
    out = []
    for o, k, w in doors:
        rule = k if (k != "entrance" or o["id"] == main) else "room"   # other outside doors: room-door width
        need, label = DOOR_RULES[rule]
        if w < need - 0.02:
            out.append({"code": "door_width", "level": "warning", "target": {"type": "opening", "id": o["id"]},
                        "text": f"A door is {w:.2f} m wide; {need:.2f} m is usual for {label}.",
                        "required": need, "measured": round(w, 2), "source": DOOR_SOURCE, "verified": False,
                        "note": DOOR_UNVERIFIED})
    return out


CHECK_CODES = {"min_area", "min_width", "door_width"}


def check_all(plan: dict) -> list[dict]:
    return check(plan) + check_doors(plan)


def refresh_warnings(plan: dict) -> dict:
    """Replace the plan's size and door warnings with ones computed from its current geometry."""
    keep = [w for w in plan.get("warnings") or [] if isinstance(w, dict) and w.get("code") not in CHECK_CODES]
    plan["warnings"] = keep + check_all(plan)
    return plan

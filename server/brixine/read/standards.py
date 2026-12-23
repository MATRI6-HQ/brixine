"""Checks against India's National Building Code (NBC 2016). Warnings only: nothing is blocked or changed.

Status of every rule (23 Dec 2026): the minimum values below are the ones widely quoted from
NBC 2016 (Part 3 "Development Control Rules and General Building Requirements"), but we have
NOT checked them against the official BIS text, and secondary sources disagree on the clause
numbers. Each rule therefore carries verified=False, and the warning says so. Local building
bye-laws (and IS 8888 for low-income housing) can set different values and take precedence.
"""
from __future__ import annotations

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

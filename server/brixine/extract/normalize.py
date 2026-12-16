"""Turn validated model output (+ ingest hints) into the canonical plan ("brixine.plan/1")."""
from __future__ import annotations

import statistics

from ..plans.geometry import dist, project, recompute_areas
from .schema import PLAN_SCHEMA_VERSION

MIN_WALL_PX = 4


def _clamp(v: float, hi: int) -> float:
    return round(max(0.0, min(float(hi), float(v))), 1)


def _pt(x, y, W, H):
    return [_clamp(x, W), _clamp(y, H)]


def _conf(v) -> float:
    return round(max(0.0, min(1.0, float(v))), 3)


def scale_from_dimensions(dims: list[dict]) -> list[dict]:
    """One px-per-unit candidate per dimension string that has a number and two endpoints."""
    out = []
    for d in dims:
        L = dist(d["a"], d["b"])
        if d.get("value") and d["value"] > 0 and L > 10:
            out.append({"dimension_id": d["id"], "text": d.get("text", ""), "unit": d.get("unit"),
                        "px_per_unit": round(L / d["value"], 4)})
    return out


def spread(cands: list[dict]) -> float:
    vals = [c["px_per_unit"] for c in cands]
    if len(vals) < 2:
        return 0.0
    med = statistics.median(vals)
    return max(abs(v - med) / med for v in vals)


def normalize(raw: dict, *, width: int, height: int, page: int = 0, hints: dict | None = None) -> dict:
    W, H = width, height
    hints = hints or {}
    plan: dict = {
        "schema_version": PLAN_SCHEMA_VERSION,
        "image": {"width": W, "height": H, "page": page},
        "is_floor_plan": bool(raw.get("is_floor_plan", True)),
        "units": None if raw.get("units") in (None, "unknown") else raw["units"],
        "scale": {"px_per_unit": None, "source": None, "confidence": 0.0, "basis": "", "candidates": []},
        "north": {"angle_deg": raw.get("north", {}).get("angle_deg"),
                  "confidence": _conf(raw.get("north", {}).get("confidence", 0))},
        "walls": [], "rooms": [], "openings": [], "dimensions": [],
        "notes": [raw["notes"]] if raw.get("notes") else [],
        "answers": [],
    }

    for i, w in enumerate(raw.get("walls", [])):
        a, b = _pt(w["x1"], w["y1"], W, H), _pt(w["x2"], w["y2"], W, H)
        if dist(a, b) < MIN_WALL_PX:
            continue
        plan["walls"].append({"id": f"w{i + 1}", "a": a, "b": b, "thickness": round(max(1.0, float(w.get("thickness") or 6)), 1),
                              "exterior": bool(w.get("exterior")), "confidence": _conf(w["confidence"])})

    for i, r in enumerate(raw.get("rooms", [])):
        poly = [_pt(x, y, W, H) for x, y in r["polygon"]]
        if len(poly) < 3:
            continue
        plan["rooms"].append({
            "id": f"r{i + 1}", "name": (r.get("name") or "").strip()[:80],
            "name_alternatives": [n.strip() for n in r.get("name_alternatives", []) if n.strip()][:4],
            "polygon": poly, "label_area": r.get("label_area"), "area": None, "area_override": None,
            "confidence": _conf(r["confidence"]), "name_confidence": _conf(r.get("name_confidence", r["confidence"])),
        })

    for i, d in enumerate(raw.get("dimensions", [])):
        plan["dimensions"].append({"id": f"d{i + 1}", "a": _pt(d["x1"], d["y1"], W, H), "b": _pt(d["x2"], d["y2"], W, H),
                                   "text": d.get("text", ""), "value": d.get("value"),
                                   "unit": None if d.get("unit") == "unknown" else d.get("unit")})

    n = 0
    for kind, items in (("door", raw.get("doors", [])), ("window", raw.get("windows", []))):
        for o in items:
            n += 1
            plan["openings"].append(_attach(plan["walls"], kind, f"o{n}", o, W, H))

    _resolve_scale(plan, raw, hints)
    return recompute_areas(plan)


def _attach(walls: list[dict], kind: str, oid: str, o: dict, W: int, H: int) -> dict:
    a, b = _pt(o["x1"], o["y1"], W, H), _pt(o["x2"], o["y2"], W, H)
    mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
    width = round(dist(a, b), 1)
    best, best_d, best_t = None, 1e9, 0.5
    for w in walls:
        t, d = project(mid, w["a"], w["b"])
        if d < best_d:
            best, best_d, best_t = w, d, t
    item = {"id": oid, "kind": kind, "width": width, "confidence": _conf(o["confidence"]),
            "swing": o.get("swing", "unknown") if kind == "door" else "unknown"}
    if best and best_d <= max(14.0, best["thickness"] * 1.5):
        item.update(wall_id=best["id"], t=round(best_t, 4), a=None, b=None)
    else:
        item.update(wall_id=None, t=None, a=a, b=b)
    return item


def _resolve_scale(plan: dict, raw: dict, hints: dict) -> None:
    s = plan["scale"]
    dxf = hints.get("scale")  # exact scale from a DXF drawing
    if dxf and dxf.get("px_per_unit"):
        s.update(px_per_unit=dxf["px_per_unit"], source="dxf", confidence=1.0, basis="Read from the CAD file units")
        plan["units"] = dxf.get("units") or plan["units"]
        return
    cands = scale_from_dimensions(plan["dimensions"])
    s["candidates"] = cands
    model_scale = raw.get("scale", {})
    if cands:
        med = statistics.median(c["px_per_unit"] for c in cands)
        agree = 1.0 - min(1.0, spread(cands) * 4)  # 25 % spread -> 0 confidence
        s.update(px_per_unit=round(med, 4), source="dimensions", confidence=round(0.6 + 0.4 * agree, 3) if len(cands) > 1 else 0.75,
                 basis=f"From {len(cands)} dimension{'s' if len(cands) > 1 else ''} on the drawing")
        if not plan["units"]:
            units = {c["unit"] for c in cands if c.get("unit")}
            if len(units) == 1:
                plan["units"] = units.pop()
    elif model_scale.get("px_per_unit"):
        s.update(px_per_unit=round(float(model_scale["px_per_unit"]), 4), source="model",
                 confidence=_conf(model_scale.get("confidence", 0)), basis=model_scale.get("basis", "")[:200])

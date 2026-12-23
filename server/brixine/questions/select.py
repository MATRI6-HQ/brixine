"""Decide which questions (if any) to ask about an extracted plan.

Policy: ask ONLY when something can't be inferred AND it materially changes the result.
Every candidate gets an impact score; we keep those above the confidence threshold's
cut, rank by impact and keep at most `cap` (default 5). Elements that are uncertain
but didn't make the cut are flagged so the editor can highlight them for review.
"""
from __future__ import annotations

from ..extract.normalize import spread
from ..plans.geometry import dist, opening_segment, shoelace

# How much each kind of uncertainty matters to the final plan (0-1).
WEIGHT = {
    "not_floor_plan": 1.0,   # wrong page: everything downstream is wrong
    "scale": 0.95,           # every size and area depends on it
    "scale_conflict": 0.9,
    "units": 0.85,
    "area_conflict": 0.7,
    "room_name": 0.6,
    "wall": 0.55,
    "opening": 0.45,
}
KIND_ORDER = list(WEIGHT)
AREA_CONFLICT_RATIO = 0.15   # written vs measured area differ by more than 15 %
SCALE_CONFLICT_SPREAD = 0.08  # dimensions disagree by more than 8 %
VAGUE_NAMES = {"", "room", "?", "unknown", "space", "area"}
# Common plan abbreviations (Indian / UK / US drafting), offered first as quick answers.
ABBREVIATIONS = {
    "ut": "Utility", "util": "Utility", "wc": "Toilet", "t": "Toilet", "tlt": "Toilet", "bth": "Bath", "ba": "Bath",
    "kit": "Kitchen", "k": "Kitchen", "dr": "Dining", "din": "Dining", "lr": "Living", "liv": "Living",
    "br": "Bedroom", "bed": "Bedroom", "mbr": "Master bedroom", "bal": "Balcony", "blc": "Balcony",
    "st": "Store", "str": "Store", "pdr": "Powder room", "dress": "Dressing", "lob": "Lobby", "pass": "Passage",
}


def expand_abbreviation(name: str) -> str | None:
    key = "".join(c for c in name.lower() if c.isalpha())
    return ABBREVIATIONS.get(key)


def _fmt(v: float) -> str:
    return f"{v:.2f}".rstrip("0").rstrip(".")


def _bbox_region(points: list) -> dict:
    return {"type": "polygon", "points": points}


def _seg_region(a, b) -> dict:
    return {"type": "segment", "points": [a, b]}


def _guess_lengths(px: float, plan: dict) -> list[dict]:
    """Quick answers for 'how long is this wall?' from typical building sizes (no model call).

    Assume the whole drawing is a home 8-20 m across; offer three round lengths.
    """
    W = plan["image"]["width"]
    out, seen = [], set()
    for across_m in (10, 14, 18):
        m = round(px / W * across_m * 2) / 2  # nearest 0.5 m
        if m >= 1 and m not in seen:
            seen.add(m)
            out.append({"label": f"{_fmt(m)} m", "value": f"{_fmt(m)} m"})
    out.append({"label": "Not sure", "value": "skip"})
    return out


def candidates(plan: dict, threshold: float = 0.7) -> list[dict]:
    W, H = plan["image"]["width"], plan["image"]["height"]
    page_area = float(W * H) or 1.0
    walls = plan.get("walls", [])
    total_wall = sum(dist(w["a"], w["b"]) for w in walls) or 1.0
    scale, units = plan.get("scale") or {}, plan.get("units")
    has_scale = bool(scale.get("px_per_unit")) and scale.get("confidence", 0) >= threshold
    out: list[dict] = []

    def add(kind, prompt, options, *, uncertainty=1.0, extent=1.0, region=None, target=None, free_text=True, placeholder=""):
        out.append({
            "kind": kind, "prompt": prompt, "options": options, "free_text": free_text, "placeholder": placeholder,
            "region": region or {"type": "page"}, "target": target or {},
            "impact": round(WEIGHT[kind] * max(0.0, min(1.0, uncertainty)) * (0.5 + 0.5 * max(0.0, min(1.0, extent))), 4),
        })

    if plan.get("is_floor_plan") is False:
        add("not_floor_plan", "This page doesn't look like a floor plan. Is it the right page?",
            [{"label": "Yes, it's the floor plan", "value": "yes"}, {"label": "No, use another page", "value": "other_page"}],
            free_text=False)

    # --- scale and units -------------------------------------------------------
    cands = scale.get("candidates") or []
    if cands and spread(cands) > SCALE_CONFLICT_SPREAD and scale.get("source") == "dimensions":
        add("scale_conflict", "Some dimensions on the drawing disagree with each other. Which one is correct?",
            [{"label": c["text"] or c["dimension_id"], "value": c["dimension_id"]} for c in cands[:4]],
            uncertainty=min(1.0, spread(cands) * 3),
            region={"type": "segments", "points": [[d["a"], d["b"]] for d in plan.get("dimensions", [])
                                                    if d["id"] in {c["dimension_id"] for c in cands[:4]}]},
            placeholder="Or type a correct length, e.g. 3.6 m")
    elif not has_scale and walls:
        ref = max(walls, key=lambda w: dist(w["a"], w["b"]))
        px = dist(ref["a"], ref["b"])
        add("scale", "There's no scale on this plan. How long is the highlighted wall?", _guess_lengths(px, plan),
            uncertainty=1.0 - scale.get("confidence", 0.0), region=_seg_region(ref["a"], ref["b"]),
            target={"type": "wall", "id": ref["id"]}, placeholder="e.g. 4.2 m or 13'6\"")
    if scale.get("px_per_unit") and not units:
        add("units", "Are the measurements on this plan in metres, millimetres or feet?",
            [{"label": "Metres", "value": "m"}, {"label": "Millimetres", "value": "mm"}, {"label": "Feet", "value": "ft"}],
            free_text=False)

    # --- rooms -----------------------------------------------------------------
    for r in plan.get("rooms", []):
        share = shoelace(r["polygon"]) / page_area
        nconf = r.get("name_confidence", r["confidence"])
        vague = r["name"].strip().lower() in VAGUE_NAMES
        if nconf < threshold or vague:
            alts = [n for n in [expand_abbreviation(r["name"]), r["name"], *r.get("name_alternatives", [])]
                    if n and n.lower() not in VAGUE_NAMES]
            opts = [{"label": n, "value": n} for n in dict.fromkeys(alts)][:4]
            label = f"labelled “{r['name']}”" if r["name"] and not vague else "with no clear label"
            add("room_name", f"What is the highlighted room {label}?",
                opts or [{"label": n, "value": n} for n in ("Bedroom", "Kitchen", "Bathroom", "Store")],
                uncertainty=1.0 if vague else 1.0 - nconf, extent=min(1.0, share * 6),
                region=_bbox_region(r["polygon"]), target={"type": "room", "id": r["id"]}, placeholder="Room name")
        if has_scale and units and r.get("label_area") and r.get("area"):
            diff = abs(r["area"] - r["label_area"]) / r["label_area"]
            if diff > AREA_CONFLICT_RATIO:
                u = plan.get("area_unit") or ""
                add("area_conflict",
                    f"{r['name'] or 'This room'} is written as {_fmt(r['label_area'])} {u} but measures {_fmt(r['area'])} {u}. Which is right?",
                    [{"label": f"Written: {_fmt(r['label_area'])} {u}", "value": "written"},
                     {"label": f"Measured: {_fmt(r['area'])} {u}", "value": "measured"}],
                    uncertainty=min(1.0, diff * 2), extent=min(1.0, share * 6), region=_bbox_region(r["polygon"]),
                    target={"type": "room", "id": r["id"]}, free_text=False)

    # --- walls and openings ----------------------------------------------------
    for w in walls:
        if w["confidence"] < threshold:
            add("wall", "Is the highlighted line a wall?",
                [{"label": "Yes, it's a wall", "value": "keep"}, {"label": "No, remove it", "value": "remove"}],
                uncertainty=1.0 - w["confidence"], extent=min(1.0, dist(w["a"], w["b"]) / total_wall * 8),
                region=_seg_region(w["a"], w["b"]), target={"type": "wall", "id": w["id"]}, free_text=False)
    for o in plan.get("openings", []):
        if o["confidence"] < threshold:
            seg = opening_segment(plan, o)
            read_as = (f"We read it as a {o['kind']}." if o["kind"] in ("door", "window")
                       else "The drawing doesn't show which it is.")
            add("opening", f"Is the highlighted opening a door or a window? {read_as}",
                [{"label": "Door", "value": "door"}, {"label": "Window", "value": "window"},
                 {"label": "Neither, remove it", "value": "remove"}],
                uncertainty=1.0 - o["confidence"], extent=0.4,
                region=_seg_region(*seg) if seg else None, target={"type": "opening", "id": o["id"]}, free_text=False)
    return out


def select_questions(plan: dict, threshold: float = 0.7, cap: int = 5) -> list[dict]:
    """Rank candidates by impact and keep the top `cap`. Flags the rest on the plan."""
    ranked = sorted(candidates(plan, threshold),
                    key=lambda q: (-q["impact"], KIND_ORDER.index(q["kind"]), q["target"].get("id", "")))
    chosen = ranked[:max(0, cap)]
    for i, q in enumerate(chosen):
        q["rank"] = i + 1
    flag_uncertain(plan, threshold)
    return chosen


def flag_uncertain(plan: dict, threshold: float) -> None:
    """Mark every low-confidence element so the editor can show it as 'please check'."""
    for group in ("walls", "rooms", "openings"):
        for x in plan.get(group, []):
            c = x.get("name_confidence", x["confidence"]) if group == "rooms" else x["confidence"]
            x["flag"] = min(c, x["confidence"]) < threshold

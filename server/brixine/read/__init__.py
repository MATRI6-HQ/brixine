"""Plan reader v2: code measures the geometry, the AI only reads text.

    DXF / DWG     walls, doors, windows and text from the file's layers; exact scale from its units. No AI.
    vector PDF    text (with positions) from the file; walls and rooms measured on the rendered page. No AI.
    image / scan  walls and rooms measured in the image; the AI reads the printed labels only.

Scale comes from the dimension numbers matched to dimension lines measured in code. Anything we
can't confirm (no scale, one unchecked dimension, unclear names, gaps we couldn't identify) is
flagged and asked about; nothing is filled in by guessing.
"""
from __future__ import annotations

import io
import time
from dataclasses import dataclass, field

import numpy as np
from PIL import Image

from . import assemble, labels as labels_mod, measure
from .text import classify

READER_VERSION = "v2"


@dataclass
class Reading:
    plan: dict
    raw: dict
    attempts: int
    duration_ms: int
    ai_used: bool
    attempt_errors: list = field(default_factory=list)


def file_labels(hints: dict) -> list[dict]:
    """Text from a PDF or CAD file (exact text and position), in the labels format."""
    out = []
    for t in hints.get("texts") or []:
        text = " ".join(str(t.get("text", "")).split())
        if text:
            out.append({"text": text, "kind": classify(text), "x": float(t["x"]), "y": float(t["y"]),
                        "confidence": 0.98, "source": "file"})
    return out


def _units(dims: list[dict], ai_units: str | None) -> str | None:
    seen = {d["unit"] for d in dims if d.get("unit") in ("mm", "m", "ft")}
    if len(seen) == 1:
        return seen.pop()
    return ai_units


def read_page(provider, *, image_png: bytes, width: int, height: int, hints: dict, geometry: dict,
              file_sha256: str = "", page: int = 0) -> Reading:
    t0 = time.monotonic()
    source = hints.get("source") or "none"
    is_cad = source == "dxf"
    texts = file_labels(hints)
    ai_used, attempts, errors, ai = False, 1, [], {}
    notes: list[str] = []
    if not texts and not is_cad:
        ai = labels_mod.read_labels(provider, image_png, width, height, file_sha256=file_sha256, page=page)
        texts, ai_used, attempts, errors = ai["labels"], True, ai["attempts"], ai["attempt_errors"]
        notes += ai["notes"]
        # the AI reads text well but places it roughly: move each label onto the printed text near it
        gray0 = np.asarray(Image.open(io.BytesIO(image_png)).convert("L"))
        measure.snap_labels(texts, measure.text_blobs(gray0), width, height)
    # a floor plan has walls we can measure; a cover page or a photo of text doesn't
    is_plan = bool(ai.get("is_floor_plan", True)) and bool(geometry.get("ok")) and bool(geometry.get("rooms"))

    # ---- scale
    dims: list[dict] = []
    if is_cad and (hints.get("scale") or {}).get("px_per_unit"):
        units = hints["scale"].get("units")
        scale = {"px_per_unit": hints["scale"]["px_per_unit"], "source": "dxf", "confidence": 1.0,
                 "basis": "Read from the CAD file's units", "candidates": []}
    else:
        gray = np.asarray(Image.open(io.BytesIO(image_png)).convert("L"))
        hint_units = ai.get("units") if ai else None
        dims, cands = measure.dimension_candidates(gray, texts, hint_units, geometry.get("walls_bbox"))
        cands += measure.size_label_candidates(texts, geometry.get("rooms", []), geometry.get("wall_thickness_px") or 0)
        units = _units(dims, hint_units)
        res = measure.resolve(cands)
        ppu = assemble.scale_in_units(res["px_per_mm"], units)
        scale = {"px_per_unit": ppu, "source": "dimensions" if ppu else None,
                 "confidence": res["confidence"] if ppu else 0.0, "basis": res["basis"],
                 "candidates": [{"dimension_id": c["dimension_id"] or f"size-{c.get('room', '')}", "text": c["text"],
                                 "unit": c["unit"], "px_per_unit": round(c["px_per_mm"] / assemble.UNIT_PER_MM[units], 6)}
                                for c in cands] if units else []}
        if dims and not units:
            notes.append("The dimension numbers have no units and we couldn't tell whether they are mm, m or feet.")

    if not geometry.get("ok"):
        notes.append("We couldn't find the walls on this page. Check that it is the floor plan, or upload a clearer file.")
    elif not geometry.get("rooms"):
        notes.append("We found walls but no closed rooms. The drawing may be too faint or blurry to read reliably.")
    if geometry.get("diag", {}).get("low_detail"):
        notes.append("The drawing is too blurry to tell doors from windows, so those gaps are marked for you to check.")

    reader = {"version": READER_VERSION, "source": "cad" if is_cad else ("file-text" if texts and not ai_used else "image"),
              "ai_used": ai_used, "prompt": labels_mod.PROMPT_VERSION if ai_used else None,
              "geometry": {k: v for k, v in (geometry.get("diag") or {}).items() if k != "stroke_hist"}}
    plan = assemble.build(geometry, texts, width=width, height=height, page=page, units=units, scale=scale,
                          dimensions=dims, is_floor_plan=is_plan, source="dxf" if is_cad else "image",
                          reader=reader, notes=notes)
    raw = {"reader": READER_VERSION, "labels": texts, "ai": ai.get("raw") if ai else None}
    return Reading(plan, raw, attempts, int((time.monotonic() - t0) * 1000), ai_used, errors)

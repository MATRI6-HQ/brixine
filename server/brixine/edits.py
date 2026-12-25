"""Step 08: edit by typing. An edit changes one finished image locally:

  - the words are checked first: a request to move, remove, add or resize a wall, door or window (or a
    room) is never sent to the AI; the person is sent to step 03 (or 04 for ceiling height);
  - the parts allowed to change come from the words (or the person's own choice of areas) and are cut
    from the image's ID mask: white = may change, black = kept. After the AI answers, the server pastes
    the kept parts back from the source pixel for pixel, so nothing outside the mask can drift;
  - the result goes through the same structure check as a new image (one retry, then a warning).

Each edit is a new render row (kind "edit") whose parent is the image it changed: history, undo and
"back to original" are just moves along that chain. The rules live in data/design.json ("edit"), shared
with the browser.
"""
from __future__ import annotations

import io
import re
import unicodedata

import numpy as np
from PIL import Image, ImageFilter

from . import design
from .images import check as structure
from .store import Store, StoreError

AREA_IDS = ("floor", "wall", "ceiling", "furniture", "door", "window", "lighting")
MIN_AREA = 0.004          # share of the image an area must cover to be edited
GROW_PX = 5               # the editable area reaches this far past each part (shadows, edges)
MAX_CHAIN = 30            # edits on top of edits


class EditError(StoreError):
    pass


def rules() -> dict:
    return design.data()["edit"]


def _rx(s: str) -> re.Pattern:
    return re.compile(s, re.I)


def clean_text(text) -> str:
    if not isinstance(text, str):
        raise EditError("Type what to change, for example \"Warmer lights\".", 400, "bad_edit")
    t = "".join(" " if unicodedata.category(c)[0] == "C" else c for c in text)
    t = re.sub(r"\s+", " ", t).strip()
    if len(t) < 3:
        raise EditError("Type what to change, for example \"Warmer lights\".", 400, "bad_edit")
    if len(t) > rules()["max_len"]:
        raise EditError(f"Please keep it under {rules()['max_len']} characters.", 400, "bad_edit")
    return t


def structural(text: str) -> int | None:
    """The step that owns the change (3 or 4) when the words ask to change the building, else None."""
    for r in rules()["structural"]:
        if _rx(r["re"]).search(text):
            return int(r["go"])
    return None


def guess_areas(text: str) -> list[str]:
    found: list[str] = []
    for w in rules()["words"]:
        if _rx(w["re"]).search(text):
            for a in w["areas"]:
                if a not in found:
                    found.append(a)
    return [a for a in AREA_IDS if a in found]


def hint(text: str) -> dict | None:
    for h in rules()["hints"]:
        if _rx(h["re"]).search(text):
            return h
    return None


def edit_mask(mask_png: bytes, areas: list[str]) -> tuple[bytes, float]:
    """White where the areas are in the ID mask (grown a little), black elsewhere. Returns (PNG, share)."""
    m = Image.open(io.BytesIO(mask_png))
    if "lighting" in areas:
        return _png_l(np.full((m.height, m.width), 255, np.uint8)), 1.0
    lab = structure.labels_from_mask(m)
    want = {structure.NAMES.index(c) for a in rules()["areas"] if a["id"] in areas for c in a["classes"] if c in structure.NAMES}
    sel = np.isin(lab, list(want))
    share = float(sel.mean())
    if share > 0:
        sel = structure._dilate(sel, GROW_PX)
    return _png_l(sel.astype(np.uint8) * 255), share


def _png_l(a: np.ndarray) -> bytes:
    out = io.BytesIO()
    Image.fromarray(a, "L").save(out, "PNG", optimize=True)
    return out.getvalue()


def paste_back(source: bytes, result: bytes, mask_png: bytes) -> bytes:
    """Keep the source outside the editable area: only white parts of the mask may differ."""
    src = Image.open(io.BytesIO(source)).convert("RGB")
    res = Image.open(io.BytesIO(result)).convert("RGB")
    if res.size != src.size:
        res = res.resize(src.size, Image.LANCZOS)
    m = Image.open(io.BytesIO(mask_png)).convert("L")
    if m.size != src.size:
        m = m.resize(src.size, Image.NEAREST)
    if m.getextrema() == (255, 255):
        out_im = res
    else:
        out_im = Image.composite(res, src, m.filter(ImageFilter.GaussianBlur(2)))
    out = io.BytesIO()
    out_im.save(out, "JPEG", quality=90)
    return out.getvalue()


def chain(store: Store, r: dict, limit: int = MAX_CHAIN + 2) -> list[dict]:
    """The image and its parents, nearest first."""
    out, seen = [r], {r["id"]}
    while out[-1].get("parent_id") and len(out) < limit:
        p = store.get("renders", out[-1]["parent_id"])
        if not p or p["id"] in seen:
            break
        out.append(p)
        seen.add(p["id"])
    return out


def prepare(store: Store, s, pid: str, body: dict, version: dict):
    """Check an edit request and build what the provider needs. Raises before any limit is claimed or any
    AI is called. Returns (parent, text, areas, source_jpg, edit_mask_png, id_mask_png, view_jpg)."""
    text = clean_text(body.get("text"))
    go = structural(text)
    if go:
        raise EditError(rules()["structural_text"][str(go)], 422, "structural" if go == 3 else "structural_height")
    pid_ = body.get("parent_id")
    parent = store.get("renders", pid_) if isinstance(pid_, str) and len(pid_) == 36 else None
    if not parent or parent.get("project_id") != pid:
        raise EditError("That image was not found.", 404, "not_found")
    if parent.get("status") != "done" or not parent.get("result_path"):
        raise EditError("That image is not finished yet.", 409, "not_ready")
    if parent.get("plan_version_id") != version["id"]:
        raise EditError("This image was made from an older version of the plan. Make a new image of the room in step 07 to edit it.", 409, "old_plan")
    if len(chain(store, parent)) > MAX_CHAIN:
        raise EditError("This image has been edited many times. Go back to an earlier version or make a new image.", 409, "too_many_edits")

    areas = body.get("areas")
    if areas is None:
        areas = guess_areas(text)
    if not isinstance(areas, list) or len(areas) > len(AREA_IDS) or not all(a in AREA_IDS for a in areas):
        raise EditError("Invalid areas.", 400, "bad_edit")
    areas = [a for a in AREA_IDS if a in areas]
    if not areas:
        raise EditError("Pick which parts may change (floor, walls, furniture…), or name them in your words.", 400, "no_area")

    id_mask = store.get_object(parent["mask_path"])
    view = store.get_object(parent["view_path"])
    em, share = edit_mask(id_mask, areas)
    if share < MIN_AREA:
        names = ", ".join(a["label"].lower() for a in rules()["areas"] if a["id"] in areas)
        raise EditError(f"There is too little of the {names} in this view to edit. Pick another part, or another view in step 07.", 400, "area_not_in_view")
    w, h = Image.open(io.BytesIO(id_mask)).size
    src = Image.open(io.BytesIO(store.get_object(parent["result_path"]))).convert("RGB")
    if src.size != (w, h):
        src = src.resize((w, h), Image.LANCZOS)
    buf = io.BytesIO()
    src.save(buf, "JPEG", quality=92)
    return parent, text, areas, buf.getvalue(), em, id_mask, view


def prompt(parent: dict, text: str, areas: list[str], style_id: str | None) -> str:
    st = design.styles().get(style_id or "") or {}
    room = parent.get("room_name") or "room"
    from .renders import room_word
    names = [a["label"].lower() for a in rules()["areas"] if a["id"] in areas and a["id"] != "lighting"]
    parts = [f"Edit this photorealistic interior visualisation of a {room_word(room)} in an Indian home.",
             f"Requested change: {text}."]
    if "lighting" in areas:
        parts.append("Change the lighting and the light it casts" + (f", and the {', '.join(names)}" if names else "")
                     + "; keep every object, material, colour and the room's shape exactly as they are.")
    else:
        parts.append(f"Change only the {', '.join(names)}, inside the white area of the mask. Everything else stays exactly as it is.")
    h = hint(text)
    if h:
        parts.append(f"Colour: {h['name']} ({h['hex']}).")
    parts.append("Do not move, add or remove walls, doors or windows; keep the camera and the perspective.")
    if st:
        parts.append(f"Keep the {st['name']} style.")
    parts.append("Photorealistic, natural materials, no people, no text, no watermark.")
    return " ".join(parts)

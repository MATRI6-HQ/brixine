"""Steps 07-08: AI room images as jobs, sized for a small server.

    submit   one request: checks the upload, makes the render row (one per request key, so a double click
             or a refresh never pays twice), claims one unit of the daily image limit, starts the provider
             job and returns at once.
    advance  each short status request: takes a lease on the row (one worker at a time), polls the
             provider once, and when the image is ready saves it to private storage and runs the
             structure check. A failed check is retried once (claiming again: retries count); after
             that the image is kept with a clear "may not match the plan" warning. Nothing is hidden.

Rows are written only through the store's render_* calls (Postgres functions that need the server
secret); browsers can read their own rows but never write them.
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import io
import json
import logging
import re
import time
import uuid
from datetime import datetime, timezone

from PIL import Image, UnidentifiedImageError

from . import design
from .config import Settings
from .images import check as structure
from .images.provider import ProviderError
from .store import Store, StoreError
from .workspace import ID_RE, WorkspaceError, camera as clean_camera

RENDER_PRIVACY_VERSION = "2026-12-25"   # privacy.html section on Black Forest Labs; bump when it changes
MAX_UPLOAD = 4 * 1024 * 1024            # per image, after base64 decoding
MIN_W, MAX_W, MIN_H, MAX_H = 640, 1600, 480, 1200
MAX_ATTEMPTS = 2                        # first try + one retry
JOB_TIMEOUT = 15 * 60                   # s; a job still pending after this is given up
LEASE_S = 40
NONCE_RE = re.compile(r"^[A-Za-z0-9-]{1,40}$")
ACTIVE = ("queued", "rendering", "retrying")
ROOM_WORDS = {"living": "living and dining room", "bedroom": "bedroom", "kitchen": "kitchen", "bath": "bathroom",
              "utility": "utility room", "passage": "passage", "dining": "dining room", "balcony": "balcony",
              "study": "study", "pooja": "pooja room", "store": "store room"}
LIST_COLUMNS = ("id,project_id,plan_version_id,plan_version,room_id,room_name,kind,parent_id,status,style,edit_text,"
                "camera,view_path,mask_path,result_path,overlay_path,provider,model,attempts,cost_usd,check_result,"
                "mismatch,error,error_code,created_at,updated_at")


class RenderError(StoreError):
    pass


def _now() -> float:
    return time.time()


def _ts(s: str | None) -> float:
    try:
        return datetime.fromisoformat(str(s).replace("Z", "+00:00")).timestamp()
    except (TypeError, ValueError):
        return 0.0


# ----------------------------------------------------------------------------- uploads
def decode_image(data_url, what: str, kinds: tuple[str, ...]) -> Image.Image:
    """A browser data URL -> a checked PIL image (type, size and dimensions)."""
    if not isinstance(data_url, str) or len(data_url) > MAX_UPLOAD * 4 // 3 + 100:
        raise RenderError(f"The {what} is missing or too large.", 400, "bad_image")
    m = re.fullmatch(r"data:image/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)", data_url)
    if not m:
        raise RenderError(f"The {what} must be a PNG, JPEG or WebP image.", 400, "bad_image")
    try:
        raw = base64.b64decode(m.group(2), validate=False)
    except (binascii.Error, ValueError):
        raise RenderError(f"The {what} could not be read.", 400, "bad_image") from None
    if len(raw) > MAX_UPLOAD:
        raise RenderError(f"The {what} is larger than 4 MB.", 413, "bad_image")
    try:
        im = Image.open(io.BytesIO(raw))
        fmt = (im.format or "").upper()
        if fmt not in kinds:
            raise RenderError(f"The {what} must be {' or '.join(kinds)}.", 400, "bad_image")
        if not (MIN_W <= im.width <= MAX_W and MIN_H <= im.height <= MAX_H):
            raise RenderError(f"The {what} must be between {MIN_W}×{MIN_H} and {MAX_W}×{MAX_H} pixels.", 400, "bad_image")
        im.load()
    except RenderError:
        raise
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError, ValueError):
        raise RenderError(f"The {what} is not a valid image.", 400, "bad_image") from None
    return im


def _jpeg(im: Image.Image, q: int = 90) -> bytes:
    out = io.BytesIO()
    im.convert("RGB").save(out, "JPEG", quality=q, optimize=True)   # re-encoded: no metadata kept
    return out.getvalue()


def _png(im: Image.Image) -> bytes:
    out = io.BytesIO()
    im.save(out, "PNG", optimize=True)
    return out.getvalue()


def checked_pair(view_url, mask_url) -> tuple[bytes, bytes, tuple[int, int]]:
    view = decode_image(view_url, "3D view", ("JPEG", "PNG", "WEBP"))
    mask = decode_image(mask_url, "ID mask", ("PNG",))
    if view.size != mask.size:
        raise RenderError("The 3D view and its ID mask must be the same size.", 400, "bad_image")
    ar = view.width / view.height
    if not 1.15 <= ar <= 1.8:
        raise RenderError("The 3D view must be a landscape picture (about 4:3).", 400, "bad_image")
    if structure.mask_purity(mask) < 0.9:
        raise RenderError("The ID mask is not a 3D view mask.", 400, "bad_image")
    # snap the mask to the exact class colours so later checks and edit masks are clean
    lab = structure.labels_from_mask(mask)
    import numpy as np
    pal = np.array(list(structure.CLASSES.values()), dtype=np.uint8)
    clean = Image.fromarray(pal[lab], "RGB")
    return _jpeg(view), _png(clean), view.size


# ----------------------------------------------------------------------------- prompts (server text only)
def room_word(name: str) -> str:
    n = (name or "").lower()
    for k, w in ROOM_WORDS.items():
        if k in n:
            return w
    if "hall" in n or "drawing" in n or "lounge" in n:
        return "living room"
    if "toilet" in n or "wc" in n or "wash" in n:
        return "bathroom"
    return "room"


def build_prompt(room_name: str, style_id: str | None, answers: dict) -> str:
    st = design.styles().get(style_id or "") or next(iter(design.styles().values()))
    lab = design.label
    a = answers or {}
    parts = [
        f"Photorealistic interior visualisation of a {room_word(room_name)} in an Indian home, made from the input 3D view.",
        "Keep the exact camera, perspective and room proportions. Every wall, floor edge, ceiling edge, door and window "
        "stays exactly where it is in the input image, with the same size and shape. Do not add, remove or move any wall, door or window.",
        f"Style: {st['prompt']}.",
        "Palette: " + ", ".join(f"{c['name']} ({c['hex']})" for c in st["palette"]) + ".",
        "Materials: " + ", ".join(st["materials"]) + f". Lighting: {st['lighting']['text']}.",
    ]
    who = []
    if a.get("buyer"):
        who.append(f"for {lab('buyer', a['buyer']).lower()}")
    if a.get("budget"):
        who.append(f"{lab('budget', a['budget']).lower()} budget")
    place = a.get("place") or {}
    if place.get("climate"):
        city = re.sub(r"[^A-Za-z .,'-]", "", place.get("city") or "")[:60].strip()
        who.append(f"{lab('place', place['climate']).lower()} climate" + (f" ({city})" if city else ""))
    if who:
        parts.append("Designed " + ", ".join(who) + ".")
    for qid, word in (("colours", "Colours"), ("materials", "Preferred materials"), ("mood", "Mood"), ("musts", "Include")):
        if a.get(qid):
            parts.append(f"{word}: " + ", ".join(lab(qid, x).lower() for x in a[qid]) + ".")
    notes = " ".join(str(a.get("notes") or "").split())[:300]
    if notes:
        parts.append(f"Designer's note: {notes}")
    parts.append("Replace the plain 3D materials and furniture with real ones in this style. Natural daylight through the "
                 "windows. No people, no text, no logos, no watermark.")
    return " ".join(parts)[:3800]


def request_key(*parts) -> str:
    return hashlib.sha256(json.dumps(parts, sort_keys=True, separators=(",", ":"), default=str).encode()).hexdigest()


# ----------------------------------------------------------------------------- views for the browser
def render_view(store: Store, r: dict, urls: dict | None = None) -> dict:
    out = {k: r.get(k) for k in LIST_COLUMNS.split(",")}
    out.pop("view_path"), out.pop("mask_path"), out.pop("result_path"), out.pop("overlay_path")
    u = urls if urls is not None else store.object_urls([p for p in (r.get("view_path"), r.get("mask_path"), r.get("result_path"), r.get("overlay_path")) if p])
    out["view_url"] = u.get(r.get("view_path")) if r.get("view_path") else None
    out["result_url"] = u.get(r.get("result_path")) if r.get("result_path") else None
    out["overlay_url"] = u.get(r.get("overlay_path")) if r.get("overlay_path") else None
    out["mask_url"] = u.get(r.get("mask_path")) if r.get("mask_path") and r.get("status") == "done" else None
    out["label"] = "AI visualisation"
    return out


def list_renders(store: Store, pid: str) -> list[dict]:
    try:
        rows = store.select("renders", order="created_at", desc=True, limit=300, project_id=pid, columns=LIST_COLUMNS)
    except StoreError as e:
        if e.code == "schema_missing":   # migration not run yet
            return []
        raise
    paths = [p for r in rows for p in (r.get("view_path"), r.get("result_path"), r.get("overlay_path")) if p]
    paths += [r["mask_path"] for r in rows if r.get("mask_path") and r.get("status") == "done"]
    urls = store.object_urls(paths) if paths else {}
    return [render_view(store, r, urls) for r in rows]


# ----------------------------------------------------------------------------- submit
def submit(store: Store, s: Settings, provider, pid: str, body: dict, claim, *, workspace: dict, project: dict,
           version: dict) -> tuple[dict, bool]:
    """Start one AI image. Returns (render view, created). `claim()` takes one unit of the daily limit
    and raises when it is used up or can't be checked."""
    if (workspace or {}).get("render_consent") != RENDER_PRIVACY_VERSION:
        raise RenderError("Please read and accept the note on AI images first.", 428, "consent_needed")
    kind = body.get("kind", "render")
    if kind not in ("render", "edit"):
        raise RenderError("Invalid image kind.", 400, "bad_request")
    nonce = body.get("nonce") or ""
    if nonce and not NONCE_RE.match(str(nonce)):
        raise RenderError("Invalid request.", 400, "bad_request")
    if body.get("plan_version_id") != version["id"]:
        raise RenderError("The plan was confirmed again since this page loaded. Reload to make images of the new version.", 409, "plan_changed")
    parent = edit_text = areas = None
    if kind == "edit":
        from . import edits
        parent, edit_text, areas, image_bytes, edit_mask, mask_bytes, view_bytes = edits.prepare(store, s, pid, body, version)
        room_id = parent["room_id"]
    else:
        room_id = body.get("room_id")
    room = next((r for r in version["plan"].get("rooms", []) if r.get("id") == room_id), None) if isinstance(room_id, str) and ID_RE.match(room_id) else None
    if not room:
        raise RenderError("That room is not in the confirmed plan.", 400, "bad_room")
    answers = (workspace.get("survey") or {}).get("answers") or {}

    if kind == "edit":
        style_id = parent.get("style")
        cam = parent.get("camera") or {}
        prompt = edits.prompt(parent, edit_text, areas, style_id)
        key = request_key("edit", version["id"], parent["id"], edit_text.lower(), areas, nonce)
    else:
        style_id = body.get("style") or ((workspace.get("style") or {}).get("picked"))
        if style_id not in design.styles():
            raise RenderError("Pick a style in step 06 first.", 400, "no_style")
        try:
            cam = clean_camera(body.get("camera"))
        except WorkspaceError as e:
            raise RenderError(str(e), 400, "bad_camera") from None
        view_bytes, mask_bytes, _ = checked_pair(body.get("view"), body.get("mask"))
        image_bytes, edit_mask = view_bytes, None
        prompt = build_prompt(room["name"], style_id, answers)
        key = request_key("render", version["id"], room_id, cam, style_id, answers, nonce)

    rid = str(uuid.uuid4())
    base = f"{store.owner}/{pid}/renders/{rid}"
    row = {"id": rid, "project_id": pid, "plan_version_id": version["id"], "plan_version": version["version"],
           "room_id": room_id, "room_name": str(room.get("name") or "")[:80], "kind": kind,
           "parent_id": parent["id"] if parent else None, "request_key": key, "status": "queued", "style": style_id,
           "prompt": prompt, "edit_text": edit_text, "camera": cam, "view_path": f"{base}/view.jpg",
           "mask_path": f"{base}/mask.png", "provider": provider.name, "model": provider.model, "attempts": 0,
           "cost_usd": 0, "job": {}, "check_result": {"attempts": []}, "mismatch": None}
    if kind == "edit":
        row["check_result"].update({"source": parent.get("result_path"), "areas": areas})
    saved, created = store.render_create(s.server_secret, row)
    if not created:
        return render_view(store, saved), False     # same request again: no new job, no new cost

    try:
        store.put_object(row["view_path"], view_bytes, "image/jpeg")
        store.put_object(row["mask_path"], mask_bytes, "image/png")
        if kind == "edit":
            store.put_object(f"{base}/source.jpg", image_bytes, "image/jpeg")
            store.put_object(f"{base}/edit-mask.png", edit_mask, "image/png")
    except StoreError:
        saved = store.render_update(s.server_secret, rid, {"status": "failed", "error": "Couldn't save the 3D view. Please try again.", "error_code": "store_error"})
        return render_view(store, saved), True
    saved = _start_attempt(store, s, provider, saved, claim, image_bytes, edit_mask, retry=False)
    return render_view(store, saved), True


def _start_attempt(store, s, provider, row, claim, image: bytes, edit_mask: bytes | None, retry: bool) -> dict:
    """Claim one unit and start a provider job. The claim comes first: no unit, no job."""
    try:
        claim()
    except StoreError as e:
        if retry:   # keep the first image, with its warning
            return None
        return store.render_update(s.server_secret, row["id"], {"status": "failed", "error": e.message[:300], "error_code": e.code})
    attempt = int(row.get("attempts") or 0) + 1
    prompt = row["prompt"] if not retry else row["prompt"] + " IMPORTANT: match the lines of the input image exactly; the walls, doors and windows must line up with it."
    try:
        job = provider.submit(prompt, image, edit_mask, attempt=attempt)
    except ProviderError as e:
        logging.warning("image submit failed render=%s attempt=%d code=%s", row["id"], attempt, e.code)
        if retry:
            return None
        return store.render_update(s.server_secret, row["id"], {"status": "failed", "attempts": attempt, "error": e.message[:300],
                                                                  "error_code": e.code})
    cost = round(float(row.get("cost_usd") or 0) + job.cost_usd, 4)
    log_cost(s, row, attempt, provider, job.cost_usd)
    return store.render_update(s.server_secret, row["id"], {
        "status": "retrying" if retry else "rendering", "attempts": attempt, "job": {**job.ref, "submitted": _now()},
        "cost_usd": cost, "lease_until": None})


def log_cost(s: Settings, row: dict, attempt: int, provider, cost: float) -> None:
    logging.info("image job render=%s kind=%s attempt=%d provider=%s cost_usd=%.4f", row["id"], row.get("kind"), attempt, provider.name, cost)
    if s.store == "local":
        try:
            p = s.data_dir / "image_costs.jsonl"
            p.parent.mkdir(parents=True, exist_ok=True)
            with p.open("a", encoding="utf-8") as f:
                f.write(json.dumps({"at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "render": row["id"],
                                    "kind": row.get("kind"), "attempt": attempt, "provider": provider.name, "cost_usd": cost}) + "\n")
        except OSError:
            pass


# ----------------------------------------------------------------------------- advance (status checks)
def advance(store: Store, s: Settings, provider, rid: str, claim) -> dict:
    row = store.get("renders", rid)
    if not row:
        raise RenderError("Image not found. It may have been deleted, or it belongs to another account.", 404, "not_found")
    if row["status"] not in ACTIVE:
        return render_view(store, row)
    leased = store.render_lease(s.server_secret, rid, LEASE_S)
    if not leased:                     # another status request is working on it
        return render_view(store, row)
    try:
        row = _step(store, s, provider, leased, claim)
    except Exception:
        store.render_update(s.server_secret, rid, {"lease_until": None})
        raise
    return render_view(store, row)


def _step(store, s, provider, row, claim) -> dict:
    sec, rid = s.server_secret, row["id"]
    job = row.get("job") or {}
    if row["status"] == "queued":
        if _now() - _ts(row.get("created_at")) > 90:   # the submit request died before starting a job
            return store.render_update(sec, rid, {"status": "failed", "error": "This image was interrupted. Please make it again.",
                                                  "error_code": "interrupted", "lease_until": None})
        return store.render_update(sec, rid, {"lease_until": None})
    if job.get("mock") != (provider.name == "mock"):
        return store.render_update(sec, rid, {"status": "failed", "error": "The image service changed. Please make this image again.",
                                              "error_code": "provider_changed", "lease_until": None})
    view = store.get_object(row["view_path"]) if provider.name == "mock" else None
    if row["kind"] == "edit" and provider.name == "mock":
        view = store.get_object(row["view_path"].rsplit("/", 1)[0] + "/source.jpg")
    p = provider.poll(job, view)
    if p.state == "pending":
        if _now() - float(job.get("submitted") or 0) > JOB_TIMEOUT:
            return _finish_or_fail(store, s, row, "The image service took too long. Please try again.", "timeout")
        return store.render_update(sec, rid, {"lease_until": None})
    if p.state == "failed":
        return _finish_or_fail(store, s, row, p.message, p.code)

    try:
        img = p.image if p.image is not None else provider.fetch(p.url)
        im = Image.open(io.BytesIO(img))
        im.load()
        if im.width * im.height > 20_000_000:
            raise ValueError
        result = _jpeg(im, 88)
    except (ProviderError, OSError, ValueError, UnidentifiedImageError):
        return _finish_or_fail(store, s, row, "The finished image could not be downloaded.", "fetch_failed")
    attempt = int(row.get("attempts") or 1)
    base = row["view_path"].rsplit("/", 1)[0]
    if row["kind"] == "edit":   # only the editable area may change: the rest comes back from the source
        from . import edits
        result = edits.paste_back(store.get_object(f"{base}/source.jpg"), result, store.get_object(f"{base}/edit-mask.png"))
    rpath, opath = f"{base}/result-{attempt}.jpg", f"{base}/check-{attempt}.png"
    mask = store.get_object(row["mask_path"])
    # the AI image may come back at another size; compare at the 3D view's shape
    res = structure.check(mask, result, min_score=s.structure_min, min_opening=s.structure_min_opening)
    store.put_object(rpath, result, "image/jpeg")
    if res.overlay:
        store.put_object(opath, res.overlay, "image/png")
    cr = dict(row.get("check_result") or {})
    tries = list(cr.get("attempts") or []) + [{**res.as_dict(), "attempt": attempt, "result_path": rpath, "overlay_path": opath}]
    cr["attempts"] = tries
    if res.passed:
        return store.render_update(sec, rid, {"status": "done", "result_path": rpath, "overlay_path": opath, "check_result": {**cr, **res.as_dict()},
                                              "mismatch": False, "lease_until": None, "error": None, "error_code": None})
    if attempt < MAX_ATTEMPTS:
        store.render_update(sec, rid, {"check_result": cr, "result_path": rpath, "overlay_path": opath})
        row = {**row, "check_result": cr, "result_path": rpath, "overlay_path": opath}
        image = store.get_object(row["view_path"]) if row["kind"] == "render" else store.get_object(f"{base}/source.jpg")
        edit_mask = store.get_object(f"{base}/edit-mask.png") if row["kind"] == "edit" else None
        started = _start_attempt(store, s, provider, row, claim, image, edit_mask, retry=True)
        if started:
            return started
        cr["note"] = "Not retried: today's image limit is used up, or the image service was busy."
    best = max(tries, key=lambda t: t["score"])
    return store.render_update(sec, rid, {"status": "done", "result_path": best["result_path"], "overlay_path": best["overlay_path"],
                                          "check_result": {**cr, **{k: best.get(k) for k in ("score", "doors", "windows", "passed", "pixels", "reasons", "skipped")}},
                                          "mismatch": True, "lease_until": None})


def _finish_or_fail(store, s, row, message: str, code: str) -> dict:
    """A retry that failed keeps the first image (with its warning); a first try that failed is failed."""
    cr = dict(row.get("check_result") or {})
    tries = cr.get("attempts") or []
    if tries:
        best = max(tries, key=lambda t: t["score"])
        cr["note"] = f"The retry failed: {message}"
        return store.render_update(s.server_secret, row["id"], {
            "status": "done", "result_path": best["result_path"], "overlay_path": best["overlay_path"], "mismatch": not best["passed"],
            "check_result": {**cr, **{k: best.get(k) for k in ("score", "doors", "windows", "passed", "pixels", "reasons", "skipped")}}, "lease_until": None})
    return store.render_update(s.server_secret, row["id"], {"status": "failed", "error": message[:300], "error_code": code, "lease_until": None})

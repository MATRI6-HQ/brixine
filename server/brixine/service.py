"""The plan pipeline: upload -> ingest -> extract -> questions -> confirm.

Every function takes a Store bound to the signed-in user, so ownership is enforced by
the store (row level security on Supabase, an owner check locally).
"""
from __future__ import annotations

import hashlib
import uuid

from .config import Settings
from .extract import ExtractionError, run_extraction
from .extract.providers.base import VisionProvider, VisionRequest
from .ingest import IngestError, check_upload, ext_of, sandbox
from .plans.versions import SnapshotError, plan_hash, prepare, prepare_draft
from .questions.apply import apply_answer
from .questions.select import candidates, select_questions
from .read import read_page
from .read.labels import LabelsError
from .store import Store, StoreError
from . import renders

CONTENT_TYPES = {"pdf": "application/pdf", "png": "image/png", "jpg": "image/jpeg", "dxf": "application/dxf",
                 "dwg": "application/acad"}


class NotFound(StoreError):
    def __init__(self, what: str):
        super().__init__(f"{what} not found. It may have been deleted, or it belongs to another account.", 404, "not_found")


# ----------------------------------------------------------------------------- reads
def _project(store: Store, pid: str, name: str | None = None) -> dict:
    p = store.get("projects", pid)
    if p:
        return p
    if store.kind == "local":  # demo-mode projects live in the browser; mirror them on first touch
        return store.insert("projects", {"id": pid, "name": (name or "Untitled project")[:120], "status": "uploaded", "step": 1})
    raise NotFound("Project")


def _file(store: Store, fid: str) -> dict:
    f = store.get("plan_files", fid)
    if not f:
        raise NotFound("Plan file")
    return f


def file_view(store: Store, f: dict) -> dict:
    pages = []
    for pg in f.get("pages") or []:
        pages.append({**pg, "url": store.object_url(pg["path"])})
    return {k: f.get(k) for k in ("id", "file_name", "file_type", "size_bytes", "status", "error", "error_code",
                                   "page_count", "selected_page", "warnings", "created_at", "kind")} | {"pages": pages}


def project_state(store: Store, pid: str, name: str | None = None, file_id: str | None = None) -> dict:
    p = _project(store, pid, name)
    files = store.select("plan_files", order="created_at", desc=True, project_id=pid,
                         columns="id,file_name,file_type,size_bytes,status,error,error_code,page_count,selected_page,warnings,created_at,kind,pages")
    active = next((f for f in files if not file_id or f["id"] == file_id), None)
    if file_id and not active:
        raise NotFound("Plan file")
    extraction = questions = None
    if active:
        ex = store.select("plan_extractions", order="created_at", desc=True, file_id=active["id"], page=active.get("selected_page") or 0, limit=1,
                          columns="id,file_id,page,status,provider,model,attempts,duration_ms,plan,error,created_at")
        if ex:
            extraction = _extraction_view(ex[0])
            questions = store.select("plan_questions", order="rank", extraction_id=ex[0]["id"])
    versions = store.select("plan_versions", order="version", desc=True, project_id=pid,
                            columns="id,version,plan_hash,created_at")
    latest = store.get("plan_versions", versions[0]["id"]) if versions else None
    d = store.get_draft(pid)
    draft = {k: d.get(k) for k in ("plan", "base_extraction_id", "base_version", "updated_at")} if d else None
    ws = store.get_workspace(pid)
    return {
        "project": {k: p.get(k) for k in ("id", "name", "status", "step", "property_type", "location", "created_at", "current_plan_version")},
        "files": [file_view(store, f) if f is active else file_view(store, {**f, "pages": []}) for f in files],
        "active_file_id": active["id"] if active else None,
        "extraction": extraction,
        "questions": questions or [],
        "versions": [{k: v[k] for k in ("id", "version", "plan_hash", "created_at")} for v in versions],
        "latest_version": latest,
        "draft": draft,
        "workspace": (ws or {}).get("data") or {},
        "workspace_updated_at": (ws or {}).get("updated_at"),
        "renders": renders.list_renders(store, pid) if versions else [],
    }


def _extraction_view(ex: dict) -> dict:
    return {k: ex.get(k) for k in ("id", "file_id", "page", "status", "provider", "model", "attempts", "duration_ms",
                                    "plan", "error", "created_at")}


# ----------------------------------------------------------------------------- phase 1
def upload_file(store: Store, s: Settings, pid: str, name: str, data: bytes, project_name: str | None = None) -> dict:
    _project(store, pid, project_name)
    ext = check_upload(name, len(data), s.max_file_bytes)
    fid = str(uuid.uuid4())
    path = f"{store.owner}/{pid}/{fid}.{ext}"
    row = store.insert("plan_files", {
        "project_id": pid, "file_name": name[:255], "file_type": ext, "size_bytes": len(data),
        "id": fid, "path": path, "status": "uploaded", "sha256": hashlib.sha256(data).hexdigest(),
    })
    store.put_object(path, data, CONTENT_TYPES.get(ext, "application/octet-stream"))
    return ingest_file(store, s, row["id"], data=data)


def ingest_file(store: Store, s: Settings, fid: str, data: bytes | None = None) -> dict:
    f = _file(store, fid)
    store.update("plan_files", fid, {"status": "ingesting", "error": None, "error_code": None})
    try:
        if data is None:
            data = store.get_object(f["path"])
        # Decoders run in a separate, time- and memory-limited process (ingest/sandbox.py).
        res = sandbox.run(data, f["file_name"], max_bytes=s.max_file_bytes, long_edge=s.page_long_edge,
                          max_pages=s.max_pdf_pages, dwg_kind=s.dwg_kind, dwg_tool=s.dwg_path,
                          max_pixels=s.max_image_pixels, max_entities=s.max_dxf_entities, timeout=s.ingest_timeout,
                          memory_mb=s.ingest_memory_mb, concurrency=s.ingest_concurrency)
    except IngestError as e:
        if e.code == "busy":   # not the file's fault: leave it ready to retry
            store.update("plan_files", fid, {"status": "uploaded"})
            raise
        f = store.update("plan_files", fid, {"status": "failed", "error": e.message, "error_code": e.code})
        return file_view(store, f)
    pages = []
    for pg in res.pages:
        path = f"{store.owner}/{f['project_id']}/{fid}/page-{pg.index + 1}.png"
        store.put_object(path, pg.png, "image/png")
        pages.append({"index": pg.index, "path": path, "width": pg.width, "height": pg.height, "score": round(pg.score, 1)})
    f = store.update("plan_files", fid, {
        "status": "ingested", "kind": res.kind, "pages": pages, "page_count": res.page_count, "hints": res.hints,
        "warnings": res.warnings, "selected_page": res.selected_page,
        "sha256": f.get("sha256") or hashlib.sha256(data).hexdigest(),
    })
    _set_project(store, f["project_id"], "ingested", 1)
    return file_view(store, f)


def select_page(store: Store, fid: str, page: int) -> dict:
    f = _file(store, fid)
    if not any(pg["index"] == page for pg in f.get("pages") or []):
        raise StoreError("That page doesn't exist in this file.", 400, "bad_page")
    return file_view(store, store.update("plan_files", fid, {"selected_page": page}))


# ----------------------------------------------------------------------------- phase 2
def extract(store: Store, s: Settings, provider: VisionProvider, fid: str, page: int | None = None, claim=None) -> dict:
    f = _file(store, fid)
    if f.get("status") != "ingested":
        raise StoreError("This file hasn't been prepared yet. Upload it again or retry the preparation step.", 409, "not_ingested")
    page = page if page is not None else (f.get("selected_page") or 0)
    pg = next((p for p in f["pages"] if p["index"] == page), None)
    if pg is None:
        raise StoreError("That page doesn't exist in this file.", 400, "bad_page")
    if page != f.get("selected_page"):
        f = store.update("plan_files", fid, {"selected_page": page})
    hints = (f.get("hints") or {}).get(str(page), {})
    if s.reader == "v2":
        return _extract_v2(store, s, provider, f, pg, page, hints, claim)
    if claim:
        claim()   # daily AI limits; raises before anything is sent to the model
    req = VisionRequest(store.get_object(pg["path"]), pg["width"], pg["height"], hints, f.get("sha256") or "", page=page)
    base = {"project_id": f["project_id"], "file_id": fid, "page": page, "provider": provider.name, "model": provider.model}
    _set_project(store, f["project_id"], "extracting", 2)
    try:
        ex = run_extraction(provider, req, page=page)
    except ExtractionError as e:
        store.insert("plan_extractions", {**base, "status": "failed", "error": e.message, "attempt_errors": e.details})
        _set_project(store, f["project_id"], "ingested", 1)
        raise
    qs = select_questions(ex.plan, s.confidence_threshold, s.max_questions)
    row = store.insert("plan_extractions", {**base, "status": "ok", "attempts": ex.attempts, "duration_ms": ex.duration_ms,
                                            "raw": ex.raw, "plan": ex.plan, "attempt_errors": ex.attempt_errors})
    saved = store.insert_many("plan_questions", [{**q, "extraction_id": row["id"], "project_id": f["project_id"],
                                                  "status": "open"} for q in qs])
    _set_project(store, f["project_id"], "needs_answers" if saved else "review", 2 if saved else 3)
    return {"extraction": _extraction_view(row), "questions": sorted(saved, key=lambda q: q["rank"])}


def _geometry(store: Store, s: Settings, f: dict, pg: dict, page: int, hints: dict, png: bytes) -> dict:
    """Measured geometry for a page, computed once in the sandbox and kept with the file's hints."""
    if hints.get("geometry") and hints["geometry"].get("reader") == "v2":
        return hints["geometry"]
    geo = sandbox.run_geometry(png, pg["width"], pg["height"], hints, timeout=s.geometry_timeout,
                               memory_mb=s.geometry_memory_mb, concurrency=s.ingest_concurrency,
                               max_pixels=s.max_image_pixels)
    geo["reader"] = "v2"
    all_hints = dict(f.get("hints") or {})
    all_hints[str(page)] = {**hints, "geometry": geo}
    store.update("plan_files", f["id"], {"hints": all_hints})
    return geo


def _extract_v2(store: Store, s: Settings, provider: VisionProvider, f: dict, pg: dict, page: int, hints: dict, claim) -> dict:
    fid = f["id"]
    png = store.get_object(pg["path"])
    _set_project(store, f["project_id"], "extracting", 2)
    try:
        geo = _geometry(store, s, f, pg, page, hints, png)
    except IngestError:
        _set_project(store, f["project_id"], "ingested", 1)
        raise
    needs_ai = not hints.get("texts") and hints.get("source") != "dxf"
    if claim:
        claim()   # daily read limits, counted for every read as before (they also cap the measuring work)
    base = {"project_id": f["project_id"], "file_id": fid, "page": page,
            "provider": provider.name if needs_ai else "code", "model": provider.model if needs_ai else "reader-v2"}
    try:
        rd = read_page(provider, image_png=png, width=pg["width"], height=pg["height"], hints=hints, geometry=geo,
                       file_sha256=f.get("sha256") or "", page=page)
    except LabelsError as e:
        store.insert("plan_extractions", {**base, "status": "failed", "error": e.message[:500], "attempt_errors": e.details})
        _set_project(store, f["project_id"], "ingested", 1)
        raise ExtractionError(e.code, e.message, e.retryable, e.details) from e
    qs = select_questions(rd.plan, s.confidence_threshold, s.max_questions)
    row = store.insert("plan_extractions", {**base, "status": "ok", "attempts": rd.attempts, "duration_ms": rd.duration_ms,
                                            "raw": rd.raw, "plan": rd.plan, "attempt_errors": rd.attempt_errors})
    saved = store.insert_many("plan_questions", [{**q, "extraction_id": row["id"], "project_id": f["project_id"],
                                                  "status": "open"} for q in qs])
    _set_project(store, f["project_id"], "needs_answers" if saved else "review", 2 if saved else 3)
    return {"extraction": _extraction_view(row), "questions": sorted(saved, key=lambda q: q["rank"])}


def answer(store: Store, s: Settings, qid: str, ans: dict) -> dict:
    q = store.get("plan_questions", qid)
    if not q:
        raise NotFound("Question")
    if q["status"] != "open":
        raise StoreError("This question was already answered.", 409, "answered")
    ex = store.get("plan_extractions", q["extraction_id"])
    plan, rerun = apply_answer(ex["plan"], q, ans)
    store.update("plan_questions", qid, {"status": "skipped" if ans.get("skip") else "answered",
                                         "answer": {k: ans.get(k) for k in ("value", "text", "skip")}})
    if rerun:
        return {"needs_rerun": True, "extraction": _extraction_view(ex), "questions": []}
    # Close open questions the answer made moot (e.g. units, once a scale answer set them).
    still = {(c["kind"], c["target"].get("id")) for c in candidates(plan, s.confidence_threshold)}
    open_qs = store.select("plan_questions", order="rank", extraction_id=ex["id"], status="open")
    for oq in open_qs:
        if (oq["kind"], (oq.get("target") or {}).get("id")) not in still:
            store.update("plan_questions", oq["id"], {"status": "resolved"})
    ex = store.update("plan_extractions", ex["id"], {"plan": plan})
    remaining = store.select("plan_questions", order="rank", extraction_id=ex["id"], status="open")
    if not remaining:
        _set_project(store, q["project_id"], "review", 3)
    return {"needs_rerun": False, "extraction": _extraction_view(ex), "questions": remaining}


# ----------------------------------------------------------------------------- phase 3
def _own_extraction(store: Store, pid: str, extraction_id: str | None) -> None:
    if extraction_id is not None:
        ex = store.get("plan_extractions", extraction_id) if isinstance(extraction_id, str) else None
        if not ex or ex["project_id"] != pid or ex["status"] != "ok":
            raise NotFound("Extraction")


def save_draft(store: Store, pid: str, plan: dict, extraction_id: str | None, base_version: int | None) -> dict:
    """Autosave: the working copy of the plan, one per project. Validated like a version."""
    _project(store, pid)
    _own_extraction(store, pid, extraction_id)
    if base_version is not None and (type(base_version) is not int or base_version < 1):
        raise SnapshotError("Invalid base version.")
    row = store.put_draft(pid, {"plan": prepare_draft(plan), "base_extraction_id": extraction_id, "base_version": base_version})
    return {"draft": {"updated_at": row.get("updated_at"), "base_extraction_id": extraction_id, "base_version": base_version}}


def discard_draft(store: Store, pid: str) -> dict:
    _project(store, pid)
    store.delete_draft(pid)
    return {"ok": True}


def confirm(store: Store, pid: str, plan: dict, extraction_id: str | None, secret: str = "") -> dict:
    """Save a new, never-overwritten version. The plan is validated and its areas and checks recomputed here."""
    _project(store, pid)
    _own_extraction(store, pid, extraction_id)
    clean = prepare(plan)
    try:
        row, created = store.save_version(secret, pid, clean, plan_hash(clean), extraction_id)
    except StoreError as e:
        if e.code != "rpc_missing":
            raise
        # No other save path: clients can't insert versions directly (migration 20261224000002), and the
        # database function from 20261224000001 is the only way a confirmed version is written.
        raise StoreError("Saving confirmed plans isn't set up on the server yet. Your draft is kept; "
                         "please try again later.", 503, "versions_unavailable") from e
    _set_project(store, pid, "plan_confirmed", 4, current_plan_version=row["version"])
    try:
        store.delete_draft(pid)
    except StoreError:
        pass                      # the version is saved; a leftover draft is harmless
    return {"version": row, "created": created}


# ----------------------------------------------------------------------------- steps 04-08 working state
STEP_STATUS = {4: "model_3d", 5: "survey", 6: "style", 7: "renders", 8: "renders"}


def save_workspace(store: Store, pid: str, patch) -> dict:
    """Autosave of the steps 04-08 state (checked key by key in workspace.merge)."""
    from .workspace import WorkspaceError, merge
    p = _project(store, pid)
    cur = store.get_workspace(pid)
    try:
        data = merge((cur or {}).get("data"), patch)
    except WorkspaceError as e:
        raise StoreError(str(e), 400, "bad_workspace") from e
    row = store.put_workspace(pid, data)
    step = data.get("ui_step")
    # the project's progress only moves forward, and only once a plan is confirmed
    if isinstance(step, int) and step >= 4 and p.get("current_plan_version") and step > (p.get("step") or 0):
        _set_project(store, pid, STEP_STATUS[step], step)
    return {"workspace": data, "updated_at": row.get("updated_at")}


def _set_project(store: Store, pid: str, status: str, step: int, **extra) -> None:
    store.update("projects", pid, {"status": status, "step": step, **extra})


__all__ = ["project_state", "upload_file", "ingest_file", "select_page", "extract", "answer", "confirm", "save_draft",
           "discard_draft", "save_workspace", "ext_of",
           "ExtractionError", "IngestError", "StoreError"]


# ----------------------------------------------------------------------------- steps 07-08: AI images
def submit_render(store: Store, s: Settings, provider, pid: str, body: dict, claim) -> tuple[dict, bool]:
    p = _project(store, pid)
    versions = store.select("plan_versions", order="version", desc=True, project_id=pid, limit=1, columns="id")
    if not versions:
        raise StoreError("Confirm the plan before making AI images.", 409, "not_confirmed")
    version = store.get("plan_versions", versions[0]["id"])
    ws = (store.get_workspace(pid) or {}).get("data") or {}
    return renders.submit(store, s, provider, pid, body, claim, workspace=ws, project=p, version=version)

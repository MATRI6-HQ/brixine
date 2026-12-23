"""Run the file decoders (PDF, image, DXF, DWG) in a separate process.

Why: the decoders parse untrusted files. A crafted file can make them run for ever or use
all memory. In a child process we can enforce a hard wall-clock timeout, a memory limit and
a CPU limit, kill it (and anything it started, e.g. dwg2dxf) when it overruns, and keep
secrets out of its environment. A bad file then costs one slot for at most `timeout`
seconds instead of freezing the server.

A small semaphore caps how many decoders run at once (memory), instead of one global lock:
a good file keeps working while a bad one is being processed.
"""
from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

from .common import IngestError, IngestResult, Page

WORKER = Path(__file__).with_name("worker.py")
_slots: dict[int, threading.BoundedSemaphore] = {}
_slots_lock = threading.Lock()

BUSY = "Brixine is preparing several plans right now. Please try again in a minute."
TOO_SLOW = ("This file took too long to prepare (more than {s} seconds), so we stopped. "
            "Export only the floor plan page or layer and upload it again.")
TOO_BIG = ("This file needs more memory to prepare than we allow. "
           "Export only the floor plan page or layer, or a smaller image, and upload it again.")


def _slot(n: int) -> threading.BoundedSemaphore:
    with _slots_lock:
        if n not in _slots:
            _slots[n] = threading.BoundedSemaphore(max(1, n))
        return _slots[n]


def _child_env() -> dict:
    """Only what the decoders need. No API keys, no Supabase settings."""
    keep = ("PATH", "LD_LIBRARY_PATH", "LIBREDWG_DWG2DXF", "ODA_FILE_CONVERTER", "SYSTEMROOT", "TEMP", "TMP", "HOME", "LANG",
            "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "LOCALAPPDATA", "APPDATA")
    env = {k: os.environ[k] for k in keep if k in os.environ}
    # Keep numeric libraries from reserving big per-thread buffers (counts against the memory limit).
    env.update({"OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "1", "MKL_NUM_THREADS": "1", "MALLOC_ARENA_MAX": "2",
                "PYTHONDONTWRITEBYTECODE": "1"})
    return env


def _kill(proc: subprocess.Popen) -> None:
    try:
        if os.name == "posix":
            os.killpg(proc.pid, signal.SIGKILL)   # the whole group: python + dwg2dxf
        else:
            proc.kill()
    except (ProcessLookupError, PermissionError, OSError):
        pass
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        pass


def run(data: bytes, name: str, *, max_bytes: int, long_edge: int, max_pages: int, dwg_kind: str | None,
        dwg_tool: str | None, max_pixels: int, max_entities: int, timeout: float = 60, memory_mb: int = 768,
        concurrency: int = 2, queue_wait: float = 45) -> IngestResult:
    sem = _slot(concurrency)
    if not sem.acquire(timeout=queue_wait):
        raise IngestError("busy", BUSY, retryable=True, status=503)
    try:
        with tempfile.TemporaryDirectory(prefix="brixine-ingest-") as tmp:
            work = Path(tmp)
            (work / "input.bin").write_bytes(data)
            (work / "job.json").write_text(json.dumps({
                "name": name, "max_bytes": max_bytes, "long_edge": long_edge, "max_pages": max_pages,
                "dwg_kind": dwg_kind, "dwg_tool": dwg_tool, "max_pixels": max_pixels, "max_entities": max_entities,
                "memory_mb": memory_mb, "cpu_seconds": int(timeout) + 5,
                "dwg_timeout": max(5, int(timeout) - 10),
            }), encoding="utf-8")
            proc = subprocess.Popen([sys.executable, "-E", "-P", str(WORKER), str(work)], env=_child_env(), cwd=tmp,
                                    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                                    start_new_session=(os.name == "posix"))
            try:
                _, err = proc.communicate(timeout=timeout)
            except subprocess.TimeoutExpired:
                _kill(proc)
                raise IngestError("too_slow", TOO_SLOW.format(s=int(timeout)))
            return _read_result(work, proc.returncode, err)
            # the TemporaryDirectory removes input, page images and any converter output here
    finally:
        sem.release()


def _read_result(work: Path, code: int, err: bytes) -> IngestResult:
    e = work / "error.json"
    if e.exists():
        d = json.loads(e.read_text(encoding="utf-8"))
        raise IngestError(d["code"], d["message"], d.get("retryable", False))
    r = work / "result.json"
    if code != 0 or not r.exists():
        tail = (err or b"").decode("utf-8", "replace")[-300:]
        if "MemoryError" in tail or code in (-9, -6, 137, 134) or (code or 0) < 0:
            raise IngestError("too_complex", TOO_BIG)
        import logging
        logging.error("Ingest worker failed (exit %s): %s", code, tail.strip().splitlines()[-1:] or "")
        raise IngestError("ingest_failed", "We couldn't prepare this file. Try exporting it again, or upload a PDF.", retryable=True)
    d = json.loads(r.read_text(encoding="utf-8"))
    pages = [Page(p["index"], (work / p["file"]).read_bytes(), p["width"], p["height"], p["score"]) for p in d["pages"]]
    return IngestResult(d["kind"], pages, hints=d["hints"], warnings=d["warnings"], selected_page=d["selected_page"],
                        page_count=d["page_count"])


GEO_TOO_SLOW = ("Measuring this plan took too long (more than {s} seconds), so we stopped. "
                "Try a smaller or cleaner image of just the floor plan.")


def run_geometry(png: bytes, width: int, height: int, hints: dict, *, timeout: float = 60, memory_mb: int = 768,
                 concurrency: int = 2, queue_wait: float = 45, max_pixels: int = 40_000_000) -> dict:
    """Reader v2 geometry for one page, in the same limited child process as the decoders."""
    sem = _slot(concurrency)
    if not sem.acquire(timeout=queue_wait):
        raise IngestError("busy", BUSY, retryable=True, status=503)
    try:
        with tempfile.TemporaryDirectory(prefix="brixine-geo-") as tmp:
            work = Path(tmp)
            (work / "input.bin").write_bytes(png)
            (work / "job.json").write_text(json.dumps({
                "mode": "geometry", "width": width, "height": height, "max_pixels": max_pixels,
                "hints": {k: hints.get(k) for k in ("source", "scale", "wall_segments", "window_segments",
                                                    "door_arcs", "door_lines") if k in hints},
                "memory_mb": memory_mb, "cpu_seconds": int(timeout) + 5}), encoding="utf-8")
            proc = subprocess.Popen([sys.executable, "-E", "-P", str(WORKER), str(work)], env=_child_env(), cwd=tmp,
                                    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                                    start_new_session=(os.name == "posix"))
            try:
                _, err = proc.communicate(timeout=timeout)
            except subprocess.TimeoutExpired:
                _kill(proc)
                raise IngestError("too_slow", GEO_TOO_SLOW.format(s=int(timeout)), retryable=True)
            r = work / "result.json"
            if proc.returncode != 0 or not r.exists():
                tail = (err or b"").decode("utf-8", "replace")[-300:]
                import logging
                logging.error("Geometry worker failed (exit %s): %s", proc.returncode, tail.strip().splitlines()[-1:] or "")
                if "MemoryError" in tail or (proc.returncode or 0) < 0:
                    raise IngestError("too_complex", TOO_BIG)
                raise IngestError("geometry_failed", "We couldn't measure this plan. Try again, or upload a clearer file.",
                                  retryable=True)
            return json.loads(r.read_text(encoding="utf-8"))["geometry"]
    finally:
        sem.release()

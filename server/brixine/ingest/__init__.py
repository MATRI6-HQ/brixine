"""Phase 1: normalize any uploaded plan into PNG page images + vector hints."""
from __future__ import annotations

from .cad import dwg_to_dxf, ingest_dxf
from .common import SUPPORTED, IngestError, IngestResult, Page
from . import sandbox  # noqa: E402,F401  (re-exported for the service)
from .raster import ingest_image, ingest_pdf

__all__ = ["ingest", "check_upload", "IngestError", "IngestResult", "Page", "SUPPORTED"]

_MAGIC = {
    "pdf": lambda d: d[:1024].lstrip().startswith(b"%PDF"),
    "png": lambda d: d.startswith(b"\x89PNG\r\n\x1a\n"),
    "jpg": lambda d: d.startswith(b"\xff\xd8\xff"),
    "dwg": lambda d: d[:4] in (b"AC10", b"AC1.") or d[:2] == b"AC",
    "dxf": lambda d: b"SECTION" in d[:4096] or d.startswith(b"AutoCAD Binary DXF"),
}


def ext_of(name: str) -> str:
    ext = (name or "").rsplit(".", 1)[-1].lower() if "." in (name or "") else ""
    return "jpg" if ext == "jpeg" else ext


def check_upload(name: str, size: int, max_bytes: int) -> str:
    ext = ext_of(name)
    if ext not in SUPPORTED:
        raise IngestError("unsupported", f"“{name}” isn't a file type we read. Upload a DWG, DXF, PDF, JPG or PNG.")
    if size <= 0:
        raise IngestError("empty", f"“{name}” is empty.")
    if size > max_bytes:
        raise IngestError("too_large", f"“{name}” is {size / 1048576:.1f} MB. The limit is {max_bytes // 1048576} MB; "
                          "try a PDF export or a smaller image.")
    return ext


def ingest(data: bytes, name: str, *, max_bytes: int, long_edge: int = 1568, max_pages: int = 12,
           dwg_kind: str | None = None, dwg_tool: str | None = None, max_pixels: int = 25_000_000,
           max_entities: int = 200_000) -> IngestResult:
    """Decode a plan in THIS process. The API calls it through ingest.sandbox, never directly."""
    ext = check_upload(name, len(data), max_bytes)
    if not _MAGIC[ext](data):
        raise IngestError("corrupt", f"“{name}” doesn't look like a real {ext.upper()} file. It may be damaged or renamed.")
    if ext == "pdf":
        return ingest_pdf(data, long_edge, max_pages)
    if ext in ("png", "jpg"):
        return ingest_image(data, long_edge, max_pixels)
    if ext == "dxf":
        return ingest_dxf(data, long_edge, max_entities=max_entities)
    dxf = dwg_to_dxf(data, dwg_kind, dwg_tool)
    res = ingest_dxf(dxf, long_edge, kind="dwg", max_entities=max_entities)
    res.warnings.insert(0, "Converted from DWG to DXF on the server.")
    return res

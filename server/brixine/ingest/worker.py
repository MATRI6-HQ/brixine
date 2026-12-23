"""Child process for ingest.sandbox. Usage: python -E -P worker.py <work dir>

Reads <work>/input.bin and <work>/job.json, writes <work>/result.json + page PNGs,
or <work>/error.json for a problem we can explain to the user.
"""
import json
import sys
from pathlib import Path


def _vm_bytes() -> int:
    """This process's current virtual size (Linux), so the limit is a budget on top of it."""
    try:
        with open("/proc/self/status", encoding="ascii") as f:
            for line in f:
                if line.startswith("VmSize:"):
                    return int(line.split()[1]) * 1024
    except OSError:
        pass
    return 0


def _limit(memory_mb: int, cpu_seconds: int) -> None:
    """Hard limits for this process and anything it starts (Linux / macOS; Windows has none).

    Called after the decoding libraries are imported: the address-space limit is the current
    size plus `memory_mb`, so library code and reserved-but-unused mappings never count
    against the budget, only what decoding the file adds.
    """
    try:
        import resource
    except ImportError:
        return
    mb = 1024 * 1024
    limits = [(resource.RLIMIT_CPU, cpu_seconds), (resource.RLIMIT_FSIZE, 512 * mb), (resource.RLIMIT_CORE, 0)]
    base = _vm_bytes()
    if base:
        limits.append((resource.RLIMIT_AS, base + memory_mb * mb))
    for which, value in limits:
        try:
            resource.setrlimit(which, (value, value))
        except (ValueError, OSError):
            pass


def geometry_job(work: Path, job: dict) -> int:
    """Reader v2: measure walls, rooms, doors and windows on one prepared page (our own PNG) or from CAD layers."""
    import io
    from PIL import Image
    from brixine.read import geometry as G, vector
    _limit(job["memory_mb"], job["cpu_seconds"])
    hints = job.get("hints") or {}
    if hints.get("source") == "dxf":
        geo = vector.measure_cad(hints, job["width"], job["height"])
    else:
        Image.MAX_IMAGE_PIXELS = job.get("max_pixels") or 40_000_000
        img = Image.open(io.BytesIO((work / "input.bin").read_bytes()))
        geo = G.measure(img.convert("L"))
    (work / "result.json").write_text(json.dumps({"geometry": G.strip_private(geo)}), encoding="utf-8")
    return 0


def main(work: Path) -> int:
    job = json.loads((work / "job.json").read_text(encoding="utf-8"))
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))  # the server/ folder
    if job.get("mode") == "geometry":
        import numpy  # noqa: F401  (loaded before the memory limit, like the decoders)
        from brixine.read import geometry  # noqa: F401
        return geometry_job(work, job)
    from brixine.ingest import IngestError, ingest
    from brixine.ingest import cad, raster  # noqa: F401  (load PyMuPDF, Pillow, ezdxf, numpy first)
    _limit(job["memory_mb"], job["cpu_seconds"])  # then cap what decoding THIS file may add

    cad_timeout = job.get("dwg_timeout", 50)
    original = cad.dwg_to_dxf
    cad.dwg_to_dxf = lambda data, kind, tool, timeout=cad_timeout: original(data, kind, tool, timeout)
    try:
        res = ingest((work / "input.bin").read_bytes(), job["name"], max_bytes=job["max_bytes"], long_edge=job["long_edge"],
                     max_pages=job["max_pages"], dwg_kind=job["dwg_kind"], dwg_tool=job["dwg_tool"],
                     max_pixels=job["max_pixels"], max_entities=job["max_entities"])
    except IngestError as e:
        (work / "error.json").write_text(json.dumps({"code": e.code, "message": e.message, "retryable": e.retryable}), encoding="utf-8")
        return 0
    except MemoryError:
        (work / "error.json").write_text(json.dumps({"code": "too_complex", "message": (
            "This file needs more memory to prepare than we allow. Export only the floor plan page or layer, "
            "or a smaller image, and upload it again.")}), encoding="utf-8")
        return 0
    pages = []
    for pg in res.pages:
        f = f"page-{pg.index}.png"
        (work / f).write_bytes(pg.png)
        pages.append({"index": pg.index, "width": pg.width, "height": pg.height, "score": pg.score, "file": f})
    (work / "result.json").write_text(json.dumps({
        "kind": res.kind, "pages": pages, "hints": res.hints, "warnings": res.warnings,
        "selected_page": res.selected_page, "page_count": res.page_count}, ensure_ascii=False), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1])))

"""CAD inputs.

DXF: parsed with ezdxf (layers, lines, text, dimensions) and drawn to a PNG with Pillow.
     The drawing units give us an exact scale, so DXF plans never need a scale question.
DWG: a closed format. We convert it to DXF with ODA File Converter or LibreDWG's
     dwg2dxf when one is installed; otherwise we say so plainly and ask for DXF/PDF.
"""
from __future__ import annotations

import logging
import math
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import ezdxf
from ezdxf import recover
from PIL import Image, ImageDraw, ImageFont

from .common import IngestError, IngestResult, Page, classify_text, to_png

# $INSUNITS code -> (our unit, how many drawing units make one of our units)
INSUNITS = {1: ("ft", 12), 2: ("ft", 1), 4: ("mm", 1), 5: ("m", 100), 6: ("m", 1)}
WALL_LAYER_WORDS = ("wall", "a-wall", "walls", "mur")
DOOR_LAYER_WORDS = ("door", "a-door", "dr")
WINDOW_LAYER_WORDS = ("glaz", "window", "win", "wndw")
EXPORT_HINT = "In AutoCAD (or any CAD app) use Save As → DXF, or Plot → PDF, and upload that file instead."


# ----------------------------------------------------------------------------- DWG
def dwg_to_dxf(data: bytes, kind: str | None, tool: str | None, timeout: int = 90) -> bytes:
    if not data.startswith(b"AC10") and not data.startswith(b"AC1."):
        raise IngestError("corrupt", "This doesn't look like a valid DWG file (the header is wrong). " + EXPORT_HINT)
    if not kind or not tool:
        raise IngestError("dwg_unsupported", "DWG conversion isn't available on this server yet. " + EXPORT_HINT)
    with tempfile.TemporaryDirectory() as tmp:
        src_dir, out_dir = Path(tmp, "in"), Path(tmp, "out")
        src_dir.mkdir(), out_dir.mkdir()
        src = src_dir / "plan.dwg"
        src.write_bytes(data)
        if kind == "oda":
            cmd = [tool, str(src_dir), str(out_dir), "ACAD2018", "DXF", "0", "1", "*.DWG"]
            out = out_dir / "plan.dxf"
        else:
            out = out_dir / "plan.dxf"
            cmd = [tool, "-y", "-o", str(out), str(src)]
        env = {k: os.environ[k] for k in ("PATH", "LD_LIBRARY_PATH", "SYSTEMROOT", "TEMP", "TMP") if k in os.environ}
        try:
            # No secrets in the converter's environment: it parses untrusted files.
            proc = subprocess.run(cmd, capture_output=True, timeout=timeout, env=env)
        except subprocess.TimeoutExpired as e:
            raise IngestError("dwg_failed", "Converting the DWG took too long. " + EXPORT_HINT, retryable=True) from e
        if not out.exists() or out.stat().st_size == 0:
            detail = (proc.stderr or proc.stdout or b"").decode("utf-8", "replace").strip().splitlines()[-1:] or [""]
            logging.warning("DWG conversion failed (exit %s): %s", proc.returncode, detail[0][:200])
            raise IngestError("dwg_failed", "We couldn't convert this DWG (it may be damaged or a very new version). "
                              + EXPORT_HINT)
        return out.read_bytes()


def converter_available(kind: str | None, tool: str | None) -> bool:
    return bool(kind and tool and (Path(tool).exists() or shutil.which(tool)))


# ----------------------------------------------------------------------------- DXF
MAX_ENTITIES = 200_000   # after expanding blocks; a few KB of nested blocks can otherwise expand to millions
TOO_COMPLEX = ("This drawing is too complex for us to read (it expands to more than {n:,} lines and shapes). "
               "Delete extra layers or blocks, or export only the floor plan, and upload it again.")


def _flatten(entities, depth=0, budget=None):
    budget = budget if budget is not None else [MAX_ENTITIES]
    for e in entities:
        budget[0] -= 1
        if budget[0] < 0:
            raise IngestError("too_complex", TOO_COMPLEX.format(n=MAX_ENTITIES))
        t = e.dxftype()
        if t in ("INSERT", "DIMENSION") and depth < 6:
            try:
                yield from _flatten(e.virtual_entities(), depth + 1, budget)
            except IngestError:
                raise
            except Exception:
                continue
            if t == "DIMENSION":
                yield e  # keep the measurement itself as a hint
        else:
            yield e


def _points(e) -> list[tuple[float, float]]:
    t = e.dxftype()
    try:
        if t == "LINE":
            return [(e.dxf.start.x, e.dxf.start.y), (e.dxf.end.x, e.dxf.end.y)]
        if t == "LWPOLYLINE":
            pts = [(p[0], p[1]) for p in e.get_points("xy")]
            return pts + ([pts[0]] if e.closed and pts else [])
        if t == "POLYLINE":
            pts = [(v.dxf.location.x, v.dxf.location.y) for v in e.vertices]
            return pts + ([pts[0]] if e.is_closed and pts else [])
        if t in ("ARC", "CIRCLE"):
            c, r = e.dxf.center, e.dxf.radius
            a0, a1 = (math.radians(e.dxf.start_angle), math.radians(e.dxf.end_angle)) if t == "ARC" else (0, 2 * math.pi)
            if a1 < a0:
                a1 += 2 * math.pi
            n = max(8, int((a1 - a0) / (math.pi / 24)))
            return [(c.x + r * math.cos(a0 + (a1 - a0) * k / n), c.y + r * math.sin(a0 + (a1 - a0) * k / n)) for k in range(n + 1)]
        if t in ("TEXT", "MTEXT"):
            p = e.dxf.insert
            return [(p.x, p.y)]
    except Exception:
        return []
    return []


def _text(e) -> str:
    try:
        if e.dxftype() == "TEXT":
            return e.dxf.text.strip()
        if e.dxftype() == "MTEXT":
            return e.plain_text().strip()
    except Exception:
        pass
    return ""


def ingest_dxf(data: bytes, long_edge: int, kind: str = "dxf", max_entities: int = MAX_ENTITIES) -> IngestResult:
    with tempfile.NamedTemporaryFile(suffix=".dxf", delete=False) as f:
        f.write(data)
        path = f.name
    try:
        doc, auditor = recover.readfile(path)
    except (IOError, ezdxf.DXFStructureError) as e:
        raise IngestError("corrupt", "We couldn't read this DXF file. It may be damaged. " + EXPORT_HINT) from e
    finally:
        Path(path).unlink(missing_ok=True)

    msp = doc.modelspace()
    ents = [e for e in _flatten(msp, budget=[max_entities]) if e.dxftype() != "DIMENSION"]
    dims = [e for e in msp if e.dxftype() == "DIMENSION"]
    geo = [(e, _points(e)) for e in ents]
    pts = [p for _, ps in geo for p in ps if _.dxftype() not in ("TEXT", "MTEXT")]
    if len(pts) < 2:
        raise IngestError("empty", "This DXF has no drawing in model space. " + EXPORT_HINT)
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    minx, maxx, miny, maxy = min(xs), max(xs), min(ys), max(ys)
    span = max(maxx - minx, maxy - miny) or 1.0
    pad = 0.05 * span
    k = long_edge / (span + 2 * pad)
    W, H = max(1, round((maxx - minx + 2 * pad) * k)), max(1, round((maxy - miny + 2 * pad) * k))

    def tx(p):  # drawing coords (y up) -> image px (y down)
        return ((p[0] - minx + pad) * k, (maxy - p[1] + pad) * k)

    img = Image.new("RGB", (W, H), "white")
    g = ImageDraw.Draw(img)
    try:
        font = ImageFont.truetype("arial.ttf", max(10, round(long_edge / 90)))
    except OSError:
        font = ImageFont.load_default()
    texts, layers, wall_segments = [], {}, []
    window_segments, door_arcs, door_lines = [], [], []
    for e, ps in geo:
        layer = getattr(e.dxf, "layer", "0")
        layers[layer] = layers.get(layer, 0) + 1
        t = e.dxftype()
        if t in ("TEXT", "MTEXT"):
            s = _text(e)
            if s and ps:
                x, y = tx(ps[0])
                g.text((x, y), s, fill="black", font=font, anchor="ls")
                texts.append({"text": s[:80], "x": round(x, 1), "y": round(y, 1), "kind": classify_text(s), "layer": layer})
            continue
        if len(ps) >= 2:
            low = layer.lower()
            is_wall = any(w in low for w in WALL_LAYER_WORDS)
            g.line([tx(p) for p in ps], fill="black", width=3 if is_wall else 1)
            segs = [(tx(a), tx(b)) for a, b in zip(ps, ps[1:])] if t in ("LINE", "LWPOLYLINE", "POLYLINE") else []
            if is_wall:
                for (x1, y1), (x2, y2) in segs:
                    wall_segments.append([round(x1, 1), round(y1, 1), round(x2, 1), round(y2, 1)])
            elif any(w in low for w in WINDOW_LAYER_WORDS):
                for (x1, y1), (x2, y2) in segs:
                    window_segments.append([round(x1, 1), round(y1, 1), round(x2, 1), round(y2, 1)])
            elif any(w in low for w in DOOR_LAYER_WORDS):
                if t == "ARC":
                    c = tx((e.dxf.center.x, e.dxf.center.y))
                    door_arcs.append({"c": [round(c[0], 1), round(c[1], 1)], "r": round(e.dxf.radius * k, 1),
                                      "a0": round(e.dxf.start_angle, 2), "a1": round(e.dxf.end_angle, 2)})
                for (x1, y1), (x2, y2) in segs:
                    door_lines.append([round(x1, 1), round(y1, 1), round(x2, 1), round(y2, 1)])

    dim_hints = []
    for d in dims:
        try:
            m = d.get_measurement()
            dim_hints.append({"value": round(float(m), 3), "text": d.dxf.get("text", "") or "", "layer": d.dxf.layer})
        except Exception:
            continue

    units_code = doc.header.get("$INSUNITS", 0)
    unit, per = INSUNITS.get(units_code, (None, None))
    hints = {"texts": texts[:300], "dimensions": dim_hints[:100], "layers": layers,
             "wall_segments": wall_segments[:2000], "window_segments": window_segments[:400],
             "door_arcs": door_arcs[:200], "door_lines": door_lines[:400], "source": "dxf",
             # image px = (x - origin_x) * k, (origin_y - y) * k: lets later phases map back to CAD coordinates
             "transform": {"origin_x": minx - pad, "origin_y": maxy + pad, "px_per_drawing_unit": k}}
    warnings = []
    if unit:
        # px per plan unit (inches are reported as feet, centimetres as metres)
        hints["scale"] = {"px_per_unit": round(k * per, 6), "units": unit}
    else:
        warnings.append("The CAD file doesn't say what units it uses, so we may ask you for the scale.")
    if auditor.has_errors:
        warnings.append(f"The file had {len(auditor.errors)} structural errors; we repaired what we could.")
    page = Page(0, to_png(img), W, H)
    return IngestResult(kind, [page], hints={"0": hints}, warnings=warnings, page_count=1)

"""PDF and image inputs -> PNG page images (+ vector text hints for PDFs)."""
from __future__ import annotations

import io

import numpy as np
import pymupdf
from PIL import Image, ImageOps, UnidentifiedImageError

from .common import IngestError, IngestResult, Page, classify_text, fit, page_score, to_png

BLUR_THRESHOLD = 60.0   # variance of the Laplacian below this looks blurry at our working size
MIN_SIDE = 700          # px; smaller scans lose wall detail


def sharpness(img: Image.Image) -> float:
    """Variance of a 4-neighbour Laplacian on the grey image. Low = blurry."""
    g = np.asarray(img.convert("L"), dtype=np.float32)
    if g.shape[0] < 3 or g.shape[1] < 3:
        return 0.0
    lap = -4 * g[1:-1, 1:-1] + g[:-2, 1:-1] + g[2:, 1:-1] + g[1:-1, :-2] + g[1:-1, 2:]
    return float(lap.var())


def ingest_image(data: bytes, long_edge: int, max_pixels: int = 25_000_000) -> IngestResult:
    try:
        img = Image.open(io.BytesIO(data))
        if img.width * img.height > max_pixels:
            raise IngestError("too_many_pixels", f"Please resize the scan to {max_pixels / 1e6:g} megapixels or less.")
        img.draft("RGB", (long_edge, long_edge))
        img.load()
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as e:
        raise IngestError("corrupt", "We couldn't open this image. It may be damaged; try exporting it again.") from e
    img.thumbnail((long_edge, long_edge), Image.Resampling.LANCZOS)
    img = ImageOps.exif_transpose(img)
    if img.mode in ("RGBA", "LA", "P"):
        bg = Image.new("RGB", img.size, "white")
        rgba = img.convert("RGBA")
        bg.paste(rgba, mask=rgba.split()[-1])
        img = bg
    img = img.convert("RGB")
    warnings = []
    if min(img.size) < MIN_SIDE:
        warnings.append(f"This image is small ({img.width}×{img.height} px). Thin walls and text may be missed; a larger scan helps.")
    out = fit(img, long_edge)
    if sharpness(out) < BLUR_THRESHOLD:
        warnings.append("This image looks blurry. We'll still try, but expect more questions; a sharper scan or the PDF works better.")
    page = Page(0, to_png(out), out.width, out.height)
    return IngestResult("image", [page], hints={"0": {"texts": [], "source": "none"}}, warnings=warnings, page_count=1)


def ingest_pdf(data: bytes, long_edge: int, max_pages: int) -> IngestResult:
    try:
        doc = pymupdf.open(stream=data, filetype="pdf")
    except Exception as e:  # pymupdf raises its own FileDataError / RuntimeError
        raise IngestError("corrupt", "We couldn't open this PDF. It may be damaged or password-protected.") from e
    if doc.needs_pass:
        raise IngestError("encrypted", "This PDF is password-protected. Remove the password and upload it again.")
    if doc.page_count == 0:
        raise IngestError("empty", "This PDF has no pages.")
    warnings, pages, hints = [], [], {}
    if doc.page_count > max_pages:
        warnings.append(f"This PDF has {doc.page_count} pages; we read the first {max_pages}.")
    for i in range(min(doc.page_count, max_pages)):
        p = doc[i]
        r = p.rect
        zoom = long_edge / max(r.width, r.height)
        pix = p.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False)
        img = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
        texts = []
        for x0, y0, x1, y1, word_text, *_ in _lines(p):
            texts.append({"text": word_text, "x": round((x0 + x1) / 2 * zoom, 1), "y": round((y0 + y1) / 2 * zoom, 1),
                          "kind": classify_text(word_text)})
        try:
            drawings = len(p.get_drawings())
        except Exception:
            drawings = 0
        hints[str(i)] = {"texts": texts[:300], "source": "pdf-text" if texts else "none", "vector_paths": drawings}
        pages.append(Page(i, to_png(img), img.width, img.height, score=page_score(texts, drawings)))
    if not any(h["texts"] for h in hints.values()):
        warnings.append("This PDF has no selectable text (it's probably a scan), so we'll read it from the image only.")
    best = max(pages, key=lambda pg: pg.score).index if len(pages) > 1 else 0
    return IngestResult("pdf", pages, hints=hints, warnings=warnings, selected_page=best, page_count=doc.page_count)


def _lines(page):
    """Text grouped by line: (x0, y0, x1, y1, text)."""
    out = []
    for b in page.get_text("dict", flags=pymupdf.TEXTFLAGS_DICT & ~pymupdf.TEXT_PRESERVE_IMAGES).get("blocks", []):
        for line in b.get("lines", []):
            text = " ".join(s["text"].strip() for s in line.get("spans", []) if s["text"].strip())
            if text:
                x0, y0, x1, y1 = line["bbox"]
                out.append((x0, y0, x1, y1, text[:80]))
    return out

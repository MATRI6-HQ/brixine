from __future__ import annotations

import io
import re
from dataclasses import dataclass, field

from PIL import Image

SUPPORTED = {"dwg", "dxf", "pdf", "jpg", "jpeg", "png"}


class IngestError(Exception):
    """A problem we can explain to the user. `code` is stable for the UI and tests."""

    def __init__(self, code: str, message: str, retryable: bool = False, status: int = 422):
        super().__init__(message)
        self.code, self.message, self.retryable, self.status = code, message, retryable, status


@dataclass
class Page:
    index: int
    png: bytes
    width: int
    height: int
    score: float = 0.0  # how much this page looks like a floor plan (for auto-pick)


@dataclass
class IngestResult:
    kind: str                       # pdf | image | dxf | dwg
    pages: list[Page]
    hints: dict = field(default_factory=dict)   # per page: {"texts": [...], "dimensions": [...], "scale": {...}}
    warnings: list[str] = field(default_factory=list)
    selected_page: int = 0
    page_count: int = 0


def fit(img: Image.Image, long_edge: int) -> Image.Image:
    k = long_edge / max(img.size)
    if k < 1:
        img = img.resize((max(1, round(img.width * k)), max(1, round(img.height * k))), Image.LANCZOS)
    return img


def to_png(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


_DIM = re.compile(r"""(\d+(?:[.,]\d+)?\s*(?:mm|cm|m)\b|\d+\s*'\s*-?\s*\d*\s*"?|\d+(?:\.\d+)?\s*x\s*\d+(?:\.\d+)?)""", re.I)
_ROOM_WORDS = re.compile(r"\b(bed|bedroom|kitchen|living|dining|bath|toilet|wc|hall|lobby|balcony|store|utility|study|"
                         r"master|foyer|passage|dress|puja|pooja|drawing|garage|verandah|terrace|office|room)\b", re.I)


def classify_text(text: str) -> str:
    if _DIM.search(text):
        return "dimension"
    if _ROOM_WORDS.search(text):
        return "room"
    return "text"


def page_score(texts: list[dict], drawing_count: int) -> float:
    rooms = sum(1 for t in texts if t["kind"] == "room")
    dims = sum(1 for t in texts if t["kind"] == "dimension")
    return rooms * 5 + dims * 2 + min(drawing_count, 400) / 20

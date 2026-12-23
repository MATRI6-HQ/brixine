"""The only AI step in reader v2: read the printed text (labels) on an image page.

Short versioned prompt (prompts/v2/labels.md), compact strict JSON, validated with jsonschema,
one repair retry. The model returns text and a rough centre point per label; it never returns
geometry. Labels outside the image, repeats and runaway lists are dropped here.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

from jsonschema import Draft202012Validator

from ..extract.providers.base import ProviderError
from .text import classify

PROMPT_VERSION = "v2/labels"
PROMPT = (Path(__file__).parent / "prompts" / "v2" / "labels.md").read_text(encoding="utf-8")
MAX_LABELS = 40
MAX_TOKENS = 900          # stays under Groq's free-tier 1,000 output tokens a minute
KINDS = {"r": "room", "d": "dimension", "s": "size", "a": "area", "o": "other"}

SCHEMA = {
    "type": "object",
    "properties": {
        "is_floor_plan": {"type": "boolean"},
        "units": {"enum": ["mm", "m", "ft", "unknown"]},
        "labels": {"type": "array", "items": {
            "type": "object",
            "properties": {"t": {"type": "string", "minLength": 1, "maxLength": 60},
                           "k": {"enum": list(KINDS)},
                           "x": {"type": "number"}, "y": {"type": "number"},
                           "c": {"type": "number", "minimum": 0, "maximum": 1}},
            "required": ["t", "k", "x", "y"]}},
    },
    "required": ["is_floor_plan", "labels"],
}
_validator = Draft202012Validator(SCHEMA)


class LabelsError(Exception):
    def __init__(self, code: str, message: str, retryable: bool = True, details: list[str] | None = None):
        super().__init__(message)
        self.code, self.message, self.retryable, self.details = code, message, retryable, details or []


def system_prompt(width: int, height: int) -> str:
    return (PROMPT.replace("{width}", str(width)).replace("{height}", str(height))
            .replace("{max_labels}", str(MAX_LABELS)))


def parse(text: str, width: int, height: int) -> tuple[dict | None, list[str]]:
    t = (text or "").strip()
    if t.startswith("```"):
        t = t.strip("`")
        t = t[t.find("{"):] if "{" in t else t
    try:
        data = json.loads(t)
    except json.JSONDecodeError as e:
        return None, [f"not valid JSON: {e.msg} at char {e.pos}"]
    errs = [f"{'/'.join(str(p) for p in e.path) or '(root)'}: {e.message[:120]}"
            for e in sorted(_validator.iter_errors(data), key=lambda e: list(e.path))][:6]
    return (data, []) if not errs else (None, errs)


def clean(data: dict, width: int, height: int) -> tuple[list[dict], list[str]]:
    """Validated model output -> labels in page pixels. Returns (labels, notes about what was dropped)."""
    notes, out = [], []
    dropped_out = repeats = 0
    seen: dict[str, list] = {}
    tol = 0.02 * math.hypot(width, height)
    for lb in data.get("labels", [])[: MAX_LABELS * 2]:
        text = " ".join(lb["t"].split())
        x, y = float(lb["x"]), float(lb["y"])
        if not (0 <= x <= width and 0 <= y <= height):
            dropped_out += 1
            continue
        same = seen.setdefault(text.lower(), [])
        if any(math.hypot(x - a, y - b) <= tol for a, b in same):
            repeats += 1
            continue
        if len(same) >= 3:                  # the same word many times: the model is looping
            repeats += 1
            continue
        same.append((x, y))
        kind = KINDS[lb["k"]]
        own = classify(text)                # our own parse wins for numbers and sizes
        if own in ("dimension", "size", "area"):
            kind = own
        elif kind in ("dimension", "size", "area") and own not in ("dimension", "size", "area"):
            kind = "other"                  # the model called it a number but it doesn't parse as one
        out.append({"text": text, "kind": kind, "x": round(x, 1), "y": round(y, 1),
                    "confidence": round(float(lb.get("c", 0.8)), 3), "source": "ai"})
        if len(out) >= MAX_LABELS:
            break
    if dropped_out:
        notes.append(f"{dropped_out} text label(s) the AI placed outside the image were ignored.")
    if repeats:
        notes.append(f"{repeats} repeated text label(s) from the AI were ignored.")
    return out, notes


def read_labels(provider, image_png: bytes, width: int, height: int, file_sha256: str = "", page: int = 0) -> dict:
    """Ask the model for the page's text. One repair retry on invalid output."""
    system = system_prompt(width, height)
    user = f"Read the text on this floor plan. Image size {width} x {height} px."
    errors: list[list[str]] = []
    for attempt in (1, 2):
        try:
            raw = provider.complete(system, user, image_png, max_tokens=MAX_TOKENS, file_sha256=file_sha256,
                                    page=page, task="labels")
        except ProviderError as e:
            raise LabelsError("model_failed", e.message, e.retryable) from e
        data, errs = parse(raw, width, height)
        if data is not None:
            labels, notes = clean(data, width, height)
            return {"labels": labels, "is_floor_plan": bool(data.get("is_floor_plan", True)),
                    "units": None if data.get("units") in (None, "unknown") else data["units"],
                    "notes": notes, "attempts": attempt, "attempt_errors": errors, "raw": data}
        errors.append(errs)
        user = ("Your previous answer was not valid: " + "; ".join(errs)[:500]
                + ". Return only the JSON object described, with the keys t, k, x, y, c.")
    raise LabelsError("bad_output", "The AI couldn't read the text on this plan, twice. Try again, or upload a clearer file.",
                      details=errors[-1])

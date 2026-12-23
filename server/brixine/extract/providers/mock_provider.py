"""Offline stand-in for the vision model, used by tests and demos without an API key.

It does NOT read images. It returns a stored answer for known fixture files (looked up by
the file's SHA-256 in fixtures/mock/index.json) and refuses everything else, so it can
never pretend to understand a plan it hasn't seen.
"""
from __future__ import annotations

import json
from pathlib import Path

from ...plans.geometry import shoelace

from .base import ProviderError, VisionRequest


class MockProvider:
    name = "mock"
    model = "offline-fixtures"

    def __init__(self, fixtures_dir: Path):
        self.dir = Path(fixtures_dir)
        index = self.dir / "index.json"
        self.index = json.loads(index.read_text(encoding="utf-8")) if index.exists() else {}
        self.calls: dict[str, int] = {}

    def extract(self, req: VisionRequest) -> str:
        entry = self.index.get(req.file_sha256)
        if not entry:
            raise ProviderError("No AI model is configured on this server (offline demo mode only reads the sample plans). "
                                "Set GROQ_API_KEY (free tier), OPENROUTER_API_KEY, XAI_API_KEY or ANTHROPIC_API_KEY "
                                "to read your own plans.", retryable=False)
        n = self.calls[req.file_sha256] = self.calls.get(req.file_sha256, 0) + 1
        if entry.get("invalid_first") and n == 1 and not req.feedback:
            return '{"walls": [ this is not json'
        response = entry.get("pages", {}).get(str(req.page), entry.get("response"))
        return (self.dir / response).read_text(encoding="utf-8")

    def complete(self, system: str, user: str, image_png: bytes, *, file_sha256: str = "", page: int = 0,
                 task: str = "labels", **_ignored) -> str:
        """Reader v2 labels for a known fixture, taken from the same stored answer (room names at their
        room's centre, dimension texts at their line's middle). Unknown files are refused, as above."""
        entry = self.index.get(file_sha256)
        if not entry:
            raise ProviderError("No AI model is configured on this server (offline demo mode only reads the sample plans). "
                                "Set GROQ_API_KEY (free tier), OPENROUTER_API_KEY, XAI_API_KEY or ANTHROPIC_API_KEY "
                                "to read your own plans.", retryable=False)
        key = f"labels:{file_sha256}"
        n = self.calls[key] = self.calls.get(key, 0) + 1
        if entry.get("invalid_first") and n == 1 and "previous answer was not valid" not in user:
            return '{"labels": [ this is not json'
        response = entry.get("pages", {}).get(str(page), entry.get("response"))
        ans = json.loads((self.dir / response).read_text(encoding="utf-8"))
        labels = []
        for r in ans.get("rooms", []):
            poly = r["polygon"]
            cx = sum(p[0] for p in poly) / len(poly)
            cy = sum(p[1] for p in poly) / len(poly)
            if r.get("name") and shoelace(poly) > 0:
                labels.append({"t": r["name"], "k": "r", "x": round(cx, 1), "y": round(cy, 1),
                               "c": r.get("name_confidence", r.get("confidence", 0.9))})
            if r.get("label_area"):
                labels.append({"t": f"{r['label_area']} SQ.M", "k": "a", "x": round(cx, 1), "y": round(cy + 30, 1), "c": 0.9})
        for d in ans.get("dimensions", []):
            labels.append({"t": d["text"], "k": "d", "x": round((d["x1"] + d["x2"]) / 2, 1),
                           "y": round((d["y1"] + d["y2"]) / 2, 1), "c": 0.95})
        units = ans.get("units", "unknown")
        return json.dumps({"is_floor_plan": ans.get("is_floor_plan", True), "units": units, "labels": labels})

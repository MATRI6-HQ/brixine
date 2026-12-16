"""Offline stand-in for the vision model, used by tests and demos without an API key.

It does NOT read images. It returns a stored answer for known fixture files (looked up by
the file's SHA-256 in fixtures/mock/index.json) and refuses everything else, so it can
never pretend to understand a plan it hasn't seen.
"""
from __future__ import annotations

import json
from pathlib import Path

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

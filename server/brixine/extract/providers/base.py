"""The one seam between Brixine and any vision model. Swap models by adding a provider."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol


class ProviderError(Exception):
    def __init__(self, message: str, retryable: bool = True):
        super().__init__(message)
        self.message, self.retryable = message, retryable


@dataclass
class VisionRequest:
    image_png: bytes
    width: int
    height: int
    hints: dict            # vector text / dimensions / DXF info for this page
    file_sha256: str       # lets the offline mock find its fixture
    feedback: str | None = None   # validation errors from the previous attempt (retry)
    page: int = 0


class VisionProvider(Protocol):
    name: str
    model: str

    def extract(self, req: VisionRequest) -> str:
        """Return the model's raw text, which should be JSON matching MODEL_OUTPUT_SCHEMA."""
        ...

"""Phase 2a: plan image + hints -> validated, normalized plan JSON."""
from __future__ import annotations

import time
from dataclasses import dataclass, field

from ..config import ROOT, Settings
from .normalize import normalize
from .providers.base import ProviderError, VisionProvider, VisionRequest
from .schema import parse_model_output

MAX_ATTEMPTS = 2  # first try + one retry on invalid output


class ExtractionError(Exception):
    def __init__(self, code: str, message: str, retryable: bool = True, details: list[str] | None = None):
        super().__init__(message)
        self.code, self.message, self.retryable, self.details = code, message, retryable, details or []


@dataclass
class Extraction:
    plan: dict
    raw: dict
    attempts: int
    duration_ms: int
    attempt_errors: list[list[str]] = field(default_factory=list)


def make_provider(s: Settings) -> VisionProvider:
    if s.provider == "anthropic":
        if not s.anthropic_key:
            raise RuntimeError("BRIXINE_VISION_PROVIDER=anthropic needs ANTHROPIC_API_KEY")
        from .providers.anthropic_provider import AnthropicProvider
        return AnthropicProvider(s.anthropic_key, s.vision_model or "claude-opus-5-5", s.vision_effort)
    if s.provider != "mock":
        from .providers.openai_compat import PRESETS, OpenAICompatProvider
        if s.provider not in PRESETS:
            raise RuntimeError(f"Unknown BRIXINE_VISION_PROVIDER {s.provider!r}. Use one of: anthropic, "
                               + ", ".join(PRESETS) + ", mock")
        key_env = PRESETS[s.provider][1]
        if key_env and not s.vision_key and s.provider != "openai_compat":
            raise RuntimeError(f"BRIXINE_VISION_PROVIDER={s.provider} needs {key_env}")
        return OpenAICompatProvider(s.provider, api_key=s.vision_key, model=s.vision_model, base_url=s.vision_base_url)
    from .providers.mock_provider import MockProvider
    return MockProvider(ROOT / "fixtures" / "mock")


def run_extraction(provider: VisionProvider, req: VisionRequest, *, page: int = 0) -> Extraction:
    t0 = time.monotonic()
    errors_per_attempt: list[list[str]] = []
    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            text = provider.extract(req)
        except ProviderError as e:
            raise ExtractionError("model_failed", e.message, e.retryable) from e
        data, errs = parse_model_output(text)
        if data is not None:
            plan = normalize(data, width=req.width, height=req.height, page=page, hints=req.hints)
            return Extraction(plan, data, attempt, int((time.monotonic() - t0) * 1000), errors_per_attempt)
        errors_per_attempt.append(errs)
        req = VisionRequest(req.image_png, req.width, req.height, req.hints, req.file_sha256, feedback="\n".join(errs), page=req.page)
    raise ExtractionError("bad_output", "The AI returned a plan we couldn't understand, twice. Try again, or upload a clearer file.",
                          retryable=True, details=errors_per_attempt[-1])

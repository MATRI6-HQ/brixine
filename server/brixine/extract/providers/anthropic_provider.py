"""Claude vision provider (Anthropic Messages API, structured JSON output)."""
from __future__ import annotations

import base64

import anthropic

from ..prompt import SYSTEM, user_text
from ..schema import api_schema
from .base import ProviderError, VisionRequest


class AnthropicProvider:
    name = "anthropic"

    def __init__(self, api_key: str, model: str = "claude-opus-5-5", effort: str = "medium", timeout: float = 240):
        self.model, self.effort = model, effort
        self.client = anthropic.Anthropic(api_key=api_key, timeout=timeout, max_retries=2)
        self._schema = api_schema()

    def complete(self, system: str, user: str, image_png: bytes, *, max_tokens: int = 900, **_ignored) -> str:
        """One small vision call with our own prompt (reader v2: text labels only)."""
        content = [{"type": "image", "source": {"type": "base64", "media_type": "image/png",
                                                "data": base64.standard_b64encode(image_png).decode("ascii")}},
                   {"type": "text", "text": user}]
        try:
            msg = self.client.messages.create(model=self.model, max_tokens=max(max_tokens, 1024), system=system,
                                              messages=[{"role": "user", "content": content}])
        except anthropic.AuthenticationError as e:
            raise ProviderError("The AI model key is invalid. Check ANTHROPIC_API_KEY on the server.", retryable=False) from e
        except anthropic.RateLimitError as e:
            raise ProviderError("The AI model is busy right now. Wait a minute and try again.") from e
        except anthropic.APIStatusError as e:
            raise ProviderError(f"The AI model had an error ({e.status_code}). Try again in a moment.") from e
        except anthropic.APIConnectionError as e:
            raise ProviderError("Couldn't reach the AI model. Check the server's internet connection.") from e
        if msg.stop_reason == "refusal":
            raise ProviderError("The AI model declined to read this image.", retryable=False)
        return "".join(b.text for b in msg.content if b.type == "text")

    def extract(self, req: VisionRequest) -> str:
        content = [
            {"type": "image", "source": {"type": "base64", "media_type": "image/png",
                                         "data": base64.standard_b64encode(req.image_png).decode("ascii")}},
            {"type": "text", "text": user_text(req.width, req.height, req.hints, req.feedback)},
        ]
        try:
            # Streaming avoids HTTP timeouts on big outputs; fallbacks re-run a policy refusal on
            # another model server-side instead of failing the user's upload.
            with self.client.beta.messages.stream(
                model=self.model,
                max_tokens=32000,
                system=SYSTEM,
                messages=[{"role": "user", "content": content}],
                output_config={"effort": self.effort, "format": {"type": "json_schema", "schema": self._schema}},
                betas=["server-side-fallback-2026-07-01"],
                fallbacks="default",
            ) as stream:
                msg = stream.get_final_message()
        except anthropic.AuthenticationError as e:
            raise ProviderError("The AI model key is invalid. Check ANTHROPIC_API_KEY on the server.", retryable=False) from e
        except anthropic.PermissionDeniedError as e:
            raise ProviderError("The AI model key isn't allowed to use this model.", retryable=False) from e
        except anthropic.NotFoundError as e:
            raise ProviderError(f"The AI model {self.model!r} wasn't found. Check BRIXINE_VISION_MODEL.", retryable=False) from e
        except anthropic.BadRequestError as e:
            raise ProviderError(f"The AI model rejected the request: {e.message[:200]}", retryable=False) from e
        except anthropic.RateLimitError as e:
            raise ProviderError("The AI model is busy right now. Wait a minute and try again.") from e
        except anthropic.APIStatusError as e:
            raise ProviderError(f"The AI model had a server error ({e.status_code}). Try again in a moment.") from e
        except anthropic.APIConnectionError as e:
            raise ProviderError("Couldn't reach the AI model. Check the server's internet connection.") from e

        if msg.stop_reason == "refusal":
            raise ProviderError("The AI model declined to read this image.", retryable=False)
        if msg.stop_reason == "max_tokens":
            raise ProviderError("The plan was too detailed for one pass. Try cropping to a single floor.", retryable=False)
        return "".join(b.text for b in msg.content if b.type == "text")

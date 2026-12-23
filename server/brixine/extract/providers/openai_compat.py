"""Vision provider for any OpenAI-style /chat/completions API.

One class covers the free and open-model hosts Brixine can use instead of Claude:

    groq        Groq free tier, open-weights vision model (Qwen 3.8 27B; Groq retired its Llama 4 vision models)
    openrouter  OpenRouter, Meta Llama 3.2 Vision on the free tier (":free" models)
    xai         xAI Grok (paid API)
    ollama      Llama 3.2 Vision running on your own machine (free, nothing leaves the computer)
    openai_compat  anything else that speaks the same API (set BRIXINE_VISION_BASE_URL)

These APIs don't all enforce a JSON schema, so the schema is written into the prompt, JSON mode is asked
for where it exists, and the existing validator + one retry (extract.run_extraction) catches the rest.
"""
from __future__ import annotations

import base64
import io
import json
import logging
import re
import time

import httpx

from ..prompt import SYSTEM, user_text
from ..schema import api_schema
from .base import ProviderError, VisionRequest

# preset -> (base URL, env var holding the key, default model, label for errors)
PRESETS: dict[str, tuple[str, str | None, str, str]] = {
    "groq": ("https://api.groq.com/openai/v1", "GROQ_API_KEY", "qwen/qwen3.8-27b", "Groq"),
    "openrouter": ("https://openrouter.ai/api/v1", "OPENROUTER_API_KEY", "meta-llama/llama-3.2-11b-vision-instruct:free", "OpenRouter"),
    "xai": ("https://api.x.ai/v1", "XAI_API_KEY", "grok-4.5", "xAI"),
    "ollama": ("http://localhost:11434/v1", None, "llama3.2-vision", "Ollama"),
    "openai_compat": ("", "BRIXINE_VISION_API_KEY", "", "The AI host"),
}

MAX_IMAGE_BYTES = 3_500_000   # Groq caps base64 images at 4 MB; stay under it everywhere
_THINK = re.compile(r"<think>.*?</think>", re.S | re.I)


def schema_brief() -> str:
    """The output schema as compact JSON, for models that can't take it as a parameter."""
    return json.dumps(api_schema(), separators=(",", ":"))


def encode_image(png: bytes) -> str:
    """data: URL for the page; very large PNG scans are re-encoded as JPEG to fit request limits."""
    if len(png) <= MAX_IMAGE_BYTES:
        return "data:image/png;base64," + base64.b64encode(png).decode("ascii")
    from PIL import Image
    im = Image.open(io.BytesIO(png)).convert("RGB")
    for q in (88, 75, 60):
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=q)
        if buf.tell() <= MAX_IMAGE_BYTES:
            break
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def clean_text(text: str) -> str:
    """Drop reasoning blocks some open models put in front of the answer."""
    return _THINK.sub("", text or "").strip()


class OpenAICompatProvider:
    def __init__(self, preset: str, *, api_key: str = "", model: str = "", base_url: str = "",
                 timeout: float = 180, transport: httpx.BaseTransport | None = None):
        if preset not in PRESETS:
            raise ValueError(f"Unknown vision provider {preset!r}")
        default_url, _, default_model, self.label = PRESETS[preset]
        self.name = preset
        self.model = model or default_model
        self.base_url = (base_url or default_url).rstrip("/")
        if not self.base_url or not self.model:
            raise ValueError("BRIXINE_VISION_PROVIDER=openai_compat needs BRIXINE_VISION_BASE_URL and BRIXINE_VISION_MODEL")
        headers = {"Content-Type": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        if preset == "openrouter":
            headers["X-Title"] = "Brixine"
        self.client = httpx.Client(timeout=timeout, headers=headers, transport=transport)
        self.json_mode = True          # switched off if the host/model rejects response_format
        self._system = (SYSTEM + "\n\nThe JSON object must match this JSON Schema exactly "
                        "(every listed key present; use null where a value is unknown):\n" + schema_brief())

    def _body(self, req: VisionRequest) -> dict:
        body = {
            "model": self.model,
            "temperature": 0,
            "max_tokens": 16000,
            "messages": [
                {"role": "system", "content": self._system},
                {"role": "user", "content": [
                    {"type": "image_url", "image_url": {"url": encode_image(req.image_png)}},
                    {"type": "text", "text": user_text(req.width, req.height, req.hints, req.feedback)},
                ]},
            ],
        }
        if self.json_mode:
            body["response_format"] = {"type": "json_object"}
        return body

    MAX_WAIT = 30   # s; wait out a short per-minute limit once instead of failing the read

    def extract(self, req: VisionRequest) -> str:
        return self._send(lambda: self._body(req))

    def complete(self, system: str, user: str, image_png: bytes, *, max_tokens: int = 900, **_ignored) -> str:
        """One small vision call with our own prompt (reader v2: text labels only)."""
        def body() -> dict:
            b = {"model": self.model, "temperature": 0, "max_tokens": max_tokens,
                 "messages": [{"role": "system", "content": system},
                              {"role": "user", "content": [
                                  {"type": "image_url", "image_url": {"url": encode_image(image_png)}},
                                  {"type": "text", "text": user}]}]}
            if self.json_mode:
                b["response_format"] = {"type": "json_object"}
            return b
        return self._send(body)

    def _send(self, body) -> str:
        try:
            r = self.client.post(f"{self.base_url}/chat/completions", json=body())
            if r.status_code == 400 and self.json_mode and "response_format" in r.text:
                self.json_mode = False   # this model has no JSON mode: rely on the prompt + validator
                r = self.client.post(f"{self.base_url}/chat/completions", json=body())
            wait = self._retry_after(r) if r.status_code == 429 else None
            if wait is not None and wait <= self.MAX_WAIT:
                logging.warning("%s per-minute limit: waiting %.0f s, then retrying once", self.label, wait)
                time.sleep(wait + 0.5)
                r = self.client.post(f"{self.base_url}/chat/completions", json=body())
        except httpx.TimeoutException as e:
            raise ProviderError(f"{self.label} took too long to answer. Try again in a moment.") from e
        except httpx.HTTPError as e:
            hint = " Is Ollama running (ollama serve)?" if self.name == "ollama" else " Check the server's internet connection."
            raise ProviderError(f"Couldn't reach {self.label}.{hint}") from e
        return self._read(r)

    @staticmethod
    def _retry_after(r: httpx.Response) -> float | None:
        """Seconds until the host accepts requests again (Retry-After, or Groq's token reset like '27.3s' / '1m2s')."""
        v = r.headers.get("retry-after")
        try:
            if v is not None:
                return float(v)
        except ValueError:
            pass
        m = re.fullmatch(r"(?:(\d+)m)?([\d.]+)s", r.headers.get("x-ratelimit-reset-tokens", "").strip())
        return int(m.group(1) or 0) * 60 + float(m.group(2)) if m else None

    def _read(self, r: httpx.Response) -> str:
        try:
            data = r.json()
        except ValueError:
            data = {}
        err = data.get("error") if isinstance(data, dict) else None
        s = r.status_code
        if s == 400 and isinstance(err, dict) and err.get("code") == "json_validate_failed":
            # Groq: the model produced invalid JSON. Hand back what it wrote so the validator retries once.
            return clean_text(err.get("failed_generation") or "")
        if s in (401, 403):
            raise ProviderError(f"{self.label} rejected the API key. Check the key in the server's environment.", retryable=False)
        if s == 404:
            raise ProviderError(f"{self.label} has no model {self.model!r}. Set BRIXINE_VISION_MODEL to a current vision model.",
                                retryable=False)
        if s == 413:
            raise ProviderError("This page is too large for the AI host. Try a smaller image or a PDF.", retryable=False)
        if s == 429:
            reason = str((err or {}).get("message", "") if isinstance(err, dict) else "")
            logging.warning("%s 429: %s", self.label, re.sub(r"org_[A-Za-z0-9]+", "org_…", reason)[:300])
            if re.search(r"per day|\(RPD\)|\(TPD\)", reason):
                raise ProviderError("The AI service has reached today's limit. Your plan is saved: please try again tomorrow.",
                                    retryable=False)
            raise ProviderError(f"{self.label} is busy right now. Wait a minute and try again; your plan is saved.")
        if s >= 500:
            raise ProviderError(f"{self.label} had a server error ({s}). Try again in a moment.")
        if s >= 400:
            raise ProviderError(f"{self.label} rejected the request ({s}).", retryable=False)
        try:
            choice = data["choices"][0]
            content = choice["message"].get("content") or ""
        except (KeyError, IndexError, TypeError, AttributeError) as e:
            raise ProviderError(f"{self.label} sent an empty answer. Try again.") from e
        if isinstance(content, list):  # some hosts return content parts
            content = "".join(p.get("text", "") for p in content if isinstance(p, dict))
        if choice.get("finish_reason") == "length":
            raise ProviderError("The plan was too detailed for one pass. Try cropping to a single floor.", retryable=False)
        if choice.get("finish_reason") == "content_filter":
            raise ProviderError(f"{self.label} declined to read this image.", retryable=False)
        return clean_text(content)

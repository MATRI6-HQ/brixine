"""Image providers for steps 07-08, behind one small interface so the AI service can be swapped or mocked.

    submit(prompt, image, mask=None, attempt=1) -> Job   starts a job; returns at once (never waits)
    poll(job, view) -> Poll                      one short status check
    fetch(url) -> bytes                          downloads a finished image (only from the provider's hosts)

BflProvider: Black Forest Labs FLUX 3.1 Image (docs.bfl.ml, read 25 Dec 2026): POST /v1/flux-3.1-image with
the x-key header, JSON {prompt, images: [base64], mask?: base64 (white may change, black is kept),
resolution: "1k", mode: "quality"}; answers {id, polling_url, cost (credits, 1 credit = $0.01)}. Poll
polling_url until status "Ready"; the image is at result.sample on *.bfl.ai and its signed URL expires
(1 hour per the FLUX 3.1 page, 10 minutes per the general guide), so the server saves it right away.

MockProvider: no network, no cost. It "renders" by recolouring the 3D view in the style's palette, so the
structure check passes; `mismatch` makes it return a shifted, mirrored image instead (tests, demos).
"""
from __future__ import annotations

import base64
import io
import json
import time
from dataclasses import dataclass
from urllib.parse import urlparse

import httpx

BFL_URL = "https://api.bfl.ai/v1/flux-3.1-image"
BFL_MODEL = "flux-3.1-image"
BFL_COST_USD = 0.03          # 1K quality, list price (docs.bfl.ml pricing); the job's own "cost" wins when given
TRUSTED_SUFFIX = ".bfl.ai"   # polling and delivery hosts (delivery.*.bfl.ai, api.*.bfl.ai)
MAX_RESULT_BYTES = 20 * 1024 * 1024


class ProviderError(Exception):
    def __init__(self, message: str, code: str = "provider_error", retryable: bool = True, charged: bool = False):
        super().__init__(message)
        self.message, self.code, self.retryable, self.charged = message, code, retryable, charged


@dataclass
class Job:
    ref: dict                # stored with the render (no secrets): {"id", "polling_url"} or mock data
    cost_usd: float


@dataclass
class Poll:
    state: str               # "pending" | "ready" | "failed"
    url: str | None = None   # ready: where to fetch the image
    image: bytes | None = None   # ready (mock): the image itself
    message: str = ""
    code: str = ""
    cost_usd: float | None = None


def _trusted(url: str) -> bool:
    try:
        u = urlparse(url)
    except ValueError:
        return False
    host = (u.hostname or "").lower()
    return u.scheme == "https" and (host.endswith(TRUSTED_SUFFIX) or host == TRUSTED_SUFFIX[1:]) and not u.username


class BflProvider:
    name = "bfl"
    model = BFL_MODEL
    cost_usd = BFL_COST_USD

    def __init__(self, key: str, client: httpx.Client | None = None):
        self.key = key
        self.http = client or httpx.Client(timeout=httpx.Timeout(20, connect=8), follow_redirects=False)

    def submit(self, prompt: str, image: bytes, mask: bytes | None = None, attempt: int = 1) -> Job:
        body = {"prompt": prompt, "images": [base64.b64encode(image).decode()], "resolution": "1k",
                "aspect_ratio": "match_first_image", "mode": "quality", "output_format": "jpeg", "safety_tolerance": 2}
        if mask is not None:
            body["mask"] = base64.b64encode(mask).decode()
        try:
            r = self.http.post(BFL_URL, json=body, headers={"x-key": self.key, "accept": "application/json"})
        except httpx.HTTPError as e:
            raise ProviderError("The image service could not be reached.", "provider_unreachable") from e
        if r.status_code == 402:
            raise ProviderError("The image service account is out of credit.", "provider_credit", retryable=False)
        if r.status_code == 429:
            raise ProviderError("The image service is busy. Please try again in a minute.", "provider_busy")
        if r.status_code == 422:
            raise ProviderError("The image service refused this request.", "provider_refused", retryable=False)
        if r.status_code >= 300:
            raise ProviderError("The image service answered with an error.", "provider_error")
        try:
            d = r.json()
            ref = {"id": str(d["id"])[:100], "polling_url": str(d["polling_url"])[:500]}
        except (ValueError, KeyError, TypeError) as e:
            raise ProviderError("The image service sent an unexpected answer.") from e
        if not _trusted(ref["polling_url"]):
            raise ProviderError("The image service sent an unexpected address.", retryable=False)
        cost = d.get("cost")
        return Job(ref, round(cost / 100, 4) if isinstance(cost, (int, float)) and cost >= 0 else self.cost_usd)

    def poll(self, job: dict, view: bytes | None = None) -> Poll:
        url = job.get("polling_url") or ""
        if not _trusted(url):
            return Poll("failed", message="Unknown job address.", code="bad_job")
        try:
            r = self.http.get(url, headers={"x-key": self.key, "accept": "application/json"})
            d = r.json()
        except (httpx.HTTPError, ValueError):
            return Poll("pending")   # try again on the next status check
        status = str(d.get("status", ""))
        if status in ("Pending", "Reasoning", "Generating", "Queued", "Processing"):
            return Poll("pending")
        if status == "Ready":
            res = d.get("result") or {}
            sample = res.get("sample") or ((res.get("samples") or [None])[0])
            if not isinstance(sample, str) or not _trusted(sample):
                return Poll("failed", message="The image service sent an unexpected address.", code="bad_result")
            cost = d.get("cost")
            return Poll("ready", url=sample, cost_usd=round(cost / 100, 4) if isinstance(cost, (int, float)) and cost >= 0 else None)
        if status in ("Request Moderated", "Content Moderated"):
            return Poll("failed", message="The image service's safety filter stopped this image. Try another view or style.", code="moderated")
        if status == "Task not found":
            return Poll("failed", message="The image job expired before it was saved. Please make it again.", code="expired")
        return Poll("failed", message="The image service could not make this image.", code="provider_error")

    def fetch(self, url: str) -> bytes:
        if not _trusted(url):
            raise ProviderError("Untrusted image address.", retryable=False)
        try:
            with self.http.stream("GET", url) as r:
                if r.status_code != 200:
                    raise ProviderError("The finished image could not be downloaded.", "fetch_failed")
                out = bytearray()
                for chunk in r.iter_bytes():
                    out += chunk
                    if len(out) > MAX_RESULT_BYTES:
                        raise ProviderError("The finished image was too large.", "fetch_failed", retryable=False)
                return bytes(out)
        except httpx.HTTPError as e:
            raise ProviderError("The finished image could not be downloaded.", "fetch_failed") from e


class MockProvider:
    """Offline stand-in: recolours the 3D view in the style's colours after a short wait."""
    name = "mock"
    model = "mock-render"
    cost_usd = 0.0

    def __init__(self, delay: float = 2.5, mismatch: str = "never"):
        self.delay, self.mismatch = delay, mismatch   # mismatch: never | first | always
        self.calls = 0

    def submit(self, prompt: str, image: bytes, mask: bytes | None = None, attempt: int = 1) -> Job:
        self.calls += 1
        bad = self.mismatch == "always" or (self.mismatch == "first" and attempt == 1)
        tint = _tint_from(prompt)
        return Job({"mock": True, "ready_at": time.time() + self.delay, "bad": bad, "tint": tint, "local": mask is not None}, 0.0)

    def poll(self, job: dict, view: bytes | None = None) -> Poll:
        if time.time() < float(job.get("ready_at", 0)):
            return Poll("pending")
        if view is None:
            return Poll("failed", message="The 3D view is missing.", code="no_view")
        return Poll("ready", image=_mock_render(view, job.get("tint") or "#c8a27a", bool(job.get("bad")), 0.42 if job.get("local") else 0.16), cost_usd=0.0)

    def fetch(self, url: str) -> bytes:   # pragma: no cover - the mock hands back bytes directly
        raise ProviderError("Nothing to fetch.", retryable=False)


def _tint_from(prompt: str) -> str:
    import re
    m = re.search(r"#[0-9a-fA-F]{6}", prompt)
    return m.group(0) if m else "#c8a27a"


def _mock_render(view: bytes, tint: str, bad: bool, strength: float = 0.16) -> bytes:
    from PIL import Image, ImageEnhance, ImageFilter, ImageOps
    im = Image.open(io.BytesIO(view)).convert("RGB")
    w, h = im.size
    if bad:   # walls and openings no longer where the 3D view has them
        im = ImageOps.mirror(im).crop((int(w * 0.08), int(h * 0.05), w, h)).resize((w, h))
    rgb = tuple(int(tint[i:i + 2], 16) for i in (1, 3, 5))
    layer = Image.new("RGB", (w, h), rgb)
    im = Image.blend(ImageEnhance.Contrast(im.filter(ImageFilter.SMOOTH_MORE)).enhance(1.08), layer, strength)
    im = ImageEnhance.Color(im).enhance(1.15)
    out = io.BytesIO()
    im.save(out, "JPEG", quality=86)
    return out.getvalue()


def make_image_provider(settings):
    if settings.bfl_key:
        return BflProvider(settings.bfl_key)
    return MockProvider(delay=settings.mock_image_delay, mismatch=settings.mock_image_mismatch)


def job_json(ref: dict) -> str:
    return json.dumps(ref, separators=(",", ":"))

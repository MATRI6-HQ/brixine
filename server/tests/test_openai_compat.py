"""The open-model / Grok provider, tested against a fake host (no API key or network needed)."""
import base64
import json
import uuid

import httpx
import pytest

from conftest import FIXTURES
from brixine import service
from brixine.config import Settings, load_settings
from brixine.extract import ExtractionError, make_provider
from brixine.extract.providers.base import ProviderError, VisionRequest
from brixine.extract.providers.openai_compat import MAX_IMAGE_BYTES, OpenAICompatProvider, clean_text, encode_image
from brixine.store import LocalStore

PNG_1PX = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")


def reply(content, finish="stop"):
    return httpx.Response(200, json={"choices": [{"message": {"role": "assistant", "content": content}, "finish_reason": finish}]})


def provider(handler, preset="groq", **kw):
    return OpenAICompatProvider(preset, api_key="test-key", transport=httpx.MockTransport(handler), **kw)


def req(**kw):
    return VisionRequest(PNG_1PX, 1568, 1109, {"texts": [{"text": "BEDROOM 1", "x": 10, "y": 10}]}, "sha", **kw)


def test_request_shape_for_groq():
    seen = {}

    def handler(r: httpx.Request):
        seen["url"], seen["auth"], seen["body"] = str(r.url), r.headers["authorization"], json.loads(r.content)
        return reply('{"ok": true}')

    assert provider(handler).extract(req()) == '{"ok": true}'
    body = seen["body"]
    assert seen["url"] == "https://api.groq.com/openai/v1/chat/completions"
    assert seen["auth"] == "Bearer test-key"
    assert body["model"] == "qwen/qwen3.8-27b" and body["temperature"] == 0
    assert body["response_format"] == {"type": "json_object"}
    system, user = body["messages"]
    assert '"walls"' in system["content"] and "JSON Schema" in system["content"]   # schema is in the prompt
    img, text = user["content"]
    assert img["image_url"]["url"].startswith("data:image/png;base64,")
    assert "BEDROOM 1" in text["text"] and "1568 x 1109" in text["text"]


@pytest.mark.parametrize("preset,url,model", [
    ("openrouter", "https://openrouter.ai/api/v1/chat/completions", "meta-llama/llama-3.2-11b-vision-instruct:free"),
    ("xai", "https://api.x.ai/v1/chat/completions", "grok-4.5"),
    ("ollama", "http://localhost:11434/v1/chat/completions", "llama3.2-vision"),
])
def test_presets(preset, url, model):
    seen = {}

    def handler(r):
        seen["url"], seen["model"] = str(r.url), json.loads(r.content)["model"]
        return reply("{}")

    provider(handler, preset).extract(req())
    assert seen == {"url": url, "model": model}


def test_model_and_base_url_can_be_overridden():
    seen = {}
    p = provider(lambda r: seen.update(url=str(r.url), model=json.loads(r.content)["model"]) or reply("{}"),
                 "openai_compat", model="llava:13b", base_url="http://gpu-box:8000/v1/")
    p.extract(req())
    assert seen == {"url": "http://gpu-box:8000/v1/chat/completions", "model": "llava:13b"}


def test_reasoning_blocks_and_content_parts_are_cleaned():
    assert clean_text('<think>walls first...</think>\n{"a": 1}') == '{"a": 1}'
    p = provider(lambda r: reply([{"type": "text", "text": '{"a": '}, {"type": "text", "text": "1}"}]))
    assert p.extract(req()) == '{"a": 1}'


def test_falls_back_when_the_model_has_no_json_mode():
    bodies = []

    def handler(r):
        bodies.append(json.loads(r.content))
        if "response_format" in bodies[-1]:
            return httpx.Response(400, json={"error": {"message": "response_format is not supported by this model"}})
        return reply("{}")

    p = provider(handler)
    assert p.extract(req()) == "{}"
    assert "response_format" in bodies[0] and "response_format" not in bodies[1]
    p.extract(req())                       # remembered: no second failing call
    assert len(bodies) == 3


def test_invalid_json_from_groq_goes_to_the_validator_retry():
    err = {"error": {"code": "json_validate_failed", "message": "Failed to generate JSON", "failed_generation": '{"walls": ['}}
    assert provider(lambda r: httpx.Response(400, json=err)).extract(req()) == '{"walls": ['


@pytest.mark.parametrize("status,retryable,words", [
    (401, False, "API key"), (403, False, "API key"), (404, False, "BRIXINE_VISION_MODEL"),
    (413, False, "too large"), (429, True, "busy right now"), (503, True, "server error"), (422, False, "rejected"),
])
def test_http_errors_are_human_readable(status, retryable, words):
    p = provider(lambda r: httpx.Response(status, json={"error": {"message": "nope"}}))
    with pytest.raises(ProviderError) as e:
        p.extract(req())
    assert e.value.retryable is retryable and words in e.value.message


def test_truncated_and_offline_answers():
    with pytest.raises(ProviderError, match="too detailed"):
        provider(lambda r: reply('{"walls": [', finish="length")).extract(req())

    def down(r):
        raise httpx.ConnectError("refused")
    with pytest.raises(ProviderError, match="Ollama running"):
        provider(down, "ollama").extract(req())


def test_huge_scans_are_reencoded_to_fit():
    from PIL import Image
    import io, os
    im = Image.frombytes("RGB", (1600, 1200), os.urandom(1600 * 1200 * 3))   # noise: PNG won't compress
    buf = io.BytesIO(); im.save(buf, "PNG")
    assert buf.tell() > MAX_IMAGE_BYTES
    url = encode_image(buf.getvalue())
    assert url.startswith("data:image/jpeg;base64,") and len(base64.b64decode(url.split(",", 1)[1])) <= MAX_IMAGE_BYTES


def test_full_pipeline_through_a_fake_host(tmp_path):
    """Upload the sample PDF and read it through the provider, with the host answering in its own style."""
    answer = (FIXTURES / "mock" / "sample-2bhk.pdf.json").read_text(encoding="utf-8")
    calls = []

    def handler(r):
        calls.append(1)
        if len(calls) == 1:   # first answer is broken: the validator must retry once with feedback
            return reply('{"walls": "oops"}')
        assert "rejected by the validator" in json.loads(r.content)["messages"][1]["content"][1]["text"]
        return reply("<think>Reading the plan.</think>\n```json\n" + answer + "\n```")

    s = Settings(data_dir=tmp_path, dwg_kind=None, dwg_path=None, reader="v1")   # the v1 (all-AI) reader, kept for rollback
    st = LocalStore(tmp_path, "guest-1234abcd")
    pid = str(uuid.uuid4())
    f = service.upload_file(st, s, pid, "sample-2bhk.pdf", (FIXTURES / "sample-2bhk.pdf").read_bytes(), "Test")
    out = service.extract(st, s, provider(handler), f["id"])
    assert len(calls) == 2 and out["extraction"]["attempts"] == 2
    assert out["questions"] == []
    areas = sorted(r["area"] for r in out["extraction"]["plan"]["rooms"])
    assert areas == pytest.approx([7.0, 7.0, 10.5, 20.0, 25.0, 38.5], abs=0.05)


def test_provider_is_picked_from_the_keys_set(monkeypatch):
    for k in ("BRIXINE_VISION_PROVIDER", "BRIXINE_VISION_MODEL", "GROQ_API_KEY", "OPENROUTER_API_KEY", "XAI_API_KEY",
              "ANTHROPIC_API_KEY", "BRIXINE_VISION_API_KEY", "BRIXINE_VISION_BASE_URL"):
        monkeypatch.setenv(k, "")
    assert load_settings().provider == "mock"
    monkeypatch.setenv("ANTHROPIC_API_KEY", "a")
    monkeypatch.setenv("XAI_API_KEY", "x")
    assert load_settings().provider == "xai"              # free/open hosts are preferred for now
    monkeypatch.setenv("GROQ_API_KEY", "g")
    s = load_settings()
    assert s.provider == "groq" and s.vision_key == "g"
    p = make_provider(s)
    assert (p.name, p.model) == ("groq", "qwen/qwen3.8-27b")
    monkeypatch.setenv("BRIXINE_VISION_PROVIDER", "openrouter")
    monkeypatch.setenv("BRIXINE_VISION_MODEL", "meta-llama/llama-3.2-90b-vision-instruct:free")
    with pytest.raises(RuntimeError, match="OPENROUTER_API_KEY"):
        make_provider(load_settings())
    monkeypatch.setenv("BRIXINE_VISION_PROVIDER", "ollama")
    p = make_provider(load_settings())                     # local: no key needed
    assert p.name == "ollama" and p.model == "meta-llama/llama-3.2-90b-vision-instruct:free"


def test_short_per_minute_limit_is_waited_out_once(monkeypatch):
    """Groq free tier: 8,000 tokens a minute. A read plus its validator retry can hit it."""
    monkeypatch.setattr("brixine.extract.providers.openai_compat.time.sleep", lambda s: None)
    calls = []

    def handler(r):
        calls.append(1)
        if len(calls) == 1:
            return httpx.Response(429, headers={"x-ratelimit-reset-tokens": "7.66s"},
                                  json={"error": {"message": "Rate limit reached ... tokens per minute (TPM): Limit 8000"}})
        return reply('{"walls": []}')
    assert provider(handler).extract(req()) == '{"walls": []}' and len(calls) == 2


def test_long_waits_and_daily_limits_are_not_waited_out(monkeypatch):
    monkeypatch.setattr("brixine.extract.providers.openai_compat.time.sleep", lambda s: pytest.fail("should not wait"))
    p = provider(lambda r: httpx.Response(429, headers={"retry-after": "600"},
                                          json={"error": {"message": "Rate limit reached ... requests per day (RPD): Limit 100"}}))
    with pytest.raises(ProviderError) as e:
        p.extract(req())
    assert e.value.retryable is False and "today's limit" in e.value.message and "saved" in e.value.message

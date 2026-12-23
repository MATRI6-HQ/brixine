"""M1: the early-access form goes through the API: consent, Turnstile (when on), per-IP limit."""
import json

import httpx
import pytest

from test_limits import make
from brixine import turnstile


LEAD = {"name": "Audit Test", "email": "Audit-Test@Example.com", "consent": True, "message": "hi"}


def post(call, body, ip="203.0.113.5"):
    return call("POST", "/api/leads", json.dumps(body).encode(), {"Content-Type": "application/json", "CF-Connecting-IP": ip})


def test_lead_saved_with_consent_version(tmp_path, monkeypatch):
    _, call = make(tmp_path, monkeypatch)
    st, body = post(call, LEAD)
    assert st == 201 and body == {"ok": True}
    db = json.loads((tmp_path / "db.json").read_text(encoding="utf-8"))
    row = next(iter(db["leads"].values())) if isinstance(db["leads"], dict) else db["leads"][0]
    assert row["email"] == "audit-test@example.com" and row["privacy_version"] == "2026-12-23" and "consent" not in row


def test_lead_needs_consent_name_and_email(tmp_path, monkeypatch):
    _, call = make(tmp_path, monkeypatch)
    assert post(call, {**LEAD, "consent": False})[1]["error"]["code"] == "no_consent"
    assert post(call, {**LEAD, "email": "nope"})[1]["error"]["code"] == "bad_lead"
    assert post(call, {**LEAD, "name": " "})[0] == 400


def test_honeypot_pretends_success_and_saves_nothing(tmp_path, monkeypatch):
    _, call = make(tmp_path, monkeypatch, leads_per_ip_day=1)
    assert post(call, {**LEAD, "website": "spam.example"})[0] == 200
    assert post(call, LEAD)[0] == 201          # the bot didn't use the network's allowance


def test_per_ip_limit_for_leads(tmp_path, monkeypatch):
    _, call = make(tmp_path, monkeypatch, leads_per_ip_day=2)
    assert [post(call, LEAD)[0] for _ in range(3)] == [201, 201, 429]
    assert post(call, LEAD, ip="198.51.100.9")[0] == 201


def test_captcha_off_by_default_and_hidden_from_health(tmp_path, monkeypatch):
    _, call = make(tmp_path, monkeypatch, turnstile_site_key="0x4AAA-site")   # site key alone: still off
    assert call("GET", "/api/health")[1]["turnstile_site_key"] is None
    assert post(call, LEAD)[0] == 201


def test_captcha_on_requires_a_valid_token(tmp_path, monkeypatch):
    _, call = make(tmp_path, monkeypatch, turnstile_site_key="0x4AAA-site", turnstile_secret="0x4AAA-secret")
    assert call("GET", "/api/health")[1]["turnstile_site_key"] == "0x4AAA-site"
    seen = []

    def fake_verify(secret, token, ip=None, **kw):
        seen.append((secret, token, ip))
        return token == "good-token"
    monkeypatch.setattr(turnstile, "verify", fake_verify)
    st, body = post(call, LEAD)
    assert st == 400 and body["error"]["code"] == "captcha"
    st, body = post(call, {**LEAD, "captcha_token": "forged"})
    assert st == 400
    assert post(call, {**LEAD, "captcha_token": "good-token"})[0] == 201
    assert seen[-1] == ("0x4AAA-secret", "good-token", "203.0.113.5")


def test_turnstile_verify_talks_to_cloudflare():
    sent = {}

    def handler(r: httpx.Request):
        sent["url"], sent["body"] = str(r.url), r.content.decode()
        return httpx.Response(200, json={"success": "secret=s" in sent["body"] and "response=t" in sent["body"]})
    assert turnstile.verify("s", "t", "203.0.113.5", transport=httpx.MockTransport(handler))
    assert sent["url"] == turnstile.VERIFY_URL and "remoteip=203.0.113.5" in sent["body"]
    assert not turnstile.verify("s", None)
    assert not turnstile.verify("s", "t", transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"success": False})))
    assert not turnstile.verify("s", "t", transport=httpx.MockTransport(lambda r: httpx.Response(500, text="down")))


def test_production_without_server_secret_refuses_politely(tmp_path, monkeypatch):
    _, call = make(tmp_path, monkeypatch, store="supabase", supabase_url="https://x.supabase.co", supabase_key="pk")
    st, body = post(call, LEAD)
    assert st == 503 and body["error"]["code"] == "leads_unavailable"

"""H1: daily AI plan-read limits per user, per IP and for the whole app, kept across restarts."""
import io
import json
import uuid
from wsgiref.util import setup_testing_defaults

import httpx
import pytest

from conftest import FIXTURES, ROOT
from brixine.config import Settings
from brixine.extract.providers.mock_provider import MockProvider
from brixine.store import StoreError, SupabaseStore
from brixine.web import Api, ApiError, Request

PDF = (FIXTURES / "sample-2bhk.pdf").read_bytes()


def make(tmp_path, monkeypatch, **limits):
    monkeypatch.delenv("RENDER", raising=False)
    import wsgi
    s = Settings(data_dir=tmp_path, dwg_kind=None, dwg_path=None, **limits)
    api = Api(s, MockProvider(ROOT / "fixtures" / "mock"))
    monkeypatch.setattr(wsgi, "API", api)

    def call(method, path, body=b"", headers=None):
        env = {"REQUEST_METHOD": method, "PATH_INFO": path, "QUERY_STRING": "", "CONTENT_LENGTH": str(len(body)),
               "wsgi.input": io.BytesIO(body)}
        for k, v in (headers or {}).items():
            env["HTTP_" + k.upper().replace("-", "_")] = v
        setup_testing_defaults(env)
        out = {}
        raw = b"".join(wsgi.application(env, lambda st, h: out.update(status=int(st.split()[0]))))
        return out["status"], json.loads(raw)
    return api, call


def guest(n):
    return f"guest-limits-{n:04d}"


def new_plan(call, g, ip="203.0.113.1"):
    pid = str(uuid.uuid4())
    st, body = call("POST", f"/api/projects/{pid}/files", PDF, {"X-File-Name": "plan.pdf", "X-Brixine-Guest": g, "CF-Connecting-IP": ip})
    assert st == 201, body
    return pid, body["file"]["id"]


def read(call, fid, g, ip="203.0.113.1"):
    return call("POST", f"/api/files/{fid}/extract", b"{}", {"X-Brixine-Guest": g, "CF-Connecting-IP": ip, "Content-Type": "application/json"})


def test_per_user_limit_keeps_the_upload(tmp_path, monkeypatch):
    _, call = make(tmp_path, monkeypatch, ai_per_user_day=2)
    pid, fid = new_plan(call, guest(1))
    assert read(call, fid, guest(1))[0] == 200
    assert read(call, fid, guest(1))[0] == 200
    st, body = read(call, fid, guest(1))
    assert st == 429 and body["error"]["code"] == "ai_limit" and body["error"]["retryable"] is False
    assert "saved" in body["error"]["message"]
    # The plan is still there, ready to read tomorrow.
    st, state = call("GET", f"/api/projects/{pid}", headers={"X-Brixine-Guest": guest(1)})
    assert st == 200 and state["files"][0]["status"] == "ingested"


def test_per_ip_limit_covers_many_guests(tmp_path, monkeypatch):
    _, call = make(tmp_path, monkeypatch, ai_per_ip_day=2)
    for n in (1, 2):
        _, fid = new_plan(call, guest(n))
        assert read(call, fid, guest(n))[0] == 200
    _, fid = new_plan(call, guest(3))
    st, body = read(call, fid, guest(3))
    assert st == 429 and "network" in body["error"]["message"]
    _, fid = new_plan(call, guest(4), ip="198.51.100.7")       # another network still works
    assert read(call, fid, guest(4), ip="198.51.100.7")[0] == 200


def test_global_limit_stops_many_guests_on_many_ips(tmp_path, monkeypatch):
    _, call = make(tmp_path, monkeypatch, ai_global_day=3)
    for n in range(3):
        _, fid = new_plan(call, guest(n), ip=f"192.0.2.{n + 1}")
        assert read(call, fid, guest(n), ip=f"192.0.2.{n + 1}")[0] == 200
    _, fid = new_plan(call, guest(9), ip="192.0.2.99")
    st, body = read(call, fid, guest(9), ip="192.0.2.99")
    assert st == 429 and "Brixine has reached today's limit" in body["error"]["message"]


def test_counts_survive_a_restart(tmp_path, monkeypatch):
    _, call = make(tmp_path, monkeypatch, ai_per_user_day=1)
    _, fid = new_plan(call, guest(1))
    assert read(call, fid, guest(1))[0] == 200
    _, call = make(tmp_path, monkeypatch, ai_per_user_day=1)   # new process, same data
    assert read(call, fid, guest(1))[0] == 429


def test_requests_refused_earlier_do_not_use_the_allowance(tmp_path, monkeypatch):
    _, call = make(tmp_path, monkeypatch, ai_per_user_day=1)
    _, fid = new_plan(call, guest(1))
    st, _ = call("POST", f"/api/files/{fid}/extract", b'{"page": 7}', {"X-Brixine-Guest": guest(1)})
    assert st == 400                                            # bad page: no model call, nothing counted
    assert read(call, fid, guest(1))[0] == 200


class FakeSupabase:
    kind, owner = "supabase", "8d9944fa-0000-4000-8000-000000000000"

    def claim(self, *a):
        raise StoreError("missing", 503, "limits_unavailable")


def req(ip="203.0.113.9"):
    return Request("POST", "/", "", lambda h: ip if h == "CF-Connecting-IP" else None, 0, lambda n: b"")


def test_production_fails_closed_without_the_secret_or_the_migration():
    api = Api(Settings(store="supabase", server_secret="", dwg_kind=None, dwg_path=None), MockProvider(ROOT / "fixtures" / "mock"))
    with pytest.raises(ApiError) as e:
        api.claim_ai(req(), FakeSupabase())
    assert e.value.status == 503 and e.value.code == "ai_paused"
    api.s.server_secret = "x" * 40                              # secret set, but the database function is missing
    with pytest.raises(ApiError) as e:
        api.claim_ai(req(), FakeSupabase())
    assert e.value.status == 503


def test_supabase_claim_calls_the_database_function_and_hashes_ips():
    seen = {}

    def handler(r: httpx.Request):
        seen["url"], seen["body"] = str(r.url), json.loads(r.content)
        return httpx.Response(200, json="user")
    st = SupabaseStore("https://x.supabase.co", "pk", "user-token", "uid-1")
    st.http = httpx.Client(transport=httpx.MockTransport(handler), headers=st.http.headers)
    api = Api(Settings(store="supabase", server_secret="s" * 40, dwg_kind=None, dwg_path=None), MockProvider(ROOT / "fixtures" / "mock"))
    with pytest.raises(ApiError) as e:
        api.claim_ai(req("203.0.113.9"), st)
    assert e.value.status == 429 and seen["url"].endswith("/rest/v1/rpc/brixine_claim")
    scopes = {x["scope"]: x for x in seen["body"]["p_limits"]}
    assert scopes["user"]["key"] == "uid-1" and scopes["global"]["key"] == "all"
    assert "203.0.113.9" not in json.dumps(seen["body"]) and len(scopes["ip"]["key"]) == 32

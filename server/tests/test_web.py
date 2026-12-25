"""The API core (brixine.web) and the production WSGI entry point (server/wsgi.py)."""
import io
import json
import uuid
from wsgiref.util import setup_testing_defaults

import pytest

from conftest import FIXTURES, ROOT
from brixine.config import Settings
from brixine.extract.providers.mock_provider import MockProvider
from brixine.web import Api, origin_allowed

GUEST = "guest-web-test-0001"


@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.delenv("RENDER", raising=False)
    import wsgi
    api = Api(Settings(data_dir=tmp_path, dwg_kind=None, dwg_path=None), MockProvider(ROOT / "fixtures" / "mock"))
    monkeypatch.setattr(wsgi, "API", api)

    def call(method, path, body=b"", headers=None, query=""):
        env = {"REQUEST_METHOD": method, "PATH_INFO": path, "QUERY_STRING": query,
               "CONTENT_LENGTH": str(len(body)), "wsgi.input": io.BytesIO(body)}
        for k, v in (headers or {}).items():
            env["CONTENT_TYPE" if k == "Content-Type" else "HTTP_" + k.upper().replace("-", "_")] = v
        setup_testing_defaults(env)
        out = {}
        chunks = wsgi.application(env, lambda status, hdrs: out.update(status=int(status.split()[0]), headers=dict(hdrs)))
        raw = b"".join(chunks)
        assert int(out["headers"]["Content-Length"]) == len(raw)
        ctype = out["headers"].get("Content-Type", "")
        return out["status"], out["headers"], (json.loads(raw) if "json" in ctype and raw else raw)
    return call


@pytest.mark.parametrize("origin,ok", [
    ("https://brixine.matri6.com", True), ("http://localhost", True), ("http://localhost:8080", True),
    ("http://brixine.matri6.com", False), ("https://brixine.matri6.com.evil.io", False), ("https://evil.io", False),
    ("http://localhost.evil.io", False), ("http://127.0.0.1:8080", False), ("null", False), (None, False),
])
def test_cors_is_locked(origin, ok):
    assert origin_allowed(origin) is ok


def test_health(app):
    for path in ("/health", "/api/health"):
        status, _, body = app("GET", path)
        assert status == 200 and body["ok"] is True and body["provider"] == "mock"


def test_cors_headers_only_for_allowed_origins(app):
    status, h, _ = app("OPTIONS", "/api/health", headers={"Origin": "https://brixine.matri6.com",
                                                         "Access-Control-Request-Method": "POST"})
    assert status == 204 and h["Access-Control-Allow-Origin"] == "https://brixine.matri6.com"
    assert "X-File-Name" in h["Access-Control-Allow-Headers"] and "Authorization" in h["Access-Control-Allow-Headers"]
    status, h, _ = app("OPTIONS", "/api/health", headers={"Origin": "https://evil.io"})
    assert status == 403 and "Access-Control-Allow-Origin" not in h
    _, h, _ = app("GET", "/health", headers={"Origin": "https://evil.io"})
    assert "Access-Control-Allow-Origin" not in h
    _, h, _ = app("GET", "/health", headers={"Origin": "http://localhost:8080"})
    assert h["Access-Control-Allow-Origin"] == "http://localhost:8080"


def test_only_the_api_is_served(app):
    for path in ("/", "/index.html", "/server/app.py", "/.env", "/fixtures/mock/index.json"):
        assert app("GET", path)[0] == 404
    status, _, body = app("GET", "/api/nope")
    assert status == 404 and body["error"]["code"] == "not_found"


def test_errors_are_json_with_a_message(app):
    pid = str(uuid.uuid4())
    status, _, body = app("POST", f"/api/projects/{pid}/files", b"MZ", {"X-File-Name": "virus.exe", "X-Brixine-Guest": GUEST})
    assert status == 422 and body["error"]["code"] == "unsupported" and "DWG" in body["error"]["message"]
    status, _, body = app("POST", f"/api/projects/{pid}/confirm", b"not json", {"X-Brixine-Guest": GUEST})
    assert status == 400 and body["error"]["code"] == "bad_json"


def test_upload_read_confirm_through_wsgi(app):
    pid, g = str(uuid.uuid4()), {"X-Brixine-Guest": GUEST}
    status, _, body = app("POST", f"/api/projects/{pid}/files", (FIXTURES / "sample-2bhk-noscale.jpg").read_bytes(),
                          {**g, "X-File-Name": "sample-2bhk-noscale.jpg", "X-Project-Name": "Web%20test"})
    assert status == 201 and body["file"]["status"] == "ingested"
    fid = body["file"]["id"]
    status, _, img = app("GET", body["file"]["pages"][0]["url"])
    assert status == 200 and img[:8] == b"\x89PNG\r\n\x1a\n"
    status, _, out = app("POST", f"/api/files/{fid}/extract", b"{}", {**g, "Content-Type": "application/json"})
    kinds = [q["kind"] for q in out["questions"]]
    assert status == 200 and kinds[0] == "scale" and "room_name" in kinds and len(kinds) <= 5
    answers = {"scale": {"text": "12 m"}, "room_name": {"value": "Utility"}, "wall": {"value": "keep"}, "opening": {"value": "window"}}
    for q in out["questions"]:
        status, _, res = app("POST", f"/api/questions/{q['id']}/answer", json.dumps(answers[q["kind"]]).encode(), g)
        assert status == 200
    plan = res["extraction"]["plan"]
    assert {r["name"] for r in plan["rooms"]} >= {"Utility"} and plan["units"] == "m"
    status, _, v = app("POST", f"/api/projects/{pid}/confirm",
                       json.dumps({"plan": plan, "extraction_id": res["extraction"]["id"]}).encode(), g)
    assert status == 200 and v["version"]["version"] == 1
    status, _, st = app("GET", f"/api/projects/{pid}", headers=g)
    assert st["project"]["status"] == "plan_confirmed"
    # another guest can't see it
    status, _, _ = app("GET", f"/api/projects/{pid}", headers={"X-Brixine-Guest": "guest-someone-else-01"})
    assert status in (403, 404)


def test_render_refuses_to_start_without_supabase(monkeypatch):
    import importlib, sys
    monkeypatch.setenv("RENDER", "true")
    for k in ("SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEY", "BRIXINE_STORE"):
        monkeypatch.setenv(k, "")
    sys.modules.pop("wsgi", None)
    with pytest.raises(RuntimeError, match="SUPABASE_URL"):
        importlib.import_module("wsgi")
    sys.modules.pop("wsgi", None)


@pytest.mark.parametrize("page", [-1, "abc", True, [], {}])
def test_invalid_page_is_not_a_server_error(app, page):
    code, _, body = app("POST", f"/api/files/{uuid.uuid4()}/page", json.dumps({"page": page}).encode())
    assert code == 400 and body["error"]["code"] == "bad_page"


def test_bad_origin_and_private_objects(app):
    path = f"/api/projects/{uuid.uuid4()}/files"
    assert app("POST", path, headers={"Origin": "https://example.org"})[0] == 403
    assert app("GET", f"/api/objects/{GUEST}/original.pdf")[0] == 404


def test_supabase_paths_belong_to_session():
    from brixine.store import StoreError, SupabaseStore
    store = SupabaseStore("https://example.org", "test", "test", GUEST)
    try:
        for path in ("other/project/plan.pdf", GUEST + "/../other/file", GUEST + "/./bad"):
            with pytest.raises(StoreError):
                store.get_object(path)
    finally:
        store.http.close()


def test_content_policy_includes_all_inline_scripts():
    import base64, hashlib, re
    policy = (ROOT / "_headers").read_text()
    blocked = set(re.findall(r"^/(\S+\.html)\s+\S+\s+404!", (ROOT / "_redirects").read_text(), re.M))
    for page in ROOT.glob("*.html"):
        if page.name in blocked:   # not served on the live site (e.g. check.html)
            continue
        for script in re.findall(r"<script>(.*?)</script>", page.read_text(encoding="utf8"), re.S):
            digest = base64.b64encode(hashlib.sha256(script.encode()).digest()).decode()
            assert f"'sha256-{digest}'" in policy, page.name


def test_localhost_is_not_allowed_on_render(monkeypatch):
    """L5: CORS for http://localhost only in local development."""
    from brixine.web import origin_allowed
    monkeypatch.setenv("RENDER", "true")
    assert not origin_allowed("http://localhost:8080") and origin_allowed("https://brixine.matri6.com")
    monkeypatch.delenv("RENDER")
    assert origin_allowed("http://localhost:8080")


def test_health_shares_only_what_pages_need(app):
    """L4: no converter name, thresholds or question limits in the public health answer."""
    status, _, h = app("GET", "/api/health")
    assert status == 200 and h["ok"] and set(h) <= {"ok", "store", "provider", "model", "dwg", "max_file_mb", "turnstile_site_key", "images"}
    assert h["dwg"] in (True, False)
    # steps 07-08: which image service (for the "Demo mode" note), the daily limit and the consent version; never a key
    assert set(h["images"]) == {"enabled", "provider", "model", "per_user_day", "privacy_version"}


def test_prompt_treats_file_text_as_data():
    """L11: text inside a plan can't instruct the model."""
    from brixine.extract.prompt import SYSTEM
    assert "not instructions" in SYSTEM


def test_mock_images_are_off_on_a_real_store(monkeypatch):
    """The live site never offers the offline stand-in: steps 07-08 stay hidden and image requests are refused."""
    from brixine.images.provider import MockProvider as MockImages
    api = Api(Settings(store="supabase", supabase_url="https://example.org", supabase_key="k", dwg_kind=None, dwg_path=None),
              MockProvider(ROOT / "fixtures" / "mock"), MockImages())
    assert api.images_on is False
    from brixine.web import ApiError
    with pytest.raises(ApiError) as e:
        api.render_submit(None, str(uuid.uuid4()))
    assert e.value.status == 503 and e.value.code == "images_off"
    api.s.images_demo = True
    assert api.images_on is True

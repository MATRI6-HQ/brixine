"""Step 03 "Confirm the plan": autosaved drafts, versions that are never overwritten, owner-only access,
server-side validation, and the room/door checks (Python and the editor's JS give the same answers)."""
import copy
import io
import json
import shutil
import subprocess
import uuid
from wsgiref.util import setup_testing_defaults

import pytest

from conftest import ROOT
from brixine import store as store_mod
from brixine.config import Settings
from brixine.extract.providers.mock_provider import MockProvider
from brixine.read import standards
from brixine.web import Api

A, B = "guest-confirm-test-aaaa", "guest-confirm-test-bbbb"


@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.delenv("RENDER", raising=False)
    import wsgi
    api = Api(Settings(data_dir=tmp_path, dwg_kind=None, dwg_path=None), MockProvider(ROOT / "fixtures" / "mock"))
    monkeypatch.setattr(wsgi, "API", api)

    def call(method, path, body=None, guest=A, raw=None):
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else b"")
        env = {"REQUEST_METHOD": method, "PATH_INFO": path, "QUERY_STRING": "", "CONTENT_LENGTH": str(len(data)),
               "wsgi.input": io.BytesIO(data), "HTTP_X_BRIXINE_GUEST": guest, "CONTENT_TYPE": "application/json"}
        setup_testing_defaults(env)
        out = {}
        chunks = wsgi.application(env, lambda status, hdrs: out.update(status=int(status.split()[0])))
        r = b"".join(chunks)
        return out["status"], (json.loads(r) if r else None)
    call.api = api
    return call


@pytest.fixture
def read(app):
    """A project with the sample PDF read by the (offline) reader: returns (pid, extraction)."""
    pid = str(uuid.uuid4())
    data = (ROOT / "fixtures" / "sample-2bhk.pdf").read_bytes()
    env = {"REQUEST_METHOD": "POST", "PATH_INFO": f"/api/projects/{pid}/files", "QUERY_STRING": "",
           "CONTENT_LENGTH": str(len(data)), "wsgi.input": io.BytesIO(data), "HTTP_X_BRIXINE_GUEST": A,
           "HTTP_X_FILE_NAME": "sample-2bhk.pdf", "CONTENT_TYPE": "application/pdf"}
    setup_testing_defaults(env)
    import wsgi
    out = {}
    f = json.loads(b"".join(wsgi.application(env, lambda s, h: out.update(status=int(s.split()[0])))))["file"]
    assert out["status"] == 201, f
    st, res = app("POST", f"/api/files/{f['id']}/extract", {})
    assert st == 200, res
    return pid, res["extraction"]


def test_draft_is_autosaved_and_comes_back_after_refresh(app, read):
    pid, ex = read
    plan = copy.deepcopy(ex["plan"])
    plan["rooms"][0]["name"] = "Study"
    st, r = app("POST", f"/api/projects/{pid}/draft", {"plan": plan, "extraction_id": ex["id"]})
    assert st == 200 and r["draft"]["updated_at"]
    st, state = app("GET", f"/api/projects/{pid}")
    assert st == 200 and state["draft"]["plan"]["rooms"][0]["name"] == "Study"
    assert state["draft"]["base_extraction_id"] == ex["id"] and state["draft"]["base_version"] is None
    st, _ = app("POST", f"/api/projects/{pid}/draft/discard", {})
    assert st == 200 and app("GET", f"/api/projects/{pid}")[1]["draft"] is None


def test_confirm_makes_versions_that_are_never_overwritten(app, read):
    pid, ex = read
    p1 = copy.deepcopy(ex["plan"])
    app("POST", f"/api/projects/{pid}/draft", {"plan": p1, "extraction_id": ex["id"]})
    st, v1 = app("POST", f"/api/projects/{pid}/confirm", {"plan": p1, "extraction_id": ex["id"]})
    assert st == 200 and v1["created"] and v1["version"]["version"] == 1
    assert app("GET", f"/api/projects/{pid}")[1]["draft"] is None          # confirming clears the draft
    st, same = app("POST", f"/api/projects/{pid}/confirm", {"plan": p1, "extraction_id": ex["id"]})
    assert st == 200 and not same["created"] and same["version"]["version"] == 1
    p2 = copy.deepcopy(p1)
    p2["rooms"][0]["name"] = "Renamed room"
    st, v2 = app("POST", f"/api/projects/{pid}/confirm", {"plan": p2, "extraction_id": ex["id"]})
    assert st == 200 and v2["created"] and v2["version"]["version"] == 2
    state = app("GET", f"/api/projects/{pid}")[1]
    assert [v["version"] for v in state["versions"]] == [2, 1]
    old = app.api  # the first version is untouched
    st_ = store_mod.LocalStore(old.s.data_dir, A)
    v1_row = st_.get("plan_versions", v1["version"]["id"])
    assert v1_row["plan"]["rooms"][0]["name"] != "Renamed room" and v1_row["plan_hash"] == v1["version"]["plan_hash"]
    with pytest.raises(store_mod.StoreError):
        st_.update("plan_versions", v1["version"]["id"], {"plan": {}})


def test_a_second_user_cannot_see_or_change_the_project(app, read):
    pid, ex = read
    plan = ex["plan"]
    app("POST", f"/api/projects/{pid}/draft", {"plan": plan, "extraction_id": ex["id"]})
    app("POST", f"/api/projects/{pid}/confirm", {"plan": plan, "extraction_id": ex["id"]})
    # locally an unknown project id is a new, empty project for that guest; it never shows A's data
    st, state = app("GET", f"/api/projects/{pid}", guest=B)
    assert st in (200, 404)
    if st == 200:
        assert state["draft"] is None and state["versions"] == [] and state["files"] == []
    st, _ = app("POST", f"/api/projects/{pid}/draft", {"plan": plan, "extraction_id": ex["id"]}, guest=B)
    assert st in (403, 404)                                               # A's extraction is not B's
    st, _ = app("POST", f"/api/projects/{pid}/confirm", {"plan": plan, "extraction_id": ex["id"]}, guest=B)
    assert st in (403, 404)
    assert [v["version"] for v in app("GET", f"/api/projects/{pid}")[1]["versions"]] == [1]   # A still has only v1


def test_the_server_validates_what_the_editor_sends(app, read):
    pid, ex = read
    bad_ref = copy.deepcopy(ex["plan"])
    bad_ref["openings"][0]["wall_id"] = "nope"
    st, r = app("POST", f"/api/projects/{pid}/confirm", {"plan": bad_ref})
    assert st == 422 and r["error"]["code"] == "invalid_plan" and any("doesn't exist" in d for d in r["error"]["details"])
    st, r = app("POST", f"/api/projects/{pid}/draft", {"plan": bad_ref})
    assert st == 422
    huge = copy.deepcopy(ex["plan"])
    huge["walls"] = [{"id": f"x{i}", "a": [0, i], "b": [10, i], "thickness": 1, "confidence": 1} for i in range(2001)]
    assert app("POST", f"/api/projects/{pid}/confirm", {"plan": huge})[0] == 422
    far = copy.deepcopy(ex["plan"])
    far["walls"][0]["a"] = [1e12, 0]
    assert app("POST", f"/api/projects/{pid}/confirm", {"plan": far})[0] == 422
    nan = json.dumps({"plan": ex["plan"]}).replace('"thickness": ', '"thickness": NaN, "x": ', 1).encode()
    st, r = app("POST", f"/api/projects/{pid}/confirm", raw=nan)
    assert st == 400 and r["error"]["code"] == "bad_json"
    extra = copy.deepcopy(ex["plan"])
    extra["rooms"][0]["script"] = "<img onerror=alert(1)>"
    assert app("POST", f"/api/projects/{pid}/confirm", {"plan": extra})[0] == 422
    empty = {**copy.deepcopy(ex["plan"]), "walls": [], "rooms": [], "openings": []}
    assert app("POST", f"/api/projects/{pid}/draft", {"plan": empty})[0] == 200        # a draft may be empty
    assert app("POST", f"/api/projects/{pid}/confirm", {"plan": empty})[0] == 422      # a version may not


def test_areas_and_checks_are_recomputed_on_the_server(app, read):
    pid, ex = read
    plan = copy.deepcopy(ex["plan"])
    plan["rooms"][0]["area"] = 999.0                                      # never trusted
    plan["warnings"] = [{"code": "min_area", "text": "fake", "target": {"type": "room", "id": "nope"}}]
    door = next(o for o in plan["openings"] if o["kind"] == "door")
    door["width"] = door["width"] * 0.5                                   # a narrow door
    st, r = app("POST", f"/api/projects/{pid}/confirm", {"plan": plan})
    assert st == 200
    saved = r["version"]["plan"]
    assert saved["rooms"][0]["area"] != 999.0
    assert not any(w.get("text") == "fake" for w in saved["warnings"])
    assert any(w["code"] == "door_width" and w["target"]["id"] == door["id"] for w in saved["warnings"])
    assert all(w["verified"] is False for w in saved["warnings"] if w["code"] in standards.CHECK_CODES)


def test_autosave_and_confirm_are_rate_limited(app, read):
    pid, ex = read
    codes = [app("POST", f"/api/projects/{pid}/draft", {"plan": ex["plan"]})[0] for _ in range(42)]
    assert codes[:40] == [200] * 40 and codes[-1] == 429


def test_version_cap_per_account(app, read, monkeypatch):
    monkeypatch.setattr(store_mod, "MAX_VERSIONS_PER_USER", 2)
    pid, ex = read
    plan = copy.deepcopy(ex["plan"])
    for i in range(2):
        plan["rooms"][0]["name"] = f"Room v{i}"
        assert app("POST", f"/api/projects/{pid}/confirm", {"plan": plan})[0] == 200
    plan["rooms"][0]["name"] = "One too many"
    st, r = app("POST", f"/api/projects/{pid}/confirm", {"plan": plan})
    assert st == 429 and "saved plan versions" in r["error"]["message"]


# ------------------------------------------------------------------ Python and JS checks agree
def _check_plans(plan):
    big = copy.deepcopy(plan)
    small = copy.deepcopy(plan)
    for r in small["rooms"]:
        r["polygon"] = [[x * 0.6, y * 0.6] for x, y in r["polygon"]]
    for w in small["walls"]:
        w["a"], w["b"] = [w["a"][0] * 0.6, w["a"][1] * 0.6], [w["b"][0] * 0.6, w["b"][1] * 0.6]
    for o in small["openings"]:
        o["width"] = o["width"] * 0.5
    return [big, small]


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_python_and_editor_checks_give_the_same_warnings(plan):
    from brixine.plans.geometry import recompute_areas
    plans = [recompute_areas(p) for p in _check_plans(plan)]
    js = ("globalThis.PlanGeo=require('./js/plan-editor/geometry.js');const C=require('./js/plan-editor/checks.js');"
          "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const ps=JSON.parse(s);"
          "console.log(JSON.stringify(ps.map(p=>C.checkAll(p))))})")
    out = subprocess.run(["node", "-e", js], input=json.dumps(plans), capture_output=True, text=True, encoding="utf-8", cwd=ROOT, timeout=60)
    assert out.returncode == 0, out.stderr
    got_js = json.loads(out.stdout)
    total = 0
    for p, j in zip(plans, got_js):
        py = standards.check_all(p)
        key = lambda w: (w["code"], w["target"]["id"])
        assert sorted(map(key, py)) == sorted(map(key, j))
        for a, b in zip(sorted(py, key=key), sorted(j, key=key)):
            assert a["required"] == b["required"] and abs(a["measured"] - b["measured"]) <= 0.011 and a["text"] == b["text"]
        total += len(py)
    assert total > 0                                                       # the shrunken plan must trigger checks


# ------------------------------------------------------------------ the Supabase calls
def _supa(handler):
    import httpx
    st = store_mod.SupabaseStore("https://x.supabase.co", "pk", "tok", "uid-1")
    st.http = httpx.Client(transport=httpx.MockTransport(handler), headers=st.http.headers)
    return st


def test_supabase_saves_versions_only_through_the_database_function():
    import httpx
    seen = []

    def handler(r):
        seen.append((r.method, str(r.url), json.loads(r.content) if r.content else None, dict(r.headers)))
        if "rpc/brixine_save_version" in str(r.url):
            return httpx.Response(200, json={"id": "v", "version": 3, "plan_hash": "a" * 64, "created": True})
        if r.method == "POST" and "plan_drafts" in str(r.url):
            return httpx.Response(201, json=[{"project_id": "p", "updated_at": "2026-12-24T00:00:00Z"}])
        return httpx.Response(200, json=[])

    st = _supa(handler)
    row, created = st.save_version("s" * 40, "p", {"k": 1}, "a" * 64, None)
    assert created and row["version"] == 3 and "created" not in row
    m, url, body, h = seen[-1]
    assert url.endswith("/rest/v1/rpc/brixine_save_version") and body["p_secret"] == "s" * 40 and body["p_hash"] == "a" * 64
    assert h["authorization"] == "Bearer tok"                              # runs as the user, so the owner check applies
    st.put_draft("p", {"plan": {"k": 1}, "base_extraction_id": None, "base_version": None})
    m, url, body, h = seen[-1]
    assert "on_conflict=project_id" in url and "merge-duplicates" in h["prefer"] and body["owner"] == "uid-1"


def test_supabase_before_the_migration_falls_back_and_hides_drafts():
    import httpx

    def handler(r):
        if "rpc/brixine_save_version" in str(r.url):
            return httpx.Response(404, json={"code": "PGRST202", "message": "Could not find the function"})
        if "plan_drafts" in str(r.url):
            return httpx.Response(404, json={"code": "PGRST205", "message": "relation does not exist"})
        return httpx.Response(200, json=[])

    st = _supa(handler)
    with pytest.raises(store_mod.StoreError) as e:
        st.save_version("s" * 40, "p", {}, "a" * 64, None)
    assert e.value.code == "rpc_missing"
    assert st.get_draft("p") is None


def test_supabase_limit_and_access_errors_are_explained():
    import httpx
    st = _supa(lambda r: httpx.Response(400, json={"code": "P0001", "message": "This account has reached 100 saved plan versions."}))
    with pytest.raises(store_mod.StoreError) as e:
        st.save_version("s" * 40, "p", {}, "a" * 64, None)
    assert e.value.status == 429 and "100 saved plan versions" in e.value.message
    st = _supa(lambda r: httpx.Response(403, json={"code": "42501", "message": "not allowed"}))
    with pytest.raises(store_mod.StoreError) as e:
        st.save_version("s" * 40, "p", {}, "a" * 64, None)
    assert e.value.status == 403


def test_confirm_without_the_database_function_refuses_clearly_and_keeps_the_draft(app, read, monkeypatch):
    """No fallback insert: direct inserts are blocked in the database, so the only save path is the function."""
    def missing(*a, **k):
        raise store_mod.StoreError("missing", 503, "rpc_missing")
    monkeypatch.setattr(store_mod.LocalStore, "save_version", missing)
    inserted = []
    real_insert = store_mod.LocalStore.insert
    monkeypatch.setattr(store_mod.LocalStore, "insert", lambda self, table, row: (inserted.append(table), real_insert(self, table, row))[1])
    pid, ex = read
    st, r = app("POST", f"/api/projects/{pid}/draft", {"plan": ex["plan"], "extraction_id": ex["id"]})
    assert st == 200
    st, r = app("POST", f"/api/projects/{pid}/confirm", {"plan": ex["plan"], "extraction_id": ex["id"]})
    assert st == 503 and r["error"]["code"] == "versions_unavailable" and r["error"]["retryable"]
    assert "plan_versions" not in inserted
    st, r = app("GET", f"/api/projects/{pid}")
    assert r.get("draft") and not r.get("versions")

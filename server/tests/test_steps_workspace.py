"""Steps 04-08 working state: autosaved, checked key by key, owner only, and it brings a refresh back
to the same step."""
import io
import json
import uuid
from wsgiref.util import setup_testing_defaults

import pytest

from conftest import ROOT
from brixine.config import Settings
from brixine.extract.providers.mock_provider import MockProvider
from brixine.web import Api
from brixine.workspace import WorkspaceError, merge

A, B = "guest-ws-test-aaaaaaaa", "guest-ws-test-bbbbbbbb"


@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.delenv("RENDER", raising=False)
    import wsgi
    api = Api(Settings(data_dir=tmp_path, dwg_kind=None, dwg_path=None), MockProvider(ROOT / "fixtures" / "mock"))
    monkeypatch.setattr(wsgi, "API", api)

    def call(method, path, body=None, guest=A, raw=None, headers=None):
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else b"")
        env = {"REQUEST_METHOD": method, "PATH_INFO": path, "QUERY_STRING": "", "CONTENT_LENGTH": str(len(data)),
               "wsgi.input": io.BytesIO(data), "HTTP_X_BRIXINE_GUEST": guest, "CONTENT_TYPE": "application/json"}
        for k, v in (headers or {}).items():
            env["HTTP_" + k.upper().replace("-", "_")] = v
        setup_testing_defaults(env)
        out = {}
        chunks = wsgi.application(env, lambda status, hdrs: out.update(status=int(status.split()[0])))
        r = b"".join(chunks)
        return out["status"], (json.loads(r) if r else None)
    call.api = api
    return call


def confirmed(app, sample="sample-2bhk.pdf", guest=A):
    """A project whose plan is read (offline) and confirmed. Returns (pid, version)."""
    pid = str(uuid.uuid4())
    data = (ROOT / "fixtures" / sample).read_bytes()
    st, res = app("POST", f"/api/projects/{pid}/files", raw=data, guest=guest, headers={"X-File-Name": sample})
    assert st == 201, res
    st, res = app("POST", f"/api/files/{res['file']['id']}/extract", {}, guest=guest)
    assert st == 200, res
    st, res = app("POST", f"/api/projects/{pid}/confirm", {"plan": res["extraction"]["plan"], "extraction_id": res["extraction"]["id"]}, guest=guest)
    assert st == 200, res
    return pid, res["version"]


def test_workspace_round_trip_and_resume(app):
    pid, v = confirmed(app)
    st, res = app("GET", f"/api/projects/{pid}")
    assert st == 200 and res["workspace"] == {} and res["project"]["current_plan_version"] == 1
    patch = {"ui_step": 5, "model": {"heights": {"ceiling": 3.2}, "heights_set": True, "furniture": False, "view": "walk"},
             "survey": {"answers": {"buyer": "families", "colours": ["warm", "earthy"]}, "done": False}}
    st, res = app("POST", f"/api/projects/{pid}/workspace", {"patch": patch})
    assert st == 200, res
    st, res = app("GET", f"/api/projects/{pid}")
    ws = res["workspace"]
    assert ws["ui_step"] == 5 and ws["model"]["heights"] == {"ceiling": 3.2} and ws["model"]["furniture"] is False
    assert ws["survey"]["answers"]["colours"] == ["warm", "earthy"]
    assert res["project"]["step"] == 5 and res["project"]["status"] == "survey"
    # a later patch replaces only its own keys
    app("POST", f"/api/projects/{pid}/workspace", {"patch": {"style": {"picked": "japandi", "likes": ["japandi-1", "japandi-1"]}}})
    ws = app("GET", f"/api/projects/{pid}")[1]["workspace"]
    assert ws["ui_step"] == 5 and ws["style"] == {"picked": "japandi", "likes": ["japandi-1"]}


def test_progress_never_moves_before_a_confirmed_plan(app):
    pid = str(uuid.uuid4())
    app("GET", f"/api/projects/{pid}")                       # local projects are made on first touch
    st, res = app("POST", f"/api/projects/{pid}/workspace", {"patch": {"ui_step": 7}})
    assert st == 200
    assert app("GET", f"/api/projects/{pid}")[1]["project"]["step"] == 1


def test_only_the_owner_sees_or_changes_the_workspace(app):
    pid, _ = confirmed(app)
    app("POST", f"/api/projects/{pid}/workspace", {"patch": {"ui_step": 4}})
    st, res = app("GET", f"/api/projects/{pid}", guest=B)
    assert st in (403, 404)
    st, res = app("POST", f"/api/projects/{pid}/workspace", {"patch": {"ui_step": 8}}, guest=B)
    assert st in (403, 404), res
    assert app("GET", f"/api/projects/{pid}")[1]["workspace"]["ui_step"] == 4


@pytest.mark.parametrize("patch", [
    {}, {"nope": 1}, {"ui_step": 9}, {"ui_step": "4"}, {"model": {"heights": {"ceiling": 50}}},
    {"model": {"view": "dollhouse"}}, {"survey": {"answers": {"x" * 80: "a"}}}, {"style": {"picked": "<script>"}},
    {"views": {"r1": {"camera": {"pos": [0, 1]}}}}, {"survey": {"answers": {"free": "x" * 700}}},
    {"heads": {"a": 5}}, {"model": {"heights": {"door": float("nan")}}},
])
def test_bad_patches_are_refused(app, patch):
    pid, _ = confirmed(app)
    raw = json.dumps({"patch": patch}).replace("NaN", "1e999").encode()
    st, res = app("POST", f"/api/projects/{pid}/workspace", raw=raw)
    assert st == 400, (patch, res)


def test_size_cap():
    with pytest.raises(WorkspaceError):
        merge({}, {"style": {"picked": None, "likes": [f"id-{i}" for i in range(61)]}})
    big = {"heads": {("k%d" % i).ljust(60, "x"): ("v%d" % i).ljust(60, "y") for i in range(450)},
           "survey": {"answers": {f"q{i}": "x" * 600 for i in range(20)}}}
    with pytest.raises(WorkspaceError):
        merge({}, big)

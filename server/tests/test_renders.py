"""Steps 07-08 AI images: jobs (submit, short status checks), one payment per request, the structure check
with one retry and a visible warning, daily limits that fail closed, owner-only access, and the FLUX
client's request shape. No network: the mock provider and httpx.MockTransport."""
import base64
import io
import json
import uuid

import httpx
import pytest
from PIL import Image, ImageOps

from conftest import ROOT
from brixine.config import Settings
from brixine.extract.providers.mock_provider import MockProvider as MockReader
from brixine.images import check as structure
from brixine.images.provider import BflProvider, MockProvider, ProviderError
from brixine.renders import RENDER_PRIVACY_VERSION, build_prompt
from brixine.store import LocalStore, StoreError
from brixine.web import Api
from test_steps_workspace import A, B, confirmed

FIX = ROOT / "server" / "tests" / "fixtures" / "renders"


def data_url(path_or_bytes, kind):
    raw = path_or_bytes if isinstance(path_or_bytes, bytes) else path_or_bytes.read_bytes()
    return f"data:image/{kind};base64," + base64.b64encode(raw).decode()


VIEW = data_url(FIX / "2bhk-living-view.jpg", "jpeg")
MASK = data_url(FIX / "2bhk-living-mask.png", "png")
CAM = {"pos": [5.3, 1.45, -1.2], "yaw": 3.9, "pitch": -0.1, "fov": 62, "near": 0.05, "hide": []}


@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.delenv("RENDER", raising=False)
    import wsgi
    from wsgiref.util import setup_testing_defaults
    s = Settings(data_dir=tmp_path, dwg_kind=None, dwg_path=None, images_per_user_day=12, images_per_ip_day=20, images_global_day=60)
    images = MockProvider(delay=0)
    api = Api(s, MockReader(ROOT / "fixtures" / "mock"), images)
    monkeypatch.setattr(wsgi, "API", api)

    def call(method, path, body=None, guest=A, raw=None, headers=None):
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else b"")
        env = {"REQUEST_METHOD": method, "PATH_INFO": path, "QUERY_STRING": "", "CONTENT_LENGTH": str(len(data)),
               "wsgi.input": io.BytesIO(data), "HTTP_X_BRIXINE_GUEST": guest, "CONTENT_TYPE": "application/json"}
        for k, v in (headers or {}).items():
            env["HTTP_" + k.upper().replace("-", "_")] = v
        setup_testing_defaults(env)
        out = {}
        chunks = wsgi.application(env, lambda status, hdrs: out.update(status=int(status.split()[0]), headers=dict(hdrs)))
        r = b"".join(chunks)
        ctype = out["headers"].get("Content-Type", "")
        return out["status"], (json.loads(r) if r and "json" in ctype else r)
    call.api, call.images, call.s = api, images, s
    return call


def ready(app, guest=A, style="japandi", consent=True):
    pid, v = confirmed(app, guest=guest)
    patch = {"style": {"picked": style, "likes": []}}
    if consent:
        patch["render_consent"] = RENDER_PRIVACY_VERSION
    st, res = app("POST", f"/api/projects/{pid}/workspace", {"patch": patch}, guest=guest)
    assert st == 200, res
    room = next(r for r in v["plan"]["rooms"] if "Living" in r["name"])
    return pid, v, room


def body(v, room, **kw):
    return {"plan_version_id": v["id"], "room_id": room["id"], "camera": CAM, "view": VIEW, "mask": MASK, **kw}


def finish(app, rid, guest=A, n=10):
    for _ in range(n):
        st, res = app("GET", f"/api/renders/{rid}", guest=guest)
        assert st == 200, res
        if res["render"]["status"] in ("done", "failed"):
            return res["render"]
    raise AssertionError("still running: " + res["render"]["status"])


# ----------------------------------------------------------------------------- the job
def test_submit_returns_at_once_then_status_checks_finish_it(app):
    pid, v, room = ready(app)
    st, res = app("POST", f"/api/projects/{pid}/renders", body(v, room))
    assert st == 201 and res["created"] is True
    r = res["render"]
    assert r["status"] == "rendering" and r["attempts"] == 1 and r["label"] == "AI visualisation"
    assert r["plan_version_id"] == v["id"] and r["plan_version"] == 1 and r["style"] == "japandi"
    done = finish(app, r["id"])
    assert done["status"] == "done" and done["mismatch"] is False and done["attempts"] == 1
    assert done["check_result"]["passed"] is True and done["check_result"]["score"] > 0.8
    assert done["result_url"] and done["view_url"] and done["overlay_url"]
    # the saved files are served to their owner only (local mode: unguessable guest path)
    st, img = app("GET", done["result_url"])
    assert st == 200 and img[:2] == b"\xff\xd8"
    # and they come back with the project, so a refresh finds them
    st, state = app("GET", f"/api/projects/{pid}")
    assert [x["id"] for x in state["renders"]] == [r["id"]]


def test_double_click_or_refresh_never_pays_twice(app):
    pid, v, room = ready(app)
    app.s.images_per_user_day = 1
    first = app("POST", f"/api/projects/{pid}/renders", body(v, room))[1]["render"]
    st, again = app("POST", f"/api/projects/{pid}/renders", body(v, room))
    assert st == 200 and again["created"] is False and again["render"]["id"] == first["id"]
    assert app.images.calls == 1
    # "Try again" sends a new nonce: a new request, and here the daily limit says no
    st, res = app("POST", f"/api/projects/{pid}/renders", body(v, room, nonce="again-1"))
    assert st == 201 and res["render"]["status"] == "failed" and res["render"]["error_code"] == "image_limit"
    assert "today" in res["render"]["error"] and app.images.calls == 1


def test_a_mismatch_is_retried_once(app):
    pid, v, room = ready(app)
    app.images.mismatch = "first"
    r = app("POST", f"/api/projects/{pid}/renders", body(v, room))[1]["render"]
    done = finish(app, r["id"])
    assert done["status"] == "done" and done["attempts"] == 2 and done["mismatch"] is False
    tries = done["check_result"]["attempts"]
    assert [t["passed"] for t in tries] == [False, True] and app.images.calls == 2


def test_a_mismatch_after_the_retry_is_shown_never_hidden(app):
    pid, v, room = ready(app)
    app.images.mismatch = "always"
    r = app("POST", f"/api/projects/{pid}/renders", body(v, room))[1]["render"]
    done = finish(app, r["id"])
    assert done["status"] == "done" and done["mismatch"] is True and done["attempts"] == 2
    assert done["check_result"]["passed"] is False and done["check_result"]["reasons"]
    assert done["result_url"] and done["overlay_url"]          # the image is kept, with its warning
    assert app.images.calls == 2                               # one retry, not more


def test_retries_count_towards_the_daily_limit(app):
    pid, v, room = ready(app)
    app.s.images_per_user_day = 1
    app.images.mismatch = "always"
    r = app("POST", f"/api/projects/{pid}/renders", body(v, room))[1]["render"]
    done = finish(app, r["id"])
    assert done["attempts"] == 1 and done["mismatch"] is True and "Not retried" in done["check_result"]["note"]
    assert app.images.calls == 1


@pytest.mark.parametrize("scope, field", [("ip", "images_per_ip_day"), ("global", "images_global_day")])
def test_network_and_site_limits(app, scope, field):
    pid, v, room = ready(app)
    setattr(app.s, field, 1)
    assert app("POST", f"/api/projects/{pid}/renders", body(v, room))[1]["render"]["status"] == "rendering"
    pid2, v2, room2 = ready(app, guest=B)
    r = app("POST", f"/api/projects/{pid2}/renders", body(v2, room2), guest=B)[1]["render"]
    assert r["status"] == "failed" and r["error_code"] == "image_limit"


def test_limits_that_cannot_be_checked_mean_no_image(app, monkeypatch):
    pid, v, room = ready(app)

    def broken(self, *a, **k):
        raise StoreError("db down", 503, "store_error")
    monkeypatch.setattr(LocalStore, "claim", broken)
    r = app("POST", f"/api/projects/{pid}/renders", body(v, room))[1]["render"]
    assert r["status"] == "failed" and r["error_code"] == "images_paused" and app.images.calls == 0


def test_supabase_mode_without_the_server_secret_makes_no_image():
    api = Api(Settings(store="supabase", server_secret="", dwg_kind=None, dwg_path=None), MockReader(ROOT / "fixtures" / "mock"), MockProvider(delay=0))
    class S:
        kind, owner = "supabase", "u"
    with pytest.raises(StoreError) as e:
        api.claim_image(type("R", (), {"headers": lambda self, h: None, "remote_addr": "1.2.3.4"})(), S())
    assert e.value.code == "images_paused"


# ----------------------------------------------------------------------------- owners only
def test_a_second_user_cannot_see_or_change_anything(app):
    pid, v, room = ready(app)
    r = app("POST", f"/api/projects/{pid}/renders", body(v, room))[1]["render"]
    finish(app, r["id"])
    st, res = app("GET", f"/api/renders/{r['id']}", guest=B)
    assert st == 404
    st, res = app("POST", f"/api/projects/{pid}/renders", body(v, room), guest=B)
    assert st in (403, 404)
    st, res = app("GET", f"/api/projects/{pid}", guest=B)
    assert st in (403, 404) or res.get("renders") == []
    # B can't fetch A's files by path either: guest ids are part of the path and B doesn't know A's
    assert app("GET", "/api/objects/" + f"{B}/{pid}/renders/{r['id']}/result-1.jpg", guest=B)[0] == 404


def test_render_rows_are_written_only_through_the_render_calls(tmp_path):
    st = LocalStore(tmp_path, A)
    with pytest.raises(StoreError):
        st.insert("renders", {"id": str(uuid.uuid4()), "project_id": "p"})
    with pytest.raises(StoreError):
        st.update("renders", "x", {"status": "done"})
    with pytest.raises(StoreError):
        st.render_update("", "x", {"plan_version_id": "y"})


# ----------------------------------------------------------------------------- checks on what is sent
def _flipped_view():
    im = Image.open(FIX / "2bhk-living-view.jpg")
    out = io.BytesIO()
    ImageOps.mirror(im).save(out, "JPEG")
    return out.getvalue()


@pytest.mark.parametrize("change, code", [
    ({"view": "data:image/gif;base64,R0lGODlhAQABAAAAACw="}, "bad_image"),
    ({"view": "https://example.com/x.jpg"}, "bad_image"),
    ({"mask": VIEW.replace("image/jpeg", "image/png")}, "bad_image"),            # a photo is not a mask
    ({"mask": data_url(FIX / "2bhk-living-view.jpg", "jpeg")}, "bad_image"),     # mask must be PNG
    ({"room_id": "nope"}, "bad_room"),
    ({"camera": {"pos": [1, 2]}}, "bad_camera"),
    ({"camera": {**CAM, "hide": ["<x>"]}}, "bad_camera"),
    ({"plan_version_id": str(uuid.uuid4())}, "plan_changed"),
    ({"nonce": "../../x"}, "bad_request"),
    ({"kind": "video"}, "bad_request"),
])
def test_uploads_are_checked(app, change, code):
    pid, v, room = ready(app)
    st, res = app("POST", f"/api/projects/{pid}/renders", {**body(v, room), **change})
    assert st >= 400 and res["error"]["code"] == code, res
    assert app.images.calls == 0


def test_size_and_dimensions_are_checked(app):
    pid, v, room = ready(app)
    small = io.BytesIO()
    Image.new("RGB", (320, 240), "white").save(small, "JPEG")
    st, res = app("POST", f"/api/projects/{pid}/renders", {**body(v, room), "view": data_url(small.getvalue(), "jpeg")})
    assert st == 400 and "pixels" in res["error"]["message"]
    big = "data:image/jpeg;base64," + "A" * (6 * 1024 * 1024)
    st, res = app("POST", f"/api/projects/{pid}/renders", {**body(v, room), "view": big})
    assert st in (400, 413)


def test_consent_and_style_come_first(app):
    pid, v, room = ready(app, consent=False)
    st, res = app("POST", f"/api/projects/{pid}/renders", body(v, room))
    assert st == 428 and res["error"]["code"] == "consent_needed"
    app("POST", f"/api/projects/{pid}/workspace", {"patch": {"render_consent": RENDER_PRIVACY_VERSION, "style": {"picked": None, "likes": []}}})
    st, res = app("POST", f"/api/projects/{pid}/renders", body(v, room))
    assert st == 400 and res["error"]["code"] == "no_style"


def test_a_new_plan_version_keeps_older_images_marked_with_their_version(app):
    pid, v, room = ready(app)
    r = app("POST", f"/api/projects/{pid}/renders", body(v, room))[1]["render"]
    finish(app, r["id"])
    plan = json.loads(json.dumps(v["plan"]))
    plan["rooms"][0]["name"] = plan["rooms"][0]["name"] + " (big)"
    st, res = app("POST", f"/api/projects/{pid}/confirm", {"plan": plan})
    assert st == 200 and res["version"]["version"] == 2
    st, state = app("GET", f"/api/projects/{pid}")
    assert [x["plan_version"] for x in state["renders"]] == [1]       # kept, labelled v1
    st, res = app("POST", f"/api/projects/{pid}/renders", body(v, room))
    assert st == 409 and res["error"]["code"] == "plan_changed"     # new images only for the current version


def test_the_prompt_uses_server_text_only():
    p = build_prompt("Living / Dining", "tropical", {"buyer": "young_family", "place": {"city": "Kochi <b>", "climate": "warm_humid"},
                                                     "colours": ["earthy"], "notes": "A reading nook   by the window."})
    assert "living and dining room" in p and "Japandi" not in p
    assert "young families" in p and "warm and humid climate (Kochi b)" in p and "terracotta and earth" in p
    assert "Do not add, remove or move any wall, door or window" in p and "<" not in p
    assert "Designer's note: A reading nook by the window." in p


# ----------------------------------------------------------------------------- the structure check
def test_structure_check_on_real_3d_views():
    for name in ("2bhk-living", "lshape-kitchen"):
        mask = (FIX / f"{name}-mask.png").read_bytes()
        view = (FIX / f"{name}-view.jpg").read_bytes()
        same = structure.check(mask, view)
        assert same.passed and same.score > 0.75 and same.overlay[:4] == b"\x89PNG", (name, same.as_dict())
        flipped = io.BytesIO()
        ImageOps.mirror(Image.open(io.BytesIO(view))).save(flipped, "JPEG")
        bad = structure.check(mask, flipped.getvalue())
        assert not bad.passed and bad.reasons, (name, bad.as_dict())
    other = structure.check((FIX / "2bhk-living-mask.png").read_bytes(), (FIX / "lshape-kitchen-view.jpg").read_bytes())
    assert not other.passed


# ----------------------------------------------------------------------------- the FLUX client
def test_bfl_client_sends_the_documented_request_and_reads_results():
    seen = []

    def handler(req: httpx.Request):
        seen.append(req)
        if req.method == "POST":
            return httpx.Response(200, json={"id": "j1", "polling_url": "https://api.us1.bfl.ai/v1/get_result?id=j1", "cost": 3})
        if "get_result" in str(req.url):
            n = sum(1 for r in seen if "get_result" in str(r.url))
            if n == 1:
                return httpx.Response(200, json={"id": "j1", "status": "Pending"})
            return httpx.Response(200, json={"id": "j1", "status": "Ready", "result": {"sample": "https://delivery-us1.bfl.ai/x.jpeg"}, "cost": 3})
        return httpx.Response(200, content=b"\xff\xd8jpeg")
    p = BflProvider("k" * 30, httpx.Client(transport=httpx.MockTransport(handler)))
    job = p.submit("a prompt", b"img", b"mask")
    sent = json.loads(seen[0].content)
    assert str(seen[0].url) == "https://api.bfl.ai/v1/flux-3.1-image" and seen[0].headers["x-key"] == "k" * 30
    assert sent["resolution"] == "1k" and sent["mode"] == "quality" and sent["images"] == [base64.b64encode(b"img").decode()]
    assert sent["mask"] == base64.b64encode(b"mask").decode() and sent["aspect_ratio"] == "match_first_image"
    assert job.cost_usd == 0.03 and job.ref == {"id": "j1", "polling_url": "https://api.us1.bfl.ai/v1/get_result?id=j1"}
    assert p.poll(job.ref).state == "pending"
    done = p.poll(job.ref)
    assert done.state == "ready" and done.url.startswith("https://delivery-us1.bfl.ai/")
    assert p.fetch(done.url) == b"\xff\xd8jpeg"


@pytest.mark.parametrize("status, state, code", [("Request Moderated", "failed", "moderated"), ("Content Moderated", "failed", "moderated"),
                                                 ("Task not found", "failed", "expired"), ("Error", "failed", "provider_error"),
                                                 ("Generating", "pending", "")])
def test_bfl_statuses(status, state, code):
    p = BflProvider("k", httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"status": status}))))
    res = p.poll({"polling_url": "https://api.bfl.ai/v1/get_result?id=1"})
    assert res.state == state and res.code == code


def test_bfl_client_only_talks_to_bfl_hosts():
    p = BflProvider("k", httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(200, json={
        "id": "j", "polling_url": "https://evil.example/steal"}))))
    with pytest.raises(ProviderError):
        p.submit("x", b"i")
    assert p.poll({"polling_url": "http://api.bfl.ai/x"}).state == "failed"
    assert p.poll({"polling_url": "https://bfl.ai.evil.example/x"}).state == "failed"
    with pytest.raises(ProviderError):
        p.fetch("https://169.254.169.254/latest")


@pytest.mark.parametrize("code, err", [(402, "provider_credit"), (429, "provider_busy"), (422, "provider_refused"), (500, "provider_error")])
def test_bfl_submit_errors(code, err):
    p = BflProvider("k", httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(code, json={}))))
    with pytest.raises(ProviderError) as e:
        p.submit("x", b"i")
    assert e.value.code == err


def test_the_key_never_reaches_the_browser(app, monkeypatch):
    st, h = app("GET", "/api/health")
    assert h["images"]["provider"] == "mock" and "key" not in json.dumps(h["images"]).lower()

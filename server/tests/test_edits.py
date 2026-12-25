"""Step 08 edit by typing: building changes never reach the AI, the ID mask limits what may change (and the
server pastes the rest back), each edit is a new version with a parent, the structure check runs on every
edit, limits count edits, and only the owner can edit."""
import io
import json

import numpy as np
import pytest
from PIL import Image

from conftest import ROOT
from brixine import edits
from brixine.images import check as structure
from test_renders import FIX, app, body, finish, ready  # noqa: F401  (app is a fixture)
from test_steps_workspace import A, B

CASES = json.loads((ROOT / "server" / "tests" / "fixtures" / "edit_cases.json").read_text(encoding="utf-8"))["cases"]


@pytest.mark.parametrize("case", CASES, ids=[c["text"] for c in CASES])
def test_the_words_decide_what_may_change(case):
    assert edits.structural(case["text"]) == case["go"]
    if case["go"] is None:
        assert edits.guess_areas(case["text"]) == case["areas"]


def done_render(app):
    pid, v, room = ready(app)
    r = app("POST", f"/api/projects/{pid}/renders", body(v, room))[1]["render"]
    return pid, v, finish(app, r["id"])


def edit(app, pid, v, parent, text, guest=A, **kw):
    return app("POST", f"/api/projects/{pid}/renders", {"kind": "edit", "plan_version_id": v["id"], "parent_id": parent["id"], "text": text, **kw},
               guest=guest)


def img(app, url):
    st, raw = app("GET", url)
    assert st == 200
    return np.asarray(Image.open(io.BytesIO(raw)).convert("RGB"), dtype=np.int16)


def test_an_edit_changes_only_its_area_and_is_a_new_version(app):
    pid, v, orig = done_render(app)
    st, res = edit(app, pid, v, orig, "Wooden floor")
    assert st == 201, res
    r = res["render"]
    assert r["kind"] == "edit" and r["parent_id"] == orig["id"] and r["edit_text"] == "Wooden floor"
    assert r["room_id"] == orig["room_id"] and r["plan_version_id"] == v["id"] and r["style"] == orig["style"]
    assert r["check_result"]["areas"] == ["floor"]
    done = finish(app, r["id"])
    assert done["status"] == "done" and done["check_result"]["score"] is not None     # the structure check ran
    before, after = img(app, orig["result_url"]), img(app, done["result_url"])
    lab = structure.labels_from_mask(Image.open(FIX / "2bhk-living-mask.png"), (after.shape[1], after.shape[0]))
    floor = structure._dilate(lab == structure.NAMES.index("floor"), 8)
    if before.shape != after.shape:
        before = np.asarray(Image.fromarray(before.astype(np.uint8)).resize((after.shape[1], after.shape[0])), dtype=np.int16)
    diff = np.abs(after - before).mean(-1)
    assert diff[~floor].mean() < 3.0          # everything outside the floor is kept (JPEG noise only)
    assert diff[floor].mean() > 6.0           # the floor did change
    # the original is kept, and both come back with the project (history)
    st, state = app("GET", f"/api/projects/{pid}")
    assert {x["id"] for x in state["renders"]} == {orig["id"], r["id"]}
    assert all(x["mask_url"] for x in state["renders"])


def test_building_changes_never_reach_the_ai_or_the_limit(app):
    pid, v, orig = done_render(app)
    calls = app.images.calls
    app.s.images_per_user_day = 1               # used up by the first image: a claim would say "limit"
    for text, code in (("Remove the wall by the sofa", "structural"), ("move the door to the left", "structural"),
                       ("make the window bigger", "structural"), ("raise the ceiling", "structural_height")):
        st, res = edit(app, pid, v, orig, text)
        assert st == 422 and res["error"]["code"] == code, (text, res)
        assert "step 03" in res["error"]["message"] or "step 04" in res["error"]["message"]
    assert app.images.calls == calls
    st, state = app("GET", f"/api/projects/{pid}")
    assert len(state["renders"]) == 1


def test_edits_count_toward_the_daily_limit(app):
    pid, v, orig = done_render(app)
    app.s.images_per_user_day = 1
    st, res = edit(app, pid, v, orig, "Warmer lights")
    assert st == 201 and res["render"]["status"] == "failed" and res["render"]["error_code"] == "image_limit"


def test_a_mismatched_edit_is_retried_once_then_flagged(app):
    pid, v, orig = done_render(app)
    app.images.mismatch = "always"
    st, res = edit(app, pid, v, orig, "Warmer lights")       # whole-image edit: nothing pasted back
    done = finish(app, res["render"]["id"])
    assert done["attempts"] == 2 and done["mismatch"] is True and done["check_result"]["passed"] is False


def test_same_edit_twice_pays_once_and_undo_is_a_chain(app):
    pid, v, orig = done_render(app)
    e1 = edit(app, pid, v, orig, "Wooden floor")[1]["render"]
    calls = app.images.calls
    st, again = edit(app, pid, v, orig, "wooden floor ")
    assert st == 200 and again["created"] is False and again["render"]["id"] == e1["id"] and app.images.calls == calls
    e1 = finish(app, e1["id"])
    e2 = edit(app, pid, v, e1, "Lighter walls")[1]["render"]
    e2 = finish(app, e2["id"])
    st, state = app("GET", f"/api/projects/{pid}")
    parent = {x["id"]: x["parent_id"] for x in state["renders"]}
    assert parent[e2["id"]] == e1["id"] and parent[e1["id"]] == orig["id"] and parent[orig["id"]] is None


def test_no_area_means_ask_and_chosen_areas_are_used(app):
    pid, v, orig = done_render(app)
    st, res = edit(app, pid, v, orig, "make it cosier")
    assert st == 400 and res["error"]["code"] == "no_area"
    st, res = edit(app, pid, v, orig, "make it cosier", areas=["furniture", "floor"])
    assert st == 201 and res["render"]["check_result"]["areas"] == ["floor", "furniture"]
    st, res = edit(app, pid, v, orig, "make it cosier", areas=["roof"])
    assert st == 400


def test_only_the_owner_can_edit(app):
    pid, v, orig = done_render(app)
    st, res = edit(app, pid, v, orig, "Wooden floor", guest=B)
    assert st in (403, 404), res
    st, res = app("GET", f"/api/renders/{orig['id']}", guest=B)
    assert st == 404


def test_an_image_of_an_older_plan_is_not_edited(app):
    pid, v, orig = done_render(app)
    plan = json.loads(json.dumps(v["plan"]))
    plan["rooms"][0]["name"] += " (big)"
    st, res = app("POST", f"/api/projects/{pid}/confirm", {"plan": plan})
    v2 = res["version"]
    st, res = edit(app, pid, v2, orig, "Wooden floor")
    assert st == 409 and res["error"]["code"] == "old_plan"


def test_unfinished_or_unknown_parents_are_refused(app):
    pid, v, orig = done_render(app)
    st, res = edit(app, pid, v, {"id": "00000000-0000-4000-8000-000000000000"}, "Wooden floor")
    assert st == 404
    st, res = edit(app, pid, v, orig, "x")
    assert st == 400 and res["error"]["code"] == "bad_edit"
    st, res = edit(app, pid, v, orig, "a" * 201)
    assert st == 400


def test_edit_mask_and_paste_back():
    m = np.zeros((60, 80, 3), np.uint8)
    m[:30] = (255, 0, 0)          # wall
    m[30:] = (0, 255, 0)          # floor
    buf = io.BytesIO()
    Image.fromarray(m).save(buf, "PNG")
    em, share = edits.edit_mask(buf.getvalue(), ["floor"])
    a = np.asarray(Image.open(io.BytesIO(em)))
    assert 0.45 < share < 0.55 and a[50, 40] == 255 and a[5, 40] == 0
    assert edits.edit_mask(buf.getvalue(), ["door"])[1] == 0
    assert edits.edit_mask(buf.getvalue(), ["lighting"])[1] == 1.0
    src, res = Image.new("RGB", (80, 60), (200, 200, 200)), Image.new("RGB", (80, 60), (20, 20, 20))
    jb = lambda im: (lambda b: (im.save(b, "JPEG", quality=95), b.getvalue())[1])(io.BytesIO())
    out = np.asarray(Image.open(io.BytesIO(edits.paste_back(jb(src), jb(res), em))))
    assert abs(int(out[5, 40, 0]) - 200) < 6 and abs(int(out[55, 40, 0]) - 20) < 6


def test_the_edit_prompt():
    p = edits.prompt({"room_name": "Living / dining"}, "Sage green accent wall", ["wall"], "japandi")
    assert "Sage green accent wall" in p and "#9caf88" in p and "Change only the walls" in p
    assert "Do not move, add or remove walls, doors or windows" in p and "Japandi" in p
    p = edits.prompt({"room_name": "Bedroom 1"}, "Warmer lights", ["lighting"], None)
    assert "lighting" in p and "#ffb56b" in p

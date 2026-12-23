"""End-to-end: every fixture through upload -> ingest -> extract -> questions -> confirm.

Uses the local store and the offline mock model (no network). The mock returns
ground-truth geometry for the known fixtures, so this tests our pipeline, not a model.
"""
import pytest

from conftest import FIXTURES
from brixine import service
from brixine.config import ROOT, Settings
from brixine.extract import ExtractionError
from brixine.extract.providers.mock_provider import MockProvider
from brixine.ingest import IngestError
from brixine.store import LocalStore

PID = "11111111-2222-4333-8444-555555555555"


@pytest.fixture
def env(tmp_path):
    s = Settings(data_dir=tmp_path, dwg_kind=None, dwg_path=None)
    return s, LocalStore(tmp_path, "guest-1234abcd"), MockProvider(ROOT / "fixtures" / "mock")


def upload(env, name, data=None):
    s, st, _ = env
    return service.upload_file(st, s, PID, name, data if data is not None else (FIXTURES / name).read_bytes(), "Test")


def answer_all(env, questions, answers):
    s, st, _ = env
    res = None
    for q in questions:
        res = service.answer(st, s, q["id"], answers.get(q["kind"], {"skip": True}))
    return res


def confirm(env, plan, ex_id):
    s, st, _ = env
    return service.confirm(st, PID, plan, ex_id)


def test_clean_pdf_needs_no_questions(env):
    s, st, prov = env
    f = upload(env, "sample-2bhk.pdf")
    assert f["status"] == "ingested" and f["pages"][0]["width"] == 1568
    out = service.extract(st, s, prov, f["id"])
    assert out["questions"] == []                              # "asks only when needed"
    assert service.project_state(st, PID)["project"]["status"] == "review"
    v = confirm(env, out["extraction"]["plan"], out["extraction"]["id"])
    assert v["created"] and v["version"]["version"] == 1
    state = service.project_state(st, PID)
    assert state["project"]["status"] == "plan_confirmed" and state["versions"][0]["version"] == 1


def test_noscale_jpg_asks_then_confirms(env):
    s, st, prov = env
    f = upload(env, "sample-2bhk-noscale.jpg")
    out = service.extract(st, s, prov, f["id"])
    kinds = [q["kind"] for q in out["questions"]]
    assert kinds[0] == "scale" and "room_name" in kinds and len(kinds) <= 5
    res = answer_all(env, out["questions"], {"scale": {"text": "12 m"}, "room_name": {"value": "Utility"},
                                             "wall": {"value": "keep"}, "opening": {"value": "window"}})
    assert res["questions"] == []
    plan = res["extraction"]["plan"]
    areas = {r["name"]: r["area"] for r in plan["rooms"]}
    # reader v2 measures the floor between wall faces: Utility is 2 x 3.5 m on centre lines, about
    # (2 - 0.12) x (3.5 - 0.17) = 6.2 m² inside (reader v1's mock answer gave the 7.0 m² centre-line area)
    assert areas["Utility"] == pytest.approx(6.2, abs=0.35) and plan["scale"]["source"] == "user"
    assert confirm(env, plan, res["extraction"]["id"])["version"]["version"] == 1


def test_blurry_photo_is_capped_at_five_questions(env):
    s, st, prov = env
    f = upload(env, "sample-2bhk-blurry.jpg")
    assert any("blurry" in w for w in f["warnings"])
    out = service.extract(st, s, prov, f["id"])
    assert len(out["questions"]) == 5 and out["questions"][0]["kind"] == "scale"
    flagged = [x for g in ("walls", "rooms", "openings") for x in out["extraction"]["plan"][g] if x.get("flag")]
    assert len(flagged) >= 5   # everything uncertain is highlighted in the editor, even if not asked


def test_multipage_pdf_picks_the_plan_page_and_reruns_on_wrong_page(env):
    s, st, prov = env
    f = upload(env, "sample-2bhk-multipage.pdf")
    assert f["page_count"] == 3 and f["selected_page"] == 2       # auto-picked page 3
    wrong = service.extract(st, s, prov, f["id"], page=0)          # user picks the cover
    q = wrong["questions"][0]
    assert q["kind"] == "not_floor_plan"
    res = service.answer(st, s, q["id"], {"value": "other_page"})
    assert res["needs_rerun"]                                      # the model must look again
    right = service.extract(st, s, prov, f["id"], page=2)
    assert right["questions"] == [] and right["extraction"]["page"] == 2


def test_dxf_is_read_from_the_file_without_ai(env):
    s, st, prov = env
    f = upload(env, "sample-2bhk.dxf")
    assert f["kind"] == "dxf"
    out = service.extract(st, s, prov, f["id"])
    ex = out["extraction"]
    assert ex["provider"] == "code" and ex["attempts"] == 1       # walls, doors, windows, text: all from the layers
    plan = ex["plan"]
    assert plan["scale"]["source"] == "dxf" and out["questions"] == []
    # single-line (centre-line) walls: areas are centre-line areas; Kitchen is 3 x 3.5 m
    assert {r["name"]: r["area"] for r in plan["rooms"]}["Kitchen"] == pytest.approx(10.5, abs=0.2)
    kinds = [o["kind"] for o in plan["openings"]]
    assert kinds.count("door") == 6 and kinds.count("window") == 5


def test_bad_dwg_fails_with_a_clear_message(env):
    f = upload(env, "bad.dwg")
    assert f["status"] == "failed" and f["error_code"] in ("dwg_unsupported", "dwg_failed")
    assert "DXF" in f["error"] and "PDF" in f["error"]


def test_oversized_file_is_refused(env):
    with pytest.raises(IngestError) as e:
        upload(env, "huge.pdf", b"%PDF" + b"0" * (25 * 1048576 + 10))
    assert e.value.code == "too_large" and "25 MB" in e.value.message


@pytest.mark.parametrize("name, data, code", [
    ("plan.docx", b"PK\x03\x04", "unsupported"),
    ("renamed.pdf", b"\xff\xd8\xffnot a pdf", "corrupt"),
    ("broken.png", b"\x89PNG\r\n\x1a\n" + b"garbage", "corrupt"),
    ("empty.jpg", b"", "empty"),
])
def test_bad_files(env, name, data, code):
    try:
        f = upload(env, name, data)
        assert f["status"] == "failed" and f["error_code"] == code
    except IngestError as e:
        assert e.code == code


def test_unknown_plan_without_a_model_says_so(env):
    s, st, prov = env
    from PIL import Image
    import io
    buf = io.BytesIO()
    Image.new("RGB", (1200, 900), "white").save(buf, "PNG")
    f = upload(env, "mine.png", buf.getvalue())
    with pytest.raises(ExtractionError) as e:
        service.extract(st, s, prov, f["id"])
    assert e.value.code == "model_failed" and "ANTHROPIC_API_KEY" in e.value.message


def test_answering_twice_is_refused(env):
    s, st, prov = env
    f = upload(env, "sample-2bhk-noscale.jpg")
    q = service.extract(st, s, prov, f["id"])["questions"][0]
    service.answer(st, s, q["id"], {"text": "12 m"})
    with pytest.raises(Exception) as e:
        service.answer(st, s, q["id"], {"text": "12 m"})
    assert "already answered" in str(e.value)


_DWG = __import__("brixine.config", fromlist=["find_dwg_converter"]).find_dwg_converter()


@pytest.mark.skipif(not _DWG[0], reason="no DWG converter installed (set LIBREDWG_DWG2DXF or ODA_FILE_CONVERTER)")
def test_real_dwg_converts_and_extracts(tmp_path):
    s = Settings(data_dir=tmp_path, dwg_kind=_DWG[0], dwg_path=_DWG[1])
    env = (s, LocalStore(tmp_path, "guest-1234abcd"), MockProvider(ROOT / "fixtures" / "mock"))
    f = upload(env, "sample-2bhk.dwg")
    assert f["status"] == "ingested" and f["kind"] == "dwg", f.get("error")
    out = service.extract(env[1], s, env[2], f["id"])
    assert out["extraction"]["plan"]["scale"]["source"] == "dxf" and out["questions"] == []
    bad = upload(env, "bad.dwg")
    assert bad["status"] == "failed" and bad["error_code"] == "dwg_failed"


def test_project_resumes_selected_file_and_page(env):
    s, st, prov = env
    f = upload(env, "sample-2bhk-multipage.pdf")
    ex = service.extract(st, s, prov, f["id"], page=2)["extraction"]
    service.select_page(st, f["id"], 1)
    assert service.project_state(st, PID)["extraction"] is None
    with pytest.raises(service.StoreError, match="page"):
        service.extract(st, s, prov, f["id"], page=99)
    assert st.get("plan_files", f["id"])["selected_page"] == 1
    service.select_page(st, f["id"], 2)
    other = "11111111-2222-4333-8444-555555555556"
    service.project_state(st, other)
    with pytest.raises(service.NotFound):
        service.confirm(st, other, ex["plan"], ex["id"])
    with pytest.raises(service.NotFound):
        service.project_state(st, other, file_id=f["id"])
    new = st.insert("plan_files", {"project_id": PID, "status": "uploaded"})
    state = service.project_state(st, PID)
    assert state["active_file_id"] == new["id"] and state["extraction"] is None
    assert not any(x["pages"] for x in state["files"])
    state = service.project_state(st, PID, file_id=f["id"])
    assert state["extraction"]["id"] == ex["id"]


def test_oversized_scan_is_rejected_before_decoding(monkeypatch):
    from brixine.ingest import raster
    class Large:
        width, height = 6000, 5000
    monkeypatch.setattr(raster.Image, "open", lambda data: Large())
    with pytest.raises(IngestError, match="megapixels"):
        raster.ingest_image(b"test", 1568)

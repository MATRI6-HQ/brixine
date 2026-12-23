"""Reader v2: code measures the geometry, the AI only reads the text. Unit tests for each part."""
import io
import json

import numpy as np
import pytest
from PIL import Image, ImageDraw

from conftest import FIXTURES, ROOT
from brixine.config import Settings, load_settings
from brixine.extract import ProviderError
from brixine.read import assemble, geometry as G, labels as L, measure as M, standards, text as T


# ------------------------------------------------------------------ text
@pytest.mark.parametrize("s, want", [
    ("7000", (7000, "mm")), ("3.6 m", (3.6, "m")), ("3,6m", (3.6, "m")), ("450 cm", (4500, "mm")),
    ("12'6\"", (12.5, "ft")), ("12' - 6\"", (12.5, "ft")), ("10 ft", (10, "ft")), ("4.2", (4.2, "m")),
])
def test_lengths(s, want):
    v, u = T.parse_length(s)
    assert u == want[1] and v == pytest.approx(want[0])


def test_bare_numbers_we_cannot_tell_are_not_guessed():
    assert T.parse_length("120") == (120, "?")          # mm? cm? we don't know
    assert T.parse_length("BEDROOM") is None


def test_sizes_areas_and_kinds():
    assert T.parse_size("3.0 x 3.6") == ((3.0, "m"), (3.6, "m"))
    assert T.parse_size("10'x12'6\"") == ((10, "ft"), (12.5, "ft"))
    assert T.parse_area("12.5 SQ.M") == (12.5, "m²") and T.parse_area("120 sq ft") == (120, "ft²")
    kinds = {s: T.classify(s) for s in ["7000", "3.0 X 3.6", "12.5 SQ.M", "KITCHEN", "All dimensions in mm",
                                        "SCALE 1:100", "FLOOR PLAN", "Pooja", "Drawing room"]}
    assert kinds == {"7000": "dimension", "3.0 X 3.6": "size", "12.5 SQ.M": "area", "KITCHEN": "room",
                     "All dimensions in mm": "other", "SCALE 1:100": "other", "FLOOR PLAN": "other",
                     "Pooja": "room", "Drawing room": "room"}


def test_room_names_keep_what_is_printed_and_ask_about_abbreviations():
    assert T.read_name("BEDROOM 3")["name"] == "Bedroom 3" and T.read_name("BEDROOM 3")["confidence"] >= 0.9
    tb = T.read_name("T&B")
    assert tb["name"] == "T&B" and tb["alternatives"] == ["Toilet and bath"] and tb["confidence"] < 0.7
    assert T.read_name("U.T.")["name"] == "U.T." and T.read_name("U.T.")["confidence"] < 0.7
    assert T.read_name("OTS")["is_room"] is False
    assert T.read_name("Zzyzx")["confidence"] < 0.7            # unknown word: asked, never renamed


# ------------------------------------------------------------------ scale
def test_scale_needs_agreement_for_high_confidence():
    two = [{"dimension_id": "d1", "text": "7000", "unit": "mm", "px_per_mm": 0.0661, "weight": 1.5},
           {"dimension_id": "d2", "text": "9000", "unit": "mm", "px_per_mm": 0.0659, "weight": 1.5}]
    assert M.resolve(two)["confidence"] >= 0.9
    one = M.resolve(two[:1])
    assert 0.7 <= one["confidence"] < 0.9                   # one checked dimension: good, not certain
    weak = M.resolve([{**two[0], "weight": 1.0}])
    assert weak["confidence"] < 0.7                          # one unchecked dimension: we ask
    clash = M.resolve([two[0], {**two[1], "px_per_mm": 0.05}])
    assert clash["confidence"] < 0.9
    assert M.resolve([])["px_per_mm"] is None


def _drawn_plan():
    """A 2-room plan drawn in code: 600x400 px box, a partition, a dimension '6000' over a line."""
    im = Image.new("L", (700, 520), 255)
    d = ImageDraw.Draw(im)
    d.rectangle([50, 80, 650, 480], outline=0, width=10)
    d.line([350, 80, 350, 480], fill=0, width=8)
    d.rectangle([345, 250, 355, 300], fill=255)              # a door gap in the partition, with leaf and swing
    d.arc([355 - 50, 250 - 50, 355 + 50, 250 + 50], 0, 90, fill=0, width=2)
    d.line([355, 250, 405, 250], fill=0, width=2)
    d.line([50, 40, 650, 40], fill=0, width=2)               # dimension line with end ticks
    d.line([50, 30, 50, 50], fill=0, width=2)
    d.line([650, 30, 650, 50], fill=0, width=2)
    return im


def test_dimension_line_is_measured_in_code():
    im = _drawn_plan()
    g = np.asarray(im)
    dims, cands = M.dimension_candidates(g, [{"text": "6000", "kind": "dimension", "x": 350, "y": 28,
                                              "confidence": 0.9}], "mm", None)
    assert dims and cands
    assert cands[0]["px_per_mm"] == pytest.approx(0.1, rel=0.02)    # 600 px over 6000 mm


def test_geometry_finds_rooms_on_a_drawn_plan():
    geo = G.measure(_drawn_plan())
    assert geo["ok"] and len(geo["rooms"]) == 2
    areas = sorted(r["area_px"] for r in geo["rooms"])
    assert areas[0] == pytest.approx(areas[1], rel=0.1)


def test_blank_page_does_not_crash():
    geo = G.measure(Image.new("L", (800, 600), 255))
    assert not geo.get("rooms")


# ------------------------------------------------------------------ labels from the AI
class Fake:
    name, model = "fake", "fake-1"

    def __init__(self, *answers):
        self.answers, self.users = list(answers), []

    def complete(self, system, user, image_png, **kw):
        self.users.append(user)
        a = self.answers.pop(0)
        if isinstance(a, Exception):
            raise a
        return a


def test_labels_are_validated_and_repaired_once():
    good = json.dumps({"is_floor_plan": True, "units": "mm",
                       "labels": [{"t": "KITCHEN", "k": "r", "x": 100, "y": 100, "c": 0.9},
                                  {"t": "7000", "k": "r", "x": 300, "y": 20, "c": 0.9}]})
    p = Fake("not json", good)
    out = L.read_labels(p, b"", 600, 400)
    assert out["attempts"] == 2 and "previous answer was not valid" in p.users[1]
    kinds = {lb["text"]: lb["kind"] for lb in out["labels"]}
    assert kinds == {"KITCHEN": "room", "7000": "dimension"}         # our own parse fixes the model's kind
    with pytest.raises(L.LabelsError) as e:
        L.read_labels(Fake("x", "y"), b"", 600, 400)
    assert e.value.code == "bad_output"
    with pytest.raises(L.LabelsError) as e:
        L.read_labels(Fake(ProviderError("down", retryable=True)), b"", 600, 400)
    assert e.value.code == "model_failed"


def test_labels_outside_the_image_or_looping_are_dropped():
    loop = [{"t": "BEDROOM", "k": "r", "x": 10 + 40 * i, "y": 10, "c": 0.9} for i in range(8)]
    data = {"labels": loop + [{"t": "PORCH", "k": "r", "x": 100, "y": 1999, "c": 0.9}]}
    out, notes = L.clean(data, 600, 400)
    assert [lb["text"] for lb in out].count("BEDROOM") == 3 and "PORCH" not in [lb["text"] for lb in out]
    assert len(notes) == 2


def test_labels_are_moved_onto_the_printed_text():
    labels = [{"text": "KITCHEN", "x": 120.0, "y": 140.0}]
    blobs = [{"x": 100.0, "y": 120.0, "w": 70, "h": 12, "chars": 7}, {"x": 400.0, "y": 300.0, "w": 20, "h": 12, "chars": 2}]
    assert M.snap_labels(labels, blobs, 600, 400) == 1
    assert (labels[0]["x"], labels[0]["y"]) == (100.0, 120.0) and labels[0]["ai_xy"] == [120.0, 140.0]


# ------------------------------------------------------------------ plan, checks
def test_wall_pieces_split_by_openings_are_joined():
    w = [{"a": [0, 10], "b": [100, 10], "thickness": 8}, {"a": [140, 10], "b": [300, 10], "thickness": 8},
         {"a": [50, 0], "b": [50, 200], "thickness": 6}]
    out = assemble.merge_walls(w, 60)
    assert len(out) == 2 and any(o["a"] == [0, 10] and o["b"] == [300, 10] for o in out)


def _plan(rooms, ppu=0.1):
    return {"scale": {"px_per_unit": ppu}, "units": "mm", "area_unit": "m²",
            "rooms": [{"id": f"r{i}", "name": n, "area": a, "polygon": [[0, 0], [10, 0], [10, 10], [0, 10]]}
                      for i, (n, a) in enumerate(rooms)]}


def test_standards_are_warnings_and_marked_unverified():
    w = standards.check(_plan([("Bedroom 1", 12), ("Bedroom 2", 6.1), ("T&B", 2.5), ("Kitchen", 7)]))
    texts = " ".join(x["text"] for x in w)
    assert "Bedroom 2" in texts and "T&B" in texts and "Kitchen measures" not in texts
    assert all(x["verified"] is False and "Building Code of India 2016" in x["source"] for x in w)
    assert standards.check(_plan([("Bedroom", 3)], ppu=None)) == []       # no scale: no checks


def test_plan_from_reader_passes_the_schema():
    from brixine.extract.schema import validate_plan
    geo = G.measure(_drawn_plan())
    texts = [{"text": "KITCHEN", "kind": "room", "x": 200, "y": 280, "confidence": 0.9},
             {"text": "BEDROOM", "kind": "room", "x": 500, "y": 280, "confidence": 0.9}]
    plan = assemble.build(geo, texts, width=700, height=520, page=0, units="mm",
                          scale={"px_per_unit": 0.1, "source": "dimensions", "confidence": 0.95, "basis": "t", "candidates": []},
                          dimensions=[], reader={"version": "v2"})
    assert validate_plan(plan) == []
    assert sorted(r["name"] for r in plan["rooms"]) == ["Bedroom", "Kitchen"]


def test_reader_setting_defaults_to_v2_with_v1_rollback(monkeypatch):
    monkeypatch.setenv("BRIXINE_READER", "")
    assert load_settings().reader == "v2"
    monkeypatch.setenv("BRIXINE_READER", "v1")
    assert load_settings().reader == "v1"
    assert Settings().reader == "v2"

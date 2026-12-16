import copy

import pytest

from brixine.questions.apply import AnswerError, apply_answer, parse_length
from brixine.questions.select import candidates, select_questions


def no_scale(plan):
    plan = copy.deepcopy(plan)
    plan["dimensions"], plan["units"] = [], None
    plan["scale"].update(px_per_unit=None, source=None, confidence=0.0, candidates=[])
    return plan


# ----------------------------------------------------------------- selection policy
def test_clear_plan_asks_nothing(plan):
    assert select_questions(plan) == []


def test_missing_scale_is_asked_first(plan):
    p = no_scale(plan)
    p["rooms"][5]["name_confidence"] = 0.4
    qs = select_questions(p)
    assert [q["kind"] for q in qs] == ["scale", "room_name"]
    assert qs[0]["region"]["type"] == "segment" and qs[0]["target"]["type"] == "wall"
    assert qs[0]["rank"] == 1 and qs[1]["rank"] == 2


def test_threshold_is_respected(plan):
    plan["walls"][0]["confidence"] = 0.69
    plan["walls"][1]["confidence"] = 0.71
    kinds = [(q["kind"], q["target"].get("id")) for q in select_questions(plan, threshold=0.7)]
    assert kinds == [("wall", "w1")]
    assert select_questions(plan, threshold=0.5) == []          # lower threshold -> nothing to ask
    assert len(select_questions(plan, threshold=0.75)) == 2      # higher threshold -> both


def test_cap_keeps_the_most_important(plan):
    p = no_scale(plan)
    for w in p["walls"]:
        w["confidence"] = 0.3
    for o in p["openings"]:
        o["confidence"] = 0.3
    allc = candidates(p)
    qs = select_questions(p, cap=5)
    assert len(allc) > 5 and len(qs) == 5
    assert qs[0]["kind"] == "scale"
    impacts = [q["impact"] for q in qs]
    assert impacts == sorted(impacts, reverse=True)
    key = lambda q: (q["kind"], q["target"].get("id"))  # noqa: E731
    asked = {key(q) for q in qs}
    assert min(impacts) >= max(c["impact"] for c in allc if key(c) not in asked) - 1e-9


def test_ranking_prefers_big_rooms(plan):
    plan["rooms"][2]["name_confidence"] = 0.5   # Living (big)
    plan["rooms"][4]["name_confidence"] = 0.5   # Bath (small)
    qs = select_questions(plan)
    assert [q["target"]["id"] for q in qs] == ["r3", "r5"]


def test_vague_name_is_asked_even_if_confident(plan):
    plan["rooms"][0]["name"] = "Room"
    qs = select_questions(plan)
    assert qs[0]["kind"] == "room_name"


def test_conflicting_dimensions_are_asked(plan):
    plan["scale"]["candidates"][0]["px_per_unit"] *= 1.2
    assert select_questions(plan)[0]["kind"] == "scale_conflict"


def test_area_conflict(plan):
    plan["rooms"][0]["label_area"] = 30.0    # measured is 20
    q = select_questions(plan)[0]
    assert q["kind"] == "area_conflict" and "30" in q["prompt"]


def test_uncertain_elements_not_asked_are_flagged(plan):
    for w in plan["walls"]:
        w["confidence"] = 0.4
    select_questions(plan, cap=2)
    assert all(w["flag"] for w in plan["walls"])


def test_not_a_floor_plan_beats_everything(plan):
    p = no_scale(plan)
    p["is_floor_plan"] = False
    assert select_questions(p)[0]["kind"] == "not_floor_plan"


# ----------------------------------------------------------------- answers
@pytest.mark.parametrize("text, expect", [
    ("4.2 m", (4.2, "m")), ("4200 mm", (4200, "mm")), ("420cm", (4.2, "m")), ("13'6\"", (13.5, "ft")),
    ("13 ft 6 in", (13.5, "ft")), ("14 ft", (14, "ft")), ("4,5", (4.5, "m")), ("162\"", (13.5, "ft")),
])
def test_parse_length(text, expect):
    v, u = parse_length(text)
    assert v == pytest.approx(expect[0]) and u == expect[1]


def test_parse_length_rejects_nonsense():
    with pytest.raises(AnswerError):
        parse_length("big")


def test_scale_answer_sets_scale_and_areas(plan):
    p = no_scale(plan)
    q = select_questions(p)[0]
    wall = next(w for w in p["walls"] if w["id"] == q["target"]["id"])  # the 12 m exterior wall
    new, rerun = apply_answer(p, q, {"text": "12 m"})
    assert not rerun and new["units"] == "m" and new["scale"]["source"] == "user"
    assert {r["name"]: r["area"] for r in new["rooms"]}["Bedroom 1"] == pytest.approx(20.0, abs=0.1)
    assert new["answers"][-1]["text"] == "12 m"
    assert p["scale"]["px_per_unit"] is None  # input not mutated
    assert wall


def test_room_name_answer(plan):
    plan["rooms"][5].update(name="U.T.", name_confidence=0.4, name_alternatives=["Utility", "Toilet"])
    q = select_questions(plan)[0]
    assert [o["value"] for o in q["options"]] == ["Utility", "U.T.", "Toilet"]
    new, _ = apply_answer(plan, q, {"value": "Utility"})
    assert new["rooms"][5]["name"] == "Utility" and new["rooms"][5]["name_confidence"] == 1.0


def test_wall_remove_also_removes_its_openings(plan):
    plan["walls"][4]["confidence"] = 0.3     # w5 carries two doors
    q = select_questions(plan)[0]
    new, _ = apply_answer(plan, q, {"value": "remove"})
    assert "w5" not in [w["id"] for w in new["walls"]]
    assert not any(o.get("wall_id") == "w5" for o in new["openings"])


def test_opening_kind_change(plan):
    plan["openings"][0]["confidence"] = 0.3
    q = select_questions(plan)[0]
    new, _ = apply_answer(plan, q, {"value": "window"})
    assert new["openings"][0]["kind"] == "window"


def test_wrong_page_needs_a_rerun(plan):
    plan["is_floor_plan"] = False
    q = select_questions(plan)[0]
    _, rerun = apply_answer(plan, q, {"value": "other_page"})
    assert rerun


def test_skip_changes_nothing_but_is_logged(plan):
    p = no_scale(plan)
    q = select_questions(p)[0]
    new, rerun = apply_answer(p, q, {"skip": True})
    assert not rerun and new["scale"]["px_per_unit"] is None and new["answers"][-1]["skipped"]


def test_room_abbreviation_is_offered_first(plan):
    from brixine.questions.select import select_questions
    plan["rooms"][0].update(name="U.T.", name_confidence=0.3, name_alternatives=["Toilet"])
    q = next(q for q in select_questions(plan) if q["kind"] == "room_name")
    assert q["options"][0] == {"label": "Utility", "value": "Utility"}
    assert {"label": "U.T.", "value": "U.T."} in q["options"]

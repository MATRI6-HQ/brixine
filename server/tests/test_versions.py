import copy

import pytest

from brixine.plans.versions import SnapshotError, make_snapshot, plan_hash
from brixine.store import LocalStore, StoreError


def snap(existing, plan):
    return make_snapshot(existing, plan, project_id="p1", owner="u1", extraction_id="e1")


def test_first_confirm_is_version_1(plan):
    row, created = snap([], plan)
    assert created and row["version"] == 1 and len(row["plan_hash"]) == 64


def test_identical_plan_is_not_duplicated(plan):
    v1, _ = snap([], plan)
    again, created = snap([v1], copy.deepcopy(plan))
    assert not created and again is v1


def test_edit_makes_next_version(plan):
    v1, _ = snap([], plan)
    plan["rooms"][0]["name"] = "Master bedroom"
    v2, created = snap([v1], plan)
    assert created and v2["version"] == 2 and v2["plan_hash"] != v1["plan_hash"]
    assert v1["plan"]["rooms"][0]["name"] == "Bedroom 1"  # v1 untouched


def test_version_number_follows_the_highest(plan):
    rows = [{"version": 3, "plan_hash": "a" * 64}, {"version": 1, "plan_hash": "b" * 64}]
    row, _ = snap(rows, plan)
    assert row["version"] == 4


def test_hash_ignores_review_metadata_and_float_noise(plan):
    h = plan_hash(plan)
    p = copy.deepcopy(plan)
    p["answers"] = [{"kind": "scale"}]
    p["walls"][0]["flag"] = True
    p["walls"][0]["a"][0] += 0.0001
    assert plan_hash(p) == h


def test_areas_are_recomputed_not_trusted(plan):
    plan["rooms"][0]["area"] = 999
    row, _ = snap([], plan)
    assert row["plan"]["rooms"][0]["area"] == pytest.approx(20.0, abs=0.1)


def test_invalid_plan_is_refused(plan):
    plan["walls"][0]["a"] = "nowhere"
    with pytest.raises(SnapshotError) as e:
        snap([], plan)
    assert e.value.errors


def test_empty_plan_is_refused(plan):
    plan["walls"], plan["rooms"], plan["openings"] = [], [], []
    with pytest.raises(SnapshotError):
        snap([], plan)


def test_store_keeps_snapshots_immutable_and_unique(tmp_path, plan):
    st = LocalStore(tmp_path, "u1")
    row, _ = snap([], plan)
    saved = st.insert("plan_versions", row)
    with pytest.raises(StoreError):
        st.update("plan_versions", saved["id"], {"plan": {}})
    with pytest.raises(StoreError):
        st.insert("plan_versions", row)  # same project + version


def test_other_users_cannot_see_snapshots(tmp_path, plan):
    row, _ = snap([], plan)
    LocalStore(tmp_path, "u1").insert("plan_versions", row)
    assert LocalStore(tmp_path, "u2").select("plan_versions", project_id="p1") == []

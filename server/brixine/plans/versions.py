"""Confirmed-plan snapshots.

A snapshot is immutable: confirming again creates version N+1. Confirming a plan that
is identical to the latest version returns that version instead of making a copy.
Later phases (3D, renders, buyer link) read from a snapshot, never from a draft.
"""
from __future__ import annotations

import copy
import hashlib
import json
from datetime import datetime, timezone

from ..extract.schema import validate_plan
from .geometry import recompute_areas

# Keys that describe the review process, not the building. They don't change the hash.
_VOLATILE = {"answers", "flag"}


class SnapshotError(ValueError):
    def __init__(self, message: str, errors: list[str] | None = None):
        super().__init__(message)
        self.errors = errors or []


def _strip(node):
    if isinstance(node, dict):
        return {k: _strip(v) for k, v in node.items() if k not in _VOLATILE}
    if isinstance(node, list):
        return [_strip(v) for v in node]
    if isinstance(node, float):
        return round(node, 3)
    return node


def canonical_json(plan: dict) -> str:
    return json.dumps(_strip(plan), sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def plan_hash(plan: dict) -> str:
    return hashlib.sha256(canonical_json(plan).encode("utf-8")).hexdigest()


MAX_PLAN_BYTES = 250 * 1024     # the database refuses plans over 256 KB


def _checked(plan, what: str) -> dict:
    """Schema check first (so the geometry code only sees well-formed data), then areas from the geometry."""
    if not isinstance(plan, dict):
        raise SnapshotError("No plan was sent.")
    errs = validate_plan(plan)
    if errs:
        raise SnapshotError(f"The plan has a problem and can't be {what} yet.", errs)
    try:
        plan = recompute_areas(copy.deepcopy(plan))
    except (TypeError, ValueError, KeyError, AttributeError, IndexError, ArithmeticError) as e:
        raise SnapshotError("The plan geometry is invalid.") from e
    if len(json.dumps(plan, ensure_ascii=False).encode("utf-8")) > MAX_PLAN_BYTES:
        raise SnapshotError("This plan is too large to save. Remove some items and try again.")
    return plan


def prepare_draft(plan: dict) -> dict:
    """A working copy: same validation as a version, but it may be empty."""
    return _checked(plan, "saved")


def prepare(plan: dict) -> dict:
    """Validate and clean a plan sent by the editor. Areas and checks are recomputed here, never trusted."""
    plan = _checked(plan, "confirmed")
    if not plan["rooms"] and not plan["walls"]:
        raise SnapshotError("The plan is empty. Add at least one wall or room before confirming.")
    from ..read.standards import refresh_warnings
    return refresh_warnings(plan)


def make_snapshot(existing: list[dict], plan: dict, *, project_id: str, owner: str,
                  extraction_id: str | None = None) -> tuple[dict, bool]:
    """Return (snapshot_row, created). `existing` are this project's versions, any order."""
    plan = prepare(plan)
    h = plan_hash(plan)
    latest = max(existing, key=lambda v: v["version"], default=None)
    if latest and latest["plan_hash"] == h:
        return latest, False
    row = {
        "project_id": project_id, "owner": owner,
        "version": (latest["version"] + 1) if latest else 1,
        "plan": plan, "plan_hash": h, "source_extraction_id": extraction_id,
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    return row, True

"""Steps 04-08 working state for a project: where the user is, the 3D settings, survey answers, the
chosen style, liked images, saved camera views and which render version is current.

One row per project, owner only, autosaved by the browser through the API (never trusted: every
key is checked here). Outputs (renders) are NOT kept here: they live in the render rows, which only
the server writes.
"""
from __future__ import annotations

import json
import math
import re

MAX_BYTES = 64 * 1024
ID_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,64}$")


class WorkspaceError(ValueError):
    pass


def _num(v, lo, hi, what):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or not lo <= v <= hi:
        raise WorkspaceError(f"{what} is out of range.")
    return float(v)


def _text(v, n, what):
    if not isinstance(v, str) or len(v) > n:
        raise WorkspaceError(f"{what} is too long or not text.")
    return v


def _ids(v, n, what):
    if not isinstance(v, list) or len(v) > n or not all(isinstance(x, str) and ID_RE.match(x) for x in v):
        raise WorkspaceError(f"{what} is not a valid list.")
    return list(dict.fromkeys(v))


def camera(v) -> dict:
    if not isinstance(v, dict):
        raise WorkspaceError("Invalid camera.")
    pos = v.get("pos")
    if not isinstance(pos, list) or len(pos) != 3:
        raise WorkspaceError("Invalid camera.")
    return {"pos": [_num(p, -500, 500, "Camera position") for p in pos], "yaw": _num(v.get("yaw", 0), -100, 100, "Camera heading"),
            "pitch": _num(v.get("pitch", 0), -1.6, 1.6, "Camera tilt"), "fov": _num(v.get("fov", 62), 30, 100, "Camera lens")}


def _model(v):
    if not isinstance(v, dict):
        raise WorkspaceError("Invalid 3D settings.")
    out = {}
    if "heights" in v:
        h = v["heights"]
        if not isinstance(h, dict):
            raise WorkspaceError("Invalid heights.")
        lim = {"ceiling": (2.2, 6), "door": (1.8, 3), "sill": (0, 2), "windowTop": (0.6, 3.2)}
        out["heights"] = {k: _num(h[k], *lim[k], f"The {k} height") for k in lim if k in h}
        out["heights_set"] = bool(v.get("heights_set"))
    if "furniture" in v:
        out["furniture"] = bool(v["furniture"])
    if "view" in v:
        if v["view"] not in ("dollhouse", "top", "walk"):
            raise WorkspaceError("Invalid view.")
        out["view"] = v["view"]
    return out


def _survey(v):
    if not isinstance(v, dict):
        raise WorkspaceError("Invalid survey.")
    answers = v.get("answers", {})
    if not isinstance(answers, dict) or len(answers) > 20:
        raise WorkspaceError("Invalid survey answers.")
    clean = {}
    for k, a in answers.items():
        if not ID_RE.match(k):
            raise WorkspaceError("Invalid survey question.")
        if isinstance(a, str):
            clean[k] = _text(a, 600, "An answer")
        elif isinstance(a, list):
            clean[k] = [_text(x, 80, "An answer") for x in a][:12]
        elif a is None:
            clean[k] = None
        else:
            raise WorkspaceError("Invalid survey answer.")
    return {"answers": clean, "done": bool(v.get("done")), "skipped": bool(v.get("skipped"))}


def _style(v):
    if not isinstance(v, dict):
        raise WorkspaceError("Invalid style choice.")
    picked = v.get("picked")
    if picked is not None and not (isinstance(picked, str) and ID_RE.match(picked)):
        raise WorkspaceError("Invalid style.")
    return {"picked": picked, "likes": _ids(v.get("likes", []), 60, "Liked images")}


def _views(v):
    if not isinstance(v, dict) or len(v) > 300:
        raise WorkspaceError("Invalid saved views.")
    out = {}
    for room, item in v.items():
        if not ID_RE.match(room) or not isinstance(item, dict):
            raise WorkspaceError("Invalid saved view.")
        out[room] = {"camera": camera(item.get("camera")), "plan_version": int(_num(item.get("plan_version", 1), 1, 10_000, "Plan version"))}
    return out


def _heads(v):
    if not isinstance(v, dict) or len(v) > 500:
        raise WorkspaceError("Invalid render history.")
    for k, x in v.items():
        if not (ID_RE.match(k) and isinstance(x, str) and ID_RE.match(x)):
            raise WorkspaceError("Invalid render history.")
    return dict(v)


CHECKS = {
    "ui_step": lambda v: int(_num(v, 1, 8, "Step")),
    "model": _model,
    "survey": _survey,
    "style": _style,
    "views": _views,
    "heads": _heads,
    # the privacy-notice version the user agreed to before their first AI render (like projects.privacy_version)
    "render_consent": lambda v: None if v is None else _text(v, 20, "Consent"),
}


def merge(current: dict | None, patch) -> dict:
    """Apply a browser patch (top-level keys replace) after checking every key."""
    if not isinstance(patch, dict) or not patch:
        raise WorkspaceError("Nothing to save.")
    out = dict(current or {})
    for k, v in patch.items():
        if k not in CHECKS:
            raise WorkspaceError(f"Unknown setting: {k[:40]}.")
        out[k] = CHECKS[k](v)
    if len(json.dumps(out, ensure_ascii=False).encode("utf-8")) > MAX_BYTES:
        raise WorkspaceError("Too much to save. Remove some liked images or views.")
    return out

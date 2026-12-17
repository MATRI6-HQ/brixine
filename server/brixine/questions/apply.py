"""Write a user's answer back into the structured plan.

Returns (plan, needs_rerun). The model is re-run only when the answer changes what it
should look at (for now: "use another page"). Everything else is applied directly.
"""
from __future__ import annotations

import copy
import re
from datetime import datetime, timezone

from ..plans.geometry import dist, recompute_areas


class AnswerError(ValueError):
    pass


_FT_IN = re.compile(r"""^\s*(\d+(?:\.\d+)?)\s*(?:'|ft|feet|foot)\s*(?:(\d+(?:\.\d+)?)\s*(?:"|in|inch|inches)?)?\s*$""", re.I)
_INCH = re.compile(r"""^\s*(\d+(?:\.\d+)?)\s*(?:"|in|inch|inches)\s*$""", re.I)
_METRIC = re.compile(r"^\s*(\d+(?:[.,]\d+)?)\s*(mm|cm|m|metres?|meters?)?\s*$", re.I)


def parse_length(text: str) -> tuple[float, str]:
    """'4.2 m' -> (4.2, 'm'); '13\\'6"' -> (13.5, 'ft'); '4200 mm' -> (4200, 'mm'); bare '4.2' -> metres."""
    t = (text or "").strip().lower().replace("’", "'").replace("”", '"').replace("″", '"').replace("′", "'")
    m = _FT_IN.match(t)
    if m:
        return float(m.group(1)) + float(m.group(2) or 0) / 12, "ft"
    m = _INCH.match(t)
    if m:
        return float(m.group(1)) / 12, "ft"
    m = _METRIC.match(t)
    if m:
        v, u = float(m.group(1).replace(",", ".")), (m.group(2) or "m")
        if u == "cm":
            return v / 100, "m"
        if u == "mm":
            return v, "mm"
        return v, "m"
    raise AnswerError("Please type a length like 4.2 m, 4200 mm or 13'6\".")


def _find(items: list[dict], iid: str) -> dict:
    for x in items:
        if x["id"] == iid:
            return x
    raise AnswerError("That part of the plan no longer exists.")


def _set_scale_from(plan: dict, px: float, text: str) -> None:
    value, unit = parse_length(text)
    if value <= 0 or px <= 0:
        raise AnswerError("The length must be more than zero.")
    plan["units"] = unit
    plan["scale"].update(px_per_unit=round(px / value, 4), source="user", confidence=1.0,
                         basis=f"You said the highlighted line is {text.strip()}")


def apply_answer(plan: dict, question: dict, answer: dict) -> tuple[dict, bool]:
    plan = copy.deepcopy(plan)
    kind, target = question["kind"], question.get("target") or {}
    value = answer.get("value")
    if any(answer.get(k) is not None and not isinstance(answer[k], str) for k in ("text", "value")):
        raise AnswerError("Please provide a text answer or choose an option.")
    text = (answer.get("text") or "").strip()
    rerun = False

    if answer.get("skip") or value == "skip":
        _log(plan, question, answer)
        return recompute_areas(plan), False

    if kind == "not_floor_plan":
        if value == "yes":
            plan["is_floor_plan"] = True
        else:
            rerun = True  # the caller re-runs extraction on the page the user picks

    elif kind == "scale":
        w = _find(plan["walls"], target["id"])
        _set_scale_from(plan, dist(w["a"], w["b"]), text or str(value or ""))

    elif kind == "scale_conflict":
        if text:
            # free text means "the first listed dimension is actually this long"
            d = _find(plan["dimensions"], question["options"][0]["value"])
            _set_scale_from(plan, dist(d["a"], d["b"]), text)
        else:
            c = next((c for c in plan["scale"].get("candidates", []) if c["dimension_id"] == value), None)
            if not c:
                raise AnswerError("Pick one of the dimensions.")
            plan["scale"].update(px_per_unit=c["px_per_unit"], source="user", confidence=1.0,
                                 basis=f"You confirmed the dimension {c['text']!r}")
            if c.get("unit"):
                plan["units"] = c["unit"]

    elif kind == "units":
        if value not in ("m", "mm", "ft"):
            raise AnswerError("Choose metres, millimetres or feet.")
        plan["units"] = value

    elif kind == "room_name":
        name = (text or str(value or "")).strip()[:80]
        if not name:
            raise AnswerError("Type a room name.")
        r = _find(plan["rooms"], target["id"])
        r.update(name=name, name_confidence=1.0, confidence=max(r["confidence"], 0.9), flag=False)

    elif kind == "area_conflict":
        r = _find(plan["rooms"], target["id"])
        r["area_override"] = r["label_area"] if value == "written" else None
        if value == "measured":
            r["label_area"] = None
        r["flag"] = False

    elif kind == "wall":
        if value == "remove":
            plan["walls"] = [w for w in plan["walls"] if w["id"] != target["id"]]
            plan["openings"] = [o for o in plan["openings"] if o.get("wall_id") != target["id"]]
        else:
            _find(plan["walls"], target["id"]).update(confidence=1.0, flag=False)

    elif kind == "opening":
        if value == "remove":
            plan["openings"] = [o for o in plan["openings"] if o["id"] != target["id"]]
        elif value in ("door", "window"):
            _find(plan["openings"], target["id"]).update(kind=value, confidence=1.0, flag=False)
        else:
            raise AnswerError("Choose door, window or remove.")
    else:
        raise AnswerError(f"Unknown question type {kind!r}.")

    if text and kind not in ("scale", "scale_conflict", "room_name"):
        plan.setdefault("notes", []).append(text[:500])
    _log(plan, question, answer)
    return recompute_areas(plan), rerun


def _log(plan: dict, question: dict, answer: dict) -> None:
    plan.setdefault("answers", []).append({
        "question_id": question.get("id"), "kind": question["kind"],
        "value": answer.get("value"), "text": answer.get("text"), "skipped": bool(answer.get("skip")),
        "at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    })

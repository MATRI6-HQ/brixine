"""Survey questions and style folders (data/design.json): the one source for the browser (copied into
js/steps/design-data.js by tools/make_design_js.py) and for the server, which checks survey answers
against it and builds image prompts only from its own text, never from option labels the browser sent.
"""
from __future__ import annotations

import functools
import json
import pathlib

PATH = pathlib.Path(__file__).resolve().parent / "data" / "design.json"


@functools.lru_cache(maxsize=1)
def data() -> dict:
    return json.loads(PATH.read_text(encoding="utf-8"))


def questions() -> dict:
    return {q["id"]: q for q in data()["survey"]}


def styles() -> dict:
    return {s["id"]: s for s in data()["styles"]}


class SurveyError(ValueError):
    pass


def clean_answers(answers) -> dict:
    """Check survey answers against the questions: option ids only, within each question's limit.
    place = {"city": text, "climate": option id}; notes = text. Unknown questions are refused."""
    if not isinstance(answers, dict) or len(answers) > 20:
        raise SurveyError("Invalid survey answers.")
    qs, out = questions(), {}
    for qid, a in answers.items():
        q = qs.get(qid)
        if q is None:
            raise SurveyError("Unknown survey question.")
        ids = {o["id"] for o in q.get("options", [])}
        if a is None:
            out[qid] = None
        elif q["type"] == "single":
            if a not in ids:
                raise SurveyError(f"Invalid answer to \"{q['title']}\".")
            out[qid] = a
        elif q["type"] == "multi":
            if not isinstance(a, list) or len(a) > q.get("max", 12) or not all(x in ids for x in a):
                raise SurveyError(f"Invalid answer to \"{q['title']}\".")
            out[qid] = list(dict.fromkeys(a))
        elif q["type"] == "place":
            if not isinstance(a, dict) or set(a) - {"city", "climate", "from_location"}:
                raise SurveyError("Invalid place.")
            city = a.get("city") or ""
            if not isinstance(city, str) or len(city) > data().get("city_max", 80):
                raise SurveyError("The city name is too long.")
            climate = a.get("climate")
            if climate is not None and climate not in ids:
                raise SurveyError("Invalid climate.")
            out[qid] = {"city": " ".join(city.split()), "climate": climate, "from_location": bool(a.get("from_location"))}
        elif q["type"] == "text":
            if not isinstance(a, str) or len(a) > q.get("max", 600):
                raise SurveyError("That answer is too long.")
            out[qid] = a.strip()
        else:   # pragma: no cover - design.json is checked by tests
            raise SurveyError("Invalid survey question.")
    return out


def label(qid: str, oid: str) -> str:
    q = questions().get(qid) or {}
    return next((o["label"] for o in q.get("options", []) if o["id"] == oid), "")

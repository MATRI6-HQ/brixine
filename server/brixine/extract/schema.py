"""JSON schemas.

MODEL_OUTPUT_SCHEMA: what the vision model must return (strict JSON).
PLAN_SCHEMA:         the normalized plan we store, edit and snapshot ("brixine.plan/1").

Both are validated locally with jsonschema. The copy sent to the model API has the
numeric/length constraints stripped (the API's structured-output mode doesn't accept
them), so those are enforced here instead.
"""
from __future__ import annotations

import copy
import json
from typing import Any

from jsonschema import Draft202012Validator

PLAN_SCHEMA_VERSION = "brixine.plan/1"

_num = {"type": "number"}
_conf = {"type": "number", "minimum": 0, "maximum": 1}
_pt = {"type": "array", "items": _num, "minItems": 2, "maxItems": 2}
_id = {"type": "string", "minLength": 1, "maxLength": 40}
_seg = {"x1": _num, "y1": _num, "x2": _num, "y2": _num}


def _obj(props: dict, required: list[str] | None = None) -> dict:
    return {"type": "object", "properties": props, "required": required or list(props), "additionalProperties": False}


def _nullable(s: dict) -> dict:
    return {"anyOf": [s, {"type": "null"}]}


MODEL_OUTPUT_SCHEMA: dict = _obj({
    "is_floor_plan": {"type": "boolean"},
    "units": {"type": "string", "enum": ["m", "mm", "ft", "unknown"]},
    "scale": _obj({
        "px_per_unit": _nullable({"type": "number", "exclusiveMinimum": 0}),
        "basis": {"type": "string", "maxLength": 200},
        "confidence": _conf,
    }),
    "north": _obj({"angle_deg": _nullable(_num), "confidence": _conf}),
    "walls": {"type": "array", "items": _obj({
        "id": _id, **_seg, "thickness": _num, "exterior": {"type": "boolean"}, "confidence": _conf})},
    "rooms": {"type": "array", "items": _obj({
        "id": _id,
        "name": {"type": "string", "maxLength": 80},
        "name_alternatives": {"type": "array", "items": {"type": "string", "maxLength": 80}},
        "polygon": {"type": "array", "items": _pt, "minItems": 3},
        "label_area": _nullable(_num),
        "confidence": _conf,
        "name_confidence": _conf,
    })},
    "doors": {"type": "array", "items": _obj({
        "id": _id, **_seg, "swing": {"type": "string", "enum": ["left", "right", "unknown"]}, "confidence": _conf})},
    "windows": {"type": "array", "items": _obj({"id": _id, **_seg, "confidence": _conf})},
    "dimensions": {"type": "array", "items": _obj({
        "id": _id, **_seg, "text": {"type": "string", "maxLength": 60}, "value": _nullable(_num),
        "unit": {"type": "string", "enum": ["m", "mm", "ft", "unknown"]}})},
    "notes": {"type": "string", "maxLength": 1000},
})

_opening = {
    "type": "object",
    "properties": {
        "id": _id, "kind": {"enum": ["door", "window", "opening"]},   # opening: a gap we couldn't identify
        "wall_id": _nullable({"type": "string"}),
        "t": _nullable({"type": "number", "minimum": 0, "maximum": 1}),
        "width": {"type": "number", "minimum": 0},
        "a": _nullable(_pt), "b": _nullable(_pt),
        "swing": {"enum": ["left", "right", "unknown"]},
        "confidence": _conf,
        "flag": {"type": "boolean"},
    },
    "required": ["id", "kind", "width", "confidence"],
    "additionalProperties": False,
}

PLAN_SCHEMA: dict = {
    "type": "object",
    "properties": {
        "schema_version": {"const": PLAN_SCHEMA_VERSION},
        "image": _obj({"width": {"type": "integer", "minimum": 1}, "height": {"type": "integer", "minimum": 1},
                       "page": {"type": "integer", "minimum": 0}}),
        "is_floor_plan": {"type": "boolean"},
        "units": _nullable({"enum": ["m", "mm", "ft"]}),
        "area_unit": _nullable({"enum": ["m²", "ft²"]}),
        "scale": {
            "type": "object",
            "properties": {
                "px_per_unit": _nullable({"type": "number", "exclusiveMinimum": 0}),
                "source": _nullable({"enum": ["model", "dimensions", "dxf", "user"]}),
                "confidence": _conf,
                "basis": {"type": "string"},
                "candidates": {"type": "array", "items": {"type": "object"}},
            },
            "required": ["px_per_unit", "source", "confidence"],
            "additionalProperties": False,
        },
        "north": _obj({"angle_deg": _nullable(_num), "confidence": _conf}),
        "walls": {"type": "array", "items": {
            "type": "object",
            "properties": {"id": _id, "a": _pt, "b": _pt, "thickness": {"type": "number", "minimum": 0},
                           "exterior": {"type": "boolean"}, "confidence": _conf, "flag": {"type": "boolean"}},
            "required": ["id", "a", "b", "thickness", "confidence"], "additionalProperties": False}},
        "rooms": {"type": "array", "items": {
            "type": "object",
            "properties": {"id": _id, "name": {"type": "string", "maxLength": 80},
                           "name_alternatives": {"type": "array", "items": {"type": "string"}},
                           "polygon": {"type": "array", "items": _pt, "minItems": 3},
                           "label_area": _nullable(_num), "area": _nullable(_num),
                           "area_override": _nullable(_num),
                           "confidence": _conf, "name_confidence": _conf, "flag": {"type": "boolean"}},
            "required": ["id", "name", "polygon", "confidence"], "additionalProperties": False}},
        "openings": {"type": "array", "items": _opening},
        "dimensions": {"type": "array", "items": {"type": "object"}},
        "notes": {"type": "array", "items": {"type": "string"}},
        "answers": {"type": "array", "items": {"type": "object"}},
        "warnings": {"type": "array", "items": {"type": "object"}},   # standards checks etc.: advice only
        "reader": {"type": "object"},                                   # which reader/prompt produced the plan
    },
    "required": ["schema_version", "image", "units", "scale", "walls", "rooms", "openings"],
    "additionalProperties": False,
}

_model_validator = Draft202012Validator(MODEL_OUTPUT_SCHEMA)
_plan_validator = Draft202012Validator(PLAN_SCHEMA)

_UNSUPPORTED_BY_API = {"minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minItems", "maxItems",
                       "minLength", "maxLength", "multipleOf"}


def api_schema(schema: dict = MODEL_OUTPUT_SCHEMA) -> dict:
    """Copy of a schema without the keywords structured outputs rejects."""
    def strip(node: Any) -> Any:
        if isinstance(node, dict):
            return {k: strip(v) for k, v in node.items() if k not in _UNSUPPORTED_BY_API}
        if isinstance(node, list):
            return [strip(v) for v in node]
        return node
    return strip(copy.deepcopy(schema))


def _errors(validator: Draft202012Validator, data: Any, limit: int = 8) -> list[str]:
    out = []
    for e in sorted(validator.iter_errors(data), key=lambda e: list(e.path)):
        where = "/".join(str(p) for p in e.path) or "(root)"
        out.append(f"{where}: {e.message[:160]}")
        if len(out) >= limit:
            break
    return out


def parse_model_output(text: str) -> tuple[dict | None, list[str]]:
    """Parse + validate raw model text. Returns (data, errors)."""
    text = (text or "").strip()
    if text.startswith("```"):  # tolerate a fenced block from providers without strict JSON mode
        text = text.strip("`")
        text = text[text.find("{"):] if "{" in text else text
    try:
        data = json.loads(text)
    except json.JSONDecodeError as e:
        return None, [f"not valid JSON: {e.msg} at char {e.pos}"]
    errs = _errors(_model_validator, data)
    if not errs:
        errs = _semantic_errors(data)
    return (data, []) if not errs else (None, errs)


def _semantic_errors(d: dict) -> list[str]:
    """Checks JSON Schema can't express: unique ids."""
    errs = []
    seen: set[str] = set()
    for group in ("walls", "rooms", "doors", "windows", "dimensions"):
        for item in d.get(group, []):
            key = f"{group}:{item['id']}"
            if key in seen:
                errs.append(f"{group}: duplicate id {item['id']!r}")
            seen.add(key)
    return errs


def validate_plan(plan: Any) -> list[str]:
    errs = _errors(_plan_validator, plan)
    if errs:
        return errs
    ids = [x["id"] for k in ("walls", "rooms", "openings") for x in plan[k]]
    dupes = {i for i in ids if ids.count(i) > 1}
    return [f"duplicate id {i!r}" for i in sorted(dupes)]

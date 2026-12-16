import json

from brixine.extract import ExtractionError, run_extraction
from brixine.extract.providers.base import ProviderError, VisionRequest
from brixine.extract.schema import MODEL_OUTPUT_SCHEMA, api_schema, parse_model_output, validate_plan

import pytest


def test_valid_model_output_passes(raw_pdf_answer):
    data, errs = parse_model_output(json.dumps(raw_pdf_answer))
    assert errs == [] and data["rooms"][0]["name"] == "Bedroom 1"


def test_not_json_is_rejected():
    data, errs = parse_model_output('{"walls": [ oops')
    assert data is None and "not valid JSON" in errs[0]


def test_fenced_json_is_tolerated(raw_pdf_answer):
    data, errs = parse_model_output("```json\n" + json.dumps(raw_pdf_answer) + "\n```")
    assert errs == []


@pytest.mark.parametrize("mutate, expect", [
    (lambda d: d.pop("rooms"), "rooms"),                                       # missing required key
    (lambda d: d["walls"][0].__setitem__("confidence", 1.4), "confidence"),    # out of range
    (lambda d: d["walls"][0].__setitem__("color", "red"), "color"),            # unknown field
    (lambda d: d.__setitem__("units", "cubits"), "units"),                    # bad enum
    (lambda d: d["rooms"][0].__setitem__("polygon", [[1, 2], [3, 4]]), "polygon"),  # < 3 points
    (lambda d: d["rooms"][1].__setitem__("id", d["rooms"][0]["id"]), "duplicate"),  # duplicate ids
])
def test_invalid_model_output_is_rejected(raw_pdf_answer, mutate, expect):
    mutate(raw_pdf_answer)
    data, errs = parse_model_output(json.dumps(raw_pdf_answer))
    assert data is None and any(expect in e for e in errs), errs


def test_api_schema_strips_unsupported_keywords():
    s = json.dumps(api_schema(MODEL_OUTPUT_SCHEMA))
    for k in ('"minimum"', '"maximum"', '"minItems"', '"maxLength"', '"exclusiveMinimum"'):
        assert k not in s
    assert '"additionalProperties": false' in s


def test_normalized_plan_validates(plan):
    assert validate_plan(plan) == []
    assert plan["scale"]["source"] == "dimensions" and plan["units"] == "mm"
    areas = {r["name"]: r["area"] for r in plan["rooms"]}
    assert areas["Bedroom 1"] == pytest.approx(20.0, abs=0.1)
    assert areas["Living / Dining"] == pytest.approx(38.5, abs=0.15)
    # every opening snapped to a wall
    assert all(o["wall_id"] for o in plan["openings"])


def test_plan_validation_catches_bad_edits(plan):
    plan["walls"][0]["a"] = [1]
    plan["rooms"][0]["id"] = plan["rooms"][1]["id"]
    errs = validate_plan(plan)
    assert any("walls/0/a" in e for e in errs)


class FakeProvider:
    name, model = "fake", "fake-1"

    def __init__(self, answers):
        self.answers, self.requests = list(answers), []

    def extract(self, req):
        self.requests.append(req)
        a = self.answers.pop(0)
        if isinstance(a, Exception):
            raise a
        return a


REQ = VisionRequest(b"", 1568, 1109, {}, "x")


def test_retry_once_on_invalid_output(raw_pdf_answer):
    p = FakeProvider(["not json", json.dumps(raw_pdf_answer)])
    ex = run_extraction(p, REQ)
    assert ex.attempts == 2 and len(ex.plan["rooms"]) == 6
    assert p.requests[1].feedback and "not valid JSON" in p.requests[1].feedback  # the model is told what was wrong


def test_gives_up_after_second_invalid_output():
    p = FakeProvider(["nope", '{"walls": []}'])
    with pytest.raises(ExtractionError) as e:
        run_extraction(p, REQ)
    assert e.value.code == "bad_output" and len(p.requests) == 2


def test_provider_failure_is_reported_not_retried():
    p = FakeProvider([ProviderError("model down")])
    with pytest.raises(ExtractionError) as e:
        run_extraction(p, REQ)
    assert e.value.code == "model_failed" and len(p.requests) == 1

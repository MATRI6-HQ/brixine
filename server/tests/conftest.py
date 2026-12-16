import copy
import json
import sys
from pathlib import Path

import pytest

SERVER = Path(__file__).resolve().parents[1]
ROOT = SERVER.parent
sys.path.insert(0, str(SERVER))
FIXTURES = ROOT / "fixtures"


@pytest.fixture
def raw_pdf_answer():
    """A valid model answer (the clean PDF fixture)."""
    return json.loads((FIXTURES / "mock" / "sample-2bhk.pdf.json").read_text(encoding="utf-8"))


@pytest.fixture
def plan(raw_pdf_answer):
    from brixine.extract.normalize import normalize
    return normalize(copy.deepcopy(raw_pdf_answer), width=1568, height=1109)

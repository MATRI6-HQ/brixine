"""H2: file decoders run in a separate, time- and memory-limited process with a capped queue."""
import io
import os
import tempfile
import threading
import time
from pathlib import Path

import ezdxf
import pytest

from conftest import FIXTURES
from brixine.ingest import IngestError, sandbox

LIMITS = dict(max_bytes=25 * 1048576, long_edge=800, max_pages=12, dwg_kind=None, dwg_tool=None,
              max_pixels=25_000_000, max_entities=200_000)

# A test worker: "slow.*" files hang for ever; everything else goes to the real worker.
SLOW_WORKER = '''
import json, runpy, sys, time
from pathlib import Path
work = Path(sys.argv[1])
if json.loads((work / "job.json").read_text())["name"].startswith("slow"):
    time.sleep(600)
sys.argv = [REAL, str(work)]
runpy.run_path(REAL, run_name="__main__")
'''


def leftovers():
    return {p.name for p in Path(tempfile.gettempdir()).glob("brixine-ingest-*")}


def block_bomb(levels=6, fanout=20) -> bytes:
    """A few KB of nested blocks that expand to fanout**levels lines (64 million here)."""
    doc = ezdxf.new()
    doc.blocks.new("B0").add_line((0, 0), (1, 0))
    for i in range(1, levels):
        b = doc.blocks.new(f"B{i}")
        for k in range(fanout):
            b.add_blockref(f"B{i - 1}", (k, 0))
    doc.modelspace().add_blockref(f"B{levels - 1}", (0, 0))
    buf = io.StringIO()
    doc.write(buf)
    return buf.getvalue().encode()


@pytest.fixture
def slow_worker(tmp_path, monkeypatch):
    w = tmp_path / "slow_worker.py"
    w.write_text(f"REAL = {str(sandbox.WORKER)!r}\n" + SLOW_WORKER)
    monkeypatch.setattr(sandbox, "WORKER", w)
    return w


def test_good_file_through_the_sandbox():
    res = sandbox.run((FIXTURES / "sample-2bhk.pdf").read_bytes(), "plan.pdf", **LIMITS)
    assert res.kind == "pdf" and res.pages and res.pages[0].png.startswith(b"\x89PNG")


def test_dxf_block_bomb_is_refused_fast():
    data = block_bomb()
    assert len(data) < 200_000
    t = time.monotonic()
    with pytest.raises(IngestError) as e:
        sandbox.run(data, "bomb.dxf", **LIMITS)
    assert e.value.code == "too_complex" and time.monotonic() - t < 30


def test_stuck_decoder_is_killed_and_temp_files_removed(slow_worker):
    before = leftovers()
    t = time.monotonic()
    with pytest.raises(IngestError) as e:
        sandbox.run(b"%PDF-1.4 slow", "slow.pdf", **LIMITS, timeout=2)
    assert e.value.code == "too_slow" and time.monotonic() - t < 15
    assert leftovers() <= before   # nothing left behind


def test_good_file_works_while_a_bad_one_is_stuck(slow_worker):
    errors = []

    def bad():
        try:
            sandbox.run(b"%PDF slow", "slow.pdf", **LIMITS, timeout=8, concurrency=2)
        except IngestError as e:
            errors.append(e.code)
    th = threading.Thread(target=bad)
    th.start()
    time.sleep(0.5)
    t = time.monotonic()
    res = sandbox.run((FIXTURES / "sample-2bhk.pdf").read_bytes(), "plan.pdf", **LIMITS, timeout=8, concurrency=2)
    assert res.kind == "pdf" and time.monotonic() - t < 7   # did not wait for the stuck one
    th.join()
    assert errors == ["too_slow"]


def test_queue_full_answers_busy_instead_of_hanging(slow_worker):
    th = threading.Thread(target=lambda: pytest.raises(IngestError, sandbox.run, b"%PDF", "slow.pdf", **LIMITS,
                                                       timeout=4, concurrency=1, queue_wait=1))
    th.start()
    time.sleep(0.5)
    with pytest.raises(IngestError) as e:
        sandbox.run((FIXTURES / "sample-2bhk.pdf").read_bytes(), "plan.pdf", **LIMITS, timeout=4, concurrency=1, queue_wait=0.5)
    assert e.value.code == "busy" and e.value.status == 503 and e.value.retryable
    th.join()


def test_image_pixel_and_pdf_page_limits():
    with pytest.raises(IngestError) as e:
        sandbox.run((FIXTURES / "sample-2bhk-noscale.jpg").read_bytes(), "a.jpg", **{**LIMITS, "max_pixels": 10_000})
    assert e.value.code == "too_many_pixels"
    res = sandbox.run((FIXTURES / "sample-2bhk-multipage.pdf").read_bytes(), "m.pdf", **{**LIMITS, "max_pages": 1})
    assert len(res.pages) == 1 and any("first 1" in w for w in res.warnings)


def test_decoder_gets_no_secrets(monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "gsk_test_should_not_leak")
    monkeypatch.setenv("SUPABASE_ANON_KEY", "x")
    env = sandbox._child_env()
    assert "GROQ_API_KEY" not in env and "SUPABASE_ANON_KEY" not in env


@pytest.mark.skipif(os.name != "posix", reason="memory limits use setrlimit (Linux, as on Render)")
def test_memory_limit_stops_a_greedy_decoder():
    # The budget is on top of the loaded libraries; 2 MB can't hold a decoded 2000x1500 scan.
    with pytest.raises(IngestError) as e:
        sandbox.run((FIXTURES / "sample-2bhk-noscale.jpg").read_bytes(), "scan.jpg", **LIMITS, memory_mb=2)
    assert e.value.code in ("too_complex", "ingest_failed")
    # ...while the default budget prepares the same file.
    assert sandbox.run((FIXTURES / "sample-2bhk-noscale.jpg").read_bytes(), "scan.jpg", **LIMITS, memory_mb=256).pages

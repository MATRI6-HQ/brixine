"""The IFC download (js/model3d/ifc.js) is valid IFC4 with real building elements. Needs node and
ifcopenshell; skipped where they are missing."""
import shutil
import subprocess

import pytest

from conftest import ROOT

ifcopenshell = pytest.importorskip("ifcopenshell")
pytestmark = pytest.mark.skipif(not shutil.which("node"), reason="node not installed")

SCRIPT = """
globalThis.BrixineModel = require('./js/model3d/build.js');
const I = require('./js/model3d/ifc.js');
const m = BrixineModel.build(require('./tests/js/fixtures/plan-' + process.argv[1] + '.json'), { furniture: false });
process.stdout.write(I.toIFC(m, { name: 'Villa \u2013 Rao\u2019s', version: 3 }));
"""


@pytest.mark.parametrize("plan,walls,doors,windows,rooms", [("2bhk", 9, 6, 5, 6), ("lshape", 13, 6, 7, 6)])
def test_ifc_is_valid_and_complete(tmp_path, plan, walls, doors, windows, rooms):
    import ifcopenshell.geom
    import ifcopenshell.validate
    out = subprocess.run(["node", "-e", SCRIPT, plan], cwd=ROOT, capture_output=True, check=True).stdout
    path = tmp_path / "plan.ifc"
    path.write_bytes(out)
    f = ifcopenshell.open(str(path))
    assert f.schema == "IFC4"
    assert len(f.by_type("IfcWall")) == walls
    assert len(f.by_type("IfcDoor")) == doors and len(f.by_type("IfcWindow")) == windows
    assert len(f.by_type("IfcOpeningElement")) == doors + windows
    assert len(f.by_type("IfcSpace")) == rooms and len(f.by_type("IfcSlab")) == rooms
    assert f.by_type("IfcProject")[0].Name == "Villa – Rao’s"
    log = ifcopenshell.validate.json_logger()
    ifcopenshell.validate.validate(f, log)
    assert log.statements == []
    settings = ifcopenshell.geom.settings()
    for el in f.by_type("IfcProduct"):
        if el.Representation:
            ifcopenshell.geom.create_shape(settings, el)   # raises if the geometry is broken

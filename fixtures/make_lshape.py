"""Make fixtures/sample-lshape.dxf: a non-rectangular (L-shaped) 2BHK, with an L-shaped living room.

    python fixtures/make_lshape.py

Uses the drawing code of make_fixtures.py with different ground truth. CAD files carry their own
scale and text, so the reader measures this plan in code; no AI model is needed (works offline).
"""
from __future__ import annotations

from pathlib import Path

import make_fixtures as mf

HERE = Path(__file__).resolve().parent

mf.WALLS = {  # id: (x1, y1, x2, y2, exterior), metres, y up
    "w1": (0, 0, 14, 0, True), "w2": (14, 0, 14, 6, True), "w3": (14, 6, 6, 6, True), "w4": (6, 6, 6, 12, True),
    "w5": (6, 12, 0, 12, True), "w6": (0, 12, 0, 0, True),
    "w7": (6, 0, 6, 6, False), "w8": (0, 5, 6, 5, False), "w9": (0, 7.4, 6, 7.4, False), "w10": (2.4, 5, 2.4, 7.4, False),
    "w11": (11, 3.5, 11, 6, False), "w12": (11, 3.5, 14, 3.5, False),
}
mf.ROOMS = [  # name, alternatives, (x0, y0, x1, y1) label position box
    ("Living / Dining", [], (6, 0, 11, 3.5)),
    ("Kitchen", [], (11, 3.5, 14, 6)),
    ("Bedroom 1", [], (0, 0, 6, 5)),
    ("Bath", [], (0, 5, 2.4, 7.4)),
    ("Passage", [], (2.4, 5, 6, 7.4)),
    ("Bedroom 2", [], (0, 7.4, 6, 12)),
]
mf.DOORS = [("w8", 4.2, 0.9, "left"), ("w10", 6.2, 0.75, "right"), ("w9", 4.2, 0.9, "right"), ("w7", 5.5, 0.8, "left"),
            ("w1", 9.0, 1.0, "right"), ("w11", 4.75, 0.8, "left")]
mf.WINDOWS = [("w6", 2.5, 1.5), ("w6", 9.7, 1.5), ("w5", 3.0, 1.5), ("w1", 12.3, 2.0), ("w2", 4.75, 1.2),
              ("w6", 6.2, 0.6), ("w3", 8.5, 1.8)]


def build(path: Path) -> None:
    import ezdxf
    doc = ezdxf.new("R2018", setup=True)
    doc.header["$INSUNITS"] = 4
    msp = doc.modelspace()
    for name in ("A-WALL", "A-DOOR", "A-GLAZ", "A-ANNO", "A-DIMS"):
        doc.layers.add(name)
    mm = lambda p: (p[0] * 1000, p[1] * 1000)  # noqa: E731
    for wid in mf.WALLS:
        for a, b in mf.wall_pieces(wid):
            msp.add_line(mm(a), mm(b), dxfattribs={"layer": "A-WALL"})
    import math
    for wid, pos, w, swing in mf.DOORS:
        a, b = mf.along(wid, pos, w)
        hinge, other = (a, b) if swing == "left" else (b, a)
        dx, dy = other[0] - hinge[0], other[1] - hinge[1]
        leaf = (hinge[0] - dy, hinge[1] + dx)
        msp.add_line(mm(hinge), mm(leaf), dxfattribs={"layer": "A-DOOR"})
        a0 = math.degrees(math.atan2(dy, dx)); a1 = math.degrees(math.atan2(leaf[1] - hinge[1], leaf[0] - hinge[0]))
        lo, hi = (a0, a1) if (a1 - a0) % 360 <= 180 else (a1, a0)
        msp.add_arc(mm(hinge), w * 1000, lo, hi, dxfattribs={"layer": "A-DOOR"})
    for wid, pos, w in mf.WINDOWS:
        a, b = mf.along(wid, pos, w)
        msp.add_line(mm(a), mm(b), dxfattribs={"layer": "A-GLAZ"})
    for name, _, (x0, y0, x1, y1) in mf.ROOMS:
        msp.add_text(name.upper(), height=250, dxfattribs={"layer": "A-ANNO"}).set_placement(
            mm(((x0 + x1) / 2, (y0 + y1) / 2)), align=ezdxf.enums.TextEntityAlignment.MIDDLE_CENTER)
    for p1, p2, base, angle in (((0, 0), (14, 0), (0, -0.8), 0), ((0, 0), (0, 12), (-0.8, 0), 90)):
        msp.add_linear_dim(base=mm(base), p1=mm(p1), p2=mm(p2), angle=angle, dimstyle="Standard",
                           override={"dimtxt": 250, "dimasz": 150}, dxfattribs={"layer": "A-DIMS"}).render()
    doc.saveas(path)


if __name__ == "__main__":
    out = HERE / "sample-lshape.dxf"
    build(out)
    print("wrote", out)

"""Generate the sample plans in /fixtures and the offline mock model's answers.

    python fixtures/make_fixtures.py

One 12 m x 9 m two-bedroom flat, drawn several ways:
  sample-2bhk.pdf           clean vector PDF with room labels and dimensions  -> no questions expected
  sample-2bhk-multipage.pdf cover + elevation + plan (plan on page 3)          -> auto-picks page 3
  sample-2bhk-noscale.jpg   raster scan, no dimensions, an ambiguous "U.T."    -> a few questions
  sample-2bhk-blurry.jpg    small, blurry photo                                -> many candidates, capped at 5
  sample-2bhk.dxf           CAD drawing in millimetres (layers, text, dims)    -> exact scale from the file
  sample-2bhk.dwg           the DXF converted to DWG once with LibreDWG's dxf2dwg (kept, not regenerated)
  bad.dwg                   a corrupt DWG                                       -> clear error
The mock answers in fixtures/mock/ are computed from the true geometry, so they are
what a perfect model would say, with confidence lowered where a real model would doubt.
"""
from __future__ import annotations

import hashlib
import json
import math
import random
import sys
from pathlib import Path

import ezdxf
import pymupdf
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "server"))
from brixine.ingest import ingest  # noqa: E402

# ------------------------------------------------------------------ ground truth (metres, y up)
WALLS = {  # id: (x1, y1, x2, y2, exterior)
    "w1": (0, 0, 12, 0, True), "w2": (12, 0, 12, 9, True), "w3": (12, 9, 0, 9, True), "w4": (0, 9, 0, 0, True),
    "w5": (5, 0, 5, 9, False), "w6": (0, 5, 5, 5, False), "w7": (5, 3.5, 12, 3.5, False),
    "w8": (7, 0, 7, 3.5, False), "w9": (9, 0, 9, 3.5, False),
}
ROOMS = [  # name, alternatives, (x0, y0, x1, y1)
    ("Bedroom 1", [], (0, 5, 5, 9)),
    ("Bedroom 2", [], (0, 0, 5, 5)),
    ("Living / Dining", [], (5, 3.5, 12, 9)),
    ("Kitchen", [], (9, 0, 12, 3.5)),
    ("Bath", ["Toilet"], (5, 0, 7, 3.5)),
    ("Utility", ["Toilet", "Store"], (7, 0, 9, 3.5)),
]
DOORS = [("w5", 7.0, 0.9, "left"), ("w5", 4.2, 0.9, "right"), ("w7", 6.0, 0.75, "left"),
         ("w7", 8.0, 0.75, "right"), ("w7", 10.5, 0.9, "left"), ("w2", 6.0, 1.0, "right")]
WINDOWS = [("w3", 2.5, 1.5), ("w4", 2.5, 1.5), ("w3", 8.5, 2.0), ("w1", 10.5, 1.2), ("w1", 6.0, 0.6)]
DIMS = [((0, -0.8), (12, -0.8), "12000", 12000), ((-0.8, 0), (-0.8, 9), "9000", 9000), ((5, 9.8), (12, 9.8), "7000", 7000)]


def along(wid: str, pos: float, width: float):
    """Endpoints (metres) of an opening centred at `pos` along the wall's main axis."""
    x1, y1, x2, y2, _ = WALLS[wid]
    if y1 == y2:
        return (pos - width / 2, y1), (pos + width / 2, y1)
    return (x1, pos - width / 2), (x1, pos + width / 2)


def openings_on(wid):
    out = [(p, w, "door") for (ww, p, w, _) in DOORS if ww == wid] + [(p, w, "window") for (ww, p, w) in WINDOWS if ww == wid]
    return sorted(out)


def wall_pieces(wid):
    """The wall split at its openings (so drawings show real gaps)."""
    x1, y1, x2, y2, _ = WALLS[wid]
    horiz = y1 == y2
    lo, hi = (min(x1, x2), max(x1, x2)) if horiz else (min(y1, y2), max(y1, y2))
    cur, pieces = lo, []
    for p, w, _ in openings_on(wid):
        pieces.append((cur, p - w / 2))
        cur = p + w / 2
    pieces.append((cur, hi))
    return [((a, y1), (b, y1)) if horiz else ((x1, a), (x1, b)) for a, b in pieces if b - a > 0.01]


# ------------------------------------------------------------------ drawing back-ends
class Canvas:
    """Draws the plan through a metres -> output transform. Subclasses implement primitives."""
    def __init__(self, ox, oy, k):
        self.ox, self.oy, self.k = ox, oy, k

    def P(self, x, y):
        return (self.ox + x * self.k, self.oy - y * self.k)

    def draw_plan(self, *, labels, dims, faint_wall=None, label_overrides=None):
        for wid, (*_, ext) in WALLS.items():
            for a, b in wall_pieces(wid):
                self.line(self.P(*a), self.P(*b), 0.23 * self.k if ext else 0.12 * self.k, faint=(wid == faint_wall))
        for wid, pos, w, swing in DOORS:
            a, b = along(wid, pos, w)
            hinge = a if swing == "left" else b
            other = b if swing == "left" else a
            # door leaf perpendicular to the wall + quarter arc
            dx, dy = other[0] - hinge[0], other[1] - hinge[1]
            leaf = (hinge[0] - dy, hinge[1] + dx)
            self.line(self.P(*hinge), self.P(*leaf), 1.5)
            self.arc(self.P(*hinge), w * self.k, self.P(*other), self.P(*leaf))
        for wid, pos, w in WINDOWS:
            a, b = along(wid, pos, w)
            horiz = a[1] == b[1]
            for off in (-0.08, 0, 0.08):
                da = (0, off) if horiz else (off, 0)
                self.line(self.P(a[0] + da[0], a[1] + da[1]), self.P(b[0] + da[0], b[1] + da[1]), 1.2)
        overrides = label_overrides or {}
        for name, _, (x0, y0, x1, y1) in ROOMS:
            cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
            label = overrides.get(name, name)
            self.text(self.P(cx, cy + 0.25), label.upper(), 1.0)
            if labels:
                self.text(self.P(cx, cy - 0.35), f"{(x1 - x0) * (y1 - y0):.1f} SQ.M", 0.75)
        if dims:
            for (a, b, t, _) in DIMS:
                self.line(self.P(*a), self.P(*b), 1.0)
                for p in (a, b):
                    horiz = a[1] == b[1]
                    t1 = (p[0], p[1] - 0.2) if horiz else (p[0] - 0.2, p[1])
                    t2 = (p[0], p[1] + 0.2) if horiz else (p[0] + 0.2, p[1])
                    self.line(self.P(*t1), self.P(*t2), 1.0)
                mid = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + (0.3 if a[1] == b[1] else 0))
                self.text(self.P(*mid), t, 0.8, vertical=a[0] == b[0])


class PdfCanvas(Canvas):
    def __init__(self, page, ox, oy, k):
        super().__init__(ox, oy, k)
        self.pg = page

    def line(self, a, b, w, faint=False):
        self.pg.draw_line(a, b, color=(0.6, 0.6, 0.6) if faint else (0, 0, 0), width=w)

    def arc(self, c, r, p_from, p_to):
        a0, a1 = math.atan2(p_from[1] - c[1], p_from[0] - c[0]), math.atan2(p_to[1] - c[1], p_to[0] - c[0])
        d = (a1 - a0 + math.pi) % (2 * math.pi) - math.pi
        pts = [(c[0] + r * math.cos(a0 + d * i / 16), c[1] + r * math.sin(a0 + d * i / 16)) for i in range(17)]
        self.pg.draw_polyline(pts, color=(0, 0, 0), width=0.6)

    def text(self, p, s, size, vertical=False):
        fs = 9 * size
        w = pymupdf.get_text_length(s, fontname="helv", fontsize=fs)
        if vertical:
            self.pg.insert_text((p[0] + fs / 3, p[1] + w / 2), s, fontsize=fs, fontname="helv", rotate=90)
        else:
            self.pg.insert_text((p[0] - w / 2, p[1] + fs / 3), s, fontsize=fs, fontname="helv")


class PilCanvas(Canvas):
    def __init__(self, img, ox, oy, k):
        super().__init__(ox, oy, k)
        self.g = ImageDraw.Draw(img)
        self.font = {s: ImageFont.truetype("arial.ttf", s) for s in (18, 24)}

    def line(self, a, b, w, faint=False):
        self.g.line([a, b], fill=(150, 150, 150) if faint else (25, 25, 25), width=max(1, round(w)))

    def arc(self, c, r, p_from, p_to):
        a0 = math.degrees(math.atan2(p_from[1] - c[1], p_from[0] - c[0]))
        a1 = math.degrees(math.atan2(p_to[1] - c[1], p_to[0] - c[0]))
        lo, hi = sorted((a0, a1))
        if hi - lo > 180:
            lo, hi = hi, lo + 360
        self.g.arc([c[0] - r, c[1] - r, c[0] + r, c[1] + r], lo, hi, fill=(25, 25, 25), width=1)

    def text(self, p, s, size, vertical=False):
        self.g.text(p, s, fill=(25, 25, 25), font=self.font[24 if size >= 1 else 18], anchor="mm")


# ------------------------------------------------------------------ mock answers
def mock_answer(to_px, *, dims, conf=0.95, low=None, label_overrides=None, label_areas=True, is_plan=True):
    """Model-style JSON from ground truth. `to_px` maps metres -> page-image pixels."""
    low = low or {}
    px_per_m = abs(to_px(1, 0)[0] - to_px(0, 0)[0])
    out = {"is_floor_plan": is_plan, "units": "mm" if dims else "unknown",
           "scale": {"px_per_unit": None, "basis": "", "confidence": 0.0},
           "north": {"angle_deg": None, "confidence": 0.0},
           "walls": [], "rooms": [], "doors": [], "windows": [], "dimensions": [], "notes": ""}
    if not is_plan:
        out["notes"] = "This page is a title/cover sheet, not a floor plan."
        return out
    r1 = lambda v: round(v, 1)  # noqa: E731
    for wid, (x1, y1, x2, y2, ext) in WALLS.items():
        a, b = to_px(x1, y1), to_px(x2, y2)
        out["walls"].append({"id": wid, "x1": r1(a[0]), "y1": r1(a[1]), "x2": r1(b[0]), "y2": r1(b[1]),
                             "thickness": r1((0.23 if ext else 0.12) * px_per_m), "exterior": ext,
                             "confidence": low.get(wid, conf)})
    overrides = label_overrides or {}
    for i, (name, alts, (x0, y0, x1, y1)) in enumerate(ROOMS):
        rid = f"r{i + 1}"
        poly = [to_px(x0, y0), to_px(x1, y0), to_px(x1, y1), to_px(x0, y1)]
        shown = overrides.get(name, name)
        out["rooms"].append({"id": rid, "name": shown, "name_alternatives": alts if shown != name else [],
                             "polygon": [[r1(x), r1(y)] for x, y in poly],
                             "label_area": round((x1 - x0) * (y1 - y0), 2) if label_areas else None,
                             "confidence": low.get(rid, conf), "name_confidence": low.get(rid + ":name", low.get(rid, conf))})
    for i, (wid, pos, w, swing) in enumerate(DOORS):
        a, b = (to_px(*p) for p in along(wid, pos, w))
        out["doors"].append({"id": f"d{i + 1}", "x1": r1(a[0]), "y1": r1(a[1]), "x2": r1(b[0]), "y2": r1(b[1]),
                             "swing": swing, "confidence": low.get(f"d{i + 1}", conf)})
    for i, (wid, pos, w) in enumerate(WINDOWS):
        a, b = (to_px(*p) for p in along(wid, pos, w))
        out["windows"].append({"id": f"n{i + 1}", "x1": r1(a[0]), "y1": r1(a[1]), "x2": r1(b[0]), "y2": r1(b[1]),
                               "confidence": low.get(f"n{i + 1}", conf)})
    if dims:
        for i, (a, b, t, v) in enumerate(DIMS):
            pa, pb = to_px(*a), to_px(*b)
            out["dimensions"].append({"id": f"m{i + 1}", "x1": r1(pa[0]), "y1": r1(pa[1]), "x2": r1(pb[0]), "y2": r1(pb[1]),
                                      "text": t, "value": v, "unit": "mm"})
        out["scale"] = {"px_per_unit": round(px_per_m / 1000, 5), "basis": "dimension 12000", "confidence": 0.9}
    return out


# ------------------------------------------------------------------ builders
A3 = (1190.55, 841.89)
PDF_O, PDF_K = (190, 700), 60  # plan origin (pt) and points per metre


def plan_page(doc):
    pg = doc.new_page(width=A3[0], height=A3[1])
    PdfCanvas(pg, *PDF_O, PDF_K).draw_plan(labels=True, dims=True)
    pg.insert_text((60, 60), "SUNRISE RESIDENCY - TYPE A - 2BHK FLOOR PLAN", fontsize=16, fontname="helv")
    pg.insert_text((60, 800), "ALL DIMENSIONS IN MM", fontsize=9, fontname="helv")
    return pg


def build_pdf(path):
    doc = pymupdf.open()
    plan_page(doc)
    doc.save(path)


def build_multipage(path):
    doc = pymupdf.open()
    c = doc.new_page(width=A3[0], height=A3[1])
    c.insert_text((80, 300), "SUNRISE RESIDENCY", fontsize=48, fontname="helv")
    c.insert_text((80, 360), "Tender drawing set - Tower B", fontsize=20, fontname="helv")
    e = doc.new_page(width=A3[0], height=A3[1])
    e.insert_text((60, 60), "FRONT ELEVATION", fontsize=16, fontname="helv")
    for i in range(6):
        e.draw_rect(pymupdf.Rect(200, 650 - i * 90, 900, 650 - i * 90 + 80), color=(0, 0, 0), width=1.5)
    plan_page(doc)
    doc.save(path)


def build_jpg(path, *, blurry=False):
    W, H, O, K = 2000, 1500, (250, 1300), 125
    img = Image.new("RGB", (W, H), (246, 243, 236))
    PilCanvas(img, *O, K).draw_plan(labels=False, dims=False, faint_wall="w9", label_overrides={"Utility": "U.T."})
    rnd = random.Random(7)
    px = img.load()
    for _ in range(25000):  # scanner speckle
        x, y = rnd.randrange(W), rnd.randrange(H)
        v = rnd.randrange(170, 235)
        px[x, y] = (v, v, v)
    if blurry:
        img = img.resize((900, 675), Image.BILINEAR).filter(ImageFilter.GaussianBlur(3.2))
        img.save(path, quality=55)
        return O, K * 900 / 2000, (900, 675)
    img.save(path, quality=88)
    return O, K, (W, H)


def build_dxf(path):
    doc = ezdxf.new("R2018", setup=True)
    doc.header["$INSUNITS"] = 4  # millimetres
    msp = doc.modelspace()
    for name in ("A-WALL", "A-DOOR", "A-GLAZ", "A-ANNO", "A-DIMS"):
        doc.layers.add(name)
    mm = lambda p: (p[0] * 1000, p[1] * 1000)  # noqa: E731
    for wid in WALLS:
        for a, b in wall_pieces(wid):
            msp.add_line(mm(a), mm(b), dxfattribs={"layer": "A-WALL"})
    for wid, pos, w, swing in DOORS:
        a, b = along(wid, pos, w)
        hinge, other = (a, b) if swing == "left" else (b, a)
        dx, dy = other[0] - hinge[0], other[1] - hinge[1]
        leaf = (hinge[0] - dy, hinge[1] + dx)
        msp.add_line(mm(hinge), mm(leaf), dxfattribs={"layer": "A-DOOR"})
        a0 = math.degrees(math.atan2(dy, dx))
        a1 = math.degrees(math.atan2(leaf[1] - hinge[1], leaf[0] - hinge[0]))
        lo, hi = (a0, a1) if (a1 - a0) % 360 <= 180 else (a1, a0)
        msp.add_arc(mm(hinge), w * 1000, lo, hi, dxfattribs={"layer": "A-DOOR"})
    for wid, pos, w in WINDOWS:
        a, b = along(wid, pos, w)
        msp.add_line(mm(a), mm(b), dxfattribs={"layer": "A-GLAZ"})
    for name, _, (x0, y0, x1, y1) in ROOMS:
        msp.add_text(name.upper(), height=250, dxfattribs={"layer": "A-ANNO"}).set_placement(
            mm(((x0 + x1) / 2, (y0 + y1) / 2)), align=ezdxf.enums.TextEntityAlignment.MIDDLE_CENTER)
    # (measured points on the walls, dimension line position, angle)
    for p1, p2, base, angle in (((0, 0), (12, 0), (0, -0.8), 0), ((0, 0), (0, 9), (-0.8, 0), 90),
                                ((5, 9), (12, 9), (5, 9.8), 0)):
        msp.add_linear_dim(base=mm(base), p1=mm(p1), p2=mm(p2), angle=angle, dimstyle="Standard",
                           override={"dimtxt": 250, "dimasz": 150}, dxfattribs={"layer": "A-DIMS"}).render()
    doc.saveas(path)


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    mock = HERE / "mock"
    mock.mkdir(exist_ok=True)
    index = {}

    def save(name, data):
        (mock / name).write_text(json.dumps(data, indent=1), encoding="utf-8")
        return name

    def page_size(path):
        res = ingest(path.read_bytes(), path.name, max_bytes=25 * 1048576)
        return res

    # Clean vector PDF: every element confident, dimensions agree -> no questions.
    pdf = HERE / "sample-2bhk.pdf"
    build_pdf(pdf)
    z = page_size(pdf).pages[0].width / A3[0]
    to_px = lambda x, y: ((PDF_O[0] + x * PDF_K) * z, (PDF_O[1] - y * PDF_K) * z)  # noqa: E731
    index[sha(pdf)] = {"response": save("sample-2bhk.pdf.json", mock_answer(to_px, dims=True, conf=0.94))}

    multi = HERE / "sample-2bhk-multipage.pdf"
    build_multipage(multi)
    index[sha(multi)] = {"pages": {
        "0": save("multipage-cover.json", mock_answer(to_px, dims=False, is_plan=False)),
        "1": save("multipage-cover.json", mock_answer(to_px, dims=False, is_plan=False)),
        "2": save("sample-2bhk.pdf.json", mock_answer(to_px, dims=True, conf=0.94)),
    }}

    # Raster scan, no dimensions: scale unknown, "U.T." ambiguous, faint wall w9, unsure about one window.
    jpg = HERE / "sample-2bhk-noscale.jpg"
    O, K, (W, _) = build_jpg(jpg)
    f = page_size(jpg).pages[0].width / W
    to_px = lambda x, y: ((O[0] + x * K) * f, (O[1] - y * K) * f)  # noqa: E731
    index[sha(jpg)] = {"response": save("sample-2bhk-noscale.jpg.json", mock_answer(
        to_px, dims=False, conf=0.9, label_areas=False, label_overrides={"Utility": "U.T."},
        low={"r6:name": 0.45, "w9": 0.55, "n5": 0.6}))}

    # Blurry photo: lots of doubt -> more than 5 candidates, only the 5 most important are asked.
    blur = HERE / "sample-2bhk-blurry.jpg"
    O, K2, (W2, _) = build_jpg(blur, blurry=True)
    f2 = page_size(blur).pages[0].width / W2
    Ob = (O[0] * W2 / 2000, O[1] * W2 / 2000)
    to_px = lambda x, y: ((Ob[0] + x * K2) * f2, (Ob[1] - y * K2) * f2)  # noqa: E731
    index[sha(blur)] = {"response": save("sample-2bhk-blurry.jpg.json", mock_answer(
        to_px, dims=False, conf=0.8, label_areas=False, label_overrides={"Utility": "U.T.", "Bath": "B"},
        low={"r5:name": 0.4, "r6:name": 0.35, "r4:name": 0.6, "w8": 0.5, "w9": 0.45, "d3": 0.5, "d4": 0.55, "n5": 0.4}))}

    # DXF in millimetres: exact scale from the file. First model answer is broken JSON to exercise the retry.
    dxf = HERE / "sample-2bhk.dxf"
    build_dxf(dxf)
    t = page_size(dxf).hints["0"]["transform"]
    to_px = lambda x, y: ((x * 1000 - t["origin_x"]) * t["px_per_drawing_unit"], (t["origin_y"] - y * 1000) * t["px_per_drawing_unit"])  # noqa: E731
    index[sha(dxf)] = {"response": save("sample-2bhk.dxf.json", mock_answer(to_px, dims=False, conf=0.95)),
                       "invalid_first": True}

    dwg = HERE / "sample-2bhk.dwg"  # same drawing, so the same answer once converted back to DXF
    if dwg.exists():
        index[sha(dwg)] = {"response": "sample-2bhk.dxf.json"}

    (HERE / "bad.dwg").write_bytes(b"AC1032" + bytes(random.Random(1).randrange(256) for _ in range(4000)))
    (mock / "index.json").write_text(json.dumps(index, indent=1), encoding="utf-8")
    print("fixtures written:", ", ".join(sorted(p.name for p in HERE.iterdir() if p.is_file() and p.suffix != ".py")))


if __name__ == "__main__":
    main()

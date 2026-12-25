"""Stand-in pictures for the step 06 style folders, rendered from our own 3D model (no AI, nothing
from the web): the sample 2BHK plan, in each style's palette, from the automatic room cameras.

They are marked "source": "3d" in assets/styles/index.json and the page labels them "3D preview".
tools/make_style_images.py (step 07, uses the same image provider) swaps in FLUX images once a
BFL_API_KEY is set; it never overwrites a FLUX picture with a 3D preview, nor the other way round.

Needs playwright (pip install playwright; playwright install chromium) and the local server:
  python server/app.py 8091
  python tools/make_style_previews.py http://localhost:8091
"""
import base64
import io
import json
import pathlib
import sys

from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
DESIGN = json.loads((ROOT / "server" / "brixine" / "data" / "design.json").read_text(encoding="utf-8"))
PLAN = json.loads((ROOT / "tests" / "js" / "fixtures" / "plan-2bhk.json").read_text(encoding="utf-8"))
OUT = ROOT / "assets" / "styles"
W, H = 960, 720

# which room and how to aim, per picture kind
SHOT = {"Living room": ("living", None), "Bedroom": ("bedroom", None), "Kitchen": ("kitchen", None), "Dining": ("living", "dining6")}

JS_SETUP = """async plan => {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:0;top:0;width:1184px;height:888px;z-index:99999;background:#000';
  document.body.append(host);
  const v = window.__pv = new ModelViewer(host, { furniture: true });
  v.load(plan, {});
  for (let i = 0; i < 200 && !v.loadEl.hidden; i++) await new Promise(r => setTimeout(r, 100));
  for (let i = 0; i < 200 && v.loadEl.hidden === false; i++) await new Promise(r => setTimeout(r, 100));
  await new Promise(r => setTimeout(r, 1500));
  return v.model.rooms.map(r => [r.id, r.type, r.name]);
}"""

JS_SHOT = """async ([palette, type, aim]) => {
  const v = window.__pv, m = v.model;
  v.setPalette(palette);
  const room = m.rooms.filter(r => r.type === type).sort((a, b) => b.area - a.area)[0];
  let cam = BrixineCamera.autoView(m, room.id);
  if (aim) {   // turn towards a piece (the dining table) from the room's best spot
    const f = m.furniture.find(x => x.room === room.id && x.type === aim);
    if (f) cam = { ...cam, yaw: Math.atan2(f.center[0] - cam.pos[0], f.center[1] - cam.pos[2]) };
  }
  v.setView(cam);
  await new Promise(r => setTimeout(r, 900));
  return v.capture(1184, 888).view;
}"""


def main(base: str) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    index = {}
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        pg = b.new_page(viewport={"width": 1400, "height": 1000})
        pg.goto(base + "/plan.html?project=00000000-0000-4000-8000-000000000000&name=Style%20previews")
        pg.wait_for_function("window.ModelViewer && window.BrixineCamera", timeout=60000)
        pg.evaluate(JS_SETUP, PLAN)
        for st in DESIGN["styles"]:
            for img in st["images"]:
                rtype, aim = SHOT[img["room"]]
                data = pg.evaluate(JS_SHOT, [st["viewer"], rtype, aim])
                im = Image.open(io.BytesIO(base64.b64decode(data.split(",", 1)[1]))).convert("RGB").resize((W, H), Image.LANCZOS)
                path = OUT / f"{img['id']}.webp"
                im.save(path, "WEBP", quality=78, method=6)
                index[img["id"]] = {"file": f"assets/styles/{img['id']}.webp", "source": "3d", "w": W, "h": H, "kb": round(path.stat().st_size / 1024)}
                print(f"{img['id']:32} {index[img['id']]['kb']} KB")
        b.close()
    old = {}
    idx = OUT / "index.json"
    if idx.exists():
        old = json.loads(idx.read_text(encoding="utf-8"))
    for k, v in index.items():   # never overwrite a FLUX image with a 3D preview
        if old.get(k, {}).get("source") != "flux":
            old[k] = v
    idx.write_text(json.dumps(old, indent=1, sort_keys=True) + "\n", encoding="utf-8", newline="\n")
    print("wrote", idx.relative_to(ROOT))
    import make_design_js   # the browser copy carries the picture list
    make_design_js.OUT.write_text(make_design_js.render(), encoding="utf-8", newline="
")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8091")

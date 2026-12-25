"""Replace the step 06 "3D preview" pictures with FLUX 3.1 images (Black Forest Labs), made from our own
3D previews: nothing is copied from the web. Each picture starts from its 3D preview and the style's
prompt, so the room keeps its layout.

Needs BFL_API_KEY in the environment (or .env). Costs money: about $0.03 a picture (1K, quality), 18
pictures in all. A budget stops it early, and every paid request is logged with its cost to
tools/flux_costs.jsonl (also used to keep the whole project under its test budget).

  python tools/make_style_images.py --dry-run          # what would be made, and the cost
  python tools/make_style_images.py --max-usd 0.60     # make them (stops before passing the budget)
  python tools/make_style_images.py --only japandi     # one folder
"""
import argparse
import io
import json
import pathlib
import sys
import time
from datetime import datetime, timezone

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "server"))

from PIL import Image  # noqa: E402

from brixine.config import load_settings  # noqa: E402
from brixine.images.provider import BFL_COST_USD, BflProvider, ProviderError  # noqa: E402

DESIGN = json.loads((ROOT / "server" / "brixine" / "data" / "design.json").read_text(encoding="utf-8"))
OUT = ROOT / "assets" / "styles"
LEDGER = ROOT / "tools" / "flux_costs.jsonl"
TOTAL_BUDGET = 3.00          # the whole project's FLUX test budget (style pictures and test renders)


def spent() -> float:
    if not LEDGER.exists():
        return 0.0
    return round(sum(json.loads(line).get("cost_usd", 0) for line in LEDGER.read_text(encoding="utf-8").splitlines() if line.strip()), 4)


def log(entry: dict) -> None:
    with LEDGER.open("a", encoding="utf-8") as f:
        f.write(json.dumps({"at": datetime.now(timezone.utc).isoformat(timespec="seconds"), **entry}) + "\n")


def prompt_for(st: dict, room: str) -> str:
    return (f"Photorealistic interior visualisation of a {room.lower()} in an Indian home, made from the input 3D view. "
            f"Keep the camera, the walls, the windows, the doors and the furniture layout. Style: {st['prompt']}. "
            "Palette: " + ", ".join(f"{c['name']} ({c['hex']})" for c in st["palette"]) + ". "
            "Materials: " + ", ".join(st["materials"]) + f". Lighting: {st['lighting']['text']}. "
            "Real materials and furniture in this style, natural daylight, no people, no text, no watermark.")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--max-usd", type=float, default=0.60)
    ap.add_argument("--only", default="")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    index_path = OUT / "index.json"
    index = json.loads(index_path.read_text(encoding="utf-8"))
    todo = [(st, img) for st in DESIGN["styles"] for img in st["images"]
            if (not a.only or st["id"] == a.only) and index.get(img["id"], {}).get("source") != "flux"]
    before = spent()
    print(f"{len(todo)} pictures to make, about ${len(todo) * BFL_COST_USD:.2f}; spent so far ${before:.2f} of ${TOTAL_BUDGET:.2f}")
    if a.dry_run:
        return
    key = load_settings().bfl_key
    if not key:
        sys.exit("BFL_API_KEY is not set: nothing made, nothing spent.")
    p = BflProvider(key)
    made = cost = 0.0
    for st, img in todo:
        if cost + BFL_COST_USD > a.max_usd + 1e-9 or before + cost + BFL_COST_USD > TOTAL_BUDGET + 1e-9:
            print("budget reached: stopping")
            break
        src = OUT / f"{img['id']}.webp"
        buf = io.BytesIO()
        Image.open(src).convert("RGB").resize((1184, 888)).save(buf, "JPEG", quality=90)
        try:
            job = p.submit(prompt_for(st, img["room"]), buf.getvalue())
        except ProviderError as e:
            print(img["id"], "not started:", e.message)
            continue
        cost += job.cost_usd
        log({"what": "style", "id": img["id"], "job": job.ref.get("id"), "cost_usd": job.cost_usd})
        for _ in range(240):
            time.sleep(1.0)
            r = p.poll(job.ref)
            if r.state != "pending":
                break
        if r.state != "ready":
            print(img["id"], "failed:", r.message or r.state)
            continue
        im = Image.open(io.BytesIO(p.fetch(r.url))).convert("RGB").resize((960, 720), Image.LANCZOS)
        im.save(src, "WEBP", quality=78, method=6)
        index[img["id"]] = {"file": f"assets/styles/{img['id']}.webp", "source": "flux", "w": 960, "h": 720,
                            "kb": round(src.stat().st_size / 1024)}
        index_path.write_text(json.dumps(index, indent=1, sort_keys=True) + "\n", encoding="utf-8", newline="\n")
        made += 1
        print(f"{img['id']:32} done  ${job.cost_usd:.3f}")
    import make_design_js
    make_design_js.OUT.write_text(make_design_js.render(), encoding="utf-8", newline="\n")
    print(f"made {int(made)}, cost ${cost:.2f}; project total ${spent():.2f}")


if __name__ == "__main__":
    main()

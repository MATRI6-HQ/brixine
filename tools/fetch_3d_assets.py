"""Fetch the CC0 furniture models and surface textures used by the step-04 3D model, pack them small,
and write the credits.

    python tools/fetch_3d_assets.py

Everything comes from Poly Haven (https://polyhaven.com), whose assets are all CC0 (public domain).
Models are packed into single .glb files with their textures shrunk (phones load them), textures are
shrunk to 1024 px (colour) and 512 px (normal and roughness). Output:

    assets/3d/models/<id>.glb
    assets/3d/textures/<id>_{diff,nor,rough}.jpg
    assets/3d/LICENSES.md      (what, who, where from, licence)
    js/model3d/assets.js       (list the viewer loads from)

Run it again only to change the set; the outputs are committed, so the site never fetches from Poly Haven.
"""
from __future__ import annotations

import io
import json
import struct
import sys
import time
import urllib.request
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "assets" / "3d"
UA = {"User-Agent": "brixine-build/1.0"}

# key -> (poly haven id, max texture px). Keys are what js/model3d/furniture.js asks for.
MODELS = {
    "armchair": ("modern_arm_chair_01", 512),
    "lounge": ("mid_century_lounge_chair", 512),
    "coffee": ("modern_coffee_table_01", 512),
    "coffee_round": ("coffee_table_round_01", 512),
    "sideboard": ("modern_wooden_cabinet", 512),
    "nightstand": ("side_table_01", 512),
    "dining_chair": ("dining_chair_02", 512),
    "succulent": ("potted_plant_04", 512),
    "plant": ("potted_plant_02", 256),
    "pendant": ("modern_ceiling_lamp_01", 256),
    "fan": ("ceiling_fan", 256),
    "vase": ("ceramic_vase_01", 256),
    "shelf": ("wooden_display_shelves_01", 512),
    "drawers": ("drawer_cabinet", 512),
    "diya": ("brass_diya_lantern", 256),
}
# key -> poly haven id
TEXTURES = {
    "wood_floor": "laminate_floor_02",
    "marble": "marble_01",
    "granite": "granite_tile",
    "wall_tiles": "long_white_tiles",
    "terracotta": "patio_tiles",
    "plaster": "plastered_wall_04",
    "linen": "rough_linen",
    "wool": "poly_wool_herringbone",
    "oak": "oak_veneer_01",
    "walnut": "natural_walnut_veneer",
}


def get(url: str) -> bytes:
    for i in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
                return r.read()
        except Exception:
            if i == 3:
                raise
            time.sleep(2 * (i + 1))
    raise RuntimeError(url)


def api(path: str):
    return json.loads(get("https://api.polyhaven.com/" + path))


def shrink(data: bytes, px: int, gray: bool = False) -> tuple[bytes, str]:
    im = Image.open(io.BytesIO(data))
    alpha = im.mode in ("RGBA", "LA") and im.getchannel("A").getextrema()[0] < 250
    im.thumbnail((px, px), Image.LANCZOS)
    out = io.BytesIO()
    if alpha:
        im.convert("RGBA").save(out, "PNG", optimize=True)
        return out.getvalue(), "image/png"
    im.convert("L" if gray else "RGB").save(out, "JPEG", quality=82, optimize=True, progressive=True)
    return out.getvalue(), "image/jpeg"


def pack_glb(files: dict, px: int) -> bytes:
    """Poly Haven glTF (json + bin + image files) -> one .glb with shrunk embedded images."""
    gltf_entry = files["gltf"]
    gltf = json.loads(get(gltf_entry["url"]))
    inc = {k: v["url"] for k, v in gltf_entry.get("include", {}).items()}
    assert len(gltf["buffers"]) == 1, "expected one buffer"
    bin_data = bytearray(get(inc[gltf["buffers"][0]["uri"]]))
    gltf.setdefault("bufferViews", [])
    normal_imgs = {m.get("normalTexture", {}).get("index") for m in gltf.get("materials", [])}
    rough_imgs = {m.get("pbrMetallicRoughness", {}).get("metallicRoughnessTexture", {}).get("index") for m in gltf.get("materials", [])}
    tex_to_img = {i: t["source"] for i, t in enumerate(gltf.get("textures", []))}
    for i, img in enumerate(gltf.get("images", [])):
        raw = get(inc[img["uri"]])
        small = px if i not in {tex_to_img.get(t) for t in normal_imgs | rough_imgs} else max(128, px // 2)
        data, mime = shrink(raw, small)
        while len(bin_data) % 4:
            bin_data.append(0)
        gltf["bufferViews"].append({"buffer": 0, "byteOffset": len(bin_data), "byteLength": len(data)})
        bin_data += data
        img.pop("uri")
        img["bufferView"] = len(gltf["bufferViews"]) - 1
        img["mimeType"] = mime
    while len(bin_data) % 4:
        bin_data.append(0)
    gltf["buffers"] = [{"byteLength": len(bin_data)}]
    js = json.dumps(gltf, separators=(",", ":")).encode()
    js += b" " * ((4 - len(js) % 4) % 4)
    total = 12 + 8 + len(js) + 8 + len(bin_data)
    return (struct.pack("<III", 0x46546C67, 2, total) + struct.pack("<II", len(js), 0x4E4F534A) + js
            + struct.pack("<II", len(bin_data), 0x004E4942) + bytes(bin_data))


def authors(info: dict) -> str:
    return ", ".join(sorted(info.get("authors", {}))) or "Poly Haven"


def main() -> None:
    (OUT / "models").mkdir(parents=True, exist_ok=True)
    (OUT / "textures").mkdir(parents=True, exist_ok=True)
    credits, manifest = [], {"models": {}, "textures": {}}
    for key, (pid, px) in MODELS.items():
        info, files = api(f"info/{pid}"), api(f"files/{pid}")
        glb = pack_glb(files["gltf"]["1k"], px)
        (OUT / "models" / f"{pid}.glb").write_bytes(glb)
        manifest["models"][key] = {"file": f"assets/3d/models/{pid}.glb", "kb": round(len(glb) / 1024)}
        credits.append((info.get("name", pid), "model", pid, authors(info)))
        print(f"model {key:13s} {pid:28s} {len(glb) / 1024:7.0f} KB", flush=True)
    for key, pid in TEXTURES.items():
        info, files = api(f"info/{pid}"), api(f"files/{pid}")
        maps = {"diff": ("Diffuse", 1024, False), "nor": ("nor_gl", 512, False), "rough": ("Rough", 512, True)}
        kb = 0
        for short, (name, px, gray) in maps.items():
            src = files.get(name) or (files.get("arm") if short == "rough" else None)
            if not src:
                continue
            data, _ = shrink(get(src["1k"]["jpg"]["url"]), px, gray)
            (OUT / "textures" / f"{pid}_{short}.jpg").write_bytes(data)
            kb += len(data)
        manifest["textures"][key] = {"base": f"assets/3d/textures/{pid}", "size_m": round(info.get("dimensions", [2000])[0] / 1000, 2) or 2}
        credits.append((info.get("name", pid), "texture", pid, authors(info)))
        print(f"texture {key:11s} {pid:28s} {kb / 1024:7.0f} KB", flush=True)

    lines = ["# 3D assets: sources and licences", "",
             "All furniture models and surface textures used by the 3D model (step 04) come from Poly Haven",
             "and are licensed **CC0 1.0 (public domain)**: https://polyhaven.com/license . No attribution is",
             "required; we credit the authors anyway. Fetched and packed by `tools/fetch_3d_assets.py`",
             "(textures shrunk, models packed into single .glb files). Furniture the set lacks (beds, sofas,",
             "wardrobes, kitchens, bathroom fittings) is made in code in `js/model3d/furniture.js`.", "",
             "| Asset | Kind | Source | Authors |", "|---|---|---|---|"]
    lines += [f"| {n} | {k} | https://polyhaven.com/a/{p} | {a} |" for n, k, p, a in credits]
    (OUT / "LICENSES.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    js = ("// Generated by tools/fetch_3d_assets.py: CC0 models and textures from Poly Haven (see assets/3d/LICENSES.md).\n"
          "(function (root) { root.BrixineAssets = " + json.dumps(manifest, indent=1) + "; })(typeof self !== 'undefined' ? self : globalThis);\n")
    (ROOT / "js" / "model3d" / "assets.js").write_text(js, encoding="utf-8")
    print("total", round(sum(f.stat().st_size for f in OUT.rglob("*") if f.is_file()) / 1024), "KB")


if __name__ == "__main__":
    sys.exit(main())

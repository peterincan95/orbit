"""Stage 1 of `npm run textures`: combine the source images in Data/GlobeTextures
into raw RGBA tiles for scripts/encode_textures.mjs to compress.

  day     rgb = land and sea colour          a = water mask (rivers and lakes too)
  relief  r = east-west slope, g = north-south slope (from GEBCO)
  sky     rgb = city lights                  a = clouds
  sea     r = ocean depth (from GEBCO)       g = water mask

Every set gets one whole-globe "base" image. sky also gets "detail" tiles of
2048 px, each with a 16 px gutter so neighbours filter without a seam; they
become the layers of one array texture. Finer colour, relief and ocean depth
stream in as tiles (scripts/prep_tiles.py).
"""
import json
import shutil
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gebco  # noqa: E402

Image.MAX_IMAGE_PIXELS = None
ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "Data" / "GlobeTextures"
OUT = ROOT / ".cache" / "textures"

BASE = (4096, 2048)
TILE, GUTTER = 2048, 16
CONTENT = TILE - 2 * GUTTER
GRIDS = {"sky": (4, 2)}   # tiles across, down

START = time.time()
STEPS = 8
step_no = 0


def step(text):
    global step_no
    step_no += 1
    print(f"[prep {step_no}/{STEPS}] {text} ({time.time() - START:.0f} s)", flush=True)


def load(name, size, mode="L"):
    """A source image as uint8, resized."""
    image = Image.open(SRC / name)
    image.draft(mode, size) if image.format == "JPEG" and size[0] * 2 <= image.width else None
    image = image.convert(mode)
    return np.asarray(image.resize(size, Image.LANCZOS) if image.size != size else image)


def pack(rgb, alpha=None):
    h, w = rgb.shape[:2]
    out = np.full((h, w, 4), 255, np.uint8)
    out[..., :3] = rgb if rgb.ndim == 3 else rgb[..., None]
    if alpha is not None:
        out[..., 3] = alpha
    return out


def save(name, image):
    image.tofile(OUT / f"{name}.rgba")
    manifest.append({"name": name, "width": image.shape[1], "height": image.shape[0],
                     "set": name.split("_")[0].split("-")[0]})


def save_tiles(name, image):
    cols, rows = GRIDS[name]
    padded = np.concatenate([image[:, -GUTTER:], image, image[:, :GUTTER]], axis=1)
    padded = np.concatenate([padded[:1].repeat(GUTTER, 0), padded, padded[-1:].repeat(GUTTER, 0)], axis=0)
    for row in range(rows):
        for col in range(cols):
            y, x = row * CONTENT, col * CONTENT
            save(f"{name}_{row * cols + col:02d}", np.ascontiguousarray(padded[y:y + TILE, x:x + TILE]))


def detail_size(name):
    cols, rows = GRIDS[name]
    return cols * CONTENT, rows * CONTENT


shutil.rmtree(OUT, ignore_errors=True)
OUT.mkdir(parents=True)
manifest = []

day_file = next(SRC.glob("world.*21600x10800*"), None) or next(SRC.glob("world.*"), None)
if day_file is None:
    sys.exit("No world.* colour map in Data/GlobeTextures")

step(f"Colour and water, base ({day_file.name})")
save("day-base", pack(load(day_file.name, BASE, "RGB"), load("water_16k.png", BASE)))

step("Relief, base (GEBCO)")
gebco.calibrate()
heights = gebco.gebco()
dx, dy = gebco.slopes(gebco.sample_large(heights, BASE, (-1, -1, BASE[0] + 2, BASE[1] + 2)), BASE[1], 0)
save("relief-base", pack(np.stack([dx, dy, np.full_like(dx, 128)], -1)))

step("City lights and clouds, 8k")
size = detail_size("sky")
save_tiles("sky", pack(load("cities_8k.png", size), load("8k_earth_clouds.jpg", size)))
step("City lights and clouds, base")
save("sky-base", pack(load("cities_8k.png", BASE), load("8k_earth_clouds.jpg", BASE)))

step("Ocean depth and water, base (GEBCO)")
depth = gebco.depth_value(gebco.sample_large(heights, BASE, (0, 0, *BASE)))
save("sea-base", pack(np.stack([depth, load("water_16k.png", BASE), np.zeros_like(depth)], -1)))

step("Low-resolution preview")
preview = Image.fromarray(load(day_file.name, (1024, 512), "RGB"))
(ROOT / "public" / "textures").mkdir(parents=True, exist_ok=True)
preview.save(ROOT / "public" / "textures" / "preview.webp", quality=80)

step("Country borders")
Image.open(SRC / "boundaries_8k.png").convert("L").save(
    ROOT / "public" / "textures" / "borders.webp", lossless=True, method=6)

step("Writing the list of images")
(OUT / "manifest.json").write_text(json.dumps(manifest, indent=1))

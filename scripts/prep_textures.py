"""Stage 1 of `npm run textures`: combine the source images in Data/GlobeTextures
into raw RGBA tiles for scripts/encode_textures.mjs to compress.

  day     rgb = land and sea colour          a = water mask (rivers and lakes too)
  relief  rgb = east-west slope              a = north-south slope
  sky     rgb = city lights                  a = clouds
  sea     rgb = ocean depth (base only)

Every set gets one whole-globe "base" image. day, relief and sky also get
"detail" tiles of 2048 px, each with a 16 px gutter so neighbours filter
without a seam. The tiles become the layers of one array texture.
"""
import json
import shutil
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None
ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "Data" / "GlobeTextures"
OUT = ROOT / ".cache" / "textures"

BASE = (4096, 2048)
TILE, GUTTER = 2048, 16
CONTENT = TILE - 2 * GUTTER
GRIDS = {"day": (8, 4), "relief": (4, 2), "sky": (4, 2)}   # tiles across, down
SLOPE_RANGE = 26.0   # height steps per pixel (at 8k) that map to full scale

START = time.time()
STEPS = 10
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


def slopes(size):
    """Slopes as two images, 128 = flat. Longitude shrinks with latitude."""
    w, h = size
    height = load("8081_earthbump10k.jpg", size).astype(np.float32)
    # A light blur hides the source's 8-bit height steps
    for axis in (0, 1):
        height = 0.25 * np.roll(height, 1, axis) + 0.5 * height + 0.25 * np.roll(height, -1, axis)
    lat = (0.5 - (np.arange(h) + 0.5) / h) * np.pi
    scale = w / 8064
    dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * 0.5 * scale
    dx /= np.maximum(np.cos(lat), 0.08)[:, None]
    dy = np.zeros_like(height)
    dy[1:-1] = (height[:-2] - height[2:]) * 0.5 * scale   # up = north
    # Square-root companding keeps gentle slopes above the compression noise
    def encode(s):
        s = np.clip(s / SLOPE_RANGE, -1, 1)
        return np.round(128 + 127 * np.sign(s) * np.sqrt(np.abs(s))).astype(np.uint8)
    return encode(dx), encode(dy)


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

step(f"Colour and water, 16k ({day_file.name})")
size = detail_size("day")
save_tiles("day", pack(load(day_file.name, size, "RGB"), load("water_16k.png", size)))
step("Colour and water, base")
save("day-base", pack(load(day_file.name, BASE, "RGB"), load("water_16k.png", BASE)))

step("Relief, 8k")
dx, dy = slopes(detail_size("relief"))
print(f"        slopes at full scale: {np.mean((dx < 2) | (dx > 254)) * 100:.2f}% of pixels", flush=True)
save_tiles("relief", pack(dx, dy))
step("Relief, base")
save("relief-base", pack(*slopes(BASE)))

step("City lights and clouds, 8k")
size = detail_size("sky")
save_tiles("sky", pack(load("cities_8k.png", size), load("8k_earth_clouds.jpg", size)))
step("City lights and clouds, base")
save("sky-base", pack(load("cities_8k.png", BASE), load("8k_earth_clouds.jpg", BASE)))

step("Ocean depth, base")
save("sea-base", pack(load("Bathymetry.png", BASE)))

step("Low-resolution preview")
preview = Image.fromarray(load(day_file.name, (1024, 512), "RGB"))
(ROOT / "public" / "textures").mkdir(parents=True, exist_ok=True)
preview.save(ROOT / "public" / "textures" / "preview.webp", quality=80)

step("Country borders")
Image.open(SRC / "boundaries_8k.png").convert("L").save(
    ROOT / "public" / "textures" / "borders.webp", lossless=True, method=6)

step("Writing the list of images")
(OUT / "manifest.json").write_text(json.dumps(manifest, indent=1))

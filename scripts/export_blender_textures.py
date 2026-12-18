"""Exports the globe's maps as ordinary equirectangular images for Blender,
with the same processing as scripts/prep_textures.py, into blender/textures/.

  python -P -u scripts/export_blender_textures.py

Also writes the colour of sunlight after crossing the air, by sun height
(sunlight_ramp.png), computed with the app's atmosphere settings.
"""
import json
import time
from pathlib import Path

import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None
ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "Data" / "GlobeTextures"
OUT = ROOT / "blender" / "textures"
OUT.mkdir(parents=True, exist_ok=True)
START, STEPS, step_no = time.time(), 10, 0
SLOPE_RANGE = 26.0


def step(text):
    global step_no
    step_no += 1
    elapsed = time.time() - START
    eta = f", about {elapsed / (step_no - 1) * (STEPS - step_no + 1):.0f} s left" if step_no > 1 else ""
    print(f"[export {step_no}/{STEPS}] {text} ({elapsed:.0f} s{eta})", flush=True)


def load(name, size, mode="L"):
    image = Image.open(SRC / name).convert(mode)
    return image.resize(size, Image.LANCZOS) if image.size != size else image


day_file = next(SRC.glob("world.*21600x10800*"), None) or next(SRC.glob("world.*"))

step(f"Colour, 16k ({day_file.name})")
load(day_file.name, (16384, 8192), "RGB").save(OUT / "earth_color_16k.jpg", quality=95, subsampling=0)

step("Water mask, 16k")
load("water_16k.png", (16384, 8192)).save(OUT / "water_mask_16k.png", optimize=True)

step("Height and normal map, 8k")
w, h = 8192, 4096
height = np.asarray(load("8081_earthbump10k.jpg", (w, h))).astype(np.float32)
for axis in (0, 1):   # the app's light blur, hiding the source's 8-bit steps
    height = 0.25 * np.roll(height, 1, axis) + 0.5 * height + 0.25 * np.roll(height, -1, axis)
Image.fromarray(np.round(height / 255 * 65535).astype(np.uint16)).save(OUT / "height_8k.png")
lat = (0.5 - (np.arange(h) + 0.5) / h) * np.pi
scale = w / 8064
dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * 0.5 * scale / np.maximum(np.cos(lat), 0.08)[:, None]
dy = np.zeros_like(height)
dy[1:-1] = (height[:-2] - height[2:]) * 0.5 * scale   # up = north
# The app's tilt at relief 1: the normal leans by the slope, clipped at full scale
tx, ty = np.clip(dx / SLOPE_RANGE, -1, 1), np.clip(dy / SLOPE_RANGE, -1, 1)
normal = np.stack([-tx, -ty, np.ones_like(tx)], axis=-1)
normal /= np.linalg.norm(normal, axis=-1, keepdims=True)
Image.fromarray(np.round((normal * 0.5 + 0.5) * 255).astype(np.uint8)).save(OUT / "normal_8k.png", optimize=True)
del height, dx, dy, tx, ty, normal

step("City lights, 8k")
load("cities_8k.png", (8192, 4096)).save(OUT / "city_lights_8k.png", optimize=True)

step("City glow, 8k (the lights blurred, as the app's glow)")
from PIL import ImageFilter
load("cities_8k.png", (8192, 4096)).filter(ImageFilter.GaussianBlur(14)).save(OUT / "city_glow_8k.png", optimize=True)

step("Clouds, 8k")
load("8k_earth_clouds.jpg", (8192, 4096)).save(OUT / "clouds_8k.png", optimize=True)

step("Ocean depth, 8k (white = deep)")
depth = 255 - np.asarray(load("Bathymetry.png", (8192, 4096)))
Image.fromarray(depth).save(OUT / "ocean_depth_8k.png", optimize=True)

step("Country borders, 8k")
load("boundaries_8k.png", (8192, 4096)).save(OUT / "borders_8k.png", optimize=True)

step("Sunlight colour by sun height")
# The app's air (src/globe/atmosphere.ts at the current config), in km
cfg = {"thickness": 2.74, "density": 1.0, "haze": 1.0, "ozone": 1.0}
k = cfg["thickness"]
R, TOP = 6371.0, 6371.0 + 100 * k
rayleigh = np.array([0.005802, 0.013558, 0.0331]) * cfg["density"] / k
mie_ext = (0.003996 + 0.00044) * cfg["haze"] * cfg["density"] / k
ozone = np.array([0.00065, 0.001881, 0.000085]) * cfg["ozone"] * cfg["density"] / k
H_R, H_M, O_C, O_W = 8 * k, 1.2 * k, 25 * k, 15 * k


def transmittance(mu, r=R, n=400):
    b = r * mu
    d = -b + np.sqrt(max(b * b - r * r + TOP * TOP, 0.0))
    t = (np.arange(n) + 0.5) / n * d
    hgt = np.maximum(np.sqrt(t * t + 2 * r * mu * t + r * r) - R, 0)
    ext = (rayleigh[None] * np.exp(-hgt / H_R)[:, None] + mie_ext * np.exp(-hgt / H_M)[:, None]
           + ozone[None] * np.maximum(0, 1 - np.abs(hgt - O_C) / O_W)[:, None])
    return np.exp(-ext.sum(0) * d / n)


mus = np.linspace(-0.1, 1.0, 256)
horizon = -np.sqrt(1 - (R / (R + 0.001)) ** 2)
ramp = np.array([transmittance(max(m, 0.0)) * np.clip((m + 0.03) / 0.06, 0, 1) for m in mus])
srgb = np.where(ramp <= 0.0031308, ramp * 12.92, 1.055 * np.power(np.clip(ramp, 0, 1), 1 / 2.4) - 0.055)
Image.fromarray(np.round(srgb[None].repeat(16, 0) * 255).astype(np.uint8)).save(OUT / "sunlight_ramp.png")
stops = {f"{m:+.2f}": [round(float(c), 4) for c in transmittance(max(m, 0.0))]
         for m in (0.0, 0.02, 0.05, 0.1, 0.2, 0.4, 0.7, 1.0)}

step("Notes")
(OUT / "sunlight_stops.json").write_text(json.dumps({
    "about": "Linear RGB share of sunlight reaching the ground, by sine of the sun's height (mu). "
             "sunlight_ramp.png spans mu -0.1 to 1 left to right, in sRGB.",
    "stops": stops}, indent=1))
for f in sorted(OUT.iterdir()):
    print(f"        {f.name}: {f.stat().st_size / 1e6:.1f} MB", flush=True)
print(f"[export] done in {time.time() - START:.0f} s", flush=True)

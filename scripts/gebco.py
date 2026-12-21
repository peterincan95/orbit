"""Shared by prep_textures.py and prep_tiles.py: GEBCO 2026 heights, resampling to
any size of whole-globe grid, slopes, ocean depth, and the calibration that keeps
GEBCO-made maps looking like the ones they replace.

GEBCO comes as eight 21600 x 21600 GeoTIFFs of 16-bit metres (15 arc seconds).
They're uncompressed, so the first run copies them into one 86400 x 43200 file
in .cache that every worker can memory-map.
"""
import json
import os
import time
from pathlib import Path

import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None
ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "Data" / "GlobeTextures"
CACHE = ROOT / ".cache"
# Raw downloads shared across projects: ClaudeProjects/shared-data, or $SHARED_DATA
SHARED_DATA = Path(os.environ.get("SHARED_DATA") or ROOT.parent / "shared-data")
GEBCO_DIR = SHARED_DATA / "gebco" / "2026" / "gebco_2026_geotiff"
GEBCO_FILE = CACHE / "gebco_2026.i16"
CALIBRATION = CACHE / "gebco_calibration.json"
W, H = 86400, 43200
QUARTER = 21600

# Slopes are stored as in the earlier relief: height steps per 8k pixel at the
# equator, square-root companded, 128 = flat
SLOPE_RANGE = 26.0
EQUATOR_8K_PIXEL_M = 2 * np.pi * 6371000 / 8064
EARTH_R = 6371000.0
FLAT_BELOW = -50.0   # metres: deeper than this the relief is left flat (the sea isn't shaded)


def log(text):
    print(text, flush=True)


def build_gebco():
    """Copies the eight tiles into one memory-mappable file (once)."""
    if GEBCO_FILE.exists() and GEBCO_FILE.stat().st_size == W * H * 2:
        return
    CACHE.mkdir(exist_ok=True)
    out = np.memmap(GEBCO_FILE.with_suffix(".part"), np.int16, "w+", shape=(H, W))
    files = sorted(GEBCO_DIR.glob("gebco_2026_n*_geotiff.tif"))
    if len(files) != 8:
        raise SystemExit(f"Expected 8 GEBCO GeoTIFFs in {GEBCO_DIR}, found {len(files)}")
    started = time.time()
    for i, path in enumerate(files):
        image = Image.open(path)
        offset = image.tile[0][2]
        north = float(path.name.split("_n")[1].split("_")[0])
        west = float(path.name.split("_w")[1].split("_")[0])
        row = 0 if north > 0 else QUARTER
        col = int(round((west + 180) / 90)) * QUARTER
        quarter = np.memmap(path, "<i2", "r", offset=offset, shape=(QUARTER, QUARTER))
        out[row:row + QUARTER, col:col + QUARTER] = quarter
        elapsed = time.time() - started
        log(f"[gebco] copied {i + 1}/8 ({path.name}), {elapsed:.0f} s, about {elapsed / (i + 1) * (7 - i):.0f} s left")
    out.flush()
    del out
    GEBCO_FILE.with_suffix(".part").replace(GEBCO_FILE)


def gebco():
    build_gebco()
    return np.memmap(GEBCO_FILE, np.int16, "r", shape=(H, W))


def sample(source, size, window, filter=None):
    """Part of a whole-globe grid of size (width, height), resampled from a whole-globe
    source array: window = (x, y, w, h) in the grid's pixels. x wraps round the globe;
    y beyond the poles repeats the edge rows. Returns float32 (h, w) or (h, w, c)."""
    sh, sw = source.shape[:2]
    gw, gh = size
    x, y, w, h = window
    sx, sy = sw / gw, sh / gh
    shrink = max(sx, sy)
    if filter is None:
        filter = Image.BOX if shrink > 1.01 else Image.BICUBIC
    reach = 3 * max(shrink, 1)
    x0, x1 = int(np.floor(x * sx - reach)) - 1, int(np.ceil((x + w) * sx + reach)) + 1
    y0, y1 = int(np.floor(y * sy - reach)) - 1, int(np.ceil((y + h) * sy + reach)) + 1
    rows = np.arange(y0, y1)
    if y0 >= 0 and y1 <= sh:
        crop = source[y0:y1]
    else:
        crop = source[np.clip(rows, 0, sh - 1)]
    if x0 >= 0 and x1 <= sw:
        crop = crop[:, x0:x1]
    else:
        crop = crop[:, np.arange(x0, x1) % sw]
    box = (x * sx - x0, y * sy - y0, (x + w) * sx - x0, (y + h) * sy - y0)
    crop = np.asarray(crop, np.float32)
    channels = [crop] if crop.ndim == 2 else [crop[..., c] for c in range(crop.shape[2])]
    out = [np.asarray(Image.fromarray(np.ascontiguousarray(c)).resize((w, h), filter, box=box), np.float32)
           for c in channels]
    return out[0] if crop.ndim == 2 else np.stack(out, -1)


def sample_large(source, size, window, filter=None, band=128):
    """sample() for big windows, a band of rows at a time, so memory stays modest."""
    x, y, w, h = window
    parts = []
    for i in range(0, h, band):
        parts.append(sample(source, size, (x, y + i, w, min(band, h - i)), filter))
        if len(parts) % 8 == 0:
            log(f"        {min(h, i + band)}/{h} rows")
    return np.concatenate(parts, 0)


def slopes(height, grid_height, top):
    """Slopes from heights in metres on a whole-globe grid with grid_height rows, the
    first row of `height` being row `top` - 1 (one row and column of margin all round).
    Returns two uint8 images two pixels smaller each way, encoded as the relief map."""
    rows = top - 1 + np.arange(height.shape[0])
    lat = (0.5 - (np.clip(rows, 0, grid_height - 1) + 0.5) / grid_height) * np.pi
    step = np.pi * EARTH_R / grid_height   # metres between rows, and between columns at the equator
    across = np.maximum(np.cos(lat), 0.02)[1:-1, None] * step
    dx = (height[1:-1, 2:] - height[1:-1, :-2]) / (2 * across)
    dy = (height[:-2, 1:-1] - height[2:, 1:-1]) / (2 * step)   # up = north
    flat = height[1:-1, 1:-1] < FLAT_BELOW
    return encode_slope(dx, flat), encode_slope(dy, flat)


def encode_slope(true_slope, flat):
    k = calibration()["relief"]
    s = np.where(flat, 0.0, true_slope * EQUATOR_8K_PIXEL_M * k)
    s = np.clip(s / SLOPE_RANGE, -1, 1)
    return np.round(128 + 127 * np.sign(s) * np.sqrt(np.abs(s))).astype(np.uint8)


def depth_value(height):
    """Ocean depth as the earlier Bathymetry.png stored it (via its matched curve)."""
    c = calibration()["sea"]
    return np.round(np.interp(-height, c["depth"], c["value"])).astype(np.uint8)


_calibration = None


def calibration():
    global _calibration
    if _calibration is None:
        _calibration = json.loads(CALIBRATION.read_text())
    return _calibration


def calibrate():
    """Matches GEBCO to the maps it replaces, so the look stays the same:
    relief by the spread of slopes on land at 8k, ocean depth by matching the
    old map's values to GEBCO's depths, rank for rank."""
    if CALIBRATION.exists():
        return
    log("[calibrate] measuring the earlier relief and ocean depth against GEBCO")
    heights = gebco()
    size = (8064, 4032)
    height = sample_large(heights, size, (-1, -1, size[0] + 2, size[1] + 2))
    lat = (0.5 - (np.arange(size[1]) + 0.5) / size[1]) * np.pi
    step = np.pi * EARTH_R / size[1]
    across = np.maximum(np.cos(lat), 0.02)[:, None] * step
    true_dx = (height[1:-1, 2:] - height[1:-1, :-2]) / (2 * across)

    # The earlier relief: the bump map's slopes in height steps per 8k pixel
    bump = np.asarray(Image.open(SRC / "8081_earthbump10k.jpg").convert("L").resize(size, Image.LANCZOS), np.float32)
    for axis in (0, 1):
        bump = 0.25 * np.roll(bump, 1, axis) + 0.5 * bump + 0.25 * np.roll(bump, -1, axis)
    old_dx = (np.roll(bump, -1, 1) - np.roll(bump, 1, 1)) * 0.5 / np.maximum(np.cos(lat), 0.08)[:, None]
    land = (height[1:-1, 1:-1] > 0) & (np.abs(lat)[:, None] < np.radians(70))
    old = np.percentile(np.abs(old_dx[land]), 90)
    new = np.percentile(np.abs(true_dx[land] * EQUATOR_8K_PIXEL_M), 90)
    k = float(old / new)
    log(f"[calibrate] relief: 90th percentile slope {old:.2f} (old) vs {new:.4f} (GEBCO), scale {k:.4f}")

    size = (4096, 2048)
    height = sample_large(heights, size, (0, 0, *size))
    bath = np.asarray(Image.open(SRC / "Bathymetry.png").convert("L").resize(size, Image.LANCZOS), np.float32)
    sea = height < 0
    depth = -height[sea]
    values = bath[sea]
    flip = np.corrcoef(depth, values)[0, 1] < 0
    q = np.linspace(0, 1, 101)
    depths = np.quantile(depth, q)
    matched = np.quantile(values, 1 - q if flip else q)
    land_value = float(np.median(bath[~sea]))
    # Land and lake surfaces (height >= 0) take the old map's land value
    table = {"depth": [-1e6, -1e-3] + [float(d) for d in depths],
             "value": [land_value, land_value] + [float(v) for v in matched]}
    # Depth must rise for interp
    for i in range(1, len(table["depth"])):
        table["depth"][i] = max(table["depth"][i], table["depth"][i - 1] + 1e-3)
    log(f"[calibrate] ocean depth: {'deeper is lower' if flip else 'deeper is higher'}, land value {land_value:.0f}")
    CALIBRATION.write_text(json.dumps({"relief": k, "sea": table}, indent=1))

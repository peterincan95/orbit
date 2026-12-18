"""Satellite clouds and storm cores for a day of weather: 9 Oct 2024 18:00 to
10 Oct 2024 17:00 UTC, as Hurricane Milton came ashore in Florida and a day
before the severe (G4) geomagnetic storm.

Source: NOAA's Global Mosaic of Geostationary Satellite Imagery (GMGSI), the
longwave infrared channel: GOES-East and West, Meteosat and Himawari blended
into one hourly worldwide picture, about 8 km a pixel, 72.7 deg S to 72.7 deg N
on a Mercator grid. Free on AWS (noaa-gmgsi-pds), no account needed.

Writes public/data/storms/:
  frames/HH.webp  one greyscale frame an hour, 4096 x 2048, whole globe
                  (latitude-longitude). The value is GMGSI's infrared count:
                  colder cloud tops are higher; 0 = no data (near the poles).
  meta.json       times, the covered latitudes, and per frame the storm cores
                  (the coldest cloud tops, where lightning is) as
                  [lon, lat, weight] on a 0.5 deg grid.

Run:  python -u scripts/prep_storms.py   (downloads about 175 MB into .cache)
"""
import json
import shutil
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

import netCDF4
import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / ".cache" / "gmgsi"
OUT = ROOT / "public" / "data" / "storms"
START = datetime(2024, 10, 9, 18, tzinfo=timezone.utc)
HOURS = 24
WIDTH, HEIGHT = 4096, 2048
URL = "https://noaa-gmgsi-pds.s3.amazonaws.com/GMGSI_LW/{t:%Y/%m/%d/%H}/GLOBCOMPLIR_nc.{t:%Y%m%d%H}"

CELL = 0.5          # degrees, storm core grid (rounded to whole pixels)
CORE_COUNT = 212    # infrared count of a storm top: about 206 K and colder
QUALITY = 92


def log(text):
    print(text, flush=True)


def kelvin(count):
    """McIDAS infrared count to brightness temperature."""
    count = np.asarray(count, np.float32)
    return np.where(count > 176, 418 - count, (660 - count) / 2)


def download(times):
    CACHE.mkdir(parents=True, exist_ok=True)
    todo = [t for t in times if not (CACHE / f"LIR_{t:%Y%m%d%H}.nc").exists()]
    began, done = time.time(), 0

    def fetch(t):
        path = CACHE / f"LIR_{t:%Y%m%d%H}.nc"
        part = path.with_suffix(".part")
        with urllib.request.urlopen(URL.format(t=t), timeout=120) as response, open(part, "wb") as out:
            shutil.copyfileobj(response, out)
        part.replace(path)
        return t

    with ThreadPoolExecutor(4) as pool:
        for t in pool.map(fetch, todo):
            done += 1
            spent = time.time() - began
            log(f"[download] {done}/{len(todo)} {t:%d %b %H}:00, {spent:.0f} s, about {spent / done * (len(todo) - done):.0f} s left")
    if not todo:
        log(f"[download] all {len(times)} hours already in .cache")


GAP_HIGH, GAP_LOW = 254, 5   # counts that are missing data, not cloud: 255 is about 163 K


def read(path):
    """One hour's infrared counts (uint8) and its grid."""
    with netCDF4.Dataset(path) as d:
        data = np.clip(np.ma.filled(d["data"][0], 255), 0, 255).astype(np.uint8)
        grid = (np.asarray(d["lat"][:, 0], np.float64), float(d["lon"][0, 0]), float(d["lon"][0, 1]))
    return data, grid


def fill_gaps(hours):
    """Missing patches (a satellite's gap, filled with 255 or 0) take the nearest good
    hours before and after, blended by how far each is in time, and feathered into the
    real data round them so the patch's edge doesn't show as a line."""
    def widen(mask, size):
        return np.asarray(Image.fromarray(mask.astype(np.uint8) * 255).filter(ImageFilter.MaxFilter(size))) > 0

    gaps = [widen((h >= GAP_HIGH) | (h <= GAP_LOW), 5) for h in hours]
    filled = []
    for i, (hour, gap) in enumerate(zip(hours, gaps)):
        out = hour.astype(np.float32)
        if gap.any():
            # 1 inside the gap, easing to 0 about 40 pixels outside it
            soft = np.asarray(Image.fromarray(widen(gap, 41).astype(np.uint8) * 255).filter(ImageFilter.GaussianBlur(14)), np.float32) / 255
            soft[gap] = 1
            todo = soft > 0
            before = np.full(hour.shape, np.nan, np.float32)
            after = np.full(hour.shape, np.nan, np.float32)
            dist_before = np.zeros(hour.shape, np.float32)
            dist_after = np.zeros(hour.shape, np.float32)
            for step in range(1, len(hours)):
                for j, value, dist in ((i - step, before, dist_before), (i + step, after, dist_after)):
                    if 0 <= j < len(hours):
                        take = np.isnan(value) & todo & ~gaps[j]
                        value[take] = hours[j][take]
                        dist[take] = step
            has_b, has_a = ~np.isnan(before), ~np.isnan(after)
            w = np.divide(dist_before, dist_before + dist_after, out=np.zeros_like(dist_before), where=has_b & has_a)
            fill = np.where(has_b & has_a, np.nan_to_num(before) * (1 - w) + np.nan_to_num(after) * w,
                            np.where(has_b, before, np.where(has_a, after, 120)))   # never seen: clear
            out[todo] = out[todo] * (1 - soft[todo]) + fill[todo] * soft[todo]
        log(f"[gaps] {i + 1}/{len(hours)}: {int(gap.sum())} missing pixels filled")
        filled.append(out)
    return filled


def reproject(data, grid):
    """GMGSI's Mercator grid to whole-globe latitude-longitude, bilinear."""
    lats, lon0, lon1 = grid
    rows, cols = data.shape
    step = lon1 - lon0 if lon1 > lon0 else lon1 - lon0 + 360
    # Output pixel centres
    lat = 90 - (np.arange(HEIGHT) + 0.5) * 180 / HEIGHT
    lon = -180 + (np.arange(WIDTH) + 0.5) * 360 / WIDTH
    covered = (lat <= lats[0]) & (lat >= lats[-1])
    src_row = np.interp(-lat, -lats, np.arange(rows))          # lats run north to south
    src_col = ((lon - lon0) / step) % cols
    r0 = np.clip(np.floor(src_row).astype(int), 0, rows - 2)
    fr = (src_row - r0)[:, None].astype(np.float32)
    c0 = np.floor(src_col).astype(int)
    fc = (src_col - c0)[None, :].astype(np.float32)
    c1 = (c0 + 1) % cols
    top = data[r0][:, c0] * (1 - fc) + data[r0][:, c1] * fc
    bottom = data[r0 + 1][:, c0] * (1 - fc) + data[r0 + 1][:, c1] * fc
    out = top * (1 - fr) + bottom * fr
    out[~covered] = 0
    return np.clip(np.round(out), 0, 255).astype(np.uint8), float(lats[0]), float(lats[-1])


def storm_cores(frame):
    """The share of each 0.5 deg cell that's a storm top, weighted by how cold."""
    per = int(round(CELL * WIDTH / 360))
    h, w = HEIGHT // per, WIDTH // per
    cells = frame[: h * per, : w * per].reshape(h, per, w, per).astype(np.float32)
    cold = np.clip((cells - CORE_COUNT) / (250 - CORE_COUNT), 0, 1)
    share = (cells >= CORE_COUNT).mean((1, 3))
    weight = share * (0.4 + 0.6 * cold.max((1, 3)))
    rows, cols = np.nonzero(weight > 0.04)
    cores = []
    # A cell is `per` pixels: its size in degrees is that, not exactly CELL
    lon_step, lat_step = per * 360 / WIDTH, per * 180 / HEIGHT
    for r, c in zip(rows, cols):
        cores.append([round(-180 + (c + 0.5) * lon_step, 2), round(90 - (r + 0.5) * lat_step, 2), round(float(weight[r, c]), 3)])
    return cores


def main():
    times = [START + timedelta(hours=h) for h in range(HOURS)]
    download(times)
    frames_dir = OUT / "frames"
    if frames_dir.exists():
        shutil.rmtree(frames_dir)
    frames_dir.mkdir(parents=True)
    meta = {"times": [], "frames": [], "cores": [], "width": WIDTH, "height": HEIGHT,
            "source": "NOAA GMGSI longwave infrared (GOES, Meteosat, Himawari)"}
    raw = [read(CACHE / f"LIR_{t:%Y%m%d%H}.nc") for t in times]
    filled = fill_gaps([data for data, _ in raw])
    began, size = time.time(), 0
    for i, t in enumerate(times):
        frame, north, south = reproject(filled[i], raw[i][1])
        name = f"frames/{i:02d}.webp"
        Image.fromarray(frame).save(OUT / name, quality=QUALITY, method=4)
        size += (OUT / name).stat().st_size
        cores = storm_cores(frame)
        meta["times"].append(t.strftime("%Y-%m-%dT%H:%M:%SZ"))
        meta["frames"].append(name)
        meta["cores"].append(cores)
        meta["north"], meta["south"] = north, south
        spent = time.time() - began
        log(f"[frames] {i + 1}/{HOURS} {t:%d %b %H}:00, {len(cores)} storm cells, {size / 1e6:.0f} MB, "
            f"{spent:.0f} s, about {spent / (i + 1) * (HOURS - i - 1):.0f} s left")
    (OUT / "meta.json").write_text(json.dumps(meta, separators=(",", ":")))
    log(f"[storms] done: {HOURS} frames, {size / 1e6:.0f} MB, meta {(OUT / 'meta.json').stat().st_size / 1e3:.0f} KB")


if __name__ == "__main__":
    sys.exit(main())

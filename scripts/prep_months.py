"""The land's colour for each month of the year: NASA's Blue Marble Next Generation
(2004), the same series as the June map the globe started from.

  python -P -u scripts/prep_months.py download   the 12 originals into .cache/bmng (1.8 GB)
  python -P -u scripts/prep_months.py tiles      public/tiles/day-01 … day-12, levels 3-5
  python -P -u scripts/prep_months.py base       the 4k bases, for encode_textures.mjs months
  python -P -u scripts/prep_months.py            all three

Then `node scripts/encode_textures.mjs --months` compresses the bases into
public/textures/months. The tiles match prep_tiles.py's `day` set (same grid,
quality and index).
"""
import base64
import json
import os
import shutil
import sys
import threading
import time
import urllib.request
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gebco  # noqa: E402
import prep_tiles as tiles  # noqa: E402

Image.MAX_IMAGE_PIXELS = None
SOURCE = "https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/bmng-base"
MONTHS = ["january", "february", "march", "april", "may", "june",
          "july", "august", "september", "october", "november", "december"]
CACHE = gebco.CACHE / "bmng"
BASES = gebco.CACHE / "months"
BASE = (4096, 2048)
FIRST, LAST = tiles.FIRST, tiles.LAST["day"]


def original(month):
    # September's GeoTIFF isn't on NASA's server: its JPEG is
    kind = ".jpg" if month == 9 else "_geo.tif"
    return f"world.2004{month:02d}.3x21600x10800{kind}"


def download():
    CACHE.mkdir(parents=True, exist_ok=True)
    todo = [m for m in range(1, 13) if not (CACHE / original(m)).exists()]
    got, lock, started, done = [0], threading.Lock(), time.time(), []

    def fetch(month):
        path = CACHE / original(month)
        part = path.with_suffix(".part")
        with urllib.request.urlopen(f"{SOURCE}/{MONTHS[month - 1]}/{path.name}", timeout=120) as response, open(part, "wb") as out:
            expected = int(response.headers["Content-Length"])
            while chunk := response.read(1 << 20):
                out.write(chunk)
                with lock:
                    got[0] += len(chunk)
        if part.stat().st_size != expected:
            raise OSError(f"{path.name}: {part.stat().st_size} bytes of {expected}")
        part.replace(path)
        done.append(month)
        gebco.log(f"[download] {len(done)}/{len(todo)} {path.name}, {got[0] / 1e6:.0f} MB, {time.time() - started:.0f} s")

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(fetch, todo))
    gebco.log(f"[download] all 12 months in {CACHE}")


def raw(month):
    """A month unpacked to a file the workers can memory-map."""
    path = CACHE / f"{month:02d}.u8"
    meta = path.with_suffix(".json")
    if not (path.exists() and meta.exists()):
        image = Image.open(CACHE / original(month)).convert("RGB")
        np.asarray(image).tofile(path)
        meta.write_text(json.dumps({"width": image.width, "height": image.height, "channels": 3}))
    return path


_open = {}


def make(job):
    month, level, col, row = job
    if month not in _open:
        _open.clear()
        _open[month] = tiles.open_raw(CACHE / f"{month:02d}.u8")
    x, y = col * tiles.CONTENT - tiles.GUTTER, row * tiles.CONTENT - tiles.GUTTER
    colour = gebco.sample(_open[month], tiles.size(level), (x, y, tiles.TILE, tiles.TILE), Image.LANCZOS)
    path = tiles.OUT / f"day-{month:02d}" / str(level) / str(row) / f"{col}.webp"
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(np.clip(np.round(colour), 0, 255).astype(np.uint8)).save(path, quality=tiles.QUALITY["day"], method=4)
    return path.stat().st_size


def build_tiles():
    jobs_of = [(level, col, row) for level in range(FIRST, LAST + 1)
               for row in range(tiles.grid(level)[1]) for col in range(tiles.grid(level)[0])]
    levels = {str(level): base64.b64encode(np.packbits(np.ones(tiles.grid(level)[0] * tiles.grid(level)[1], bool), bitorder="little").tobytes()).decode()
              for level in range(FIRST, LAST + 1)}
    index = json.dumps({"tile": tiles.TILE, "gutter": tiles.GUTTER, "first": FIRST, "last": LAST, "levels": levels})
    months = [m for m in range(1, 13) if not (tiles.OUT / f"day-{m:02d}" / "index.json").exists()]
    total, done, written, started, last = len(jobs_of) * len(months), 0, 0, time.time(), 0.0
    workers = max(1, min(16, (os.cpu_count() or 4) - 4))
    with ProcessPoolExecutor(workers) as pool:
        for month in months:
            raw(month)
            for size in pool.map(make, [(month, *job) for job in jobs_of], chunksize=16):
                done += 1
                written += size
                now = time.time()
                if now - last > 5 or done == total:
                    last = now
                    spent = now - started
                    gebco.log(f"[tiles] {done}/{total} ({MONTHS[month - 1]}), {written / 1e6:.0f} MB, {spent:.0f} s, about {spent / done * (total - done):.0f} s left")
            # Written last, so a month cut short is made again
            (tiles.OUT / f"day-{month:02d}" / "index.json").write_text(index)


def build_bases():
    shutil.rmtree(BASES, ignore_errors=True)
    BASES.mkdir(parents=True)
    manifest = []
    for month in range(1, 13):
        image = Image.open(CACHE / original(month)).convert("RGB").resize(BASE, Image.LANCZOS)
        rgba = np.full((BASE[1], BASE[0], 4), 255, np.uint8)
        rgba[..., :3] = np.asarray(image)
        name = f"day-{month:02d}"
        rgba.tofile(BASES / f"{name}.rgba")
        manifest.append({"name": name, "width": BASE[0], "height": BASE[1], "set": "day"})
        gebco.log(f"[base] {month}/12")
    (BASES / "manifest.json").write_text(json.dumps(manifest, indent=1))


if __name__ == "__main__":
    wanted = sys.argv[1:] or ["download", "tiles", "base"]
    for name, step in (("download", download), ("tiles", build_tiles), ("base", build_bases)):
        if name in wanted:
            step()

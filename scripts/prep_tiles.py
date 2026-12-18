"""Builds the streaming map tiles in public/tiles, which the globe loads for the
part of the Earth in view, at the detail the camera needs.

  relief  r, g = east-west and north-south slope (from GEBCO)     levels 3-6
  sea     r = ocean depth (from GEBCO), g = water mask           levels 3-5
  day     rgb = land and sea colour                              levels 3-5

Level L is a whole-globe grid of 2^(L+1) x 2^L tiles of 512 px: 504 px of map
and a 4 px gutter all round, so neighbouring tiles filter without a seam.
Level 3 is 8064 px across; level 6 is 64512 (about 0.6 km a pixel).
Tiles that are all one value (open sea for relief, dry land for sea) are left
out; the globe uses the tile above them instead. Each set's index.json lists
which tiles exist.

  python -u scripts/prep_tiles.py            all sets
  python -u scripts/prep_tiles.py relief     only some
"""
import base64
import json
import os
import shutil
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gebco  # noqa: E402

Image.MAX_IMAGE_PIXELS = None
OUT = gebco.ROOT / "public" / "tiles"
TILE, GUTTER = 512, 4
CONTENT = TILE - 2 * GUTTER
FIRST = 3
LAST = {"relief": 6, "sea": 5, "day": 5}
QUALITY = {"relief": 90, "sea": 90, "day": 88}
DAY_RAW = gebco.CACHE / "day.u8"
WATER_RAW = gebco.CACHE / "water.u8"


def grid(level):
    return 2 ** (level + 1), 2 ** level


def size(level):
    cols, rows = grid(level)
    return cols * CONTENT, rows * CONTENT


def raw_images():
    """The colour and water maps as memory-mappable files, so workers share them."""
    day_file = next(gebco.SRC.glob("world.*21600x10800*"), None) or next(gebco.SRC.glob("world.*"))
    for path, source, mode in ((DAY_RAW, day_file, "RGB"), (WATER_RAW, gebco.SRC / "water_16k.png", "L")):
        meta = path.with_suffix(".json")
        if path.exists() and meta.exists():
            continue
        gebco.log(f"[tiles] unpacking {source.name}")
        image = Image.open(source).convert(mode)
        np.asarray(image).tofile(path)
        meta.write_text(json.dumps({"width": image.width, "height": image.height, "channels": len(mode)}))


def open_raw(path):
    meta = json.loads(path.with_suffix(".json").read_text())
    shape = (meta["height"], meta["width"]) + ((meta["channels"],) if meta["channels"] > 1 else ())
    return np.memmap(path, np.uint8, "r", shape=shape)


_sources = {}


def sources():
    if not _sources:
        _sources["height"] = gebco.gebco()
        _sources["day"] = open_raw(DAY_RAW)
        _sources["water"] = open_raw(WATER_RAW)
    return _sources


def uniform(*channels):
    return all(int(c.max()) - int(c.min()) <= 1 for c in channels)


def make(job):
    """One tile. Returns (job, bytes written, or 0 when left out)."""
    name, level, col, row = job
    src = sources()
    full = size(level)
    x, y = col * CONTENT - GUTTER, row * CONTENT - GUTTER
    if name == "relief":
        height = gebco.sample(src["height"], full, (x - 1, y - 1, TILE + 2, TILE + 2))
        dx, dy = gebco.slopes(height, full[1], y)
        if uniform(dx, dy):
            return job, 0
        rgb = np.stack([dx, dy, np.full_like(dx, 128)], -1)
    elif name == "sea":
        depth = gebco.depth_value(gebco.sample(src["height"], full, (x, y, TILE, TILE)))
        water = np.clip(np.round(gebco.sample(src["water"], full, (x, y, TILE, TILE))), 0, 255).astype(np.uint8)
        if uniform(depth, water):
            return job, 0
        rgb = np.stack([depth, water, np.zeros_like(depth)], -1)
    else:
        colour = gebco.sample(src["day"], full, (x, y, TILE, TILE), Image.LANCZOS)
        rgb = np.clip(np.round(colour), 0, 255).astype(np.uint8)
    path = OUT / name / str(level) / str(row) / f"{col}.webp"
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(rgb).save(path, quality=QUALITY[name], method=4)
    return job, path.stat().st_size


def main():
    names = [n for n in sys.argv[1:] if n in LAST] or list(LAST)
    started = time.time()
    gebco.build_gebco()
    gebco.calibrate()
    raw_images()
    jobs = []
    for name in names:
        shutil.rmtree(OUT / name, ignore_errors=True)
        for level in range(FIRST, LAST[name] + 1):
            cols, rows = grid(level)
            # Coarse levels first, so a partial run is still usable
            jobs += [(name, level, col, row) for row in range(rows) for col in range(cols)]
    exists = {name: {level: np.zeros(grid(level)[::-1], bool) for level in range(FIRST, LAST[name] + 1)} for name in names}
    total, done, kept, written = len(jobs), 0, 0, 0
    workers = max(1, min(16, (os.cpu_count() or 4) - 4))
    gebco.log(f"[tiles] {total} tiles to make ({', '.join(names)}), {workers} workers")
    last = 0.0
    with ProcessPoolExecutor(workers) as pool:
        for (name, level, col, row), size_ in pool.map(make, jobs, chunksize=8):
            done += 1
            if size_:
                kept += 1
                written += size_
                exists[name][level][row, col] = True
            now = time.time()
            if now - last > 3 or done == total:
                last = now
                elapsed = now - started
                gebco.log(f"[tiles] {done}/{total} ({name} level {level}), {kept} kept, {written / 1048576:.0f} MB, "
                          f"{elapsed:.0f} s, about {elapsed / done * (total - done):.0f} s left")
    for name in names:
        index = {"tile": TILE, "gutter": GUTTER, "first": FIRST, "last": LAST[name],
                 "levels": {str(level): base64.b64encode(np.packbits(e.ravel(), bitorder="little").tobytes()).decode()
                            for level, e in exists[name].items()}}
        (OUT / name / "index.json").write_text(json.dumps(index))
        counts = ", ".join(f"level {level}: {int(e.sum())}/{e.size}" for level, e in exists[name].items())
        gebco.log(f"[tiles] {name}: {counts}")
    gebco.log(f"[tiles] done: {kept} tiles, {written / 1048576:.0f} MB, {time.time() - started:.0f} s")


if __name__ == "__main__":
    main()

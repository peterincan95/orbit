"""Downloads a week of hourly humidity from NASA's GEOS-FP model and packs it
as animation frames for the globe.

  python -P -u scripts/prep_humidity.py [first day, default 2026-12-10] [days, default 7] [shrink, default 2]

Reads only the TQV variable (total precipitable water vapour, kg/m²) from each
hourly tavg1_2d_slv_Nx file, with HTTP range requests, so each hour costs
about 2 MB instead of 49 MB. Writes public/data/humidity/:

  frames.bin.gz   one byte per cell, 576 × 361 per hour (the model's grid,
                  averaged in 2 × 2 blocks), hours in order,
                  north row first, 0 = 0 kg/m², 255 = MAX_VALUE
  meta.json       grid, times and scale
"""
import datetime as dt
import gzip
import json
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import h5py
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from remote_file import RemoteFile  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "data" / "humidity"
CACHE = ROOT / ".cache" / "humidity"
BASE = "https://portal.nccs.nasa.gov/datashare/gmao/geos-fp/das"
VARIABLE = "TQV"
MAX_VALUE = 80.0   # kg/m², the top of the byte scale
WORKERS = 6

first = dt.datetime.fromisoformat(sys.argv[1] if len(sys.argv) > 1 else "2026-12-10").replace(tzinfo=dt.timezone.utc)
days = int(sys.argv[2]) if len(sys.argv) > 2 else 7
shrink = int(sys.argv[3]) if len(sys.argv) > 3 else 2   # 1 keeps the model's 0.3125° × 0.25° grid
hours = [first + dt.timedelta(hours=h, minutes=30) for h in range(days * 24)]   # hourly means, centred on :30


def url(t):
    name = f"GEOS.fp.asm.tavg1_2d_slv_Nx.{t:%Y%m%d_%H%M}.V01.nc4"
    return f"{BASE}/Y{t:%Y}/M{t:%m}/D{t:%d}/{name}"


def fetch(t):
    cached = CACHE / f"{VARIABLE}_{t:%Y%m%d_%H%M}.npy"
    if cached.exists():
        return np.load(cached), 0
    remote = RemoteFile(url(t))
    with h5py.File(remote, "r") as f:
        field = f[VARIABLE][0].astype(np.float32)
    np.save(cached, field)
    return field, remote.fetched


CACHE.mkdir(parents=True, exist_ok=True)
OUT.mkdir(parents=True, exist_ok=True)
started = time.time()
total, fetched, frames = len(hours), 0, [None] * len(hours)
print(f"[humidity] 0/{total} hours, {hours[0]:%Y-%m-%d %H:%M} to {hours[-1]:%Y-%m-%d %H:%M} UTC", flush=True)
with ThreadPoolExecutor(WORKERS) as pool:
    jobs = {pool.submit(fetch, t): i for i, t in enumerate(hours)}
    for done, job in enumerate(jobs, 1):
        field, size = job.result()
        frames[jobs[job]] = field
        fetched += size
        elapsed = time.time() - started
        if size == 0 and done % 24 and done != total:
            continue   # cached hours: report once a day
        print(f"[humidity] {done}/{total} hours, {fetched / 1e6:.0f} MB fetched, {elapsed:.0f} s, "
              f"about {elapsed / done * (total - done):.0f} s left", flush=True)

stack = np.stack(frames)[:, ::-1]   # north row first
if shrink > 1:
    # Blocks of shrink × shrink cells; rows keep a cell centred on each pole
    n, h, w = stack.shape
    rows = np.arange(0, h, shrink)
    lo = np.clip(rows[:, None] + np.arange(shrink) - shrink // 2, 0, h - 1)
    stack = stack[:, lo].mean(axis=2)
    stack = stack.reshape(n, len(rows), w // shrink, shrink).mean(axis=3)
print(f"[humidity] {VARIABLE}: {stack.min():.1f}–{stack.max():.1f} kg/m², mean {stack.mean():.1f}, "
      f"{(stack > MAX_VALUE).mean() * 100:.3f}% above the scale", flush=True)
packed = np.round(np.clip(stack / MAX_VALUE, 0, 1) * 255).astype(np.uint8)
with gzip.open(OUT / "frames.bin.gz", "wb", compresslevel=9) as f:
    f.write(packed.tobytes())
(OUT / "meta.json").write_text(json.dumps({
    "source": "NASA GMAO GEOS-FP, tavg1_2d_slv_Nx",
    "variable": VARIABLE, "units": "kg m-2", "maxValue": MAX_VALUE,
    "width": stack.shape[2], "height": stack.shape[1], "frames": total,
    "lon0": -180 + (360 / stack.shape[2] - 360 / 1152) / 2, "lat0": 90,   # centre of the first cell
    "lonStep": 360 / stack.shape[2], "latStep": -180 / (stack.shape[1] - 1),
    "times": [t.isoformat().replace("+00:00", "Z") for t in hours],
}, indent=1))
print(f"[humidity] wrote {(OUT / 'frames.bin.gz').stat().st_size / 1e6:.1f} MB in {time.time() - started:.0f} s", flush=True)

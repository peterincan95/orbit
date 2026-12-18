"""Downloads a week of hourly weather from NASA's GEOS-FP model and packs it
as animation frames for the globe.

  python -P -u scripts/prep_weather.py [layers, default humidity,temperature,wind] [first day, default 2026-12-10] [days, default 7] [shrink, default 2]

Reads only the variables each layer needs from each hourly tavg1_2d_slv_Nx
file, with HTTP range requests (about 2 MB per variable per hour instead of
49 MB per file). Writes public/data/<layer>/:

  frames.bin.gz   one byte per cell, 576 × 361 per hour (the model's grid
                  averaged in 2 × 2 blocks), hours in order, north row first,
                  0 = minValue, 255 = maxValue
  meta.json       grid, times and scale
"""
import datetime as dt
import gzip
import json
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import h5py
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from remote_file import RemoteFile  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / ".cache" / "humidity"   # one cached field per variable and hour
BASE = "https://portal.nccs.nasa.gov/datashare/gmao/geos-fp/das"
WORKERS = 6   # more and NASA's server answers 503 (busy)

# What each layer is made of: the model's variables, how to combine them, and the byte scale
LAYERS = {
    "humidity": {"variables": ["TQV"], "units": "kg m-2", "range": (0.0, 80.0),
                 "about": "total precipitable water vapour",
                 "make": lambda f: f["TQV"]},
    "temperature": {"variables": ["T2M"], "units": "°C", "range": (-70.0, 50.0),
                    "about": "air temperature 2 m above the ground",
                    "make": lambda f: f["T2M"] - 273.15},
    "wind": {"variables": ["U10M", "V10M"], "units": "m s-1", "range": (0.0, 40.0),
             "about": "wind speed 10 m above the ground",
             "make": lambda f: np.hypot(f["U10M"], f["V10M"])},
}

names = sys.argv[1].split(",") if len(sys.argv) > 1 else list(LAYERS)
first = dt.datetime.fromisoformat(sys.argv[2] if len(sys.argv) > 2 else "2026-12-10").replace(tzinfo=dt.timezone.utc)
days = int(sys.argv[3]) if len(sys.argv) > 3 else 7
shrink = int(sys.argv[4]) if len(sys.argv) > 4 else 2   # 1 keeps the model's 0.3125° × 0.25° grid
hours = [first + dt.timedelta(hours=h, minutes=30) for h in range(days * 24)]   # hourly means, centred on :30
variables = sorted({v for n in names for v in LAYERS[n]["variables"]})


def url(t):
    name = f"GEOS.fp.asm.tavg1_2d_slv_Nx.{t:%Y%m%d_%H%M}.V01.nc4"
    return f"{BASE}/Y{t:%Y}/M{t:%m}/D{t:%d}/{name}"


def cached(variable, t):
    return CACHE / f"{variable}_{t:%Y%m%d_%H%M}.npy"


def fetch(t):
    """Every needed variable for one hour, reading the remote file once."""
    missing = [v for v in variables if not cached(v, t).exists()]
    size = 0
    if missing:
        remote = RemoteFile(url(t))
        with h5py.File(remote, "r") as f:
            for v in missing:
                # Written whole, then renamed, so a stopped run leaves no half file
                partial = cached(v, t).with_suffix(".part.npy")
                np.save(partial, f[v][0].astype(np.float32))
                partial.replace(cached(v, t))
        size = remote.fetched
    return size


def shrunk(stack):
    """Blocks of shrink × shrink cells; rows keep a cell centred on each pole."""
    if shrink <= 1:
        return stack
    n, h, w = stack.shape
    rows = np.arange(0, h, shrink)
    lo = np.clip(rows[:, None] + np.arange(shrink) - shrink // 2, 0, h - 1)
    stack = stack[:, lo].mean(axis=2)
    return stack.reshape(n, len(rows), w // shrink, shrink).mean(axis=3)


CACHE.mkdir(parents=True, exist_ok=True)
started = time.time()
total, fetched = len(hours), 0
print(f"[weather] {', '.join(names)} ({', '.join(variables)}): 0/{total} hours, "
      f"{hours[0]:%Y-%m-%d %H:%M} to {hours[-1]:%Y-%m-%d %H:%M} UTC", flush=True)
with ThreadPoolExecutor(WORKERS) as pool:
    jobs = [pool.submit(fetch, t) for t in hours]
    for done, size in enumerate((job.result() for job in as_completed(jobs)), 1):
        fetched += size
        if size == 0 and done % 24 and done != total:
            continue   # cached hours: report once a day
        elapsed = time.time() - started
        print(f"[weather] {done}/{total} hours, {fetched / 1e6:.0f} MB fetched, {elapsed:.0f} s, "
              f"about {elapsed / done * (total - done):.0f} s left", flush=True)

for i, name in enumerate(names, 1):
    layer = LAYERS[name]
    print(f"[weather] packing {name} ({i}/{len(names)})", flush=True)
    frames = [layer["make"]({v: np.load(cached(v, t)) for v in layer["variables"]}) for t in hours]
    stack = shrunk(np.stack(frames)[:, ::-1])   # north row first
    lo, hi = layer["range"]
    print(f"[weather] {name}: {stack.min():.1f} to {stack.max():.1f} {layer['units']}, mean {stack.mean():.1f}, "
          f"{((stack < lo) | (stack > hi)).mean() * 100:.3f}% outside {lo:g} to {hi:g}", flush=True)
    packed = np.round(np.clip((stack - lo) / (hi - lo), 0, 1) * 255).astype(np.uint8)
    out = ROOT / "public" / "data" / name
    out.mkdir(parents=True, exist_ok=True)
    with gzip.open(out / "frames.bin.gz", "wb", compresslevel=9) as f:
        f.write(packed.tobytes())
    (out / "meta.json").write_text(json.dumps({
        "source": "NASA GMAO GEOS-FP, tavg1_2d_slv_Nx",
        "about": layer["about"], "variables": layer["variables"], "units": layer["units"],
        "minValue": lo, "maxValue": hi,
        "width": stack.shape[2], "height": stack.shape[1], "frames": total,
        "lon0": -180 + (360 / stack.shape[2] - 360 / 1152) / 2, "lat0": 90,   # centre of the first cell
        "lonStep": 360 / stack.shape[2], "latStep": -180 / (stack.shape[1] - 1),
        "times": [t.isoformat().replace("+00:00", "Z") for t in hours],
    }, indent=1), encoding="utf8")
    print(f"[weather] wrote {name}: {(out / 'frames.bin.gz').stat().st_size / 1e6:.1f} MB", flush=True)
print(f"[weather] done in {time.time() - started:.0f} s", flush=True)

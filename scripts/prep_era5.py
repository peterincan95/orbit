"""Downloads a day of ECMWF's ERA5 reanalysis (2 m temperature and 10 m wind),
hour by hour, for the same hours as the satellite clouds, and packs it for the
globe.

  python -P -u scripts/prep_era5.py [first hour] [hours]

With no arguments it takes the clouds' hours from public/data/storms/meta.json
(9 Oct 2024 18:00 to 10 Oct 2024 17:00 UTC), so the two loop together.

Reads Google's public copy of ERA5 (ARCO-ERA5, Zarr, no account needed): one
chunk per variable per hour, the whole globe at 0.25°. Writes
public/data/era5/:

  frames/NN.bin.gz  one per hour, 4 bytes per cell, 1440 × 721, north row first,
                    from 0°E: r temperature, g wind east, b wind north, a 255,
                    each 0–255 across the range in meta.json
  meta.json         grid, times, frames and ranges

Downloads are cached in .cache/era5, so a rerun only fetches what's missing.
"""
import datetime as dt
import gzip
import json
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import numcodecs
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "data" / "era5"
CACHE = ROOT / ".cache" / "era5"
STORMS = ROOT / "public" / "data" / "storms" / "meta.json"
BASE = "https://storage.googleapis.com/gcp-public-data-arco-era5/ar/full_37-1h-0p25deg-chunk-1.zarr-v3"
EPOCH = dt.datetime(1900, 1, 1, tzinfo=dt.timezone.utc)   # the store's time axis: hours since then
WORKERS = 6

# Variable, the byte range it's packed into
TEMPERATURE = ("2m_temperature", (-60.0, 50.0))          # °C (stored in kelvin)
WIND_EAST = ("10m_u_component_of_wind", (-40.0, 40.0))   # m/s
WIND_NORTH = ("10m_v_component_of_wind", (-40.0, 40.0))  # m/s
VARIABLES = [TEMPERATURE, WIND_EAST, WIND_NORTH]


def fetch(url: str) -> bytes:
    for attempt in range(5):
        try:
            with urllib.request.urlopen(url, timeout=90) as response:
                return response.read()
        except OSError as error:
            if attempt == 4:
                raise
            print(f"  retrying {url.rsplit('/', 2)[-2]} ({error})", flush=True)
            time.sleep(2 ** attempt)
    raise RuntimeError("unreachable")


def hour_index(when: dt.datetime) -> int:
    return int((when - EPOCH).total_seconds() // 3600)


def check_time_axis(index: int):
    times = json.loads(fetch(f"{BASE}/time/.zarray"))
    step = times["chunks"][0]
    codec = numcodecs.get_codec(times["compressor"]) if times["compressor"] else None
    chunk = fetch(f"{BASE}/time/{index // step}")
    stamps = np.frombuffer(codec.decode(chunk) if codec else chunk, dtype=times["dtype"])
    assert int(stamps[index % step]) == index, f"time {index} is stored as {stamps[index % step]}"


def read_hour(variable: str, index: int, meta: dict) -> np.ndarray:
    """One variable's whole globe for one hour, from the cache or the store"""
    cached = CACHE / f"{variable}-{index}.npy"
    if cached.exists():
        return np.load(cached)
    codec = numcodecs.get_codec(meta["compressor"])
    raw = codec.decode(fetch(f"{BASE}/{variable}/{index}.0.0"))
    values = np.frombuffer(raw, dtype=meta["dtype"]).reshape(meta["chunks"][1:]).copy()
    CACHE.mkdir(parents=True, exist_ok=True)
    np.save(cached, values)
    return values


def to_bytes(values: np.ndarray, span: tuple[float, float]) -> np.ndarray:
    lo, hi = span
    return np.clip(np.round((values - lo) / (hi - lo) * 255), 0, 255).astype(np.uint8)


def hours_wanted() -> list[dt.datetime]:
    if len(sys.argv) > 1:
        first = dt.datetime.fromisoformat(sys.argv[1]).replace(tzinfo=dt.timezone.utc)
        count = int(sys.argv[2]) if len(sys.argv) > 2 else 24
        return [first + dt.timedelta(hours=h) for h in range(count)]
    times = json.loads(STORMS.read_text())["times"]
    return [dt.datetime.fromisoformat(t.replace("Z", "+00:00")) for t in times]


def main():
    hours = hours_wanted()
    check_time_axis(hour_index(hours[0]))
    metas = {v: json.loads(fetch(f"{BASE}/{v}/.zarray")) for v, _ in VARIABLES}
    for meta in metas.values():
        assert meta["chunks"][0] == 1, "expected one hour per chunk"

    # ---- Download: every variable for every hour ----
    jobs = [(h, v) for h in range(len(hours)) for v, _ in VARIABLES]
    fields: dict[tuple[int, str], np.ndarray] = {}
    started = time.time()
    last = 0.0
    print(f"downloading {len(jobs)} fields ({len(hours)} hours × {len(VARIABLES)} variables), {WORKERS} at once", flush=True)
    with ThreadPoolExecutor(WORKERS) as pool:
        futures = {pool.submit(read_hour, v, hour_index(hours[h]), metas[v]): (h, v) for h, v in jobs}
        for done, future in enumerate(as_completed(futures), 1):
            fields[futures[future]] = future.result()
            now = time.time()
            if now - last > 5 or done == len(jobs):
                last = now
                rate = done / max(now - started, 1e-6)
                eta = (len(jobs) - done) / rate
                print(f"  downloaded {done}/{len(jobs)}, {now - started:.0f} s so far, about {eta:.0f} s left", flush=True)

    # ---- Pack each hour ----
    (OUT / "frames").mkdir(parents=True, exist_ok=True)
    for old in (OUT / "frames").glob("*.bin.gz"):
        old.unlink()
    (OUT / "field.bin.gz").unlink(missing_ok=True)   # the single hour this replaced
    names, total, coldest, warmest, fastest = [], 0, 99.0, -99.0, 0.0
    for h in range(len(hours)):
        celsius = fields[(h, TEMPERATURE[0])] - 273.15
        east, north = fields[(h, WIND_EAST[0])], fields[(h, WIND_NORTH[0])]
        height, width = celsius.shape
        packed = np.full((height, width, 4), 255, dtype=np.uint8)
        packed[..., 0] = to_bytes(celsius, TEMPERATURE[1])
        packed[..., 1] = to_bytes(east, WIND_EAST[1])
        packed[..., 2] = to_bytes(north, WIND_NORTH[1])
        name = f"frames/{h:02d}.bin.gz"
        (OUT / name).write_bytes(gzip.compress(packed.tobytes(), 9))
        total += (OUT / name).stat().st_size
        names.append(name)
        coldest, warmest = min(coldest, float(celsius.min())), max(warmest, float(celsius.max()))
        fastest = max(fastest, float(np.hypot(east, north).max()))
        print(f"  packed {h + 1}/{len(hours)}", flush=True)

    meta = {
        "source": "ERA5 hourly (ECMWF, Copernicus), via Google ARCO-ERA5",
        "times": [t.strftime("%Y-%m-%dT%H:%M:%SZ") for t in hours],
        "frames": names,
        "width": width, "height": height, "lon0": 0.0, "lat0": 90.0, "lonStep": 0.25, "latStep": -0.25,
        "temperature": {"units": "°C", "min": TEMPERATURE[1][0], "max": TEMPERATURE[1][1]},
        "wind": {"units": "m/s", "min": WIND_EAST[1][0], "max": WIND_EAST[1][1]},
    }
    (OUT / "meta.json").write_text(json.dumps(meta, indent=2) + "\n")
    print(f"temperature {coldest:.1f} to {warmest:.1f} C, wind up to {fastest:.1f} m/s", flush=True)
    print(f"wrote {len(names)} hours to {OUT} ({total / 1e6:.1f} MB)", flush=True)


if __name__ == "__main__":
    main()

"""A day of wildfire hotspots: the day in June 2023 with the most fires in
Canada (its record season), for the whole globe.

Source: NASA FIRMS, VIIRS (Suomi NPP) 375 m active fires, the yearly archive of
every country (public, no key):
  https://firms.modaps.eosdis.nasa.gov/data/country/zips/viirs-snpp_2023_all_countries.zip

Writes public/data/fires/:
  fires.bin   per hotspot: longitude, latitude (int16, 1/180 degree) and fire
              radiative power (uint16, 0.1 MW), little-endian
  meta.json   the day, the count, and the power's range

Run:  python -P -u scripts/prep_fires.py [YYYY-MM-DD]   (downloads 385 MB into .cache)
"""
import csv
import io
import json
import sys
import time
import urllib.request
import zipfile
from collections import Counter
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / ".cache" / "firms"
OUT = ROOT / "public" / "data" / "fires"
URL = "https://firms.modaps.eosdis.nasa.gov/data/country/zips/viirs-snpp_2023_all_countries.zip"


def log(text):
    print(text, flush=True)


def download(url, path):
    if path.exists():
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_suffix(".part")
    with urllib.request.urlopen(url, timeout=60) as response:
        total = int(response.headers.get("Content-Length", 0))
        done, start, last = 0, time.time(), 0.0
        with open(part, "wb") as out:
            while chunk := response.read(1 << 20):
                out.write(chunk)
                done += len(chunk)
                now = time.time()
                if now - last > 5:
                    last = now
                    rate = done / max(now - start, 1e-3)
                    eta = (total - done) / rate if total else 0
                    log(f"[download] {done / 1e6:.0f}/{total / 1e6:.0f} MB, {rate / 1e6:.1f} MB/s, ETA {eta:.0f} s")
    part.rename(path)
    log(f"[download] done, {total / 1e6:.0f} MB")


def rows(archive, names):
    for name in names:
        with archive.open(name) as raw:
            yield from csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8"))


def main():
    archive_path = CACHE / Path(URL).name
    download(URL, archive_path)
    with zipfile.ZipFile(archive_path) as archive:
        names = [n for n in archive.namelist() if n.endswith(".csv")]
        log(f"[read] {len(names)} country files")
        day = sys.argv[1] if len(sys.argv) > 1 else None
        if not day:
            canada = [n for n in names if n.endswith("_Canada.csv")]
            counts = Counter(r["acq_date"] for r in rows(archive, canada) if r["acq_date"].startswith("2023-06"))
            day, most = counts.most_common(1)[0]
            log(f"[pick] {day}: {most} hotspots in Canada (June's busiest day)")
        points = []
        for i, name in enumerate(names):
            for r in rows(archive, [name]):
                # Type 0: presumed vegetation fire (not volcanoes, gas flares or factories)
                if r["acq_date"] == day and r.get("type", "0") == "0":
                    points.append((float(r["longitude"]), float(r["latitude"]), float(r["frp"] or 0)))
            if (i + 1) % 40 == 0 or i + 1 == len(names):
                log(f"[read] {i + 1}/{len(names)} countries, {len(points)} hotspots on {day}")
    data = np.array(points, np.float64)
    lon = np.clip(np.round(data[:, 0] * 180), -32768, 32767).astype("<i2")
    lat = np.clip(np.round(data[:, 1] * 180), -32768, 32767).astype("<i2")
    frp = np.clip(np.round(data[:, 2] * 10), 0, 65535).astype("<u2")
    OUT.mkdir(parents=True, exist_ok=True)
    packed = np.empty(len(data), dtype=[("lon", "<i2"), ("lat", "<i2"), ("frp", "<u2")])
    packed["lon"], packed["lat"], packed["frp"] = lon, lat, frp
    (OUT / "fires.bin").write_bytes(packed.tobytes())
    meta = {
        "source": "NASA FIRMS, VIIRS S-NPP 375 m, vegetation fires",
        "day": day,
        "count": int(len(data)),
        "frp": {"median": float(np.median(data[:, 2])), "p99": float(np.percentile(data[:, 2], 99)), "max": float(data[:, 2].max())},
    }
    (OUT / "meta.json").write_text(json.dumps(meta, indent=1))
    log(f"[write] {len(data)} hotspots, {packed.nbytes / 1e6:.1f} MB, FRP median {meta['frp']['median']:.1f} MW, p99 {meta['frp']['p99']:.0f} MW")


if __name__ == "__main__":
    main()

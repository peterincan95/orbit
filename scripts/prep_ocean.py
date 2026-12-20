"""The ocean for the clouds' day (10 Oct 2024): surface currents and
phytoplankton, both from the Copernicus Marine Service's global analysis and
forecast models (daily means). Needs a free Copernicus Marine account: sign in
once with  python -c "import copernicusmarine; copernicusmarine.login()"

  currents   GLOBAL_ANALYSISFORECAST_PHY_001_024, uo and vo at the surface (1/12°)
  plankton   GLOBAL_ANALYSISFORECAST_BGC_001_028, chlorophyll at the surface (1/4°)

Both are put on the same 0.25° grid as ERA5's wind (1440 × 720, cell centres,
north row first, from 180°W). Writes:

  public/data/currents/currents.bin.gz   int16 east, int16 north per cell, mm/s;
                                         -32768 where there's no sea
  public/data/plankton/chl.bin.gz        uint8 per cell: the log of chlorophyll
                                         across meta's range; land cells take the
                                         nearest sea's, so coasts don't blend to
                                         nothing (the globe masks the land itself)
  each folder's meta.json                grid, day, ranges

Run:  python -P -u scripts/prep_ocean.py [YYYY-MM-DD]   (downloads into .cache/ocean)
"""
import gzip
import json
import sys
import time
from pathlib import Path

import numpy as np

import copernicusmarine
import xarray as xr

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / ".cache" / "ocean"
DAY = sys.argv[1] if len(sys.argv) > 1 else "2024-10-10"
WIDTH, HEIGHT, STEP = 1440, 720, 0.25
CURRENTS = ("cmems_mod_glo_phy-cur_anfc_0.083deg_P1D-m", ["uo", "vo"])
PLANKTON = ("cmems_mod_glo_bgc-pft_anfc_0.25deg_P1D-m", ["chl"])
CHL_RANGE = (-2.0, 1.3)   # log10 mg/m³: 0.01 (open ocean desert) to 20 (blooms, coasts)


def log(text):
    print(text, flush=True)


def fetch(dataset, variables, name):
    out = CACHE / f"{name}-{DAY}.nc"
    if out.exists():
        log(f"[{name}] cached")
        return out
    CACHE.mkdir(parents=True, exist_ok=True)
    log(f"[{name}] downloading {dataset} {', '.join(variables)} for {DAY} (a minute or two)")
    started = time.time()
    copernicusmarine.subset(
        dataset_id=dataset, variables=variables,
        start_datetime=f"{DAY}T00:00:00", end_datetime=f"{DAY}T00:00:00",
        minimum_depth=0, maximum_depth=1,
        output_directory=str(CACHE), output_filename=out.name, disable_progress_bar=False,
    )
    log(f"[{name}] done in {time.time() - started:.0f} s, {out.stat().st_size / 1e6:.0f} MB")
    return out


def to_grid(field: xr.DataArray) -> np.ndarray:
    """A surface field to the 0.25° grid: cell means of what falls in each, NaN where none"""
    field = field.squeeze(drop=True)
    lat = field["latitude"].values
    lon = ((field["longitude"].values + 180) % 360) - 180
    values = field.values.astype(np.float64)
    rows = np.clip(((90 - lat) / STEP).astype(int), 0, HEIGHT - 1)
    cols = np.clip(((lon + 180) / STEP).astype(int), 0, WIDTH - 1)
    total = np.zeros((HEIGHT, WIDTH))
    count = np.zeros((HEIGHT, WIDTH))
    r, c = np.meshgrid(rows, cols, indexing="ij")
    ok = np.isfinite(values)
    np.add.at(total, (r[ok], c[ok]), values[ok])
    np.add.at(count, (r[ok], c[ok]), 1)
    with np.errstate(invalid="ignore"):
        return np.where(count > 0, total / np.maximum(count, 1), np.nan)


def fill_inland(values: np.ndarray) -> np.ndarray:
    """Gaps (land) take the mean of their filled neighbours, a ring at a time, out from the coasts"""
    values = values.copy()
    rings = 0
    while np.isnan(values).any():
        known = np.isfinite(values)
        total = np.zeros_like(values)
        count = np.zeros_like(values)
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            shifted = np.roll(np.roll(np.where(known, values, 0), dy, 0), dx, 1)
            near = np.roll(np.roll(known, dy, 0), dx, 1)
            total += shifted
            count += near
        grow = ~known & (count > 0)
        if not grow.any():
            values[~known] = np.nanmin(values)
            break
        values[grow] = total[grow] / count[grow]
        rings += 1
        if rings % 50 == 0:
            log(f"[plankton] filling the land from the coasts: {rings} cells in, {np.isnan(values).mean() * 100:.0f}% left")
    return values


def grid_meta(day, source, extra):
    return {
        "source": source, "day": day, "width": WIDTH, "height": HEIGHT,
        "lon0": -180 + STEP / 2, "lat0": 90 - STEP / 2, "lonStep": STEP, "latStep": -STEP, **extra,
    }


def main():
    # ---- Currents ----
    path = fetch(*CURRENTS, "currents")
    with xr.open_dataset(path) as data:
        log("[currents] regridding")
        east, north = to_grid(data["uo"]), to_grid(data["vo"])
    sea = np.isfinite(east) & np.isfinite(north)
    packed = np.full((HEIGHT, WIDTH, 2), -32768, dtype="<i2")
    packed[sea, 0] = np.clip(np.round(east[sea] * 1000), -32767, 32767)
    packed[sea, 1] = np.clip(np.round(north[sea] * 1000), -32767, 32767)
    out = ROOT / "public" / "data" / "currents"
    out.mkdir(parents=True, exist_ok=True)
    (out / "currents.bin.gz").write_bytes(gzip.compress(packed.tobytes(), 9))
    speed = np.hypot(east[sea], north[sea])
    meta = grid_meta(DAY, "Copernicus Marine, Global Ocean Physics Analysis and Forecast (daily mean, surface)",
                     {"units": "mm/s", "fastest": float(speed.max()), "p99": float(np.percentile(speed, 99))})
    (out / "meta.json").write_text(json.dumps(meta, indent=1) + "\n")
    log(f"[currents] {sea.mean() * 100:.0f}% sea, up to {speed.max():.2f} m/s (99% under {meta['p99']:.2f}), "
        f"{(out / 'currents.bin.gz').stat().st_size / 1e6:.1f} MB")

    # ---- Plankton ----
    path = fetch(*PLANKTON, "plankton")
    with xr.open_dataset(path) as data:
        log("[plankton] regridding")
        chl = to_grid(data["chl"])
    sea = np.isfinite(chl) & (chl > 0)
    lo, hi = CHL_RANGE
    values = np.where(sea, np.log10(np.where(sea, chl, 1)), np.nan)
    values = fill_inland(values)
    packed = np.clip(np.round((values - lo) / (hi - lo) * 255), 0, 255).astype(np.uint8)
    out = ROOT / "public" / "data" / "plankton"
    out.mkdir(parents=True, exist_ok=True)
    (out / "chl.bin.gz").write_bytes(gzip.compress(packed.tobytes(), 9))
    meta = grid_meta(DAY, "Copernicus Marine, Global Ocean Biogeochemistry Analysis and Forecast (daily mean, surface chlorophyll)",
                     {"units": "log10 mg/m³", "min": lo, "max": hi,
                      "median": float(np.median(np.log10(chl[sea]))), "p99": float(np.percentile(np.log10(chl[sea]), 99))})
    (out / "meta.json").write_text(json.dumps(meta, indent=1) + "\n")
    log(f"[plankton] chlorophyll median {10 ** meta['median']:.2f}, 99% under {10 ** meta['p99']:.1f} mg/m³, "
        f"{(out / 'chl.bin.gz').stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()

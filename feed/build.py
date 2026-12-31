"""Keeps Orbit's live weather up to date: clouds, storm tops, wind and ocean currents.

  python -u build.py --out <folder>     write to a folder (for trying it out)
  python -u build.py --r2               write to Cloudflare R2 (the scheduled job)

Each run looks at latest.json in the store, fetches only what's missing, uploads it,
then writes latest.json last, so the app never sees a frame that isn't there yet.
A source that fails keeps the frames it had; the run then ends with an error, so
GitHub sends its usual email, but whatever did work is already published.

Sources
  clouds    NOAA GMGSI longwave infrared mosaic, hourly, about 40 minutes old (AWS, no account),
            with GFS's ground temperature and cloud cover to tell cloud from frozen ground
  wind      NOAA GFS 0.25 deg, 10 m wind, every 3 hours, up to 6 h ahead (AWS, no account)
  currents  Copernicus Marine GLOBAL_ANALYSISFORECAST_PHY_001_024, surface, every 3 hours,
            up to 24 h ahead (free account: COPERNICUSMARINE_SERVICE_USERNAME, _PASSWORD)

Writes
  clouds/<stamp>b.webp     4096 x 2048 greyscale, whole globe: GMGSI's infrared count, as if the
                           ground were nowhere colder than 283 K (warm_ground); 0 = no data
  clouds/<stamp>b.json     storm tops, [lon, lat, weight] on a 0.5 deg grid
  wind/<stamp>.bin.gz      1440 x 721, 2 bytes a cell: east, north, 0-255 over -40 to 40 m/s
  currents/<stamp>.bin.gz  1440 x 720, 2 int16 a cell: east, north in mm/s, -32768 = land
  latest.json              what there is, with times
Stamps are the hour the data is for, UTC: 2026123116.
"""
import argparse
import gzip
import io
import json
import os
import re
import sys
import time
import traceback
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

REPLAY_HOURS = 24     # how far back the app can replay
KEEP_HOURS = 48       # files older than this are deleted
WIND_AHEAD, CURRENTS_AHEAD = 6, 24   # hours of forecast kept on hand
STEP = 3              # hours between wind frames, and between current frames


def log(text):
    print(text, flush=True)


def stamp(t):
    return f"{t:%Y%m%d%H}"


def iso(t):
    return f"{t:%Y-%m-%dT%H:%M:%SZ}"


def parse(text):
    return datetime.fromisoformat(text.replace("Z", "+00:00"))


def fetch(url, start=None, end=None):
    headers = {"Range": f"bytes={start}-{'' if end is None else end}"} if start is not None else {}
    for attempt in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=90) as response:
                return response.read()
        except urllib.error.HTTPError as error:
            if error.code in (403, 404):
                raise FileNotFoundError(url) from error
            if attempt == 3:
                raise
        except OSError:
            if attempt == 3:
                raise
        time.sleep(2 ** attempt)


# ---- Where it's kept ----

class Folder:
    def __init__(self, path):
        self.root = Path(path)

    def read(self, name):
        path = self.root / name
        return path.read_bytes() if path.exists() else None

    def write(self, name, data):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)

    def names(self, prefix):
        return [p.relative_to(self.root).as_posix() for p in (self.root / prefix).glob("*")]

    def delete(self, names):
        for name in names:
            (self.root / name).unlink(missing_ok=True)


class R2:
    TYPES = {"webp": "image/webp", "json": "application/json", "gz": "application/octet-stream"}

    def __init__(self):
        import boto3
        self.bucket, self.folder = os.environ["R2_BUCKET"], os.environ.get("R2_FOLDER", "live")
        self.s3 = boto3.client("s3", endpoint_url=f"https://{os.environ['R2_ACCOUNT_ID']}.r2.cloudflarestorage.com",
                               aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
                               aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"], region_name="auto")

    def read(self, name):
        try:
            return self.s3.get_object(Bucket=self.bucket, Key=f"{self.folder}/{name}")["Body"].read()
        except self.s3.exceptions.NoSuchKey:
            return None

    def write(self, name, data):
        cache = "public, max-age=60" if name == "latest.json" else "public, max-age=604800, immutable"
        self.s3.put_object(Bucket=self.bucket, Key=f"{self.folder}/{name}", Body=data,
                           ContentType=self.TYPES[name.rsplit(".", 1)[1]], CacheControl=cache)

    def names(self, prefix):
        pages = self.s3.get_paginator("list_objects_v2").paginate(Bucket=self.bucket, Prefix=f"{self.folder}/{prefix}/")
        return [o["Key"][len(self.folder) + 1:] for page in pages for o in page.get("Contents", [])]

    def delete(self, names):
        for name in names:
            self.s3.delete_object(Bucket=self.bucket, Key=f"{self.folder}/{name}")


# ---- Clouds: GMGSI ----

GMGSI = "https://noaa-gmgsi-pds.s3.amazonaws.com"
WIDTH, HEIGHT = 4096, 2048
QUALITY = 92
CELL, CORE_COUNT = 0.5, 212       # storm tops: grid in degrees; infrared count of about 206 K and colder
GAP_HIGH, GAP_LOW = 254, 5        # counts that are missing data, not cloud
MOST_MISSING = 0.35               # an hour missing more than this is left out
MADE = "b"                        # how the pictures are made, in their names: a new letter makes them all again
GROUND = 283.0                    # K: the app draws anything colder as cloud (CONFIG.clouds.clearAt)
COLDEST = 200.0                   # K, the coldest cloud tops
CLEAR_MARGIN, CLOUDY_MARGIN = 10.0, 0.0   # K colder than the ground before it's cloud, where GFS has a clear or an overcast sky


def cloud_url(t):
    listing = fetch(f"{GMGSI}/?list-type=2&prefix=GMGSI_LW/{t:%Y/%m/%d/%H}/").decode()
    keys = re.findall(r"<Key>([^<]+)</Key>", listing)
    return f"{GMGSI}/{keys[-1]}" if keys else None


def read_clouds(raw):
    """Infrared counts (float32), and the grid's latitudes, first longitude and step."""
    import netCDF4
    with netCDF4.Dataset("clouds", memory=raw) as d:
        data = np.clip(np.ma.filled(d["data"][0], 255), 0, 255).astype(np.float32)
        lats = np.asarray(d["lat"][:, 0], np.float64)
        lon0, lon1 = float(d["lon"][0, 0]), float(d["lon"][0, 1])
    return data, lats, lon0, (lon1 - lon0) % 360


def reproject(data, lats, lon0, step):
    """GMGSI's Mercator grid to whole-globe latitude-longitude, bilinear."""
    rows, cols = data.shape
    lat = 90 - (np.arange(HEIGHT) + 0.5) * 180 / HEIGHT
    lon = -180 + (np.arange(WIDTH) + 0.5) * 360 / WIDTH
    src_row = np.interp(-lat, -lats, np.arange(rows))
    src_col = ((lon - lon0) / step) % cols
    r0 = np.clip(np.floor(src_row).astype(int), 0, rows - 2)
    fr = (src_row - r0)[:, None].astype(np.float32)
    c0 = np.floor(src_col).astype(int) % cols
    fc = (src_col - np.floor(src_col))[None, :].astype(np.float32)
    c1 = (c0 + 1) % cols
    top = data[r0][:, c0] * (1 - fc) + data[r0][:, c1] * fc
    bottom = data[r0 + 1][:, c0] * (1 - fc) + data[r0 + 1][:, c1] * fc
    return top * (1 - fr) + bottom * fr, (lat <= lats[0]) & (lat >= lats[-1])


def widen(mask, size):
    """Grows a mask by a square of `size` pixels (running sums: as quick at any size)."""
    reach = size // 2
    for axis in (0, 1):
        n = mask.shape[axis]
        total = np.concatenate([np.zeros_like(mask.take([0], axis), np.int32), np.cumsum(mask, axis, dtype=np.int32)], axis)
        at = np.arange(n)
        mask = total.take(np.minimum(at + reach + 1, n), axis) > total.take(np.maximum(at - reach, 0), axis)
    return mask


def fill_gaps(frame, gap, before):
    """Missing patches take the hour before, feathered into the real data round them."""
    if not gap.any():
        return frame
    soft = np.asarray(Image.fromarray(widen(gap, 33).astype(np.uint8) * 255).filter(ImageFilter.GaussianBlur(12)), np.float32) / 255
    soft[gap] = 1
    fill = before if before is not None else np.full_like(frame, 120)   # nothing before: clear
    return frame * (1 - soft) + fill * soft


def to_kelvin(count):
    return np.where(count > 176, 418 - count, (660 - count) / 2)


def to_count(kelvin):
    return np.where(kelvin < 242, 418 - kelvin, 660 - 2 * kelvin)


def from_gfs(field):
    """A GFS field (from 90 N, 0 E) on the pictures' grid, bilinear."""
    field = np.roll(field, 720, 1).astype(np.float32)
    y = (np.arange(HEIGHT) + 0.5) * 720 / HEIGHT
    x = (np.arange(WIDTH) + 0.5) * 1440 / WIDTH
    r0, c0 = y.astype(int), x.astype(int)
    fy, fx, c1 = (y - r0)[:, None].astype(np.float32), (x - c0)[None].astype(np.float32), (c0 + 1) % 1440
    top = field[r0][:, c0] * (1 - fx) + field[r0][:, c1] * fx
    bottom = field[r0 + 1][:, c0] * (1 - fx) + field[r0 + 1][:, c1] * fx
    return top * (1 - fy) + bottom * fy


def around(field, reach, combine):
    """Each cell of a GFS field combined with those up to `reach` away."""
    rows = [field[np.clip(np.arange(len(field)) + d, 0, len(field) - 1)] for d in range(-reach, reach + 1)]
    return combine([np.roll(row, d, 1) for row in rows for d in range(-reach, reach + 1)], axis=0)


def warm_ground(frame, ground, cover):
    """Frozen ground is as cold as cloud, so the infrared alone can't tell them apart. Cloud is what's
    colder than the ground below: where that's under GROUND, the difference is stretched to span the
    range it has over warm ground. Everywhere else the count stays as it was."""
    # The coldest cell nearby, so cold coasts and peaks aren't taken for cloud
    ground = from_gfs(around(ground, 1, np.min))
    cover = from_gfs(around(cover, 2, np.mean)) / 100
    clear = np.minimum(ground - (CLEAR_MARGIN + (CLOUDY_MARGIN - CLEAR_MARGIN) * np.clip(cover, 0, 1)), GROUND)
    seen = to_kelvin(frame)
    stretch = (GROUND - COLDEST) / np.maximum(clear - COLDEST, 25)
    warmed = np.maximum(GROUND - np.maximum(clear - seen, 0) * stretch, 195)
    return np.where((clear < GROUND) & (seen < GROUND), to_count(warmed), frame).astype(np.float32)


def storm_tops(frame):
    """The share of each 0.5 deg cell that's a storm top, weighted by how cold."""
    per = int(round(CELL * WIDTH / 360))
    h, w = HEIGHT // per, WIDTH // per
    cells = frame[: h * per, : w * per].reshape(h, per, w, per).astype(np.float32)
    share = (cells >= CORE_COUNT).mean((1, 3))
    weight = share * (0.4 + 0.6 * np.clip((cells - CORE_COUNT) / (250 - CORE_COUNT), 0, 1).max((1, 3)))
    lon_step, lat_step = per * 360 / WIDTH, per * 180 / HEIGHT
    return [[round(-180 + (c + 0.5) * lon_step, 2), round(90 - (r + 0.5) * lat_step, 2), round(float(weight[r, c]), 3)]
            for r, c in zip(*np.nonzero(weight > 0.04))]


def update_clouds(store, section, now):
    have = {f["time"]: f for f in section.get("frames", []) if re.search(rf"\d{MADE}\.", f["image"])}
    hour = now.replace(minute=0, second=0, microsecond=0)
    hours = [hour - timedelta(hours=h) for h in range(REPLAY_HOURS + 2, -1, -1)]
    # (none older than the replay reaches back from the newest one there already is)
    oldest = parse(max(have)) - timedelta(hours=REPLAY_HOURS) if have else hours[0]
    todo = [t for t in hours if iso(t) not in have and t >= oldest]

    def get(t):
        url = cloud_url(t)
        return (fetch(url), gfs_fields(t, GROUND_FIELDS)[0]) if url else None

    before, done = None, 0
    # A few at a time, oldest first, so a first run doesn't hold a day of raw files
    for at in range(0, len(todo), 4):
        batch = todo[at:at + 4]
        with ThreadPoolExecutor(4) as pool:
            raws = list(pool.map(get, batch))
        for t, raw in zip(batch, raws):
            done += 1
            if raw is None:
                log(f"[clouds] {done}/{len(todo)} {iso(t)} not out yet")
                continue
            raw, ground = raw
            data, *grid = read_clouds(raw)
            missing = (data >= GAP_HIGH) | (data <= GAP_LOW)
            if missing.mean() > MOST_MISSING:
                log(f"[clouds] {done}/{len(todo)} {iso(t)} left out: {missing.mean() * 100:.0f}% missing")
                continue
            frame, covered = reproject(data, *grid)
            holes, _ = reproject(widen(missing, 5).astype(np.float32), *grid)
            holes = holes > 0
            holes[~covered] = False
            if holes.any() and before is None:
                earlier = [f for when, f in sorted(have.items()) if when < iso(t)]
                image = store.read(earlier[-1]["image"]) if earlier else None
                before = np.asarray(Image.open(io.BytesIO(image)).convert("L"), np.float32) if image else None
            cold = frame
            frame = warm_ground(frame, *(decode_grib(message) for message in ground))
            frame = fill_gaps(frame, holes, before)
            frame[~covered] = 0
            before = frame
            pixels = np.clip(np.round(frame), 0, 255).astype(np.uint8)
            out = io.BytesIO()
            Image.fromarray(pixels).save(out, "WEBP", quality=QUALITY, method=4)
            tops = storm_tops(np.where(holes, frame, np.minimum(frame, cold)))   # as cold as storms, and not the ground
            entry = {"time": iso(t), "image": f"clouds/{stamp(t)}{MADE}.webp", "storms": f"clouds/{stamp(t)}{MADE}.json"}
            store.write(entry["image"], out.getvalue())
            store.write(entry["storms"], json.dumps(tops, separators=(",", ":")).encode())
            have[iso(t)] = entry
            section["north"], section["south"] = float(grid[0][0]), float(grid[0][-1])
            log(f"[clouds] {done}/{len(todo)} {iso(t)}, {len(out.getvalue()) / 1e6:.1f} MB, {len(tops)} storm cells, {holes.mean() * 100:.1f}% filled")
    if not have:
        raise RuntimeError("no cloud frames")
    newest = max(parse(t) for t in have)
    section.update(source="NOAA GMGSI longwave infrared, NOAA GFS", width=WIDTH, height=HEIGHT,
                   frames=[f for t, f in sorted(have.items()) if newest - parse(t) <= timedelta(hours=REPLAY_HOURS)])
    if now - newest > timedelta(hours=4):
        raise RuntimeError(f"newest clouds are from {iso(newest)}")


# ---- Wind: GFS ----

GFS = "https://noaa-gfs-bdp-pds.s3.amazonaws.com"
WIND_RANGE = 40.0   # m/s
WIND_FIELDS = "UGRD:10 m above ground:", "VGRD:10 m above ground:"
GROUND_FIELDS = "TMP:surface:", "TCDC:entire atmosphere:"


def steps(now, ahead):
    """The 3-hourly times from before the replay's start to `ahead` hours from now."""
    first = now.replace(hour=now.hour // STEP * STEP, minute=0, second=0, microsecond=0) - timedelta(hours=REPLAY_HOURS + 2 * STEP)
    times = []
    while first <= now + timedelta(hours=ahead + STEP):
        times.append(first)
        first += timedelta(hours=STEP)
    return times


def gfs_fields(t, fields):
    """Fields for a time as GRIB messages, from the newest run that covers it."""
    run = t.replace(hour=t.hour // 6 * 6)
    for _ in range(4):
        lead = int((t - run).total_seconds() // 3600)
        url = f"{GFS}/gfs.{run:%Y%m%d}/{run:%H}/atmos/gfs.t{run:%H}z.pgrb2.0p25.f{lead:03d}"
        try:
            lines = fetch(url + ".idx").decode().splitlines()
        except FileNotFoundError:
            run -= timedelta(hours=6)
            continue
        messages = []
        for name in fields:
            i = next(i for i, line in enumerate(lines) if f":{name}" in line and "ave" not in line)
            messages.append(fetch(url, int(lines[i].split(":")[1]), int(lines[i + 1].split(":")[1]) - 1))
        return messages, run, lead
    raise FileNotFoundError(f"no GFS run covers {iso(t)}")


def decode_grib(raw):
    """One field on GFS's whole-globe grid. On the main thread only: ecCodes crashes when several share it."""
    import eccodes
    message = eccodes.codes_new_from_message(raw)
    try:
        shape = eccodes.codes_get(message, "Nj"), eccodes.codes_get(message, "Ni")
        corner = eccodes.codes_get(message, "latitudeOfFirstGridPointInDegrees"), eccodes.codes_get(message, "longitudeOfFirstGridPointInDegrees")
        if shape != (721, 1440) or corner != (90.0, 0.0):
            raise RuntimeError(f"unexpected GFS grid {shape} from {corner}")
        return eccodes.codes_get_values(message).reshape(shape)
    finally:
        eccodes.codes_release(message)


def update_wind(store, section, now):
    have = {f["time"]: f for f in section.get("frames", [])}
    times = steps(now, WIND_AHEAD)
    todo = [t for t in times if iso(t) not in have]
    failed = None
    with ThreadPoolExecutor(3) as pool:
        jobs = [(t, pool.submit(gfs_fields, t, WIND_FIELDS)) for t in todo]
        for i, (t, job) in enumerate(jobs):
            try:
                messages, run, lead = job.result()
            except FileNotFoundError as error:
                failed = error
                continue
            east, north = (decode_grib(raw) for raw in messages)
            packed = np.stack([east, north], -1)
            packed = np.clip(np.round((packed + WIND_RANGE) / (2 * WIND_RANGE) * 255), 0, 255).astype(np.uint8)
            entry = {"time": iso(t), "file": f"wind/{stamp(t)}.bin.gz"}
            store.write(entry["file"], gzip.compress(packed.tobytes(), 9, mtime=0))
            have[iso(t)] = entry
            log(f"[wind] {i + 1}/{len(jobs)} {iso(t)} from the {run:%d %b %H}:00 run, {lead} h ahead, up to {np.hypot(east, north).max():.0f} m/s")
    section.update(source="NOAA GFS 0.25°, 10 m wind", width=1440, height=721, lon0=0.0, lat0=90.0, lonStep=0.25, latStep=-0.25,
                   min=-WIND_RANGE, max=WIND_RANGE, frames=[f for t, f in sorted(have.items()) if parse(t) >= times[0]])
    if failed and not any(parse(t) >= now for t in have):
        raise failed


# ---- Currents: Copernicus Marine ----

CURRENTS = "cmems_mod_glo_phy_anfc_merged-uv_PT1H-i"
NO_SEA = -32768


def to_grid(values, rows, cols):
    """Cell means on a 0.25 deg grid, NaN where there's no sea."""
    ok = np.isfinite(values)
    cell = (rows[:, None] * 1440 + cols[None, :])[ok]
    count = np.bincount(cell, minlength=720 * 1440)
    total = np.bincount(cell, values[ok], minlength=720 * 1440)
    return np.where(count, total / np.maximum(count, 1), np.nan).reshape(720, 1440)


def update_currents(store, section, now):
    have = {f["time"]: f for f in section.get("frames", [])}
    times = steps(now, CURRENTS_AHEAD)
    todo = [t for t in times if iso(t) not in have]
    if todo:
        import copernicusmarine
        data = copernicusmarine.open_dataset(dataset_id=CURRENTS, variables=["uo", "vo"])
        lat, lon = data["latitude"].values, data["longitude"].values
        rows = np.clip(((90 - lat) / 0.25).astype(int), 0, 719)
        cols = ((lon + 180) / 0.25).astype(int) % 1440

        def read(t):
            hour = data.sel(time=np.datetime64(t.replace(tzinfo=None), "ns")).squeeze(drop=True)
            return [to_grid(hour[name].values.astype(np.float64), rows, cols) for name in ("uo", "vo")]

        # Four at a time, a batch at once, so memory stays modest
        def hours():
            with ThreadPoolExecutor(4) as pool:
                for at in range(0, len(todo), 4):
                    yield from zip(todo[at:at + 4], pool.map(read, todo[at:at + 4]))

        for i, (t, (east, north)) in enumerate(hours()):
            sea = np.isfinite(east) & np.isfinite(north)
            if sea.mean() < 0.5:
                raise RuntimeError(f"currents for {iso(t)} are {sea.mean() * 100:.0f}% sea")
            packed = np.full((720, 1440, 2), NO_SEA, "<i2")
            packed[sea] = np.clip(np.round(np.stack([east[sea], north[sea]], -1) * 1000), -32767, 32767)
            entry = {"time": iso(t), "file": f"currents/{stamp(t)}.bin.gz"}
            store.write(entry["file"], gzip.compress(packed.tobytes(), 9, mtime=0))
            have[iso(t)] = entry
            log(f"[currents] {i + 1}/{len(todo)} {iso(t)}, up to {np.hypot(east[sea], north[sea]).max():.1f} m/s")
    section.update(source="Copernicus Marine Service, Global Ocean Physics Analysis and Forecast, surface", width=1440, height=720,
                   lon0=-179.875, lat0=89.875, lonStep=0.25, latStep=-0.25,
                   frames=[f for t, f in sorted(have.items()) if parse(t) >= times[0]])


def tidy(store, latest, now):
    """Deletes files past KEEP_HOURS that latest.json doesn't list."""
    listed = {f[key] for part in ("clouds", "wind", "currents") for f in latest.get(part, {}).get("frames", [])
              for key in ("image", "storms", "file") if key in f}
    oldest = stamp(now - timedelta(hours=KEEP_HOURS))
    old = [name for part in ("clouds", "wind", "currents") for name in store.names(part)
           if name not in listed and re.match(r"\w+/\d{10}[a-z]?\.", name) and name.split("/")[1][:10] < oldest]
    store.delete(old)
    if old:
        log(f"[tidy] {len(old)} old files deleted")


def main():
    parser = argparse.ArgumentParser()
    where = parser.add_mutually_exclusive_group(required=True)
    where.add_argument("--out")
    where.add_argument("--r2", action="store_true")
    parser.add_argument("--only", nargs="*", choices=["clouds", "wind", "currents"])
    args = parser.parse_args()
    store = R2() if args.r2 else Folder(args.out)
    now = datetime.now(timezone.utc)
    latest = json.loads(store.read("latest.json") or b"{}")
    before = json.dumps(latest, sort_keys=True)
    failed = []
    for name, update in (("clouds", update_clouds), ("wind", update_wind), ("currents", update_currents)):
        if args.only and name not in args.only:
            continue
        started = time.time()
        section = latest.get(name, {})
        try:
            update(store, section, now)
        except Exception:
            traceback.print_exc()
            failed.append(name)
        if section.get("frames"):
            latest[name] = section
        log(f"[{name}] {len(section.get('frames', []))} frames, {time.time() - started:.0f} s")
    if json.dumps(latest, sort_keys=True) != before:
        latest["updated"] = iso(now)
        store.write("latest.json", json.dumps(latest, separators=(",", ":"), ensure_ascii=False).encode())
        log("[latest] written")
    tidy(store, latest, now)
    if failed:
        sys.exit(f"Failed: {', '.join(failed)}")


if __name__ == "__main__":
    main()

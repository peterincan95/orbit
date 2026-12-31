# Orbit's live data

Fetches the newest clouds, wind and ocean currents every hour and publishes them to Cloudflare R2, where Orbit reads them. Nothing here runs in the browser.

| Layer | Source | Frames |
|---|---|---|
| Clouds and storm tops | NOAA GMGSI infrared mosaic, with GFS ground temperature and cloud cover to tell cloud from frozen ground (AWS, no account) | hourly, about 40 minutes old |
| Wind, 10 m | NOAA GFS 0.25° (AWS, no account) | 3-hourly, to 6 hours ahead |
| Ocean currents, surface | Copernicus Marine GLOBAL_ANALYSISFORECAST_PHY_001_024 (free account) | 3-hourly, to 24 hours ahead |

`build.py` describes the files. Each run fetches only what's missing and writes `latest.json` last. If a source fails, its last frames stay up and the run is marked failed.

## Try it

```powershell
pip install -r requirements.txt
```

```powershell
python -u build.py --out ../public/data/live
```

The first run fetches a day (a few minutes). `--only clouds` does one layer.

## Set it up

This folder is meant to be the root of its own public repo, so the workflow is on the default branch (GitHub only runs schedules from there) and Actions minutes are free.

Repo secrets:

- `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`: an R2 API token with Object Read & Write on the `orbit-data` bucket only
- `COPERNICUSMARINE_SERVICE_USERNAME`, `COPERNICUSMARINE_SERVICE_PASSWORD`

Then run **Update the live data** once by hand from the Actions tab. It writes to `orbit-data/live/`.

## Hourly timer

GitHub's own schedule in `update.yml` hasn't been starting runs, so a small Cloudflare Worker, `orbit-feed-timer` (`timer/`), starts the workflow at 47 minutes past each hour. Run these from the Orbit repo root:

```powershell
npx wrangler deploy --config feed/timer/wrangler.jsonc
```

```powershell
npx wrangler secret put GITHUB_TOKEN --name orbit-feed-timer
```

`GITHUB_TOKEN` is a fine-grained GitHub token for the `orbit-feed` repo only, with Actions read and write. When it expires the runs stop: make a new one and run the second command again.

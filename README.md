# Globe Visual

A reusable template for interactive, cinematic globes: textured Earth, physically based atmosphere, clouds, sun glint, city lights, and a camera lens (bloom, motion blur, chromatic aberration, vignette, grain). Three.js, TypeScript and Vite. No framework.

Made for global to continental views. Zoom runs from the whole globe with a margin to the globe just covering the screen.

## Run it

```powershell
npm install
```

```powershell
npm run dev
```

`npm run build` writes a static site to `dist/`, without the dev editor.

## Start a new project from it

1. Copy the folder without `node_modules`, `dist`, `.cache`, `Data` and `Inspo`. The built textures in `public/textures` are all the app needs.
2. Change `name` in `package.json` and the port in `vite.config.ts`.
3. Keep it beside `carto-dev-editor`, or fix that path in `package.json`.
4. Tune the look with the dev editor's Global settings. It saves to `src/config.js`.

## Where things are

| File | What |
|---|---|
| `src/config.js` | Every look, camera and performance setting |
| `src/strings.js` | All text on the page |
| `src/main.ts` | The page: sun slider, dev editor wiring |
| `src/editor-fields.ts` | Dev only: slider ranges for the editor, read from the comments in `config.js` |
| `src/globe/index.ts` | `createGlobe(canvas)`: the render loop and the public API |
| `src/globe/earth.ts` | The globe's shader: land, sea, clouds, night, air |
| `src/globe/atmosphere.ts` | Scattering tables, redrawn only when the air's settings change |
| `src/globe/lens.ts` | Motion blur, bloom and the final grade; film looks (`CONFIG.film`) replace every lens setting |
| `src/ui/intro.ts`, `src/ui/menu.ts` | The opening (black, title, menu) and the menu across the top |
| `src/ui/film.ts` | The film look on the menu and title: tint, softness, fringes, glow, grain, scan lines, weave, flicker |
| `src/globe/controls.ts` | Globe and horizon views, drag to spin, right-drag to turn the horizon, inertia, zoom limits, keyboard |
| `src/globe/textures.ts` | Preview, base and detail texture loading |
| `src/globe/tiles.ts` | Streaming map tiles: which the view needs, the cache, the page table |
| `src/globe/field.ts` | A day of ERA5 wind, two hours at a time on the CPU, keeping time with the clouds; the `Flow` the streams read |
| `src/globe/streams.ts` | A flow as moving streams (the wind, the ocean currents): particles and their trails, on the CPU |
| `src/globe/currents.ts` | The ocean's surface currents, a `Flow` with no value on land |
| `src/globe/plankton.ts` | Chlorophyll on the GPU; the earth shader colours the sea by it and makes the blooms glow |
| `src/globe/fires.ts` | Wildfire hotspots as glowing points |
| `src/globe/cloud-cover.ts` | How much the clouds hide a point on the ground, for layers drawn after the globe (fires, currents) |
| `src/globe/storms.ts` | Satellite clouds looping a day, lightning, aurora: frames on the GPU, flash scheduling, the shader's uniforms |
| `src/layers/ocean-fires.ts` | Builds the plankton's colour table and the fires' colours and sizes from their ramps |
| `src/shared/` | Colour ramps, copied from carto-dev-editor |

## Add data

The globe has radius 1. Place things with `toWorld(longitude, latitude, altitude)`, altitude in Earth radii. Anything behind the globe is hidden, and colours above 1 glow.

```ts
import { Color, Mesh, MeshBasicMaterial, SphereGeometry } from "three";

const dot = new Mesh(new SphereGeometry(0.01), new MeshBasicMaterial({ color: new Color(4, 1.5, 0.4) }));
globe.toWorld(-74, 40.7, 0, dot.position);
const remove = globe.addLayer({
  object: dot,
  update: (seconds) => {
    dot.scale.setScalar(1 + 0.3 * Math.sin(seconds * 3));
    return true;   // keep drawing: it's animated
  },
});
```

Give each data layer its own object in `CONFIG` and a Symbology entry in `src/main.ts` (see the `carto-dev-editor` skill).

### Weather: ERA5

A day of ECMWF's ERA5 reanalysis, hourly, for the same 24 hours as the satellite clouds (9 Oct 2024 18:00 to 10 Oct 17:00 UTC), at 0.25°: the wind 10 m up. It's in the Layers menu, and plays with the clouds: the globe keeps two hours and blends them at the clouds' time, fetching the next hour ahead, and the clouds' clock waits at each hour until ERA5 has it too (`storms.waitFor`).

- **Wind** is drawn as streams (`CONFIG.wind`): particles born at random points on the screen (fewer towards the horizon), carried by the wind, each trailing the places it has been. Their speed follows how much ground the screen spans (`followZoom`), and the air between them and the eye dims them. While they're up the scene is drawn with MSAA (`antialias` samples) to smooth them.

`public/data/era5/` (24 hours, 24 MB) is built from Google's public copy of ERA5 (ARCO-ERA5, Zarr; no account), one chunk per variable per hour; with no arguments it takes the clouds' hours from `public/data/storms/meta.json`:

```powershell
python -P -u scripts/prep_era5.py
```

About 2 minutes (48 fields, 6 at once; cached in `.cache/era5`). Each hour packs 2 bytes a cell: wind east and wind north (−40 to 40 m/s). The globe loads it (`globe.field`).

### Ocean: currents and plankton

Both from the Copernicus Marine Service's global analysis and forecast models, the daily mean for 10 Oct 2024 (the clouds' day), on ERA5's 0.25° grid, and in the Layers menu. Each loads the first time it's switched on.

- **Ocean currents** (`CONFIG.currents`, GLOBAL_ANALYSISFORECAST_PHY_001_024, uo and vo at the surface): streams like the wind's, with their own settings. Particles are born only on the sea, and fade out and are born again on reaching the coast. Unlike the wind they're under the clouds, hidden by how thick they are like the city lights (`src/globe/cloud-cover.ts`, which reads the earth shader's cloud uniforms where the line of sight crosses the cloud layer).
- **Plankton** (`CONFIG.plankton`, GLOBAL_ANALYSISFORECAST_BGC_001_028, surface chlorophyll): the ramp's colour replaces the sea's, and the blooms give their own light (`glow`, `night`), under the clouds. A 256-entry table (`globe.plankton.setLook`), so Symbology edits need no shader changes; it shares the texture slots the temperature layer had.

Needs a free Copernicus Marine account; sign in once, then build both (`public/data/currents`, 1.9 MB; `public/data/plankton`, 0.4 MB; downloads cached in `.cache/ocean`):

```powershell
python -c "import copernicusmarine; copernicusmarine.login()"
```

```powershell
python -P -u scripts/prep_ocean.py
```

### Wildfires

NASA FIRMS hotspots (VIIRS on Suomi NPP, 375 m, vegetation fires only) for 22 Jun 2023, the busiest June day of Canada's record season, for the whole globe: glowing points coloured and sized by fire radiative power on a blackbody ramp (`CONFIG.fires`), flickering, under the clouds like the city lights (thin cloud dims them by `night.cloudBlock`, deep cloud hides them), dimmed by the air and where they crowd at the globe's edge. `public/data/fires` (70,000 fires, 0.4 MB), from FIRMS's public yearly archive (385 MB into `.cache/firms`, no key); pass a date to pick another day of 2023:

```powershell
python -P -u scripts/prep_fires.py
```

Also on the globe: `setHour(0–24)`, `setTime(date)`, `controls.setView(lon, lat, zoom)`, `refresh()` after changing `CONFIG`, `stats()`, and `measure()` for frame cost in ms.

## Storms: satellite clouds, lightning, aurora

The clouds are a day of real weather, 9 Oct 2024 18:00 to 10 Oct 2024 17:00 UTC, as Hurricane Milton came ashore in Florida. They come from NOAA's Global Mosaic of Geostationary Satellite Imagery (GMGSI): GOES, Meteosat and Himawari blended hourly, infrared, about 8 km a pixel, 72.7°S to 72.7°N. The shader reads each frame's cloud-top temperature: warmer than `clouds.clearAt` is clear, colder than `clouds.solidAt` is solid, colder is taller. Noise adds detail finer than the data (`clouds.detail`). Near the poles, where the mosaic stops, the still cloud map takes over.

Lightning flashes in the coldest storm tops of each hour (estimated, not lightning data): `scripts/prep_storms.py` lists them on a 0.5° grid and `storms.ts` picks places from that list, several strokes each, `lightning.rate` a second over the whole globe. They're weighted towards the tropics, as real lightning is: half as likely at `lightning.tropics` degrees from the equator, and next to none past about 60°.

The aurora is an oval round each magnetic pole (2024 positions), larger and further south on the night side, its size from `aurora.kp`. The real storm reached Kp 8.7 late on 10 Oct, a day after the clouds; the aurora is shown at that strength throughout. It's drawn as light in the air from about 90 to 420 km up: oxygen green low, red higher.

```powershell
python -u scripts/prep_storms.py
```

Downloads 24 hourly files (about 175 MB) into `.cache/gmgsi` from AWS (`noaa-gmgsi-pds`, no account) and writes `public/data/storms` (26 MB): one 4096 × 2048 frame an hour and `meta.json` with the storm cells. About a minute.

## Textures

`npm run textures` rebuilds `public/textures` from `Data/GlobeTextures` (a few minutes; needs Python with NumPy and Pillow). To redo only some sets: `node scripts/encode_textures.mjs sky sea`.

| Set | Holds | Detail |
|---|---|---|
| `day` | Colour (alpha: the old water mask, unused) | 4k base |
| `relief` | Terrain slopes from GEBCO 2026 | 4k base |
| `sky` | City lights, clouds | 4k base, 8k tiles |
| `sea` | Ocean depth from GEBCO 2026, water mask | 4k base |

`npm run tiles` (`python -u scripts/prep_tiles.py`, about 2 minutes) builds `public/tiles`: colour, relief and ocean depth as streaming tiles, levels 3–6 (8k to 64k across; relief to level 6, about 0.6 km a pixel; colour and ocean depth to level 5). They're about 440 MB and not in git. `src/globe/tiles.ts` loads the tiles for the part of the globe in view, at about a map pixel per screen pixel, into a fixed cache (`CONFIG.performance.tileCache`) and fades each one in.

GEBCO's slopes and depths are calibrated to the earlier bump map and Bathymetry.png (`scripts/gebco.py`, saved in `.cache/gebco_calibration.json`), so the look stays the same with more detail. The GeoTIFFs are read from the shared data folder, `../shared-data/gebco/2026/gebco_2026_geotiff` (set `SHARED_DATA` to put it elsewhere). The first run copies GEBCO's eight GeoTIFFs into one 7.5 GB file in `.cache`.

The page shows a 40 KB preview, then the 4k bases, then the tiles for the view (skipped on phones).

## Publish

The live site is https://peterincan95.github.io/orbit/ (repo peterincan95/orbit). Work happens on `dev`. Merging into `main` deploys it to GitHub Pages (`.github/workflows/deploy-pages.yml`).

The streaming tiles aren't in git. They load from Cloudflare R2: bucket `orbit-data` at https://orbit-data.peteratwoodmaps.com/2026-12/, set as `VITE_TILES_URL` in the workflow. Its CORS rules allow the Pages site and the dev server.

After rebuilding the tiles:

1. Upload them to a new version folder: `node scripts/upload_tiles.mjs orbit-data <version>`. This needs a one-time `npx wrangler login`. It runs 16 uploads at once and, if stopped, carries on where it left off.
2. Point `VITE_TILES_URL` at that folder.

Everything else in `public/` (the base textures, ERA5 and storm data) is in git and goes out with the site.

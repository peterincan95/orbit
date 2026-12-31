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
| `src/ui/intro.ts` | The opening: black, then the title |
| `src/ui/info.ts` | The info window: data credits from `src/strings.js` |
| `src/ui/menu.ts`, `src/ui/clock.ts` | The menu behind the top left icon; the clock beside the top right one, in UTC or local time |
| `src/ui/film.ts` | The film look on the menu and title: tint, softness, fringes, glow, grain, scan lines, weave, flicker |
| `src/globe/controls.ts` | Globe and horizon views, drag to spin, right-drag to turn the horizon, inertia, zoom limits, keyboard |
| `src/globe/textures.ts` | Preview, base and detail texture loading |
| `src/globe/tiles.ts` | Streaming map tiles: which the view needs, the cache, the page table |
| `src/globe/feed.ts` | The live weather's list of frames, looked at again every few minutes |
| `src/globe/field.ts` | Wind and ocean currents on the CPU: the two frames either side of the time shown, blended; the `Flow` the streams read |
| `src/globe/streams.ts` | A flow as moving streams (the wind, the ocean currents): particles and their trails, on the CPU |
| `src/globe/cloud-cover.ts` | How much the clouds hide a point on the ground, for layers drawn after the globe (the currents) |
| `src/globe/storms.ts` | Satellite clouds: the crossfade to each new picture, the replay; lightning, aurora |
| `src/globe/geo.ts` | Places, the sun's position, the Earth's angle against the stars |
| `feed/` | The job that fetches the live weather (its own repo when published) |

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

### The live clock and weather

`globe.mode` is one of:

- **live** (the start): the sun, stars and month are the computer clock's, and the weather is the newest there is. A new cloud picture crossfades in over `CONFIG.live.crossfade` seconds.
- **replay** (`globe.replay()`): the last 24 hours at `CONFIG.live.replaySpeed` hours a second, clouds blended from hour to hour, wind and currents keeping time, then live again.
- **set** (`globe.setTime()`, `setHour()`, the sliders): the clock stops there. Only the sun, stars and month follow it; the weather stays the newest. `globe.goLive()` starts it again.

While the clock runs the Earth turns under the camera, in both views: the orbit is fixed against the stars. It starts from the point under the sun (`CONFIG.orbit.node` is measured from there), so it opens at sunrise at any hour. The globe view leans by `CONFIG.view.tilt`.

`feed/build.py` makes the frames and `latest.json` lists them; `src/globe/feed.ts` reads it. On the dev server they come from `public/data/live` (not in git):

```powershell
python -u feed/build.py --out public/data/live
```

The published site reads them from `VITE_FEED_URL`. With no weather at all the still cloud map serves.

Wildfires and plankton were taken out for now. Their prep scripts (`scripts/prep_fires.py`, `scripts/prep_ocean.py`) are still here, and their layers are in git on `dev` (`src/globe/fires.ts`, `src/globe/plankton.ts`).

Also on the globe: `setHour(0–24)`, `setTime(date)`, `goLive()`, `replay()`, `controls.setView(lon, lat, zoom)`, `refresh()` after changing `CONFIG`, `stats()`, and `measure()` for frame cost in ms.

## Storms: satellite clouds, lightning, aurora

The clouds are NOAA's Global Mosaic of Geostationary Satellite Imagery (GMGSI): GOES, Meteosat and Himawari blended hourly, infrared, about 8 km a pixel, 72.7°S to 72.7°N. The shader reads each frame's cloud-top temperature: warmer than `clouds.clearAt` is clear, colder than `clouds.solidAt` is solid, colder is taller. Noise adds detail finer than the data (`clouds.detail`). Near the poles, where the mosaic stops, the still cloud map takes over.

Lightning flashes in the coldest storm tops of each hour (estimated, not lightning data): `feed/build.py` lists them on a 0.5° grid and `storms.ts` picks places from that list, several strokes each, `lightning.rate` a second over the whole globe. They're weighted towards the tropics, as real lightning is: half as likely at `lightning.tropics` degrees from the middle of their belt, which follows the sun north and south by `lightning.season`.

The aurora is an oval round each magnetic pole (2024 positions), larger and further south on the night side, its size from `aurora.kp`. It isn't live. It's drawn as light in the air from about 90 to 420 km up: oxygen green low, red higher.

## Textures

`npm run textures` rebuilds `public/textures` from `Data/GlobeTextures` (a few minutes; needs Python with NumPy and Pillow). To redo only some sets: `node scripts/encode_textures.mjs sky sea`.

| Set | Holds | Detail |
|---|---|---|
| `months/day-01` … `day-12` | Colour for each month: NASA Blue Marble Next Generation, 2004 (`scripts/prep_months.py`) | 4k base |
| `relief` | Terrain slopes from GEBCO 2026 | 4k base |
| `sky` | City lights (Natural Earth III), clouds (Solar System Scope, CC BY 4.0) | 4k base, 8k tiles |
| `sea` | Ocean depth from GEBCO 2026, water mask (Natural Earth III) | 4k base |

`npm run tiles` (`python -u scripts/prep_tiles.py`, about 2 minutes) builds `public/tiles`: colour, relief and ocean depth as streaming tiles, levels 3–6 (8k to 64k across; relief to level 6, about 0.6 km a pixel; colour and ocean depth to level 5). They're about 440 MB and not in git. `src/globe/tiles.ts` loads the tiles for the part of the globe in view, at about a map pixel per screen pixel, into a fixed cache (`CONFIG.performance.tileCache`) and fades each one in.

GEBCO's slopes and depths are calibrated to the earlier bump map and Bathymetry.png (`scripts/gebco.py`, saved in `.cache/gebco_calibration.json`), so the look stays the same with more detail. The GeoTIFFs are read from the shared data folder, `../shared-data/gebco/2026/gebco_2026_geotiff` (set `SHARED_DATA` to put it elsewhere). The first run copies GEBCO's eight GeoTIFFs into one 7.5 GB file in `.cache`.

Colour has a map for each month. `python -P -u scripts/prep_months.py` downloads the 12 originals (1.8 GB, into `.cache/bmng`) and builds the tiles `public/tiles/day-01` … `day-12` (422 MB, levels 3–5) and the bases; `node scripts/encode_textures.mjs --months` compresses the bases. When the month changes, the tiles fade to the base, the bases crossfade (`CONFIG.land.monthFade`) and the new month's tiles fade in. The older single `day` tiles are only for the version on `main`.

The page shows a 40 KB preview, then the 4k bases, then the tiles for the view (skipped on phones).

## Publish

The live site is https://peterincan95.github.io/orbit/ (repo peterincan95/orbit). Work happens on `dev`. Merging into `main` deploys it to GitHub Pages (`.github/workflows/deploy-pages.yml`).

The streaming tiles aren't in git. They load from Cloudflare R2: bucket `orbit-data` at https://orbit-data.peteratwoodmaps.com/2026-12/, set as `VITE_TILES_URL` in the workflow. Its CORS rules allow the Pages site and the dev server.

After rebuilding the tiles:

1. Upload them to a new version folder: `node scripts/upload_tiles.mjs orbit-data <version>`. This needs a one-time `npx wrangler login`. It uploads in batches, 20 files at once, and, if stopped, carries on where it left off.
2. Point `VITE_TILES_URL` at that folder.

The live weather is at https://orbit-data.peteratwoodmaps.com/live/ (`VITE_FEED_URL`), written hourly by the job in `feed/`; its README has the setup.

The base textures in `public/textures` are in git and go out with the site.

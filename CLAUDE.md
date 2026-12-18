# Globe Visual

Orbit: a scenic flight round the Earth, built on what began as a cinematic globe template. README.md has the file map, data layer API and texture pipeline.

- The app: in the horizon view the camera is locked and flies its own orbit (`CONFIG.orbit`): a fixed path, a great circle at 45° inclination, starting at sunrise. The Globe/Horizon toggle (bottom left) hands the globe to the user in the globe view; on return the camera glides back onto the path, wherever the user went. Restart (bottom right) replays the opening; a reload carries on from where the orbit was. The page opens from black, shows the title card (bold yellow title and a copyright line, with its own old-film grain, gate weave, halation, flicker and dust: `src/ui/title-card.ts`, `CONFIG.title`; `__title.preview()` holds it up on the dev server), then the menu (Layers, Look, Settings) across the top, shown while the pointer is in the top third (`src/ui/`). Look applies the film looks; Layers switches clouds, lightning and aurora, each fading over `CONFIG.layers.fade` (lightning needs the clouds, so it greys out without them); Settings has time of day and orbit position (the orbit speeds along its path to it).

- Look settings live in `src/config.js` and UI text in `src/strings.js` (Peter writes the copy). The dev editor loads on the dev server only. Use the `carto-dev-editor` skill when adding features.
- Keep `src/globe/` free of page code and frameworks.
- Peter's choices: no camera tilt for now; the sun is fixed to the Earth (the slider is time of day); two views, globe (zoom stops when the globe just covers the screen) and horizon (the globe's edge across the middle of the screen, set in `CONFIG.horizon`); no panning; realistic base, slightly graded so data stands out; desktop first, phones supported.
- The globe is drawn by one full-screen shader (ray against sphere), not a mesh. Data layers go in a second scene over an invisible depth sphere.
- Colour, relief and ocean depth stream in as tiles for the view (`src/globe/tiles.ts`, built by `npm run tiles` from GEBCO 2026 and the colour map; `public/tiles` is not in git). The shader can bind only 16 textures, so the sets share one page-table texture; check the count when adding maps.
- Textures sample with explicit gradients (`textureGrad`), which avoids a seam at the date line. Keep that when adding maps.
- It must stay smooth on Intel integrated graphics at 1080p. Check with `__globe.measure()` on the dev server; times vary a lot with the GPU's clock, so take medians.
- Data that should look like part of the air goes through `globe.raster` (drawn in the earth shader, above the clouds). Its look is a 256-entry table built in JS from the layer's ramp, so Symbology edits need no shader changes. Other data goes in `addLayer`.
- Weather layers (GEOS-FP, 10–16 Dec 2026): humidity is TQV (Claude's pick for Peter's "hourly humidity"; RH would need T and pressure too), temperature is T2M, wind is the speed from U10M/V10M. `public/data/<layer>` is built by `scripts/prep_weather.py`. One at a time on the globe; the menu has None.
- Clouds are satellite infrared for 9–10 Oct 2024 (Milton), looping a day; the sun is set to that date. Lightning is placed in the coldest storm tops (estimated, Peter's pick); the aurora is fixed at Kp 8 (Peter allowed fudging the time). `src/globe/storms.ts`, built by `scripts/prep_storms.py`. The shader binds all 16 textures now: anything new must share one.
- `Data/` and `Inspo/` are not in git.
- Published at https://peterincan95.github.io/orbit/ (repo peterincan95/orbit): work on `dev`, merging to `main` deploys. The tiles load from R2 (`orbit-data`); README's Publish section has the steps.
- Commit only when asked.

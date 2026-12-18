# Globe Visual

Template for cinematic globes, meant to be copied into new projects. README.md has the file map, data layer API and texture pipeline.

- Look settings live in `src/config.js` and UI text in `src/strings.js` (Peter writes the copy). The dev editor loads on the dev server only. Use the `carto-dev-editor` skill when adding features.
- Keep `src/globe/` free of page code and frameworks.
- Peter's choices: no camera tilt for now; the sun is fixed to the Earth (the slider is time of day); two views, globe (zoom stops when the globe just covers the screen) and horizon (the globe's edge across the middle of the screen, set in `CONFIG.horizon`); no panning; realistic base, slightly graded so data stands out; desktop first, phones supported.
- The globe is drawn by one full-screen shader (ray against sphere), not a mesh. Data layers go in a second scene over an invisible depth sphere.
- Textures sample with explicit gradients (`textureGrad`), which avoids a seam at the date line. Keep that when adding maps.
- It must stay smooth on Intel integrated graphics at 1080p. Check with `__globe.measure()` on the dev server; times vary a lot with the GPU's clock, so take medians.
- Data that should look like part of the air goes through `globe.raster` (drawn in the earth shader, above the clouds). Its look is a 256-entry table built in JS from the layer's ramp, so Symbology edits need no shader changes. Other data goes in `addLayer`.
- Weather layers (GEOS-FP, 10–16 Dec 2026): humidity is TQV (Claude's pick for Peter's "hourly humidity"; RH would need T and pressure too), temperature is T2M, wind is the speed from U10M/V10M. `public/data/<layer>` is built by `scripts/prep_weather.py`. One at a time on the globe; the menu has None.
- `Data/` and `Inspo/` are not in git.
- Commit only when asked. Nothing is published.

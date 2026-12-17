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
| `src/globe/lens.ts` | Motion blur, bloom and the final grade |
| `src/globe/controls.ts` | Drag, inertia, zoom limits, keyboard |
| `src/globe/textures.ts` | Preview, base and detail texture loading |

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

Also on the globe: `setHour(0–24)`, `setTime(date)`, `controls.setView(lon, lat, zoom)`, `refresh()` after changing `CONFIG`, `stats()`, and `measure()` for frame cost in ms.

## Textures

`npm run textures` rebuilds `public/textures` from `Data/GlobeTextures` (about 2.5 minutes; needs Python with NumPy and Pillow). To redo only some sets: `node scripts/encode_textures.mjs sky sea`.

| Set | Holds | Detail |
|---|---|---|
| `day` | Colour, and a water mask with rivers and lakes | 16k |
| `relief` | Terrain slopes | 8k |
| `sky` | City lights, clouds | 8k |
| `sea` | Ocean depth | 4k |

The page shows a 40 KB preview, then the 4k base (4.3 MB), then the detail tiles (22 MB, skipped on phones). They stay compressed in graphics memory: about 300 MB on desktop, 43 MB on phones.

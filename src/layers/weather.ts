// Weather from NASA's GEOS-FP model, one variable at a time: a week of hourly
// frames each (scripts/prep_weather.py), played as a loop inside the air.
// Only the shown variable is on the graphics card; others load when chosen.
import { CONFIG } from "../config.js";
import type { Globe } from "../globe";
import type { RasterGrid } from "../globe/raster";
import { position, rampRgbAt } from "../shared/ramp.js";

/** The variables, in menu order. Each has public/data/<id>/ and CONFIG[id]. */
export const WEATHER = ["humidity", "temperature", "wind"] as const;
export type WeatherId = (typeof WEATHER)[number];

export interface WeatherMeta extends RasterGrid {
  units: string;
  minValue: number;
  maxValue: number;
  frames: number;
  times: string[];
}

async function bytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  const raw = new Uint8Array(await response.arrayBuffer());
  // Some servers unzip it on the way (Content-Encoding), some don't
  if (raw[0] !== 0x1f || raw[1] !== 0x8b) return raw;
  const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export function createWeather(globe: Globe) {
  const loaded = new Map<WeatherId, Promise<{ meta: WeatherMeta; frames: Uint8Array }>>();
  let current: WeatherId | null = null;
  let meta: WeatherMeta | null = null;
  const hidden = new Set<WeatherId>();   // the editor's eye buttons, never saved

  /** Colour and opacity for each stored byte, from the layer's config. */
  function table(id: WeatherId, info: WeatherMeta) {
    const cfg = CONFIG[id], out = new Uint8Array(256 * 4);
    const fadeFrom = Math.min(cfg.transparentBelow, cfg.opaqueAbove - 0.001);
    for (let i = 0; i < 256; i++) {
      const lo = info.minValue ?? 0;
      const value = lo + (i / 255) * (info.maxValue - lo);
      const t = Math.min(1, Math.max(0, position(value, cfg)));
      const [r, g, b] = rampRgbAt(cfg.colormap, t, cfg.reverseColormap);
      const x = Math.min(1, Math.max(0, (t - fadeFrom) / (cfg.opaqueAbove - fadeFrom)));
      out.set([r, g, b, Math.round(x * x * (3 - 2 * x) * cfg.opacity * 255)], i * 4);
    }
    return out;
  }

  function refresh() {
    if (!current || !meta) {
      globe.raster.setLook({ table: new Uint8Array(1024), height: 0, glow: 0, visible: false });
    } else {
      const cfg = CONFIG[current];
      globe.raster.setLook({ table: table(current, meta), height: cfg.height, glow: cfg.glow, visible: !hidden.has(current) });
    }
    globe.wake();
  }

  function load(id: WeatherId) {
    if (!loaded.has(id)) {
      const path = `data/${id}/`;
      const job = Promise.all([
        fetch(`${path}meta.json`).then((r) => r.json() as Promise<WeatherMeta>),
        bytes(`${path}frames.bin.gz`),
      ]).then(([info, frames]) => ({ meta: info, frames }));
      job.catch(() => loaded.delete(id));   // try again next time
      loaded.set(id, job);
    }
    return loaded.get(id)!;
  }

  /** Shows one variable, or none. Resolves once it's on the globe. */
  async function show(id: WeatherId | null) {
    current = id;
    if (!id) {
      meta = null;
      refresh();
      return;
    }
    const data = await load(id);
    if (current !== id) return;   // chosen again meanwhile
    meta = data.meta;
    globe.raster.setData(data.frames, data.meta, data.meta.frames);
    refresh();
  }

  return {
    show,
    refresh,
    get current() { return current; },
    get meta() { return meta; },
    isShown: (id: WeatherId) => !hidden.has(id),
    setShown(id: WeatherId, on: boolean) {
      if (on) hidden.delete(id);
      else hidden.add(id);
      refresh();
    },
  };
}

export type Weather = ReturnType<typeof createWeather>;

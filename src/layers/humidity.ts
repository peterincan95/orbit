// Humidity from NASA's GEOS-FP model: a week of hourly total precipitable
// water vapour (scripts/prep_humidity.py), played as a loop inside the air.
import { CONFIG } from "../config.js";
import type { Globe } from "../globe";
import type { RasterGrid } from "../globe/raster";
import { position, rampRgbAt } from "../shared/ramp.js";

const PATH = "data/humidity/";

export interface HumidityMeta extends RasterGrid {
  variable: string;
  units: string;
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

export function createHumidity(globe: Globe) {
  let meta: HumidityMeta | null = null;
  let shown = true;   // the editor's eye button, never saved

  /** Colour and opacity for each stored byte, from the layer's config. */
  function table() {
    const cfg = CONFIG.humidity, out = new Uint8Array(256 * 4);
    const max = meta?.maxValue ?? 80;
    const fadeFrom = Math.min(cfg.transparentBelow, cfg.opaqueAbove - 0.001);
    for (let i = 0; i < 256; i++) {
      const t = Math.min(1, Math.max(0, position((i / 255) * max, cfg)));
      const [r, g, b] = rampRgbAt(cfg.colormap, t, cfg.reverseColormap);
      const x = Math.min(1, Math.max(0, (t - fadeFrom) / (cfg.opaqueAbove - fadeFrom)));
      out.set([r, g, b, Math.round(x * x * (3 - 2 * x) * cfg.opacity * 255)], i * 4);
    }
    return out;
  }

  function refresh() {
    const cfg = CONFIG.humidity;
    globe.raster.setLook({ table: table(), height: cfg.height, glow: cfg.glow, visible: cfg.visible && shown });
    globe.wake();
  }

  async function load() {
    const [info, frames] = await Promise.all([
      fetch(`${PATH}meta.json`).then((r) => r.json() as Promise<HumidityMeta>),
      bytes(`${PATH}frames.bin.gz`),
    ]);
    meta = info;
    globe.raster.setData(frames, info, info.frames);
    refresh();
  }

  return {
    load,
    refresh,
    get meta() { return meta; },
    get shown() { return shown; },
    set shown(on: boolean) { shown = on; refresh(); },
  };
}

export type Humidity = ReturnType<typeof createHumidity>;

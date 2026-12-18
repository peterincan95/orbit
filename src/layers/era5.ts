// ERA5 weather (scripts/prep_era5.py): temperature colours the ground and the
// wind moves as streams, a day of it keeping time with the clouds. Both are
// switched in the Layers menu (CONFIG.temperature.visible, CONFIG.wind.visible);
// the globe loads the data, and this builds the temperature's colours from its
// ramp in config.
import { CONFIG } from "../config.js";
import type { Globe } from "../globe";
import { position, rampRgbAt } from "../shared/ramp.js";

export function createEra5(globe: Globe) {
  /** Colour and opacity for each temperature byte, from the ramp in config */
  function refresh() {
    const meta = globe.field.meta;
    if (!meta) return;
    const cfg = CONFIG.temperature, out = new Uint8Array(256 * 4);
    const { min, max } = meta.temperature;
    for (let i = 0; i < 256; i++) {
      const t = Math.min(1, Math.max(0, position(min + (i / 255) * (max - min), cfg)));
      const [r, g, b] = rampRgbAt(cfg.colormap, t, cfg.reverseColormap);
      out.set([r, g, b, Math.round(cfg.opacity * 255)], i * 4);
    }
    globe.field.setLook(out, cfg.brightness, cfg.clarity, cfg.glow);
    globe.wake();
  }
  void globe.field.loaded.then(refresh);

  return {
    refresh,
    get meta() { return globe.field.meta; },
  };
}

export type Era5 = ReturnType<typeof createEra5>;

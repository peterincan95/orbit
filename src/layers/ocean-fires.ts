// The colours of the plankton and the fires, from their ramps in config
// (CONFIG.plankton, CONFIG.fires): a 256-entry table for the plankton on the
// sea, and each fire's colour and size. The globe loads the data when a layer
// is first switched on (Layers menu); refresh() builds the looks again.
import { Color } from "three";
import { CONFIG } from "../config.js";
import type { Globe } from "../globe";
import { position, rampRgbAt } from "../shared/ramp.js";

export function createOceanFires(globe: Globe) {
  function plankton() {
    const meta = globe.plankton.meta;
    if (!meta) return;
    const cfg = CONFIG.plankton, out = new Uint8Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      const chlorophyll = Math.pow(10, meta.min + (i / 255) * (meta.max - meta.min));
      const t = Math.min(1, Math.max(0, position(chlorophyll, cfg)));
      const [r, g, b] = rampRgbAt(cfg.colormap, t, cfg.reverseColormap);
      out.set([r, g, b, Math.round(cfg.opacity * 255)], i * 4);
    }
    globe.plankton.setLook(out, cfg.brightness, cfg.glow, cfg.clarity, cfg.night);
  }

  function fires() {
    if (!globe.fires.meta) return;
    const cfg = CONFIG.fires, colour = new Color();
    globe.fires.setLook(
      (power) => position(Math.max(power, 0.01), cfg),
      (t) => {
        const [r, g, b] = rampRgbAt(cfg.colormap, t, cfg.reverseColormap);
        return colour.setRGB(r / 255, g / 255, b / 255, "srgb");
      },
    );
  }

  function refresh() {
    plankton();
    fires();
    globe.wake();
  }
  void globe.plankton.loaded.then(refresh);
  void globe.fires.loaded.then(refresh);

  return { refresh };
}

export type OceanFires = ReturnType<typeof createOceanFires>;

// Phytoplankton for the clouds' day (scripts/prep_ocean.py): Copernicus Marine's
// modelled surface chlorophyll, one byte a cell (its log across the range in
// meta.json) on a 0.25° grid. The earth shader colours the sea by it from a
// 256-entry table the page builds from the ramp, and makes it glow, day and night.
import { ClampToEdgeWrapping, DataTexture, LinearFilter, NoColorSpace, RedFormat, RepeatWrapping, SRGBColorSpace, UnsignedByteType } from "three";
import { CONFIG } from "../config.js";
import { bytes, type FieldGrid } from "./field";

export interface PlanktonMeta extends FieldGrid {
  source: string;
  day: string;
  units: string;
  min: number;
  max: number;
}

export class Plankton {
  readonly uniforms = {
    planktonMap: { value: new DataTexture(new Uint8Array(1), 1, 1, RedFormat) },
    planktonLook: { value: new DataTexture(new Uint8Array(256 * 4), 256, 1) },
    planktonGrid: { value: [1, 0, 1, 0] },
    planktonShown: { value: 0 },
    planktonLookOf: { value: [1, 1, 0.5, 1] },   // brightness as sea colour, glow, how much it thins the haze, glow at night
  };
  meta: PlanktonMeta | null = null;
  bytes = 0;
  /** How much it's shown, 0–1, as it fades */
  shown = 0;
  /** Resolves once the data's range is known */
  readonly loaded: Promise<PlanktonMeta>;
  private resolveLoaded!: (meta: PlanktonMeta) => void;

  constructor() {
    const look = this.uniforms.planktonLook.value;
    look.colorSpace = SRGBColorSpace;
    look.minFilter = look.magFilter = LinearFilter;
    this.loaded = new Promise((resolve) => (this.resolveLoaded = resolve));
  }

  get ready() { return !!this.meta; }

  async load(path: string) {
    const meta = (await (await fetch(`${path}meta.json`)).json()) as PlanktonMeta;
    const data = await bytes(`${path}chl.bin.gz`);
    const texture = new DataTexture(data, meta.width, meta.height, RedFormat, UnsignedByteType);
    texture.colorSpace = NoColorSpace;
    texture.minFilter = texture.magFilter = LinearFilter;
    texture.wrapS = RepeatWrapping;
    texture.wrapT = ClampToEdgeWrapping;
    texture.unpackAlignment = 1;
    texture.needsUpdate = true;
    this.uniforms.planktonMap.value.dispose();
    this.uniforms.planktonMap.value = texture;
    this.bytes = data.byteLength;
    // The shader gives map coordinates (u 0 at 180°W, v 0 at the north pole): turn them into cells
    const cellsU = 360 / meta.lonStep, cellsV = -180 / meta.latStep;
    this.uniforms.planktonGrid.value = [
      cellsU / meta.width, ((-180 - meta.lon0) / meta.lonStep + 0.5) / meta.width,
      cellsV / meta.height, ((90 - meta.lat0) / meta.latStep + 0.5) / meta.height,
    ];
    this.meta = meta;
    this.resolveLoaded(meta);
  }

  /** table: 256 × 4 bytes, sRGB colour and opacity for each chlorophyll byte. brightness: the colours
   *  as the sea's, 0–1; glow: their own light; clarity: how much they thin the haze over them, 0–1;
   *  night: the glow on the night side, against the day's */
  setLook(table: Uint8Array, brightness: number, glow: number, clarity: number, night: number) {
    this.uniforms.planktonLookOf.value = [brightness, glow, clarity, night];
    const look = this.uniforms.planktonLook.value;
    look.image.data!.set(table);
    look.needsUpdate = true;
  }

  /** Eases it on or off. Returns whether it's still fading. */
  update(dt: number, calm: boolean) {
    const goal = CONFIG.plankton.visible && this.ready ? 1 : 0;
    const k = calm ? 1 : Math.min(1, dt / Math.max(0.01, CONFIG.layers.fade));
    this.shown = Math.abs(goal - this.shown) <= k ? goal : this.shown + Math.sign(goal - this.shown) * k;
    this.uniforms.planktonShown.value = this.shown * this.shown * (3 - 2 * this.shown);
    return this.shown !== goal;
  }

  dispose() {
    this.uniforms.planktonMap.value.dispose();
    this.uniforms.planktonLook.value.dispose();
  }
}

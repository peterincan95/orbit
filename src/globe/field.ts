// A day of ERA5 weather on a latitude-longitude grid, hour by hour
// (scripts/prep_era5.py): 4 bytes a cell, r temperature, g wind east, b wind
// north. It keeps time with the satellite clouds (same hours): two hours at a
// time on the graphics card, blended, and the clouds' clock waits for the next
// hour here as it does for its own. The earth shader colours the ground by
// temperature from a 256-entry table built by the page; the wind streams
// (wind.ts) read the same two hours on the CPU.
import {
  ClampToEdgeWrapping, DataArrayTexture, DataTexture, LinearFilter, NoColorSpace, RepeatWrapping, RGBAFormat, SRGBColorSpace,
  UnsignedByteType,
} from "three";
import { CONFIG } from "../config.js";

export interface FieldGrid {
  width: number;
  height: number;
  /** Centre of the first cell, top-left, in degrees */
  lon0: number;
  lat0: number;
  /** Degrees per cell; latStep is negative for north-first rows */
  lonStep: number;
  latStep: number;
}

export interface FieldMeta extends FieldGrid {
  source: string;
  times: string[];
  frames: string[];
  temperature: { units: string; min: number; max: number };
  wind: { units: string; min: number; max: number };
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

export class GroundField {
  readonly uniforms = {
    fieldMap: { value: new DataArrayTexture(new Uint8Array(8), 1, 1, 2) },
    fieldLook: { value: new DataTexture(new Uint8Array(256 * 4), 256, 1) },
    fieldGrid: { value: [1, 0, 1, 0] },
    fieldFrame: { value: [0, 1, 0] },   // layer, next layer, blend
    fieldShown: { value: 0 },
    fieldLookOf: { value: [0.35, 0, 0] },
  };
  meta: FieldMeta | null = null;
  bytes = 0;
  /** How much the temperature layer is shown, 0–1, as it fades */
  shown = 0;
  /** Resolves once the data's ranges are known */
  readonly loaded: Promise<FieldMeta>;
  private resolveLoaded!: (meta: FieldMeta) => void;
  private path = "";
  /** The hour each of the two layers holds, -1 for none */
  private slots = [-1, -1];
  private fetched = new Map<number, Promise<Uint8Array>>();
  private uploading = new Set<number>();
  private windRange: [number, number] = [-40, 40];
  private broken = false;

  constructor(private wake: () => void) {
    const look = this.uniforms.fieldLook.value;
    look.colorSpace = SRGBColorSpace;
    look.minFilter = look.magFilter = LinearFilter;
    this.loaded = new Promise((resolve) => (this.resolveLoaded = resolve));
  }

  get grid(): FieldGrid | null { return this.meta; }
  /** Whether both hours are on hand, so it can be drawn and the wind read */
  get ready() { return this.slots[0] >= 0 && this.slots[1] >= 0; }
  /** Whether anything shows it, so its hours are worth fetching and waiting for */
  get wanted() { return !!this.meta && (CONFIG.temperature.visible || CONFIG.wind.visible || this.shown > 0); }

  async load(path: string) {
    this.path = path;
    const meta = (await (await fetch(`${path}meta.json`)).json()) as FieldMeta;
    this.meta = meta;
    this.windRange = [meta.wind.min, meta.wind.max];
    const texture = new DataArrayTexture(new Uint8Array(meta.width * meta.height * 4 * 2), meta.width, meta.height, 2);
    texture.format = RGBAFormat;
    texture.type = UnsignedByteType;
    texture.colorSpace = NoColorSpace;
    texture.minFilter = texture.magFilter = LinearFilter;
    texture.generateMipmaps = false;
    texture.wrapS = RepeatWrapping;
    texture.wrapT = ClampToEdgeWrapping;
    this.uniforms.fieldMap.value.dispose();
    this.uniforms.fieldMap.value = texture;
    this.bytes = texture.image.data!.byteLength;
    // The shader gives map coordinates (u 0 at 180°W, v 0 at the north pole): turn them into cells
    const cellsU = 360 / meta.lonStep, cellsV = -180 / meta.latStep;
    this.uniforms.fieldGrid.value = [
      cellsU / meta.width, ((-180 - meta.lon0) / meta.lonStep + 0.5) / meta.width,
      cellsV / meta.height, ((90 - meta.lat0) / meta.latStep + 0.5) / meta.height,
    ];
    this.resolveLoaded(meta);
    this.wake();
  }

  /** The hour (fractional, from the first) for a time, wrapped round the day */
  private hourOf(time: Date) {
    const meta = this.meta!, count = meta.frames.length;
    const hours = (time.getTime() - Date.parse(meta.times[0])) / 3600000;
    return Number.isFinite(hours) ? ((hours % count) + count) % count : 0;
  }

  /** Whether an hour is on the graphics card (or nothing needs it, or the data failed to load) */
  has(frame: number) {
    if (!this.wanted || this.broken) return true;
    const count = this.meta!.frames.length;
    return this.slots.includes(((frame % count) + count) % count);
  }

  private fetchFrame(frame: number) {
    const meta = this.meta!;
    frame %= meta.frames.length;
    let job = this.fetched.get(frame);
    if (!job) {
      job = bytes(`${this.path}${meta.frames[frame]}`);
      job.catch(() => this.fetched.delete(frame));   // tried again when next needed
      this.fetched.set(frame, job);
    }
    return job;
  }

  /** Puts an hour in its layer (hour % 2) */
  private upload(frame: number) {
    const meta = this.meta!;
    frame %= meta.frames.length;
    const slot = frame % 2;
    if (this.slots[slot] === frame || this.uploading.has(frame)) return;
    this.uploading.add(frame);
    this.fetchFrame(frame).then((data) => {
      const texture = this.uniforms.fieldMap.value;
      texture.image.data!.set(data, slot * meta.width * meta.height * 4);
      texture.addLayerUpdate(slot);
      texture.needsUpdate = true;
      this.slots[slot] = frame;
      this.fetched.delete(frame);   // the loop comes round again in a while
      this.wake();
    }).catch((error) => {
      this.broken = true;   // the clouds stop waiting for it
      console.error(error);
    }).finally(() => this.uploading.delete(frame));
  }

  /** table: 256 × 4 bytes, sRGB colour and opacity for each temperature byte. brightness: the colours
   *  as ground, 0–1; clarity: how much they thin the haze over them, 0–1; glow: their own light at night */
  setLook(table: Uint8Array, brightness: number, clarity: number, glow: number) {
    this.uniforms.fieldLookOf.value = [brightness, clarity, glow];
    const look = this.uniforms.fieldLook.value;
    look.image.data!.set(table);
    look.needsUpdate = true;
  }

  /** Wind in m/s at a place: the two hours on hand, each bilinear, blended */
  windAt(lon: number, lat: number, out: [number, number]) {
    const g = this.meta!, data = this.uniforms.fieldMap.value.image.data as Uint8Array;
    const x = ((((lon - g.lon0) / g.lonStep) % g.width) + g.width) % g.width;
    const y = Math.min(g.height - 1.001, Math.max(0, (lat - g.lat0) / g.latStep));
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const x1 = (x0 + 1) % g.width, row0 = y0 * g.width, row1 = (y0 + 1) * g.width;
    const [lo, hi] = this.windRange, scale = (hi - lo) / 255;
    const [sa, sb, f] = this.uniforms.fieldFrame.value;
    const layer = g.width * g.height * 4;
    for (let c = 0; c < 2; c++) {
      let value = 0;
      for (let s = 0; s < 2; s++) {
        const weight = s === 0 ? 1 - f : f;
        if (weight === 0) continue;
        const o = (s === 0 ? sa : sb) * layer + 1 + c;
        const a = data[o + (row0 + x0) * 4], b = data[o + (row0 + x1) * 4];
        const d = data[o + (row1 + x0) * 4], e = data[o + (row1 + x1) * 4];
        const top = a + (b - a) * fx, bottom = d + (e - d) * fx;
        value += (top + (bottom - top) * fy) * weight;
      }
      out[c] = lo + value * scale;
    }
  }

  /** Follows the clouds' time, fetching hours ahead, and eases the temperature on or off.
   *  Returns whether it's still fading. */
  update(dt: number, calm: boolean, time: Date | null) {
    const goal = CONFIG.temperature.visible && this.ready ? 1 : 0;
    const k = calm ? 1 : Math.min(1, dt / Math.max(0.01, CONFIG.layers.fade));
    this.shown = Math.abs(goal - this.shown) <= k ? goal : this.shown + Math.sign(goal - this.shown) * k;
    this.uniforms.fieldShown.value = this.shown * this.shown * (3 - 2 * this.shown);
    const fading = this.shown !== goal;
    if (!this.meta || !this.wanted) return fading;

    const count = this.meta.frames.length;
    const hour = this.hourOf(time ?? new Date(CONFIG.clouds.startTime));
    const now = Math.floor(hour), next = (now + 1) % count;
    this.upload(now);
    this.upload(next);
    void this.fetchFrame(now + 2).catch(() => undefined);   // on hand for the hour after
    const slots = this.slots;
    if (slots.includes(now) && slots.includes(next)) {
      this.uniforms.fieldFrame.value = [now % 2, next % 2, hour - now];
    } else if (slots.includes(now)) {
      this.uniforms.fieldFrame.value = [now % 2, now % 2, 0];
    }
    return fading;
  }

  dispose() {
    this.uniforms.fieldMap.value.dispose();
    this.uniforms.fieldLook.value.dispose();
  }
}

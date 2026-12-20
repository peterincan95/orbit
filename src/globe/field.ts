// A day of ERA5 wind on a latitude-longitude grid, hour by hour
// (scripts/prep_era5.py): 2 bytes a cell, wind east and wind north. It keeps
// time with the satellite clouds (same hours): two hours at a time, blended,
// and the clouds' clock waits for the next hour here as it does for its own.
// Only the wind streams (streams.ts) read it, on the CPU.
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
  wind: { units: string; min: number; max: number };
}

/** Something that moves the streams: a flow in m/s east and north at a place */
export interface Flow {
  /** Whether it can be read yet */
  readonly ready: boolean;
  /** The flow at a place into `out`; false where there's none (the land, for the sea) */
  flowAt(lon: number, lat: number, out: [number, number]): boolean;
}

export async function bytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  const raw = new Uint8Array(await response.arrayBuffer());
  // Some servers unzip it on the way (Content-Encoding), some don't
  if (raw[0] !== 0x1f || raw[1] !== 0x8b) return raw;
  const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Bilinear on a grid wrapping east-west: the cells' corners and weights for a place */
export function cellOf(g: FieldGrid, lon: number, lat: number) {
  const x = ((((lon - g.lon0) / g.lonStep) % g.width) + g.width) % g.width;
  const y = Math.min(g.height - 1.001, Math.max(0, (lat - g.lat0) / g.latStep));
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = (x0 + 1) % g.width;
  return { i00: y0 * g.width + x0, i10: y0 * g.width + x1, i01: (y0 + 1) * g.width + x0, i11: (y0 + 1) * g.width + x1, fx: x - x0, fy: y - y0 };
}

export class WindField implements Flow {
  meta: FieldMeta | null = null;
  bytes = 0;
  private path = "";
  /** The two hours on hand, and which hour each holds (-1 for none) */
  private data: [Uint8Array, Uint8Array] = [new Uint8Array(0), new Uint8Array(0)];
  private slots = [-1, -1];
  /** The two slots in use now, and how far from the first to the second */
  private frame: [number, number, number] = [0, 1, 0];
  private fetched = new Map<number, Promise<Uint8Array>>();
  private loading = new Set<number>();
  private range: [number, number] = [-40, 40];
  private broken = false;

  constructor(private wake: () => void) {}

  /** Whether both hours are on hand, so the wind can be read */
  get ready() { return this.slots[0] >= 0 && this.slots[1] >= 0; }
  /** Whether anything shows it, so its hours are worth fetching and waiting for */
  get wanted() { return !!this.meta && CONFIG.wind.visible; }

  async load(path: string) {
    this.path = path;
    const meta = (await (await fetch(`${path}meta.json`)).json()) as FieldMeta;
    this.meta = meta;
    this.range = [meta.wind.min, meta.wind.max];
    this.wake();
  }

  /** The hour (fractional, from the first) for a time, wrapped round the day */
  private hourOf(time: Date) {
    const meta = this.meta!, count = meta.frames.length;
    const hours = (time.getTime() - Date.parse(meta.times[0])) / 3600000;
    return Number.isFinite(hours) ? ((hours % count) + count) % count : 0;
  }

  /** Whether an hour is on hand (or nothing needs it, or the data failed to load) */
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

  /** Puts an hour in its slot (hour % 2) */
  private take(frame: number) {
    const meta = this.meta!;
    frame %= meta.frames.length;
    const slot = frame % 2;
    if (this.slots[slot] === frame || this.loading.has(frame)) return;
    this.loading.add(frame);
    this.fetchFrame(frame).then((data) => {
      this.data[slot] = data;
      this.bytes = this.data[0].byteLength + this.data[1].byteLength;
      this.slots[slot] = frame;
      this.fetched.delete(frame);   // the loop comes round again in a while
      this.wake();
    }).catch((error) => {
      this.broken = true;   // the clouds stop waiting for it
      console.error(error);
    }).finally(() => this.loading.delete(frame));
  }

  /** Wind in m/s at a place: the two hours on hand, each bilinear, blended */
  flowAt(lon: number, lat: number, out: [number, number]) {
    const { i00, i10, i01, i11, fx, fy } = cellOf(this.meta!, lon, lat);
    const [lo, hi] = this.range, scale = (hi - lo) / 255;
    const [sa, sb, f] = this.frame;
    for (let c = 0; c < 2; c++) {
      let value = 0;
      for (let s = 0; s < 2; s++) {
        const weight = s === 0 ? 1 - f : f;
        if (weight === 0) continue;
        const d = this.data[s === 0 ? sa : sb];
        const a = d[i00 * 2 + c], b = d[i10 * 2 + c], e = d[i01 * 2 + c], g = d[i11 * 2 + c];
        const top = a + (b - a) * fx, bottom = e + (g - e) * fx;
        value += (top + (bottom - top) * fy) * weight;
      }
      out[c] = lo + value * scale;
    }
    return true;
  }

  /** Follows the clouds' time, fetching hours ahead. */
  update(time: Date | null) {
    if (!this.meta || !this.wanted) return;
    const count = this.meta.frames.length;
    const hour = this.hourOf(time ?? new Date(CONFIG.clouds.startTime));
    const now = Math.floor(hour), next = (now + 1) % count;
    this.take(now);
    this.take(next);
    void this.fetchFrame(now + 2).catch(() => undefined);   // on hand for the hour after
    const slots = this.slots;
    if (slots.includes(now) && slots.includes(next)) this.frame = [now % 2, next % 2, hour - now];
    else if (slots.includes(now)) this.frame = [now % 2, now % 2, 0];
  }
}

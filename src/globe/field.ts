// Flows on a latitude-longitude grid that change with time: the wind (GFS) and
// the ocean's surface currents (Copernicus Marine), a frame every 3 hours from
// the live feed (feed.ts). The two frames either side of the time shown are kept
// on the CPU and blended; the streams (streams.ts) read them.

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

/** Something that moves the streams: a flow in m/s east and north at a place */
export interface Flow {
  /** Whether it can be read yet */
  readonly ready: boolean;
  /** The flow at a place into `out`; false where there's none (the land, for the sea) */
  flowAt(lon: number, lat: number, out: [number, number]): boolean;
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

/** Bilinear on a grid wrapping east-west: the cells' corners and weights for a place */
function cellOf(g: FieldGrid, lon: number, lat: number) {
  const x = ((((lon - g.lon0) / g.lonStep) % g.width) + g.width) % g.width;
  const y = Math.min(g.height - 1.001, Math.max(0, (lat - g.lat0) / g.latStep));
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = (x0 + 1) % g.width;
  return { i00: y0 * g.width + x0, i10: y0 * g.width + x1, i01: (y0 + 1) * g.width + x0, i11: (y0 + 1) * g.width + x1, fx: x - x0, fy: y - y0 };
}

const RETRY = 30000;   // ms, before a frame that failed is asked for again

abstract class TimedField<Data extends ArrayBufferView, Meta extends FieldGrid> implements Flow {
  protected meta: Meta | null = null;
  private frames: { at: number; url: string }[] = [];
  private loaded = new Map<string, Data>();
  private loading = new Set<string>();
  private failed = new Map<string, number>();
  /** The frames in use, and how far from the first to the second */
  protected pair: [Data, Data, number] | null = null;

  constructor(private wanted: () => boolean, private wake: () => void) {}

  protected abstract unpack(raw: Uint8Array): Data;
  abstract flowAt(lon: number, lat: number, out: [number, number]): boolean;

  get ready() { return !!this.pair; }
  get bytes() { return [...this.loaded.values()].reduce((sum, data) => sum + data.byteLength, 0); }
  /** When the newest frame is for, or null */
  get newest() { return this.frames.length ? new Date(this.frames[this.frames.length - 1].at) : null; }

  set(meta: Meta & { frames: { time: string; file: string }[] }, path: string) {
    this.meta = meta;
    this.frames = meta.frames.map((frame) => ({ at: Date.parse(frame.time), url: path + frame.file }));
    this.wake();
  }

  /** The frames either side of a time, and how far it is between them */
  private around(time: number): [number, number, number] {
    const last = this.frames.length - 1;
    let i = this.frames.findIndex((frame) => frame.at > time) - 1;
    if (i === -2) return [last, last, 0];
    i = Math.max(0, i);
    const a = this.frames[i], b = this.frames[Math.min(i + 1, last)];
    return [i, Math.min(i + 1, last), b.at > a.at ? Math.min(1, Math.max(0, (time - a.at) / (b.at - a.at))) : 0];
  }

  /** Whether a time can be shown (or nothing needs it, or its frames can't be had) */
  has(time: number) {
    if (!this.wanted() || !this.frames.length) return true;
    return this.around(time).slice(0, 2).every((i) => this.loaded.has(this.frames[i].url) || this.failed.has(this.frames[i].url));
  }

  private want(i: number) {
    const url = this.frames[i].url;
    if (this.loaded.has(url) || this.loading.has(url) || Date.now() - (this.failed.get(url) ?? 0) < RETRY) return;
    this.loading.add(url);
    bytes(url).then((raw) => {
      this.loaded.set(url, this.unpack(raw));
      this.failed.delete(url);
      this.wake();
    }).catch((error) => {
      this.failed.set(url, Date.now());
      console.warn(error);
    }).finally(() => this.loading.delete(url));
  }

  /** Follows a time, fetching a frame ahead. */
  update(time: number) {
    if (!this.frames.length || !this.wanted()) return;
    const [i, j, f] = this.around(time);
    const ahead = Math.min(j + 1, this.frames.length - 1);
    for (const k of [i, j, ahead]) this.want(k);
    const a = this.loaded.get(this.frames[i].url), b = this.loaded.get(this.frames[j].url);
    // Until they arrive the flow stays as it was
    if (a && b) this.pair = [a, b, f];
    else if (a || b) this.pair ??= [(a ?? b)!, (a ?? b)!, 0];
    const keep = new Set([i, j, ahead].map((k) => this.frames[k].url));
    if (a && b) for (const url of this.loaded.keys()) if (!keep.has(url)) this.loaded.delete(url);
  }

  protected cell(lon: number, lat: number) { return cellOf(this.meta!, lon, lat); }
}

/** Wind 10 m up: 2 bytes a cell, east and north, across meta's range */
export class WindField extends TimedField<Uint8Array, FieldGrid & { min: number; max: number }> {
  protected unpack(raw: Uint8Array) { return raw; }

  flowAt(lon: number, lat: number, out: [number, number]) {
    const { i00, i10, i01, i11, fx, fy } = this.cell(lon, lat);
    const { min, max } = this.meta!, scale = (max - min) / 255;
    const [first, second, f] = this.pair!;
    for (let c = 0; c < 2; c++) {
      let value = 0;
      for (let s = 0; s < 2; s++) {
        const weight = s === 0 ? 1 - f : f;
        if (weight === 0) continue;
        const d = s === 0 ? first : second;
        const a = d[i00 * 2 + c], b = d[i10 * 2 + c], e = d[i01 * 2 + c], g = d[i11 * 2 + c];
        const top = a + (b - a) * fx, bottom = e + (g - e) * fx;
        value += (top + (bottom - top) * fy) * weight;
      }
      out[c] = min + value * scale;
    }
    return true;
  }
}

const NO_SEA = -32768;

/** Surface currents: 2 int16 a cell, east and north in mm/s, with no value on land */
export class CurrentField extends TimedField<Int16Array, FieldGrid> {
  protected unpack(raw: Uint8Array) { return new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2); }

  flowAt(lon: number, lat: number, out: [number, number]) {
    const { i00, i10, i01, i11, fx, fy } = this.cell(lon, lat);
    const [first, second, f] = this.pair!;
    const corners = [i00, i10, i01, i11], weights = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
    let east = 0, north = 0, total = 0;
    for (let k = 0; k < 4; k++) {
      const i = corners[k] * 2;
      if (first[i] === NO_SEA || second[i] === NO_SEA) continue;
      east += (first[i] + (second[i] - first[i]) * f) * weights[k];
      north += (first[i + 1] + (second[i + 1] - first[i + 1]) * f) * weights[k];
      total += weights[k];
    }
    // Over half the weight on land: the coast is here
    if (total < 0.5) return false;
    out[0] = east / total / 1000;
    out[1] = north / total / 1000;
    return true;
  }
}

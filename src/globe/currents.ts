// The ocean's surface currents for the clouds' day (scripts/prep_ocean.py):
// Copernicus Marine's daily mean, on a 0.25° grid, east and north in mm/s, with
// no value on land. Read on the CPU by the current streams (streams.ts).
import { bytes, cellOf, type Flow, type FieldGrid } from "./field";

export interface CurrentsMeta extends FieldGrid {
  source: string;
  day: string;
  fastest: number;
  p99: number;
}

const NONE = -32768;

export class CurrentField implements Flow {
  meta: CurrentsMeta | null = null;
  private data: Int16Array<ArrayBufferLike> = new Int16Array(0);

  get ready() { return this.data.length > 0; }
  get bytes() { return this.data.byteLength; }

  async load(path: string) {
    const meta = (await (await fetch(`${path}meta.json`)).json()) as CurrentsMeta;
    const raw = await bytes(`${path}currents.bin.gz`);
    this.data = new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2);
    this.meta = meta;
  }

  /** The current in m/s at a place, bilinear over the sea's cells; false on land */
  flowAt(lon: number, lat: number, out: [number, number]) {
    const { i00, i10, i01, i11, fx, fy } = cellOf(this.meta!, lon, lat);
    const d = this.data;
    const corners = [i00, i10, i01, i11], weights = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
    let east = 0, north = 0, total = 0;
    for (let k = 0; k < 4; k++) {
      const i = corners[k] * 2;
      if (d[i] === NONE) continue;
      east += d[i] * weights[k];
      north += d[i + 1] * weights[k];
      total += weights[k];
    }
    // Over half the weight on land: the coast is here
    if (total < 0.5) return false;
    out[0] = east / total / 1000;
    out[1] = north / total / 1000;
    return true;
  }
}

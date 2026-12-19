// A day of real weather (scripts/prep_storms.py): satellite clouds looping hour
// by hour, lightning flashing in the coldest storm tops, and the aurora round
// the magnetic poles. Everything is drawn in the earth shader; this sets its
// uniforms. Two cloud frames are on the GPU at a time, this hour's and the next,
// in the two layers of one array texture; the hour after that is decoded ahead.
import { DataArrayTexture, Vector3, Vector4, type WebGLRenderer } from "three";
import { CONFIG } from "../config.js";
import { DEG } from "./geo";

export const MAX_FLASHES = 24;

interface StormMeta {
  times: string[];
  frames: string[];
  /** Per frame: [lon, lat, weight] of each 0.5° cell with storm tops */
  cores: [number, number, number][][];
  width: number;
  height: number;
  north: number;
  south: number;
}

interface Flash {
  dir: Vector3;
  born: number;
  strokes: number[];   // seconds after born
  peak: number;
}

/** Geomagnetic poles for 2024 (IGRF dipole), latitude and longitude in degrees */
const MAGNETIC_NORTH = [80.8, -72.6];

const toDir = (lon: number, lat: number, out = new Vector3()) =>
  out.set(Math.cos(lat * DEG) * Math.sin(lon * DEG), Math.sin(lat * DEG), Math.cos(lat * DEG) * Math.cos(lon * DEG));

export class Storms {
  readonly uniforms = {
    cloudFrames: { value: new DataArrayTexture() },
    cloudFrame: { value: [0, 1, 0, 0] },        // slot, next slot, blend, on
    cloudSat: { value: [285, 235, 10, 300] },   // clear at K, solid at K, detail K, detail scale
    cloudCover: { value: [0.93, 0.95] },        // |sin latitude| where the data fades out
    cloudSat2: { value: [0.8, 0] },             // moonlight on the clouds
    flashes: { value: Array.from({ length: MAX_FLASHES }, () => new Vector4()) },
    flashLook: { value: [0, 0.006, 1, 0] },     // count, radius, brightness, unused
    flashColor: { value: new Vector3(1, 1, 1) },
    auroraPole: { value: toDir(MAGNETIC_NORTH[1], MAGNETIC_NORTH[0]) },
    auroraLook: { value: [8, 1, 0, 0] },        // Kp, brightness, time, on
    auroraGreen: { value: new Vector3() },
    auroraRed: { value: new Vector3() },
  };
  meta: StormMeta | null = null;
  bytes = 0;
  private handle: WebGLTexture | null = null;
  private slots = [-1, -1];                     // which frame each layer holds
  private decoded = new Map<number, Promise<ImageBitmap>>();
  private hour = 0;                             // the clock, in frames
  private flashes: Flash[] = [];
  private spawnDebt = 0;
  private cumulative: number[] = [];
  private coresFor = -1;
  private tropicsFor = -1;
  private disposed = false;

  /** Something else that keeps time with the clouds: they wait at each hour until it has that hour */
  waitFor: (hour: number) => boolean = () => true;

  constructor(private renderer: WebGLRenderer, private wake: () => void) {}

  async load(path: string) {
    const meta = (await (await fetch(`${path}meta.json`)).json()) as StormMeta;
    if (this.disposed) return;
    this.meta = meta;
    const fade = Math.min(meta.north, -meta.south);
    // The satellites see the far north and south at a low angle: the still map takes over from about 65°
    this.uniforms.cloudCover.value = [Math.sin((fade - 8) * DEG), Math.sin((fade - 4) * DEG)];
    this.createTexture(meta.width, meta.height);
    this.hour = this.startHour();
    const first = Math.floor(this.hour);
    await Promise.all([this.upload(first, first % 2), this.upload((first + 1) % meta.frames.length, (first + 1) % 2)]);
    this.prefetch(first + 2);
    this.uniforms.cloudFrame.value[3] = 1;
    this.wake();
  }

  /** Where the loop starts: the hour in CONFIG.clouds.startTime, if it's in the day */
  private startHour() {
    const meta = this.meta!;
    const start = Date.parse(CONFIG.clouds.startTime);
    const hours = (start - Date.parse(meta.times[0])) / 3600000;
    return Number.isFinite(hours) ? ((hours % meta.frames.length) + meta.frames.length) % meta.frames.length : 0;
  }

  private createTexture(width: number, height: number) {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const handle = (this.handle = gl.createTexture()!);
    const levels = Math.floor(Math.log2(Math.max(width, height))) + 1;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, handle);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels, gl.R8, width, height, 2);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    this.renderer.resetState();
    this.bytes = width * height * 2 * 4 / 3;
    // three.js only binds it
    const properties = this.renderer.properties.get(this.uniforms.cloudFrames.value) as Record<string, unknown>;
    properties.__webglTexture = handle;
    properties.__webglInit = true;
  }

  private decode(frame: number) {
    const meta = this.meta!;
    frame %= meta.frames.length;
    let bitmap = this.decoded.get(frame);
    if (!bitmap) {
      bitmap = fetch(`data/storms/${meta.frames[frame]}`)
        .then((response) => response.blob())
        .then((blob) => createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" }));
      this.decoded.set(frame, bitmap);
    }
    return bitmap;
  }

  private prefetch(frame: number) {
    void this.decode(frame).catch(() => this.decoded.delete(frame % this.meta!.frames.length));
  }

  private async upload(frame: number, slot: number) {
    const bitmap = await this.decode(frame);
    if (this.disposed || !this.handle) return;
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.handle);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, slot, bitmap.width, bitmap.height, 1, gl.RED, gl.UNSIGNED_BYTE, bitmap);
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    this.renderer.resetState();
    this.slots[slot] = frame % this.meta!.frames.length;
    // Done with it: the loop comes round again in a while
    this.decoded.delete(frame % this.meta!.frames.length);
    bitmap.close();
  }

  private uploading = false;

  /** How much each layer is shown, 0–1: eases towards its config's visible, so switching fades */
  readonly shown = {
    clouds: CONFIG.clouds.visible ? 1 : 0,
    lightning: CONFIG.lightning.visible && CONFIG.clouds.visible ? 1 : 0,
    aurora: CONFIG.aurora.visible ? 1 : 0,
  };

  /** Eases the layers towards on or off. Returns whether any is still fading. */
  private fade(dt: number, calm: boolean) {
    const k = calm ? 1 : Math.min(1, dt / Math.max(0.01, CONFIG.layers.fade));
    let fading = false;
    for (const id of ["clouds", "lightning", "aurora"] as const) {
      // Lightning lights the clouds: none without them
      const goal = CONFIG[id].visible && (id !== "lightning" || CONFIG.clouds.visible) ? 1 : 0;
      const now = this.shown[id];
      this.shown[id] = Math.abs(goal - now) <= k ? goal : now + Math.sign(goal - now) * k;
      if (this.shown[id] !== goal) fading = true;
    }
    this.uniforms.cloudSat2.value = [CONFIG.clouds.moonlight, this.shown.clouds];
    return fading;
  }

  /** Advances the clouds, the lightning and the aurora. Returns whether it wants frames. */
  update(seconds: number, dt: number, eye: Vector3, calm: boolean) {
    const meta = this.meta;
    const { clouds, aurora } = CONFIG;
    const u = this.uniforms;
    const fading = this.fade(dt, calm);
    const auroraShown = this.shown.aurora * this.shown.aurora * (3 - 2 * this.shown.aurora);
    u.auroraLook.value = [aurora.kp, aurora.brightness * auroraShown, seconds * aurora.speed, auroraShown > 0 ? 1 : 0];
    if (!meta || !this.handle) return (aurora.visible && !calm) || fading;
    const count = meta.frames.length;

    // ---- The clouds' clock: it waits for the next hour to be on the GPU ----
    const k = Math.floor(this.hour);
    const next = (k + 1) % count;
    const ready = this.slots[k % 2] === k && this.slots[next % 2] === next && this.waitFor(k) && this.waitFor(next);
    if (ready && !calm) {
      const before = this.hour;
      this.hour = (this.hour + dt * clouds.hoursPerSecond) % count;
      if (Math.floor(this.hour) !== Math.floor(before) && !this.uploading) {
        // Into the next hour: the layer the old hour had takes the hour after
        const k2 = Math.floor(this.hour), after = (k2 + 1) % count;
        if (this.slots[after % 2] !== after) {
          this.uploading = true;
          this.upload(after, after % 2).finally(() => {
            this.uploading = false;
            this.prefetch(after + 1);
            this.wake();
          });
        }
      }
    }
    const k2 = Math.floor(this.hour), n2 = (k2 + 1) % count;
    const steady = this.slots[k2 % 2] === k2 && this.slots[n2 % 2] === n2;
    u.cloudFrame.value = [k2 % 2, n2 % 2, steady ? this.hour - k2 : 0, 1];

    // ---- Lightning ----
    this.updateFlashes(seconds, dt, eye, calm);
    return !calm;
  }

  private updateFlashes(seconds: number, dt: number, eye: Vector3, calm: boolean) {
    const meta = this.meta!;
    const { lightning } = CONFIG;
    const u = this.uniforms;
    const frame = Math.round(this.hour) % meta.frames.length;
    const cores = meta.cores[frame];
    if (this.coresFor !== frame || this.tropicsFor !== lightning.tropics) {
      this.coresFor = frame;
      this.tropicsFor = lightning.tropics;
      // Most lightning is in the tropics: cold tops far from them (Antarctica's in October)
      // seldom flash. Half as likely at `tropics` degrees, and falling away fast beyond
      const reach = lightning.tropics;
      const chance = (lat: number) => (reach > 0 ? Math.pow(0.5, (Math.abs(lat) / reach) ** 4) : 1);
      let sum = 0;
      this.cumulative = cores.map((core) => (sum += core[2] * chance(core[1])));
    }
    const total = this.cumulative[this.cumulative.length - 1] ?? 0;
    if (this.shown.lightning > 0 && !calm && total > 0) {
      // Uneven on purpose: flashes come in bursts
      this.spawnDebt += lightning.rate * dt * 2 * Math.random();
      while (this.spawnDebt >= 1) {
        this.spawnDebt -= 1;
        const pick = Math.random() * total;
        let lo = 0, hi = this.cumulative.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (this.cumulative[mid] < pick) lo = mid + 1;
          else hi = mid;
        }
        const [lon, lat] = cores[lo];
        const strokes = [0];
        const extra = Math.floor(Math.random() * 4);
        for (let i = 0; i < extra; i++) strokes.push(strokes[i] + 0.04 + Math.random() * 0.12);
        this.flashes.push({
          dir: toDir(lon + (Math.random() - 0.5) * 0.5, lat + (Math.random() - 0.5) * 0.5),
          born: seconds,
          strokes,
          peak: 0.4 + Math.random() * Math.random() * 1.6,
        });
      }
    }
    this.flashes = this.flashes.filter((f) => seconds - f.born < f.strokes[f.strokes.length - 1] + 0.5);

    // The brightest flashes facing the camera go to the shader
    const facing = eye.clone().normalize();
    const lit: [Flash, number][] = [];
    for (const f of this.flashes) {
      if (f.dir.dot(facing) < 0.05) continue;
      const age = seconds - f.born;
      let glow = 0;
      for (const s of f.strokes) if (age >= s) glow += Math.exp(-(age - s) / lightning.decay);
      // A dimmer glow lingers between strokes
      glow = glow * f.peak + 0.15 * f.peak * Math.exp(-age / 0.4);
      lit.push([f, glow]);
    }
    lit.sort((a, b) => b[1] - a[1]);
    const shown = Math.min(lit.length, MAX_FLASHES);
    for (let i = 0; i < shown; i++) {
      const [f, glow] = lit[i];
      u.flashes.value[i].set(f.dir.x, f.dir.y, f.dir.z, glow);
    }
    const color = hexToVector(lightning.color);
    u.flashColor.value.copy(color);
    u.flashLook.value = [this.shown.lightning > 0 ? shown : 0, lightning.size, lightning.brightness * this.shown.lightning, 0];
  }

  /** Applies the config's colours and thresholds */
  refresh() {
    const { clouds, aurora } = CONFIG;
    this.uniforms.cloudSat.value = [clouds.clearAt, clouds.solidAt, clouds.detail, clouds.detailScale];
    this.uniforms.cloudSat2.value = [clouds.moonlight, this.shown.clouds];
    this.uniforms.auroraGreen.value.copy(hexToVector(aurora.green));
    this.uniforms.auroraRed.value.copy(hexToVector(aurora.red));
  }

  /** The hour shown, as a time */
  get time() {
    if (!this.meta) return null;
    return new Date(Date.parse(this.meta.times[0]) + this.hour * 3600000);
  }

  dispose() {
    this.disposed = true;
    if (this.handle) (this.renderer.getContext() as WebGL2RenderingContext).deleteTexture(this.handle);
    for (const bitmap of this.decoded.values()) void bitmap.then((b) => b.close()).catch(() => undefined);
  }
}

function hexToVector(hex: string) {
  const n = parseInt(hex.replace("#", ""), 16);
  // sRGB to linear
  const lin = (c: number) => Math.pow(c / 255, 2.2);
  return new Vector3(lin((n >> 16) & 255), lin((n >> 8) & 255), lin(n & 255));
}

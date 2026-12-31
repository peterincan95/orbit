// The live clouds (feed.ts): the newest satellite picture, crossfading to the next
// when it arrives, or the last 24 hours replayed; lightning flashing in the
// coldest storm tops, and the aurora round the magnetic poles. Everything is
// drawn in the earth shader; this sets its uniforms. Two pictures are on the GPU
// at a time, in the two layers of one array texture.
import { DataArrayTexture, Vector3, Vector4, type WebGLRenderer } from "three";
import { CONFIG } from "../config.js";
import type { CloudFrame, Latest } from "./feed";
import { DEG, sunPlace } from "./geo";

export const MAX_FLASHES = 24;

/** [lon, lat, weight] of each 0.5° cell with storm tops */
type Core = [number, number, number];
interface Picture { bitmap: ImageBitmap; cores: Core[] }
interface Held { url: string; at: number; cores: Core[] }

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
  bytes = 0;
  private handle: WebGLTexture | null = null;
  private frames: CloudFrame[] = [];
  private path = "";
  /** What each layer holds */
  private held: [Held | null, Held | null] = [null, null];
  /** The layer shown, and how far it is towards the other */
  private active = 0;
  private mix = 0;
  /** A crossfade to the other layer: how far through its time it is, 0–1 */
  private fadeAt: number | null = null;
  /** 0–1: from the still cloud map to the satellites', the first time */
  private arrived = 0;
  /** The replay: its frames, the one it has reached, and the time it shows (null until its first is up) */
  private play: { frames: CloudFrame[]; i: number; at: number | null } | null = null;
  private decoded = new Map<string, Promise<Picture>>();
  private flashes: Flash[] = [];
  private spawnDebt = 0;
  private cumulative: number[] = [];
  private coresFor = "";
  private retryAt = 0;
  private disposed = false;

  /** Something else that keeps time with the replay: it waits until that has the time */
  waitFor: (time: number) => boolean = () => true;
  /** Called when the replay reaches the newest picture */
  ended: () => void = () => undefined;

  constructor(private renderer: WebGLRenderer, private wake: () => void) {}

  /** Takes the feed's list of pictures. The newest shows as soon as it's loaded. */
  set(clouds: NonNullable<Latest["clouds"]>, path: string) {
    this.frames = clouds.frames;
    this.path = path;
    const edge = Math.min(clouds.north, -clouds.south);
    // The satellites see the far north and south at a low angle: the still map takes over from about 65°
    this.uniforms.cloudCover.value = [Math.sin((edge - 8) * DEG), Math.sin((edge - 4) * DEG)];
    if (!this.handle) this.createTexture(clouds.width, clouds.height);
    this.wake();
  }

  /** The newest picture, up and shown: for the opening, so the page doesn't start without it */
  async first() {
    const newest = this.frames[this.frames.length - 1];
    if (!newest) return;
    this.uploading = true;
    try {
      await this.upload(newest, 0);
      this.arrived = 1;
    } finally {
      this.uploading = false;
      this.wake();
    }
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

  private decode(frame: CloudFrame) {
    let picture = this.decoded.get(frame.image);
    if (!picture) {
      const get = async (name: string) => {
        const response = await fetch(this.path + name);
        if (!response.ok) throw new Error(`${name}: ${response.status}`);
        return response;
      };
      picture = Promise.all([
        get(frame.image).then((response) => response.blob())
          .then((blob) => createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" })),
        get(frame.storms).then((response) => response.json() as Promise<Core[]>),
      ]).then(([bitmap, cores]) => ({ bitmap, cores }));
      picture.catch(() => this.decoded.delete(frame.image));   // tried again when next needed
      this.decoded.set(frame.image, picture);
    }
    return picture;
  }

  private async upload(frame: CloudFrame, slot: number) {
    const { bitmap, cores } = await this.decode(frame);
    this.decoded.delete(frame.image);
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
    this.held[slot] = { url: frame.image, at: Date.parse(frame.time), cores };
    bitmap.close();
  }

  /** Asks for a picture in the layer that isn't shown. Returns whether it's there. */
  private bring(frame: CloudFrame) {
    const spare = 1 - this.active;
    if (this.held[spare]?.url === frame.image) return true;
    if (!this.uploading && Date.now() > this.retryAt) {
      this.uploading = true;
      this.held[spare] = null;
      this.upload(frame, spare)
        .catch((error) => {
          this.retryAt = Date.now() + 10000;
          console.warn(error);
        })
        .finally(() => {
          this.uploading = false;
          this.wake();
        });
    }
    return false;
  }

  /** Crossfades to a picture, over CONFIG.live.crossfade. Returns whether it's the one shown. */
  private fadeTo(frame: CloudFrame, dt: number, calm: boolean) {
    if (this.fadeAt === null) {
      if (this.held[this.active]?.url === frame.image) return true;
      if (!this.bring(frame)) return false;
      this.fadeAt = 0;
    }
    // (one already under way finishes first: there are only two layers)
    this.fadeAt = calm ? 1 : Math.min(1, this.fadeAt + dt / Math.max(0.05, CONFIG.live.crossfade));
    this.mix = this.fadeAt * this.fadeAt * (3 - 2 * this.fadeAt);
    if (this.fadeAt >= 1) {
      this.active = 1 - this.active;
      this.fadeAt = null;
      this.mix = 0;
    }
    return false;
  }

  /** Plays the last 24 hours, from the oldest picture to the newest. Returns the time it starts at. */
  replay() {
    const frames = this.frames.slice();
    if (frames.length < 2 || !this.handle) return null;
    this.leaveBlend();
    this.play = { frames, i: 0, at: null };
    this.wake();
    return Date.parse(frames[0].time);
  }

  /** Back to the newest picture. */
  live() {
    if (!this.play) return;
    this.leaveBlend();
    this.play = null;
    this.wake();
  }

  /** Part way between two pictures of the replay: carries on to the second as a crossfade */
  private leaveBlend() {
    if (this.play && this.play.at !== null && this.fadeAt === null && this.mix > 0) {
      this.fadeAt = 0.5 - Math.sin(Math.asin(1 - 2 * this.mix) / 3);
    }
  }

  private advance(dt: number, calm: boolean) {
    const play = this.play;
    if (!play) {
      const newest = this.frames[this.frames.length - 1];
      return !this.fadeTo(newest, dt, calm);
    }
    const { frames } = play;
    if (play.at === null) {
      if (this.fadeTo(frames[0], dt, calm)) play.at = Date.parse(frames[0].time);
      return true;
    }
    // Between picture i (shown) and the next: the clock waits for that, and for the wind
    const next = frames[play.i + 1];
    const from = Date.parse(frames[play.i].time), to = Date.parse(next.time);
    if (this.bring(next) && this.waitFor(play.at)) {
      play.at = Math.min(to, play.at + dt * CONFIG.live.replaySpeed * 3600000);
      this.mix = (play.at - from) / (to - from);
      if (frames[play.i + 2]) void this.decode(frames[play.i + 2]).catch(() => undefined);
      if (play.at >= to) {
        this.active = 1 - this.active;
        this.mix = 0;
        play.i++;
        if (play.i === frames.length - 1) {
          this.play = null;
          this.ended();
        }
      }
    }
    return true;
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
    const { aurora } = CONFIG;
    const u = this.uniforms;
    const fading = this.fade(dt, calm);
    const auroraShown = this.shown.aurora * this.shown.aurora * (3 - 2 * this.shown.aurora);
    u.auroraLook.value = [aurora.kp, aurora.brightness * auroraShown, seconds * aurora.speed, auroraShown > 0 ? 1 : 0];
    if (!this.frames.length || !this.handle) return (aurora.visible && !calm) || fading;
    const changing = this.advance(dt, calm);
    const a = this.active;
    if (this.held[a] && this.arrived < 1) this.arrived = calm ? 1 : Math.min(1, this.arrived + dt / Math.max(0.05, CONFIG.live.crossfade));
    u.cloudFrame.value = [a, 1 - a, this.mix, this.held[a] ? this.arrived : 0];

    // ---- Lightning ----
    this.updateFlashes(seconds, dt, eye, calm);
    return !calm || changing;
  }

  private updateFlashes(seconds: number, dt: number, eye: Vector3, calm: boolean) {
    const { lightning } = CONFIG;
    const u = this.uniforms;
    const held = this.held[this.mix > 0.5 ? 1 - this.active : this.active];
    const cores = held?.cores ?? [];
    const key = `${held?.url} ${lightning.tropics} ${lightning.season}`;
    if (this.coresFor !== key) {
      this.coresFor = key;
      // Most lightning is in the tropics, and moves north and south with the sun over the year.
      // Cold tops far from there (Antarctica's) seldom flash: half as likely at `tropics`
      // degrees from its middle, and falling away fast beyond
      const reach = lightning.tropics, middle = held ? sunPlace(new Date(held.at)).lat * lightning.season : 0;
      const chance = (lat: number) => (reach > 0 ? Math.pow(0.5, (Math.abs(lat - middle) / reach) ** 4) : 1);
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

  /** The time the replay shows, or null when it isn't playing yet or at all */
  get replayTime() { return this.play?.at ?? null; }
  /** When the newest picture was taken, or null */
  get newest() { return this.frames.length ? new Date(this.frames[this.frames.length - 1].time) : null; }

  dispose() {
    this.disposed = true;
    if (this.handle) (this.renderer.getContext() as WebGL2RenderingContext).deleteTexture(this.handle);
    for (const bitmap of this.decoded.values()) void bitmap.then((p) => p.bitmap.close()).catch(() => undefined);
  }
}

function hexToVector(hex: string) {
  const n = parseInt(hex.replace("#", ""), 16);
  // sRGB to linear
  const lin = (c: number) => Math.pow(c / 255, 2.2);
  return new Vector3(lin((n >> 16) & 255), lin((n >> 8) & 255), lin(n & 255));
}

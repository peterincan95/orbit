// Streaming map tiles: finer colour, relief and ocean depth for the part of the
// globe in view, at the detail the camera needs (scripts/prep_tiles.py makes them).
//
// Level L is a whole-globe grid of 2^(L+1) x 2^L tiles of 512 px (504 of map, a
// 4 px gutter). Tiles live in a fixed number of slots of one array texture per set.
// A page table, one row block per level, says for each tile of each level which
// slot holds the finest tile loaded there (itself or a coarser one), and the next
// coarser one to fade from while it arrives. All the sets' page tables and fades
// share one texture (TilePages), so the shader stays within 16 textures. The shader picks a level from how much
// ground a pixel covers; `want` below works it out the same way on the CPU, so only
// tiles the shader will use are fetched.
import { DataTexture, DataArrayTexture, NearestFilter, RGBAFormat, UnsignedByteType, type PerspectiveCamera, type WebGLRenderer } from "three";

const TILE = 512, GUTTER = 4, CONTENT = TILE - 2 * GUTTER;
const MIPS = 10;   // 512 down to 1
const NONE = 255;
const FADE_SECONDS = 0.4;

export type TileFormat = "rgba" | "rg" | "r";

type Index = { tile: number; gutter: number; first: number; last: number; levels: Record<string, string> };
type Resident = { key: string; level: number; col: number; row: number; slot: number; used: number };

const key = (level: number, col: number, row: number) => `${level}/${col}/${row}`;

/** The level a footprint asks for: f0 = texels per pixel of a level-0 map (1008 x 504),
 * along the shorter axis (or an eighth of the longer). Below `first` the base image serves. */
export function wantLevel(f0: number, bias: number) {
  return Math.ceil(-Math.log2(Math.max(f0, 1e-9)) + bias);
}

/** The page tables and fades of every set, in one texture 256 texels wide: a row of
 * fades per set (one texel a slot, in r), then each set's page table. Made once the
 * sets know their sizes: a texture can't change size after it's made. */
export class TilePages {
  texture = new DataTexture(new Uint8Array(4).fill(NONE), 1, 1, RGBAFormat, UnsignedByteType);
  readonly width = 256;
  data = new Uint8Array(4);

  layout(sets: TileSet[]) {
    const ready = sets.filter((set) => set.ready);
    let row = ready.length;
    ready.forEach((set, i) => {
      set.place(this, i, row);
      row += set.pageHeight;
    });
    this.data = new Uint8Array(this.width * Math.max(1, row) * 4).fill(NONE);
    for (const set of ready) set.reset();
    this.texture.dispose();
    this.texture = new DataTexture(this.data, this.width, Math.max(1, row), RGBAFormat, UnsignedByteType);
    this.texture.magFilter = this.texture.minFilter = NearestFilter;
    this.texture.generateMipmaps = false;
    this.texture.needsUpdate = true;
  }
}

export class TileSet {
  readonly cache = new DataArrayTexture();
  first = 3;
  last = 3;
  ready = false;
  memory = 0;
  private exists = new Map<number, Uint8Array>();
  private resident = new Map<string, Resident>();
  private bySlot: (Resident | null)[];
  private fadeStart = new Float64Array(256);
  private loading = new Set<string>();
  private queue: { level: number; col: number; row: number; priority: number }[] = [];
  private arrived: { level: number; col: number; row: number; images: ImageBitmap[] }[] = [];
  private handle: WebGLTexture | null = null;
  private pageDirty = true;
  private fading = false;
  private clock = 0;
  private disposed = false;
  private pages: TilePages | null = null;
  /** Rows in the shared texture: this set's fades, and the top of its page table */
  fadeRow = 0;
  pageRow = 0;

  /** Goes up when the set moves to another folder: tiles asked for before are dropped */
  private round = 0;

  constructor(private renderer: WebGLRenderer, readonly name: string, private format: TileFormat,
    private slots: number, private wake: () => void) {
    this.slots = Math.min(Math.max(8, slots), 254);
    this.bySlot = new Array(this.slots).fill(null);
  }

  get pageHeight() {
    return 2 ** (this.last + 1) - 2 ** this.first;
  }

  place(pages: TilePages, fadeRow: number, pageRow: number) {
    this.pages = pages;
    this.fadeRow = fadeRow;
    this.pageRow = pageRow;
  }

  /** After the shared texture is remade: write everything again */
  reset() {
    this.pageDirty = true;
    for (let slot = 0; slot < this.slots; slot++) this.writeFade(slot, this.bySlot[slot] ? 255 : 0);
  }

  private writeFade(slot: number, value: number) {
    if (!this.pages) return false;
    const i = (this.fadeRow * this.pages.width + slot) * 4;
    if (this.pages.data[i] === value) return false;
    this.pages.data[i] = value;
    return true;
  }

  /** Where the tiles are: set by load */
  private path = "tiles/";
  private folder = "";

  /** Moves to another folder of the same tiles (another month's colour), dropping what's loaded */
  switchTo(folder: string) {
    if (folder === this.folder) return;
    this.folder = folder;
    if (!this.ready) return;
    this.round++;
    this.queue = [];
    this.loading.clear();
    for (const t of this.arrived) t.images.forEach((image) => image.close());
    this.arrived = [];
    this.resident.clear();
    this.bySlot.fill(null);
    this.reset();
  }

  async load(path: string) {
    this.path = path;
    this.folder ||= this.name;
    const index = (await (await fetch(`${path}${this.folder}/index.json`)).json()) as Index;
    this.first = index.first;
    this.last = index.last;
    for (const [level, bits] of Object.entries(index.levels)) {
      const bytes = Uint8Array.from(atob(bits), (c) => c.charCodeAt(0));
      this.exists.set(Number(level), bytes);
    }
    this.createCache();
    this.ready = true;
  }

  private has(level: number, col: number, row: number) {
    const bits = this.exists.get(level);
    if (!bits) return false;
    const i = row * 2 ** (level + 1) + col;
    return (bits[i >> 3] >> (i & 7)) & 1;
  }

  private createCache() {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const internal = { rgba: gl.RGBA8, rg: gl.RG8, r: gl.R8 }[this.format];
    const handle = (this.handle = gl.createTexture()!);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, handle);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, MIPS, internal, TILE, TILE, this.slots);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
    if (aniso) gl.texParameterf(gl.TEXTURE_2D_ARRAY, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    this.renderer.resetState();
    const bytes = { rgba: 4, rg: 2, r: 1 }[this.format];
    this.memory = TILE * TILE * bytes * this.slots * 4 / 3;
    // three.js only ever binds it
    const properties = this.renderer.properties.get(this.cache) as Record<string, unknown>;
    properties.__webglTexture = handle;
    properties.__webglInit = true;
  }

  /** The tiles the view wants, finest first per spot: replaces the queue. Each comes
   * with its coarser tiles, which are always kept so there's something to fall back on. */
  request(wanted: Map<string, { level: number; col: number; row: number; priority: number }>) {
    const all = new Map<string, { level: number; col: number; row: number; priority: number }>();
    for (const w of wanted.values()) {
      let { level, col, row } = w;
      level = Math.min(level, this.last);
      col = Math.floor(w.col / 2 ** (w.level - level));
      row = Math.floor(w.row / 2 ** (w.level - level));
      for (; level >= this.first; level--, col >>= 1, row >>= 1) {
        const k = key(level, col, row);
        const priority = w.priority + level * 1000;   // coarse first
        const seen = all.get(k);
        if (!seen || seen.priority > priority) all.set(k, { level, col, row, priority });
      }
    }
    this.clock++;
    const queue = [];
    for (const [k, t] of all) {
      const here = this.resident.get(k);
      if (here) here.used = this.clock;
      else if (!this.loading.has(k) && this.has(t.level, t.col, t.row)) queue.push(t);
    }
    this.queue = queue.sort((a, b) => a.priority - b.priority);
    this.pump();
  }

  private pump() {
    while (this.loading.size < 6 && this.queue.length && !this.disposed) {
      const t = this.queue.shift()!;
      const k = key(t.level, t.col, t.row);
      const round = this.round;
      this.loading.add(k);
      this.fetchTile(t.level, t.col, t.row)
        .then((images) => {
          if (this.disposed || round !== this.round) images.forEach((image) => image.close());
          else this.arrived.push({ ...t, images });
          this.wake();
        })
        .catch(() => undefined)
        .finally(() => {
          if (round !== this.round) return;
          this.loading.delete(k);
          this.pump();
        });
    }
  }

  private async fetchTile(level: number, col: number, row: number) {
    const response = await fetch(`${this.path}${this.folder}/${level}/${row}/${col}.webp`);
    if (!response.ok) throw new Error(response.statusText);
    const options: ImageBitmapOptions = { premultiplyAlpha: "none", colorSpaceConversion: "none" };
    const top = await createImageBitmap(await response.blob(), options);
    // The mip chain, made off the main thread by the browser
    const images = [top];
    for (let size = TILE / 2; size >= 1; size /= 2) {
      images.push(await createImageBitmap(top, { ...options, resizeWidth: size, resizeHeight: size, resizeQuality: "medium" }));
    }
    return images;
  }

  /** Uploads what has arrived (a few a frame), fades it in and rebuilds the page
   * table. Returns whether it wants another frame. */
  update(now: number) {
    if (!this.ready || !this.handle || !this.pages) return false;
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const format = { rgba: gl.RGBA, rg: gl.RG, r: gl.RED }[this.format];
    let uploaded = 0;
    while (this.arrived.length && uploaded < 3) {
      const t = this.arrived.shift()!;
      const k = key(t.level, t.col, t.row);
      if (this.resident.has(k)) {
        t.images.forEach((image) => image.close());
        continue;
      }
      const slot = this.freeSlot();
      if (slot < 0) {
        t.images.forEach((image) => image.close());
        break;
      }
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.handle);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      t.images.forEach((image, mip) => {
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, mip, 0, 0, slot, image.width, image.height, 1, format, gl.UNSIGNED_BYTE, image);
        image.close();
      });
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
      const resident = { key: k, level: t.level, col: t.col, row: t.row, slot, used: this.clock };
      this.resident.set(k, resident);
      this.bySlot[slot] = resident;
      this.fadeStart[slot] = now;
      this.pageDirty = true;
      uploaded++;
    }
    if (uploaded) this.renderer.resetState();

    // Fades: a new tile goes from 0 to 1 over FADE_SECONDS
    let fading = false;
    for (let slot = 0; slot < this.slots; slot++) {
      if (!this.bySlot[slot]) continue;
      const f = Math.min(1, (now - this.fadeStart[slot]) / (FADE_SECONDS * 1000));
      if (this.writeFade(slot, Math.round(f * 255))) fading = true;
    }
    if (fading || this.fading) this.pages.texture.needsUpdate = true;
    this.fading = fading;
    if (this.pageDirty) this.buildPage();
    return fading || this.arrived.length > 0;
  }

  /** An empty slot, or the one used longest ago that the view doesn't need now. */
  private freeSlot() {
    let oldest = -1, oldestUsed = Infinity;
    for (let slot = 0; slot < this.slots; slot++) {
      const r = this.bySlot[slot];
      if (!r) return slot;
      // Finer tiles go first among those not needed now
      const age = r.used - r.level * 0.5;
      if (r.used < this.clock && age < oldestUsed) [oldest, oldestUsed] = [slot, age];
    }
    if (oldest >= 0) {
      const r = this.bySlot[oldest]!;
      this.resident.delete(r.key);
      this.bySlot[oldest] = null;
      this.pageDirty = true;
    }
    return oldest;
  }

  /** For every tile of every level: the finest loaded tile covering it, and the next
   * coarser one, to fade from. */
  private buildPage() {
    this.pageDirty = false;
    const { data, width } = this.pages!;
    const base = this.pageRow;
    const byLevel = new Map<number, Resident[]>();
    for (const r of this.resident.values()) {
      const list = byLevel.get(r.level);
      if (list) list.push(r);
      else byLevel.set(r.level, [r]);
    }
    for (let level = this.first; level <= this.last; level++) {
      const cols = 2 ** (level + 1), rows = 2 ** level, top = base + 2 ** level - 2 ** this.first;
      const up = base + 2 ** (level - 1) - 2 ** this.first;
      // A spot with no tile of its own shows what the coarser level shows there
      for (let row = 0; row < rows; row++) {
        const to = (top + row) * width * 4;
        if (level === this.first) {
          data.fill(NONE, to, to + cols * 4);
          continue;
        }
        const from = (up + (row >> 1)) * width * 4;
        for (let col = 0; col < cols; col++) data.copyWithin(to + col * 4, from + (col >> 1) * 4, from + (col >> 1) * 4 + 4);
      }
      // Its own tile, fading in from that
      for (const r of byLevel.get(level) ?? []) {
        const i = ((top + r.row) * width + r.col) * 4;
        data[i + 2] = data[i];
        data[i + 3] = data[i + 1];
        data[i] = r.slot;
        data[i + 1] = level;
      }
    }
    this.pages!.texture.needsUpdate = true;
  }

  get count() {
    return this.resident.size;
  }

  dispose() {
    this.disposed = true;
    if (this.handle) (this.renderer.getContext() as WebGL2RenderingContext).deleteTexture(this.handle);
    for (const t of this.arrived) t.images.forEach((image) => image.close());
  }
}

/** Which tiles the view needs: rays through a grid over the screen, each giving the
 * spot it meets on the globe and how much ground a pixel covers there. */
export function tilesInView(camera: PerspectiveCamera, width: number, height: number, shift: { x: number; y: number }, bias: number) {
  const wanted = new Map<string, { level: number; col: number; row: number; priority: number }>();
  const e = camera.matrixWorld.elements, t = Math.tan((camera.fov * Math.PI) / 360);
  const right = [e[0] * t * camera.aspect, e[1] * t * camera.aspect, e[2] * t * camera.aspect];
  const up = [e[4] * t, e[5] * t, e[6] * t];
  const forward = [-e[8], -e[9], -e[10]];
  const eye = [e[12], e[13], e[14]];
  const hit = (sx: number, sy: number): [number, number] | null => {
    const x = (sx / width) * 2 - 1 - shift.x, y = (sy / height) * 2 - 1 - shift.y;
    let dx = forward[0] + x * right[0] + y * up[0], dy = forward[1] + x * right[1] + y * up[1], dz = forward[2] + x * right[2] + y * up[2];
    const l = Math.hypot(dx, dy, dz);
    dx /= l; dy /= l; dz /= l;
    const b = eye[0] * dx + eye[1] * dy + eye[2] * dz;
    const c = eye[0] ** 2 + eye[1] ** 2 + eye[2] ** 2 - 1;
    const disc = b * b - c;
    if (disc < 0) return null;
    const d = -b - Math.sqrt(disc);
    if (d < 0) return null;
    const px = eye[0] + dx * d, py = eye[1] + dy * d, pz = eye[2] + dz * d;
    return [Math.atan2(px, pz) / (2 * Math.PI) + 0.5, 0.5 - Math.asin(Math.max(-1, Math.min(1, py))) / Math.PI];
  };
  const wrap = (d: number) => d - Math.round(d);
  const nx = 40, ny = 28;
  for (let j = 0; j <= ny; j++) {
    for (let i = 0; i <= nx; i++) {
      const sx = (i / nx) * width, sy = (j / ny) * height;
      const p = hit(sx, sy), px = hit(sx + 1, sy), py = hit(sx, sy + 1);
      if (!p || !px || !py) continue;
      const a = Math.hypot(wrap(px[0] - p[0]) * 1008, (px[1] - p[1]) * 504);
      const b = Math.hypot(wrap(py[0] - p[0]) * 1008, (py[1] - p[1]) * 504);
      const f0 = Math.max(Math.min(a, b), Math.max(a, b) / 8);
      const level = wantLevel(f0, bias);
      if (level < 3) continue;
      const L = Math.min(level, 8);
      const col = Math.min(Math.floor(p[0] * 2 ** (L + 1)), 2 ** (L + 1) - 1);
      const row = Math.min(Math.floor(p[1] * 2 ** L), 2 ** L - 1);
      // Nearer the middle and bottom of the screen first
      const priority = Math.hypot(sx / width - 0.5, sy / height - 0.2);
      const k = key(L, col, row);
      const seen = wanted.get(k);
      if (!seen || seen.priority > priority) wanted.set(k, { level: L, col, row, priority });
    }
  }
  return wanted;
}

export { CONTENT, GUTTER, TILE };

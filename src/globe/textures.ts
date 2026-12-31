// Loads the globe's textures in three steps: a small preview, the 4k base
// images, then (on desktop) the detail: city lights and clouds as layers of array
// textures, and colour, relief and ocean depth as tiles streamed for the view
// (tiles.ts). The colour is a map for each month (scripts/prep_months.py): changing
// month, its tiles fade to the base, the base crossfades to the new month's, and that
// month's tiles fade in. Base images and the light and cloud tiles stay compressed in
// graphics memory.
import {
  ClampToEdgeWrapping, DataArrayTexture, DataTexture, LinearFilter, LinearMipmapLinearFilter, LinearSRGBColorSpace,
  RedFormat, RepeatWrapping, RGBA_BPTC_Format, RGBA_ETC2_EAC_Format, RGBA_S3TC_DXT5_Format, Texture, TextureLoader,
  type CompressedTexture, type PerspectiveCamera, type WebGLRenderer,
} from "three";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";
import { CONFIG } from "../config.js";
import { TilePages, TileSet, tilesInView } from "./tiles";

const PATH = "textures/";
const TILE = 2048;
const LEVELS = 5;   // coarser levels come from the base images
const DETAIL = { sky: 8 } as const;
type Detail = keyof typeof DETAIL;

const pixel = (r: number, g: number, b: number, a: number) => {
  const texture = new DataTexture(new Uint8Array([r, g, b, a]), 1, 1);
  texture.needsUpdate = true;
  return texture;
};

const monthFolder = (month: number) => `day-${String(month).padStart(2, "0")}`;
const monthFile = (month: number) => `months/${monthFolder(month)}`;

export class GlobeTextures {
  readonly uniforms = {
    dayMap: { value: pixel(0, 0, 0, 255) as Texture },
    dayNext: { value: pixel(0, 0, 0, 255) as Texture },
    /** How far the colour is to the next month's, 0–1; how much its tiles show, 0–1 */
    dayChange: { value: [0, 1] },
    reliefMap: { value: pixel(128, 128, 128, 128) as Texture },
    skyMap: { value: pixel(0, 0, 0, 0) as Texture },
    seaMap: { value: pixel(60, 60, 60, 255) as Texture },
    bordersMap: { value: pixel(0, 0, 0, 255) as Texture },
    skyTiles: { value: new DataArrayTexture() },
    /** 0–1, how far the detail tiles have faded in */
    detailFade: { value: 0 },
    /** 1 once day.a holds the water mask (the preview has none) */
    baseReady: { value: 0 },
  };
  detailReady = false;
  memory = 0;   // bytes of graphics memory
  /** Streamed for the view: colour, relief, and ocean depth with the water mask */
  readonly streams: TileSet[];
  private pages = new TilePages();
  readonly streamUniforms: Record<string, { value: unknown }> = {};
  private lastScan = 0;
  private loader = new KTX2Loader();
  private handles: WebGLTexture[] = [];
  private bordersRequested = false;
  private disposed = false;

  constructor(private renderer: WebGLRenderer, private wake: () => void) {
    this.loader.detectSupport(renderer);   // three.js bundles the decoder itself
    const slots = CONFIG.performance.tileCache;
    this.streams = [
      new TileSet(renderer, "day", "rgba", slots, wake),
      new TileSet(renderer, "relief", "rg", slots, wake),
      new TileSet(renderer, "sea", "rg", slots, wake),
    ];
    this.streamUniforms.tilePages = { value: this.pages.texture };
    for (const set of this.streams) {
      this.streamUniforms[`${set.name}Cache`] = { value: set.cache };
      // first and last level, then its fade row and page table row: none until loaded
      this.streamUniforms[`${set.name}Tiles`] = { value: [3, 2, 0, 0] };
    }
  }

  /** Asks for the tiles the view needs and takes in what has arrived. Returns whether
   * it wants another frame. */
  stream(camera: PerspectiveCamera, width: number, height: number, shift: { x: number; y: number }, now: number) {
    if (!this.streams.some((set) => set.ready)) return false;
    if (now - this.lastScan > 150) {
      this.lastScan = now;
      const wanted = tilesInView(camera, width, height, shift, CONFIG.performance.tileSharpness);
      for (const set of this.streams) if (set.ready) set.request(wanted);
    }
    let busy = false;
    for (const set of this.streams) busy = set.update(now) || busy;
    return busy;
  }

  /** The month shown, 1–12 (0 before any), and the one asked for */
  month = 0;
  private wantedMonth = 1;
  private change: { month: number; map: CompressedTexture; at: number } | null = null;
  private monthLoading = false;
  private monthRetry = 0;

  /** Asks for a month's colour. Before load, it's the one to load. */
  setMonth(month: number) {
    if (month === this.wantedMonth) return;
    this.wantedMonth = month;
    this.wake();
  }

  /** Moves a change of month on. Returns whether one is under way. */
  updateMonth(dt: number, calm: boolean) {
    if (!this.month) return false;
    if (!this.change) {
      if (this.wantedMonth === this.month || this.monthLoading || Date.now() < this.monthRetry) return false;
      const month = this.wantedMonth;
      this.monthLoading = true;
      this.base(monthFile(month)).then((map) => {
        // (passed over while it loaded: a slider dragged on)
        if (this.disposed || month !== this.wantedMonth) this.release(map);
        else {
          this.uniforms.dayNext.value = map;
          this.change = { month, map, at: 0 };
        }
      }).catch((error) => {
        this.monthRetry = Date.now() + 10000;
        console.warn(error);
      }).finally(() => {
        this.monthLoading = false;
        this.wake();
      });
      return false;
    }
    const change = this.change, tiles = 0.4;   // seconds for the tiles to fade out
    change.at += dt;
    const k = calm ? 1 : Math.min(1, Math.max(0, change.at - tiles) / Math.max(0.05, CONFIG.land.monthFade));
    this.uniforms.dayChange.value = [k * k * (3 - 2 * k), Math.max(0, 1 - change.at / tiles)];
    if (k >= 1) {
      this.release(this.uniforms.dayMap.value as CompressedTexture);
      this.uniforms.dayMap.value = change.map;
      this.uniforms.dayChange.value = [0, 1];
      this.month = change.month;
      this.change = null;
      this.streams[0].switchTo(monthFolder(this.month));
      this.lastScan = 0;   // its tiles are asked for next frame: there may be no more after it
    }
    return true;
  }

  private release(map: CompressedTexture) {
    for (const level of map.mipmaps ?? []) this.memory -= level.data.byteLength;
    map.dispose();
  }

  async load() {
    const month = this.wantedMonth;
    this.streams[0].switchTo(monthFolder(month));
    const preview = new TextureLoader().loadAsync(`${PATH}preview.webp`).then((texture) => {
      if (this.uniforms.baseReady.value) return;
      texture.flipY = false;
      texture.wrapS = RepeatWrapping;
      this.uniforms.dayMap.value = texture;
      this.wake();
    }).catch(() => undefined);

    const [day, relief, sky, sea] = await Promise.all([monthFile(month), "relief-base", "sky-base", "sea-base"].map((name) => this.base(name)));
    await preview;
    if (this.disposed) return;
    this.uniforms.dayMap.value = day;
    this.uniforms.reliefMap.value = relief;
    this.uniforms.skyMap.value = sky;
    this.uniforms.seaMap.value = sea;
    this.uniforms.baseReady.value = 1;
    this.month = month;
    this.wake();
    if (this.wantsDetail()) {
      await Promise.all(this.streams.map(async (set) => {
        try {
          // The published site loads them from Cloudflare R2 (VITE_TILES_URL, set when building)
          await set.load(import.meta.env.VITE_TILES_URL ?? "tiles/");
          this.memory += set.memory;
        } catch {
          // No tiles built: the base images serve
        }
      }));
      this.pages.layout(this.streams);
      this.streamUniforms.tilePages.value = this.pages.texture;
      for (const set of this.streams) {
        if (set.ready) this.streamUniforms[`${set.name}Tiles`].value = [set.first, set.last, set.fadeRow, set.pageRow];
      }
      this.wake();
      await this.loadDetail();
    }
  }

  private wantsDetail() {
    const phone = matchMedia("(pointer: coarse)").matches && Math.min(screen.width, screen.height) < 700;
    return CONFIG.performance.detailTextures && !phone;
  }

  private async base(name: string): Promise<CompressedTexture> {
    const texture = await this.loader.loadAsync(`${PATH}${name}.ktx2`);
    texture.colorSpace = LinearSRGBColorSpace;   // the shader decodes sRGB itself
    texture.wrapS = RepeatWrapping;
    texture.wrapT = ClampToEdgeWrapping;
    texture.magFilter = LinearFilter;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.anisotropy = this.anisotropy();
    texture.needsUpdate = true;
    for (const level of texture.mipmaps ?? []) this.memory += level.data.byteLength;
    return texture;
  }

  private anisotropy() {
    return Math.min(CONFIG.performance.anisotropy, this.renderer.capabilities.getMaxAnisotropy());
  }

  // Tiles go straight into array textures, one per frame, so nothing stalls
  private async loadDetail() {
    const jobs = (Object.keys(DETAIL) as Detail[]).flatMap((set) =>
      Array.from({ length: DETAIL[set] }, (_, layer) => ({ set, layer })));
    const arrays = new Map<Detail, WebGLTexture>();
    let supported = true;
    const work = async () => {
      for (let job = jobs.shift(); job && supported && !this.disposed; job = jobs.shift()) {
        const tile = await this.loader.loadAsync(`${PATH}${job.set}_${String(job.layer).padStart(2, "0")}.ktx2`);
        await new Promise((resolve) => requestAnimationFrame(resolve));
        if (this.disposed) return;
        supported &&= this.uploadTile(arrays, job.set, job.layer, tile);
        tile.dispose();
      }
    };
    await Promise.all([work(), work(), work(), work()]);
    if (!supported || this.disposed) return;
    for (const [set, handle] of arrays) {
      const texture = new DataArrayTexture();
      // Hand three.js the finished texture: it only ever binds it
      const properties = this.renderer.properties.get(texture) as Record<string, unknown>;
      properties.__webglTexture = handle;
      properties.__webglInit = true;
      this.uniforms[`${set}Tiles`].value = texture;
    }
    this.detailReady = true;
    this.wake();
  }

  private uploadTile(arrays: Map<Detail, WebGLTexture>, set: Detail, layer: number, tile: CompressedTexture): boolean {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const formats: Record<number, number> = {
      [RGBA_BPTC_Format]: 0x8e8c, [RGBA_S3TC_DXT5_Format]: 0x83f3, [RGBA_ETC2_EAC_Format]: 0x9278,
    };
    const format = formats[tile.format as number];
    if (!format) return false;   // uncompressed would need too much memory
    let handle = arrays.get(set);
    if (!handle) {
      handle = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, handle);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, LEVELS, format, TILE, TILE, DETAIL[set]);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
      if (aniso) gl.texParameterf(gl.TEXTURE_2D_ARRAY, aniso.TEXTURE_MAX_ANISOTROPY_EXT, this.anisotropy());
      arrays.set(set, handle);
      this.handles.push(handle);
    }
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, handle);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    tile.mipmaps!.slice(0, LEVELS).forEach((level, i) => {
      const data = level.data as Uint8Array;
      gl.compressedTexSubImage3D(gl.TEXTURE_2D_ARRAY, i, 0, 0, layer, level.width, level.height, 1, format, data);
      this.memory += data.byteLength;
    });
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    this.renderer.resetState();
    return true;
  }

  /** Borders are off by default, so they load the first time they're shown. */
  loadBorders() {
    if (this.bordersRequested) return;
    this.bordersRequested = true;
    new TextureLoader().load(`${PATH}borders.webp`, (texture) => {
      texture.format = RedFormat;
      texture.flipY = false;
      texture.wrapS = RepeatWrapping;
      texture.anisotropy = this.anisotropy();
      this.uniforms.bordersMap.value = texture;
      this.wake();
    });
  }

  dispose() {
    this.disposed = true;
    const gl = this.renderer.getContext();
    for (const handle of this.handles) gl.deleteTexture(handle);
    for (const set of this.streams) set.dispose();
    this.pages.texture.dispose();
    for (const uniform of Object.values(this.uniforms)) if (uniform.value instanceof Texture) uniform.value.dispose();
    this.loader.dispose();
  }
}

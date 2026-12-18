// One animated data raster drawn inside the atmosphere: a field on a
// latitude-longitude grid, one byte per cell, many frames. It sits on a shell
// a little above the ground, so it's lit by the sun, fades on the night side
// and is seen through the haze like the clouds.
import { DataArrayTexture, DataTexture, LinearFilter, RedFormat, RepeatWrapping, ClampToEdgeWrapping } from "three";

export interface RasterGrid {
  width: number;
  height: number;
  /** Centre of the first cell, top-left, in degrees */
  lon0: number;
  lat0: number;
  /** Degrees per cell; latStep is negative for north-first rows */
  lonStep: number;
  latStep: number;
}

export interface RasterLook {
  /** 256 × 4 bytes: colour and opacity for each value byte */
  table: Uint8Array;
  /** Earth radii above the ground */
  height: number;
  /** Light of its own, seen on the night side, 0–1 */
  glow: number;
  visible: boolean;
}

export class AirRaster {
  readonly uniforms = {
    rasterFrames: { value: new DataArrayTexture(new Uint8Array(1), 1, 1, 1) },
    rasterLook: { value: new DataTexture(new Uint8Array(256 * 4), 256, 1) },
    rasterFrame: { value: [0, 0, 0] },
    rasterShape: { value: [0.003, 0, 0, 0] },
    rasterGrid: { value: [1, 0, 1, 0] },
  };
  frames = 0;
  bytes = 0;

  /** frames: width × height bytes per frame, frame after frame */
  setData(data: Uint8Array, grid: RasterGrid, frames: number) {
    const texture = new DataArrayTexture(data, grid.width, grid.height, frames);
    texture.format = RedFormat;
    texture.minFilter = texture.magFilter = LinearFilter;
    texture.generateMipmaps = false;
    texture.wrapS = RepeatWrapping;
    texture.wrapT = ClampToEdgeWrapping;
    texture.unpackAlignment = 1;
    texture.needsUpdate = true;
    this.uniforms.rasterFrames.value.dispose();
    this.uniforms.rasterFrames.value = texture;
    this.frames = frames;
    this.bytes = data.byteLength;
    // The shader gives map coordinates (u 0 at 180°W, v 0 at the north pole): turn them into cells
    const cellsU = 360 / grid.lonStep, cellsV = -180 / grid.latStep;
    this.uniforms.rasterGrid.value = [
      cellsU / grid.width, ((-180 - grid.lon0) / grid.lonStep + 0.5) / grid.width,
      cellsV / grid.height, ((90 - grid.lat0) / grid.latStep + 0.5) / grid.height,
    ];
  }

  setLook(look: RasterLook) {
    const table = this.uniforms.rasterLook.value;
    table.image.data!.set(look.table);
    table.minFilter = table.magFilter = LinearFilter;
    table.needsUpdate = true;
    this.uniforms.rasterShape.value = [look.height, look.glow, look.visible && this.frames ? 1 : 0, 0];
  }

  /** time in frames, from 0; wraps around, blending the last frame into the first */
  setTime(time: number) {
    if (!this.frames) return;
    const t = ((time % this.frames) + this.frames) % this.frames, a = Math.floor(t);
    this.uniforms.rasterFrame.value = [a, (a + 1) % this.frames, t - a];
  }
}

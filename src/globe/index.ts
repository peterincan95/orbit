// createGlobe(canvas): the whole globe, with no framework and no page of its
// own. Data goes on it with globe.addLayer(); see README.md.
import {
  Mesh, MeshBasicMaterial, NoToneMapping, Object3D, PerspectiveCamera, Scene, SphereGeometry, Vector3, WebGLRenderer,
} from "three";
import { CONFIG } from "../config.js";
import { Atmosphere } from "./atmosphere";
import { GlobeControls } from "./controls";
import { Earth } from "./earth";
import { sunDirection, toWorld } from "./geo";
import { Lens, activeLens } from "./lens";
import { cloudUniforms } from "./cloud-cover";
import { CurrentField } from "./currents";
import { WindField } from "./field";
import { Fires } from "./fires";
import { Plankton } from "./plankton";
import { Stars } from "./stars";
import { Storms } from "./storms";
import { Streams } from "./streams";
import { GlobeTextures } from "./textures";

export interface GlobeLayer {
  /** Drawn on the globe: radius 1, placed with toWorld(). Colours are linear light. */
  object: Object3D;
  /** Called before each frame. Return true to keep the globe drawing (an animation). */
  update?: (seconds: number, dt: number) => boolean | void;
}

export type Globe = ReturnType<typeof createGlobe>;

export function createGlobe(canvas: HTMLCanvasElement) {
  const renderer = new WebGLRenderer({ canvas, antialias: false, alpha: false, depth: false, stencil: false, powerPreference: "high-performance" });
  renderer.autoClear = false;
  renderer.toneMapping = NoToneMapping;
  renderer.info.autoReset = false;

  const atmosphere = new Atmosphere();
  const textures = new GlobeTextures(renderer, wake);
  const field = new WindField(wake);
  const wind = new Streams(field, atmosphere, () => CONFIG.wind);
  const plankton = new Plankton();
  const storms = new Storms(renderer, wake);
  const earth = new Earth(atmosphere, textures, plankton, storms);
  // The currents and fires go under the clouds, read with the earth shader's own cloud settings
  const clouds = cloudUniforms(earth.pass.uniforms);
  const sea = new CurrentField();
  const currents = new Streams(sea, atmosphere, () => CONFIG.currents, clouds);
  const fires = new Fires(atmosphere, clouds);
  // The clouds' clock waits for the ERA5 hours too, so the two stay together
  storms.waitFor = (hour) => field.has(hour);
  const stars = new Stars();
  const lens = new Lens();
  const controls = new GlobeControls(canvas, wake);
  const shutter = new PerspectiveCamera();

  const background = new Scene();
  background.add(stars.points, earth.pass.mesh);
  // Data layers are hidden behind the globe by a sphere that draws only depth
  const foreground = new Scene();
  const occluder = new Mesh(new SphereGeometry(0.9985, 160, 80), new MeshBasicMaterial({ colorWrite: false }));
  occluder.renderOrder = -1;
  foreground.add(occluder);
  const layers = new Set<GlobeLayer>();
  const animations = new Set<(seconds: number, dt: number) => boolean | void>();

  const time = new Date(CONFIG.sun.time);
  const sun = new Vector3();
  controls.sun = sun;
  const calm = matchMedia("(prefers-reduced-motion: reduce)");

  let frame = 0;             // the waiting requestAnimationFrame
  let last = 0;              // ms, when the last frame was drawn
  let seconds = 0;
  let dirty = true;
  let scale = 1;             // resolution share, lowered while frames run slow
  let slow = 0, quick = 0;
  let settleAt = 0;
  let cssWidth = 0, cssHeight = 0, ratio = 1;
  let disposed = false;
  // Data loaded the first time its layer is switched on
  const onDemand = [
    { on: () => CONFIG.currents.visible, load: () => sea.load("data/currents/"), started: false },
    { on: () => CONFIG.plankton.visible, load: () => plankton.load("data/plankton/"), started: false },
    { on: () => CONFIG.fires.visible, load: () => fires.load("data/fires/"), started: false },
  ];
  const stats = { frameMs: 0, drawCalls: 0 };

  function wake() {
    dirty = true;
    if (!frame && !disposed) frame = requestAnimationFrame(tick);
  }

  function size() {
    const width = Math.max(1, Math.round(cssWidth * ratio * scale)), height = Math.max(1, Math.round(cssHeight * ratio * scale));
    if (canvas.width !== width || canvas.height !== height) renderer.setSize(width, height, false);
    lens.resize(width, height);
    stars.refresh(ratio * scale);
  }

  const observer = new ResizeObserver(() => {
    cssWidth = canvas.clientWidth;
    cssHeight = canvas.clientHeight;
    ratio = Math.min(devicePixelRatio || 1, CONFIG.performance.maxPixelRatio);
    if (!cssWidth || !cssHeight) return;
    controls.resize(cssWidth, cssHeight);
    size();
    draw(0, null);           // in the same frame, so resizing never flashes
    wake();
  });
  observer.observe(canvas);

  /** Lowers the resolution while moving frames run slow, and raises it again. */
  function adapt(ms: number, moving: boolean, now: number) {
    if (!CONFIG.performance.adaptive) {
      if (scale !== 1) { scale = 1; size(); }
      return;
    }
    if (!moving) return;
    settleAt = now + 220;
    const budget = 1000 / CONFIG.performance.targetFps;
    slow = ms > budget * 1.15 ? slow + 1 : Math.max(0, slow - 0.5);
    quick = ms < budget * 0.95 ? quick + 1 : 0;
    if (slow > 5 && scale > CONFIG.performance.minScale) {
      scale = Math.max(CONFIG.performance.minScale, scale * 0.82);
      slow = quick = 0;
      size();
    } else if (quick > 150 && scale < 1) {
      scale = Math.min(1, scale / 0.9);
      quick = 0;
      size();
    }
  }

  function draw(dt: number, earlier: PerspectiveCamera | null) {
    if (!cssWidth || !cssHeight) return;
    const started = performance.now();
    renderer.info.reset();
    atmosphere.update(renderer);
    earth.update(controls.camera, sun, dt);
    // Smooth edges for data layers and the streams' lines (MSAA), only while they're up
    const streams = Math.max(wind.visible ? CONFIG.wind.antialias : 0, currents.visible ? CONFIG.currents.antialias : 0);
    lens.setSamples(layers.size ? 4 : Math.round(streams));
    renderer.setRenderTarget(lens.scene);
    renderer.setClearColor(0x000000, 1);
    renderer.clear();
    renderer.render(background, controls.camera);
    if (fires.visible) renderer.render(fires.scene, controls.camera);
    if (currents.visible) renderer.render(currents.scene, controls.camera);
    if (wind.visible) renderer.render(wind.scene, controls.camera);
    if (layers.size) renderer.render(foreground, controls.camera);
    lens.render(renderer, controls.camera, earlier, seconds);
    stats.frameMs = performance.now() - started;
    stats.drawCalls = renderer.info.render.calls;
  }

  function tick(now: number) {
    frame = 0;
    if (disposed) return;
    const drifting = (CONFIG.clouds.driftSpeed !== 0 && CONFIG.clouds.opacity > 0 || lens.moving) && !calm.matches;
    if (!dirty && now - last < 1000 / CONFIG.performance.idleFps - 4) {
      frame = requestAnimationFrame(tick);
      return;
    }
    const elapsed = now - last;
    const dt = last ? Math.min(elapsed / 1000, 0.1) : 0;
    last = now;
    seconds += dt;
    dirty = false;

    const moving = controls.update(dt, calm.matches);
    let animating = false;
    // Map tiles for what's in view now
    const pe = controls.camera.projectionMatrix.elements;
    controls.camera.updateMatrixWorld();
    if (textures.stream(controls.camera, canvas.width, canvas.height, { x: -pe[8], y: -pe[9] }, now)) animating = true;
    for (const layer of layers) if (layer.update?.(seconds, dt)) animating = true;
    for (const step of animations) if (step(seconds, dt)) animating = true;
    // Satellite clouds, lightning and aurora
    if (storms.update(seconds, dt, controls.camera.position, calm.matches)) animating = true;
    if (earth.lightsFading) animating = true;
    // ERA5 wind, ocean currents, plankton and fires
    field.update(storms.time);
    if (wind.update(dt, controls.camera, sun, calm.matches)) animating = true;
    for (const data of onDemand) {
      if (data.started || !data.on()) continue;
      data.started = true;
      data.load().then(wake).catch((error) => console.error(error));
    }
    if (currents.update(dt, controls.camera, sun, calm.matches)) animating = true;
    if (plankton.update(dt, calm.matches)) animating = true;
    if (fires.update(seconds, dt, controls.camera.position, sun, ratio * scale, calm.matches)) animating = true;
    if (textures.detailReady && textures.uniforms.detailFade.value < 1) {
      textures.uniforms.detailFade.value = Math.min(1, textures.uniforms.detailFade.value + dt / 0.6);
      animating = true;
    }
    if (elapsed < 250) adapt(elapsed, moving, now);
    // At rest the globe goes back to full resolution
    if (!moving && scale < 1 && now > settleAt) { scale = 1; size(); }

    const { velocity } = controls;
    const open = activeLens().motionBlur;
    const blur = moving && dt > 0 && open > 0 && !calm.matches;
    if (blur) {
      controls.place(shutter, controls.lon - velocity.lon * open, controls.lat - velocity.lat * open,
        Math.max(1.003, controls.distance - velocity.distance * open));
    }
    draw(calm.matches ? 0 : dt, blur ? shutter : null);

    if (moving || animating || scale < 1) dirty = true;
    if (dirty || drifting) frame ||= requestAnimationFrame(tick);
  }

  function setTime(next: Date) {
    time.setTime(next.getTime());
    sunDirection(time, sun);
    wake();
  }

  /** Applies CONFIG again: call it after changing a value. */
  function refresh() {
    earth.refresh();
    storms.refresh();
    lens.refresh();
    ratio = Math.min(devicePixelRatio || 1, CONFIG.performance.maxPixelRatio);
    if (cssWidth) size();
    wake();
  }

  refresh();
  setTime(time);

  return {
    controls,
    toWorld,
    get time() { return new Date(time); },
    setTime,
    /** Sets the sun by UTC hour (0–24), keeping the date. */
    setHour(hour: number) {
      const next = new Date(time);
      next.setUTCHours(0, 0, Math.round(Math.min(hour, 23.9999) * 3600), 0);
      setTime(next);
    },
    addLayer(layer: GlobeLayer) {
      layers.add(layer);
      foreground.add(layer.object);
      wake();
      return () => {
        layers.delete(layer);
        foreground.remove(layer.object);
        wake();
      };
    },
    /** ERA5 wind, a day keeping time with the clouds, drawn as streams */
    field,
    /** Phytoplankton on the sea: setLook for its colours */
    plankton,
    /** Wildfire hotspots: setLook for their colours and sizes */
    fires,
    /** Runs before each frame. Return true to keep the globe drawing. */
    animate(step: (seconds: number, dt: number) => boolean | void) {
      animations.add(step);
      wake();
      return () => animations.delete(step);
    },
    refresh,
    wake,
    /** The film look as last drawn, so page elements can match it. */
    film: () => lens.film,
    load: () => Promise.all([
      textures.load(),
      CONFIG.clouds.satellite ? storms.load("data/storms/").catch((error) => console.error(error)) : null,
      field.load("data/era5/").catch((error) => console.error(error)),
    ]),
    /** The satellite clouds' hour, or null before they load */
    get weatherTime() { return storms.time; },
    stats: () => ({
      ...stats, width: canvas.width, height: canvas.height, scale,
      textureMB: (textures.memory + plankton.bytes + storms.bytes) / 1048576, detail: textures.detailReady,
      dataMB: (field.bytes + sea.bytes + fires.bytes) / 1048576,
      tiles: Object.fromEntries(textures.streams.map((set) => [set.name, set.count])),
    }),
    /** GPU time of one frame in ms, waiting for it to finish. Blocks the page: for tuning only. */
    measure(frames = 20, withBlur = false) {
      const gl = renderer.getContext(), pixel = new Uint8Array(4);
      const finish = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      if (withBlur) controls.place(shutter, controls.lon - 1, controls.lat, controls.distance);
      draw(0, null);
      finish();
      const started = performance.now();
      for (let i = 0; i < frames; i++) {
        draw(0, withBlur ? shutter : null);
        finish();
      }
      return (performance.now() - started) / frames;
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      controls.dispose();
      textures.dispose();
      storms.dispose();
      plankton.dispose();
      fires.dispose();
      wind.dispose();
      currents.dispose();
      atmosphere.dispose();
      lens.dispose();
      renderer.dispose();
    },
  };
}

// createGlobe(canvas): the whole globe, with no framework and no page of its
// own. Data goes on it with globe.addLayer(); see README.md.
import {
  Mesh, MeshBasicMaterial, NoToneMapping, Object3D, PerspectiveCamera, Scene, SphereGeometry, Vector3, WebGLRenderer,
} from "three";
import { CONFIG } from "../config.js";
import { Atmosphere } from "./atmosphere";
import { GlobeControls } from "./controls";
import { Earth } from "./earth";
import { TURN, siderealAngle, sunDirection, toWorld } from "./geo";
import { Lens, activeLens } from "./lens";
import { cloudUniforms } from "./cloud-cover";
import { Feed } from "./feed";
import { CurrentField, WindField } from "./field";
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

/** live: the time now and the newest weather. replay: the last 24 hours, playing.
 * set: the sun where the page put it, the newest weather */
export type ClockMode = "live" | "replay" | "set";

export type Globe = ReturnType<typeof createGlobe>;

export function createGlobe(canvas: HTMLCanvasElement) {
  const renderer = new WebGLRenderer({ canvas, antialias: false, alpha: false, depth: false, stencil: false, powerPreference: "high-performance" });
  renderer.autoClear = false;
  renderer.toneMapping = NoToneMapping;
  renderer.info.autoReset = false;

  const atmosphere = new Atmosphere();
  const textures = new GlobeTextures(renderer, wake);
  const field = new WindField(() => CONFIG.wind.visible, wake);
  const wind = new Streams(field, atmosphere, () => CONFIG.wind);
  const storms = new Storms(renderer, wake);
  const earth = new Earth(atmosphere, textures, storms);
  // The currents go under the clouds, read with the earth shader's own cloud settings
  const clouds = cloudUniforms(earth.pass.uniforms);
  const sea = new CurrentField(() => CONFIG.currents.visible, wake);
  const currents = new Streams(sea, atmosphere, () => CONFIG.currents, clouds);
  // The replay waits for the wind and currents too, so they stay together
  storms.waitFor = (at) => field.has(at) && sea.has(at);
  storms.ended = () => goLive();
  const feed = new Feed((latest) => {
    if (latest.clouds) storms.set(latest.clouds, feed.path);
    if (latest.wind) field.set(latest.wind, feed.path);
    if (latest.currents) sea.set(latest.currents, feed.path);
  });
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

  // The clock, and the sun and sky it sets: as shown, and where they're easing to
  let mode: ClockMode = "live";
  const time = new Date();
  const sun = new Vector3(1, 0, 0), sunGoal = new Vector3(), sunFrom = new Vector3(), axis = new Vector3();
  let sky = 0, skyGoal = 0, skyFrom = 0;
  let easing = 1;            // 0–1, how far through the ease
  controls.sun = sunGoal;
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

    let animating = runClock(dt);
    const moving = controls.update(dt, calm.matches) || mode === "replay";
    // Map tiles for what's in view now
    const pe = controls.camera.projectionMatrix.elements;
    controls.camera.updateMatrixWorld();
    if (textures.stream(controls.camera, canvas.width, canvas.height, { x: -pe[8], y: -pe[9] }, now)) animating = true;
    for (const layer of layers) if (layer.update?.(seconds, dt)) animating = true;
    for (const step of animations) if (step(seconds, dt)) animating = true;
    // Satellite clouds, lightning and aurora (the replay's clock too)
    if (storms.update(seconds, dt, controls.camera.position, calm.matches)) animating = true;
    if (earth.lightsFading) animating = true;
    // Wind and ocean currents, for the time the clouds are for
    const weather = mode === "replay" ? time.getTime() : Date.now();
    field.update(weather);
    sea.update(weather);
    if (wind.update(dt, controls.camera, sun, calm.matches)) animating = true;
    if (currents.update(dt, controls.camera, sun, calm.matches)) animating = true;
    if (textures.updateMonth(dt, calm.matches)) animating = true;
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

  /** Shows a time: the sun and sky go there, at once or over CONFIG.live.ease. */
  function show(next: number, ease = false) {
    time.setTime(next);
    sunDirection(time, sunGoal);
    skyGoal = siderealAngle(time);
    textures.setMonth(time.getUTCMonth() + 1);
    if (ease && !calm.matches) {
      sunFrom.copy(sun);
      skyFrom = sky;
      easing = 0;
    }
    placeSky(0);
    wake();
  }

  /** Puts the sun and stars where they're due, or on their way there. */
  function placeSky(dt: number) {
    easing = Math.min(1, easing + dt / Math.max(0.05, CONFIG.live.ease));
    const k = easing * easing * (3 - 2 * easing);
    const angle = sunFrom.angleTo(sunGoal);
    if (k >= 1 || angle < 1e-6) sun.copy(sunGoal);
    else {
      axis.crossVectors(sunFrom, sunGoal);
      if (axis.lengthSq() < 1e-9) axis.set(0, 1, 0);
      sun.copy(sunFrom).applyAxisAngle(axis.normalize(), angle * k);
    }
    sky = k >= 1 ? skyGoal : skyFrom + ((((skyGoal - skyFrom) % 360) + 540) % 360 - 180) * k;
    stars.turnTo(sky);
  }

  /** Runs the clock on: the Earth turns beneath the camera by as much. */
  function runClock(dt: number) {
    const next = mode === "live" ? Date.now() : mode === "replay" ? storms.replayTime : null;
    if (next !== null && next !== time.getTime()) {
      controls.turn(((next - time.getTime()) / 1000) * TURN);
      show(next);
    }
    placeSky(dt);
    return easing < 1;
  }

  /** The time now, with the newest weather. */
  function goLive() {
    storms.live();
    mode = "live";
    show(Date.now(), true);
  }

  /** The last 24 hours, then live again. Nothing to replay: stays as it is. */
  function replay() {
    const from = storms.replay();
    if (from === null) return;
    mode = "replay";
    show(from, true);
  }

  /** Stops the clock at a time of the caller's: the sun only, the weather stays the newest. */
  function setTime(next: Date) {
    storms.live();
    mode = "set";
    easing = 1;
    show(next.getTime());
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
  show(Date.now());
  // Something to draw now and then, even when nothing moves
  const minute = setInterval(() => mode === "live" && wake(), 30000);

  return {
    controls,
    toWorld,
    get time() { return new Date(time); },
    setTime,
    goLive,
    replay,
    get mode() { return mode; },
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
    /** Resolves once there's a globe to show. Weather that's slow or missing doesn't hold it up:
     * the still cloud map serves until it comes. */
    load: () => Promise.all([
      textures.load(),
      Promise.race([
        feed.check().then(() => storms.first()).catch((error) => console.warn(error)),
        new Promise((resolve) => setTimeout(resolve, 12000)),
      ]),
    ]),
    /** When the newest of each kind of weather is for, or null */
    weather: () => ({ clouds: storms.newest, wind: field.newest, currents: sea.newest }),
    stats: () => ({
      ...stats, width: canvas.width, height: canvas.height, scale,
      textureMB: (textures.memory + storms.bytes) / 1048576, detail: textures.detailReady, month: textures.month,
      dataMB: (field.bytes + sea.bytes) / 1048576,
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
      feed.dispose();
      clearInterval(minute);
      wind.dispose();
      currents.dispose();
      atmosphere.dispose();
      lens.dispose();
      renderer.dispose();
    },
  };
}

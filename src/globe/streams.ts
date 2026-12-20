// A flow as moving streams, like a weather app's wind: particles carried by it
// (the ERA5 wind, field.ts, or the ocean currents, currents.ts), each leaving a
// fading trail of the places it has been. Each use has its own settings in
// config (CONFIG.wind, CONFIG.currents); a flow with gaps (the sea's, at the
// land) has its particles born only where it flows, and born again on reaching a gap.
// Everything moves on the CPU: each particle steps along the wind (midpoint
// method, in short substeps so vortices stay smooth), and every so often its
// place goes into its trail. Particles are born at random points on the
// screen, so they're as dense in the horizon view as in the globe view, and
// are born again when they age, leave the screen or pass behind the globe.
// The wind is drawn over the clouds; the currents go under them, hidden by how
// thick they are, like the city lights (cloud-cover.ts).
import { AdditiveBlending, BufferAttribute, Color, LineSegments, Matrix4, Scene, ShaderMaterial, Vector3, type PerspectiveCamera } from "three";
import { BufferGeometry } from "three";
import { CONFIG } from "../config.js";
import { DEG } from "./geo";
import type { Flow } from "./field";
import { ATMOSPHERE_GLSL, type Atmosphere } from "./atmosphere";
import { CLOUD_COVER_GLSL } from "./cloud-cover";
import type { IUniform } from "three";

const TRAIL = 14;        // places kept per trail, besides the particle itself
const MAX_STEP = 0.2;    // degrees, the longest substep

const VERTEX = /* glsl */ `
precision highp float;
precision highp sampler2D;
${ATMOSPHERE_GLSL}
uniform sampler2D transmittanceTable;
#ifdef UNDER_CLOUDS
${CLOUD_COVER_GLSL}
#endif
// position: longitude, latitude (degrees), and how strong the line is here
uniform float radius;
uniform vec3 eye, sun, windColor;
uniform vec2 windLook;    // brightness, night
varying vec3 light;

void main() {
  float lat = radians(position.y), lon = radians(position.x);
  vec3 n = vec3(cos(lat) * sin(lon), sin(lat), cos(lat) * cos(lon));
  // Faded where the globe's edge hides it
  float d = length(eye);
  float edge = smoothstep(1.0 / d, 1.0 / d + 0.03, dot(n, eye / d));
  float day = smoothstep(-0.15, 0.1, dot(n, sun));
  // Dimmed (and reddened) by the air between it and the eye, like the ground: most near the edge
  vec3 at = n * radius;
  float towardEye = dot(n, normalize(eye - at));
  vec3 through = textureLod(transmittanceTable, transmittanceUv(radius, towardEye), 0.0).rgb;
  light = windColor * through * position.z * edge * mix(windLook.y, 1.0, day) * windLook.x;
#ifdef UNDER_CLOUDS
  if (position.z > 0.0) light *= throughClouds(n, eye);
#endif
  gl_Position = projectionMatrix * viewMatrix * vec4(at, 1.0);
}`;

const FRAGMENT = /* glsl */ `
precision highp float;
varying vec3 light;
void main() {
  gl_FragColor = vec4(light, 1.0);
}`;

/** A stream layer's settings, as in CONFIG.wind */
export type StreamSettings = typeof CONFIG.wind;

export class Streams {
  readonly scene = new Scene();
  private readonly lines: LineSegments;
  private readonly material: ShaderMaterial;
  private readonly geometry = new BufferGeometry();
  private count = 0;
  private head = new Float32Array(0);    // lon, lat per particle
  private trail = new Float32Array(0);   // lon, lat per particle per slot: a ring, newest at `slot`
  private speed = new Float32Array(0);   // m/s, as last stepped
  private age = new Float32Array(0);
  private life = new Float32Array(0);    // seconds; below 0: waiting to be born
  private out = new Float32Array(0);     // the line vertices: lon, lat, strength
  private outAttribute: BufferAttribute | null = null;
  private slot = 0;
  private sinceSample = 0;
  /** How much the layer is shown, 0–1, as it fades */
  shown = 0;
  private readonly viewProjection = new Matrix4();
  private readonly ray = new Vector3();

  /** clouds: the earth shader's cloud uniforms (cloudUniforms), to draw them under the clouds */
  constructor(private field: Flow, atmosphere: Atmosphere, private settings: () => StreamSettings, clouds?: Record<string, IUniform>) {
    this.material = new ShaderMaterial({
      defines: clouds ? { UNDER_CLOUDS: 1 } : {},
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: {
        ...atmosphere.uniforms,
        ...clouds,
        radius: { value: 1.004 },
        eye: { value: new Vector3() },
        sun: { value: new Vector3() },
        windLook: { value: [1, 0.3] },
        windColor: { value: new Color() },
      },
      blending: AdditiveBlending,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    this.lines = new LineSegments(this.geometry, this.material);
    this.lines.frustumCulled = false;
    this.scene.add(this.lines);
  }

  /** Whether there's anything to draw */
  get visible() {
    return this.shown > 0 && this.field.ready && this.count > 0;
  }

  private resize() {
    const count = Math.max(0, Math.round(this.settings().count));
    if (count === this.count) return;
    this.count = count;
    this.head = new Float32Array(count * 2);
    this.trail = new Float32Array(count * TRAIL * 2);
    this.speed = new Float32Array(count);
    this.age = new Float32Array(count);
    this.life = new Float32Array(count).fill(-1);
    this.out = new Float32Array(count * (TRAIL + 1) * 3);
    // Each trail: the particle, then its places newest first, joined in order
    const index = new Uint32Array(count * TRAIL * 2);
    for (let i = 0; i < count; i++) {
      const first = i * (TRAIL + 1);
      for (let k = 0; k < TRAIL; k++) index.set([first + k, first + k + 1], (i * TRAIL + k) * 2);
    }
    this.geometry.setIndex(new BufferAttribute(index, 1));
    this.outAttribute = new BufferAttribute(this.out, 3);
    this.outAttribute.setUsage(35048);   // DYNAMIC_DRAW
    this.geometry.setAttribute("position", this.outAttribute);
  }

  /** A random place on the globe under a random point of the screen, or null if it missed. Fewer
   *  towards the horizon, where the ground is seen edge-on and a trail is only a dash */
  private placeOnScreen(camera: PerspectiveCamera): [number, number] | null {
    const w: [number, number] = [0, 0];
    for (let tries = 0; tries < 12; tries++) {
      const eye = camera.position;
      this.ray.set(Math.random() * 2 - 1, Math.random() * 2 - 1, 0.5).unproject(camera).sub(eye).normalize();
      const b = eye.dot(this.ray), c = eye.lengthSq() - 1;
      const disc = b * b - c;
      if (disc < 0) continue;
      const t = -b - Math.sqrt(disc);
      if (t <= 0) continue;
      const x = eye.x + this.ray.x * t, y = eye.y + this.ray.y * t, z = eye.z + this.ray.z * t;
      const facing = -(x * this.ray.x + y * this.ray.y + z * this.ray.z);
      if (Math.random() > Math.pow(facing, this.settings().horizonThinning)) continue;
      const lon = Math.atan2(x, z) / DEG, lat = Math.asin(Math.max(-1, Math.min(1, y))) / DEG;
      if (!this.field.flowAt(lon, lat, w)) continue;   // nothing flows here (land, for the sea)
      return [lon, lat];
    }
    return null;
  }

  /** Moves the particles. Returns whether it wants frames. */
  update(dt: number, camera: PerspectiveCamera, sun: Vector3, calm: boolean) {
    const cfg = this.settings();
    const goal = cfg.visible && this.field.ready ? 1 : 0;
    const k = calm ? 1 : Math.min(1, dt / Math.max(0.01, CONFIG.layers.fade));
    this.shown = Math.abs(goal - this.shown) <= k ? goal : this.shown + Math.sign(goal - this.shown) * k;
    const fading = this.shown !== goal;
    if (!this.field.ready || this.shown === 0) return fading;
    this.resize();

    const eye = camera.position, d = eye.length();
    const ex = eye.x / d, ey = eye.y / d, ez = eye.z / d, horizon = 1 / d;
    // Degrees per second for each m/s, scaled by how much ground the screen spans (height and lens),
    // so it looks alike from near and far
    const span = Math.max(d - 1, 0.002) * Math.tan((camera.fov * DEG) / 2);
    const rate = cfg.speed * Math.pow(span, cfg.followZoom);
    const interval = Math.max(0.01, cfg.trail / TRAIL);
    const step = calm ? 0 : dt;
    this.sinceSample += step;
    const sample = this.sinceSample >= interval;
    if (sample) {
      this.sinceSample %= interval;
      this.slot = (this.slot + 1) % TRAIL;
    }
    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const m = this.viewProjection.elements;

    const w: [number, number] = [0, 0];
    const fadeTime = 0.5, fullSpeed = Math.max(0.1, cfg.fullSpeed);
    for (let i = 0; i < this.count; i++) {
      const h = i * 2, ring = i * TRAIL * 2;
      let lon = this.head[h], lat = this.head[h + 1];
      this.age[i] += step;
      let reborn = this.life[i] < 0 || this.age[i] > this.life[i];
      if (!reborn) {
        // Off the screen, or behind the globe's edge: born again elsewhere
        const cl = Math.cos(lat * DEG), x = cl * Math.sin(lon * DEG), y = Math.sin(lat * DEG), z = cl * Math.cos(lon * DEG);
        const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
        const cx = (m[0] * x + m[4] * y + m[8] * z + m[12]) / cw, cy = (m[1] * x + m[5] * y + m[9] * z + m[13]) / cw;
        if (cw <= 0 || Math.abs(cx) > 1.1 || Math.abs(cy) > 1.1 || x * ex + y * ey + z * ez < horizon) reborn = true;
      }
      if (reborn) {
        const place = this.placeOnScreen(camera);
        if (!place) {
          this.life[i] = -1;
          this.out.fill(0, i * (TRAIL + 1) * 3, (i + 1) * (TRAIL + 1) * 3);
          continue;
        }
        [lon, lat] = place;
        for (let s = 0; s < TRAIL; s++) this.trail.set(place, ring + s * 2);
        // Staggered the first time, so they don't all fade together
        this.age[i] = this.life[i] < 0 && this.speed[i] === 0 ? Math.random() * cfg.lifetime * 0.5 : 0;
        this.life[i] = cfg.lifetime * (0.6 + Math.random() * 0.8);
        this.speed[i] = 0.001;
      } else if (step > 0) {
        // Midpoint steps, short enough to follow a vortex round
        let flows = this.field.flowAt(lon, lat, w);
        const reach = Math.hypot(w[0], w[1]) * rate * step;
        const n = Math.min(6, Math.max(1, Math.ceil(reach / MAX_STEP))), sub = (rate * step) / n;
        for (let s = 0; s < n; s++) {
          if (s > 0) flows = this.field.flowAt(lon, lat, w) && flows;
          const c0 = Math.max(Math.cos(lat * DEG), 0.05);
          const midLon = lon + (w[0] / c0) * sub * 0.5, midLat = Math.max(-89.9, Math.min(89.9, lat + w[1] * sub * 0.5));
          flows = this.field.flowAt(midLon, midLat, w) && flows;
          const c1 = Math.max(Math.cos(midLat * DEG), 0.05);
          lon += (w[0] / c1) * sub;
          lat = Math.max(-89.9, Math.min(89.9, lat + w[1] * sub));
        }
        if (lon > 180) lon -= 360;
        else if (lon < -180) lon += 360;
        this.speed[i] = Math.hypot(w[0], w[1]);
        // Ran into the land: it fades out where it is and is born again elsewhere
        if (!flows) this.life[i] = Math.min(this.life[i], this.age[i] + 0.5);
      }
      this.head[h] = lon;
      this.head[h + 1] = lat;
      if (sample) this.trail.set([lon, lat], ring + this.slot * 2);

      // The line: the particle, then its trail newest first, fading along it and in and out with its life
      const life = Math.max(0, Math.min(1, this.age[i] / fadeTime, (this.life[i] - this.age[i]) / fadeTime));
      const x = this.speed[i] / fullSpeed;
      const calmness = cfg.calmBrightness + (1 - cfg.calmBrightness) * Math.min(1, x * x * (3 - 2 * Math.min(1, x)));
      const strength = life * calmness;
      const o = i * (TRAIL + 1) * 3;
      this.out[o] = lon;
      this.out[o + 1] = lat;
      this.out[o + 2] = strength;
      const trailSpan = TRAIL * interval;
      for (let s = 0; s < TRAIL; s++) {
        const from = ring + ((this.slot - s + TRAIL) % TRAIL) * 2;
        const along = Math.max(0, 1 - (this.sinceSample + s * interval) / trailSpan);
        const v = o + (s + 1) * 3;
        this.out[v] = this.trail[from];
        this.out[v + 1] = this.trail[from + 1];
        this.out[v + 2] = strength * along * along;
      }
    }
    this.outAttribute!.needsUpdate = true;

    const u = this.material.uniforms;
    u.radius.value = 1 + cfg.height;
    u.eye.value.copy(eye);
    u.sun.value.copy(sun);
    const shown = this.shown * this.shown * (3 - 2 * this.shown);
    u.windLook.value = [cfg.brightness * shown, cfg.night];
    u.windColor.value.set(cfg.color);
    return !calm || fading;
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}

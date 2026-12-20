// Wildfire hotspots for one day (scripts/prep_fires.py): NASA FIRMS, VIIRS
// 375 m. Each is a glowing point, its colour and size from its fire radiative
// power on a blackbody ramp (the page builds the colours from config), with a
// slow flicker. Under the clouds, hidden by how thick they are, like the city
// lights (cloud-cover.ts), and dimmed by the air between it and the eye.
import {
  AdditiveBlending, BufferAttribute, BufferGeometry, Color, Points, Scene, ShaderMaterial, Vector3,
} from "three";
import { CONFIG } from "../config.js";
import { ATMOSPHERE_GLSL, type Atmosphere } from "./atmosphere";
import { CLOUD_COVER_GLSL } from "./cloud-cover";
import type { IUniform } from "three";
import { bytes } from "./field";

export interface FiresMeta {
  source: string;
  day: string;
  count: number;
  frp: { median: number; p99: number; max: number };
}

const VERTEX = /* glsl */ `
precision highp float;
precision highp sampler2D;
${ATMOSPHERE_GLSL}
uniform sampler2D transmittanceTable;
${CLOUD_COVER_GLSL}
// position: longitude, latitude (degrees), and the fire's power on the ramp, 0–1
attribute vec3 tone;
uniform float radius, pixels, time;
uniform vec3 eye, sun;
uniform vec4 fireLook;    // brightness, size (px), size by power, day
uniform vec2 fireFlicker; // how much, how fast
varying vec3 light;

void main() {
  float lat = radians(position.y), lon = radians(position.x);
  vec3 n = vec3(cos(lat) * sin(lon), sin(lat), cos(lat) * cos(lon));
  float d = length(eye);
  float edge = smoothstep(1.0 / d, 1.0 / d + 0.02, dot(n, eye / d));
  float day = smoothstep(-0.12, 0.1, dot(n, sun));
  vec3 at = n * radius;
  float towardEye = dot(n, normalize(eye - at));
  vec3 through = textureLod(transmittanceTable, transmittanceUv(radius, towardEye), 0.0).rgb;
  // Each fire breathes at its own pace
  float seed = fract(sin(dot(position.xy, vec2(12.9898, 78.233))) * 43758.5453);
  float flicker = 1.0 - fireFlicker.x * (0.5 + 0.5 * sin(time * fireFlicker.y * (0.7 + seed) + seed * 40.0));
  // Seen edge-on the fires crowd together: each dimmer by as much, so the glow per area of screen holds
  light = tone * through * edge * max(towardEye, 0.0) * mix(1.0, fireLook.w, day) * fireLook.x * flicker;
  if (edge > 0.0) light *= throughClouds(n, eye);
  gl_Position = projectionMatrix * viewMatrix * vec4(at, 1.0);
  gl_PointSize = edge > 0.0 ? fireLook.y * pixels * (1.0 + fireLook.z * position.z) : 0.0;
}`;

const FRAGMENT = /* glsl */ `
precision highp float;
varying vec3 light;
void main() {
  // A hot core and a soft halo
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(q, q);
  if (r2 > 1.0) discard;
  float glow = exp(-r2 * 9.0) + 0.25 * exp(-r2 * 2.5) * (1.0 - r2);
  gl_FragColor = vec4(light * glow, 1.0);
}`;

export class Fires {
  readonly scene = new Scene();
  meta: FiresMeta | null = null;
  bytes = 0;
  /** How much it's shown, 0–1, as it fades */
  shown = 0;
  /** Resolves once the data is in */
  readonly loaded: Promise<FiresMeta>;
  private resolveLoaded!: (meta: FiresMeta) => void;
  private readonly geometry = new BufferGeometry();
  private readonly material: ShaderMaterial;
  /** Each fire's power, MW */
  power = new Float32Array(0);

  /** clouds: the earth shader's cloud uniforms (cloudUniforms) */
  constructor(atmosphere: Atmosphere, clouds: Record<string, IUniform>) {
    this.material = new ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: {
        ...atmosphere.uniforms,
        ...clouds,
        radius: { value: 1.0005 },
        pixels: { value: 1 },
        time: { value: 0 },
        eye: { value: new Vector3() },
        sun: { value: new Vector3() },
        fireLook: { value: [1, 3, 1, 0.5] },
        fireFlicker: { value: [0.2, 3] },
      },
      blending: AdditiveBlending,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    const points = new Points(this.geometry, this.material);
    points.frustumCulled = false;
    this.scene.add(points);
    this.loaded = new Promise((resolve) => (this.resolveLoaded = resolve));
  }

  get visible() { return this.shown > 0 && !!this.meta; }

  async load(path: string) {
    const meta = (await (await fetch(`${path}meta.json`)).json()) as FiresMeta;
    const raw = await bytes(`${path}fires.bin`);
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const count = raw.byteLength / 6, places = new Float32Array(count * 3);
    this.power = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      places[i * 3] = view.getInt16(i * 6, true) / 180;
      places[i * 3 + 1] = view.getInt16(i * 6 + 2, true) / 180;
      this.power[i] = view.getUint16(i * 6 + 4, true) / 10;
    }
    this.geometry.setAttribute("position", new BufferAttribute(places, 3));
    this.geometry.setAttribute("tone", new BufferAttribute(new Float32Array(count * 3), 3));
    this.bytes = places.byteLength * 2;
    this.meta = meta;
    this.resolveLoaded(meta);
  }

  /** Each fire's place on the ramp (0–1, for its size) and its colour, linear light */
  setLook(place: (power: number) => number, colour: (t: number) => Color) {
    const at = this.geometry.getAttribute("position") as BufferAttribute;
    const tone = this.geometry.getAttribute("tone") as BufferAttribute;
    if (!at) return;
    for (let i = 0; i < this.power.length; i++) {
      const t = Math.min(1, Math.max(0, place(this.power[i])));
      at.setZ(i, t);
      const c = colour(t);
      tone.setXYZ(i, c.r, c.g, c.b);
    }
    at.needsUpdate = tone.needsUpdate = true;
  }

  /** Eases it on or off and sets the uniforms. Returns whether it wants frames. */
  update(seconds: number, dt: number, eye: Vector3, sun: Vector3, pixelRatio: number, calm: boolean) {
    const cfg = CONFIG.fires;
    const goal = cfg.visible && this.meta ? 1 : 0;
    const k = calm ? 1 : Math.min(1, dt / Math.max(0.01, CONFIG.layers.fade));
    this.shown = Math.abs(goal - this.shown) <= k ? goal : this.shown + Math.sign(goal - this.shown) * k;
    const fading = this.shown !== goal;
    const u = this.material.uniforms;
    const shown = this.shown * this.shown * (3 - 2 * this.shown);
    u.fireLook.value = [cfg.brightness * shown, cfg.size, cfg.sizeByPower, cfg.day];
    u.fireFlicker.value = [calm ? 0 : cfg.flicker, cfg.flickerSpeed];
    u.time.value = seconds;
    u.pixels.value = pixelRatio;
    u.eye.value.copy(eye);
    u.sun.value.copy(sun);
    return fading || (this.visible && cfg.flicker > 0 && !calm);
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}

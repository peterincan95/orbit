// The atmosphere's lookup tables, after Hillaire, "A Scalable and Production
// Ready Sky and Atmosphere Rendering Technique" (2020):
//
//   transmittance   sunlight left after crossing the air, by height and angle
//   scattering      light that has bounced more than once
//   sky             light the whole sky casts on the ground, by sun height
//
// They depend only on CONFIG.atmosphere, so they're drawn once and again when
// it changes. Each frame then needs only a few steps per pixel.
import {
  ClampToEdgeWrapping, Color, HalfFloatType, LinearFilter, Vector3, WebGLRenderTarget, type WebGLRenderer,
} from "three";
import { CONFIG } from "../config.js";
import { Pass } from "./pass";

const EARTH_KM = 6371;

// Shared by every shader that needs the air. Lengths are in Earth radii.
export const ATMOSPHERE_GLSL = /* glsl */ `
#define PI 3.14159265359
uniform vec3 rayleighScattering;   // per Earth radius at sea level
uniform float mieScattering;
uniform float mieAbsorption;
uniform vec3 ozoneAbsorption;
uniform vec4 airHeights;           // Rayleigh and Mie scale heights, ozone centre and half width
uniform float airTop;              // radius of the top of the atmosphere
uniform float mieFocus;

void airAt(float height, out vec3 rayleigh, out float mie, out vec3 extinction) {
  float h = max(height, 0.0);
  rayleigh = rayleighScattering * exp(-h / airHeights.x);
  float dust = exp(-h / airHeights.y);
  mie = mieScattering * dust;
  extinction = rayleigh + mie + mieAbsorption * dust
    + ozoneAbsorption * max(0.0, 1.0 - abs(h - airHeights.z) / airHeights.w);
}

// Bruneton's mapping: most of the table goes to the horizon
vec2 transmittanceUv(float r, float mu) {
  float H = sqrt(airTop * airTop - 1.0);
  float rho = sqrt(max(r * r - 1.0, 0.0));
  float d = max(-r * mu + sqrt(max(r * r * (mu * mu - 1.0) + airTop * airTop, 0.0)), 0.0);
  float dMin = airTop - r, dMax = rho + H;
  vec2 x = vec2((d - dMin) / max(dMax - dMin, 1e-6), rho / H);
  return (x * vec2(255.0, 63.0) + 0.5) / vec2(256.0, 64.0);
}

float rayleighPhase(float c) { return 3.0 / (16.0 * PI) * (1.0 + c * c); }
float miePhase(float c) {
  float g = mieFocus, g2 = g * g;
  return 3.0 / (8.0 * PI) * (1.0 - g2) * (1.0 + c * c) / ((2.0 + g2) * pow(max(1.0 + g2 - 2.0 * g * c, 1e-4), 1.5));
}`;

// Needs the transmittance table
export const SUNLIGHT_GLSL = /* glsl */ `
uniform sampler2D transmittanceTable;
uniform float twilight;

// Share of sunlight reaching a point, the Earth's own shadow included
vec3 sunlightAt(float r, float mu) {
  float horizon = -sqrt(max(1.0 - 1.0 / (r * r), 0.0));
  float clear = smoothstep(-twilight, twilight, mu - horizon);
  if (clear <= 0.0) return vec3(0.0);
  return clear * texture(transmittanceTable, transmittanceUv(r, max(mu, horizon))).rgb;
}`;

const SCATTERING_LOOKUP = /* glsl */ `
uniform sampler2D scatteringTable;
vec3 scatteredAt(float height, float mu) {
  vec2 x = vec2(mu * 0.5 + 0.5, clamp(height / (airTop - 1.0), 0.0, 1.0));
  return texture(scatteringTable, (x * 31.0 + 0.5) / 32.0).rgb;
}`;

// Inscattered light and transmittance along a ray. Steps crowd towards the
// lowest, densest part of the path: its end when it meets the ground, its
// middle when it passes by.
export const INTEGRATE_GLSL = /* glsl */ `
${SCATTERING_LOOKUP}
uniform float multipleScattering;

void integrateAir(vec3 ro, vec3 rd, float t0, float t1, bool ground, vec3 sun, int steps, float jitter,
                  out vec3 light, out vec3 through) {
  float c = dot(rd, sun);
  float phaseR = rayleighPhase(c), phaseM = miePhase(c);
  light = vec3(0.0);
  through = vec3(1.0);
  float from = t0, span = t1 - t0, middle = 0.5 * (t0 + t1);
  for (int i = 0; i < steps; i++) {
    float s = float(i + 1) / float(steps);
    float to;
    if (ground) {
      float q = 1.0 - s;
      to = t1 - span * q * q;
    } else {
      float q = 2.0 * s - 1.0;
      to = middle + 0.5 * span * q * abs(q);
    }
    float stepLength = to - from;
    vec3 p = ro + rd * (from + stepLength * jitter);
    from = to;
    float r = length(p), mu = dot(p, sun) / r;
    vec3 rayleigh, extinction;
    float mie;
    airAt(r - 1.0, rayleigh, mie, extinction);
    vec3 direct = sunlightAt(r, mu) * (rayleigh * phaseR + mie * phaseM);
    vec3 bounced = scatteredAt(r - 1.0, mu) * (rayleigh + mie) * multipleScattering;
    vec3 stepThrough = exp(-extinction * stepLength);
    light += through * (direct + bounced) * (1.0 - stepThrough) / max(extinction, vec3(1e-5));
    through *= stepThrough;
  }
}`;

const HEAD = /* glsl */ `
precision highp float;
precision highp sampler2D;
in vec2 uv;
out vec4 color;
${ATMOSPHERE_GLSL}`;

const SPHERE = /* glsl */ `
vec3 sphereDirection(int i, int n) {
  float z = 1.0 - (2.0 * float(i) + 1.0) / float(n);
  float a = float(i) * 2.39996323, s = sqrt(max(1.0 - z * z, 0.0));
  return vec3(s * cos(a), s * sin(a), z);
}
// Distance to the ground, or to the top of the air if the ray misses it
float pathLength(vec3 p, vec3 d, out bool ground) {
  float b = dot(p, d), r2 = dot(p, p);
  float disc = b * b - r2 + 1.0;
  ground = b < 0.0 && disc > 0.0;
  return ground ? -b - sqrt(disc) : -b + sqrt(max(b * b - r2 + airTop * airTop, 0.0));
}`;

const TRANSMITTANCE = /* glsl */ `${HEAD}
void main() {
  vec2 x = (gl_FragCoord.xy - 0.5) / vec2(255.0, 63.0);
  float H = sqrt(airTop * airTop - 1.0), rho = H * x.y;
  float r = sqrt(rho * rho + 1.0);
  float dMin = airTop - r, d = dMin + x.x * (rho + H - dMin);
  float mu = d <= 0.0 ? 1.0 : clamp((H * H - rho * rho - d * d) / (2.0 * r * d), -1.0, 1.0);
  vec3 depth = vec3(0.0);
  const int N = 48;
  for (int i = 0; i < N; i++) {
    float t = (float(i) + 0.5) / float(N) * d;
    vec3 rayleigh, extinction;
    float mie;
    airAt(sqrt(t * t + 2.0 * r * mu * t + r * r) - 1.0, rayleigh, mie, extinction);
    depth += extinction * d / float(N);
  }
  color = vec4(exp(-depth), 1.0);
}`;

const SCATTERING = /* glsl */ `${HEAD}
${SUNLIGHT_GLSL}
${SPHERE}
void main() {
  vec2 x = (gl_FragCoord.xy - 0.5) / 31.0;
  float mu = x.x * 2.0 - 1.0;
  vec3 p = vec3(0.0, 0.0, 1.0 + max(x.y * (airTop - 1.0), 1e-5));
  // Clamped: on Apple GPUs the division can land a hair past 1, and sqrt of a negative is NaN,
  // which the table's linear filtering spreads over everywhere the sun is near overhead
  mu = clamp(mu, -1.0, 1.0);
  vec3 sun = vec3(sqrt(max(1.0 - mu * mu, 0.0)), 0.0, mu);
  vec3 second = vec3(0.0), share = vec3(0.0);
  const int DIRECTIONS = 64;
  const int STEPS = 20;
  for (int i = 0; i < DIRECTIONS; i++) {
    vec3 d = sphereDirection(i, DIRECTIONS);
    bool ground;
    float span = pathLength(p, d, ground), dt = span / float(STEPS);
    vec3 through = vec3(1.0);
    for (int j = 0; j < STEPS; j++) {
      vec3 q = p + d * (float(j) + 0.5) * dt;
      float r = length(q);
      vec3 rayleigh, extinction;
      float mie;
      airAt(r - 1.0, rayleigh, mie, extinction);
      vec3 stepThrough = exp(-extinction * dt);
      vec3 gathered = through * (rayleigh + mie) * (1.0 - stepThrough) / max(extinction, vec3(1e-5));
      second += gathered * sunlightAt(r, dot(q, sun) / r) / (4.0 * PI);
      share += gathered;
      through *= stepThrough;
    }
    if (ground) {
      vec3 q = p + d * span;
      float m = dot(q, sun);
      second += through * sunlightAt(1.0, m) * max(m, 0.0) * 0.3 / PI;
    }
  }
  second /= float(DIRECTIONS);
  share /= float(DIRECTIONS);
  color = vec4(second / (1.0 - min(share, vec3(0.95))), 1.0);
}`;

const SKY = /* glsl */ `${HEAD}
${SUNLIGHT_GLSL}
${INTEGRATE_GLSL}
${SPHERE}
void main() {
  float mu = (gl_FragCoord.x - 0.5) / 63.0 * 2.0 - 1.0;
  vec3 p = vec3(0.0, 0.0, 1.00001);
  // Clamped: on Apple GPUs the division can land a hair past 1, and sqrt of a negative is NaN,
  // which the table's linear filtering spreads over everywhere the sun is near overhead
  mu = clamp(mu, -1.0, 1.0);
  vec3 sun = vec3(sqrt(max(1.0 - mu * mu, 0.0)), 0.0, mu);
  vec3 total = vec3(0.0);
  const int N = 128;
  for (int i = 0; i < N / 2; i++) {   // the upper half of the sphere
    vec3 d = sphereDirection(i, N);
    bool ground;
    float span = pathLength(p, d, ground);
    vec3 light, through;
    integrateAir(p, d, 0.0, span, false, sun, 16, 0.5, light, through);
    total += light * d.z;
  }
  color = vec4(total * 4.0 * PI / float(N), 1.0);
}`;

const table = (width: number, height: number) => {
  const target = new WebGLRenderTarget(width, height, {
    type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false,
    wrapS: ClampToEdgeWrapping, wrapT: ClampToEdgeWrapping,
  });
  target.texture.generateMipmaps = false;
  return target;
};

export class Atmosphere {
  private transmittance = table(256, 64);
  private scattering = table(32, 32);
  private sky = table(64, 1);
  /** Shared with the earth's shader. */
  readonly uniforms = {
    rayleighScattering: { value: new Vector3() },
    mieScattering: { value: 0 },
    mieAbsorption: { value: 0 },
    ozoneAbsorption: { value: new Vector3() },
    airHeights: { value: [1, 1, 1, 1] },
    airTop: { value: 1.02 },
    mieFocus: { value: 0.8 },
    multipleScattering: { value: 1 },
    twilight: { value: 0.01 },
    transmittanceTable: { value: this.transmittance.texture },
    scatteringTable: { value: this.scattering.texture },
    skyTable: { value: this.sky.texture },
  };
  private passes: [Pass, WebGLRenderTarget][];
  private drawn = "";

  constructor() {
    const { transmittanceTable: t, scatteringTable: s, skyTable: k, ...air } = this.uniforms;
    void k;
    this.passes = [
      [new Pass(TRANSMITTANCE, air), this.transmittance],
      [new Pass(SCATTERING, { ...air, transmittanceTable: t }), this.scattering],
      [new Pass(SKY, { ...air, transmittanceTable: t, scatteringTable: s }), this.sky],
    ];
  }

  /** Reads the config, and redraws the tables if the air changed. */
  update(renderer: WebGLRenderer) {
    const a = CONFIG.atmosphere, u = this.uniforms;
    const key = JSON.stringify([a, CONFIG.sun.twilightSoftness]);
    if (key === this.drawn) return;
    this.drawn = key;
    // A thicker atmosphere keeps the same amount of air, spread higher
    const scale = Math.max(0.1, a.thickness);
    const amount = (perKm: number) => (perKm * EARTH_KM * a.density) / scale;
    const tint = new Color(a.rayleighColor);
    const blue = Math.max(tint.b, 0.01);
    u.rayleighScattering.value.set(tint.r / blue, tint.g / blue, 1).multiplyScalar(amount(0.0331));
    u.mieScattering.value = amount(0.003996) * a.haze;
    u.mieAbsorption.value = amount(0.00044) * a.haze;
    u.ozoneAbsorption.value.set(0.00065, 0.001881, 0.000085).multiplyScalar(EARTH_KM * a.density * a.ozone / scale);
    u.airHeights.value = [8, 1.2, 25, 15].map((km) => (km * scale) / EARTH_KM);
    u.airTop.value = 1 + (100 * scale) / EARTH_KM;
    u.mieFocus.value = a.hazeFocus;
    u.multipleScattering.value = a.multipleScattering;
    u.twilight.value = Math.max(0.001, CONFIG.sun.twilightSoftness);
    for (const [pass, target] of this.passes) pass.render(renderer, target);
    renderer.setRenderTarget(null);
  }

  dispose() {
    for (const [pass, target] of this.passes) {
      pass.dispose();
      target.dispose();
    }
  }
}

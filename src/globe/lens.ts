// The camera's lens and film: motion blur, bloom, then one last pass for
// chromatic aberration, vignette, exposure, tone mapping, colour and grain.
//
// A film look (CONFIG.film.look) replaces every lens setting with its own set;
// "none" uses CONFIG.lens. Read the settings through activeLens().
import {
  AdditiveBlending, Color, HalfFloatType, LinearFilter, Matrix4, Vector2, Vector3, WebGLRenderTarget,
  type PerspectiveCamera, type Texture, type WebGLRenderer,
} from "three";
import { CONFIG } from "../config.js";
import { DEG } from "./geo";
import { Pass } from "./pass";

const BLOOM_LEVELS = 6;

export type LensSettings = typeof CONFIG.lens;
type Film = Partial<LensSettings> & { name?: string };
export const FILMS = ["kodak", "sixteen", "polaroid", "technicolor", "vhs", "nasaTv"] as const;

/** The lens settings in use: the chosen film's, or CONFIG.lens for none. */
export function activeLens(): LensSettings {
  const look = CONFIG.film.look as string;
  const film = (FILMS as readonly string[]).includes(look)
    ? (CONFIG.film as unknown as Record<string, Film>)[look] : null;
  if (!film) return CONFIG.lens;
  // A film missing a setting (an older config) falls back to the lens's
  const { name: _name, ...settings } = film;
  return { ...CONFIG.lens, ...settings };
}

/** Settings part way from one set to another: numbers and colours blend. */
function mixSettings(from: LensSettings, to: LensSettings, t: number): LensSettings {
  const out = { ...to } as Record<string, unknown>;
  const a = from as Record<string, unknown>, b = to as Record<string, unknown>;
  for (const key of Object.keys(b)) {
    const x = a[key], y = b[key];
    if (typeof x === "number" && typeof y === "number") out[key] = x + (y - x) * t;
    else if (typeof x === "string" && typeof y === "string" && x.startsWith("#") && y.startsWith("#")) {
      out[key] = `#${new Color(x).lerp(new Color(y), t).getHexString()}`;
    }
  }
  return out as LensSettings;
}

/** Smooth noise, -1 to 1, for gate weave and flicker. */
const wobble = (t: number, seed: number) =>
  (Math.sin(t * 1.3 + seed) + Math.sin(t * 2.9 + seed * 2.1) * 0.6 + Math.sin(t * 7.1 + seed * 3.7) * 0.3) / 1.9;

const HEAD = /* glsl */ `
precision highp float;
precision highp sampler2D;
in vec2 uv;
out vec4 color;
uniform sampler2D source;`;

// Each pixel is blurred along the path its point on the globe (or its star)
// took while the shutter was open. The path is worked out from the camera's
// movement, so no velocity buffer is needed.
const MOTION = /* glsl */ `${HEAD}
uniform vec3 eye, eyeRight, eyeUp, eyeForward;
uniform vec2 eyeShift;
uniform mat4 earlier;        // view-projection when the shutter opened
uniform float longest, aspect;
void main() {
  vec2 screen = uv * 2.0 - 1.0 - eyeShift;
  vec3 rd = normalize(eyeForward + screen.x * eyeRight + screen.y * eyeUp);
  float along = -dot(eye, rd);
  vec3 nearest = eye + rd * along;
  float off2 = dot(nearest, nearest);
  vec4 was = earlier * vec4(eye + rd * (along - sqrt(max(1.0 - off2, 0.0))), 1.0);
  vec2 path = uv - (was.xy / was.w * 0.5 + 0.5);
  if (off2 > 1.0) {
    // Away from the globe the sky moves instead. The edge itself stays sharp.
    vec4 sky = earlier * vec4(rd, 0.0);
    vec2 skyPath = uv - (sky.xy / sky.w * 0.5 + 0.5);
    path = skyPath * smoothstep(1.06, 1.35, sqrt(off2));
  }
  float size = length(path * vec2(aspect, 1.0));
  path *= min(1.0, longest / max(size, 1e-6));
  if (size < 0.0004) { color = texture(source, uv); return; }
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  vec3 sum = vec3(0.0);
  for (int i = 0; i < BLUR_STEPS; i++) {
    float t = (float(i) + jitter) / float(BLUR_STEPS) - 0.5;
    sum += texture(source, uv + path * t).rgb;
  }
  color = vec4(sum / float(BLUR_STEPS), 1.0);
}`;

// 13-tap downsample (Jimenez 2014). The first also keeps only bright light and
// weighs down lone bright pixels, so city lights don't flicker as they move.
const DOWN = /* glsl */ `${HEAD}
uniform vec2 texel;
uniform float threshold;
vec3 tap(float x, float y) { return texture(source, uv + vec2(x, y) * texel).rgb; }
vec3 weigh(vec3 c, inout float total, float w) {
  #ifdef FIRST
  float peak = max(c.r, max(c.g, c.b));
  float knee = threshold * 0.5 + 1e-4;
  float soft = clamp(peak - threshold + knee, 0.0, 2.0 * knee);
  c *= max(soft * soft / (4.0 * knee), peak - threshold) / max(peak, 1e-4);
  w /= 1.0 + peak * 0.25;
  #endif
  total += w;
  return c * w;
}
void main() {
  vec3 a = tap(-2.0, 2.0), b = tap(0.0, 2.0), c = tap(2.0, 2.0);
  vec3 d = tap(-2.0, 0.0), e = tap(0.0, 0.0), f = tap(2.0, 0.0);
  vec3 g = tap(-2.0, -2.0), h = tap(0.0, -2.0), i = tap(2.0, -2.0);
  vec3 j = tap(-1.0, 1.0), k = tap(1.0, 1.0), l = tap(-1.0, -1.0), m = tap(1.0, -1.0);
  float total = 0.0;
  vec3 sum = weigh((j + k + l + m) * 0.25, total, 0.5);
  sum += weigh((a + b + d + e) * 0.25, total, 0.125);
  sum += weigh((b + c + e + f) * 0.25, total, 0.125);
  sum += weigh((d + e + g + h) * 0.25, total, 0.125);
  sum += weigh((e + f + h + i) * 0.25, total, 0.125);
  color = vec4(min(sum / total, vec3(60.0)), 1.0);
}`;

const UP = /* glsl */ `${HEAD}
uniform vec2 texel;
uniform float spread;
vec3 tap(float x, float y) { return texture(source, uv + vec2(x, y) * texel).rgb; }
void main() {
  vec3 sum = tap(0.0, 0.0) * 4.0
    + (tap(-1.0, 0.0) + tap(1.0, 0.0) + tap(0.0, -1.0) + tap(0.0, 1.0)) * 2.0
    + tap(-1.0, -1.0) + tap(1.0, -1.0) + tap(-1.0, 1.0) + tap(1.0, 1.0);
  color = vec4(sum / 16.0 * spread, 1.0);
}`;

const FINISH = /* glsl */ `${HEAD}
uniform sampler2D bloomMap;
uniform float aspect, time;
uniform vec4 look;           // exposure, contrast, saturation, bloom
uniform vec4 edges;          // aberration, vignette, vignette softness, grain
uniform vec3 shadowTint;
uniform vec3 whiteTint;      // colour of white
uniform vec3 bloomTint;      // colour of the glow: reddish for film halation
uniform vec4 film;           // grain size (px), grain colour, softness (px), flicker
uniform vec2 weave;          // the frame's wander in the gate, share of the screen
uniform vec4 video;          // scan lines, scan line count, tracking, dust
uniform vec4 smears;         // colour bleed (px), smear (px), monochrome, film frame number
uniform vec3 monoFilter;     // colour of the filter in front of black-and-white film
uniform int dispersionSteps;

// Dispersion: like a lens bending each wavelength by a slightly different
// amount. Rather than three separate images (red, green, blue), the picture is
// taken many times along a line pointing out from the middle, each tap tinted
// by its place in a rainbow (red outermost, blue innermost). Each channel's
// tints add up to one, so white stays white and only edges get fringes.
vec3 spectrum(float t) {     // t: 0 red … 1 blue
  vec3 d = (t - vec3(0.12, 0.5, 0.88)) / vec3(0.26, 0.22, 0.26);
  return exp(-d * d);
}

vec3 filmic(vec3 x) {        // ACES, Stephen Hill's fit
  x = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777) * x;
  x = (x * (x + 0.0245786) - 0.000090537) / (x * (0.983729 * x + 0.4329510) + 0.238081);
  return clamp(mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602) * x, 0.0, 1.0);
}
float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float noise(vec2 p) {         // value noise, 0–1: at size 1 it's plain per-pixel noise
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float grainAt(vec2 p) {       // -1 to 1, triangular like real grain
  return noise(p) + noise(p + 71.3) - 1.0;
}
float luma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}
// The average of taps trailing to the left: tape and TV tubes smear sideways
vec3 trail(vec2 p, float pixels, float texelX) {
  vec3 sum = vec3(0.0);
  float weight = 0.0;
  for (int i = 0; i < 6; i++) {
    float t = float(i) / 5.0, w = exp(-3.0 * t);
    sum += texture(source, p - vec2(t * pixels * texelX, 0.0)).rgb * w;
    weight += w;
  }
  return sum / weight;
}
// Dust and specks on the film: a few per frame, dark or bright, scattered in cells
float dustAt(vec2 px, float frame, float amount) {
  float cell = 64.0, speck = 0.0;
  vec2 id = floor(px / cell);
  for (int k = 0; k < 2; k++) {
    vec2 seed = id + vec2(frame * 17.0 + float(k) * 5.3, frame * 3.1);
    if (hash(seed) > amount * 0.25) continue;
    vec2 at = (id + vec2(hash(seed + 1.7), hash(seed + 9.2))) * cell;
    float size = mix(0.7, 3.5, hash(seed + 4.4) * hash(seed + 2.9));
    // Stretched a little, so some read as fibres
    vec2 d = px - at, axis = normalize(vec2(hash(seed + 6.1) - 0.5, hash(seed + 7.3) - 0.5) + 1e-4);
    float along = dot(d, axis), across = dot(d, vec2(-axis.y, axis.x));
    float stretch = mix(1.0, 5.0, step(0.8, hash(seed + 3.3)));
    float mark = 1.0 - smoothstep(size * 0.6, size, length(vec2(along / stretch, across)));
    speck += mark * (hash(seed + 8.8) > 0.3 ? -1.0 : 1.0);   // mostly dark, some bright
  }
  return clamp(speck, -1.0, 1.0);
}
void main() {
  vec2 uv = uv + weave;
  vec2 texel = 1.0 / vec2(textureSize(source, 0));
  float frame = smears.w;
  // Tracking: each line of tape jitters sideways, more in a band that rolls down
  float line = floor(uv.y * video.y);
  float band = fract(1.0 - time / 997.0 * 3.0);   // a sweep every 5.5 seconds
  float inBand = video.z > 0.0 ? smoothstep(0.04, 0.0, abs(uv.y - band)) : 0.0;
  if (video.z > 0.0) uv.x += ((hash(vec2(line, frame)) - 0.5) * 0.0025 + inBand * 0.012 * (hash(vec2(line, frame + 3.0)) - 0.3)) * video.z;
  vec2 off = uv - 0.5;
  vec2 corner = off * vec2(aspect, 1.0) / length(vec2(aspect, 1.0)) * 2.0;   // length 1 at the corners
  float r2 = dot(corner, corner);
  vec3 light;
  if (edges.x > 0.0 || film.z > 0.0) {
    vec2 shift = off * edges.x * r2 * 2.0;
    // Each pixel starts its taps a little further along, which turns steps
    // into a smooth smear (the leftover speckle hides in the grain)
    float n = float(dispersionSteps), jitter = hash(gl_FragCoord.xy + fract(time) * 97.0);
    vec3 sum = vec3(0.0), weight = vec3(0.0);
    for (int i = 0; i < 32; i++) {
      if (i >= dispersionSteps) break;
      float t = (float(i) + jitter) / n;
      vec3 w = spectrum(t);
      // Softness: the taps also spread over a small disc (a sunflower pattern)
      float a = (float(i) + jitter) * 2.39996;
      vec2 soft = vec2(cos(a), sin(a)) * sqrt(t) * film.z * texel;
      sum += texture(source, uv + shift * (1.0 - 2.0 * t) + soft).rgb * w;
      weight += w;
    }
    light = sum / weight;
  } else light = texture(source, uv).rgb;
  // Smear: the whole picture trails sideways, as on an old camera tube
  if (smears.y > 0.0) light = mix(light, trail(uv, smears.y, texel.x), 0.6);
  // Colour bleed: the colour trails, the brightness stays sharp (as on tape)
  if (smears.x > 0.0) {
    vec3 c = trail(uv, smears.x, texel.x);
    light = c * (luma(light) / max(luma(c), 1e-4));
  }
  light += texture(bloomMap, uv).rgb * look.w * bloomTint;
  light *= film.w;
  light *= 1.0 - edges.y * smoothstep(1.0 - edges.z, 1.15, sqrt(r2));
  light = filmic(light * look.x);
  light = max(mix(vec3(luma(light)), light, look.z), 0.0);
  // Black and white: brightness as seen through a coloured filter
  if (smears.z > 0.0) {
    vec3 w = vec3(0.2126, 0.7152, 0.0722) * monoFilter;
    light = mix(light, vec3(dot(light, w) / max(w.r + w.g + w.b, 1e-4)), smears.z);
  }
  vec3 srgb = mix(12.92 * light, 1.055 * pow(max(light, vec3(1e-5)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, light));
  srgb += (look.y - 1.0) * 2.0 * srgb * (1.0 - srgb) * (2.0 * srgb - 1.0);   // S-curve: black and white stay put
  srgb = shadowTint + srgb * (whiteTint - shadowTint);
  // Scan lines, a set number down the screen whatever its size
  if (video.x > 0.0) srgb *= 1.0 - video.x * (0.5 + 0.5 * cos(6.28318 * uv.y * video.y));
  // The tracking band's snow
  if (inBand > 0.0) srgb = mix(srgb, vec3(hash(gl_FragCoord.xy * 0.37 + frame)), inBand * video.z * 0.5 * step(0.55, hash(vec2(line, frame + 7.0))));
  if (video.w > 0.0) {
    float d = dustAt(gl_FragCoord.xy, frame, video.w);
    srgb = d < 0.0 ? srgb * (1.0 + d * 0.85) : mix(srgb, vec3(1.0), d * 0.8);
  }
  // Grain: clumps grain-size pixels across, and partly in colour, like dye clouds
  vec2 at = gl_FragCoord.xy / max(film.x, 1.0) + floor(time) * vec2(37.1, 11.3);
  float mono = grainAt(at);
  vec3 g = mix(vec3(mono), vec3(mono, grainAt(at + 19.7), grainAt(at + 43.1)), film.y);
  float dither = hash(gl_FragCoord.xy + time) + hash(gl_FragCoord.xy + time + 61.7) - 1.0;
  srgb += g * edges.w * (1.0 - 0.6 * dot(srgb, vec3(1.0 / 3.0))) + dither / 255.0;
  color = vec4(srgb, 1.0);
}`;

const hdr = (depth = false, samples = 0) => {
  const target = new WebGLRenderTarget(1, 1, {
    type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: depth, samples,
  });
  target.texture.generateMipmaps = false;
  return target;
};

export class Lens {
  /** What the scene is drawn into. */
  scene = hdr(true);
  private blurred = hdr();
  private levels = Array.from({ length: BLOOM_LEVELS }, () => hdr());
  private motion = new Pass(MOTION, {
    source: { value: null }, eye: { value: new Vector3() }, eyeRight: { value: new Vector3() }, eyeUp: { value: new Vector3() },
    eyeForward: { value: new Vector3() }, eyeShift: { value: new Vector2() }, earlier: { value: new Matrix4() }, longest: { value: 0 }, aspect: { value: 1 },
  });
  private first = new Pass(DOWN, { source: { value: null }, texel: { value: new Vector2() }, threshold: { value: 1 } }, { defines: { FIRST: "" } });
  private down = new Pass(DOWN, { source: { value: null }, texel: { value: new Vector2() }, threshold: { value: 0 } });
  private up = new Pass(UP, { source: { value: null }, texel: { value: new Vector2() }, spread: { value: 1 } }, { blending: AdditiveBlending, transparent: true });
  private finish = new Pass(FINISH, {
    source: { value: null }, bloomMap: { value: null }, aspect: { value: 1 }, time: { value: 0 },
    look: { value: [1, 1, 1, 0] }, edges: { value: [0, 0, 1, 0] }, shadowTint: { value: new Vector3() },
    dispersionSteps: { value: 8 }, whiteTint: { value: new Vector3(1, 1, 1) }, bloomTint: { value: new Vector3(1, 1, 1) },
    film: { value: [1, 0, 0, 1] }, weave: { value: new Vector2() },
    video: { value: [0, 480, 0, 0] }, smears: { value: [0, 0, 0, 0] }, monoFilter: { value: new Vector3(1, 1, 1) },
  });
  private settings: LensSettings = CONFIG.lens;
  /** The film as it was drawn last frame, for the page to match: settings (part way through a
   * blend if one is running), the frame's wander in the gate (share of the screen, as in uv),
   * its brightness and its film frame number */
  readonly film = { settings: CONFIG.lens as LensSettings, weaveX: 0, weaveY: 0, flicker: 1, frame: 0 };
  /** A change of film look blends over CONFIG.film.transition seconds */
  private blend: { from: LensSettings; to: LensSettings; start: number } | null = null;
  private look = CONFIG.film.look;
  private blurSteps = 0;
  private width = 0;
  private height = 0;

  resize(width: number, height: number) {
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    this.scene.setSize(width, height);
    this.blurred.setSize(width, height);
    this.levels.forEach((level, i) => level.setSize(Math.max(1, width >> (i + 1)), Math.max(1, height >> (i + 1))));
    this.motion.uniforms.aspect.value = this.finish.uniforms.aspect.value = width / height;
  }

  /** Smooth edges for data layers; the globe's own edge doesn't need it. */
  setSamples(samples: number) {
    if (this.scene.samples === samples) return;
    this.scene.dispose();
    this.scene = hdr(true, samples);
    this.scene.setSize(this.width, this.height);
  }

  refresh() {
    const target = activeLens();
    if (CONFIG.film.look !== this.look && CONFIG.film.transition > 0) {
      // From wherever it is now, even part way through another blend
      this.blend = { from: this.settings, to: target, start: -1 };
    } else if (this.blend) this.blend.to = target;
    else this.apply(target);
    this.look = CONFIG.film.look;
    const steps = Math.round(CONFIG.performance.motionBlurSteps);
    if (steps !== this.blurSteps) {
      this.blurSteps = steps;
      this.motion.material.defines = { BLUR_STEPS: steps };
      this.motion.material.needsUpdate = true;
    }
  }

  /** Sets the uniforms from a set of lens settings. */
  private apply(lens: LensSettings) {
    this.settings = lens;
    this.first.uniforms.threshold.value = lens.bloomThreshold;
    this.up.uniforms.spread.value = lens.bloomSpread;
    this.finish.uniforms.look.value = [lens.exposure, lens.contrast, lens.saturation, lens.bloom];
    this.finish.uniforms.edges.value = [lens.chromaticAberration, lens.vignette, lens.vignetteSoftness, lens.grain];
    this.finish.uniforms.dispersionSteps.value = Math.round(Math.min(32, Math.max(3, lens.dispersionSteps)));
    const srgb = (hex: string, into: Vector3) => {
      const c = new Color(hex).convertLinearToSRGB();
      into.set(c.r, c.g, c.b);
    };
    srgb(lens.shadowTint, this.finish.uniforms.shadowTint.value);
    srgb(lens.whiteTint, this.finish.uniforms.whiteTint.value);
    const filter = new Color(lens.monoFilter);
    this.finish.uniforms.monoFilter.value.set(filter.r, filter.g, filter.b);
    const glow = new Color(lens.bloomTint);
    this.finish.uniforms.bloomTint.value.set(glow.r, glow.g, glow.b);
    this.motion.uniforms.longest.value = lens.motionBlurMax;
  }

  /** @param earlier the camera when the shutter opened, or null for no motion blur */
  render(renderer: WebGLRenderer, camera: PerspectiveCamera, earlier: PerspectiveCamera | null, time: number) {
    if (this.blend) {
      const b = this.blend;
      if (b.start < 0) b.start = time;
      const t = Math.min(1, (time - b.start) / Math.max(0.01, CONFIG.film.transition));
      this.apply(t >= 1 ? b.to : mixSettings(b.from, b.to, t * t * (3 - 2 * t)));
      if (t >= 1) this.blend = null;
    }
    let image: Texture = this.scene.texture;
    if (earlier) {
      const u = this.motion.uniforms, t = Math.tan((camera.fov * DEG) / 2);
      u.source.value = image;
      u.eye.value.copy(camera.position);
      u.eyeRight.value.setFromMatrixColumn(camera.matrixWorld, 0).multiplyScalar(t * camera.aspect);
      u.eyeUp.value.setFromMatrixColumn(camera.matrixWorld, 1).multiplyScalar(t);
      u.eyeForward.value.setFromMatrixColumn(camera.matrixWorld, 2).negate();
      u.eyeShift.value.set(-camera.projectionMatrix.elements[8], -camera.projectionMatrix.elements[9]);
      u.earlier.value.multiplyMatrices(earlier.projectionMatrix, earlier.matrixWorldInverse);
      this.motion.render(renderer, this.blurred);
      image = this.blurred.texture;
    }
    const lens = this.settings;
    if (lens.bloom > 0) {
      const texel = (pass: Pass, target: WebGLRenderTarget | null) =>
        pass.uniforms.texel.value.set(1 / (target?.width ?? this.width), 1 / (target?.height ?? this.height));
      this.levels.forEach((level, i) => {
        const pass = i ? this.down : this.first;
        const from = i ? this.levels[i - 1] : null;
        pass.uniforms.source.value = from ? from.texture : image;
        texel(pass, from);
        pass.render(renderer, level);
      });
      for (let i = BLOOM_LEVELS - 1; i > 0; i--) {
        this.up.uniforms.source.value = this.levels[i].texture;
        texel(this.up, this.levels[i]);
        this.up.render(renderer, this.levels[i - 1]);
      }
    }
    const u = this.finish.uniforms;
    u.source.value = image;
    u.bloomMap.value = this.levels[0].texture;
    u.time.value = (time * 60) % 997;
    // Gate weave drifts; flicker changes once a frame of film (24 a second)
    const frame = Math.floor(time * 24);
    u.weave.value.set(wobble(time, 1) * lens.weave, wobble(time, 5) * lens.weave);
    const flutter = Math.sin(frame * 12.9898) * 43758.5453;
    const flicker = 1 + lens.flicker * (2 * (flutter - Math.floor(flutter)) - 1);
    u.film.value = [lens.grainSize, lens.grainColour, lens.softness, flicker];
    Object.assign(this.film, { settings: lens, weaveX: u.weave.value.x, weaveY: u.weave.value.y, flicker, frame });
    u.video.value = [lens.scanLines, Math.max(10, lens.scanLineCount), lens.tracking, lens.dust];
    u.smears.value = [lens.colourBleed, lens.smear, lens.monochrome, frame % 1000];
    this.finish.render(renderer, null);
  }

  /** Whether the film moves on its own (weave or flicker), so frames must keep coming. */
  get moving() {
    const s = this.settings;
    return !!this.blend || s.weave > 0 || s.flicker > 0 || s.tracking > 0 || s.dust > 0;
  }

  dispose() {
    for (const target of [this.scene, this.blurred, ...this.levels]) target.dispose();
    for (const pass of [this.motion, this.first, this.down, this.up, this.finish]) pass.dispose();
  }
}

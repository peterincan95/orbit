// The camera's lens and film: motion blur, bloom, then one last pass for
// chromatic aberration, vignette, exposure, tone mapping, colour and grain.
import {
  AdditiveBlending, Color, HalfFloatType, LinearFilter, Matrix4, Vector2, Vector3, WebGLRenderTarget,
  type PerspectiveCamera, type Texture, type WebGLRenderer,
} from "three";
import { CONFIG } from "../config.js";
import { DEG } from "./geo";
import { Pass } from "./pass";

const BLOOM_LEVELS = 6;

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
void main() {
  vec2 off = uv - 0.5;
  vec2 corner = off * vec2(aspect, 1.0) / length(vec2(aspect, 1.0)) * 2.0;   // length 1 at the corners
  float r2 = dot(corner, corner);
  vec3 light;
  if (edges.x > 0.0) {
    vec2 shift = off * edges.x * r2 * 2.0;
    // Each pixel starts its taps a little further along, which turns steps
    // into a smooth smear (the leftover speckle hides in the grain)
    float n = float(dispersionSteps), jitter = hash(gl_FragCoord.xy + fract(time) * 97.0);
    vec3 sum = vec3(0.0), weight = vec3(0.0);
    for (int i = 0; i < 32; i++) {
      if (i >= dispersionSteps) break;
      float t = (float(i) + jitter) / n;
      vec3 w = spectrum(t);
      sum += texture(source, uv + shift * (1.0 - 2.0 * t)).rgb * w;
      weight += w;
    }
    light = sum / weight;
  } else light = texture(source, uv).rgb;
  light += texture(bloomMap, uv).rgb * look.w;
  light *= 1.0 - edges.y * smoothstep(1.0 - edges.z, 1.15, sqrt(r2));
  light = filmic(light * look.x);
  light = max(mix(vec3(dot(light, vec3(0.2126, 0.7152, 0.0722))), light, look.z), 0.0);
  vec3 srgb = mix(12.92 * light, 1.055 * pow(max(light, vec3(1e-5)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, light));
  srgb += (look.y - 1.0) * 2.0 * srgb * (1.0 - srgb) * (2.0 * srgb - 1.0);   // S-curve: black and white stay put
  srgb = shadowTint + srgb * (1.0 - shadowTint);
  float g = hash(gl_FragCoord.xy + time) + hash(gl_FragCoord.xy + time + 61.7) - 1.0;
  srgb += g * (edges.w * (1.0 - 0.6 * dot(srgb, vec3(1.0 / 3.0))) + 1.0 / 255.0);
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
    dispersionSteps: { value: 8 },
  });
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
    const { lens, performance } = CONFIG;
    this.first.uniforms.threshold.value = lens.bloomThreshold;
    this.up.uniforms.spread.value = lens.bloomSpread;
    this.finish.uniforms.look.value = [lens.exposure, lens.contrast, lens.saturation, lens.bloom];
    this.finish.uniforms.edges.value = [lens.chromaticAberration, lens.vignette, lens.vignetteSoftness, lens.grain];
    this.finish.uniforms.dispersionSteps.value = Math.round(Math.min(32, Math.max(3, lens.dispersionSteps)));
    const black = new Color(lens.shadowTint).convertLinearToSRGB();
    this.finish.uniforms.shadowTint.value.set(black.r, black.g, black.b);
    this.motion.uniforms.longest.value = lens.motionBlurMax;
    const steps = Math.round(performance.motionBlurSteps);
    if (steps !== this.blurSteps) {
      this.blurSteps = steps;
      this.motion.material.defines = { BLUR_STEPS: steps };
      this.motion.material.needsUpdate = true;
    }
  }

  /** @param earlier the camera when the shutter opened, or null for no motion blur */
  render(renderer: WebGLRenderer, camera: PerspectiveCamera, earlier: PerspectiveCamera | null, time: number) {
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
    if (CONFIG.lens.bloom > 0) {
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
    this.finish.render(renderer, null);
  }

  dispose() {
    for (const target of [this.scene, this.blurred, ...this.levels]) target.dispose();
    for (const pass of [this.motion, this.first, this.down, this.up, this.finish]) pass.dispose();
  }
}

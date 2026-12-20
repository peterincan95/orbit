// How much the clouds hide something on the ground, for layers drawn after
// the globe (the fires' points, the currents' lines): the same rule as the
// city lights in the earth shader. The clouds are read where the line of sight
// crosses their layer; thin cloud dims by night.cloudBlock, and deep cloud
// (cold, tall tops) hides altogether. It reads the earth shader's own uniforms
// (pass them in with cloudUniforms), so it always matches the clouds drawn.
import type { IUniform } from "three";

/** The earth shader's uniforms this needs, picked from its pass */
export function cloudUniforms(earth: Record<string, IUniform>) {
  const names = ["cloudFrames", "cloudFrame", "cloudSat", "cloudCover", "cloudSat2", "cloudLook", "cloudShape", "lightsLook", "skyMap"];
  return Object.fromEntries(names.map((name) => [name, earth[name]]));
}

export const CLOUD_COVER_GLSL = /* glsl */ `
precision highp sampler2DArray;
uniform sampler2DArray cloudFrames;
uniform vec4 cloudFrame;   // layer, next layer, blend, on
uniform vec4 cloudSat;     // clear at (K), solid at (K), detail (K), detail scale
uniform vec2 cloudCover;   // |sin latitude| where the data fades out: start, end
uniform vec2 cloudSat2;    // moonlight, how much the clouds are shown
uniform vec4 cloudLook;    // opacity, coverage, softness, brightness
uniform vec4 cloudShape;   // height, shadow, relief, drift (turns)
uniform vec4 lightsLook;   // brightness, core, glow, blocked by cloud
uniform sampler2D skyMap;  // a: the still cloud map, near the poles

vec2 coverUv(vec3 n) {
  return vec2(atan(n.x, n.z) / 6.2831853 + 0.5, 0.5 - asin(clamp(n.y, -1.0, 1.0)) / 3.1415927);
}

// How much shows through the clouds, 0–1, of something at 'at' (on the unit sphere) seen from 'eye'
float throughClouds(vec3 at, vec3 eye) {
  if (cloudSat2.y <= 0.0 || cloudLook.x <= 0.0) return 1.0;
  // Where the line of sight crosses the cloud layer
  float r = 1.0 + cloudShape.x;
  vec3 d = normalize(at - eye);
  float b = dot(eye, d), c = dot(eye, eye) - r * r;
  vec3 p = eye + d * (-b - sqrt(max(b * b - c, 0.0)));
  p /= length(p);
  vec2 q = coverUv(p);
  float sat = cloudFrame.w * (1.0 - smoothstep(cloudCover.x, cloudCover.y, abs(p.y)));
  vec2 cl = vec2(0.0);
  if (sat < 1.0) {
    float raw = textureLod(skyMap, q + vec2(cloudShape.w, 0.0), 0.0).a;
    cl = vec2(smoothstep(cloudLook.y, cloudLook.y + cloudLook.z, raw), raw);
  }
  if (sat > 0.0) {
    float v = mix(textureLod(cloudFrames, vec3(q, cloudFrame.x), 0.0).r,
                  textureLod(cloudFrames, vec3(q, cloudFrame.y), 0.0).r, cloudFrame.z) * 255.0;
    float k = v > 176.0 ? 418.0 - v : (660.0 - v) * 0.5;
    float cover = 1.0 - smoothstep(cloudSat.y, cloudSat.x, k);
    float top = clamp((cloudSat.x - k) / (cloudSat.x - 200.0), 0.0, 1.0);
    cl = mix(cl, vec2(cover, cover * 0.5 + top * 0.5), sat);
  }
  float cover = cl.x * cloudSat2.y;
  float dense = cover * smoothstep(0.5, 0.85, cl.y);
  return 1.0 - cover * mix(lightsLook.w, 1.0, dense);
}
`;

// The globe itself, drawn per pixel: each pixel's ray is met with the ground,
// the cloud layer and the atmosphere in one shader, so the edge is exact at
// any size and nothing is drawn twice. Output is linear light (HDR); alpha is
// how much of the background (stars) still shows.
import { AddEquation, Color, CustomBlending, OneFactor, SrcAlphaFactor, Vector2, Vector3, type PerspectiveCamera } from "three";
import { CONFIG } from "../config.js";
import { ATMOSPHERE_GLSL, INTEGRATE_GLSL, SUNLIGHT_GLSL, type Atmosphere } from "./atmosphere";
import { DEG } from "./geo";
import { Pass } from "./pass";
import { MAX_FLASHES, type Storms } from "./storms";
import type { GroundField } from "./field";
import type { GlobeTextures } from "./textures";

const FRAGMENT = /* glsl */ `
precision highp float;
precision highp sampler2D;
precision highp sampler2DArray;
in vec2 uv;
out vec4 color;

uniform vec3 eye, eyeRight, eyeUp, eyeForward;   // right and up reach the screen's edges
uniform vec2 eyeShift;       // lens shift, as a share of half the screen
uniform vec3 sun;
uniform vec3 sunLight;
uniform vec2 sunDisc;        // radius in radians, brightness

uniform sampler2D dayMap, reliefMap, skyMap, seaMap, bordersMap, skyTable;
uniform sampler2DArray skyTiles;
// Streamed tiles (tiles.ts): each set's tile cache; their page tables and fades
// share tilePages. *Tiles = first level, last level, fade row, page table row
uniform sampler2D tilePages;
uniform sampler2DArray dayCache, reliefCache, seaCache;
uniform vec4 dayTiles, reliefTiles, seaTiles;
uniform float tileBias;
uniform float detailFade, baseReady;

uniform vec4 landLook;       // brightness, saturation, contrast, relief
uniform vec3 landTint;
uniform vec3 deepColor, shallowColor;
uniform vec4 oceanLook;      // depth contrast, imagery, glint, roughness
uniform float glintVariation;
uniform vec4 cloudLook;      // opacity, coverage, softness, brightness
uniform vec4 cloudShape;     // height, shadow, relief, drift (turns)
uniform vec3 cloudColor;
uniform vec4 lightsLook;     // brightness, core, glow, blocked by cloud
uniform vec3 lightsColor, nightAmbient;
uniform vec3 lightsSwitch;   // variation, size (noise frequency on the unit sphere), patchiness
uniform vec2 airLook;        // brightness, sky light
uniform vec4 borderLook;     // rgb, opacity

// ERA5 weather (field.ts), hour by hour: r temperature, colouring the ground through a lookup table
uniform sampler2DArray fieldMap; // two hours
uniform vec3 fieldFrame;       // layer, next layer, blend
uniform sampler2D fieldLook;   // 256 × 1: colour and opacity by temperature
uniform vec4 fieldGrid;        // u scale, u offset, v scale, v offset
uniform float fieldShown;      // 0–1, the temperature layer as it fades
uniform vec3 fieldLookOf;      // the ramp's colours as ground, how much they thin the haze, glow at night
uniform float lightsShown;     // 0–1, the city lights as they fade on and off

// A day of satellite clouds (storms.ts): two hourly infrared frames, blended
uniform sampler2DArray cloudFrames;
uniform vec4 cloudFrame;       // layer, next layer, blend, on
uniform vec4 cloudSat;         // clear at (K), solid at (K), detail (K), detail scale
uniform vec2 cloudCover;       // |sin latitude| where the data fades out: start, end
uniform vec2 cloudSat2;        // moonlight on the clouds, unused
// Lightning: up to ${MAX_FLASHES} flashes, each a direction and how bright now
uniform vec4 flashes[${MAX_FLASHES}];
uniform vec4 flashLook;        // count, radius (Earth radii), brightness, unused
uniform vec3 flashColor;
// Aurora round the magnetic poles
uniform vec3 auroraPole;       // magnetic north, unit vector
uniform vec4 auroraLook;       // Kp, brightness, time, on
uniform vec3 auroraGreen, auroraRed;
${ATMOSPHERE_GLSL}
${SUNLIGHT_GLSL}
${INTEGRATE_GLSL}

vec2 mapUv(vec3 n) {
  return vec2(atan(n.x, n.z) / (2.0 * PI) + 0.5, 0.5 - asin(clamp(n.y, -1.0, 1.0)) / PI);
}

// Detail tiles: 2048 px layers with a 16 px gutter. Coarse views, and tiles
// not loaded yet, use the base image.
vec4 globeMap(sampler2D base, sampler2DArray tiles, vec2 grid, vec2 p, vec2 dx, vec2 dy) {
  vec2 perTile = grid * 2016.0 / 2048.0;
  vec2 gx = dx * perTile, gy = dy * perTile;
  float a = length(gx) * 2048.0, b = length(gy) * 2048.0;
  float lod = log2(max(max(min(a, b), max(a, b) / 8.0), 1e-4));
  float limit = log2(grid.x / 2.0);   // where the base image is as sharp
  float share = detailFade * (1.0 - smoothstep(limit - 0.6, limit + 0.2, lod));
  vec4 coarse = share < 1.0 ? textureGrad(base, p, dx, dy) : vec4(0.0);
  if (share <= 0.0) return coarse;
  vec2 g = vec2(fract(p.x), clamp(p.y, 0.0, 0.999999)) * grid;
  vec2 cell = min(floor(g), grid - 1.0);
  vec2 inTile = ((g - cell) * 2016.0 + 16.0) / 2048.0;
  return mix(coarse, textureGrad(tiles, vec3(inTile, cell.y * grid.x + cell.x), gx, gy), share);
}

// A streamed tile: level's grid of 504 px tiles, each with a 4 px gutter
vec4 tileSample(sampler2DArray cache, float slot, float level, vec2 p, vec2 dx, vec2 dy) {
  vec2 grid = vec2(exp2(level + 1.0), exp2(level));
  vec2 g = p * grid;
  vec2 cell = min(floor(g), grid - 1.0);
  vec2 inTile = ((g - cell) * 504.0 + 4.0) / 512.0;
  vec2 s = grid * (504.0 / 512.0);
  return textureGrad(cache, vec3(inTile, slot), dx * s, dy * s);
}

// The finest loaded tile for the detail this pixel needs (about a map pixel per
// screen pixel), fading in from the coarser one; the base image where none is needed
vec4 streamMap(vec4 base, sampler2DArray cache, vec4 levels, vec2 p, vec2 dx, vec2 dy) {
  if (levels.y < levels.x) return base;
  float a = length(dx * vec2(1008.0, 504.0)), b = length(dy * vec2(1008.0, 504.0));
  float f0 = max(min(a, b), max(a, b) / 8.0);
  float want = ceil(-log2(max(f0, 1e-9)) + tileBias);
  if (want < levels.x) return base;
  float level = min(want, levels.y);
  vec2 q = vec2(fract(p.x), clamp(p.y, 0.0, 0.999999));
  ivec2 cell = ivec2(q * vec2(exp2(level + 1.0), exp2(level)));
  int top = int(levels.w + exp2(level) - exp2(levels.x));
  vec4 e = floor(texelFetch(tilePages, ivec2(cell.x, top + cell.y), 0) * 255.0 + 0.5);
  if (e.x >= 255.0) return base;
  vec4 here = tileSample(cache, e.x, e.y, q, dx, dy);
  float fade = texelFetch(tilePages, ivec2(int(e.x), int(levels.z)), 0).r;
  if (fade < 1.0) {
    vec4 before = e.z >= 255.0 ? base : tileSample(cache, e.z, e.w, q, dx, dy);
    here = mix(before, here, fade);
  }
  return here;
}

float noise(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

// Smooth value noise in 3D, 0–1: fixed to the ground, so it has no seam
float hash3(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float valueNoise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash3(i), hash3(i + vec3(1, 0, 0)), f.x),
                 mix(hash3(i + vec3(0, 1, 0)), hash3(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(hash3(i + vec3(0, 0, 1)), hash3(i + vec3(1, 0, 1)), f.x),
                 mix(hash3(i + vec3(0, 1, 1)), hash3(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}

float cloudAmount(float raw) {
  return smoothstep(cloudLook.y, cloudLook.y + cloudLook.z, raw);
}

// GMGSI's infrared count to brightness temperature (McIDAS)
float irKelvin(float v) {
  float c = v * 255.0;
  return c > 176.0 ? 418.0 - c : (660.0 - c) * 0.5;
}

// Clouds at a point of their layer: x = cover, y = shape (cover and top height,
// for the shading). Satellite clouds where there's data, the still map near the poles.
// fine: how much of the small-scale detail a pixel can show, 0–1
vec2 cloudsAt(vec3 at, vec2 dx, vec2 dy, float fine) {
  vec2 q = mapUv(at);
  float sat = cloudFrame.w * (1.0 - smoothstep(cloudCover.x, cloudCover.y, abs(at.y)));
  vec2 c = vec2(0.0);
  if (sat < 1.0) {
    float raw = globeMap(skyMap, skyTiles, vec2(4.0, 2.0), q + vec2(cloudShape.w, 0.0), dx, dy).a;
    c = vec2(cloudAmount(raw), raw);
  }
  if (sat > 0.0) {
    float v = mix(textureGrad(cloudFrames, vec3(q, cloudFrame.x), dx, dy).r,
                  textureGrad(cloudFrames, vec3(q, cloudFrame.y), dx, dy).r, cloudFrame.z);
    float k = irKelvin(v);
    if (fine > 0.0) {
      vec3 s = at * cloudSat.w;
      k += (valueNoise(s) * 0.6 + valueNoise(s * 3.1 + 4.7) * 0.4 - 0.5) * cloudSat.z * fine;
    }
    float cover = 1.0 - smoothstep(cloudSat.y, cloudSat.x, k);
    float top = clamp((cloudSat.x - k) / (cloudSat.x - 200.0), 0.0, 1.0);
    c = mix(c, vec2(cover, cover * 0.5 + top * 0.5), sat);
  }
  return c;
}

// ---- Aurora ----
const float KM = 1.0 / 6371.0;

// Emission at a point of the upper air (radius r > 1), in the aurora's colours
vec3 auroraAt(vec3 p) {
  float r = length(p);
  float h = (r - 1.0) / KM;
  vec3 u = p / r;
  float s = dot(u, auroraPole);
  float colat = degrees(acos(min(abs(s), 1.0)));   // from the nearer magnetic pole
  if (colat > 42.0) return vec3(0.0);
  float dark = smoothstep(0.12, -0.2, dot(u, sun));
  if (dark <= 0.0) return vec3(0.0);
  // Magnetic local time: 1 at midnight, -1 at noon
  vec3 across = u - auroraPole * s;
  vec3 night = auroraPole * dot(sun, auroraPole) - sun;
  float midnight = dot(normalize(across), normalize(night)) * 0.5 + 0.5;
  // Round the pole, seamless: a point on a circle in noise space
  vec3 e1 = normalize(cross(auroraPole, vec3(0.0, 1.0, 0.0)));
  vec3 e2 = cross(auroraPole, e1);
  vec2 ring = normalize(vec2(dot(across, e1), dot(across, e2)));
  float hemi = s > 0.0 ? 0.0 : 9.0;
  float t = auroraLook.z;
  float kp = auroraLook.x;
  // The oval: further from the pole and wider on the night side, larger with Kp
  float centre = mix(12.0 + 0.9 * kp, 20.0 + 1.6 * kp, midnight);
  float width = mix(1.0 + 0.2 * kp, 2.2 + 0.45 * kp, midnight);
  // Folds: the curtains' line wanders slowly
  float wander = (valueNoise(vec3(ring * 1.7, t * 0.03 + hemi)) - 0.5) * width * 1.4
               + (valueNoise(vec3(ring * 6.0, t * 0.08 + hemi)) - 0.5) * width * 0.45;
  float x = (colat - centre - wander) / width;
  float band = exp(-x * x * 2.0);
  float thin = 0.35 + 0.04 * kp;
  float y = (colat - centre - wander * 1.25 + width * 0.3) / thin;
  float sheet = exp(-y * y);
  // Fine rays along the field lines, flickering
  float rays = 0.45 + 0.55 * valueNoise(vec3(ring * 70.0, t * 0.5 + hemi));
  float strength = (band * 0.3 + sheet) * rays * (0.25 + 0.75 * midnight) * dark;
  // Height: oxygen's green (557.7 nm) with a sharp lower edge, its red (630 nm) higher up
  float green = smoothstep(92.0, 110.0, h) * exp(-max(h - 112.0, 0.0) / 42.0);
  float redAt = (h - 230.0) / 80.0;
  float red = exp(-redAt * redAt) * (0.04 + band * 0.1);
  return (auroraGreen * green + auroraRed * red) * strength;
}

// Light of the aurora along a ray's stretch through its shell
vec3 auroraAlong(vec3 from, vec3 rd, float t0, float t1, float jitter) {
  vec3 sum = vec3(0.0);
  float dt = (t1 - t0) / float(AURORA_STEPS);
  for (int i = 0; i < AURORA_STEPS; i++) {
    sum += auroraAt(from + rd * (t0 + (float(i) + jitter) * dt));
  }
  return sum * dt / KM * 0.01;
}

// How much aurora lights the ground or cloud below it
float auroraOver(vec3 u) {
  float s = dot(u, auroraPole);
  float colat = degrees(acos(min(abs(s), 1.0)));
  if (colat > 42.0) return 0.0;
  vec3 across = u - auroraPole * s;
  vec3 night = auroraPole * dot(sun, auroraPole) - sun;
  float midnight = dot(normalize(across), normalize(night)) * 0.5 + 0.5;
  float kp = auroraLook.x;
  float centre = mix(12.0 + 0.9 * kp, 20.0 + 1.6 * kp, midnight);
  float width = mix(1.0 + 0.2 * kp, 2.2 + 0.45 * kp, midnight) * 2.5;
  float x = (colat - centre) / width;
  return exp(-x * x) * (0.25 + 0.75 * midnight) * smoothstep(0.05, -0.2, dot(u, sun));
}

vec3 skyAt(float mu) {
  return texture(skyTable, vec2(((mu * 0.5 + 0.5) * 63.0 + 0.5) / 64.0, 0.5)).rgb * airLook.y;
}

float fifth(float x) { float x2 = x * x; return x2 * x2 * x; }

float slope(float v) {   // square-root companded in the prep
  float s = (v * 255.0 - 128.0) / 127.0;
  return sign(s) * s * s;
}

void main() {
  vec2 screen = uv * 2.0 - 1.0 - eyeShift;
  vec3 rd = normalize(eyeForward + screen.x * eyeRight + screen.y * eyeUp);
  float along = -dot(eye, rd);
  vec3 nearest = eye + rd * along;          // the ray's closest point to the centre
  float off2 = dot(nearest, nearest);
  float groundHalf = 1.0 - off2;
  bool ground = groundHalf > 0.0 && along > 0.0;
  float tGround = along - sqrt(max(groundHalf, 0.0));
  // Rays that miss continue smoothly past the edge, so derivatives stay sane
  vec3 n = normalize(eye + rd * tGround);
  vec3 dpx = dFdx(n), dpy = dFdy(n);

  float airHalf = airTop * airTop - off2;
  // The disc, round on screen: a flat lens stretches what's far off its axis outwards by
  // 1 / cos (the horizon view looks well off axis), so the outward part is measured shrunk
  float sunAxis = max(dot(sun, eyeForward), 0.2);
  vec3 fromSun = rd - sun * dot(rd, sun);
  vec3 outward = sun * sunAxis - eyeForward;
  outward = dot(outward, outward) > 1e-8 ? normalize(outward - sun * dot(outward, sun)) : vec3(0.0);
  float outwardPart = dot(fromSun, outward);
  float sunApart = dot(rd, sun) > 0.0
    ? length(vec2(outwardPart / sunAxis, length(fromSun - outward * outwardPart))) : 1.0;
  vec3 disc = sunLight * sunDisc.y * smoothstep(sunDisc.x, sunDisc.x * 0.8, sunApart);

  // The aurora's shell, from about 90 to 420 km up: where this ray is inside it
  // The stretch beyond the point where the ray skims lowest is seen through the
  // thick low air: it's dimmed by the air's transmittance (below), so it fades out
  // towards the horizon instead of stopping where the ground hides it
  vec3 aurora = vec3(0.0), auroraFar = vec3(0.0);
  if (auroraLook.w > 0.0) {
    float outer = 1.0 + 420.0 * KM, inner = 1.0 + 88.0 * KM;
    float outerHalf = outer * outer - off2;
    if (outerHalf > 0.0) {
      float jitter = noise(gl_FragCoord.xy + 17.0);
      float t0 = max(along - sqrt(outerHalf), 0.0), t1 = along + sqrt(outerHalf);
      float innerHalf = inner * inner - off2;
      if (innerHalf > 0.0) {
        // Down to the bottom of the shell, and out again beyond it if the ray misses the ground
        aurora += auroraAlong(eye, rd, t0, along - sqrt(innerHalf), jitter);
        if (!ground) auroraFar = auroraAlong(eye, rd, along + sqrt(innerHalf), t1, jitter) * auroraLook.y;
      } else {
        aurora += auroraAlong(eye, rd, t0, t1, jitter);
      }
      aurora *= auroraLook.y;
    }
  }

  // Above the air: only the aurora (it reaches higher than the air's top) and the sun
  if (airHalf <= 0.0 || along < 0.0) {
    color = vec4(min(disc + aurora + auroraFar, vec3(30000.0)), 1.0);
    return;
  }

  float tIn = along - sqrt(airHalf);
  float tOut = ground ? tGround : along + sqrt(airHalf);
  vec3 air, through;
  integrateAir(eye, rd, max(tIn, 0.0), tOut, ground, sun, AIR_STEPS, 0.5 + (noise(gl_FragCoord.xy) - 0.5) * 0.35, air, through);
  air *= sunLight * airLook.x;

  if (!ground) {
    color = vec4(min(air + aurora + auroraFar * through + disc * through, vec3(30000.0)), dot(through, vec3(1.0 / 3.0)));
    return;
  }

  // ---- Where on the maps ----
  float cosLat = max(sqrt(max(1.0 - n.y * n.y, 0.0)), 1e-4);
  vec3 east = vec3(n.z, 0.0, -n.x) / cosLat;
  vec3 north = cross(n, east);
  vec2 perEast = vec2(1.0 / (2.0 * PI * cosLat), -1.0 / PI);
  vec2 p = mapUv(n);
  vec2 dx = vec2(dot(dpx, east), dot(dpx, north)) * perEast;
  vec2 dy = vec2(dot(dpy, east), dot(dpy, north)) * perEast;

  float mu = dot(n, sun);
  vec3 sunHere = sunlightAt(1.0, mu) * sunLight;
  vec3 skyHere = skyAt(mu) * sunLight;
  vec3 view = -rd;

  // ---- Land and sea ----
  vec4 dayTexel = streamMap(textureGrad(dayMap, p, dx, dy), dayCache, dayTiles, p, dx, dy);
  vec3 photo = pow(max(dayTexel.rgb, vec3(1e-6)), vec3(2.2));
  // Ocean depth (r) and the water mask, rivers and lakes too (g)
  vec4 seaTexel = streamMap(textureGrad(seaMap, p, dx, dy), seaCache, seaTiles, p, dx, dy);
  float water = seaTexel.g * baseReady;

  vec3 land = photo * landTint * landLook.x;
  float grey = dot(land, vec3(0.2126, 0.7152, 0.0722));
  land = max(mix(vec3(grey), land, landLook.y), 0.0);
  land = 0.18 * pow(max(land, vec3(1e-6)) / 0.18, vec3(landLook.z));

  float depth = 1.0 - seaTexel.r;
  vec3 sea = mix(shallowColor, deepColor, 1.0 - exp(-depth * 3.0 * oceanLook.x)) + photo * oceanLook.y;
  vec3 albedo = min(mix(land, sea, water), vec3(1.0));
  float tinted = 0.0;
  vec3 tempColor = vec3(0.0);
  // Temperature: the ground takes the ramp's colour, keeping its relief and light
  if (fieldShown > 0.0) {
    vec2 cell = vec2(p.x * fieldGrid.x + fieldGrid.y, p.y * fieldGrid.z + fieldGrid.w);
    float value = mix(textureLod(fieldMap, vec3(cell, fieldFrame.x), 0.0).r,
                      textureLod(fieldMap, vec3(cell, fieldFrame.y), 0.0).r, fieldFrame.z);
    vec4 look = textureLod(fieldLook, vec2(value * 255.0 / 256.0 + 0.5 / 256.0, 0.5), 0.0);
    tinted = look.a * fieldShown;
    tempColor = look.rgb;
    albedo = mix(albedo, look.rgb * fieldLookOf.x, tinted);
  }

  vec4 reliefTexel = streamMap(textureGrad(reliefMap, p, dx, dy), reliefCache, reliefTiles, p, dx, dy);
  vec2 tilt = vec2(slope(reliefTexel.r), slope(reliefTexel.g)) * landLook.w * (1.0 - water);
  vec3 normal = normalize(n - east * tilt.x - north * tilt.y);

  // ---- Clouds: where the ray meets their layer, and their shadow below ----
  float cloudR = 1.0 + cloudShape.x;
  vec3 cloudPoint = (eye + rd * (along - sqrt(cloudR * cloudR - off2))) / cloudR;
  // Fine detail fades out where a pixel spans the detail noise
  float fine = clamp(1.6 - length(dpx) * cloudSat.w * 1.2, 0.0, 1.0);
  vec2 clouds = cloudsAt(cloudPoint, dx, dy, fine);
  float raw = clouds.y;
  // cloudSat2.y: how much the clouds layer is shown, fading as it's switched
  clouds.x *= cloudSat2.y;
  float cloud = clouds.x * cloudLook.x;

  vec3 sunAcross = sun - mu * n;   // along the ground, towards the sun
  vec3 shadowFrom = normalize(n + sunAcross * cloudShape.x * 1.6 / max(mu, 0.12));
  float shadow = mu > -0.15 ? cloudsAt(shadowFrom, dx * 1.5, dy * 1.5, 0.0).x * cloudSat2.y : 0.0;
  float sunThrough = 1.0 - shadow * cloudShape.y * cloudLook.x;

  // ---- Light on the surface ----
  float lit = max(dot(normal, sun), 0.0) * smoothstep(-0.12, 0.06, mu);
  vec3 surface = albedo / PI * (sunHere * lit * sunThrough + skyHere);

  // Sun glint: a GGX reflection, its roughness varied like wind on the water
  // No pow() here and no zero-length normalize: Apple GPUs can return NaN for pow(0, y) or a
  // base a hair below 0, and the blur and bloom spread one NaN pixel into a blob
  if (water > 0.01 && mu > -0.1) {
    float wind = textureGrad(skyMap, p + vec2(0.37, 0.0), dx * 6.0, dy * 6.0).a;
    float alpha = clamp(oceanLook.w * (1.0 + (wind - 0.3) * 1.6 * glintVariation), 0.02, 1.0);
    vec3 h = (view + sun) / max(length(view + sun), 1e-5);
    float nh = clamp(dot(n, h), 0.0, 1.0), nv = clamp(dot(n, view), 0.02, 1.0), nl = max(mu, 0.0);
    float a2 = alpha * alpha;
    float spread = nh * nh * (a2 - 1.0) + 1.0;
    float d = a2 / (PI * spread * spread);
    float k = alpha * 0.5;
    float g = 0.25 / ((nl * (1.0 - k) + k) * (nv * (1.0 - k) + k));
    float fresnel = 0.02 + 0.98 * fifth(clamp(1.0 - dot(h, view), 0.0, 1.0));
    // Capped well under half-float's 65504: past it the frame stores infinity, black once tone-mapped
    surface += min(sunHere * sunThrough * (d * g * fresnel * nl * oceanLook.z * water), vec3(2000.0));
    // The sky mirrored in the water
    surface += skyHere / PI * (0.02 + 0.98 * fifth(clamp(1.0 - nv, 0.0, 1.0))) * 0.5 * water;
  }

  if (borderLook.a > 0.0) {
    float line = textureGrad(bordersMap, p, dx, dy).r;
    surface = mix(surface, borderLook.rgb * (0.15 + lit * 2.0), min(line * 1.6, 1.0) * borderLook.a);
  }

  // ---- Night ----
  float night = 1.0 - smoothstep(-0.12, 0.06, mu);
  vec3 cityLights = vec3(0.0), cityGlow = vec3(0.0);
  // Moonlight: the eye sees little colour in it, so the surface is half greyed
  surface += mix(albedo, vec3(dot(albedo, vec3(0.2126, 0.7152, 0.0722))), 0.6) * nightAmbient;
  // The temperature's own light, so it shows on the night side
  surface += tempColor * fieldLookOf.z * tinted * night;
  // City lights don't all come on at once: each place gets its own moment,
  // earlier or later than the smooth dusk line, from regional and local noise
  float switchedOn = night;
  if (lightsSwitch.x > 0.0 && mu < 0.2) {
    vec3 at = n * lightsSwitch.y;
    float wobble = mix(valueNoise(at), valueNoise(at * 4.3 + 7.1), lightsSwitch.z) - 0.5;
    float centre = -0.03 + wobble * 0.24 * lightsSwitch.x;
    float width = 0.09 * (1.0 - 0.6 * lightsSwitch.x);
    switchedOn = 1.0 - smoothstep(centre - width, centre + width, mu);
  }
  switchedOn *= lightsShown;
  if (switchedOn > 0.0) {
    float city = pow(max(globeMap(skyMap, skyTiles, vec2(4.0, 2.0), p, dx, dy).r, 1e-6), lightsLook.y);
    float around = textureGrad(skyMap, p, dx * 9.0 + vec2(0.0015, 0.0), dy * 9.0 + vec2(0.0, 0.003)).r;
    // Bright cores burn towards white, the outskirts stay amber
    vec3 tone = mix(lightsColor, vec3(1.0, 0.9, 0.75), 0.6 * smoothstep(0.1, 0.9, city));
    // Added after the clouds, which hide them by how thick they are
    cityLights = tone * city * lightsLook.x * switchedOn;
    cityGlow = lightsColor * around * lightsLook.x * lightsLook.z * switchedOn * 0.35;
  }

  // ---- Clouds over it ----
  if (cloud > 0.002) {
    float cmu = dot(cloudPoint, sun);
    vec3 cSun = sunlightAt(cloudR, cmu) * sunLight;
    // Compare with the cloud a little nearer the sun: lit fronts, shaded backs
    vec3 across = sun - cmu * cloudPoint;
    float reach = 0.0016 + 1.5 * length(dpx);
    vec3 toSun = normalize(cloudPoint + across * reach / max(length(across), 0.25));
    float ahead = cloudsAt(toSun, dx, dy, fine).y;
    float bump = (raw - ahead) * cloudShape.z * length(across);
    float shade = clamp(1.0 + bump * 2.2, 0.12, 1.7);
    float wrap = max((cmu + 0.06) / 1.06, 0.0);
    vec3 bright = cloudColor * cloudLook.w / PI * (cSun * wrap * shade + skyHere * 1.1);
    bright += cloudColor * nightAmbient * cloudSat2.x;
    float hides = mix(cloud, cloud * lightsLook.w, night);
    surface = mix(surface, bright, hides);
  }

  // ---- City lights, through the clouds ----
  // Thin cloud dims them (night.cloudBlock) and blurs them into a glow; deep cloud
  // (cold, tall tops: a storm, a hurricane's core) hides them altogether
  if (switchedOn > 0.0) {
    float cover = clouds.x;
    float dense = cover * smoothstep(0.5, 0.85, raw);
    float block = cover * mix(lightsLook.w, 1.0, dense);
    surface += cityLights * (1.0 - block);
    surface += cityGlow * (1.0 - cover + cover * 0.7 * (1.0 - dense));
  }

  // ---- Lightning: flashes light their cloud from inside ----
  if (flashLook.x > 0.0) {
    float flash = 0.0, core = 0.0;
    float r2 = 1.0 / (flashLook.y * flashLook.y);
    for (int i = 0; i < ${MAX_FLASHES}; i++) {
      if (float(i) >= flashLook.x) break;
      vec3 d = cloudPoint - flashes[i].xyz;
      float q = dot(d, d) * r2;
      flash += flashes[i].w * (exp(-q) + 0.25 * exp(-q * 0.15));
      core += flashes[i].w * exp(-q * 12.0);
    }
    // Inside cloud only: a clear patch shows just a trace of a neighbour's glow
    surface += flashColor * flashLook.z * (flash * (0.03 + 0.97 * cloud) + core * 3.0 * cloud) * cloud;
  }

  // ---- The aurora's light on the clouds and ground ----
  if (auroraLook.w > 0.0) {
    float over = auroraOver(n);
    if (over > 0.0) surface += auroraGreen * over * auroraLook.y * 0.006 * mix(albedo, vec3(1.0), cloud);
  }

  // The haze over the temperature thinned, so its colours read
  air *= 1.0 - tinted * fieldLookOf.y;
  color = vec4(min(air + aurora + surface * through, vec3(30000.0)), 0.0);
}`;

export class Earth {
  readonly pass: Pass;
  private steps = 0;
  private auroraSteps = 0;
  private clock = 0;
  private lightsShown = 1;
  /** Whether the city lights are still fading */
  get lightsFading() { return this.lightsShown !== (CONFIG.night.visible ? 1 : 0); }

  constructor(atmosphere: Atmosphere, private textures: GlobeTextures, field: GroundField, storms: Storms) {
    this.pass = new Pass(FRAGMENT, {
      ...atmosphere.uniforms,
      ...textures.uniforms,
      ...textures.streamUniforms,
      tileBias: { value: 0 },
      eye: { value: new Vector3() }, eyeRight: { value: new Vector3() }, eyeUp: { value: new Vector3() },
      eyeForward: { value: new Vector3() }, eyeShift: { value: new Vector2() },
      sun: { value: new Vector3(1, 0, 0) }, sunLight: { value: new Vector3() }, sunDisc: { value: new Vector2() },
      landLook: { value: [1, 1, 1, 1] }, landTint: { value: new Color() },
      deepColor: { value: new Color() }, shallowColor: { value: new Color() },
      oceanLook: { value: [1, 1, 1, 0.3] }, glintVariation: { value: 0 },
      cloudLook: { value: [1, 0, 1, 1] }, cloudShape: { value: [0, 0, 0, 0] }, cloudColor: { value: new Color() },
      lightsLook: { value: [1, 1, 1, 1] }, lightsColor: { value: new Color() }, lightsSwitch: { value: new Vector3() }, nightAmbient: { value: new Vector3() },
      airLook: { value: new Vector2() }, borderLook: { value: [1, 1, 1, 0] },
      ...field.uniforms,
      lightsShown: { value: 1 },
      ...storms.uniforms,
    }, {
      transparent: true, blending: CustomBlending, blendEquation: AddEquation, blendSrc: OneFactor, blendDst: SrcAlphaFactor,
    });
    this.pass.mesh.renderOrder = 1;
  }

  /** Applies the config. */
  refresh() {
    const { land, ocean, clouds, night, sun, atmosphere, borders, performance } = CONFIG;
    const u = this.pass.uniforms;
    u.tileBias.value = performance.tileSharpness;
    const light = new Color(sun.color);
    u.sunLight.value.set(light.r, light.g, light.b).multiplyScalar(sun.intensity);
    u.sunDisc.value.set(sun.discSize, sun.visible ? sun.discBrightness / 10 : 0);
    u.landLook.value = [land.brightness, land.saturation, land.contrast, land.relief];
    u.landTint.value.set(land.tint);
    u.deepColor.value.set(ocean.deepColor);
    u.shallowColor.value.set(ocean.shallowColor);
    u.oceanLook.value = [ocean.depthContrast, ocean.imagery, ocean.glint, ocean.roughness];
    u.glintVariation.value = ocean.roughnessVariation;
    u.cloudLook.value = [clouds.opacity, clouds.coverage, Math.max(0.01, clouds.softness), clouds.brightness];
    u.cloudColor.value.set(clouds.color);
    u.lightsLook.value = [night.lightsBrightness, night.lightsCore, night.glow, night.cloudBlock];
    u.lightsColor.value.set(night.lightsColor);
    u.lightsSwitch.value.set(night.switchVariation, night.switchScale, night.switchPatchiness);
    const ambient = new Color(night.ambientColor).multiplyScalar(night.ambient);
    u.nightAmbient.value.set(ambient.r, ambient.g, ambient.b);
    u.airLook.value.set(atmosphere.brightness, atmosphere.skyLight);
    const line = new Color(borders.color);
    u.borderLook.value = [line.r, line.g, line.b, borders.visible ? borders.opacity : 0];
    if (borders.visible) this.textures.loadBorders();
    const steps = Math.round(performance.atmosphereSteps);
    const auroraSteps = Math.round(performance.auroraSteps);
    if (steps !== this.steps || auroraSteps !== this.auroraSteps) {
      this.steps = steps;
      this.auroraSteps = auroraSteps;
      this.pass.material.defines = { AIR_STEPS: steps, AURORA_STEPS: Math.round(performance.auroraSteps) };
      this.pass.material.needsUpdate = true;
    }
  }

  update(camera: PerspectiveCamera, sun: Vector3, dt: number) {
    const u = this.pass.uniforms;
    const e = camera.projectionMatrix.elements;
    u.eyeShift.value.set(-e[8], -e[9]);
    const t = Math.tan((camera.fov * DEG) / 2);
    u.eye.value.copy(camera.position);
    u.eyeRight.value.setFromMatrixColumn(camera.matrixWorld, 0).multiplyScalar(t * camera.aspect);
    u.eyeUp.value.setFromMatrixColumn(camera.matrixWorld, 1).multiplyScalar(t);
    u.eyeForward.value.setFromMatrixColumn(camera.matrixWorld, 2).negate();
    u.sun.value.copy(sun);
    // City lights fade on and off (Layers menu)
    const k = Math.min(1, dt / Math.max(0.01, CONFIG.layers.fade)), goal = CONFIG.night.visible ? 1 : 0;
    const was = this.lightsShown;
    this.lightsShown = Math.abs(goal - was) <= k || dt === 0 ? goal : was + Math.sign(goal - was) * k;
    u.lightsShown.value = this.lightsShown * this.lightsShown * (3 - 2 * this.lightsShown);
    this.clock = (this.clock + (CONFIG.clouds.driftSpeed * dt) / 360) % 1;
    const { height, shadow, relief } = CONFIG.clouds;
    u.cloudShape.value = [height, shadow, relief, -this.clock];
  }
}

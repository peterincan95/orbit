// Copied from carto-dev-editor (src/shared/ramp.js). Keep in step with that file.
// Colour ramps from cmocean and Scientific colour maps (colormaps.js), read by
// id: "cmocean/thermal", "scm/batlow". Apps copy this file and colormaps.js
// (no dependencies, so builds never depend on the editor), and keep a ramp in
// config as two values, as the editor's Symbology mode writes them:
//
//   colormap: "scm/lajolla",
//   reverseColormap: false,
//
// A continuous layer adds the values at the ramp's two ends and a scale:
//
//   rampMin: 20000, rampMax: 20000000, scale: "log",   // linear, log, sqrt or custom
//
// A custom scale draws through a curve, kept beside it: points [x, y] (0–1),
// x where a value sits between rampMin and rampMax (linearly), y where that
// lands on the ramp, joined by a smooth curve that never overshoots them.
//
//   scale: "custom", curve: [[0, 0], [0.2, 0.6], [1, 1]],
//
//   rampAt(cfg.colormap, position(value, cfg), cfg.reverseColormap)  -> "#rrggbb"
//
// Discrete classes take evenly spaced colours: rampSteps(id, n, reverse).
//
// A custom gradient goes in the same key instead of an id: its stops,
// [place (0–1), colour], from 0 to 1, blended in OKLab. Every function here
// takes either.
//
//   colormap: [[0, "#0b1d3a"], [0.6, "#3fa7a0"], [1, "#f4e9c1"]],
import { COLORMAPS } from "./colormaps.js";

export { COLORMAPS };
export const RAMP_SCALES = ["linear", "log", "sqrt", "custom"];

/** A straight curve: custom with no change */
export const CURVE_LINEAR = [[0, 0], [1, 1]];

/** Curve points, cleaned: numbers, sorted by x, from x 0 to x 1, y kept 0–1 */
export function curvePoints(curve) {
  const pts = (Array.isArray(curve) ? curve : [])
    .filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))
    .map(([x, y]) => [Math.max(0, Math.min(1, x)), Math.max(0, Math.min(1, y))])
    .sort((a, b) => a[0] - b[0]);
  if (!pts.length) return CURVE_LINEAR.map((p) => p.slice());
  if (pts[0][0] > 0) pts.unshift([0, pts[0][1]]);
  if (pts.at(-1)[0] < 1) pts.push([1, pts.at(-1)[1]]);
  return pts;
}

/**
 * The curve's y at x (0–1): a monotone cubic through the points (Fritsch–Carlson),
 * so between two points it never goes past either. Returns a function for a
 * set of points: curveAt(curve)(x).
 */
export function curveAt(curve) {
  const p = curvePoints(curve), n = p.length;
  if (n < 2) return () => p[0]?.[1] ?? 0;
  const dx = [], m = [];
  for (let i = 0; i < n - 1; i++) { dx.push(p[i + 1][0] - p[i][0]); m.push(dx[i] > 0 ? (p[i + 1][1] - p[i][1]) / dx[i] : 0); }
  const t = [m[0]];
  for (let i = 1; i < n - 1; i++) t.push(m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2);
  t.push(m[n - 2]);
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { t[i] = 0; t[i + 1] = 0; continue; }
    const a = t[i] / m[i], b = t[i + 1] / m[i], h = a * a + b * b;
    if (h > 9) { const k = 3 / Math.sqrt(h); t[i] = k * a * m[i]; t[i + 1] = k * b * m[i]; }
  }
  return (x) => {
    if (x <= p[0][0]) return p[0][1];
    if (x >= p[n - 1][0]) return p[n - 1][1];
    let i = 0;
    while (i < n - 2 && x > p[i + 1][0]) i++;
    const hgt = dx[i];
    if (!(hgt > 0)) return p[i + 1][1];
    const s = (x - p[i][0]) / hgt, s2 = s * s, s3 = s2 * s;
    return (2 * s3 - 3 * s2 + 1) * p[i][1] + (s3 - 2 * s2 + s) * hgt * t[i] + (-2 * s3 + 3 * s2) * p[i + 1][1] + (s3 - s2) * hgt * t[i + 1];
  };
}

const byId = new Map(COLORMAPS.map((m) => [m.id, m]));
const parsed = new Map();   // id -> [[r, g, b], ...]

/** The map for an id ({ id, name, library, type, stops }), or undefined */
export const colormap = (id) => (typeof id === "string" ? byId.get(id) : undefined);

const HEX = /^#[0-9a-f]{6}$/i;

/** Is a value a custom gradient: [[place, "#rrggbb"], ...], at least two stops? */
export const isGradient = (v) => Array.isArray(v) && v.length >= 2
  && v.every((s) => Array.isArray(s) && s.length === 2 && Number.isFinite(s[0]) && typeof s[1] === "string" && HEX.test(s[1]));

/** A gradient's stops, cleaned: places kept 0–1, sorted, from 0 to 1 */
export function gradientStops(v) {
  const s = (isGradient(v) ? v : [[0, "#000000"], [1, "#ffffff"]])
    .map(([t, c]) => [Math.max(0, Math.min(1, t)), c.toLowerCase()])
    .sort((a, b) => a[0] - b[0]);
  if (s[0][0] > 0) s.unshift([0, s[0][1]]);
  if (s.at(-1)[0] < 1) s.push([1, s.at(-1)[1]]);
  return s;
}

// sRGB <-> OKLab (Björn Ottosson), so a blend between two stops stays even in lightness
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gam = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
function toLab([r, g, b]) {
  [r, g, b] = [r, g, b].map((v) => lin(v / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
function fromLab([L, A, B]) {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s]
    .map((v) => Math.max(0, Math.min(255, gam(Math.max(0, Math.min(1, v))) * 255)));
}
const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

// A gradient's stops in OKLab, and its colour at t
const labStops = new Map();
function gradientAt(v, t) {
  const key = JSON.stringify(v);
  if (!labStops.has(key)) {
    if (labStops.size > 200) labStops.clear();
    labStops.set(key, gradientStops(v).map(([p, c]) => [p, toLab(rgbOf(c)), rgbOf(c)]));
  }
  const s = labStops.get(key);
  let k = 0;
  while (k < s.length - 2 && t > s[k + 1][0]) k++;
  const [t0, a, ra] = s[k], [t1, b, rb] = s[k + 1];
  const f = t1 > t0 ? Math.max(0, Math.min(1, (t - t0) / (t1 - t0))) : 1;
  return f <= 0 ? ra : f >= 1 ? rb : fromLab(a.map((x, j) => x + (b[j] - x) * f));
}

// A gradient as 256 colours, like a built-in map's stops
function gradientRgb(v) {
  const key = JSON.stringify(v);
  if (!parsed.has(key)) {
    if (parsed.size > 200) parsed.clear();
    parsed.set(key, Array.from({ length: 256 }, (_, i) => gradientAt(v, i / 255)));
  }
  return parsed.get(key);
}

/** A ramp's colours as [r, g, b] (0–255), low to high: a map's stops, or a gradient's; an unknown id gives the first map's */
export function rampRgb(id, reverse = false) {
  if (Array.isArray(id)) {
    const rgb = gradientRgb(id);
    return reverse ? rgb.slice().reverse() : rgb;
  }
  const m = byId.get(id) ?? COLORMAPS[0];
  if (!parsed.has(m.id)) {
    const out = [];
    for (let i = 0; i < m.stops.length; i += 6) out.push([0, 2, 4].map((k) => parseInt(m.stops.slice(i + k, i + k + 2), 16)));
    parsed.set(m.id, out);
  }
  const rgb = parsed.get(m.id);
  return reverse ? rgb.slice().reverse() : rgb;
}

const hex = (rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;

/** The colour at t (0–1, clamped) as [r, g, b] */
export function rampRgbAt(id, t, reverse = false) {
  if (Array.isArray(id)) {
    const x = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0));
    return gradientAt(id, reverse ? 1 - x : x);
  }
  const rgb = rampRgb(id, reverse);
  const x = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0)) * (rgb.length - 1);
  const i = Math.min(Math.floor(x), rgb.length - 2), f = x - i;
  return [0, 1, 2].map((c) => rgb[i][c] * (1 - f) + rgb[i + 1][c] * f);
}

/** The colour at t (0–1) as "#rrggbb" */
export const rampAt = (id, t, reverse = false) => hex(rampRgbAt(id, t, reverse));

/** n colours for discrete classes, low to high: each class's centre on the ramp */
export const rampSteps = (id, n, reverse = false) => Array.from({ length: n }, (_, i) => rampAt(id, (i + 0.5) / n, reverse));

const curves = new WeakMap();
const curveFn = (curve) => {
  if (!curve || typeof curve !== "object") return curveAt(curve);
  if (!curves.has(curve) || curves.get(curve).key !== JSON.stringify(curve)) curves.set(curve, { key: JSON.stringify(curve), fn: curveAt(curve) });
  return curves.get(curve).fn;
};

/** Where a value sits on the ramp (0–1, not clamped): { rampMin, rampMax, scale, curve } */
export function position(value, { rampMin, rampMax, scale = "linear", curve }) {
  if (scale === "custom") {
    const x = rampMax === rampMin ? 0.5 : (value - rampMin) / (rampMax - rampMin);
    const f = curveFn(curve);
    // Past the ends: beyond the end colours, so values outside the range still read as low or high
    return x < 0 ? f(0) + x : x > 1 ? f(1) + (x - 1) : f(x);
  }
  const f = scale === "log" ? (v) => Math.log10(Math.max(v, 1e-12)) : scale === "sqrt" ? (v) => Math.sqrt(Math.max(v, 0)) : (v) => v;
  const a = f(rampMin), b = f(rampMax);
  return b === a ? 0.5 : (f(value) - a) / (b - a);
}

/** The value at a position on the ramp: the inverse of position() */
export function valueAt(t, { rampMin, rampMax, scale = "linear", curve }) {
  if (scale === "custom") {
    // The first x where the curve reaches t (a curve that never does: the nearest)
    const f = curveFn(curve), N = 512;
    let best = 0, bestD = Infinity, prev = f(0);
    if (Math.abs(prev - t) < 1e-9) return rampMin;
    for (let i = 1; i <= N; i++) {
      const x = i / N, y = f(x);
      if ((prev - t) * (y - t) <= 0 && y !== prev) return rampMin + (x - (y - t) / (y - prev) / N) * (rampMax - rampMin);
      if (Math.abs(y - t) < bestD) { bestD = Math.abs(y - t); best = x; }
      prev = y;
    }
    return rampMin + best * (rampMax - rampMin);
  }
  if (scale === "log") return 10 ** (Math.log10(rampMin) + t * (Math.log10(rampMax) - Math.log10(rampMin)));
  if (scale === "sqrt") return (Math.sqrt(rampMin) + t * (Math.sqrt(rampMax) - Math.sqrt(rampMin))) ** 2;
  return rampMin + t * (rampMax - rampMin);
}

/** n stops along a continuous ramp, evenly spaced in its scale: [{ value, color }] (ArcGIS colour visual variables) */
export function rampStops(cfg, n = 8) {
  // A custom curve: stops evenly spaced in value, each coloured through the curve (a curve may turn back)
  if (cfg.scale === "custom") {
    const f = curveFn(cfg.curve), m = Math.max(n, 16);
    return Array.from({ length: m }, (_, i) => {
      const x = i / (m - 1);
      return { value: cfg.rampMin + x * (cfg.rampMax - cfg.rampMin), color: rampAt(cfg.colormap, f(x), cfg.reverseColormap) };
    });
  }
  return Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1);
    return { value: valueAt(t, cfg), color: rampAt(cfg.colormap, t, cfg.reverseColormap) };
  });
}

/** A CSS gradient of a ramp (n hard steps when given) */
export function rampCss(id, reverse = false, steps = 0) {
  if (steps > 0) {
    const c = rampSteps(id, steps, reverse);
    return `linear-gradient(to right, ${c.map((x, i) => `${x} ${(i / steps) * 100}% ${((i + 1) / steps) * 100}%`).join(", ")})`;
  }
  const rgb = rampRgb(id, reverse);
  const pick = Array.from({ length: 16 }, (_, i) => hex(rgb[Math.round((i / 15) * (rgb.length - 1))]));
  return `linear-gradient(to right, ${pick.join(", ")})`;
}

/** A ramp as RGBA bytes, width px by 1 (a lookup texture for WebGL, or a raster's colour table) */
export function rampBytes(id, reverse = false, width = 256) {
  const out = new Uint8Array(width * 4);
  for (let i = 0; i < width; i++) {
    const [r, g, b] = rampRgbAt(id, i / (width - 1), reverse);
    out.set([r, g, b, 255], i * 4);
  }
  return out;
}

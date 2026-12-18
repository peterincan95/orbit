// The film look on the page: the menu and title take on what applies of the
// look the globe is drawn with, frame by frame, through CSS variables:
//
//   white tint     the text's colour         shadow tint   the menu's fade to black
//   softness       blur                      monochrome    greyscale
//   aberration     red and blue fringes      colour bleed  colour trailing sideways
//   smear          the text trailing         bloom         a glow in the glow's colour
//   grain          noise over the text       scan lines    dark lines across it
//   weave          the frame's wander        flicker       brightness
//
// Exposure, contrast and the rest work on the globe's light and have no match here.
import { CONFIG } from "../config.js";
import type { LensSettings } from "../globe/lens";

type Film = { settings: LensSettings; weaveX: number; weaveY: number; flicker: number; frame: number };

/** A tile of grey noise, as an image URL: mono, or with colour in it. */
function noiseTile(colour: boolean) {
  const size = 128, canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const context = canvas.getContext("2d")!, image = context.createImageData(size, size);
  for (let i = 0; i < image.data.length; i += 4) {
    const grey = Math.random() * 255;
    for (let c = 0; c < 3; c++) image.data[i + c] = colour ? grey * 0.5 + Math.random() * 127 : grey;
    image.data[i + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  return `url(${canvas.toDataURL()})`;
}

/** Gives each label a copy of its text, which the CSS fills with grain and scan lines. */
export function markFilmText(root: ParentNode = document) {
  for (const el of root.querySelectorAll<HTMLElement>(".title, .menu-heading, .menu-list button, .check span")) {
    el.dataset.filmText = el.textContent ?? "";
  }
}

/** Colour fringes as the lens makes them: outward from the middle, growing with the square
 * of the distance (as in lens.ts), so labels near the middle get almost none. Each label is
 * measured at its middle. */
const fringeShown = new WeakMap<HTMLElement, string>();
function fringes(strength: number, w: number, h: number) {
  const aspect = w / h, across = Math.hypot(aspect, 1);
  for (const el of document.querySelectorAll<HTMLElement>("[data-film-text]")) {
    const box = el.getBoundingClientRect();
    if (!box.width) continue;   // hidden: done when it shows
    const ox = (box.left + box.width / 2) / w - 0.5, oy = 0.5 - (box.top + box.height / 2) / h;
    const r2 = ((ox * aspect) ** 2 + oy * oy) / (across * across) * 4;
    // In pixels: the lens's shift in uv is off * strength * r2 * 2
    const dx = ox * strength * r2 * 2 * w, dy = -oy * strength * r2 * 2 * h;
    const size = Math.hypot(dx, dy);
    const value = size < 0.3 ? "0 0 0 transparent"
      : `${(-dx).toFixed(2)}px ${(-dy).toFixed(2)}px ${size.toFixed(2)}px rgb(40 120 255 / 0.45), ` +
        `${dx.toFixed(2)}px ${dy.toFixed(2)}px ${size.toFixed(2)}px rgb(255 60 40 / 0.45)`;
    if (fringeShown.get(el) === value) continue;
    fringeShown.set(el, value);
    el.style.setProperty("--film-fringe", value);
  }
}

export function createFilmUi() {
  const root = document.documentElement.style;
  const tiles = { mono: noiseTile(false), colour: noiseTile(true) };
  const shown = new Map<string, string>();
  const set = (name: string, value: string) => {
    if (shown.get(name) === value) return;
    shown.set(name, value);
    root.setProperty(name, value);
  };
  const px = (n: number) => `${n.toFixed(2)}px`;
  const alpha = (hex: string, a: number) => `color-mix(in srgb, ${hex} ${Math.round(Math.min(1, a) * 100)}%, transparent)`;

  /** Matches the page to the film as last drawn. */
  return function update(film: Film) {
    const s = film.settings, w = innerWidth, h = innerHeight;
    // Each effect, scaled to the share of the look the text takes on
    const k = Math.min(1, Math.max(0, CONFIG.film.onText));
    set("--film-ink", `color-mix(in srgb, ${s.whiteTint} ${Math.round(k * 100)}%, #f4f6f8)`);
    set("--film-black", `color-mix(in srgb, ${s.shadowTint} ${Math.round(k * 100)}%, #000)`);
    set("--film-mono", (s.monochrome * k).toFixed(3));
    set("--film-blur", px(s.softness * 0.4 * k));
    set("--film-flicker", s.flicker > 0 ? (1 + (film.flicker - 1) * k).toFixed(3) : "1");

    // Text shadows: fringes, bleed and smear trail sideways, bloom glows round
    const shadows: string[] = [];
    if (s.colourBleed * k > 0) shadows.push(`${px(s.colourBleed * 0.6 * k)} 0 ${px(s.colourBleed * 0.5 * k)} ${alpha(s.whiteTint, 0.45 * k)}`);
    if (s.smear * k > 0) shadows.push(`${px(s.smear * 0.5 * k)} 0 ${px(s.smear * 0.4 * k)} ${alpha(s.whiteTint, 0.55 * k)}`);
    if (s.bloom * k > 0) shadows.push(`0 0 ${(s.bloom * 0.6 * k).toFixed(2)}em ${alpha(s.bloomTint, s.bloom * 1.2 * k)}`);
    set("--film-shadow", shadows.length ? shadows.join(", ") : "0 0 0 transparent");
    fringes(s.chromaticAberration * k, w, h);

    // Grain moves every film frame; scan lines stay put, a set number down the screen
    // Grain or scan lines show the copy; without either it stays clear
    set("--film-grain", (Math.min(0.9, s.grain * 5 + (s.scanLines > 0 ? 0.6 : 0)) * k).toFixed(3));
    set("--film-noise", s.grainColour > 0.3 ? tiles.colour : tiles.mono);
    set("--film-noise-size", px(128 * Math.max(1, s.grainSize)));
    const seed = Math.sin(film.frame * 78.233) * 43758.5453;
    const r = seed - Math.floor(seed);
    set("--film-noise-at", s.grain > 0 ? `${px(r * 128)} ${px(((r * 7.31) % 1) * 128)}` : "0 0");
    set("--film-scan", String(Math.min(1, s.scanLines)));
    set("--film-scan-period", px(h / Math.max(10, s.scanLineCount)));

    // The frame's wander: the picture moves the opposite way to the gate offset
    const jitter = s.tracking > 0 ? (r - 0.5) * s.tracking * 0.004 * w : 0;
    set("--film-x", px((-film.weaveX * w + jitter) * k));
    set("--film-y", px(film.weaveY * h * k));
  };
}

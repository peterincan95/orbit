// The title card: the title and the copyright notice as if printed on film, apart from
// the globe's own film look. Grain (fresh every film frame) fills the letters, over a red
// halation round them, a soft bloom and a shadow. The whole card can flicker and wander in
// the gate (weave), and dust flecks the odd frame. Settings in CONFIG.title.
//
// The glows are text shadows, drawn once, and the grain is a tile drawn once and moved
// about, clipped to a copy of the letters. Keep it that way: an SVG filter with fresh noise
// each frame is redrawn on the CPU in Safari, which is too slow at an iPad's size.
import { CONFIG } from "../config.js";

const SVG = "http://www.w3.org/2000/svg";

const make = <K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string | number> = {}) => {
  const element = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
  return element;
};

/** Smooth wander: a few sines at unrelated rates and random phases, -1 to 1. */
function wander() {
  const parts = [0.7, 1.9, 4.3].map((rate, i) => ({ rate, phase: Math.random() * 7, weight: [0.6, 0.3, 0.1][i] }));
  return (t: number) => parts.reduce((sum, p) => sum + Math.sin(t * p.rate * Math.PI * 2 + p.phase) * p.weight, 0);
}

/** How wide the grain's tile is, in CSS pixels */
const TILE = 128;

/** A tile of the title's colour with film grain in it, as an image URL: two octaves of
 * smooth noise, averaged over three channels so it gathers round the middle. */
function grainTile(color: string, grain: number, grainSize: number, ratio: number) {
  const size = Math.round(TILE * ratio), canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const context = canvas.getContext("2d")!;
  context.fillStyle = color;
  context.fillRect(0, 0, size, size);
  const image = context.getImageData(0, 0, size, size), data = image.data;
  const noise = new Float32Array(size * size);
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  for (let layer = 0; layer < 6; layer++) {
    const octave = layer % 2 + 1;
    // Whole cells across the tile, so it repeats without a seam
    const cells = Math.max(1, Math.round(TILE * 0.9 / Math.max(0.3, grainSize))) * octave;
    const gx = new Float32Array(cells * cells), gy = new Float32Array(cells * cells);
    for (let i = 0; i < gx.length; i++) {
      const angle = Math.random() * Math.PI * 2;
      gx[i] = Math.cos(angle);
      gy[i] = Math.sin(angle);
    }
    for (let y = 0; y < size; y++) {
      const v = (y + 0.5) / size * cells, y0 = Math.floor(v), fy = v - y0, wy = fade(fy);
      const top = y0 * cells, bottom = (y0 + 1) % cells * cells;
      for (let x = 0; x < size; x++) {
        const u = (x + 0.5) / size * cells, x0 = Math.floor(u), fx = u - x0, wx = fade(fx);
        const x1 = (x0 + 1) % cells;
        const a = gx[top + x0] * fx + gy[top + x0] * fy;
        const b = gx[top + x1] * (fx - 1) + gy[top + x1] * fy;
        const c = gx[bottom + x0] * fx + gy[bottom + x0] * (fy - 1);
        const d = gx[bottom + x1] * (fx - 1) + gy[bottom + x1] * (fy - 1);
        const upper = a + (b - a) * wx, lower = c + (d - c) * wx;
        noise[y * size + x] += (upper + (lower - upper) * wy) / octave / 6;
      }
    }
  }
  for (let i = 0; i < noise.length; i++) {
    for (let k = 0; k < 3; k++) data[i * 4 + k] += noise[i] * grain * 255;
  }
  context.putImageData(image, 0, 0);
  return `url(${canvas.toDataURL()})`;
}

export function createTitleCard(card: HTMLElement) {
  const frame = card.querySelector<HTMLElement>(".title-frame")!;
  const parts = [...card.querySelectorAll<HTMLElement>("[data-title-part]")];
  // Dust: drawn over the card for a frame, then gone
  const dust = make("svg", { class: "title-dust", "aria-hidden": "true" });
  frame.append(dust);

  const weaveX = wander(), weaveY = wander(), flick = wander();

  let tile = "";
  /** Applies the colour, weight, glows and grain. */
  function apply() {
    const t = CONFIG.title, ratio = Math.min(2, devicePixelRatio || 1);
    const alpha = (color: string, a: number) => `color-mix(in srgb, ${color} ${Math.min(1, a) * 100}%, transparent)`;
    card.style.setProperty("--title-color", t.color);
    card.style.setProperty("--title-weight", String(t.weight));
    // In ems, so they follow the text's size. Halation: light scattered back through the film
    // base, a red glow hugging the letters. Bloom: a wide, faint glow in their own colour.
    // Then a shadow, so they hold over the bright horizon
    card.style.setProperty("--title-glow", [
      `0 0 ${t.halationSize * 2}em ${alpha(t.halationColor, t.halation)}`,
      `0 0 0.7em ${alpha(t.color, t.bloom)}`,
      "0 0.03em 0.12em rgb(0 0 0 / 0.55)",
    ].join(", "));
    // The tile only when something in it has changed (this also runs on every resize)
    const key = [t.color, t.grain, t.grainSize, ratio].join();
    if (key !== tile) {
      tile = key;
      card.style.setProperty("--title-grain", grainTile(t.color, t.grain, t.grainSize, ratio));
      card.style.setProperty("--title-grain-size", `${TILE}px`);
    }
  }

  function scatterDust(w: number, h: number) {
    dust.replaceChildren();
    if (Math.random() > CONFIG.title.dust) return;
    const unit = h / 1080;
    const count = 1 + Math.floor(Math.random() * 3);
    for (let i = 0; i < count; i++) {
      const x = Math.random() * w, y = Math.random() * h;
      // Dust on the negative prints light; on the print itself, dark
      const light = Math.random() < 0.6;
      const fill = light ? "#fff6dc" : "#000";
      if (Math.random() < 0.12) {
        // A hair: a thin curl
        const length = (20 + Math.random() * 60) * unit;
        const a = Math.random() * Math.PI * 2;
        const ex = x + Math.cos(a) * length, ey = y + Math.sin(a) * length;
        const cx = (x + ex) / 2 + (Math.random() - 0.5) * length, cy = (y + ey) / 2 + (Math.random() - 0.5) * length;
        dust.append(make("path", {
          d: `M${x} ${y} Q${cx} ${cy} ${ex} ${ey}`, fill: "none", stroke: fill,
          "stroke-width": 1.2 * unit, opacity: 0.5 + Math.random() * 0.3,
        }));
      } else {
        const r = (1 + Math.random() * 3.5) * unit;
        dust.append(make("ellipse", {
          cx: x, cy: y, rx: r, ry: r * (0.4 + Math.random() * 0.6),
          transform: `rotate(${Math.random() * 180} ${x} ${y})`, fill, opacity: 0.45 + Math.random() * 0.45,
        }));
      }
    }
  }

  let running = 0, last = -1;
  function tick(now: number) {
    const t = CONFIG.title, seconds = now / 1000;
    // Only while it shows, and only on a new film frame
    const film = Math.floor(seconds * t.fps);
    if (film !== last) {
      last = film;
      const h = innerHeight, w = innerWidth;
      // Gate weave: a slow wander, and a little per-frame jitter in registration
      const jitter = () => (Math.random() - 0.5) * 0.35;
      const x = (weaveX(seconds) * 0.6 + jitter()) * t.weave * h;
      const y = (weaveY(seconds) + jitter()) * t.weave * h;
      frame.style.translate = `${x.toFixed(2)}px ${y.toFixed(2)}px`;
      // Flicker: a slow pulse and frame-to-frame unevenness
      const brightness = 1 + (flick(seconds * 3) * 0.5 + (Math.random() - 0.5)) * t.flicker;
      frame.style.filter = t.flicker > 0 ? `brightness(${brightness.toFixed(3)})` : "";
      // Fresh grain: the tile somewhere else, for each line of text
      const at = () => `${Math.floor(Math.random() * TILE)}px`;
      for (const part of parts) part.style.setProperty("--title-grain-at", `${at()} ${at()}`);
      scatterDust(w, h);
    }
    running = requestAnimationFrame(tick);
  }

  const stop = () => {
    cancelAnimationFrame(running);
    running = 0;
    dust.replaceChildren();
    // Hidden, its layers take no memory
    card.style.visibility = "hidden";
  };

  addEventListener("resize", apply);
  apply();
  stop();
  return {
    apply,
    /** Runs the frame effects: from the title coming in till it's gone. */
    start() {
      card.style.visibility = "";
      if (!running) running = requestAnimationFrame(tick);
    },
    stop,
    /** Shows the card for a moment, for tuning its look in the dev editor */
    preview() {
      this.start();
      card.style.transitionDuration = "0.4s";
      card.style.opacity = "1";
      clearTimeout(previewing);
      previewing = setTimeout(() => {
        card.style.transitionDuration = "1s";
        card.style.opacity = "0";
        setTimeout(() => { if (card.style.opacity === "0") stop(); }, 1100);
      }, 5000);
    },
  };
}
let previewing: ReturnType<typeof setTimeout> | undefined;

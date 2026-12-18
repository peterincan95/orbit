// The title card: the title and the copyright notice as if printed on film, apart from
// the globe's own film look. Each runs through an SVG filter that adds grain (fresh every film frame), a red halation round the bright letters,
// a soft bloom and a flicker. The whole card wanders in the gate (weave), and dust
// flecks the odd frame. Settings in CONFIG.title.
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

/** One filter, for text at one size: its blurs and grain are set from the font size. */
function filmFilter(id: string) {
  const filter = make("filter", { id, x: "-25%", y: "-80%", width: "150%", height: "260%", "color-interpolation-filters": "sRGB" });
  // (No displacement for rough edges: Chrome draws big filters in tiles, and a
  // displacement map steps by a pixel where tiles meet)
  const ink = make("feOffset", { in: "SourceGraphic", result: "ink" });
  // Grain: grey noise added to the letters, kept inside them
  const grainNoise = make("feTurbulence", { type: "fractalNoise", numOctaves: 2, result: "noise" });
  const grey = make("feColorMatrix", {
    in: "noise", type: "matrix", result: "grey",
    values: "0.33 0.33 0.33 0 0  0.33 0.33 0.33 0 0  0.33 0.33 0.33 0 0  0 0 0 0 1",
  });
  const grainy = make("feComposite", { in: "ink", in2: "grey", operator: "arithmetic", k1: 0, k2: 1, result: "grainy" });
  const text = make("feComposite", { in: "grainy", in2: "ink", operator: "in", result: "text" });
  // A shadow under the letters, so they hold over the bright horizon
  const shadowBlur = make("feGaussianBlur", { in: "SourceAlpha", result: "shadowSoft" });
  const shadowMove = make("feOffset", { in: "shadowSoft", result: "shadowAt" });
  const shadow = make("feColorMatrix", { in: "shadowAt", type: "matrix", result: "shadow" });
  // Halation: light scattered back through the film base, a red glow hugging the letters
  const haloBlur = make("feGaussianBlur", { in: "ink", result: "haloSoft" });
  const haloColour = make("feFlood", { result: "haloColour" });
  const halo = make("feComposite", { in: "haloColour", in2: "haloSoft", operator: "in", result: "halo" });
  // Bloom: a wide, faint glow in the letters' own colour
  const bloomBlur = make("feGaussianBlur", { in: "ink", result: "bloomSoft" });
  const bloom = make("feColorMatrix", { in: "bloomSoft", type: "matrix", result: "bloom" });
  const merge = make("feMerge", { result: "card" });
  for (const name of ["shadow", "bloom", "halo", "text"]) merge.append(make("feMergeNode", { in: name }));
  // Flicker: the whole print a touch brighter or darker each frame
  const flicker = make("feComponentTransfer", { in: "card" });
  const channels = ["feFuncR", "feFuncG", "feFuncB"].map((tag) => make(tag as "feFuncR", { type: "linear", slope: 1 }));
  flicker.append(...channels);
  filter.append(ink, grainNoise, grey, grainy, text, shadowBlur, shadowMove, shadow,
    haloBlur, haloColour, halo, bloomBlur, bloom, merge, flicker);

  return {
    filter,
    /** Sizes and strengths for text of this many pixels */
    set(fontPx: number) {
      const t = CONFIG.title;
      grainNoise.setAttribute("baseFrequency", String(0.9 / Math.max(0.3, t.grainSize)));
      grainy.setAttribute("k3", String(t.grain));
      grainy.setAttribute("k4", String(-t.grain / 2));
      shadowBlur.setAttribute("stdDeviation", String(fontPx * 0.06));
      shadowMove.setAttribute("dy", String(fontPx * 0.03));
      shadow.setAttribute("values", "0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 0.55 0");
      haloBlur.setAttribute("stdDeviation", String(fontPx * t.halationSize));
      haloColour.setAttribute("flood-color", t.halationColor);
      haloColour.setAttribute("flood-opacity", String(Math.min(1, t.halation)));
      bloomBlur.setAttribute("stdDeviation", String(fontPx * 0.35));
      bloom.setAttribute("values", `1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 ${t.bloom} 0`);
    },
    /** A new film frame: fresh grain and this frame's brightness */
    frame(seed: number, brightness: number) {
      grainNoise.setAttribute("seed", String(seed));
      for (const channel of channels) channel.setAttribute("slope", brightness.toFixed(3));
    },
  };
}

export function createTitleCard(card: HTMLElement) {
  const frame = card.querySelector<HTMLElement>(".title-frame")!;
  const parts = [...card.querySelectorAll<HTMLElement>("[data-title-part]")];
  const defs = make("svg", { width: 0, height: 0, "aria-hidden": "true" });
  defs.style.position = "absolute";
  const filters = parts.map((part, i) => {
    const f = filmFilter(`title-film-${i}`);
    defs.append(f.filter);
    part.style.filter = `url(#title-film-${i})`;
    return f;
  });
  card.prepend(defs);
  // Dust: drawn over the card for a frame, then gone
  const dust = make("svg", { class: "title-dust", "aria-hidden": "true" });
  frame.append(dust);

  const weaveX = wander(), weaveY = wander(), flick = wander();

  /** Applies the colour, weight and filter sizes. */
  function apply() {
    const t = CONFIG.title;
    card.style.setProperty("--title-color", t.color);
    card.style.setProperty("--title-weight", String(t.weight));
    parts.forEach((part, i) => filters[i].set(parseFloat(getComputedStyle(part).fontSize) || 16));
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

  let running = 0, last = -1, seed = 1;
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
      seed = (seed * 48271) % 2147483647;
      for (const f of filters) f.frame(seed % 10000, brightness);
      scatterDust(w, h);
    }
    running = requestAnimationFrame(tick);
  }

  const stop = () => {
    cancelAnimationFrame(running);
    running = 0;
    dust.replaceChildren();
  };

  addEventListener("resize", apply);
  apply();
  return {
    apply,
    /** Runs the frame effects: from the title coming in till it's gone. */
    start() {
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

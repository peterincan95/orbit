import { CONFIG } from "./config.js";
import { createGlobe } from "./globe";
import { createHumidity } from "./layers/humidity";
import { STRINGS } from "./strings.js";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("globe");
const slider = $<HTMLInputElement>("sun");
const readout = $<HTMLOutputElement>("sun-time");
const notice = $("notice");
const playback = $("playback");
const play = $<HTMLButtonElement>("play");
const dataTime = $<HTMLOutputElement>("data-time");

$("sun-control").addEventListener("submit", (event) => event.preventDefault());

function applyStrings() {
  document.title = STRINGS.title;
  canvas.setAttribute("aria-label", STRINGS.globeLabel);
  for (const element of document.querySelectorAll<HTMLElement>("[data-copy]")) {
    const value = element.dataset.copy!.split(".").reduce<unknown>((at, key) => (at as Record<string, unknown>)[key], STRINGS);
    element.textContent = String(value);
  }
}

function start() {
  const globe = createGlobe(canvas);

  const showTime = () => {
    readout.textContent = STRINGS.sun.time.replace("{time}", globe.time.toISOString().slice(11, 16));
    slider.setAttribute("aria-valuetext", readout.textContent);
  };
  const showSlider = () => {
    slider.value = String(globe.time.getUTCHours() + globe.time.getUTCMinutes() / 60);
    showTime();
  };
  slider.addEventListener("input", () => {
    globe.setHour(slider.valueAsNumber);
    showTime();
  });

  // ---- Humidity, played as a loop ----
  const humidity = createHumidity(globe);
  let hour = 0;   // frames from the first, fractional
  let shownHour = -1;
  const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  const showPlayback = () => {
    const meta = humidity.meta;
    play.setAttribute("aria-pressed", String(CONFIG.playback.playing));
    play.setAttribute("aria-label", CONFIG.playback.playing ? STRINGS.playback.pause : STRINGS.playback.play);
    if (!meta) return;
    const whole = Math.floor(hour) % meta.frames;
    if (whole === shownHour) return;
    shownHour = whole;
    const time = new Date(meta.times[whole]);
    dataTime.value = STRINGS.playback.time
      .replace("{date}", dateFormat.format(time))
      .replace("{time}", time.toISOString().slice(11, 16));
  };
  play.addEventListener("click", () => {
    CONFIG.playback.playing = !CONFIG.playback.playing;
    showPlayback();
    globe.wake();
  });
  globe.animate((_, dt) => {
    const meta = humidity.meta;
    if (!meta) return false;
    const { playing, speed, sunFollowsData } = CONFIG.playback;
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (playing && !calm) hour = (hour + dt * speed) % meta.frames;
    globe.raster.setTime(hour);
    if (sunFollowsData) {
      const first = Date.parse(meta.times[0]);
      globe.setTime(new Date(first + hour * 3600000));
      showSlider();
    }
    showPlayback();
    return playing && !calm && CONFIG.humidity.visible;
  });
  humidity.load().then(() => {
    playback.hidden = false;
    showPlayback();
  }).catch((error) => console.error(error));

  // The slider moves the sun until the config's own time changes
  let configTime = CONFIG.sun.time;
  const refresh = () => {
    applyStrings();
    if (CONFIG.sun.time !== configTime) {
      configTime = CONFIG.sun.time;
      globe.setTime(new Date(configTime));
      showSlider();
    } else showTime();
    shownHour = -1;
    showPlayback();
    humidity.refresh();
    globe.refresh();
  };

  showSlider();
  globe.load().catch((error) => {
    console.error(error);
    notice.textContent = STRINGS.loadError;
    notice.hidden = false;
  });

  if (import.meta.env.DEV) {
    Object.assign(window, { __globe: globe, __config: CONFIG, __humidity: humidity });
    // @ts-ignore: carto-dev-editor is a local JS package without types
    Promise.all([import("carto-dev-editor"), import("./editor-fields")]).then(([{ editor }, { editorFields }]) => {
      editor.register("settings", {
        refresh,
        fields: editorFields(),
        main: [
          "CONFIG.sun.time", "CONFIG.sun.intensity",
          "CONFIG.land.brightness", "CONFIG.land.relief",
          "CONFIG.ocean.deepColor", "CONFIG.ocean.shallowColor", "CONFIG.ocean.glint", "CONFIG.ocean.roughness",
          "CONFIG.clouds.opacity", "CONFIG.clouds.coverage", "CONFIG.clouds.shadow",
          "CONFIG.night.lightsColor", "CONFIG.night.lightsBrightness", "CONFIG.night.ambient", "CONFIG.night.switchVariation",
          "CONFIG.atmosphere.density", "CONFIG.atmosphere.thickness", "CONFIG.atmosphere.rayleighColor",
          "CONFIG.borders.visible", "CONFIG.stars.brightness",
          "CONFIG.playback.speed", "CONFIG.playback.sunFollowsData",
          "CONFIG.lens.exposure", "CONFIG.lens.bloom", "CONFIG.lens.chromaticAberration", "CONFIG.lens.vignette", "CONFIG.lens.motionBlur",
        ],
        camera: {
          label: "Start view",
          get: () => ({
            "CONFIG.view.longitude": Number(globe.controls.lon.toFixed(2)),
            "CONFIG.view.latitude": Number(globe.controls.lat.toFixed(2)),
            "CONFIG.view.zoom": Number(globe.controls.zoom.toFixed(3)),
            "CONFIG.view.panX": Number(globe.controls.pan.x.toFixed(3)),
            "CONFIG.view.panY": Number(globe.controls.pan.y.toFixed(3)),
          }),
        },
      });
      editor.register("symbology", {
        refresh,
        layers: [{
          id: "humidity",
          label: STRINGS.humidity.label,
          geometry: "polygon",
          node: CONFIG.humidity,
          visible: { get: () => humidity.shown, set: (on: boolean) => { humidity.shown = on; } },
          props: {
            colormap: { type: "colormap" },
            rampMin: { type: "number", min: 0, max: 80, step: 0.5, unit: "kg/m²" },
            rampMax: { type: "number", min: 0, max: 80, step: 0.5, unit: "kg/m²" },
            scale: { type: "scale" },
            opacity: { type: "opacity" },
            transparentBelow: { type: "number", min: 0, max: 1, step: 0.01 },
            opaqueAbove: { type: "number", min: 0, max: 1, step: 0.01 },
            height: { type: "number", min: 0, max: 0.02, step: 0.0001 },
            glow: { type: "number", min: 0, max: 1, step: 0.01 },
          },
          own: ["colormap", "rampMin", "rampMax", "scale", "opacity", "transparentBelow", "opaqueAbove", "height", "glow"],
        }],
      });
      editor.register("performance", {
        stats: () => {
          const s = globe.stats();
          return {
            "Canvas": `${s.width} × ${s.height}`,
            "Resolution": `${Math.round(s.scale * 100)}%`,
            "Draw calls": s.drawCalls,
            "Frame, CPU": `${s.frameMs.toFixed(1)} ms`,
            "Texture memory": `${s.textureMB.toFixed(0)} MB`,
            "Detail tiles": s.detail ? "loaded" : "loading",
            "Humidity frames": humidity.meta?.frames ?? "loading",
          };
        },
      });
    });
  }
}

applyStrings();
try {
  start();
} catch (error) {
  console.error(error);
  notice.textContent = STRINGS.noWebGL;
  notice.hidden = false;
}

import { CONFIG } from "./config.js";
import { createGlobe } from "./globe";
import { STRINGS } from "./strings.js";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("globe");
const slider = $<HTMLInputElement>("sun");
const readout = $<HTMLOutputElement>("sun-time");
const notice = $("notice");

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

  // The slider moves the sun until the config's own time changes
  let configTime = CONFIG.sun.time;
  const refresh = () => {
    applyStrings();
    if (CONFIG.sun.time !== configTime) {
      configTime = CONFIG.sun.time;
      globe.setTime(new Date(configTime));
      showSlider();
    } else showTime();
    globe.refresh();
  };

  showSlider();
  globe.load().catch((error) => {
    console.error(error);
    notice.textContent = STRINGS.loadError;
    notice.hidden = false;
  });

  if (import.meta.env.DEV) {
    Object.assign(window, { __globe: globe, __config: CONFIG });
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
          "CONFIG.night.lightsColor", "CONFIG.night.lightsBrightness", "CONFIG.night.ambient",
          "CONFIG.atmosphere.density", "CONFIG.atmosphere.thickness", "CONFIG.atmosphere.rayleighColor",
          "CONFIG.borders.visible", "CONFIG.stars.brightness",
          "CONFIG.lens.exposure", "CONFIG.lens.bloom", "CONFIG.lens.chromaticAberration", "CONFIG.lens.vignette", "CONFIG.lens.motionBlur",
        ],
        camera: {
          label: "Start view",
          get: () => ({
            "CONFIG.view.longitude": Number(globe.controls.lon.toFixed(2)),
            "CONFIG.view.latitude": Number(globe.controls.lat.toFixed(2)),
            "CONFIG.view.zoom": Number(globe.controls.zoom.toFixed(3)),
          }),
        },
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

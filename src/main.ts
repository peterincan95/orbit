import { CONFIG } from "./config.js";
import { createGlobe } from "./globe";
import { FILMS } from "./globe/lens";
import { createWeather, WEATHER, type WeatherId } from "./layers/weather";
import { STRINGS } from "./strings.js";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("globe");
const slider = $<HTMLInputElement>("sun");
const readout = $<HTMLOutputElement>("sun-time");
const notice = $("notice");
const menu = $<HTMLSelectElement>("weather");
const filmMenu = $<HTMLSelectElement>("film");
const playingRow = $("playing");
const play = $<HTMLButtonElement>("play");
const dataTime = $<HTMLOutputElement>("data-time");

$("sun-control").addEventListener("submit", (event) => event.preventDefault());

const views = $("views");
const viewButtons = [...views.querySelectorAll<HTMLButtonElement>("[data-view]")];

function applyStrings() {
  document.title = STRINGS.title;
  // Each film look's name is one of its settings
  const films = CONFIG.film as unknown as Record<string, { name?: string }>;
  for (const option of $<HTMLSelectElement>("film").options) {
    if (option.value !== "none") option.textContent = films[option.value]?.name ?? option.value;
  }
  canvas.setAttribute("aria-label", STRINGS.globeLabel);
  for (const element of document.querySelectorAll<HTMLElement>("[data-copy]")) {
    const value = element.dataset.copy!.split(".").reduce<unknown>((at, key) => (at as Record<string, unknown>)[key], STRINGS);
    element.textContent = String(value);
  }
  views.setAttribute("aria-label", STRINGS.view.label);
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

  // ---- Film look: replaces every lens setting ----
  filmMenu.addEventListener("change", () => {
    CONFIG.film.look = filmMenu.value;
    globe.refresh();
  });
  filmMenu.value = CONFIG.film.look;

  // ---- Globe or horizon view ----
  const showView = () => {
    for (const button of viewButtons) button.setAttribute("aria-checked", String(button.dataset.view === globe.controls.mode));
  };
  for (const button of viewButtons) {
    button.addEventListener("click", () => {
      globe.controls.setMode(button.dataset.view === "horizon" ? "horizon" : "globe");
      showView();
    });
  }
  showView();

  // ---- Weather, one variable at a time, played as a loop ----
  const weather = createWeather(globe);
  let hour = 0;   // frames from the first, fractional
  let shownHour = -1;
  const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  const showPlayback = () => {
    const meta = weather.meta;
    playingRow.hidden = !meta;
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
  const choose = (value: string) => {
    const id = (WEATHER as readonly string[]).includes(value) ? (value as WeatherId) : null;
    menu.value = id ?? "none";
    shownHour = -1;
    weather.show(id).then(showPlayback).catch((error) => console.error(error));
    showPlayback();
  };
  menu.addEventListener("change", () => choose(menu.value));
  play.addEventListener("click", () => {
    CONFIG.playback.playing = !CONFIG.playback.playing;
    showPlayback();
    globe.wake();
  });
  globe.animate((_, dt) => {
    const meta = weather.meta;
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
    return playing && !calm;
  });
  choose(CONFIG.weather.show);

  /** The same UTC time of day on another day of the year. */
  const onDay = (time: Date, day: number) => {
    const next = new Date(time);
    next.setUTCMonth(0, Math.round(Math.min(366, Math.max(1, day))));
    return next;
  };
  const dayOf = (time: Date) => Math.floor((time.getTime() - Date.UTC(time.getUTCFullYear(), 0, 1)) / 86400000) + 1;

  // The slider moves the sun until the config's own time changes
  let configTime = CONFIG.sun.time;
  let configDay = CONFIG.sun.dayOfYear;
  let configMode = CONFIG.view.mode;
  let configWeather = CONFIG.weather.show;
  const refresh = () => {
    applyStrings();
    if (CONFIG.sun.time !== configTime) {
      // A new time sets the day too
      configTime = CONFIG.sun.time;
      globe.setTime(new Date(configTime));
      CONFIG.sun.dayOfYear = configDay = dayOf(globe.time);
      showSlider();
    } else if (CONFIG.sun.dayOfYear !== configDay) {
      configDay = CONFIG.sun.dayOfYear;
      globe.setTime(onDay(globe.time, configDay));
      showSlider();
    } else showTime();
    if (CONFIG.weather.show !== configWeather) {
      configWeather = CONFIG.weather.show;
      choose(configWeather);
    }
    if (CONFIG.view.mode !== configMode) {
      configMode = CONFIG.view.mode;
      globe.controls.setMode(configMode === "horizon" ? "horizon" : "globe");
      showView();
    }
    filmMenu.value = CONFIG.film.look;
    shownHour = -1;
    showPlayback();
    weather.refresh();
    globe.refresh();
  };

  globe.setTime(onDay(globe.time, CONFIG.sun.dayOfYear));
  showSlider();
  globe.load().catch((error) => {
    console.error(error);
    notice.textContent = STRINGS.loadError;
    notice.hidden = false;
  });

  if (import.meta.env.DEV) {
    Object.assign(window, { __globe: globe, __config: CONFIG, __weather: weather });
    // @ts-ignore: carto-dev-editor is a local JS package without types
    Promise.all([import("carto-dev-editor"), import("./editor-fields")]).then(([{ editor }, { editorFields }]) => {
      editor.register("settings", {
        refresh,
        fields: editorFields(),
        main: [
          "CONFIG.view.mode", "CONFIG.horizon.position", "CONFIG.horizon.curved", "CONFIG.horizon.flat",
          "CONFIG.sun.time", "CONFIG.sun.dayOfYear", "CONFIG.sun.visible", "CONFIG.sun.intensity",
          "CONFIG.land.brightness", "CONFIG.land.relief",
          "CONFIG.ocean.deepColor", "CONFIG.ocean.shallowColor", "CONFIG.ocean.glint", "CONFIG.ocean.roughness",
          "CONFIG.clouds.opacity", "CONFIG.clouds.coverage", "CONFIG.clouds.shadow",
          "CONFIG.night.lightsColor", "CONFIG.night.lightsBrightness", "CONFIG.night.ambient", "CONFIG.night.switchVariation",
          "CONFIG.atmosphere.density", "CONFIG.atmosphere.thickness", "CONFIG.atmosphere.rayleighColor",
          "CONFIG.borders.visible", "CONFIG.stars.brightness",
          "CONFIG.weather.show", "CONFIG.playback.speed", "CONFIG.playback.sunFollowsData",
          "CONFIG.film.look", ...FILMS.map((film) => `CONFIG.film.${film}.name`), "CONFIG.lens.exposure", "CONFIG.lens.bloom", "CONFIG.lens.chromaticAberration", "CONFIG.lens.vignette", "CONFIG.lens.motionBlur",
        ],
        camera: {
          label: "Start view",
          get: () => ({
            "CONFIG.view.longitude": Number(globe.controls.lon.toFixed(2)),
            "CONFIG.view.latitude": Number(globe.controls.lat.toFixed(2)),
            "CONFIG.view.zoom": Number(globe.controls.zoom.toFixed(3)),
            "CONFIG.view.mode": globe.controls.mode,
            "CONFIG.horizon.zoom": Number(globe.controls.horizonZoom.toFixed(3)),
            "CONFIG.horizon.heading": Number(globe.controls.heading.toFixed(1)),
          }),
        },
      });
      // One Symbology layer per variable, all with the same properties
      const units: Record<WeatherId, string> = { humidity: "kg/m²", temperature: "°C", wind: "m/s" };
      const limits: Record<WeatherId, [number, number]> = { humidity: [0, 80], temperature: [-70, 50], wind: [0, 40] };
      editor.register("symbology", {
        refresh,
        layers: WEATHER.map((id) => ({
          id,
          label: STRINGS.weather[id],
          geometry: "polygon",
          node: CONFIG[id],
          visible: { get: () => weather.isShown(id), set: (on: boolean) => weather.setShown(id, on) },
          props: {
            colormap: { type: "colormap" },
            rampMin: { type: "number", min: limits[id][0], max: limits[id][1], step: 0.5, unit: units[id] },
            rampMax: { type: "number", min: limits[id][0], max: limits[id][1], step: 0.5, unit: units[id] },
            scale: { type: "scale" },
            opacity: { type: "opacity" },
            transparentBelow: { type: "number", min: 0, max: 1, step: 0.01 },
            opaqueAbove: { type: "number", min: 0, max: 1, step: 0.01 },
            height: { type: "number", min: 0, max: 0.02, step: 0.0001 },
            glow: { type: "number", min: 0, max: 1, step: 0.01 },
          },
          own: ["colormap", "rampMin", "rampMax", "scale", "opacity", "transparentBelow", "opaqueAbove", "height", "glow"],
        })),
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
            "Weather frames": weather.meta?.frames ?? "none",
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

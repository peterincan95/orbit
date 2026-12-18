// Orbit: a scenic flight round the Earth. The globe flies itself (CONFIG.orbit);
// the page adds the opening and the menu.
import { CONFIG } from "./config.js";
import { createGlobe } from "./globe";
import { FILMS } from "./globe/lens";
import { createWeather, WEATHER, type WeatherId } from "./layers/weather";
import { STRINGS } from "./strings.js";
import { createFilmUi, markFilmText } from "./ui/film";
import { playIntro } from "./ui/intro";
import { createMenu } from "./ui/menu";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("globe");
const notice = $("notice");
const nav = $("menu");

function applyStrings() {
  document.title = STRINGS.title;
  // Where the horizon sits, for the title
  document.documentElement.style.setProperty("--horizon", String(CONFIG.horizon.position));
  canvas.setAttribute("aria-label", STRINGS.globeLabel);
  nav.setAttribute("aria-label", STRINGS.menu.label);
  $("restart").setAttribute("aria-label", STRINGS.restart);
  $("restart").title = STRINGS.restart;
  for (const element of document.querySelectorAll<HTMLElement>("[data-copy]")) {
    const value = element.dataset.copy!.split(".").reduce<unknown>((at, key) => (at as Record<string, unknown>)[key], STRINGS);
    element.textContent = String(value);
  }
}

function start() {
  const globe = createGlobe(canvas);
  const menu = createMenu(nav);

  // ---- Look: the film looks, each replacing every lens setting ----
  const films = CONFIG.film as unknown as Record<string, { name?: string }>;
  const showLooks = () => menu.setLooks(
    [{ id: "none", name: STRINGS.film.none }, ...FILMS.map((id) => ({ id, name: films[id]?.name ?? id }))],
    CONFIG.film.look,
    (id) => {
      CONFIG.film.look = id;
      globe.refresh();
    },
  );
  showLooks();
  markFilmText();
  // The menu and title take on the look as it's drawn, blends and flicker included
  const filmUi = createFilmUi();
  globe.animate(() => {
    filmUi(globe.film());
    return false;
  });

  // ---- Weather data: not in the menu yet, but shown by CONFIG.weather.show ----
  const weather = createWeather(globe);
  let hour = 0;   // frames from the first, fractional
  globe.animate((_, dt) => {
    const meta = weather.meta;
    if (!meta) return false;
    const { playing, speed, sunFollowsData } = CONFIG.playback;
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (playing && !calm) hour = (hour + dt * speed) % meta.frames;
    globe.raster.setTime(hour);
    if (sunFollowsData) globe.setTime(new Date(Date.parse(meta.times[0]) + hour * 3600000));
    return playing && !calm;
  });
  const showWeather = (value: string) => {
    const id = (WEATHER as readonly string[]).includes(value) ? (value as WeatherId) : null;
    weather.show(id).catch((error) => console.error(error));
  };
  showWeather(CONFIG.weather.show);

  /** The same UTC time of day on another day of the year. */
  const onDay = (time: Date, day: number) => {
    const next = new Date(time);
    next.setUTCMonth(0, Math.round(Math.min(366, Math.max(1, day))));
    return next;
  };
  const dayOf = (time: Date) => Math.floor((time.getTime() - Date.UTC(time.getUTCFullYear(), 0, 1)) / 86400000) + 1;

  let configTime = CONFIG.sun.time;
  let configDay = CONFIG.sun.dayOfYear;
  let configWeather = CONFIG.weather.show;
  // ---- View: the horizon flies the orbit; the globe view hands the globe to the user ----
  let view: "horizon" | "globe" = CONFIG.view.mode === "globe" ? "globe" : "horizon";
  const viewToggle = $("view-toggle");
  const setView = (next: "horizon" | "globe") => {
    view = next;
    // The button offers the other view
    const other = next === "globe" ? "horizon" : "globe";
    viewToggle.dataset.shows = other;
    viewToggle.setAttribute("aria-label", STRINGS.view[other]);
    viewToggle.title = STRINGS.view[other];
    globe.controls.setFree(next === "globe");
    globe.controls.setMode(next);
  };
  viewToggle.addEventListener("click", () => setView(view === "globe" ? "horizon" : "globe"));
  setView(view);

  let configOrbit = JSON.stringify([CONFIG.orbit.longitude, CONFIG.orbit.latitude, CONFIG.orbit.travel]);
  const refresh = () => {
    applyStrings();
    if (CONFIG.sun.time !== configTime) {
      // A new time sets the day too
      configTime = CONFIG.sun.time;
      globe.setTime(new Date(configTime));
      CONFIG.sun.dayOfYear = configDay = dayOf(globe.time);
    } else if (CONFIG.sun.dayOfYear !== configDay) {
      configDay = CONFIG.sun.dayOfYear;
      globe.setTime(onDay(globe.time, configDay));
    }
    if (CONFIG.weather.show !== configWeather) {
      configWeather = CONFIG.weather.show;
      showWeather(configWeather);
    }
    // A new orbit start flies from there
    const orbit = JSON.stringify([CONFIG.orbit.longitude, CONFIG.orbit.latitude, CONFIG.orbit.travel, CONFIG.orbit.sunrise]);
    if (orbit !== configOrbit) {
      configOrbit = orbit;
      globe.controls.restartOrbit();
    }
    globe.controls.setMode(view);
    showLooks();
    markFilmText();
    weather.refresh();
    globe.refresh();
  };

  globe.setTime(onDay(new Date(CONFIG.sun.time), CONFIG.sun.dayOfYear));
  // A reload carries on from where the orbit was, without the title (kept for this tab only,
  // so a new visit starts from the beginning)
  const RESUME = "orbit.resume";
  let resume: { longitude: number; latitude: number; travel: number } | null = null;
  try {
    resume = JSON.parse(sessionStorage.getItem(RESUME) ?? "null");
  } catch {
    resume = null;
  }
  let restarting = false;
  const remember = () => {
    if (restarting) return;
    const now = globe.controls.orbitNow();
    if (now) sessionStorage.setItem(RESUME, JSON.stringify(now));
  };

  // ---- Restart: fades to black and loads again from the beginning, opening and all ----
  // Restart and the view toggle sit in the bottom corners, there while the pointer moves
  const restart = $("restart");
  const corners = [...document.querySelectorAll<HTMLElement>(".corner")];
  const startRestart = () => {
    let idle = 0;
    const show = () => {
      if (restarting) return;
      for (const corner of corners) corner.classList.add("shown");
      clearTimeout(idle);
      idle = window.setTimeout(() => {
        for (const corner of corners) if (!corner.matches(":hover")) corner.classList.remove("shown");
      }, CONFIG.restart.idle * 1000);
    };
    addEventListener("pointermove", show);
    addEventListener("pointerdown", show);   // touch screens: a tap
    for (const corner of corners) corner.addEventListener("pointerleave", show);
    show();
  };
  restart.addEventListener("click", () => {
    restarting = true;
    sessionStorage.removeItem(RESUME);
    restart.classList.remove("shown");
    const veil = $("veil");
    veil.style.transitionDuration = `${CONFIG.restart.fadeToBlack}s`;
    veil.style.opacity = "1";
    setTimeout(() => location.reload(), CONFIG.restart.fadeToBlack * 1000 + 100);
  });

  globe.load()
    .then(() => {
      // From the start (or where it was), whatever time loading took, for this window's shape
      globe.controls.restartOrbit(resume ?? undefined);
      setInterval(remember, 1000);
      addEventListener("pagehide", remember);
      return playIntro($("veil"), $("title"), !!resume);
    })
    .then(() => {
      menu.start();
      startRestart();
    })
    .catch((error) => {
      console.error(error);
      notice.textContent = STRINGS.loadError;
      notice.hidden = false;
      $("veil").style.opacity = "0";
    });

  if (import.meta.env.DEV) {
    Object.assign(window, { __globe: globe, __config: CONFIG, __weather: weather });
    // @ts-ignore: carto-dev-editor is a local JS package without types
    Promise.all([import("carto-dev-editor"), import("./editor-fields")]).then(([{ editor }, { editorFields }]) => {
      editor.register("settings", {
        refresh,
        fields: editorFields(),
        main: [
          "CONFIG.orbit.longitude", "CONFIG.orbit.latitude", "CONFIG.orbit.travel", "CONFIG.orbit.look", "CONFIG.orbit.sunrise", "CONFIG.orbit.speed",
          "CONFIG.intro.fadeFromBlack", "CONFIG.intro.titleDelay", "CONFIG.intro.titleHold", "CONFIG.menu.revealZone",
          "CONFIG.horizon.position", "CONFIG.horizon.zoom", "CONFIG.horizon.curved",
          "CONFIG.sun.time", "CONFIG.sun.dayOfYear", "CONFIG.sun.visible", "CONFIG.sun.intensity",
          "CONFIG.land.brightness", "CONFIG.land.relief", "CONFIG.performance.tileSharpness",
          "CONFIG.ocean.deepColor", "CONFIG.ocean.shallowColor", "CONFIG.ocean.glint", "CONFIG.ocean.roughness",
          "CONFIG.clouds.opacity", "CONFIG.clouds.clearAt", "CONFIG.clouds.solidAt", "CONFIG.clouds.detail", "CONFIG.clouds.hoursPerSecond", "CONFIG.clouds.shadow",
          "CONFIG.lightning.visible", "CONFIG.lightning.rate", "CONFIG.lightning.brightness", "CONFIG.lightning.size",
          "CONFIG.aurora.visible", "CONFIG.aurora.kp", "CONFIG.aurora.brightness", "CONFIG.aurora.speed",
          "CONFIG.night.lightsColor", "CONFIG.night.lightsBrightness", "CONFIG.night.ambient", "CONFIG.night.switchVariation",
          "CONFIG.atmosphere.density", "CONFIG.atmosphere.thickness", "CONFIG.atmosphere.rayleighColor",
          "CONFIG.borders.visible", "CONFIG.stars.brightness",
          "CONFIG.film.look", "CONFIG.film.onText", ...FILMS.map((film) => `CONFIG.film.${film}.name`),
          "CONFIG.lens.exposure", "CONFIG.lens.bloom", "CONFIG.lens.chromaticAberration", "CONFIG.lens.vignette", "CONFIG.lens.motionBlur",
        ],
        camera: {
          label: "Orbit start",
          get: () => {
            const now = globe.controls.orbitNow();
            return now ? {
              "CONFIG.orbit.longitude": Number(now.longitude.toFixed(2)),
              "CONFIG.orbit.latitude": Number(now.latitude.toFixed(2)),
              "CONFIG.orbit.travel": Number(((now.travel + 360) % 360).toFixed(1)),
            } : {};
          },
        },
      });
      // One Symbology layer per weather variable, all with the same properties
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
  $("veil").style.opacity = "0";
}

// Orbit: a scenic flight round the Earth. The globe flies itself (CONFIG.orbit);
// the page adds the opening and the menu.
import { CONFIG } from "./config.js";
import { createGlobe } from "./globe";
import { FILMS } from "./globe/lens";
import { createOceanFires } from "./layers/ocean-fires";
import { STRINGS } from "./strings.js";
import { createFilmUi, markFilmText } from "./ui/film";
import { playIntro } from "./ui/intro";
import { createTitleCard } from "./ui/title-card";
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
  $("menu-toggle").setAttribute("aria-label", STRINGS.menu.label);
  $("restart").setAttribute("aria-label", STRINGS.restart);
  for (const [id, text] of [["orbit-slower", STRINGS.settings.slower], ["orbit-faster", STRINGS.settings.faster]]) {
    $(id).setAttribute("aria-label", text);
    $(id).title = text;
  }
  $("restart").title = STRINGS.restart;
  for (const element of document.querySelectorAll<HTMLElement>("[data-copy]")) {
    const value = element.dataset.copy!.split(".").reduce<unknown>((at, key) => (at as Record<string, unknown>)[key], STRINGS);
    element.textContent = String(value);
  }
}

function start() {
  const globe = createGlobe(canvas);
  const menu = createMenu(nav, $("menu-toggle"));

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

  // ---- Plankton and wildfires: their colours from config (Layers menu) ----
  const oceanFires = createOceanFires(globe);

  /** The same UTC time of day on another day of the year. */
  const onDay = (time: Date, day: number) => {
    const next = new Date(time);
    next.setUTCMonth(0, Math.round(Math.min(366, Math.max(1, day))));
    return next;
  };
  const dayOf = (time: Date) => Math.floor((time.getTime() - Date.UTC(time.getUTCFullYear(), 0, 1)) / 86400000) + 1;

  // ---- The title card, with its own film effects ----
  const titleCard = createTitleCard($("title"));
  let configTitle = JSON.stringify(CONFIG.title);

  // ---- Layers: each checkbox switches one, which fades in or out ----
  const layerBoxes = [...document.querySelectorAll<HTMLInputElement>("#layers-list input[data-layer]")];
  type LayerId = "clouds" | "lightning" | "aurora" | "night" | "wind" | "currents" | "plankton" | "fires";
  const showLayers = () => {
    for (const box of layerBoxes) box.checked = CONFIG[box.dataset.layer as LayerId].visible;
    // Lightning lights the clouds: it can't be on without them
    const lightning = layerBoxes.find((box) => box.dataset.layer === "lightning");
    if (lightning) {
      lightning.disabled = !CONFIG.clouds.visible;
      // Shown off while it can't be on; its own setting is kept for when the clouds come back
      if (lightning.disabled) lightning.checked = false;
    }
  };
  for (const box of layerBoxes) {
    box.addEventListener("change", () => {
      CONFIG[box.dataset.layer as LayerId].visible = box.checked;
      showLayers();
      globe.wake();
    });
  }
  showLayers();

  // ---- Settings: time of day (UTC), moving the sun ----
  const timeOfDay = $("time-of-day") as HTMLInputElement;
  const timeValue = $("time-of-day-value");
  const hourOf = (time: Date) => time.getUTCHours() + time.getUTCMinutes() / 60 + time.getUTCSeconds() / 3600;
  // The hour asked for: the sun eases there (CONFIG.sun.smoothing); null when it's arrived
  let wantedHour: number | null = null;
  const showHour = (hour: number) => {
    const minutes = Math.round(hour * 60) % 1440;
    timeValue.textContent = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")} ${STRINGS.settings.utc}`;
  };
  const showTimeOfDay = () => {
    wantedHour = null;
    const hour = hourOf(globe.time);
    timeOfDay.value = String(hour);
    showHour(hour);
  };
  timeOfDay.addEventListener("input", () => {
    wantedHour = Number(timeOfDay.value);
    showHour(wantedHour);
    globe.wake();
  });
  globe.animate((_seconds, dt) => {
    if (wantedHour === null) return false;
    const hour = hourOf(globe.time);
    const k = 1 - Math.exp(-dt / Math.max(0.01, CONFIG.sun.smoothing));
    const next = Math.abs(wantedHour - hour) < 0.005 ? wantedHour : hour + (wantedHour - hour) * k;
    globe.setHour(next);
    if (next === wantedHour) wantedHour = null;
    return true;
  });

  // ---- Settings: day of the year, moving the sun north and south. Eases a day at a time ----
  const dayOfYear = $("day-of-year") as HTMLInputElement;
  const dayValue = $("day-of-year-value");
  let wantedDay: number | null = null;
  let easedDay = 1;
  const showDate = (day: number) => {
    dayValue.textContent = onDay(globe.time, day).toLocaleDateString(STRINGS.settings.dateLocale, { day: "numeric", month: "short", timeZone: "UTC" });
  };
  const showDayOfYear = () => {
    wantedDay = null;
    easedDay = dayOf(globe.time);
    dayOfYear.value = String(easedDay);
    showDate(easedDay);
  };
  dayOfYear.addEventListener("input", () => {
    wantedDay = Number(dayOfYear.value);
    showDate(wantedDay);
    globe.wake();
  });
  globe.animate((_seconds, dt) => {
    if (wantedDay === null) return false;
    const k = 1 - Math.exp(-dt / Math.max(0.01, CONFIG.sun.smoothing));
    easedDay = Math.abs(wantedDay - easedDay) < 0.5 ? wantedDay : easedDay + (wantedDay - easedDay) * k;
    const day = Math.round(easedDay);
    if (day !== dayOf(globe.time)) globe.setTime(onDay(globe.time, day));
    if (easedDay === wantedDay) wantedDay = null;
    return true;
  });

  // ---- Settings: orbit speed, stepped down and up through CONFIG.orbit.speeds ----
  const slower = $("orbit-slower") as HTMLButtonElement;
  const faster = $("orbit-faster") as HTMLButtonElement;
  const orbitSpeedValue = $("orbit-speed-value");
  /** The step nearest the speed set */
  const speedStep = () => {
    const speeds = CONFIG.orbit.speeds;
    let step = 0;
    speeds.forEach((speed, i) => {
      if (Math.abs(speed - CONFIG.orbit.speed) < Math.abs(speeds[step] - CONFIG.orbit.speed)) step = i;
    });
    return step;
  };
  const showOrbitSpeed = () => {
    const step = speedStep();
    slower.disabled = step <= 0;
    faster.disabled = step >= CONFIG.orbit.speeds.length - 1;
    orbitSpeedValue.textContent = `${CONFIG.orbit.speed}${STRINGS.settings.degreesPerSecond}`;
  };
  const stepSpeed = (by: number) => {
    const speeds = CONFIG.orbit.speeds;
    CONFIG.orbit.speed = speeds[Math.min(speeds.length - 1, Math.max(0, speedStep() + by))] ?? CONFIG.orbit.speed;
    showOrbitSpeed();
    globe.wake();
  };
  slower.addEventListener("click", () => stepSpeed(-1));
  faster.addEventListener("click", () => stepSpeed(1));

  let configTime = CONFIG.sun.time;
  let configDay = CONFIG.sun.dayOfYear;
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

  const orbitKey = () => JSON.stringify([CONFIG.orbit.inclination, CONFIG.orbit.node, CONFIG.orbit.start, CONFIG.orbit.sunrise]);
  let configOrbit = orbitKey();
  const refresh = () => {
    applyStrings();
    // A change to the title card's look shows it for a moment
    const title = JSON.stringify(CONFIG.title);
    if (title !== configTitle) {
      configTitle = title;
      titleCard.apply();
      titleCard.preview();
    }
    showLayers();
    if (CONFIG.sun.time !== configTime) {
      // A new time sets the day too
      configTime = CONFIG.sun.time;
      globe.setTime(new Date(configTime));
      CONFIG.sun.dayOfYear = configDay = dayOf(globe.time);
    } else if (CONFIG.sun.dayOfYear !== configDay) {
      configDay = CONFIG.sun.dayOfYear;
      globe.setTime(onDay(globe.time, configDay));
    }
    showTimeOfDay();
    showDayOfYear();
    showOrbitSpeed();
    // A new path or start flies from there
    const orbit = orbitKey();
    if (orbit !== configOrbit) {
      configOrbit = orbit;
      globe.controls.restartOrbit();
    }
    globe.controls.setMode(view);
    showLooks();
    markFilmText();
    oceanFires.refresh();
    globe.refresh();
  };

  globe.setTime(onDay(new Date(CONFIG.sun.time), CONFIG.sun.dayOfYear));
  showTimeOfDay();
  showDayOfYear();
  showOrbitSpeed();
  // A reload carries on from where the orbit was, without the title (kept for this tab only,
  // so a new visit starts from the beginning)
  const RESUME = "orbit.resume";
  let resume: { position?: number; path?: number[]; hour?: number; day?: number; speed?: number } | null = null;
  try {
    resume = JSON.parse(sessionStorage.getItem(RESUME) ?? "null");
  } catch {
    resume = null;
  }
  let restarting = false;
  const remember = () => {
    if (restarting) return;
    const now = globe.controls.orbitNow();
    const time = globe.time;
    if (now) sessionStorage.setItem(RESUME, JSON.stringify({ ...now, hour: time.getUTCHours() + time.getUTCMinutes() / 60, day: dayOf(time), speed: CONFIG.orbit.speed }));
  };

  // ---- Restart: fades to black and loads again from the beginning, opening and all ----
  // Restart and the view toggle sit in the bottom corners, there while the pointer moves
  const restart = $("restart");
  const corners = [...document.querySelectorAll<HTMLElement>(".corner")];
  const startRestart = () => {
    let idle = 0;
    // Touch screens have no pointer to move: there they stay
    const touch = matchMedia("(hover: none)");
    const show = () => {
      if (restarting) return;
      for (const corner of corners) corner.classList.add("shown");
      clearTimeout(idle);
      if (touch.matches) return;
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
      if (resume?.day != null) {
        globe.setTime(onDay(globe.time, resume.day));
        showDayOfYear();
      }
      if (resume?.hour != null) {
        globe.setHour(resume.hour);
        showTimeOfDay();
      }
      if (resume?.speed != null) {
        CONFIG.orbit.speed = resume.speed;
        // (onto a step, should the steps have changed since)
        CONFIG.orbit.speed = CONFIG.orbit.speeds[speedStep()] ?? CONFIG.orbit.speed;
        showOrbitSpeed();
      }
      // (one saved before the orbit had a fixed path has no position: it starts afresh)
      globe.controls.restartOrbit(resume?.position != null ? { position: resume.position, path: resume.path } : undefined);
      setInterval(remember, 1000);
      addEventListener("pagehide", remember);
      return playIntro($("veil"), $("title"), !!resume, titleCard);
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
    Object.assign(window, { __globe: globe, __config: CONFIG, __oceanFires: oceanFires, __title: titleCard });
    // @ts-ignore: carto-dev-editor is a local JS package without types
    Promise.all([import("carto-dev-editor"), import("./editor-fields")]).then(([{ editor }, { editorFields }]) => {
      editor.register("settings", {
        refresh,
        fields: editorFields(),
        main: [
          "CONFIG.orbit.inclination", "CONFIG.orbit.node", "CONFIG.orbit.start", "CONFIG.orbit.look", "CONFIG.orbit.sunrise", "CONFIG.orbit.speed", "CONFIG.orbit.centre",
          "CONFIG.intro.fadeFromBlack", "CONFIG.intro.titleDelay", "CONFIG.intro.titleHold", "CONFIG.menu.revealZone",
          "CONFIG.title.color", "CONFIG.title.weight", "CONFIG.title.grain", "CONFIG.title.weave", "CONFIG.title.halation", "CONFIG.title.bloom", "CONFIG.title.flicker", "CONFIG.title.dust",
          "CONFIG.horizon.position", "CONFIG.horizon.zoom", "CONFIG.horizon.curved",
          "CONFIG.sun.time", "CONFIG.sun.dayOfYear", "CONFIG.sun.visible", "CONFIG.sun.intensity",
          "CONFIG.land.brightness", "CONFIG.land.relief", "CONFIG.performance.tileSharpness",
          "CONFIG.ocean.deepColor", "CONFIG.ocean.shallowColor", "CONFIG.ocean.glint", "CONFIG.ocean.roughness",
          "CONFIG.layers.fade",
          "CONFIG.clouds.visible", "CONFIG.clouds.opacity", "CONFIG.clouds.clearAt", "CONFIG.clouds.solidAt", "CONFIG.clouds.detail", "CONFIG.clouds.hoursPerSecond", "CONFIG.clouds.shadow",
          "CONFIG.lightning.visible", "CONFIG.lightning.rate", "CONFIG.lightning.brightness", "CONFIG.lightning.size", "CONFIG.lightning.tropics",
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
            // (a path set by returning from the globe view isn't config's: its position means nothing there)
            return now && globe.controls.onConfigPath ? {
              "CONFIG.orbit.start": Number(now.position.toFixed(1)),
            } : {};
          },
        },
      });
      // The wind's and currents' streams, the plankton's ramp on the sea, the fires' points
      const layerShown = (id: "wind" | "currents" | "plankton" | "fires") => ({
        get: () => CONFIG[id].visible,
        set: (on: boolean) => {
          CONFIG[id].visible = on;
          refresh();
        },
      });
      editor.register("symbology", {
        refresh,
        layers: [
          {
            id: "wind",
            label: STRINGS.layers.wind,
            geometry: "line",
            node: CONFIG.wind,
            visible: layerShown("wind"),
            props: {
              color: { type: "color" },
              brightness: { type: "number", min: 0, max: 10, step: 0.05 },
              calmBrightness: { type: "number", min: 0, max: 1, step: 0.01 },
              fullSpeed: { type: "number", min: 1, max: 30, step: 0.5, unit: "m/s" },
              night: { type: "number", min: 0, max: 1, step: 0.01 },
              count: { type: "number", min: 0, max: 40000, step: 500 },
              speed: { type: "number", min: 0, max: 2, step: 0.01 },
              followZoom: { type: "number", min: 0, max: 1.5, step: 0.01 },
              trail: { type: "number", min: 0.1, max: 4, step: 0.05, unit: "s" },
              lifetime: { type: "number", min: 1, max: 15, step: 0.5, unit: "s" },
              horizonThinning: { type: "number", min: 0, max: 3, step: 0.05 },
              height: { type: "number", min: 0, max: 0.02, step: 0.0005 },
              antialias: { type: "number", min: 0, max: 8, step: 1 },
            },
            own: ["color", "brightness", "calmBrightness", "fullSpeed", "night", "count", "speed", "followZoom", "trail", "lifetime", "horizonThinning", "height", "antialias"],
          },
          {
            id: "currents",
            label: STRINGS.layers.currents,
            geometry: "line",
            node: CONFIG.currents,
            visible: layerShown("currents"),
            props: {
              color: { type: "color" },
              brightness: { type: "number", min: 0, max: 10, step: 0.05 },
              calmBrightness: { type: "number", min: 0, max: 1, step: 0.01 },
              fullSpeed: { type: "number", min: 0.1, max: 3, step: 0.05, unit: "m/s" },
              night: { type: "number", min: 0, max: 1, step: 0.01 },
              count: { type: "number", min: 0, max: 40000, step: 500 },
              speed: { type: "number", min: 0, max: 30, step: 0.1 },
              followZoom: { type: "number", min: 0, max: 1.5, step: 0.01 },
              trail: { type: "number", min: 0.1, max: 4, step: 0.05, unit: "s" },
              lifetime: { type: "number", min: 1, max: 15, step: 0.5, unit: "s" },
              horizonThinning: { type: "number", min: 0, max: 3, step: 0.05 },
              height: { type: "number", min: 0, max: 0.02, step: 0.0005 },
              antialias: { type: "number", min: 0, max: 8, step: 1 },
            },
            own: ["color", "brightness", "calmBrightness", "fullSpeed", "night", "count", "speed", "followZoom", "trail", "lifetime", "horizonThinning", "height", "antialias"],
          },
          {
            id: "plankton",
            label: STRINGS.layers.plankton,
            geometry: "polygon",
            node: CONFIG.plankton,
            visible: layerShown("plankton"),
            props: {
              colormap: { type: "colormap" },
              rampMin: { type: "number", min: 0.01, max: 20, step: 0.01, unit: "mg/m³" },
              rampMax: { type: "number", min: 0.01, max: 20, step: 0.01, unit: "mg/m³" },
              scale: { type: "scale" },
              opacity: { type: "opacity" },
              brightness: { type: "number", min: 0, max: 1, step: 0.01 },
              glow: { type: "number", min: 0, max: 10, step: 0.05 },
              night: { type: "number", min: 0, max: 2, step: 0.01 },
              clarity: { type: "number", min: 0, max: 1, step: 0.01 },
            },
            own: ["colormap", "rampMin", "rampMax", "scale", "opacity", "brightness", "glow", "night", "clarity"],
          },
          {
            id: "fires",
            label: STRINGS.layers.fires,
            geometry: "point",
            node: CONFIG.fires,
            visible: layerShown("fires"),
            props: {
              colormap: { type: "colormap" },
              rampMin: { type: "number", min: 0.1, max: 1000, step: 0.1, unit: "MW" },
              rampMax: { type: "number", min: 0.1, max: 1000, step: 1, unit: "MW" },
              scale: { type: "scale" },
              brightness: { type: "number", min: 0, max: 40, step: 0.1 },
              size: { type: "number", min: 0.5, max: 12, step: 0.1, unit: "px" },
              sizeByPower: { type: "number", min: 0, max: 5, step: 0.05 },
              day: { type: "number", min: 0, max: 1, step: 0.01 },
              flicker: { type: "number", min: 0, max: 1, step: 0.01 },
              flickerSpeed: { type: "number", min: 0, max: 10, step: 0.1 },
            },
            own: ["colormap", "rampMin", "rampMax", "scale", "brightness", "size", "sizeByPower", "day", "flicker", "flickerSpeed"],
          },
        ],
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
            "ERA5 hours": globe.field.meta ? globe.field.meta.frames.length : "loading",
            "Data on the CPU": `${s.dataMB.toFixed(1)} MB`,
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

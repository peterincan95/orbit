// The clock in the top right corner: its icon shows and hides the date and time the globe
// shows, in UTC or the time zone of the user's computer ("Use local time" in Settings).
import { CONFIG } from "../config.js";
import { STRINGS } from "../strings.js";

const two = (n: number) => String(n).padStart(2, "0");

/** A time read and set in UTC or the user's own time zone. */
export const zone = {
  local: false,
  hourOf: (t: Date) => zone.local
    ? t.getHours() + t.getMinutes() / 60 + t.getSeconds() / 3600
    : t.getUTCHours() + t.getUTCMinutes() / 60 + t.getUTCSeconds() / 3600,
  /** The same day at another hour */
  atHour(t: Date, hour: number) {
    const next = new Date(t), seconds = Math.round(Math.min(hour, 23.9999) * 3600);
    if (zone.local) next.setHours(0, 0, seconds, 0);
    else next.setUTCHours(0, 0, seconds, 0);
    return next;
  },
  dayOf: (t: Date) => zone.local
    ? Math.round((Date.UTC(t.getFullYear(), t.getMonth(), t.getDate()) - Date.UTC(t.getFullYear(), 0, 1)) / 86400000) + 1
    : Math.floor((t.getTime() - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86400000) + 1,
  /** The same time of day on another day of the year */
  onDay(t: Date, day: number) {
    const next = new Date(t), d = Math.round(Math.min(366, Math.max(1, day)));
    if (zone.local) next.setMonth(0, d);
    else next.setUTCMonth(0, d);
    return next;
  },
  /** "UTC", or the zone's short name on that date: "PST", "GMT+1" */
  name: (t: Date) => zone.local
    ? new Intl.DateTimeFormat(STRINGS.settings.dateLocale, { timeZoneName: "short" })
      .formatToParts(t).find((part) => part.type === "timeZoneName")?.value ?? ""
    : STRINGS.settings.utc,
  day: (t: Date) => t.toLocaleDateString(STRINGS.settings.dateLocale,
    { day: "numeric", month: "short", timeZone: zone.local ? undefined : "UTC" }),
  year: (t: Date) => (zone.local ? t.getFullYear() : t.getUTCFullYear()),
};

/** "Jan 1 2027 12:53:27 UTC" */
function read(t: Date) {
  const s = Math.floor(zone.hourOf(t) * 3600 + 0.5);
  return `${zone.day(t)} ${zone.year(t)} ${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)} ${zone.name(t)}`;
}

/** Wires up the clock. Returns a function that brings it up to date. */
export function createClock(toggle: HTMLElement, readout: HTMLTimeElement, text: HTMLElement, now: () => Date) {
  const update = () => {
    if (readout.hidden) return;
    const time = now(), value = read(time);
    if (text.textContent === value) return;
    text.textContent = text.dataset.filmText = value;   // (the copy takes the film look's grain)
    readout.dateTime = time.toISOString();
  };
  let hiding = 0;
  toggle.addEventListener("click", () => {
    // Fades as the menu does
    const shown = !readout.classList.contains("shown"), m = CONFIG.menu;
    clearTimeout(hiding);
    toggle.setAttribute("aria-pressed", String(shown));
    readout.style.transitionDuration = `${shown ? m.fadeIn : m.fadeOut}s`;
    if (shown) {
      readout.hidden = false;
      update();
      readout.getBoundingClientRect();   // laid out first, so it fades in
    } else {
      hiding = window.setTimeout(() => (readout.hidden = true), m.fadeOut * 1000);
    }
    readout.classList.toggle("shown", shown);
  });
  // The globe draws less often than once a second when nothing moves
  setInterval(update, 200);
  return update;
}

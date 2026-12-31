// The info window, opened by the icon in the bottom right corner: a description of the app
// (STRINGS.info.about, left out while it's empty) and the data's credits (STRINGS.info.credits).
import { STRINGS } from "../strings.js";
import { createFade, onDismiss } from "./panel";

/** Wires up the window. Returns a function that fills it from STRINGS. */
export function createInfo(toggle: HTMLElement, panel: HTMLElement, globe: HTMLElement) {
  const fade = createFade(panel);
  const isShown = () => panel.classList.contains("shown");
  const show = (shown: boolean) => {
    toggle.setAttribute("aria-expanded", String(shown));
    fade(shown);
    if (shown) panel.focus({ preventScroll: true });
    else if (panel.contains(document.activeElement)) toggle.focus({ preventScroll: true });
  };
  toggle.addEventListener("click", () => show(!isShown()));
  panel.querySelector("#info-close")!.addEventListener("click", () => show(false));
  onDismiss(globe, () => isShown() && show(false));

  return function fill() {
    const about = panel.querySelector<HTMLElement>("#info-about")!;
    about.textContent = STRINGS.info.about;
    about.hidden = !STRINGS.info.about;
    panel.querySelector("#info-credits")!.replaceChildren(...STRINGS.info.credits.map(({ data, source, url }) => {
      const row = document.createElement("div"), name = document.createElement("dt"), from = document.createElement("dd");
      const link = document.createElement("a");
      name.textContent = data;
      link.textContent = source;
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener";
      from.append(link);
      row.append(name, from);
      return row;
    }));
  };
}

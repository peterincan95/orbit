// What the menu, the clock and the info window share: an icon that fades something in and out.
import { CONFIG } from "../config.js";

/** Returns a function that shows or hides an element, fading by CONFIG.menu. Once faded out
 * it's hidden, out of the way of the keyboard. */
export function createFade(element: HTMLElement) {
  let hiding = 0;
  return (shown: boolean) => {
    const { fadeIn, fadeOut } = CONFIG.menu;
    clearTimeout(hiding);
    element.style.transitionDuration = `${shown ? fadeIn : fadeOut}s`;
    if (shown) {
      element.hidden = false;
      element.getBoundingClientRect();   // laid out first, so it fades in
    } else {
      hiding = window.setTimeout(() => (element.hidden = true), fadeOut * 1000);
    }
    element.classList.toggle("shown", shown);
  };
}

/** Calls back on Escape and on a click on the globe, but not when the globe is dragged. */
export function onDismiss(globe: HTMLElement, dismiss: (byKey: boolean) => void) {
  addEventListener("keydown", (e) => {
    if (e.key === "Escape") dismiss(true);
  });
  let downAt: [number, number] | null = null;
  globe.addEventListener("pointerdown", (e) => (downAt = [e.clientX, e.clientY]));
  globe.addEventListener("click", (e) => {
    if (downAt && Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) < 6) dismiss(false);
  });
}

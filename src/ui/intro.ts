// The opening: black fades away, the title fades in and out, then the menu
// arrives. Timings are in CONFIG.intro.
import { CONFIG } from "../config.js";

const wait = (seconds: number) => new Promise((done) => setTimeout(done, seconds * 1000));

/** Fades an element's opacity to a value over some seconds. */
function fade(element: HTMLElement, to: number, seconds: number) {
  element.style.transitionDuration = `${seconds}s`;
  element.style.opacity = String(to);
}

/** Runs the opening. Resolves when it's time for the menu to come in. With short, only the
 * fade from black (a reload, carrying on from where it was). */
export async function playIntro(veil: HTMLElement, title: HTMLElement, short = false, card?: { start(): void; stop(): void }) {
  const t = CONFIG.intro;
  // Two frames so the starting opacity is drawn before the fade begins
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  fade(veil, 0, t.fadeFromBlack);
  if (short) return wait(t.menuDelay);
  await wait(t.titleDelay);
  card?.start();
  fade(title, 1, t.titleFadeIn);
  await wait(t.titleFadeIn + t.titleHold);
  fade(title, 0, t.titleFadeOut);
  await wait(t.titleFadeOut);
  card?.stop();
  await wait(t.menuDelay);
}

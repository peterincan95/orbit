// The menu, opened by the icon in the top left corner: Layers, Look and Settings in a
// column, the chosen one's items beside it and the other headings dimmed.
import { CONFIG } from "../config.js";

export interface Menu {
  /** Fills the Look list: the looks' ids and names, and what a choice does. */
  setLooks(looks: { id: string; name: string }[], chosen: string, choose: (id: string) => void): void;
}

export function createMenu(nav: HTMLElement, toggle: HTMLElement, globe: HTMLElement): Menu {
  const groups = [...nav.querySelectorAll<HTMLElement>(".menu-group")];
  let hiding = 0;

  const closers = new Map<HTMLElement, number>();
  const open = (group: HTMLElement) => {
    for (const g of groups) {
      const on = g === group, list = g.querySelector<HTMLElement>(".menu-list")!;
      g.querySelector(".menu-heading")!.setAttribute("aria-expanded", String(on));
      clearTimeout(closers.get(g));
      if (on && !g.classList.contains("open")) {
        // Shown first, then opened on the next frame, so the items animate in
        [...list.children].forEach((item, i) => (item as HTMLElement).style.setProperty("--i", String(i)));
        list.hidden = false;
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (g.querySelector(".menu-heading")!.getAttribute("aria-expanded") === "true") g.classList.add("open");
        }));
      } else if (!on) {
        g.classList.remove("open");
        // Hidden once the items have faded, unless it opened again meanwhile
        closers.set(g, window.setTimeout(() => {
          if (!g.classList.contains("open")) list.hidden = true;
        }, 200));
      }
    }
  };

  // It comes back to the section last open
  let current = groups[0];
  const show = (shown: boolean) => {
    const m = CONFIG.menu;
    clearTimeout(hiding);
    toggle.setAttribute("aria-expanded", String(shown));
    nav.style.transitionDuration = `${shown ? m.fadeIn : m.fadeOut}s`;
    if (shown) {
      nav.hidden = false;
      nav.getBoundingClientRect();   // laid out first, so it fades in
      open(current);
    } else {
      // Out of the way of the keyboard once it has faded
      hiding = window.setTimeout(() => (nav.hidden = true), m.fadeOut * 1000);
    }
    nav.classList.toggle("shown", shown);
  };
  const isShown = () => nav.classList.contains("shown");

  for (const group of groups) {
    group.querySelector(".menu-heading")!.addEventListener("click", () => open((current = group)));
  }
  toggle.addEventListener("click", () => show(!isShown()));
  addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !isShown()) return;
    if (nav.contains(document.activeElement)) toggle.focus();
    show(false);
  });
  // A click on the globe closes it; dragging the globe doesn't
  let downAt: [number, number] | null = null;
  globe.addEventListener("pointerdown", (e) => (downAt = [e.clientX, e.clientY]));
  globe.addEventListener("click", (e) => {
    if (isShown() && downAt && Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) < 6) show(false);
  });

  return {
    setLooks(looks, chosen, choose) {
      const list = nav.querySelector("#look-list")!;
      list.replaceChildren();
      const buttons = looks.map(({ id, name }) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = name;
        button.dataset.look = id;
        button.setAttribute("aria-pressed", String(id === chosen));
        button.addEventListener("click", () => {
          for (const b of buttons) b.setAttribute("aria-pressed", String(b === button));
          choose(id);
        });
        const item = document.createElement("li");
        item.append(button);
        list.append(item);
        return button;
      });
    },
  };
}

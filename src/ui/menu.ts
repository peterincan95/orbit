// The menu across the top: Layers, Look and Settings. Each heading opens its
// list below it; one list at a time, the other headings dimmed.
//
// It shows while the pointer is in the top part of the screen (CONFIG.menu.
// revealZone), or while something in it has keyboard focus. On a touch screen
// the toggle button in the top left shows and hides it.
import { CONFIG } from "../config.js";

export interface Menu {
  /** Lets the menu appear: shown at once, then it follows the pointer. */
  start(): void;
  /** Fills the Look list: the looks' ids and names, and what a choice does. */
  setLooks(looks: { id: string; name: string }[], chosen: string, choose: (id: string) => void): void;
}

export function createMenu(nav: HTMLElement, toggle: HTMLElement): Menu {
  const groups = [...nav.querySelectorAll<HTMLElement>(".menu-group")];
  let started = false;
  let holding = false;
  let pointerNear = false;
  let pinned = false;   // shown by the toggle
  let hideTimer = 0;

  const closers = new Map<HTMLElement, number>();
  const open = (group: HTMLElement | null) => {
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
    nav.classList.toggle("has-open", !!group);
  };

  const fadeTo = (shown: boolean) => {
    const m = CONFIG.menu;
    nav.style.transitionDuration = `${shown ? m.fadeIn : m.fadeOut}s`;
    nav.classList.toggle("shown", shown);
    toggle.setAttribute("aria-expanded", String(shown));
    if (!shown) {
      open(null);
      pinned = false;
    }
  };

  const decide = () => {
    if (!started || holding) return;
    clearTimeout(hideTimer);
    // Focus counts only from the keyboard: a click leaves its button focused too
    const focused = document.activeElement;
    const wanted = pinned || pointerNear || dragging || (!!focused && nav.contains(focused) && focused.matches(":focus-visible"));
    if (wanted) fadeTo(true);
    else hideTimer = window.setTimeout(() => fadeTo(false), CONFIG.menu.hideDelay * 1000);
  };

  for (const group of groups) {
    group.querySelector(".menu-heading")!.addEventListener("click", () => {
      open(group.classList.contains("open") ? null : group);
    });
  }

  const nearTop = (y: number) => y < innerHeight * CONFIG.menu.revealZone;
  addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch") return;
    // An open list may reach below the zone: stay while the pointer is over it
    const near = nearTop(e.clientY) || (nav.classList.contains("has-open") && nav.contains(e.target as Node));
    if (near !== pointerNear) {
      pointerNear = near;
      decide();
    }
  });
  document.documentElement.addEventListener("pointerleave", () => {
    pointerNear = false;
    decide();
  });
  toggle.addEventListener("click", () => {
    if (!started) return;
    holding = false;
    pinned = !nav.classList.contains("shown");
    clearTimeout(hideTimer);
    fadeTo(pinned);
  });
  // Dragging a slider keeps the menu, wherever the pointer goes meanwhile
  let dragging = false;
  nav.addEventListener("pointerdown", (e) => {
    if ((e.target as Element).matches("input[type=range]")) dragging = true;
  });
  addEventListener("pointerup", () => {
    if (!dragging) return;
    dragging = false;
    decide();
  });
  addEventListener("pointercancel", () => {
    dragging = false;
  });
  nav.addEventListener("focusin", decide);
  nav.addEventListener("focusout", () => setTimeout(decide));
  addEventListener("keydown", (e) => {
    if (e.key === "Escape" && nav.classList.contains("has-open")) {
      const heading = nav.querySelector<HTMLElement>(".menu-group.open .menu-heading");
      open(null);
      heading?.focus();
    }
  });
  // A click anywhere else closes an open list
  addEventListener("click", (e) => {
    if (!nav.contains(e.target as Node) && !toggle.contains(e.target as Node)) open(null);
  });

  return {
    start() {
      started = holding = true;
      toggle.classList.add("shown");
      fadeTo(true);
      // It stays a while before it starts following the pointer
      setTimeout(() => {
        holding = false;
        decide();
      }, CONFIG.menu.firstHold * 1000);
    },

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

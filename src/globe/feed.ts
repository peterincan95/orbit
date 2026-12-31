// The live weather's list of frames (feed/build.py writes it): which clouds,
// wind and currents there are and the times they're for. Looked at again every
// CONFIG.live.checkEvery seconds, and whenever the page comes back into view.
import { CONFIG } from "../config.js";
import type { FieldGrid } from "./field";

export interface CloudFrame { time: string; image: string; storms: string }
export interface FieldFrame { time: string; file: string }

export interface Latest {
  updated: string;
  clouds?: { width: number; height: number; north: number; south: number; frames: CloudFrame[] };
  wind?: FieldGrid & { min: number; max: number; frames: FieldFrame[] };
  currents?: FieldGrid & { frames: FieldFrame[] };
}

export class Feed {
  latest: Latest | null = null;
  /** Where the frames are: the published site loads them from Cloudflare R2 (VITE_FEED_URL, set when building) */
  readonly path: string = import.meta.env.VITE_FEED_URL ?? "data/live/";
  private timer = 0;
  private checked = 0;

  constructor(private changed: (latest: Latest) => void) {
    document.addEventListener("visibilitychange", this.seen);
  }

  private seen = () => {
    if (!document.hidden && Date.now() - this.checked > CONFIG.live.checkEvery * 1000) void this.check();
  };

  /** Looks for new frames. A failure keeps what there is and tries again next time. */
  async check() {
    this.checked = Date.now();
    clearTimeout(this.timer);
    try {
      const response = await fetch(`${this.path}latest.json`, { cache: "no-cache", signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error(`latest.json: ${response.status}`);
      const latest = (await response.json()) as Latest;
      if (latest.updated !== this.latest?.updated) {
        this.latest = latest;
        this.changed(latest);
      }
    } catch (error) {
      console.warn("Live weather:", error);
    }
    this.timer = window.setTimeout(() => void this.check(), CONFIG.live.checkEvery * 1000);
  }

  dispose() {
    clearTimeout(this.timer);
    document.removeEventListener("visibilitychange", this.seen);
  }
}

// Camera: orbits the globe with north up. Drag spins it, a release coasts,
// wheel or pinch zooms between "whole globe with a margin" and "globe just
// covers the screen". Both limits follow the window's shape.
import { PerspectiveCamera } from "three";
import { CONFIG } from "../config.js";
import { DEG, toWorld } from "./geo";

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export class GlobeControls {
  readonly camera = new PerspectiveCamera(CONFIG.view.fieldOfView, 1, 0.01, 100);
  lat = CONFIG.view.latitude;
  lon = CONFIG.view.longitude;
  zoom = CONFIG.view.zoom;
  distance = 4;
  /** Degrees per second, as seen on screen: used by the motion blur too. */
  velocity = { lat: 0, lon: 0, distance: 0 };
  dragging = false;
  private targetZoom = this.zoom;
  private spin = { lat: 0, lon: 0 };
  private pending = { lat: 0, lon: 0 };
  private pointers = new Map<number, { x: number; y: number }>();
  private pinch = 0;
  private height = 1;
  private abort = new AbortController();

  constructor(private element: HTMLElement, private wake: () => void) {
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, options = {}) =>
      element.addEventListener(type, fn, { signal: this.abort.signal, ...options });
    on("pointerdown", (e) => this.down(e));
    on("pointermove", (e) => this.move(e));
    on("pointerup", (e) => this.up(e));
    on("pointercancel", (e) => this.up(e));
    on("wheel", (e) => this.wheel(e), { passive: false });
    on("keydown", (e) => this.key(e));
  }

  resize(width: number, height: number) {
    this.height = height;
    this.camera.aspect = width / height;
    this.update(0);
  }

  /** Distances where the globe fits with a margin, and where it covers the corners. */
  private limits(): [far: number, near: number] {
    const t = Math.tan(CONFIG.view.fieldOfView * DEG / 2), a = this.camera.aspect;
    // A centred unit sphere at distance d reaches tan = 1 / sqrt(d² - 1)
    const at = (reach: number) => Math.sqrt(1 + 1 / (reach * reach));
    return [at(t * Math.min(1, a) * (1 - CONFIG.view.margin)), at(t * Math.hypot(1, a) * 1.015)];
  }

  setView(lon: number, lat: number, zoom: number) {
    this.lon = lon;
    this.lat = lat;
    this.zoom = this.targetZoom = clamp(zoom, 0, 1);
    this.spin.lat = this.spin.lon = 0;
    this.wake();
  }

  /** Moves the camera on by dt seconds. Returns whether it's still moving. */
  update(dt: number): boolean {
    const before = { lat: this.lat, lon: this.lon, distance: this.distance };
    if (this.dragging) {
      this.lon += this.pending.lon;
      this.lat += this.pending.lat;
      if (dt > 0) {
        // Smoothed, so a release carries on at the hand's speed
        const k = 1 - Math.exp(-dt / 0.05);
        this.spin.lon += (this.pending.lon / dt - this.spin.lon) * k;
        this.spin.lat += (this.pending.lat / dt - this.spin.lat) * k;
        const fastest = CONFIG.controls.maxSpin / Math.max(1e-6, Math.hypot(this.spin.lon, this.spin.lat));
        if (fastest < 1) {
          this.spin.lon *= fastest;
          this.spin.lat *= fastest;
        }
      }
    } else if (dt > 0) {
      const decay = Math.exp(-dt / Math.max(0.01, CONFIG.controls.inertia / 3));
      this.lon += (this.spin.lon + CONFIG.controls.autoRotate) * dt;
      this.lat += this.spin.lat * dt;
      this.spin.lon *= decay;
      this.spin.lat *= decay;
      if (Math.hypot(this.spin.lon, this.spin.lat) < 0.02) this.spin.lon = this.spin.lat = 0;
    }
    this.pending.lon = this.pending.lat = 0;
    const max = CONFIG.view.maxLatitude;
    if (Math.abs(this.lat) > max) {
      this.lat = clamp(this.lat, -max, max);
      this.spin.lat = 0;
    }

    if (dt > 0) this.zoom += (this.targetZoom - this.zoom) * (1 - Math.exp(-dt / Math.max(0.01, CONFIG.controls.zoomSmoothing)));
    if (Math.abs(this.targetZoom - this.zoom) < 0.0005) this.zoom = this.targetZoom;
    const [far, near] = this.limits();
    this.distance = 1 + (far - 1) * Math.pow((near - 1) / (far - 1), this.zoom);

    if (dt > 0) {
      this.velocity.lat = (this.lat - before.lat) / dt;
      this.velocity.lon = (this.lon - before.lon) / dt;
      this.velocity.distance = (this.distance - before.distance) / dt;
    }
    this.lon = ((this.lon + 540) % 360) - 180;

    this.place(this.camera, this.lon, this.lat, this.distance);
    return this.dragging || this.spin.lon !== 0 || this.spin.lat !== 0
      || this.zoom !== this.targetZoom || CONFIG.controls.autoRotate !== 0;
  }

  place(camera: PerspectiveCamera, lon: number, lat: number, distance: number) {
    camera.fov = CONFIG.view.fieldOfView;
    camera.aspect = this.camera.aspect;
    camera.near = (distance - 1) * 0.3;
    camera.far = distance + 5;
    toWorld(lon, lat, distance - 1, camera.position);
    camera.up.set(0, 1, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
  }

  private degreesPerPixel() {
    const radians = (2 * Math.tan(CONFIG.view.fieldOfView * DEG / 2) * (this.distance - 1)) / this.height;
    return (radians / DEG) * CONFIG.controls.spinSpeed;
  }

  private down(e: PointerEvent) {
    if (e.button !== 0) return;
    this.element.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.pinch = this.spread();
    this.spin.lat = this.spin.lon = 0;
    this.dragging = true;
    this.element.classList.add("dragging");
    this.wake();
  }

  private move(e: PointerEvent) {
    const last = this.pointers.get(e.pointerId);
    if (!last) return;
    const k = this.degreesPerPixel() / this.pointers.size;
    // Nearer the poles a pixel covers more degrees of longitude
    this.pending.lon -= ((e.clientX - last.x) * k) / Math.max(0.25, Math.cos(this.lat * DEG));
    this.pending.lat += (e.clientY - last.y) * k;
    last.x = e.clientX;
    last.y = e.clientY;
    if (this.pointers.size === 2) {
      const spread = this.spread();
      if (this.pinch > 0) this.zoomBy(Math.log(spread / this.pinch) * 0.9);
      this.pinch = spread;
    }
    this.wake();
  }

  private up(e: PointerEvent) {
    if (!this.pointers.delete(e.pointerId)) return;
    this.pinch = this.spread();
    if (this.pointers.size) return;
    this.dragging = false;
    this.element.classList.remove("dragging");
    this.wake();
  }

  private spread() {
    const [a, b] = [...this.pointers.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  }

  private wheel(e: WheelEvent) {
    e.preventDefault();
    const pixels = e.deltaY * (e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? this.height : 1);
    this.zoomBy(-clamp(pixels, -240, 240) * (e.ctrlKey ? 0.006 : 0.0012));
  }

  private zoomBy(amount: number) {
    this.targetZoom = clamp(this.targetZoom + amount * CONFIG.controls.zoomSpeed, 0, 1);
    this.wake();
  }

  private key(e: KeyboardEvent) {
    const push = 60 * (1.2 - this.zoom);
    if (e.key === "ArrowLeft") this.spin.lon = -push;
    else if (e.key === "ArrowRight") this.spin.lon = push;
    else if (e.key === "ArrowUp") this.spin.lat = push;
    else if (e.key === "ArrowDown") this.spin.lat = -push;
    else if (e.key === "+" || e.key === "=") this.zoomBy(0.15);
    else if (e.key === "-") this.zoomBy(-0.15);
    else return;
    e.preventDefault();
    this.wake();
  }

  dispose() {
    this.abort.abort();
  }
}

// Camera: orbits the globe with north up, in one of two views.
//
//   globe     the whole globe; wheel or pinch zooms between "whole globe with
//             a margin" and "globe just covers the screen"
//   horizon   close in, the globe's edge across the screen like a horizon,
//             seen from orbit; wheel or pinch changes the height, from a
//             curved horizon to a nearly flat one
//
// Drag spins the globe in both, and a release coasts. In the horizon view a
// right-drag (or Shift-drag, or twisting two fingers) turns the view about the
// globe's centre, sliding the horizon along its own circle. Going back to the
// globe view turns north up again. The horizon view keeps
// the camera looking at the globe's centre and shifts the picture down (a
// lens shift, as a tilt-shift camera does), so the edge of the globe sits at
// a set height on the screen. Switching views glides between the two.
//
// Locked (CONFIG.controls.locked), the camera ignores the pointer and keys, unless the
// page has handed the globe to the user (setFree), which also stops the orbit.
// Otherwise it flies its own orbit: a fixed path round the globe (a great circle
// tilted CONFIG.orbit.inclination to the equator), looking off to one side of the
// way it's going. A position on the path is in degrees from where it crosses the
// equator going north. Taking the globe back puts the orbit on a new path: one
// that brings what was in the middle of the globe view to the middle of the
// ground below the horizon (CONFIG.orbit.centre), heading the way it was, and
// the camera glides onto it.
//
// The path is fixed against the stars, not the ground: as the clock runs the Earth
// turns beneath it (turn), and beneath the globe view too. The path's place is set from
// where the sun is overhead, so the orbit starts at sunrise whatever the hour. The globe
// view leans the globe by CONFIG.view.tilt.
import { PerspectiveCamera, Vector3 } from "three";
import { CONFIG } from "../config.js";
import { DEG, toWorld } from "./geo";

export type ViewMode = "globe" | "horizon";

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
/** Tan of the globe's angular radius from a distance: its size on screen. */
const sizeAt = (distance: number) => 1 / Math.sqrt(Math.max(distance * distance - 1, 1e-9));
const UP = new Vector3(0, 1, 0);

/** Compass bearing (degrees, clockwise from north) of a direction along the ground at p. */
function bearingOf(p: Vector3, direction: Vector3) {
  const east = new Vector3().crossVectors(UP, p).normalize();
  const north = new Vector3().crossVectors(p, east).normalize();
  return Math.atan2(direction.dot(east), direction.dot(north)) / DEG;
}

/** The direction along the ground at p with a compass bearing. */
function towards(p: Vector3, bearing: number) {
  const east = new Vector3().crossVectors(UP, p).normalize();
  const north = new Vector3().crossVectors(p, east).normalize();
  return north.multiplyScalar(Math.cos(bearing * DEG)).addScaledVector(east, Math.sin(bearing * DEG));
}

export class GlobeControls {
  readonly camera = new PerspectiveCamera(CONFIG.view.fieldOfView, 1, 0.01, 100);
  lat = CONFIG.view.latitude;
  lon = CONFIG.view.longitude;
  /** Globe view zoom, 0–1 */
  zoom = CONFIG.view.zoom;
  /** Horizon view zoom, 0–1: 0 is the most curved horizon, 1 the flattest */
  horizonZoom = CONFIG.horizon.zoom;
  /** Horizon view turn, degrees: the horizon slides round its circle, clockwise for positive */
  heading = CONFIG.horizon.heading;
  mode: ViewMode = CONFIG.view.mode === "horizon" ? "horizon" : "globe";
  distance = 4;
  /** Lens shift, as a share of half the screen (y up): moves the picture, not the view */
  shift = 0;
  /** Degrees per second, as seen on screen: used by the motion blur too. */
  velocity = { lat: 0, lon: 0, distance: 0 };
  dragging = false;
  private blend = this.mode === "horizon" ? 1 : 0;   // 0 globe, 1 horizon
  private targetZoom = this.zoom;
  private targetHorizonZoom = this.horizonZoom;
  private spin = { lat: 0, lon: 0, heading: 0 };
  private pending = { lat: 0, lon: 0, heading: 0 };
  /** The turn as drawn: the heading, eased out in the globe view */
  private roll = 0;
  private turning = false;
  private twist = 0;
  private pointers = new Map<number, { x: number; y: number }>();
  private pinch = 0;
  private height = 1;
  private abort = new AbortController();
  /** Where the orbit is on its path, degrees from the northward equator crossing (or from
   * the path's start, for a path set by returning from the globe view) */
  private orbitAt: number | null = null;
  /** A path set by returning from the globe view, in place of the one in config: the place
   * at position 0 and the way it goes there (unit vectors) */
  private path: { a: Vector3; b: Vector3 } | null = null;
  /** How far round the path has moved over the ground, degrees of longitude (eastwards) */
  private drift = 0;
  /** The Earth's turning since the last frame, degrees */
  private turned = 0;
  /** Gliding back onto the path from where the globe view left the camera */
  private returning: { from: Vector3; heading: number; t: number } | null = null;

  constructor(private element: HTMLElement, private wake: () => void) {
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, options = {}) =>
      element.addEventListener(type, fn, { signal: this.abort.signal, ...options });
    on("pointerdown", (e) => this.down(e));
    on("pointermove", (e) => this.move(e));
    on("pointerup", (e) => this.up(e));
    on("pointercancel", (e) => this.up(e));
    on("wheel", (e) => this.wheel(e), { passive: false });
    on("keydown", (e) => this.key(e));
    on("contextmenu", (e) => e.preventDefault());
  }

  resize(_width: number, height: number) {
    this.height = height;
    this.camera.aspect = _width / height;
    this.update(0);
  }

  /** Distances where the globe fits with a margin, and where it covers the corners. */
  private limits(): [far: number, near: number] {
    const t = Math.tan(CONFIG.view.fieldOfView * DEG / 2), a = this.camera.aspect;
    // A centred unit sphere at distance d reaches tan = 1 / sqrt(d² - 1)
    const at = (reach: number) => Math.sqrt(1 + 1 / (reach * reach));
    return [at(t * Math.min(1, a) * (1 - CONFIG.view.margin)), at(t * Math.hypot(1, a) * 1.015)];
  }

  /** The globe view's camera distance at a zoom. */
  private globeDistance(zoom: number) {
    const [far, near] = this.limits();
    return 1 + (far - 1) * Math.pow((near - 1) / (far - 1), zoom);
  }

  /** The horizon view's camera distance and lens shift at a zoom. */
  private horizonView(zoom: number) {
    const h = CONFIG.horizon, t = Math.tan(CONFIG.view.fieldOfView * DEG / 2), a = this.camera.aspect;
    // The globe's radius on screen, in screen widths, then in half screen heights
    const widths = h.curved * Math.pow(h.flat / h.curved, zoom);
    const radius = 2 * widths * a;
    const distance = Math.sqrt(1 + 1 / ((radius * t) ** 2));
    // Shift the picture down until the globe's top edge sits at the horizon's height
    return { distance, shift: (h.position * 2 - 1) - sizeAt(distance) / t };
  }

  setMode(mode: ViewMode) {
    this.mode = mode;
    this.wake();
  }

  setView(lon: number, lat: number, zoom: number) {
    this.lon = lon;
    this.lat = lat;
    if (this.mode === "horizon") this.horizonZoom = this.targetHorizonZoom = clamp(zoom, 0, 1);
    else this.zoom = this.targetZoom = clamp(zoom, 0, 1);
    this.spin.lat = this.spin.lon = this.spin.heading = 0;
    this.wake();
  }

  /** The sun's direction, kept current by the globe: the orbit's start is set by it. */
  sun: Vector3 | null = null;

  /** The Earth turns by some degrees under the camera. */
  turn(degrees: number) {
    this.turned += degrees;
  }

  /** A place on the orbit's path: where (unit vector) and which way it's going. */
  orbitPose(position: number, at = new Vector3(), way = new Vector3()) {
    const c = Math.cos(position * DEG), s = Math.sin(position * DEG);
    if (this.path) {
      at.copy(this.path.a).multiplyScalar(c).addScaledVector(this.path.b, s);
      way.copy(this.path.a).multiplyScalar(-s).addScaledVector(this.path.b, c);
      return this.drifted(at, way);
    }
    const o = CONFIG.orbit;
    const node = toWorld(o.node, 0).normalize();
    // In the path's plane: the node, and 90° on from it (up at the inclination, eastwards)
    const q = towards(node, 90).multiplyScalar(Math.cos(o.inclination * DEG)).addScaledVector(UP, Math.sin(o.inclination * DEG));
    at.copy(node).multiplyScalar(c).addScaledVector(q, s);
    way.copy(node).multiplyScalar(-s).addScaledVector(q, c);
    return this.drifted(at, way);
  }

  private drifted(at: Vector3, way: Vector3) {
    return { at: at.applyAxisAngle(UP, this.drift * DEG), way: way.applyAxisAngle(UP, this.drift * DEG) };
  }

  /** Puts the camera back at the orbit's start. With CONFIG.orbit.sunrise, the start slides
   * along the path until the horizon ahead has the sun at that angle from overhead. The
   * horizon's distance depends on the window's shape, so this keeps the dawn the same in any. */
  restartOrbit(from?: { position: number; drift: number; path?: number[] }) {
    const p = from?.path;
    this.path = p?.length === 6 ? { a: new Vector3(p[0], p[1], p[2]), b: new Vector3(p[3], p[4], p[5]) } : null;
    let position = from?.position ?? CONFIG.orbit.start;
    // config's path is placed from the point under the sun
    this.drift = from?.drift ?? (this.sun ? Math.atan2(this.sun.x, this.sun.z) / DEG : 0);
    if (!from && this.sun && CONFIG.orbit.sunrise > 0) {
      // The horizon's angle round the globe from below the camera
      const dip = Math.acos(1 / this.horizonView(this.horizonZoom).distance) / DEG;
      const want = Math.cos((CONFIG.orbit.sunrise + dip) * DEG);
      // The nearest place along the path, either way, where it crosses that angle; none
      // within 45° (the window is too unlike the one it was tuned in) leaves it where set
      const miss = (step: number) => this.orbitPose(position + step).at.dot(this.sun!) - want;
      let best = 0;
      for (let step = 0.25; step <= 45; step += 0.25) {
        const ahead = Math.sign(miss(step)) !== Math.sign(miss(step - 0.25));
        const behind = Math.sign(miss(-step)) !== Math.sign(miss(-step + 0.25));
        if (ahead || behind) {
          best = ahead ? step : -step;
          break;
        }
      }
      position += best;
    }
    this.orbitAt = ((position % 360) + 360) % 360;
    this.returning = null;
    this.wake();
  }

  /** Where the orbit is now: for saving, to carry on from (the path too, if it isn't config's;
   * then only `position` means anything as a start in config) */
  orbitNow() {
    if (this.orbitAt === null) return null;
    const { a, b } = this.path ?? {};
    return { position: this.orbitAt, drift: this.drift, path: a && b ? [a.x, a.y, a.z, b.x, b.y, b.z] : undefined };
  }

  /** Whether the orbit flies config's path, so its position is a start config can use */
  get onConfigPath() {
    return !this.path;
  }

  /** The ground at the middle of the view below the horizon (CONFIG.orbit.centre), as an angle
   * round the globe from below the camera, towards the top of the screen. */
  private aimAhead() {
    const { distance, shift } = this.horizonView(this.targetHorizonZoom);
    const t = Math.tan(CONFIG.view.fieldOfView * DEG / 2);
    // On screen (-1 bottom, 1 top): from the globe's edge down to the bottom
    const edge = CONFIG.horizon.position * 2 - 1;
    const y = edge + (-1 - edge) * clamp(CONFIG.orbit.centre, 0, 1);
    // The ray there, at an angle up from the line to the globe's centre, meets the ground
    const up = Math.atan((y - shift) * t);
    const reach = distance * Math.cos(up) - Math.sqrt(Math.max(1 - (distance * Math.sin(up)) ** 2, 0));
    return Math.atan2(reach * Math.sin(up), distance - reach * Math.cos(up));
  }

  /** A new path that brings `target` to the middle of the ground in view, the view turned as
   * `heading` has it, and the camera's place on it so that it's there once the glide is over. */
  private pathThrough(target: Vector3, heading: number) {
    const ahead = this.aimAhead();
    // The top of the screen points this way along the ground (heading turns it west of north)
    const up = towards(target, -heading);
    // Below the camera: that far back from the target
    const camera = target.clone().multiplyScalar(Math.cos(ahead)).addScaledVector(up, -Math.sin(ahead)).normalize();
    const upThere = up.clone().multiplyScalar(Math.cos(ahead)).addScaledVector(target, Math.sin(ahead));
    // It goes the way the view faces, less the look aside
    const way = towards(camera, bearingOf(camera, upThere) - CONFIG.orbit.look);
    this.path = { a: camera, b: way.sub(camera.clone().multiplyScalar(way.dot(camera))).normalize() };
    this.drift = 0;
    // Started back by what it flies while the view glides, so it's there when the glide ends
    this.orbitAt = (((-CONFIG.orbit.speed * CONFIG.horizon.transition) % 360) + 360) % 360;
  }

  private flyOrbit(dt: number, calm: boolean) {
    if (this.orbitAt === null) this.restartOrbit();
    if (!calm) this.orbitAt! += CONFIG.orbit.speed * dt;
    this.orbitAt = ((this.orbitAt! % 360) + 360) % 360;
    const { at, way } = this.orbitPose(this.orbitAt);
    // The view looks off to the side; a positive heading turns screen-up west of north
    let heading = -(bearingOf(at, way) + CONFIG.orbit.look);
    let where = at;
    if (this.returning) {
      // From where the user left the globe back onto the path
      const r = this.returning;
      r.t = calm ? 1 : r.t + dt / Math.max(0.05, CONFIG.horizon.transition);
      const k = Math.min(1, r.t), e = k * k * (3 - 2 * k);
      const angle = r.from.angleTo(at);
      if (angle > 1e-6) {
        const axis = new Vector3().crossVectors(r.from, at).normalize();
        where = r.from.clone().applyAxisAngle(axis, angle * e);
      }
      const turn = ((((heading - r.heading) % 360) + 540) % 360) - 180;
      heading = r.heading + turn * e;
      if (k >= 1) this.returning = null;
    }
    this.lon = Math.atan2(where.x, where.z) / DEG;
    this.lat = Math.asin(clamp(where.y, -1, 1)) / DEG;
    this.heading = heading;
  }

  /** Whether the user has the globe: the orbit stops and the pointer and keys work. */
  free = false;
  private get locked() {
    return CONFIG.controls.locked && !this.free;
  }

  /** Hands the globe to the user, or takes it back: the orbit then takes a new path, bringing
   * what's in the middle of the globe view to the middle of the ground in view, and the camera
   * glides onto it. */
  setFree(free: boolean) {
    if (free === this.free) return;
    if (!free && this.orbitAt !== null) {
      const from = toWorld(this.lon, this.lat).normalize();
      this.pathThrough(from, this.heading);
      this.returning = { from, heading: this.heading, t: 0 };
    }
    this.free = free;
    this.dragging = false;
    this.wake();
  }

  /** Moves the camera on by dt seconds. Returns whether it's still moving. */
  update(dt: number, calm = false): boolean {
    const before = { lat: this.lat, lon: this.lon, distance: this.distance };
    // The Earth turns eastwards: what stays put against the stars goes west over the ground
    if (this.turned) {
      this.drift = (this.drift - this.turned) % 360;
      if (this.free) this.lon -= this.turned;
      this.returning?.from.applyAxisAngle(UP, -this.turned * DEG);
      this.turned = 0;
    }
    const orbiting = !this.free && (CONFIG.orbit.speed > 0 || CONFIG.controls.locked);
    if (orbiting) {
      this.dragging = false;
      this.pending.lon = this.pending.lat = this.pending.heading = 0;
      this.spin.lon = this.spin.lat = this.spin.heading = 0;
    }
    if (this.dragging) {
      this.lon += this.pending.lon;
      this.lat += this.pending.lat;
      this.heading += this.pending.heading;
      if (dt > 0) {
        // Smoothed, so a release carries on at the hand's speed
        const k = 1 - Math.exp(-dt / 0.05);
        this.spin.lon += (this.pending.lon / dt - this.spin.lon) * k;
        this.spin.lat += (this.pending.lat / dt - this.spin.lat) * k;
        this.spin.heading += (this.pending.heading / dt - this.spin.heading) * k;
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
      this.heading += this.spin.heading * dt;
      this.spin.lon *= decay;
      this.spin.lat *= decay;
      this.spin.heading *= decay;
      if (Math.hypot(this.spin.lon, this.spin.lat) < 0.02) this.spin.lon = this.spin.lat = 0;
      if (Math.abs(this.spin.heading) < 0.02) this.spin.heading = 0;
    }
    this.pending.lon = this.pending.lat = this.pending.heading = 0;
    if (orbiting) this.flyOrbit(dt, calm);
    this.heading = ((this.heading + 540) % 360) - 180;
    const max = CONFIG.view.maxLatitude;
    if (!orbiting && Math.abs(this.lat) > max) {
      this.lat = clamp(this.lat, -max, max);
      this.spin.lat = 0;
    }

    // Zooms and the switch between views ease towards their targets
    const ease = (seconds: number) => (dt > 0 ? 1 - Math.exp(-dt / Math.max(0.01, seconds)) : 0);
    const z = ease(CONFIG.controls.zoomSmoothing);
    this.zoom += (this.targetZoom - this.zoom) * z;
    if (Math.abs(this.targetZoom - this.zoom) < 0.0005) this.zoom = this.targetZoom;
    this.horizonZoom += (this.targetHorizonZoom - this.horizonZoom) * z;
    if (Math.abs(this.targetHorizonZoom - this.horizonZoom) < 0.0005) this.horizonZoom = this.targetHorizonZoom;
    const goal = this.mode === "horizon" ? 1 : 0;
    this.blend += (goal - this.blend) * ease(CONFIG.horizon.transition / 3);
    if (Math.abs(goal - this.blend) < 0.001) this.blend = goal;

    // Between the views: the height eases on a log scale, the shift alongside it
    const b = this.blend * this.blend * (3 - 2 * this.blend);
    const globe = this.globeDistance(this.zoom), horizon = this.horizonView(this.horizonZoom);
    this.distance = 1 + Math.exp(Math.log(globe - 1) * (1 - b) + Math.log(horizon.distance - 1) * b);
    this.shift = horizon.shift * b;
    // The turn eases out the short way round, to the globe view's lean
    this.roll = this.heading * b + CONFIG.view.tilt * (1 - b);

    if (dt > 0) {
      this.velocity.lat = (this.lat - before.lat) / dt;
      this.velocity.lon = (this.lon - before.lon) / dt;
      this.velocity.distance = (this.distance - before.distance) / dt;
    }
    this.lon = ((this.lon + 540) % 360) - 180;

    this.place(this.camera, this.lon, this.lat, this.distance);
    return this.dragging || this.spin.lon !== 0 || this.spin.lat !== 0 || this.spin.heading !== 0 || this.blend !== goal
      || this.zoom !== this.targetZoom || this.horizonZoom !== this.targetHorizonZoom
      || CONFIG.controls.autoRotate !== 0 || (orbiting && (CONFIG.orbit.speed > 0 || !!this.returning) && !calm);
  }

  place(camera: PerspectiveCamera, lon: number, lat: number, distance: number) {
    camera.fov = CONFIG.view.fieldOfView;
    camera.aspect = this.camera.aspect;
    camera.near = (distance - 1) * 0.3;
    camera.far = distance + 5;
    toWorld(lon, lat, distance - 1, camera.position);
    camera.up.set(0, 1, 0);
    camera.lookAt(0, 0, 0);
    // Turning about the line of sight turns the picture about the globe's centre
    camera.rotateZ(this.roll * DEG);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    // Lens shift: the picture moves, the view direction doesn't
    camera.projectionMatrix.elements[9] = -this.shift;
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  }

  private degreesPerPixel() {
    const radians = (2 * Math.tan(CONFIG.view.fieldOfView * DEG / 2) * (this.distance - 1)) / this.height;
    return (radians / DEG) * CONFIG.controls.spinSpeed;
  }

  private capture(e: PointerEvent) {
    try {
      this.element.setPointerCapture(e.pointerId);
    } catch {
      // A pointer that's already gone: nothing to capture
    }
  }

  /** The globe's radius on screen, in pixels. */
  private radiusPixels() {
    return (sizeAt(this.distance) / Math.tan(CONFIG.view.fieldOfView * DEG / 2)) * this.height / 2;
  }

  private down(e: PointerEvent) {
    if (this.locked) return;
    const turn = e.button === 2 || (e.button === 0 && e.shiftKey);
    if (e.button !== 0 && !turn) return;
    if (turn && this.mode !== "horizon") return;
    if (!this.pointers.size) this.turning = turn;
    this.capture(e);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.pinch = this.spread();
    this.twist = this.angle();
    this.spin.lat = this.spin.lon = this.spin.heading = 0;
    this.dragging = true;
    this.element.classList.add("dragging");
    this.wake();
  }

  private move(e: PointerEvent) {
    const last = this.pointers.get(e.pointerId);
    if (!last) return;
    const dx = e.clientX - last.x, dy = e.clientY - last.y;
    last.x = e.clientX;
    last.y = e.clientY;
    if (this.turning) {
      // Sideways moves the horizon along its circle, following the pointer
      this.pending.heading += (dx / Math.max(1, this.radiusPixels())) / DEG;
      this.wake();
      return;
    }
    // The drag in the unturned picture's directions
    const r = this.roll * DEG, c = Math.cos(r), s = Math.sin(r);
    const ux = dx * c + dy * s, uy = -dx * s + dy * c;
    const k = this.degreesPerPixel() / this.pointers.size;
    // Nearer the poles a pixel covers more degrees of longitude
    this.pending.lon -= (ux * k) / Math.max(0.25, Math.cos(this.lat * DEG));
    this.pending.lat += uy * k;
    if (this.pointers.size === 2) {
      const spread = this.spread();
      if (this.pinch > 0) this.zoomBy(Math.log(spread / this.pinch) * 0.9);
      this.pinch = spread;
      // Twisting two fingers turns the horizon view
      const angle = this.angle();
      if (this.mode === "horizon") this.pending.heading += ((angle - this.twist + 540) % 360) - 180;
      this.twist = angle;
    }
    this.wake();
  }

  private up(e: PointerEvent) {
    if (!this.pointers.delete(e.pointerId)) return;
    this.pinch = this.spread();
    this.twist = this.angle();
    if (this.pointers.size) return;
    this.turning = false;
    this.dragging = false;
    this.element.classList.remove("dragging");
    this.wake();
  }

  private spread() {
    const [a, b] = [...this.pointers.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  }

  private angle() {
    const [a, b] = [...this.pointers.values()];
    return a && b ? Math.atan2(b.y - a.y, b.x - a.x) / DEG : 0;
  }

  private wheel(e: WheelEvent) {
    e.preventDefault();
    if (this.locked) return;
    const pixels = e.deltaY * (e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? this.height : 1);
    this.zoomBy(-clamp(pixels, -240, 240) * (e.ctrlKey ? 0.006 : 0.0012));
  }

  /** Zooms whichever view is showing. */
  private zoomBy(amount: number) {
    const step = amount * CONFIG.controls.zoomSpeed;
    if (this.mode === "horizon") this.targetHorizonZoom = clamp(this.targetHorizonZoom + step, 0, 1);
    else this.targetZoom = clamp(this.targetZoom + step, 0, 1);
    this.wake();
  }

  private key(e: KeyboardEvent) {
    if (this.locked) return;
    const push = 60 * (1.2 - (this.mode === "horizon" ? 1 : this.zoom));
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

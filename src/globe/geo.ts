import { Vector3 } from "three";

export const DEG = Math.PI / 180;

/** World position of a place. The globe has radius 1, north is +y, 0°E is +z. */
export function toWorld(lon: number, lat: number, altitude = 0, out = new Vector3()): Vector3 {
  const r = 1 + altitude, c = Math.cos(lat * DEG);
  return out.set(r * c * Math.sin(lon * DEG), r * Math.sin(lat * DEG), r * c * Math.cos(lon * DEG));
}

/** Direction to the sun at a UTC time, for a globe that stays still. */
export function sunDirection(time: Date, out = new Vector3()): Vector3 {
  const yearStart = Date.UTC(time.getUTCFullYear(), 0, 1);
  const day = (time.getTime() - yearStart) / 86400000;
  const g = (2 * Math.PI * day) / 365.25;
  const declination = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g)
    - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g);
  const hours = time.getUTCHours() + time.getUTCMinutes() / 60 + time.getUTCSeconds() / 3600;
  return toWorld((12 - hours) * 15, declination / DEG, 0, out);
}

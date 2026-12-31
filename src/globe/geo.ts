import { Vector3 } from "three";

export const DEG = Math.PI / 180;

/** Degrees the Earth turns in a second, against the stars */
export const TURN = 360 / 86164.0905;

/** World position of a place. The globe has radius 1, north is +y, 0°E is +z. */
export function toWorld(lon: number, lat: number, altitude = 0, out = new Vector3()): Vector3 {
  const r = 1 + altitude, c = Math.cos(lat * DEG);
  return out.set(r * c * Math.sin(lon * DEG), r * Math.sin(lat * DEG), r * c * Math.cos(lon * DEG));
}

const turns = (degrees: number) => ((degrees % 360) + 360) % 360;

/** The Earth's angle against the stars (Greenwich mean sidereal time), in degrees. */
export function siderealAngle(time: Date) {
  return turns(280.46061837 + 360.98564736629 * (time.getTime() / 86400000 - 10957.5));
}

/** Where the sun is overhead: longitude and latitude in degrees, good to about 0.01°
 * (the Astronomical Almanac's low-precision formula). */
export function sunPlace(time: Date) {
  const days = time.getTime() / 86400000 - 10957.5;   // from noon, 1 Jan 2000
  const mean = 280.46 + 0.9856474 * days, g = (357.528 + 0.9856003 * days) * DEG;
  const ecliptic = (mean + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * DEG;
  const tilt = (23.439 - 0.0000004 * days) * DEG;
  const ascension = Math.atan2(Math.cos(tilt) * Math.sin(ecliptic), Math.cos(ecliptic)) / DEG;
  return {
    lon: turns(ascension - siderealAngle(time) + 180) - 180,
    lat: Math.asin(Math.sin(tilt) * Math.sin(ecliptic)) / DEG,
  };
}

/** Direction to the sun at a UTC time, for a globe that stays still. */
export function sunDirection(time: Date, out = new Vector3()): Vector3 {
  const { lon, lat } = sunPlace(time);
  return toWorld(lon, lat, 0, out);
}

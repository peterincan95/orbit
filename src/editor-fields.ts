// Dev server only: slider ranges for the dev editor, read from the comments in
// config.js ("0–0.02", "-10 to 10"), so each range is written in one place.
import source from "./config.js?raw";

const RANGE = /(-?\d*\.?\d+)\s*(?:–|to)\s*(-?\d*\.?\d+)/;

/** About 400 steps across the range, rounded to 1, 2 or 5. */
function stepFor(span: number) {
  const rough = span / 400, power = 10 ** Math.floor(Math.log10(rough));
  const nice = [1, 2, 5].find((n) => n * power >= rough * 0.999) ?? 10;
  return Number((nice * power).toPrecision(1));
}

export function editorFields() {
  const fields: Record<string, { min: number; max: number; step: number }> = {};
  let group = "";
  for (const line of source.split("\n")) {
    const opens = line.match(/^ {2}(\w+): \{/);
    if (opens) group = opens[1];
    const value = line.match(/^ {4}(\w+): -?[\d.]+, \/\/ (.*)/);
    const range = value?.[2].match(RANGE);
    if (!value || !range) continue;
    const min = Number(range[1]), max = Number(range[2]);
    const whole = /(Steps|count|anisotropy|Fps)$/.test(value[1]);
    fields[`CONFIG.${group}.${value[1]}`] = { min, max, step: whole ? 1 : stepFor(max - min) };
  }
  return fields;
}

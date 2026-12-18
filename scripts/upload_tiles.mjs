// Uploads public/tiles to Cloudflare R2, where the published site streams them from.
//
// Files go under a version folder and are cached for a year, so after rebuilding the
// tiles, upload to a new folder and point VITE_TILES_URL in
// .github/workflows/deploy-pages.yml at it. Several uploads run at once (16 by default); each is tried
// three times. Finished files are listed in .cache/uploaded-<version>.txt, so running it
// again carries on where it stopped.
//
// Needs a one-time `npx wrangler login`. Run from the repo root:
//   node scripts/upload_tiles.mjs orbit-data 2026-12
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const [bucket, version, parallel = "16"] = process.argv.slice(2);
// Wrangler from this repo's dev dependencies, run directly: npx in many processes at once crashes
const WRANGLER = "node_modules/wrangler/bin/wrangler.js";
if (!bucket || !version) {
  console.error("Usage: node scripts/upload_tiles.mjs <bucket> <version> [parallel]");
  process.exit(1);
}

const source = "public/tiles";
const types = { ".webp": "image/webp", ".json": "application/json" };
mkdirSync(".cache", { recursive: true });
const doneList = `.cache/uploaded-${bucket}-${version}.txt`;
const done = new Set(existsSync(doneList) ? readFileSync(doneList, "utf8").split("\n").filter(Boolean) : []);

const files = [];
(function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path);
    else files.push(relative(source, path).replaceAll("\\", "/"));
  }
})(source);
const todo = files.filter((key) => !done.has(key));
console.log(`${files.length} files, ${files.length - todo.length} already up, ${todo.length} to go, ${parallel} at once`);

function put(key) {
  const type = types[key.slice(key.lastIndexOf("."))];
  if (!type) throw new Error(`No content type for ${key}`);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [WRANGLER, "r2", "object", "put", `${bucket}/${version}/${key}`,
      "--file", join(source, key), "--remote", "--content-type", type,
      "--cache-control", "public, max-age=31536000, immutable"],
      { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, WRANGLER_HIDE_BANNER: "true" } });
    let error = "";
    child.stderr.on("data", (chunk) => (error += chunk));
    child.on("close", (code) => resolve(code === 0 ? null : error.trim().split("\n").pop()));
  });
}

const started = Date.now();
let finished = 0, failed = 0, next = 0, lastReport = 0;
function report(force = false) {
  const now = Date.now();
  if (!force && now - lastReport < 5000) return;
  lastReport = now;
  const seconds = (now - started) / 1000;
  const rate = finished / Math.max(1, seconds);
  const left = rate > 0 ? (todo.length - finished - failed) / rate : 0;
  const eta = left > 0 ? `${Math.floor(left / 60)}m ${Math.round(left % 60)}s left` : "";
  console.log(`Uploading: ${finished}/${todo.length} done, ${failed} failed, ${rate.toFixed(1)}/s ${eta}`);
}

async function worker() {
  while (next < todo.length) {
    const key = todo[next++];
    let error = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      error = await put(key);
      if (!error) break;
      await new Promise((r) => setTimeout(r, 3000 * attempt));
    }
    if (error) {
      failed++;
      console.log(`Failed ${key}: ${error}`);
    } else {
      finished++;
      appendFileSync(doneList, key + "\n");
    }
    report();
  }
}

await Promise.all(Array.from({ length: Number(parallel) }, worker));
report(true);
console.log(failed ? `${failed} failed: run it again to retry them` : `Done. VITE_TILES_URL: https://${bucket}.peteratwoodmaps.com/${version}/`);

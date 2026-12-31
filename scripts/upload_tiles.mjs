// Uploads public/tiles to Cloudflare R2, where the published site streams them from.
//
// Files go under a version folder and are cached for a year, so after rebuilding the
// tiles, upload to a new folder and point VITE_TILES_URL in
// .github/workflows/deploy-pages.yml at it. Files go in batches,
// 20 uploads at once by default; each batch is tried three times,
// and they're paced to stay under Cloudflare's limit (about 13,000 files an hour). Finished files are listed in .cache/uploaded-<version>.txt, so running it
// again carries on where it stopped.
//
// Needs a one-time `npx wrangler login`. Run from the repo root:
//   node scripts/upload_tiles.mjs orbit-data 2026-12
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const [bucket, version, parallel = "20", most] = process.argv.slice(2);
// Wrangler from this repo's dev dependencies, run directly: npx in many processes at once crashes
const WRANGLER = "node_modules/wrangler/bin/wrangler.js";
if (!bucket || !version) {
  console.error("Usage: node scripts/upload_tiles.mjs <bucket> <version> [parallel] [batches]");
  process.exit(1);
}

const BATCH = 400;
// Cloudflare's API takes 1,200 requests in 5 minutes from an account, then refuses them
// all for a while: no batch starts sooner than this after the last (about 3.6 files a second)
const BATCH_SECONDS = 110;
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

/** Uploads files of one type with one wrangler process. Returns an error, or null. */
function put(keys, id) {
  const type = types[keys[0].slice(keys[0].lastIndexOf("."))];
  const list = `.cache/upload-batch-${id}.json`;
  writeFileSync(list, JSON.stringify(keys.map((key) => ({ key: `${version}/${key}`, file: join(source, key) }))));
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [WRANGLER, "r2", "bulk", "put", bucket, "--filename", list,
      "--remote", "--force", "--concurrency", parallel, "--content-type", type,
      "--cache-control", "public, max-age=31536000, immutable"],
      { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, WRANGLER_HIDE_BANNER: "true" } });
    let said = "";
    child.stdout.on("data", (chunk) => (said += chunk));
    child.stderr.on("data", (chunk) => (said += chunk));
    child.on("close", (code) => {
      rmSync(list, { force: true });
      resolve(code === 0 ? null : said.trim().slice(-600) || `exit ${code}`);
    });
  });
}

// Batches of one content type each
const batches = [];
for (const ext of Object.keys(types)) {
  const keys = todo.filter((key) => key.endsWith(ext));
  for (let i = 0; i < keys.length; i += BATCH) batches.push(keys.slice(i, i + BATCH));
}
const unknown = todo.filter((key) => !types[key.slice(key.lastIndexOf("."))]);
if (unknown.length) throw new Error(`No content type for ${unknown[0]}`);

const started = Date.now();
let finished = 0, failed = 0;
for (const [id, keys] of batches.slice(0, Number(most) || undefined).entries()) {
  let error = null;
  const next = Date.now() + BATCH_SECONDS * 1000;
  for (let attempt = 1; attempt <= 3; attempt++) {
    error = await put(keys, id);
    if (!error) break;
    console.log(`Batch ${id + 1}, try ${attempt}: ${error}`);
    await new Promise((r) => setTimeout(r, 310000));
  }
  if (error) failed += keys.length;
  else {
    finished += keys.length;
    appendFileSync(doneList, keys.join("\n") + "\n");
  }
  const rate = finished / ((Date.now() - started) / 1000);
  const left = rate > 0 ? (todo.length - finished - failed) / rate : 0;
  console.log(`Uploading: ${finished}/${todo.length} done, ${failed} failed, ${rate.toFixed(1)}/s, ${Math.floor(left / 60)}m ${Math.round(left % 60)}s left`);
  if (id < batches.length - 1) await new Promise((r) => setTimeout(r, Math.max(0, next - Date.now())));
}
console.log(failed ? `${failed} failed: run it again to retry them` : `Done. VITE_TILES_URL: https://${bucket}.peteratwoodmaps.com/${version}/`);

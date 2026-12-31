// Stage 2 of `npm run textures`: compress the raw tiles from prep_textures.py
// to KTX2 (ETC1S), which stays compressed in graphics memory. One worker per
// core. `node scripts/encode_textures.mjs sea sky` redoes only those sets;
// `--months` compresses the 12 months' colour (scripts/prep_months.py) instead.
import { readFileSync, writeFileSync, mkdirSync, statSync } from "node:fs";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort } from "node:worker_threads";

const MONTHS = process.argv.includes("--months");
const CACHE = new URL(MONTHS ? "../.cache/months/" : "../.cache/textures/", import.meta.url);
const OUT = new URL(MONTHS ? "../public/textures/months/" : "../public/textures/", import.meta.url);

// srgb: colour data; the others are plain numbers. quality 1-255.
const SETS = {
  day: { srgb: true, quality: 200 },
  relief: { srgb: false, quality: 200 },
  sky: { srgb: false, quality: 170 },
  sea: { srgb: false, quality: 160 },
};

if (isMainThread) {
  const only = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
  const jobs = JSON.parse(readFileSync(new URL("manifest.json", CACHE), "utf8"))
    .filter((job) => !only.length || only.includes(job.set));
  mkdirSync(OUT, { recursive: true });
  const started = Date.now();
  const total = jobs.length;
  let done = 0, bytes = 0;
  const workers = Math.min(total, Math.max(1, Math.min(8, availableParallelism() - 2)));
  console.log(`[encode] 0/${total} images, ${workers} workers`);
  for (let i = 0; i < workers; i++) {
    const worker = new Worker(fileURLToPath(import.meta.url), { argv: process.argv.slice(2) });
    const next = () => { const job = jobs.shift(); job ? worker.postMessage(job) : worker.terminate(); };
    worker.on("message", ({ name, size }) => {
      done++; bytes += size;
      const elapsed = (Date.now() - started) / 1000;
      console.log(`[encode] ${done}/${total} ${name} ${(size / 1024).toFixed(0)} KB, total ${(bytes / 1048576).toFixed(1)} MB, `
        + `${elapsed.toFixed(0)} s, about ${(elapsed / done * (total - done)).toFixed(0)} s left`);
      next();
    });
    worker.on("error", (error) => { console.error(error); process.exit(1); });
    next();
  }
} else {
  const { encodeToKTX2 } = await import("ktx2-encoder");
  parentPort.on("message", async ({ name, set, width, height }) => {
    const raw = readFileSync(new URL(`${name}.rgba`, CACHE));
    const { srgb, quality } = SETS[set];
    const file = await encodeToKTX2(raw, {
      isUASTC: false, generateMipmap: true, qualityLevel: quality, compressionLevel: 1,
      isPerceptual: srgb, isSetKTX2SRGBTransferFunc: srgb,
      imageDecoder: async () => ({ width, height, data: raw }),
    });
    const target = new URL(`${name}.ktx2`, OUT);
    writeFileSync(target, file);
    parentPort.postMessage({ name, size: statSync(target).size });
  });
}

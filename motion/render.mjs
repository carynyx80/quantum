// render.mjs — capture motion/scene.html frame by frame (window.seek(t)) into PNGs, in parallel pages.
// usage: node motion/render.mjs <outDir> [fps=60] [duration=50] [workers=6] [from=0] [to=end]
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, "../apps/web/package.json"));
const { chromium } = require("@playwright/test");
const [out, fps = "60", dur = "50", workers = "6", from = "0", to] = process.argv.slice(2);
const FPS = +fps, N = Math.round(+dur * FPS), start = +from, end = to ? +to : N;
mkdirSync(resolve(out), { recursive: true });

const browser = await chromium.launch({ args: ["--force-color-profile=srgb", "--disable-gpu-vsync"] });
const url = pathToFileURL(join(here, "scene.html")).href + "?render=1";
let next = start, done = 0;
const t0 = Date.now();
await Promise.all(Array.from({ length: +workers }, async () => {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  await page.goto(url, { waitUntil: "networkidle" });
  await page.evaluate(() => window.ready);
  for (;;) {
    const f = next++;
    if (f >= end) break;
    await page.evaluate((t) => window.seek(t), f / FPS);
    await page.screenshot({ path: join(out, `f${String(f).padStart(5, "0")}.png`), type: "png" });
    if (++done % 300 === 0) console.log(`${done}/${end - start} frames, ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  }
  await page.close();
}));
await browser.close();
console.log(`rendered ${done} frames in ${((Date.now() - t0) / 1000).toFixed(0)}s`);

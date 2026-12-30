// A static server for the browser tests, and a page with OpenStreetMap's servers replaced.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".wasm": "application/wasm", ".gz": "application/gzip", ".csv": "text/csv", ".woff2": "font/woff2" };

export async function serve() {
  const server = createServer(async (ask, answer) => {
    const path = normalize(decodeURIComponent(new URL(ask.url, "http://x").pathname));
    try {
      const data = await readFile(join(ROOT, path.endsWith("/") ? `${path}index.html` : path));
      answer.writeHead(200, { "content-type": TYPES[extname(path) || ".html"] ?? "application/octet-stream" }).end(data);
    } catch {
      answer.writeHead(404).end();
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${server.address().port}/`;
  return { url, app: `${url}app/`, close: () => server.close() };
}

export const { chromium } = createRequire(import.meta.url)("playwright");

const box = (lat, lon, d) => [[lat, lon], [lat, lon + d], [lat + d, lon + d], [lat, lon]].map(([a, b]) => ({ lat: a, lon: b }));
/** Two houses, a road and a lake near the sample farm. */
export const MAP_DATA = { osm3s: { timestamp_osm_base: "2026-12-29T00:00:00Z" }, elements: [
  { type: "way", tags: { building: "house" }, geometry: box(55.8225, 8.5545, 0.0002) },
  { type: "way", tags: { building: "yes" }, geometry: box(55.8135, 8.5465, 0.0002) },
  { type: "way", tags: { highway: "tertiary" }, geometry: [{ lat: 55.811, lon: 8.54 }, { lat: 55.8112, lon: 8.57 }] },
  { type: "way", tags: { natural: "water" }, geometry: box(55.817, 8.5485, 0.0006) },
] };

/** Opens the app; collects everything that goes wrong and every address asked. */
export async function open(browser, url, { size = { width: 1280, height: 900 }, overpass = MAP_DATA, scheme = "light", scale = 1, hasTouch = false } = {}) {
  const context = await browser.newContext({ viewport: size, colorScheme: scheme, deviceScaleFactor: scale, hasTouch, acceptDownloads: true });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  const asked = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("request", (r) => asked.push(r.url()));
  await context.route(/^https:/, (route) => route.request().url().includes("overpass")
    ? route.fulfill({ status: overpass ? 200 : 504, headers: { "access-control-allow-origin": "*" }, json: overpass ?? {} })
    : route.fulfill({ status: 200, contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg"/>' }));
  await page.goto(url);
  return { page, errors, asked, context };
}

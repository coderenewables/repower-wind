import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gamma, loadWind, meanSpeed, readLib, SECTORS, UniformWind } from "../app/js/wind.js";

const near = (a, b, tol, what = "") => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} against ${b}`);
// Read straight from the atlas's published files (not from data/wind), on six continents.
const PLACES = JSON.parse(readFileSync(new URL("wind_reference.json", import.meta.url)));
const box = (p, d = 0.02) => ({ south: p.lat - d, north: p.lat + d, west: p.lon - d, east: p.lon + d });

test("speeds, density and directions match the atlas", async () => {
  assert.ok(PLACES.length >= 10);
  for (const p of PLACES) {
    const wind = await loadWind(box(p));
    for (const s of p.speeds) {
      const at = `${s.lat}, ${s.lon}`;
      near(wind.speed(s.lat, s.lon, 100), s.h100, 0.0151, `${at} at 100 m:`);
      for (const h of [50, 150, 200]) near(wind.speed(s.lat, s.lon, h) / s[`h${h}`], 1, 0.015, `${at} at ${h} m:`);
    }
    const c = wind.at(p.lat, p.lon, 100);
    near(c.density / (1 - 9.6e-5 * 50), p.density, 0.0025, "density at 50 m:");
    near(c.freq.reduce((a, b) => a + b, 0), 1, 1e-12, "sum of frequencies:");
    c.freq.forEach((f, i) => near(f, p.freq[i], 0.002, `frequency of sector ${i + 1}:`));
    c.k.forEach((k, i) => near(k, p.k100[i], 0.0126, `k of sector ${i + 1}:`));
    // the shape over the sectors is the climate's, the level is the 250 m speed
    near(meanSpeed(c), wind.speed(p.lat, p.lon, 100), 1e-9, "mean speed:");
    const scale = c.speed / meanSpeed({ freq: p.freq, A: p.A100, k: p.k100 });
    c.A.forEach((a, i) => near(a, p.A100[i] * scale, 0.09, `A of sector ${i + 1}:`));
  }
});

test("the wind changes smoothly over cell and tile borders", async () => {
  const [p] = PLACES;
  const wind = await loadWind(box(p, 0.03));
  let last = null;
  for (let lon = p.lon - 0.02; lon < p.lon + 0.02; lon += 0.0001) {
    const c = wind.at(p.lat, lon, 120);
    if (!c) continue;
    if (last) {
      near(c.speed, last.speed, 0.06, `speed at ${lon}:`);
      near(c.freq[8], last.freq[8], 0.001, `frequency at ${lon}:`);
    }
    last = c;
  }
  assert.ok(last);
});

test("no wind where there are no turbines", async () => {
  const p = { lat: 25, lon: 10 }; // Sahara
  const wind = await loadWind(box(p));
  assert.equal(wind.at(p.lat, p.lon, 100), null);
});

test("a wind climate file saved from the atlas", () => {
  const zs = [0, 0.03, 0.1];
  const hs = [50, 100];
  const row = (f) => Array.from({ length: SECTORS }, (_, s) => f(s).toFixed(2)).join(" ");
  const lines = ["GWA4 Generalized Wind Climate<coordinates>9.0,55.0,0.0</coordinates>", "3 2 12", zs.join(" "), hs.join(" ")];
  for (const r of zs.keys()) {
    lines.push(row((s) => s + 1));
    for (const h of hs.keys()) lines.push(row((s) => 10 - r + h + s / 10), row(() => 2 + h / 10));
  }
  const lib = readLib(lines.join("\r\n") + "\r\n");
  const wind = new UniformWind(lib, 0.04, 1.22);
  const c = wind.at(55, 9, 100);
  near(c.A[3], 10.3, 1e-9);
  near(c.k[0], 2.1, 1e-9);
  near(c.freq[11], 12 / 78, 1e-12);
  near(wind.at(0, 0, Math.sqrt(5000)).A[0], 9.5, 1e-9, "halfway in the logarithm of height:");
  assert.throws(() => readLib("hello"), /not a wind climate file/);
  assert.throws(() => readLib(lines.slice(0, 9).join("\n")), /not a wind climate file/);
});

test("gamma function", () => {
  near(gamma(1.5), Math.sqrt(Math.PI) / 2, 1e-14);
  near(gamma(5), 24, 1e-11);
});

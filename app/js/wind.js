// The wind at any position and height, from the tiles in data/wind (Global Wind Atlas 4).
// data/wind/README.md describes the tiles; scripts/wind.py makes them.

import { gunzip, readFile, readJson } from "./data.js";

const CELL = 0.025; // degrees
const TILE = 50; // cells per tile side
const PIX = 10; // wind speed points per cell side
const LAT0 = -64;
const LON0 = -180;
const NLON = 14400;
const BYTES = 518; // per cell
export const SECTORS = 12;
const HEIGHTS = [50, 100, 150, 200]; // of the Weibull parameters
const SPEED_HEIGHTS = [10, 50, 100, 150, 200];
const DENSITY_HEIGHT = 50;
const DENSITY_PER_M = -9.6e-5; // relative change with height, standard atmosphere

/** Gamma function (Lanczos), for arguments above 0.5. */
export function gamma(x) {
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  let a = c[0];
  for (let i = 1; i < 9; i++) a += c[i] / (x - 1 + i);
  const t = x + 6.5;
  return Math.sqrt(2 * Math.PI) * t ** (x - 0.5) * Math.exp(-t) * a;
}

/** Mean speed of a climate given by sector: frequency-weighted Weibull means. */
export function meanSpeed({ freq, A, k }) {
  let sum = 0;
  let all = 0;
  for (let s = 0; s < freq.length; s++) {
    sum += freq[s] * A[s] * gamma(1 + 1 / k[s]);
    all += freq[s];
  }
  return sum / all;
}

const mod = (a, n) => ((a % n) + n) % n;
const tileOf = (i, j) => `${Math.floor(i / TILE)}_${Math.floor(mod(j, NLON) / TILE)}`;

class Tile {
  constructor(bytes) {
    const n = bytes.length / BYTES;
    if (!Number.isInteger(n)) throw new Error("A wind tile has the wrong size.");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.n = n;
    this.row = new Map();
    for (let r = 0; r < n; r++) this.row.set(view.getUint16(2 * r, true), r);
    this.base = Float64Array.from({ length: n }, (_, r) => view.getUint16(2 * (n + r), true) / 100);
    let at = 4 * n;
    const part = (per) => bytes.subarray(at, (at += per * n));
    this.step = part(1);
    this.rho = part(1);
    this.freq = part(SECTORS);
    this.A = part(HEIGHTS.length * SECTORS);
    this.k = part(HEIGHTS.length * SECTORS);
    this.r10 = part(4);
    this.ws = part(PIX * PIX);
    this.r50 = part(PIX * PIX);
    this.r150 = part(PIX * PIX);
    this.r200 = part(PIX * PIX);
  }
}

/** Adds up `f(i, j) * weight` over the four grid points around (y, x), leaving out points where
 * f gives null; null when nothing is left. */
function bilinear(y, x, f) {
  const i = Math.floor(y);
  const j = Math.floor(x);
  let sum = null;
  let all = 0;
  for (const [a, b, w] of [
    [i, j, (i + 1 - y) * (j + 1 - x)], [i, j + 1, (i + 1 - y) * (x - j)],
    [i + 1, j, (y - i) * (j + 1 - x)], [i + 1, j + 1, (y - i) * (x - j)],
  ]) {
    if (w <= 0) continue;
    const v = f(a, b);
    if (v === null) continue;
    all += w;
    if (typeof v === "number") sum = (sum ?? 0) + w * v;
    else {
      sum ??= new Float64Array(v.length);
      for (let q = 0; q < v.length; q++) sum[q] += w * v[q];
    }
  }
  if (sum === null) return null;
  return typeof sum === "number" ? sum / all : sum.map((v) => v / all);
}

/** Interpolation in the logarithm of height; beyond the ends the last interval goes on. */
function atHeight(heights, values, h) {
  let i = 0;
  while (i < heights.length - 2 && h > heights[i + 1]) i++;
  const w = Math.log(h / heights[i]) / Math.log(heights[i + 1] / heights[i]);
  return values[i] + w * (values[i + 1] - values[i]);
}

export class WindField {
  constructor(tiles, index) {
    this.tiles = tiles;
    this.index = index;
  }

  /** The tile and row of cell (i, j), or null when the cell is not in the data. */
  #cell(i, j) {
    const tile = this.tiles.get(tileOf(i, j));
    const r = tile?.row.get(mod(i, TILE) * TILE + mod(j, TILE));
    return r === undefined ? null : [tile, r];
  }

  /** Mean wind speed (m/s) at a height above ground from the 250 m grid, or null outside the
   * data. */
  speed(lat, lon, height) {
    return bilinear((lat - LAT0) / CELL * PIX + 5, (lon - LON0) / CELL * PIX + 5, (y, x) => {
      const c = this.#cell(Math.floor(y / PIX), Math.floor(x / PIX));
      if (!c) return null;
      const [t, r] = c;
      const [a, b] = [mod(y, PIX), mod(x, PIX)];
      const at = (a * PIX + b) * t.n + r;
      const low = t.r10[(Math.floor(a / 5) * 2 + Math.floor(b / 5)) * t.n + r];
      if ([t.ws[at], t.r50[at], t.r150[at], t.r200[at], low].includes(255)) return null;
      const u = t.base[r] + (t.ws[at] * t.step[r]) / 1000;
      const u150 = (u * t.r150[at]) / 100;
      return atHeight(SPEED_HEIGHTS, [(u * low) / 100, (u * t.r50[at]) / 100, u, u150, (u150 * t.r200[at]) / 100], height);
    });
  }

  /** The climate at a position and height above ground, or null outside the data:
   * mean speed (m/s), air density (kg/m3) and, per 30 degree sector from north, frequency and
   * Weibull A (m/s) and k. The sectors' shape is the atlas cell's; their level is `speed`. */
  at(lat, lon, height) {
    const speed = this.speed(lat, lon, height);
    if (speed === null) return null;
    const cell = bilinear((lat - LAT0) / CELL, (lon - LON0) / CELL, (i, j) => {
      const c = this.#cell(i, j);
      if (!c) return null;
      const [t, r] = c;
      const read = (part, m) => Array.from({ length: m }, (_, q) => part[q * t.n + r]);
      const freq = read(t.freq, SECTORS);
      const all = freq.reduce((a, b) => a + b, 0);
      return [
        0.5 + t.rho[r] * 0.004, ...freq.map((v) => v / all),
        ...read(t.A, 48).map((v) => v * 0.1), ...read(t.k, 48).map((v) => v * 0.025),
      ];
    });
    if (cell === null) return null;
    const freq = cell.slice(1, 1 + SECTORS);
    const h = Math.min(Math.max(height, HEIGHTS[0]), HEIGHTS.at(-1));
    const sector = (from, s) =>
      atHeight(HEIGHTS, HEIGHTS.map((_, q) => cell[from + q * SECTORS + s]), h);
    const A = Float64Array.from({ length: SECTORS }, (_, s) => Math.max(sector(13, s), 0.1));
    const k = Float64Array.from({ length: SECTORS }, (_, s) => Math.max(sector(61, s), 0.5));
    const scale = speed / meanSpeed({ freq, A, k });
    return {
      speed,
      density: cell[0] * (1 + DENSITY_PER_M * (height - DENSITY_HEIGHT)),
      freq,
      A: A.map((v) => v * scale),
      k,
    };
  }
}

/** The wind field of an area: `south`, `west`, `north`, `east` in degrees. */
export async function loadWind({ south, west, north, east }) {
  const index = await readJson("wind/index.json");
  const names = new Set();
  // one cell more on every side, for the interpolation
  const from = (v, zero) => Math.floor((v - zero) / CELL) - 1;
  const to = (v, zero) => Math.ceil((v - zero) / CELL) + 1;
  for (let i = from(south, LAT0); i <= to(north, LAT0); i++)
    for (let j = from(west, LON0); j <= to(east, LON0); j++) names.add(tileOf(i, j));
  const tiles = new Map();
  await Promise.all([...names].filter((n) => index.tiles[n]).map(async (name) => {
    const bytes = await readFile(`wind/tiles/${name}.bin.gz`);
    if (!bytes) throw new Error(`The wind data for this area is incomplete (tile ${name}).`);
    tiles.set(name, new Tile(await gunzip(bytes)));
  }));
  return new WindField(tiles, index);
}

/** A generalized wind climate file (.lib or .gwc) that a user saved from globalwindatlas.info. */
export function readLib(text) {
  const rows = text.split(/\r?\n/).slice(1).map((l) => l.trim().split(/\s+/).map(Number)).filter((r) => r.length > 1 || r[0]);
  const [nr, nh, ns] = rows[0] ?? [];
  const bad = () => new Error("This is not a wind climate file from the Global Wind Atlas.");
  if (!(nr > 0 && nh > 0) || ns !== SECTORS || rows.length < 3 + nr * (1 + 2 * nh)) throw bad();
  const roughness = rows[1];
  const heights = rows[2];
  if (roughness.length !== nr || heights.length !== nh) throw bad();
  const classes = [];
  for (let r = 0, at = 3; r < nr; r++) {
    const freq = rows[at++];
    const levels = heights.map(() => ({ A: rows[at++], k: rows[at++] }));
    if ([freq, ...levels.flatMap((l) => [l.A, l.k])].some((v) => v.length !== ns || !v.every((x) => x >= 0))) throw bad();
    classes.push({ freq, levels });
  }
  return { roughness, heights, classes };
}

/** A field without variation over the site, from such a file and a roughness length (m). The file
 * describes flat ground, so hills are not in it. `density`: kg/m3 at 50 m. */
export class UniformWind {
  constructor(lib, roughness, density) {
    this.lib = lib;
    this.r = lib.roughness.reduce((best, z, i) =>
      Math.abs(Math.log((z + 2e-4) / (roughness + 2e-4))) < Math.abs(Math.log((lib.roughness[best] + 2e-4) / (roughness + 2e-4))) ? i : best, 0);
    this.density = density;
  }

  at(_lat, _lon, height) {
    const { freq, levels } = this.lib.classes[this.r];
    const all = freq.reduce((a, b) => a + b, 0);
    const read = (name) => Float64Array.from(freq, (_, s) => atHeight(this.lib.heights, levels.map((l) => l[name][s]), height));
    const c = { freq: Float64Array.from(freq, (f) => f / all), A: read("A").map((v) => Math.max(v, 0.1)), k: read("k").map((v) => Math.max(v, 0.5)) };
    return { speed: meanSpeed(c), density: this.density * (1 + DENSITY_PER_M * (height - DENSITY_HEIGHT)), ...c };
  }
}

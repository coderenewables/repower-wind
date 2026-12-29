// Energy of a wind farm with wakes. The wake model runs in app/wasm/wake.wasm (proprietary, see
// the notice beside it); this file prepares its input and reads its results.
//
// Model: Niayifar and Porte-Agel (2016), a Gaussian wake whose width grows with the turbulence
// at each turbine. Deficits add up; the speed is averaged over the rotor.

import { densityFactor, lookUp } from "./turbine.js";
import { meanSpeed, SECTORS } from "./wind.js";

/** MWh a year per kW of mean power, in years of 365.25 days. */
export const MWH_PER_KW = 8.766;
const VERSION = 1;

/** Wind directions and speeds a farm is calculated for: speed bins of `step` m/s that begin and end
 * where the turbines start and stop, each calculated at its middle. */
export function flowCases(turbines, directions = 36, step = 0.5) {
  const wd = Float64Array.from({ length: directions }, (_, i) => (i * 360) / directions);
  const from = Math.floor(Math.min(...turbines.map((t) => t.cutIn)) / step + 1e-9);
  const to = Math.ceil(Math.max(...turbines.map((t) => t.cutOut)) / step - 1e-9);
  const edges = Float64Array.from({ length: to - from + 1 }, (_, i) => (from + i) * step);
  return { wd, ws: edges.slice(1).map((v) => v - step / 2), edges };
}

/** A climate in sectors, spread over `directions` evenly spaced directions. Between the middles of
 * two sectors, frequency, A and k go over into each other; the mean speed stays the same. */
export function spread(climate, directions) {
  const freq = new Float64Array(directions);
  const A = new Float64Array(directions);
  const k = new Float64Array(directions);
  for (let i = 0; i < directions; i++) {
    const s = (i * SECTORS) / directions;
    const a = Math.floor(s);
    const b = (a + 1) % SECTORS;
    const w = s - a;
    freq[i] = climate.freq[a] * (1 - w) + climate.freq[b] * w;
    A[i] = climate.A[a] * (1 - w) + climate.A[b] * w;
    k[i] = climate.k[a] * (1 - w) + climate.k[b] * w;
  }
  const all = freq.reduce((x, y) => x + y, 0);
  const scale = meanSpeed(climate) / meanSpeed({ freq, A, k });
  return { freq: freq.map((v) => v / all), A: A.map((v) => v * scale), k };
}

/** Probability of every direction and speed bin, directions in rows. */
export function probabilities({ freq, A, k }, edges) {
  const n = edges.length - 1;
  const out = new Float64Array(freq.length * n);
  for (let l = 0; l < freq.length; l++) {
    let last = Math.exp(-((edges[0] / A[l]) ** k[l]));
    for (let q = 0; q < n; q++) {
      const next = Math.exp(-((edges[q + 1] / A[l]) ** k[l]));
      out[l * n + q] = freq[l] * (last - next);
      last = next;
    }
  }
  return out;
}

/** Yearly energy (MWh) of one turbine without wakes, on the same flow cases as the farm. */
export function freeEnergy(climate, turbine, cases) {
  const p = probabilities(spread(climate, cases.wd.length), cases.edges);
  const s = densityFactor(turbine, climate.density);
  const power = cases.ws.map((v) => (v < turbine.cutIn || v > turbine.cutOut ? 0 : turbine.power(clampTo(turbine, v * s))));
  let sum = 0;
  for (let i = 0; i < p.length; i++) sum += p[i] * power[i % power.length];
  return sum * MWH_PER_KW;
}

const clampTo = (t, v) => Math.min(Math.max(v, t.cutIn), t.cutOut);

/** Compiles the kernel's bytes; do it once and share the result with the workers. */
export const compile = (bytes) => WebAssembly.compile(bytes);

/**
 * The kernel's input for a farm, as plain numbers that can be sent to a worker.
 * - turbine: the type whose layout varies (from `makeTurbine`)
 * - candidates [{x, y, climate}]: positions it may take, at least one
 * - fixed [{x, y, turbine, climate, counts}]: turbines that stay where they are; those with
 *   `counts` add to the energy, the others only cast wakes and need no `climate`
 * - density: kg/m3 for fixed turbines without a climate
 * - turbulence: ambient turbulence intensity
 * - spacing {along, across, direction, fixedFactor} in m and degrees, or null
 */
export function farmInput({ turbine, candidates, fixed = [], density, turbulence, spacing = null, cases }) {
  const types = [turbine, ...new Set(fixed.map((f) => f.turbine))];
  const { wd, ws, edges } = cases;
  const [L, K, C, F] = [wd.length, ws.length, candidates.length, fixed.length];
  const tables = types.map(lookUp);
  const G = tables[0].pw.length;
  const counted = fixed.some((f) => f.counts);
  const rad = Math.PI / 180;
  const n = 16 + 2 * L + 2 * K + 1 + C * (3 + 3 * L) + L * K + types.length * (5 + 2 * G) + F * (5 + L * K * (counted ? 2 : 1));
  const a = new Float64Array(n);
  let at = 0;
  const put = (values) => {
    a.set(values, at);
    at += values.length;
  };
  const s = spacing;
  put([VERSION, L, K, C, F, types.length, G, turbine.hub, counted ? 1 : 0]);
  put(s ? [1, s.along, s.across, s.direction, s.fixedFactor, 0, 0] : [0, 0, 0, 0, 0, 0, 0]);
  put(wd.map((d) => Math.sin(d * rad)));
  put(wd.map((d) => Math.cos(d * rad)));
  put(ws);
  put(edges);
  put(candidates.map((c) => c.x));
  put(candidates.map((c) => c.y));
  // neighbouring candidates may share a climate object
  const known = new Map();
  const spreadOf = (c) => known.get(c) ?? known.set(c, spread(c, L)).get(c);
  for (const name of ["freq", "A", "k"]) for (const c of candidates) put(spreadOf(c.climate)[name]);
  put(candidates.map((c) => densityFactor(turbine, c.climate.density)));
  at = a.fill(turbulence, at, at + L * K) && at + L * K;
  for (const t of tables) {
    put([t.rotor, t.step, t.below, t.above, t.idle]);
    put(t.pw);
    put(t.ct);
  }
  put(fixed.map((f) => f.x));
  put(fixed.map((f) => f.y));
  put(fixed.map((f) => f.turbine.hub));
  put(fixed.map((f) => types.indexOf(f.turbine, 1)));
  put(fixed.map((f) => densityFactor(f.turbine, f.climate?.density ?? density)));
  at = a.fill(turbulence, at, at + F * L * K) && at + F * L * K;
  if (counted)
    for (const f of fixed) put(f.counts ? probabilities(spreadOf(f.climate), edges) : new Float64Array(L * K));
  if (at !== n || a.some(Number.isNaN)) throw new Error("The farm's input is incomplete.");
  return { data: a, fixed: F };
}

export class Farm {
  #x;
  #k;

  /** `module` from `compile`, `input` from `farmInput`. */
  constructor(module, input) {
    this.#x = new WebAssembly.Instance(module, {}).exports;
    this.fixed = input.fixed;
    this.#write(input.data);
    this.#k = this.#x.create();
    if (!this.#k) throw new Error("The wake kernel refused the farm.");
  }

  #write(values) {
    const at = this.#x.buffer(values.length); // may move the memory: take the view afterwards
    new Float64Array(this.#x.memory.buffer, at, values.length).set(values);
  }

  #read(n) {
    return new Float64Array(this.#x.memory.buffer, this.#x.buffer_at(), n).slice();
  }

  /** Calculates a layout in full: candidate numbers, -1 for a slot left empty. Returns MWh a year. */
  layout(slots) {
    this.#write(slots);
    const kw = this.#x.full(this.#k);
    if (Number.isNaN(kw)) throw new Error("The layout uses a position that does not exist.");
    return kw * MWH_PER_KW;
  }

  /** MWh a year of the layout as it is now. */
  energy() {
    return this.#x.energy(this.#k) * MWH_PER_KW;
  }

  /** MWh a year of each slot, and of each fixed turbine (0 for those that do not count). */
  each() {
    const all = this.#read(this.#x.per_turbine(this.#k)).map((v) => v * MWH_PER_KW);
    const n = all.length - this.fixed;
    return { slots: all.slice(0, n), fixed: all.slice(n) };
  }

  /** Power (kW) in every flow case, for each slot and then, if any count, each fixed turbine:
   * turbines, directions, speeds, the last running fastest. */
  power() {
    return this.#read(this.#x.power(this.#k));
  }

  /** What moving a slot to a candidate would add (MWh a year); fills the slot if it is empty.
   * Quick, because the other turbines' own wakes are kept as they were at the last `layout`. The
   * error adds up over accepted moves (some 0.05 % of the farm's energy after two), so calculate
   * the layout in full from time to time, and always at the end. */
  price(slot, candidate) {
    return this.#x.price(this.#k, slot, candidate) * MWH_PER_KW;
  }

  /** Carries out the move that was priced last. */
  accept() {
    if (!this.#x.accept(this.#k)) throw new Error("There is no priced move to carry out.");
  }

  /** `price` for many candidates at once. */
  gains(slot, candidates) {
    this.#write(candidates);
    if (!this.#x.gains(this.#k, slot)) throw new Error("A position does not exist.");
    return this.#read(candidates.length).map((v) => v * MWH_PER_KW);
  }

  /** For each candidate, whether it is far enough from all turbines but the slot's own. */
  clear(slot, candidates) {
    this.#write(candidates);
    if (!this.#x.spacing(this.#k, slot)) throw new Error("A position does not exist.");
    return Array.from(this.#read(candidates.length), Boolean);
  }

  close() {
    this.#x.destroy(this.#k);
    this.#k = 0;
  }
}

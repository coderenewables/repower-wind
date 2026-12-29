// The farm as it stands: its energy with wakes, and the wind speed correction that makes the
// model give the energy the farm really produces.

import { densityFactor } from "./turbine.js";
import { Farm, farmInput, MWH_PER_KW, probabilities, spread } from "./wake.js";

const LIMITS = [0.5, 2]; // of the wind speed factor
const SMOOTH = 250; // m, how near a turbine must be for its own factor to rule

/** A climate with all wind speeds multiplied by `factor`. */
export const scaled = (climate, factor) => ({
  ...climate, speed: climate.speed * factor, A: climate.A.map((v) => v * factor),
});

/** The wake kernel's input for the farm. `old`: [{x, y, turbine, climate}]; `neighbours` as from
 * `wakeSources`. The kernel's own slot stays empty (layout [-1]). */
export const oldFarmInput = ({ old, neighbours = [], turbulence, cases }) => farmInput({
  turbine: old[0].turbine, candidates: [old[0]], turbulence, cases,
  density: old.reduce((s, t) => s + t.climate.density, 0) / old.length,
  fixed: [...old.map((t) => ({ ...t, counts: true })), ...neighbours],
});

/**
 * The farm's energy at any wind speed factor, from `Farm.power()` for the input above. Wakes
 * depend on the wind speed bin but not on how often it blows, so one calculation serves all.
 */
export function oldFarmModel(table, { old, cases }) {
  const n = cases.wd.length * cases.ws.length;
  const climates = old.map((t) => spread(t.climate, cases.wd.length));
  const at = (i, factor, of) => {
    const c = climates[i];
    const p = probabilities({ ...c, A: c.A.map((v) => v * factor) }, cases.edges);
    let kw = 0;
    for (let q = 0; q < n; q++) kw += p[q] * of(i, q);
    return kw * MWH_PER_KW;
  };
  const free = old.map(({ turbine: t, climate }) => {
    const s = densityFactor(t, climate.density);
    return cases.ws.map((v) => (v < t.cutIn || v > t.cutOut ? 0 : t.power(Math.min(Math.max(v * s, t.cutIn), t.cutOut))));
  });
  return {
    size: old.length,
    /** MWh a year of turbine i, wakes included, other losses not. */
    energy: (i, factor = 1) => at(i, factor, (j, q) => table[(j + 1) * n + q]), // row 0: the empty slot
    /** The same without wakes. */
    free: (i, factor = 1) => at(i, factor, (j, q) => free[j][q % cases.ws.length]),
  };
}

/** Both steps at once, in this thread. */
export function modelOldFarm(module, setup) {
  const farm = new Farm(module, oldFarmInput(setup));
  farm.layout([-1]);
  const table = farm.power();
  farm.close();
  return oldFarmModel(table, setup);
}

/** The factor at which the rising function `f` reaches `target`, or null outside the limits. */
function solve(f, target) {
  let [lo, hi] = LIMITS;
  if (!(f(lo) <= target && f(hi) >= target)) return null;
  while (hi - lo > 1e-7) {
    const mid = (lo + hi) / 2;
    if (f(mid) < target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * The wind speed factor of every old turbine, from the best that is known:
 * `aep` per turbine (MWh a year), else `total` for the farm, else mean `speeds` at hub height
 * (m/s) with `modelled` ones to compare. `losses`: the share lost to anything but wakes in the
 * given energy (0 when it is before those losses).
 * Returns {from, factors, problems: [text]}.
 */
export function calibrate(model, { aep, total, speeds, modelled, losses = 0, names = [] }) {
  const all = [...Array(model.size).keys()];
  const problems = [];
  let from = "none";
  let factors = all.map(() => 1);
  if (aep) {
    from = "turbine";
    factors = all.map((i) => solve((f) => model.energy(i, f), aep[i] / (1 - losses)));
    all.filter((i) => factors[i] === null).forEach((i) => problems.push(`${names[i] ?? `Turbine ${i + 1}`}: no wind speed between half and twice the atlas's gives its annual energy.`));
  } else if (total) {
    from = "farm";
    const f = solve((v) => all.reduce((s, i) => s + model.energy(i, v), 0), total / (1 - losses));
    if (f === null) problems.push("No wind speed between half and twice the atlas's gives the farm's annual energy.");
    factors = all.map(() => f);
  } else if (speeds) {
    from = "speed";
    factors = all.map((i) => speeds[i] / modelled[i]);
  }
  return { from, factors: problems.length ? null : factors, problems };
}

/** The factor at any position: near an old turbine its own, further away a mean of all, the
 * nearer ones counting more (inverse distance squared). */
export function factorField(points, factors) {
  return (p) => {
    let sum = 0;
    let all = 0;
    points.forEach((q, i) => {
      const w = 1 / ((p.x - q.x) ** 2 + (p.y - q.y) ** 2 + SMOOTH ** 2);
      sum += w * factors[i];
      all += w;
    });
    return sum / all;
  };
}

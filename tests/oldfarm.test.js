import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { calibrate, factorField, modelOldFarm, scaled } from "../app/js/oldfarm.js";
import { makeTurbine } from "../app/js/turbine.js";
import { compile, Farm, farmInput, flowCases, freeEnergy } from "../app/js/wake.js";

const near = (a, b, rel, what = "") => assert.ok(Math.abs(a / b - 1) <= rel, `${what} ${a} against ${b}`);
const sum = (v) => v.reduce((a, b) => a + b, 0);
const module = await compile(readFileSync(new URL("../app/wasm/wake.wasm", import.meta.url)));
const types = [
  makeTurbine({ name: "A", kw: 2000, rotor: 80, hub: 70 }),
  makeTurbine({ name: "B", kw: 1500, rotor: 77, hub: 80 }),
];
const climate = (i) => ({
  speed: 0, density: 1.2 + 0.001 * i,
  freq: Float64Array.from([5, 4, 6, 7, 5, 6, 8, 13, 17, 13, 9, 7], (v) => v / 100),
  A: Float64Array.from({ length: 12 }, (_, s) => 7.6 + 0.1 * i + 0.1 * s), k: new Float64Array(12).fill(2.1),
});
const old = Array.from({ length: 9 }, (_, i) => ({ x: (i % 3) * 350 + 40 * i, y: Math.floor(i / 3) * 420, turbine: types[i % 2], climate: climate(i) }));
const neighbours = [{ x: -700, y: -300, turbine: makeTurbine({ name: "N", kw: 3000, rotor: 115, hub: 100 }), counts: false }];
const cases = flowCases(types, 36);
const setup = { old, neighbours, turbulence: 0.1, cases };

/** What a farm would really produce if the wind were `factors` times the atlas's: a separate run
 * of the wake kernel with the wind changed, not the shortcut that is tested. */
function truth(factors) {
  const farm = new Farm(module, farmInput({
    turbine: types[0], candidates: old, turbulence: 0.1, cases, density: 1.204,
    fixed: [...old.map((t, i) => ({ ...t, climate: scaled(t.climate, factors[i]), counts: true })), ...neighbours],
  }));
  farm.layout([-1]);
  const each = [...farm.each().fixed.slice(0, old.length)];
  farm.close();
  return each;
}
const model = modelOldFarm(module, setup);
const factors = [0.93, 1.02, 1.1, 0.99, 1.05, 0.97, 1.01, 0.9, 1.08];

test("one wake calculation serves every wind speed", () => {
  for (const f of [factors.map(() => 1), factors]) truth(f).forEach((e, i) => near(model.energy(i, f[i]), e, 1e-9, `turbine ${i}`));
  old.forEach((t, i) => near(model.free(i, 1.1), freeEnergy(scaled(t.climate, 1.1), t.turbine, cases), 1e-9));
  assert.ok(sum(old.map((_, i) => model.energy(i))) < 0.97 * sum(old.map((_, i) => model.free(i))), "the farm has wakes");
});

test("the wind factors behind known energies are found", () => {
  const each = calibrate(model, { aep: truth(factors) });
  assert.equal(each.from, "turbine");
  each.factors.forEach((f, i) => near(f, factors[i], 1e-6));
  const total = calibrate(model, { total: 0.89 * sum(truth(factors.map(() => 1.07))), losses: 0.11 });
  assert.equal(total.from, "farm");
  total.factors.forEach((f) => near(f, 1.07, 1e-6));
  const speeds = calibrate(model, { speeds: [7, 7, 7, 7, 7, 7, 7, 7, 7.7], modelled: old.map(() => 7) });
  near(speeds.factors[8], 1.1, 1e-12);
  assert.deepEqual(calibrate(model, {}).factors, factors.map(() => 1));
});

test("an impossible energy is refused and named", () => {
  const aep = truth(factors);
  aep[4] = 25000; // more than the turbine's rated power all year
  const got = calibrate(model, { aep, names: ["T1", "T2", "T3", "T4", "T5"] });
  assert.equal(got.factors, null);
  assert.equal(got.problems.length, 1);
  assert.match(got.problems[0], /^T5: no wind speed/);
  assert.match(calibrate(model, { total: 1 }).problems[0], /farm's annual energy/);
});

test("factors at new positions", () => {
  const f = factorField(old, factors);
  const far = f({ x: 1e6, y: 0 });
  near(far, sum(factors) / 9, 1e-3, "far away the mean:");
  const alone = factorField([{ x: 0, y: 0 }, { x: 5000, y: 0 }], [0.9, 1.1]);
  near(alone({ x: 0, y: 0 }), 0.9, 0.001, "at a turbine its own:");
  near(alone({ x: 2500, y: 0 }), 1, 1e-12, "halfway:");
});

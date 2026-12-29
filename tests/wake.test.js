import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { makeTurbine, parseCurve } from "../app/js/turbine.js";
import { compile, Farm, farmInput, flowCases, freeEnergy, spread } from "../app/js/wake.js";
import { meanSpeed } from "../app/js/wind.js";

const near = (a, b, rel, what = "") => assert.ok(Math.abs(a / b - 1) <= rel, `${what} ${a} against ${b}`);
const read = (name) => readFileSync(new URL(name, import.meta.url));
const module = await compile(read("../app/wasm/wake.wasm"));
// 8 new and 7 old turbines calculated with PyWake's own code
const REF = JSON.parse(read("wake_reference.json"));
const types = REF.types.map((t) => makeTurbine({ ...t, curve: parseCurve(t.curve.map((r) => r.join(" ")).join("\n")) }));
const cases = flowCases(types, 12);
const own = REF.turbines.filter((t) => t.type === 0);
const old = REF.turbines.filter((t) => t.type === 1);
const fixed = (counts) => old.map((t, i) => ({ x: t.x, y: t.y, turbine: types[1], climate: t.climate, counts: counts(i) }));
const spare = [{ x: 1500, y: -1200 }, { x: 5200, y: 3300 }, { x: own[0].x + 100, y: own[0].y }].map((p) => ({ ...p, climate: own[0].climate }));
const farm = (counts, spacing = null) => new Farm(module, farmInput({
  turbine: types[0], candidates: [...own, ...spare], fixed: fixed(counts), turbulence: REF.turbulence, cases, spacing,
}));
const slots = own.map((_, i) => i);
const sum = (v) => v.reduce((a, b) => a + b, 0);

test("energy per turbine equals PyWake's, wakes included", () => {
  const f = farm(() => true);
  const total = f.layout(slots);
  const each = f.each();
  own.forEach((t, i) => near(each.slots[i], t.net, 2e-5, `new turbine ${i}:`));
  old.forEach((t, i) => near(each.fixed[i], t.net, 2e-5, `old turbine ${i}:`));
  near(total, sum(REF.turbines.map((t) => t.net)), 1e-5, "farm:");
  assert.ok(total < 0.97 * sum(REF.turbines.map((t) => t.gross)), "the case has real wakes");
  f.close();
});

test("energy without wakes equals PyWake's", () => {
  for (const t of REF.turbines) near(freeEnergy(t.climate, types[t.type], cases), t.gross, 1e-5);
});

test("neighbours cast wakes but do not count", () => {
  const f = farm((i) => i < 4);
  f.layout(slots);
  const each = f.each();
  own.forEach((t, i) => near(each.slots[i], t.net, 2e-5));
  assert.deepEqual([...each.fixed.slice(4)], [0, 0, 0]);
  assert.ok(each.fixed[0] > 0);
  f.close();
});

test("priced moves add up, and stay close to a full calculation", () => {
  const f = farm(() => true);
  const before = f.layout([...slots.slice(0, -1), -1]);
  const gains = f.gains(7, [7, 8, 9]);
  const gain = f.price(7, 8);
  near(gain, gains[1], 1e-12, "one at a time and together:");
  f.accept();
  near(f.energy(), before + gain, 1e-10, "after the move:");
  const moved = f.price(0, 9);
  f.accept();
  near(f.energy(), before + gain + moved, 1e-10);
  // the other turbines' wakes stand still while moves are priced: a small, known difference
  near(f.layout([9, 1, 2, 3, 4, 5, 6, 8]), before + gain + moved, 1e-3, "in full:");
  assert.throws(() => f.accept(), /no priced move/);
  assert.throws(() => f.layout([99]), /does not exist/);
  f.close();
});

test("spacing between turbines", () => {
  const f = farm(() => true, { along: 800, across: 480, direction: 240, fixedFactor: 1 });
  f.layout([...slots.slice(0, -1), -1]);
  assert.deepEqual([...f.clear(7, [8, 9, 10])], [true, true, false]);
  assert.deepEqual([...f.clear(0, [10])], [true]); // only its own place is near
  f.close();
});

test("a climate keeps its mean speed on more directions", () => {
  const c = own[0].climate;
  const s = spread(c, 36);
  near(sum([...s.freq]), 1, 1e-12);
  near(meanSpeed(s), meanSpeed(c), 1e-12);
  // the three directions of a sector together hold about its frequency
  near(s.freq[23] + s.freq[24] + s.freq[25], c.freq[8] / sum(c.freq), 0.05);
});

test("input with a gap is refused", () => {
  const climate = own[0].climate;
  assert.throws(() => farmInput({ turbine: types[0], candidates: [{ x: NaN, y: 0, climate }], turbulence: 0.1, cases }), /incomplete/);
});

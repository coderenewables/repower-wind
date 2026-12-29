import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { localPool, optimise } from "../app/js/optimise.js";
import { fill, improve } from "../app/js/search.js";
import { candidates } from "../app/js/site.js";
import { makeTurbine } from "../app/js/turbine.js";
import { compile, Farm, farmInput, flowCases, freeEnergy } from "../app/js/wake.js";

const module = await compile(readFileSync(new URL("../app/wasm/wake.wasm", import.meta.url)));
const turbine = makeTurbine({ name: "New", kw: 5000, rotor: 150, hub: 110 });
const old = makeTurbine({ name: "Old", kw: 2000, rotor: 80, hub: 80 });
const cases = flowCases([turbine, old], 12, 1);
const climate = (p) => ({
  speed: 0, density: 1.2, k: new Float64Array(12).fill(2.1),
  freq: Float64Array.from([5, 4, 6, 7, 5, 6, 8, 13, 17, 13, 9, 7], (v) => v / 100),
  A: new Float64Array(12).fill(8.2 + 0.4 * Math.sin(p.x / 500) + 0.2 * Math.cos(p.y / 400)),
});
const spacing = { along: 700, across: 420, direction: 240, fixedFactor: 1 };

function setup(side, step, fixed = []) {
  const site = [[[{ x: 0, y: 0 }, { x: side, y: 0 }, { x: side, y: side }, { x: 0, y: side }]]];
  const { points } = candidates(site, null, step);
  const input = (list) => farmInput({ turbine, candidates: list.map((p) => ({ ...p, climate: climate(p) })), fixed, density: 1.2, turbulence: 0.1, spacing, cases });
  const free = points.map((p) => freeEnergy(climate(p), turbine, cases));
  return { module, input: input(points), points, step, free, energyOf: (list) => new Farm(module, input(list)).layout(list.map((_, i) => i)) };
}
/** Whether all turbines keep the ellipse of the spacing rule: written here a second time. */
function apart(points) {
  const t = (240 * Math.PI) / 180;
  return points.every((p, i) => points.slice(0, i).every((q) => {
    const [dx, dy] = [p.x - q.x, p.y - q.y];
    return ((dx * Math.sin(t) + dy * Math.cos(t)) / 700) ** 2 + ((dx * Math.cos(t) - dy * Math.sin(t)) / 420) ** 2 >= 1 - 1e-9;
  }));
}

test("each turbine goes where it adds most", () => {
  const s = setup(1500, 150);
  const farm = new Farm(module, s.input);
  const { steps, count } = fill(farm, { free: s.free, most: 5, share: 0.5 });
  assert.equal(count, 5);
  // the same, trying every position every time
  const slots = new Array(5).fill(-1);
  let energy = farm.layout(slots);
  for (let n = 0; n < 5; n++) {
    const all = s.points.map((_, i) => i);
    const clear = farm.clear(n, all);
    const gains = farm.gains(n, all).map((g, i) => (clear[i] ? g : -Infinity));
    const top = Math.max(...gains);
    assert.ok(gains[steps[n].candidate] >= top * (1 - 2e-4), `turbine ${n + 1}: ${gains[steps[n].candidate]} of ${top}`);
    slots[n] = steps[n].candidate;
    energy = farm.layout(slots);
    assert.ok(Math.abs(steps[n].energy / energy - 1) < 1e-12);
  }
});

test("improving is repeatable, keeps the spacing and never loses energy", () => {
  const s = setup(2000, 75);
  const farm = new Farm(module, s.input);
  const { steps } = fill(farm, { free: s.free, most: 8, share: 0.5 });
  const start = steps.map((t) => t.candidate);
  const run = (seed) => improve(farm, { points: s.points, step: 75, start, moves: 1500, seed });
  const a = run(1);
  assert.deepEqual(run(1), a);
  assert.notDeepEqual(run(2).slots, a.slots);
  assert.ok(a.energy > steps.at(-1).energy);
  assert.ok(apart(a.slots.map((c) => s.points[c])));
  assert.ok(Math.abs(s.energyOf(a.slots.map((c) => s.points[c])) / a.energy - 1) < 1e-12);
});

test("the layout beats every regular grid of the same number", async () => {
  const s = setup(2200, 75);
  const got = await optimise(localPool(s), { free: s.free, most: 9, share: 0.5, effort: "quick" });
  assert.deepEqual([got.count, got.stop], [9, "limit"]);
  let grid = 0;
  for (let turn = 0; turn < 90; turn += 15) for (const gap of [450, 500, 600, 700, 800, 1000]) {
    const [u, v] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
    const list = [-1, 0, 1].flatMap((i) => [-1, 0, 1].map((j) => ({ x: 1100 + gap * (i * u - j * v), y: 1100 + gap * (i * v + j * u) })));
    if (list.every((p) => p.x >= 0 && p.x <= 2200 && p.y >= 0 && p.y <= 2200) && apart(list)) grid = Math.max(grid, s.energyOf(list));
  }
  assert.ok(grid > 0 && got.energy >= grid, `${got.energy} against ${grid}`);
});

test("the number of turbines follows the rule", async () => {
  const s = setup(2200, 100);
  const run = (most, share) => optimise(localPool(s), { free: s.free, most, share, effort: "quick" });
  const strict = await run(40, 0.95);
  const loose = await run(40, 0.9);
  assert.ok(strict.count < loose.count, `${strict.count} ${loose.count}`);
  for (const [r, share] of [[strict, 0.95], [loose, 0.9]]) {
    assert.equal(r.stop, "share");
    const at = (n) => r.checked.find((c) => c.count === n);
    assert.ok(at(r.count).share >= share, "the last turbine passes");
    assert.ok(at(r.count + 1).share < share, "one more does not");
    assert.equal(r.slots.length, r.count);
  }
  const full = await run(200, 0);
  assert.equal(full.stop, "space");
  assert.ok(full.count > loose.count);
});

test("losses of turbines that stay count against new ones", async () => {
  const stays = [600, 1100, 1600].map((y) => ({ x: 2500, y, turbine: old, climate: climate({ x: 2500, y }), counts: true }));
  const s = setup(2200, 100, stays);
  const got = await optimise(localPool(s), { free: s.free, most: 1, share: 0.5, effort: "quick" });
  assert.ok(got.base > 0);
  assert.ok(got.energy - got.base < s.free[got.slots[0]]);
  assert.ok(Math.abs(got.checked[0].adds - (got.energy - got.base)) < 1e-6);
});

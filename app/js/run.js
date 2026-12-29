// The calculation from the project to the result: wind, old farm, calibration, buildable area,
// layout search, final energy. No page code here, so it also runs in Node.

import { area as areaOf, boundsOf, Projection } from "./geo.js";
import { KINDS } from "./features.js";
import { groupNeighbours, sortNeighbours, turbinesIn, wakeSources } from "./neighbours.js";
import { calibrate, factorField, oldFarmInput, oldFarmModel, scaled } from "./oldfarm.js";
import { optimise } from "./optimise.js";
import { exportLimit, problemsOf } from "./project.js";
import { candidates, outlineAround, Setbacks } from "./site.js";
import { makeTurbine, parseCurve } from "./turbine.js";
import { farmInput, flowCases, freeEnergy, spread } from "./wake.js";
import { loadWind, readLib, SECTORS, UniformWind } from "./wind.js";

const FINE = [72, 0.5]; // directions, and speed step in m/s, of every energy in the result
const COARSE = [36, 1]; // of the search: within 0.1 percentage points of wake loss
const sum = (v) => v.reduce((a, b) => a + b, 0);

/** Thrown for things the user can put right. */
export class InputError extends Error {}

const build = (name, spec) => {
  try {
    return makeTurbine({ ...spec, name, curve: spec.curve ? parseCurve(spec.curve) : null });
  } catch (e) {
    throw new InputError(e.message.startsWith(name) ? e.message : `${name}: ${e.message}`);
  }
};

/** Lets the page draw every now and then during long loops. */
function breather() {
  let last = performance.now();
  return async () => {
    if (performance.now() - last < 40) return;
    await new Promise((done) => setTimeout(done));
    last = performance.now();
  };
}

export const projectionOf = (project) => Projection.forSite(project.turbines);
export const toPlane = (projection, polygons) => polygons.map((rings) => rings.map((ring) => ring.map((p) => projection.toPlane(p))));

/** The site's polygons in the plane. */
export function siteOf(project, projection = projectionOf(project)) {
  return project.outline ? toPlane(projection, project.outline)
    : outlineAround(project.turbines.map((t) => projection.toPlane(t)), project.buffer);
}

/** The box, in degrees, of map features that can matter to the site, and `margin` metres more. */
export function featureBox(project, margin = 0) {
  const projection = projectionOf(project);
  const corners = siteOf(project, projection).flat(2).map((p) => projection.toMap(p));
  return boundsOf(corners, (Math.max(0, ...Object.values(project.distances)) + margin) / 1000);
}

/** Whether the loaded features reach far enough for the site and distances as they are now. An
 * uploaded file does not say which area it covers, so it counts as enough. */
export function featuresReach(project) {
  const has = project.features?.box;
  if (!has) return Boolean(project.features);
  const need = featureBox(project);
  return has.south <= need.south && has.north >= need.north && has.west <= need.west && has.east >= need.east;
}

/** The turbines around the farm, sorted and grouped. */
export async function findNeighbours(project) {
  const projection = projectionOf(project);
  const farm = project.turbines.map((t) => projection.toPlane(t));
  const listed = await turbinesIn(boundsOf(project.turbines, project.reach));
  const placed = listed.turbines.map((t) => ({ ...t, ...projection.toPlane(t) }));
  const sorted = sortNeighbours(farm, placed, project.reach * 1000);
  return { ...sorted, date: listed.date, groups: groupNeighbours(sorted.neighbours) };
}

export async function windOf(project) {
  if (project.lib) return new UniformWind(readLib(project.lib.text), project.lib.roughness, project.lib.density);
  const projection = projectionOf(project);
  const corners = siteOf(project, projection).flat(2).map((p) => projection.toMap(p));
  return loadWind(boundsOf([...corners, ...project.turbines], 0.5));
}

/** The direction, from 0 to under 180, along which most of the wind's energy passes. */
export function prevailing({ freq, A }) {
  const half = SECTORS / 2;
  const axis = Array.from({ length: half }, (_, s) => freq[s] * A[s] ** 3 + freq[s + half] * A[s + half] ** 3);
  return axis.indexOf(Math.max(...axis)) * (360 / SECTORS);
}

/**
 * @param makePool ({module, input, ...}, size) => pool: `workerPool` in a page
 * @param tell called with {stage, done} (done from 0 to 1, or null)
 * Resolves to the result, plain data that a project file can hold.
 */
export async function calculate(project, { module, makePool, tell = () => {} }) {
  const [problem] = problemsOf(project);
  if (problem) throw new InputError(problem);
  const pause = breather();
  const evaluate = async (input, slots, power = false) => {
    const pool = makePool({ module, input }, 1);
    try {
      return await pool.run({ kind: "evaluate", slots, power });
    } finally {
      pool.close();
    }
  };

  // ---------------------------------------------------------------- wind and turbines
  tell({ stage: "Reading the wind and the neighbours", done: null });
  const projection = projectionOf(project);
  const wind = await windOf(project);
  const around = await findNeighbours(project);
  const { sources, leftOut } = wakeSources(around.groups, project.answers);
  const types = Object.fromEntries([...new Set(project.turbines.map((t) => t.type))].map((n) => [n, build(n, project.types[n])]));
  const future = build(project.future.name || "New turbine", project.future);
  const old = project.turbines.map((t) => {
    const turbine = types[t.type];
    return { ...t, ...projection.toPlane(t), turbine, climate: wind.at(t.lat, t.lon, turbine.hub), keep: project.keep.includes(t.id) };
  });
  const blank = old.filter((t) => !t.climate);
  if (blank.length) throw new InputError(`There is no saved wind data for ${blank.length === old.length ? "this farm" : blank.map((t) => t.id).join(", ")}. Upload a wind climate file (.lib) from globalwindatlas.info.`);

  // ---------------------------------------------------------------- the farm as it stands
  tell({ stage: "Calculating the existing farm", done: null });
  const all = [...Object.values(types), ...new Set(sources.map((s) => s.turbine))];
  const oldCases = flowCases(all, ...FINE);
  const setup = { old, neighbours: sources, turbulence: project.turbulence, cases: oldCases };
  const model = oldFarmModel((await evaluate(oldFarmInput(setup), [-1], true)).power, setup);
  const given = old.every((t) => t.aep > 0) ? old.map((t) => t.aep) : null;
  const speeds = old.every((t) => t.speed > 0) ? old.map((t) => t.speed) : null;
  const fit = calibrate(model, {
    aep: given, total: project.total, speeds, modelled: old.map((t) => wind.at(t.lat, t.lon, project.speedHeight ?? t.turbine.hub).speed),
    losses: project.afterLosses ? project.oldLosses : 0, names: old.map((t) => t.id),
  });
  if (!fit.factors) throw new InputError(`${fit.problems.join(" ")} Check the energy, its unit and the turbine specs.`);
  const left = 1 - project.oldLosses;
  const oldResult = old.map((t, i) => {
    const net = model.energy(i, fit.factors[i]);
    return {
      id: t.id, type: t.type, lat: t.lat, lon: t.lon, keep: t.keep, kw: t.turbine.kw, given: t.aep, atlas: t.climate.speed,
      factor: fit.factors[i], speed: t.climate.speed * fit.factors[i], free: model.free(i, fit.factors[i]), net, aep: net * left,
    };
  });
  const factorAt = factorField(old, fit.factors);

  // ---------------------------------------------------------------- where new turbines may stand
  tell({ stage: "Finding possible positions", done: null });
  const site = siteOf(project, projection);
  const features = project.features?.list.map((f) => ({ ...f, segments: f.segments.map((s) => s.map((p) => projection.toPlane(p))) }));
  const setbacks = features ? new Setbacks(features, project.distances) : null;
  const area = candidates(site, setbacks, future.rotor / 2);
  const spots = [];
  for (const p of area.points) {
    const { lat, lon } = projection.toMap(p);
    const climate = wind.at(lat, lon, future.hub);
    if (climate) spots.push({ ...p, lat, lon, climate: scaled(climate, factorAt(p)) });
    await pause();
  }
  const stays = old.map((t, i) => ({ ...t, climate: scaled(t.climate, fit.factors[i]), counts: true })).filter((t) => t.keep);
  const limit = exportLimit(project);
  const keptMw = sum(stays.map((t) => t.turbine.kw)) / 1000;
  const most = Math.floor((limit - keptMw) / (future.kw / 1000) + 1e-9);

  // ---------------------------------------------------------------- how many and where
  const middle = spots[spots.length >> 1]?.climate ?? old[0].climate;
  const direction = project.direction ?? prevailing(middle);
  const spacing = { along: project.along * future.rotor, across: project.across * future.rotor, direction, fixedFactor: 1 };
  const farmOf = (list, cases) => farmInput({
    turbine: future, candidates: list, fixed: [...stays, ...sources], density: middle.density, turbulence: project.turbulence, spacing, cases,
  });
  const cases = [future, ...stays.map((t) => t.turbine), ...sources.map((s) => s.turbine)];
  let found = { count: 0, slots: [], curve: [], checked: [], stop: most < 1 ? "limit" : "space" };
  if (most > 0 && spots.length) {
    tell({ stage: "Adding turbines", done: 0 });
    const coarse = flowCases(cases, ...COARSE);
    const free = [];
    for (const s of spots) {
      free.push(freeEnergy(s.climate, future, coarse));
      await pause();
    }
    const pool = makePool({ module, input: farmOf(spots, coarse), free, points: spots.map(({ x, y }) => ({ x, y })), step: area.step });
    try {
      found = await optimise(pool, { free, most, share: project.share, effort: project.effort, seed: project.seed, tell });
    } finally {
      pool.close();
    }
  }

  // ---------------------------------------------------------------- the new farm, in fine steps
  tell({ stage: "Calculating the new farm", done: null });
  const fine = flowCases(cases, ...FINE);
  const chosen = found.slots.map((c) => spots[c]).sort((a, b) => b.y - a.y || a.x - b.x);
  const each = chosen.length || stays.length ? await evaluate(farmOf(chosen.length ? chosen : [old[0]], fine), chosen.length ? chosen.map((_, i) => i) : [-1]) : { slots: [], fixed: [] };
  const newLeft = 1 - project.newLosses;
  const newResult = chosen.map((p, i) => ({
    id: `N${i + 1}`, type: future.name, lat: p.lat, lon: p.lon, kw: future.kw, speed: p.climate.speed,
    free: freeEnergy(p.climate, future, fine), net: each.slots[i], aep: each.slots[i] * newLeft,
  }));
  const kept = stays.map((t, i) => {
    const before = oldResult.find((o) => o.id === t.id);
    return { ...before, net: each.fixed[i], aep: each.fixed[i] * left, before: before.aep };
  });
  const totals = (list) => ({
    turbines: list.length, mw: sum(list.map((t) => t.kw)) / 1000, free: sum(list.map((t) => t.free)), net: sum(list.map((t) => t.net)), aep: sum(list.map((t) => t.aep)),
  });

  const rose = spread(middle, SECTORS);
  const steep = spots.length ? (Math.max(...spots.map((s) => s.climate.speed)) - Math.min(...spots.map((s) => s.climate.speed))) / middle.speed : 0;
  return {
    calculated: new Date().toISOString().slice(0, 10),
    old: { turbines: oldResult, ...{ totals: totals(oldResult) } },
    new: { turbines: newResult, kept, totals: totals([...newResult, ...kept]) },
    calibration: { from: fit.from, mean: sum(fit.factors) / fit.factors.length, low: Math.min(...fit.factors), high: Math.max(...fit.factors) },
    search: { stop: found.stop, most, limit, curve: found.curve, checked: found.checked, candidates: spots.length, step: area.step, lost: area.points.length - spots.length },
    site: { polygons: site.map((r) => r.map((ring) => ring.map((p) => projection.toMap(p)))), size: sum(site.map(areaOf)) / 1e4, hectares: area.hectares, blocked: area.blocked, checked: Boolean(setbacks), covered: featuresReach(project), source: project.features?.source ?? null, date: project.features?.date ?? null },
    spacing,
    wind: { source: project.lib ? "file" : "atlas", speed: middle.speed, density: middle.density, freq: [...rose.freq], height: future.hub, spread: steep },
    curves: {
      new: { power: future.powerFrom, thrust: future.thrustFrom },
      old: Object.fromEntries(Object.entries(types).map(([n, t]) => [n, { power: t.powerFrom, thrust: t.thrustFrom }])),
    },
    neighbours: {
      date: around.date, used: sources.map((s) => ({ id: s.id, ...projection.toMap(s), name: s.turbine.name })),
      leftOut: leftOut.map((g) => ({ name: g.name, missing: g.missing, count: g.turbines.length, places: g.turbines.map(({ lat, lon }) => ({ lat, lon })) })),
      same: around.same.length, unsure: around.unsure.map(({ id, lat, lon }) => ({ id, lat, lon })),
    },
  };
}

/** The part of the site that each distance rules out, largest first; a place ruled out by several
 * counts for one of them. */
export const ruledOut = (r) => Object.entries(r.site.blocked).sort((a, b) => b[1] - a[1]).filter(([, v]) => v >= 0.0005)
  .map(([k, v]) => `${KINDS[k].name.toLowerCase()} ${(v * 100).toFixed(1)} %`).join("; ");

/** What the reader of a result must know, as sentences: {level: "warning" | "note", text}. */
export function remarks(project, r) {
  const out = [];
  const add = (level, text) => out.push({ level, text });
  const pc = (v) => `${v > 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(1)} %`;
  const c = r.calibration;
  if (c.from === "none") add("warning", "No energy or wind speed was given for the existing farm, so the wind is the atlas's own, unchecked.");
  else if (Math.abs(c.mean - 1) > 0.1) add("warning", `The wind speed had to be changed by ${pc(c.mean - 1)} to match the existing farm. Check the energy, its losses, the hub heights and the power curves.`);
  if (c.high - c.low > 0.2) add("warning", `The wind correction runs from ${pc(c.low - 1)} to ${pc(c.high - 1)} between turbines. Some of the given values may be wrong.`);
  if (!r.site.checked) add("warning", "Distances to houses, roads, power lines and water were not checked.");
  else if (!r.site.covered) add("warning", "The houses, roads, power lines and water were loaded for a smaller area than the site and distances now need. Load them again.");
  const share = sum(Object.values(r.site.blocked));
  if (share > 0.5) add("note", `The distances rule out ${(share * 100).toFixed(0)} % of the site (${ruledOut(r)}).`);
  if (!r.new.turbines.length) add("warning", r.search.most < 1 ? "The export limit leaves no room for a new turbine."
    : r.search.candidates ? "Every position is too near a neighbouring turbine or one that stays, at this spacing. If the neighbours are part of your farm, add them to your file."
      : "There is no position for a new turbine. Look at the site and the distances.");
  else if (r.search.stop === "space") add("note", "The site has no room for a further turbine at this spacing.");
  if (r.wind.spread > 0.25) add("warning", "The wind differs a lot across the site, a sign of steep ground. The atlas and the wake model are not reliable there.");
  if (r.wind.height > 200) add("warning", "The new hub height is above 200 m, where the atlas ends. The wind was carried on upwards.");
  if (r.search.lost) add("note", `${r.search.lost} possible positions have no wind data and were left out.`);
  const missing = sum(r.neighbours.leftOut.map((g) => g.count));
  if (missing) add("warning", `${missing} neighbouring ${missing === 1 ? "turbine was" : "turbines were"} left out: specs not known. Wakes from there are missing in both energies.`);
  if (r.neighbours.unsure.length) add("note", `${r.neighbours.unsure.length} of the neighbouring turbines stand 50 to 200 m from one of yours. Check that they are not your own.`);
  if ([r.curves.new, ...Object.values(r.curves.old)].some((x) => x.power === "basic specs")) add("note", "At least one power curve was made from rated power and rotor diameter. For two real turbines such a curve gave 2 to 5 % more energy than the published one.");
  return out;
}

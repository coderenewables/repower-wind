import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { distance } from "../app/js/geo.js";
import { guessColumns, parseTable, readLayout } from "../app/js/layout.js";
import { localPool } from "../app/js/optimise.js";
import { newProject, problemsOf, readProject, untouched, writeProject } from "../app/js/project.js";
import { calculate, projectionOf, remarks } from "../app/js/run.js";
import { compile } from "../app/js/wake.js";

const read = (name) => readFileSync(new URL(name, import.meta.url));
const module = await compile(read("../app/wasm/wake.wasm"));
const table = parseTable(read("../samples/ten-old-turbines.csv").toString());
const { turbines } = readLayout(table, guessColumns(table.header), { unit: "MWh" });
const sample = (more = {}) => ({
  ...newProject(), turbines, types: { V47: { kw: 660, rotor: 47, hub: 45 } },
  future: { name: "New", kw: 4800, rotor: 133, hub: 90, curve: null }, exportMw: 20, effort: "quick", ...more,
});
const run = (project) => calculate(project, { module, makePool: (setup) => localPool(setup) });
const near = (a, b, rel) => assert.ok(Math.abs(a / b - 1) <= rel, `${a} against ${b}`);
const plain = (v) => JSON.parse(JSON.stringify(v));

test("a farm from its file to the new layout, and back from a project file", async () => {
  const project = sample();
  const r = await run(project);
  // the old farm gives the energy the file says, turbine by turbine
  r.old.turbines.forEach((t, i) => near(t.aep, turbines[i].aep, 1e-5));
  assert.equal(r.new.totals.turbines, 4); // 20 MW hold four of 4.8 MW
  assert.equal(r.search.stop, "limit");
  assert.ok(r.new.totals.aep > 3 * r.old.totals.aep);
  assert.ok(r.new.totals.net < r.new.totals.free);
  const place = projectionOf(project).toPlane.bind(projectionOf(project));
  const spots = r.new.turbines.map(place);
  spots.forEach((p, i) => {
    spots.slice(0, i).forEach((q) => assert.ok(distance(p, q) >= 3 * 133));
    // the buffer is 200 m; the outline is the hull around the farm
    assert.ok(Math.min(...turbines.map((t) => distance(place(t), p))) < 800);
  });
  assert.deepEqual(remarks(project, r).map((x) => x.level), ["warning", "warning", "note"]);

  const again = readProject(writeProject(project, r));
  assert.deepEqual(plain(again.result), plain(r));
  const second = await run(again.project);
  assert.deepEqual(plain({ ...second, calculated: 0 }), plain({ ...r, calculated: 0 }));
  assert.throws(() => readProject("{}"), /not a project file/);
  readProject(writeProject(project).replace("windswap", "repower-it")); // saved under the old name
});

test("houses keep turbines away; turbines that stay are counted", async () => {
  const project = sample({ keep: ["T1", "T2"], distances: { ...newProject().distances, homes: 400 } });
  const at = turbines[6];
  const home = [[at, { lat: at.lat + 1e-4, lon: at.lon }]];
  project.features = { source: "test", date: null, list: [{ kind: "homes", area: false, segments: home }] };
  const r = await run(project);
  const { toPlane } = projectionOf(project);
  const place = toPlane.bind(projectionOf(project));
  assert.ok(r.site.checked && r.site.blocked.homes > 0.1);
  assert.ok(Math.abs(r.site.hectares / r.site.size + r.site.blocked.homes - 1) < 0.02);
  const tight = { ...r, site: { ...r.site, blocked: { water: 0.02, homes: 0.6 } } };
  assert.match(remarks(project, tight).map((x) => x.text).join(), /The distances rule out 62 % of the site \(homes.* 60.0 %; rivers and lakes 2.0 %\)/);
  for (const t of r.new.turbines) assert.ok(distance(place(t), place(at)) >= 400);
  assert.equal(r.new.kept.length, 2);
  assert.equal(r.search.most, 3); // 20 MW less the 1.32 MW that stay
  for (const k of r.new.kept) assert.ok(k.aep > 0 && k.aep !== k.before);
  near(r.new.totals.mw, r.new.turbines.length * 4.8 + 1.32, 1e-12);
});

test("when nothing fits, the reason is the right one", async () => {
  // one turbine from the middle: the list knows the other nine, and they stand too near
  const some = await run(sample({ turbines: turbines.slice(4, 5) }));
  assert.equal(some.new.turbines.length, 0);
  assert.ok(remarks(sample(), some).some((x) => /too near a neighbouring turbine/.test(x.text)));
  const small = await run(sample({ exportMw: null }));
  assert.equal(small.new.turbines.length, 1); // 6.6 MW hold one of 4.8 MW
  const none = await run(sample({ exportMw: 4 }));
  assert.ok(remarks(sample(), none).some((x) => /export limit leaves no room/.test(x.text)));
});

test("no run without the specs, and the reason in words", async () => {
  assert.deepEqual(problemsOf(sample()), []);
  const project = sample({ types: { V47: { kw: 660, rotor: 47, hub: null } } });
  await assert.rejects(run(project), /Existing turbine V47: enter the hub height/);
  await assert.rejects(run(sample({ future: { name: "", kw: 4800, rotor: null, hub: null } })), /New turbine: enter the rotor diameter, hub height/);
  assert.deepEqual(problemsOf(newProject()), ["Upload the layout of the existing farm.", "New turbine: enter the rated power, rotor diameter, hub height."]);
  const wrongUnit = sample({ turbines: turbines.map((t) => ({ ...t, aep: t.aep * 1000 })) });
  await assert.rejects(run(wrongUnit), /T1: no wind speed.*Check the energy, its unit/);
  const desert = sample({ turbines: turbines.map((t) => ({ ...t, lat: t.lat - 31, lon: t.lon + 2 })) });
  await assert.rejects(run(desert), /no saved wind data for this farm/);
});

test("the report can name every setting left as it was", () => {
  assert.equal(untouched(newProject()).length, 14);
  assert.equal(untouched({ ...sample(), share: 0.7, along: 6 }).length, 11);
});

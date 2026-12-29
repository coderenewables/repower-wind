import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutCsv, layoutGeoJson } from "../app/js/exports.js";
import { guessColumns, parseTable, readLayout } from "../app/js/layout.js";
import { ticks } from "../app/js/ui/charts.js";

const project = {
  types: { 'Old, "2" MW': { kw: 2000, rotor: 80, hub: 78 } }, future: { name: "New", kw: 5000, rotor: 150, hub: 120 },
};
const at = (lat, lon) => ({ lat, lon });
const result = {
  new: {
    turbines: [{ id: "N1", type: "New", ...at(55.1, 9.1), speed: 8.123, aep: 17123.45 }],
    kept: [{ id: "A;1", type: 'Old, "2" MW', keep: true, ...at(55.2, 9.2), speed: 7, aep: 5000 }],
  },
  old: { turbines: [{ id: "A;1", type: 'Old, "2" MW', keep: true, ...at(55.2, 9.2), speed: 7, aep: 5100 }, { id: "B", type: 'Old, "2" MW', keep: false, ...at(55.3, 9.3), speed: 7, aep: 5200 }] },
  site: { polygons: [[[at(55, 9), at(55, 10), at(56, 10)]]] },
};

test("the CSV of the new layout can be uploaded again", () => {
  const table = parseTable(layoutCsv(project, result));
  const { turbines, problems } = readLayout(table, guessColumns(table.header), { unit: "MWh" });
  assert.deepEqual(problems, []);
  assert.deepEqual(turbines, [
    { id: "N1", lat: 55.1, lon: 9.1, type: "New", speed: 8.12, aep: 17123.5 },
    { id: "A;1", lat: 55.2, lon: 9.2, type: 'Old, "2" MW', speed: 7, aep: 5000 },
  ]);
  assert.deepEqual(table.rows.map((r) => r.slice(6)), [["5000", "150", "120", "new"], ["2000", "80", "78", "stays"]]);
});

test("the GeoJSON holds the site and every turbine once", () => {
  const { features } = JSON.parse(layoutGeoJson(project, result));
  assert.deepEqual(features.map((f) => [f.properties.status, f.properties.id]), [["site", undefined], ["new", "N1"], ["stays", "A;1"], ["removed", "B"]]);
  assert.deepEqual(features[0].geometry.coordinates, [[[[9, 55], [10, 55], [10, 56], [9, 55]]]]);
  assert.deepEqual(features[1].geometry.coordinates, [9.1, 55.1]);
});

test("axis steps are round and reach the top", () => {
  assert.deepEqual(ticks(100), [0, 25, 50, 75, 100]);
  assert.deepEqual(ticks(91), [0, 25, 50, 75, 100]);
  for (const top of [0.7, 3, 18.4, 260, 1234, 99999]) assert.ok(ticks(top).at(-1) >= top && ticks(top).length <= 6, `${ticks(top)}`);
});

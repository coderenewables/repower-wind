import assert from "node:assert/strict";
import { test } from "node:test";
import { boundsOf, Projection } from "../app/js/geo.js";
import { groupNeighbours, sortNeighbours, turbinesIn, wakeSources } from "../app/js/neighbours.js";

test("turbines are found across tile borders", async () => {
  const box = { south: 54.9, north: 55.1, west: 8.7, east: 9.3 };
  const all = await turbinesIn(box);
  assert.match(all.date, /^\d{4}-\d\d-\d\d/);
  const north = await turbinesIn({ ...box, south: 55 });
  const south = await turbinesIn({ ...box, north: 54.99999999 });
  assert.ok(north.turbines.length > 5 && south.turbines.length > 5);
  assert.equal(all.turbines.length, north.turbines.length + south.turbines.length);
  for (const t of all.turbines) {
    assert.ok(t.lat >= box.south && t.lat <= box.north && t.lon >= box.west && t.lon <= box.east);
    assert.ok(t.kw === null || t.kw > 0);
  }
  assert.deepEqual((await turbinesIn({ south: 25, north: 25.1, west: 10, east: 10.1 })).turbines, []);
});

const at = (x, y, more = {}) => ({ id: `n${x}`, x, y, manufacturer: "", model: "", kw: null, rotor: null, hub: null, ...more });

test("listed turbines that are the farm's own are left out", () => {
  const farm = [{ x: 0, y: 0 }, { x: 400, y: 0 }];
  const { neighbours, same, unsure } = sortNeighbours(farm, [at(30, 30), at(550, 0), at(5000, 0), at(20000, 0)], 10000);
  assert.deepEqual([same, neighbours, unsure].map((l) => l.map((t) => t.x)), [[30], [550, 5000], [550]]);
});

test("specs come from the tags or the user, never from anywhere else", () => {
  const e82 = { manufacturer: "Enercon", model: "E-82", kw: 2300, rotor: 82 };
  const list = [at(1, 0, { ...e82, hub: 108 }), at(2, 0, e82), at(3, 0, e82), at(4, 0), at(5, 0, { ...e82, hub: 30 })];
  const groups = groupNeighbours(list);
  // the one tagged 30 m is in the first group: its blades would touch the ground
  assert.deepEqual([groups[0].name, groups[0].turbines.length, groups[0].missing], ["Enercon E-82", 3, ["hub height"]]);
  const rest = groups.slice(1).map((g) => [g.name, g.missing.length]).sort();
  assert.deepEqual(rest, [["Enercon E-82", 0], ["Unknown type", 3]]);
  const none = wakeSources(groups);
  assert.deepEqual(none.sources.map((s) => s.id), ["n1"]);
  assert.equal(none.leftOut.length, 2);
  const some = wakeSources(groups, { [groups[0].key]: { hub: 98 } });
  assert.deepEqual(some.sources.map((s) => s.id).sort(), ["n1", "n2", "n3", "n5"]);
  assert.equal(some.sources.find((s) => s.id === "n2").turbine.hub, 98);
  assert.equal(some.sources.find((s) => s.id === "n1").turbine.hub, 108);
  assert.deepEqual(some.leftOut.map((g) => g.name), ["Unknown type"]);
});

test("a real farm finds itself in the list", async () => {
  const { turbines } = await turbinesIn({ south: 54.95, north: 55, west: 8.9, east: 9 });
  const place = Projection.forSite(turbines);
  const listed = turbines.map((t) => ({ ...t, ...place.toPlane(t) }));
  const farm = listed.slice(0, 3);
  const { same } = sortNeighbours(farm, listed, 1e5);
  assert.ok(farm.every((t) => same.includes(t)));
  const b = boundsOf(farm, 10);
  assert.ok(b.north - b.south > 0.17);
});

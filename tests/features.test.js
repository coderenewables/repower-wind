import assert from "node:assert/strict";
import { test } from "node:test";
import { download, fromFile, fromOverpass, KINDS, kindOf, query } from "../app/js/features.js";
import { Projection } from "../app/js/geo.js";

const place = Projection.forSite([{ lat: 55, lon: 9 }]);
const g = (...points) => points.map(([lat, lon]) => ({ lat, lon }));
const house = { type: "way", tags: { building: "yes" }, geometry: g([55, 9], [55, 9.001], [55.001, 9.001], [55, 9]) };
const road = { type: "way", tags: { highway: "tertiary" }, geometry: g([55, 9], [55.01, 9.01]) };
const track = { type: "way", tags: { highway: "track" }, geometry: g([55, 9], [55.01, 9.01]) };
const lake = { type: "relation", tags: { type: "multipolygon", natural: "water" }, members: [
  { type: "way", role: "outer", geometry: g([55, 9], [55, 9.1]) }, { type: "way", role: "outer", geometry: g([55, 9.1], [55.1, 9.1], [55, 9]) }] };
const good = { osm3s: { timestamp_osm_base: "2026-12-29T10:00:00Z" }, elements: [house, road, track, lake] };
const answer = (data, status = 200) => ({ ok: status === 200, status, json: async () => data });

test("tags decide the kind, and unknown buildings count as homes", () => {
  const kinds = (tags) => kindOf(tags);
  assert.equal(kinds({ building: "yes" }), "homes");
  assert.equal(kinds({ building: "farm" }), "homes");
  assert.equal(kinds({ building: "barn" }), "buildings");
  assert.equal(kinds({ building: "yes", power: "substation" }), "buildings");
  assert.equal(kinds({ highway: "secondary_link" }), "roads");
  assert.equal(kinds({ highway: "path" }), null);
  assert.equal(kinds({ power: "minor_line" }), "power");
  assert.equal(kinds({ power: "generator" }), null);
  assert.equal(kinds({ waterway: "ditch" }), null);
  for (const k of Object.values(KINDS)) assert.ok(k.distance > 0);
});

test("an answer is read into features", () => {
  const f = fromOverpass(good, place);
  assert.deepEqual(f.map((x) => [x.kind, x.area, x.segments.length]), [["homes", true, 3], ["roads", false, 1], ["water", true, 3]]);
});

test("a failed, cut short or empty answer is never taken for an empty map", async () => {
  const box = { south: 55, north: 55.1, west: 9, east: 9.1 };
  const answers = [
    async () => { throw new TypeError("network down"); },
    async () => answer({}, 504),
    async () => answer({ elements: [house], remark: "runtime error: Query timed out" }),
    async () => answer({ elements: [] }),
    async () => answer(good),
  ];
  const servers = answers.map((_, i) => `https://s${i}.example/api`);
  const get = (all) => (url) => all[Number(new URL(url).host[1])]();
  const got = await download(box, place, { servers, get: get(answers) });
  assert.deepEqual([got.server, got.date, got.features.length], ["s4.example", "2026-12-29", 3]);
  await assert.rejects(download(box, place, { servers: servers.slice(0, 4), get: get(answers) }), (e) => {
    assert.equal(e.failures.length, 4);
    assert.match(e.message, /network down.*504.*timed out.*no feature at all.*upload a file/);
    return true;
  });
  assert.match(query(box), /way\["building"\]\["building"!="no"\]\(55\.0000,9\.0000,55\.1000,9\.1000\)/);
});

test("an uploaded GeoJSON file", () => {
  const file = { type: "FeatureCollection", features: [
    { type: "Feature", properties: { building: "house" }, geometry: { type: "Polygon", coordinates: [[[9, 55], [9.001, 55], [9.001, 55.001], [9, 55]]] } },
    { type: "Feature", properties: { name: "Mast" }, geometry: { type: "Point", coordinates: [9.01, 55.01] } },
    { type: "Feature", properties: null, geometry: { type: "MultiLineString", coordinates: [[[9, 55], [9.1, 55]], [[9, 55.1], [9.1, 55.1], [9.2, 55.1]]] } },
  ] };
  const f = fromFile(JSON.stringify(file), place);
  assert.deepEqual(f.map((x) => [x.kind, x.area, x.segments.length]), [["homes", true, 3], ["other", false, 1], ["other", false, 1], ["other", false, 2]]);
  assert.equal(fromFile(JSON.stringify(good), place).length, 3);
  assert.throws(() => fromFile("<kml/>", place), /not GeoJSON/);
  assert.throws(() => fromFile('{"type":"FeatureCollection","features":[]}', place), /no features/);
  file.features[1].geometry.coordinates = [500000, 6000000];
  assert.throws(() => fromFile(JSON.stringify(file), place), /degrees/);
});

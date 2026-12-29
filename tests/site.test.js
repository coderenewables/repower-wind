import assert from "node:assert/strict";
import { test } from "node:test";
import { area, inPolygon } from "../app/js/geo.js";
import { awayFrom, candidates, outlineAround, readOutline, Setbacks } from "../app/js/site.js";

const near = (a, b, rel, what = "") => assert.ok(Math.abs(a / b - 1) <= rel, `${what} ${a} against ${b}`);
const ring = (...p) => p.map(([x, y]) => ({ x, y }));
const loop = (r) => r.map((a, i) => [a, r[(i + 1) % r.length]]);

test("the outline keeps its distance around each group", () => {
  const old = ring([0, 0], [400, 0], [800, 100], [5000, 0]);
  const site = outlineAround(old, 200);
  assert.equal(site.length, 2);
  near(area(site[1]), Math.PI * 200 ** 2, 0.02, "around a single turbine a circle:");
  for (const p of old) for (let t = 0; t < 6.3; t += 0.1) {
    const q = { x: p.x + 199.9 * Math.cos(t), y: p.y + 199.9 * Math.sin(t) };
    assert.ok(site.some((s) => inPolygon(q, s)), "within the buffer");
  }
  assert.ok(!site.some((s) => inPolygon({ x: 400, y: -202 }, s)));
});

// A second way to decide: many points along every line, and the angle a surface is seen under.
function tooNear(p, features, distances) {
  return features.some((f) => {
    const reach = distances[f.kind];
    for (const [a, b] of f.segments) {
      const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2));
      for (let i = 0; i <= n; i++) if (Math.hypot(a.x + ((b.x - a.x) * i) / n - p.x, a.y + ((b.y - a.y) * i) / n - p.y) < reach) return true;
    }
    if (!f.area) return false;
    const turn = f.segments.reduce((s, [a, b]) => {
      const [u, v] = [Math.atan2(a.y - p.y, a.x - p.x), Math.atan2(b.y - p.y, b.x - p.x)];
      return s + Math.atan2(Math.sin(v - u), Math.cos(v - u));
    }, 0);
    return Math.abs(turn) > 3;
  });
}

test("no candidate is inside a setback, and none is left out without reason", () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const features = [];
  for (let i = 0; i < 60; i++) {
    const [x, y, w] = [random() * 6000, random() * 5000, 8 + random() * 20];
    features.push({ kind: "homes", area: true, segments: loop(ring([x, y], [x + w, y + 3], [x + w - 2, y + w], [x, y + w])) });
  }
  features.push({ kind: "roads", area: false, segments: loop(ring([-500, 900], [2800, 2100], [7000, 1500])).slice(0, 2) });
  features.push({ kind: "water", area: true, segments: loop(ring([3000, 2500], [4600, 2600], [4400, 4100], [2900, 3900])) });
  const distances = { homes: 420, roads: 130, water: 40 };
  const site = [[ring([0, 0], [6000, 300], [5500, 5000], [200, 4700]), ring([1000, 3500], [1600, 3500], [1600, 4200])]];
  const setbacks = new Setbacks(features, distances);
  const { points, step, hectares, blocked } = candidates(site, setbacks, 80);
  assert.equal(step, 80);
  assert.ok(points.length > 200 && points.length < 5000, String(points.length));
  for (const p of points) {
    assert.ok(inPolygon(p, site[0]));
    assert.ok(!tooNear(p, features, distances), `${p.x}, ${p.y}`);
  }
  const every = candidates(site, null, 80).points;
  const kept = new Set(points.map((p) => `${p.x}_${p.y}`));
  let left = 0;
  // a millimetre of tolerance would need finer sampling: allow 1.1 m at the edge of a setback
  const wider = Object.fromEntries(Object.entries(distances).map(([k, v]) => [k, v + 1.1]));
  for (const p of every) if (!kept.has(`${p.x}_${p.y}`)) {
    left++;
    assert.ok(tooNear(p, features, wider), `${p.x}, ${p.y} was left out`);
  }
  near(Object.values(blocked).reduce((a, b) => a + b, 0), left / every.length, 1e-9);
  near(every.length * 80 * 80 * 0.866 / 1e4, area(site[0]) / 1e4, 0.03, "area:");
  near(hectares, points.length * 80 * 80 * 0.866 / 1e4, 1e-3);
  assert.equal(new Setbacks(features, { homes: 0 }).conflict({ x: 3700, y: 3200 }), null, "switched off");
});

test("a large site gets a wider grid", () => {
  const { points, step } = candidates([[ring([0, 0], [10000, 0], [10000, 10000], [0, 10000])]], null, 80, 3000);
  assert.ok(points.length <= 3000 && points.length > 2000 && step > 80, `${points.length} at ${step}`);
  assert.equal(awayFrom(ring([0, 0], [300, 0]), ring([250, 0]), 100).length, 1);
});

test("outline files", () => {
  const corners = [[9, 55], [9.1, 55], [9.1, 55.1], [9, 55]];
  const json = JSON.stringify({ type: "FeatureCollection", features: [{ type: "Feature", geometry: { type: "Polygon", coordinates: [corners] } }] });
  const hole = "9.02,55.01,0 9.03,55.01,0 9.03,55.02,0 9.02,55.01,0";
  const kml = `<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><Polygon><outerBoundaryIs><LinearRing><coordinates>
    ${corners.map((c) => c.join(",") + ",0").join("\n ")}</coordinates></LinearRing></outerBoundaryIs><innerBoundaryIs><LinearRing><coordinates>${hole}</coordinates></LinearRing></innerBoundaryIs></Polygon></Placemark></kml>`;
  const [a] = readOutline(json);
  const [b] = readOutline(kml);
  assert.deepEqual(a, [[{ lat: 55, lon: 9 }, { lat: 55, lon: 9.1 }, { lat: 55.1, lon: 9.1 }]]);
  assert.deepEqual(b[0], a[0]);
  assert.equal(b[1].length, 3);
  assert.throws(() => readOutline("hello"), /neither/);
  assert.throws(() => readOutline("<kml></kml>"), /no polygon/);
  assert.throws(() => readOutline('{"type":"Polygon","coordinates":[[[500000,6000000],[1,1],[2,2],[500000,6000000]]]}'), /degrees/);
});

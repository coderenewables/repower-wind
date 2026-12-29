import assert from "node:assert/strict";
import { test } from "node:test";
import { area, boundsOf, clusters, convexHull, inPolygon, Projection, toSegment2 } from "../app/js/geo.js";

// from pyproj (PROJ): UTM, and transverse Mercator with scale 1 on another meridian
const PLACES = [
  { lat: 53.0, lon: 8.9, zone: 32, x: 493288.9638, y: 5872275.2049, lon0: 11, x2: -140979.4961, y2: 5876684.1177 },
  { lat: -33.4, lon: -70.6, zone: 19, x: 351205.0646, y: 6303223.7507, lon0: -69, x2: -148854.4772, y2: -3698255.5516 },
  { lat: 60.4, lon: -1.3, zone: 30, x: 593668.0332, y: 6697168.0113, lon0: 1, x2: -126770.1413, y2: 6700851.9109 },
  { lat: 35.1, lon: -118.4, zone: 11, x: 372398.9624, y: 3885029.2803, lon0: -116, x2: -218846.5883, y2: 3888323.5041 },
  { lat: -0.5, lon: 36.6, zone: 37, x: 232871.5462, y: 9944686.1185, lon0: 39, x2: -267235.3479, y2: -55336.0159 },
  { lat: 78.0, lon: 15.0, zone: 33, x: 500000.0, y: 8658369.5858, lon0: 17, x2: -46429.5893, y2: 8662627.0481 },
  { lat: -45.9, lon: 170.5, zone: 59, x: 461214.1707, y: 4916941.5624, lon0: 172, x2: -116403.6954, y2: -5086065.24 },
];
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} against ${b}`);

test("projection matches PROJ to a millimetre, both ways", () => {
  for (const p of PLACES)
    for (const [proj, x, y] of [
      [Projection.utm(p.zone, p.lat < 0), p.x, p.y],
      [new Projection({ lon0: p.lon0 }), p.x2, p.y2],
    ]) {
      const got = proj.toPlane(p);
      near(got.x, x, 1e-3, "x");
      near(got.y, y, 1e-3, "y");
      const back = proj.toMap({ x, y });
      near(back.lat, p.lat, 1e-8, "lat");
      near(back.lon, p.lon, 1e-8, "lon");
    }
});

test("the site projection is centred, true to north and to scale", () => {
  const p = Projection.forSite([{ lat: 50, lon: 7 }, { lat: 50.1, lon: 7.2 }]);
  const c = p.toPlane({ lat: 50.05, lon: 7.1 });
  near(c.x, 0, 1e-6, "x");
  near(c.y, 0, 1e-6, "y");
  const n = p.toPlane({ lat: 50.06, lon: 7.1 });
  near(n.x, 0, 1e-6, "north");
  near(n.y, 1112.29, 0.05, "a hundredth of a degree of latitude at 50 N");
  const date = Projection.forSite([{ lat: -17, lon: 179.95 }]).toPlane({ lat: -17, lon: -179.95 });
  near(date.x, 10650, 20, "across the date line");
});

test("polygons, distances and hulls", () => {
  const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  const hole = [{ x: 4, y: 4 }, { x: 6, y: 4 }, { x: 6, y: 6 }, { x: 4, y: 6 }];
  assert.ok(inPolygon({ x: 2, y: 5 }, [square, hole]));
  assert.ok(!inPolygon({ x: 5, y: 5 }, [square, hole]));
  assert.ok(!inPolygon({ x: 12, y: 5 }, [square, hole]));
  assert.equal(area([square, hole]), 96);
  assert.equal(toSegment2({ x: 5, y: 3 }, square[0], square[1]), 9);
  assert.equal(toSegment2({ x: 13, y: 4 }, square[0], square[1]), 25);
  assert.equal(convexHull([...square, { x: 5, y: 5 }, { x: 5, y: 0 }]).length, 4);
  assert.deepEqual(clusters([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 5, y: 0 }, { x: 9, y: 0 }], 6), [[0, 2, 3], [1]]);
  const b = boundsOf([{ lat: 60, lon: 5 }], 11.12);
  near(b.north, 60.1, 1e-6, "north");
  near(b.east - 5, 0.2006, 1e-3, "east");
});

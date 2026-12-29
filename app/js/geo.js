// Map projection and plane geometry. Positions are {lat, lon} in degrees (WGS 84); in the plane
// they are {x, y} in metres, x to the east and y to the north.

const A = 6378137;
const F = 1 / 298.257223563;
const N = F / (2 - F);
const E = Math.sqrt(F * (2 - F));
const RADIUS = (A / (1 + N)) * (1 + N ** 2 / 4 + N ** 4 / 64);
// Krueger's series to the fourth order: better than a millimetre within 3000 km of the meridian
const ALPHA = [
  N / 2 - (2 / 3) * N ** 2 + (5 / 16) * N ** 3 + (41 / 180) * N ** 4,
  (13 / 48) * N ** 2 - (3 / 5) * N ** 3 + (557 / 1440) * N ** 4,
  (61 / 240) * N ** 3 - (103 / 140) * N ** 4,
  (49561 / 161280) * N ** 4,
];
const BETA = [
  N / 2 - (2 / 3) * N ** 2 + (37 / 96) * N ** 3 - (1 / 360) * N ** 4,
  (1 / 48) * N ** 2 + (1 / 15) * N ** 3 - (437 / 1440) * N ** 4,
  (17 / 480) * N ** 3 - (37 / 840) * N ** 4,
  (4397 / 161280) * N ** 4,
];
const RAD = Math.PI / 180;

/** A transverse Mercator projection. */
export class Projection {
  constructor({ lon0, scale = 1, east0 = 0, north0 = 0 }) {
    Object.assign(this, { lon0, scale, east0, north0 });
  }

  /** The projection of a site: centred on it, so that north is north and a metre is a metre. */
  static forSite(points) {
    const lon0 = middle(points.map((p) => p.lon));
    const p = new Projection({ lon0 });
    p.north0 = -p.toPlane({ lat: middle(points.map((q) => q.lat)), lon: lon0 }).y;
    return p;
  }

  static utm(zone, south) {
    return new Projection({ lon0: zone * 6 - 183, scale: 0.9996, east0: 500000, north0: south ? 1e7 : 0 });
  }

  toPlane({ lat, lon }) {
    const s = Math.sin(lat * RAD);
    const t = Math.sinh(Math.atanh(s) - E * Math.atanh(E * s));
    const dl = ((((lon - this.lon0 + 180) % 360) + 360) % 360 - 180) * RAD;
    const xi = Math.atan2(t, Math.cos(dl));
    const eta = Math.asinh(Math.sin(dl) / Math.hypot(t, Math.cos(dl)));
    let x = eta;
    let y = xi;
    ALPHA.forEach((a, i) => {
      const j = 2 * (i + 1);
      x += a * Math.cos(j * xi) * Math.sinh(j * eta);
      y += a * Math.sin(j * xi) * Math.cosh(j * eta);
    });
    const m = this.scale * RADIUS;
    return { x: this.east0 + m * x, y: this.north0 + m * y };
  }

  toMap({ x, y }) {
    const m = this.scale * RADIUS;
    const xi = (y - this.north0) / m;
    const eta = (x - this.east0) / m;
    let u = xi;
    let v = eta;
    BETA.forEach((b, i) => {
      const j = 2 * (i + 1);
      u -= b * Math.sin(j * xi) * Math.cosh(j * eta);
      v -= b * Math.cos(j * xi) * Math.sinh(j * eta);
    });
    const tau = Math.sin(u) / Math.hypot(Math.sinh(v), Math.cos(u));
    let t = tau;
    for (let i = 0; i < 4; i++) {
      const s = t / Math.hypot(1, t);
      const sigma = Math.sinh(E * Math.atanh(E * s));
      const ti = t * Math.hypot(1, sigma) - sigma * Math.hypot(1, t);
      t += ((tau - ti) / Math.hypot(1, ti)) * ((1 + (1 - E * E) * t * t) / ((1 - E * E) * Math.hypot(1, t)));
    }
    const lon = this.lon0 + Math.atan2(Math.sinh(v), Math.cos(u)) / RAD;
    return { lat: Math.atan(t) / RAD, lon: ((lon + 540) % 360) - 180 };
  }
}

const middle = (v) => (Math.min(...v) + Math.max(...v)) / 2;

export const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** Degrees around `points` ({lat, lon}) with a margin in km. */
export function boundsOf(points, km = 0) {
  const lats = points.map((p) => p.lat);
  const lons = points.map((p) => p.lon);
  const d = km / 111.2;
  const [south, north] = [Math.min(...lats) - d, Math.max(...lats) + d];
  const e = d / Math.max(Math.cos(Math.max(Math.abs(south), Math.abs(north)) * RAD), 0.05);
  return { south, north, west: Math.min(...lons) - e, east: Math.max(...lons) + e };
}

/** Whether a point lies in a polygon: an array of rings, the first the outline, the rest holes. */
export function inPolygon(p, rings) {
  let inside = false;
  for (const ring of rings)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i];
      const b = ring[j];
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
  return inside;
}

/** Squared distance from a point to the segment a-b. */
export function toSegment2(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return (p.x - a.x - t * dx) ** 2 + (p.y - a.y - t * dy) ** 2;
}

/** Convex hull, counter-clockwise. */
export function convexHull(points) {
  const s = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (s.length < 3) return s;
  const half = (list) => {
    const h = [];
    for (const p of list) {
      while (h.length > 1) {
        const [a, b] = h.slice(-2);
        if ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) > 0) break;
        h.pop();
      }
      h.push(p);
    }
    return h.slice(0, -1);
  };
  return [...half(s), ...half(s.reverse())];
}

/** Area of a polygon (rings as in `inPolygon`) in m2. */
export function area(rings) {
  const one = (r) => Math.abs(r.reduce((sum, p, i) => {
    const q = r[(i + 1) % r.length];
    return sum + p.x * q.y - q.x * p.y;
  }, 0)) / 2;
  return rings.reduce((sum, r, i) => sum + (i ? -1 : 1) * one(r), 0);
}

/** Groups points that are linked by steps of at most `reach` metres; returns arrays of indices. */
export function clusters(points, reach) {
  const left = new Set(points.keys());
  const out = [];
  while (left.size) {
    const [first] = left;
    left.delete(first);
    const group = [first];
    for (let i = 0; i < group.length; i++)
      for (const j of left)
        if (distance(points[group[i]], points[j]) <= reach) {
          left.delete(j);
          group.push(j);
        }
    out.push(group.sort((a, b) => a - b));
  }
  return out;
}

/** A closed ring with fewer corners, none further than `off` metres from the old line
 * (Douglas-Peucker, started from the two corners furthest apart). */
export function simplify(ring, off) {
  if (ring.length < 5) return ring;
  const far = (from) => ring.reduce((b, p, i) => (distance(p, from) > distance(ring[b], from) ? i : b), 0);
  const a = far(ring[0]);
  const b = far(ring[a]);
  const [i, j] = [Math.min(a, b), Math.max(a, b)];
  const thin = (line) => {
    if (line.length < 3) return line;
    const [s, e] = [line[0], line.at(-1)];
    let top = 0;
    let at = 0;
    line.forEach((p, q) => {
      const d = toSegment2(p, s, e);
      if (d > top) [top, at] = [d, q];
    });
    return top <= off * off ? [s, e] : [...thin(line.slice(0, at + 1)).slice(0, -1), ...thin(line.slice(at))];
  };
  const out = [...thin(ring.slice(i, j + 1)).slice(0, -1), ...thin([...ring.slice(j), ...ring.slice(0, i + 1)]).slice(0, -1)];
  return out.length < 3 ? ring : out;
}

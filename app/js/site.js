// The area for new turbines: the site's outline less the distances to houses, roads and so on.

import { clusters, convexHull, distance, inPolygon, toSegment2 } from "./geo.js";

/** Outline around the old turbines: every point within `buffer` metres of a group's hull. Turbines
 * more than `reach` apart are separate groups. Returns polygons, each an array of rings. */
export function outlineAround(points, buffer, reach = 1500) {
  const corners = 32;
  const r = buffer / Math.cos(Math.PI / corners); // so that the corners' sides, too, are that far
  return clusters(points, reach).map((group) => [convexHull(group.flatMap((i) =>
    Array.from({ length: corners }, (_, q) => {
      const t = (2 * Math.PI * q) / corners;
      return { x: points[i].x + r * Math.cos(t), y: points[i].y + r * Math.sin(t) };
    })))]);
}

/** Polygons ({lat, lon} rings) of a GeoJSON or KML file. */
export function readOutline(text) {
  const polygons = /^\s*</.test(text) ? fromKml(text) : fromGeoJson(text);
  if (!polygons.length) throw new Error("The file has no polygon in it.");
  for (const p of polygons.flat(2))
    if (!(Math.abs(p.lat) <= 84 && Math.abs(p.lon) <= 180)) throw new Error("The outline's coordinates are not longitude and latitude in degrees.");
  return polygons.map((rings) => rings.map((ring) => {
    const [a, b] = [ring[0], ring.at(-1)];
    const open = a.lat === b.lat && a.lon === b.lon ? ring.slice(0, -1) : ring;
    if (open.length < 3) throw new Error("The outline has a polygon with fewer than 3 corners.");
    return open;
  }));
}

function fromGeoJson(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("The outline is neither GeoJSON nor KML.");
  }
  const read = (g) => {
    if (!g) return [];
    if (g.type === "FeatureCollection") return g.features.flatMap(read);
    if (g.type === "Feature") return read(g.geometry);
    if (g.type === "GeometryCollection") return g.geometries.flatMap(read);
    if (g.type === "Polygon") return [g.coordinates];
    return g.type === "MultiPolygon" ? g.coordinates : [];
  };
  return read(data).map((rings) => rings.map((ring) => ring.map(([lon, lat]) => ({ lat, lon }))));
}

function fromKml(text) {
  const all = (s, tag) => [...s.matchAll(new RegExp(`<(?:\\w+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${tag}>`, "g"))].map((m) => m[1]);
  const ring = (s) => all(s, "coordinates").map((c) => c.trim().split(/\s+/).map((p) => {
    const [lon, lat] = p.split(",").map(Number);
    return { lat, lon };
  }));
  return all(text, "Polygon").map((p) => [...all(p, "outerBoundaryIs"), ...all(p, "innerBoundaryIs")].flatMap(ring)).filter((p) => p.length);
}

/** Answers quickly which kinds of features are too near to a point. */
export class Setbacks {
  /** `distances`: {[kind]: metres}; kinds without one, or with 0, are left out. */
  constructor(features, distances) {
    this.list = features.filter((f) => distances[f.kind] > 0).map((f) => {
      const box = [Infinity, Infinity, -Infinity, -Infinity];
      for (const [a, b] of f.segments) {
        box[0] = Math.min(box[0], a.x, b.x);
        box[1] = Math.min(box[1], a.y, b.y);
        box[2] = Math.max(box[2], a.x, b.x);
        box[3] = Math.max(box[3], a.y, b.y);
      }
      return { ...f, reach: distances[f.kind], box };
    });
    // segments by square of the map, each in all squares its setback touches
    this.size = Math.max(200, ...this.list.map((f) => f.reach));
    this.squares = new Map();
    this.areas = this.list.filter((f) => f.area);
    for (const f of this.list) for (const s of f.segments) {
      const [x0, x1] = [Math.min(s[0].x, s[1].x), Math.max(s[0].x, s[1].x)];
      const [y0, y1] = [Math.min(s[0].y, s[1].y), Math.max(s[0].y, s[1].y)];
      const q = (v) => Math.floor(v / this.size);
      for (let i = q(x0 - f.reach); i <= q(x1 + f.reach); i++)
        for (let j = q(y0 - f.reach); j <= q(y1 + f.reach); j++) {
          const key = `${i}_${j}`;
          if (!this.squares.has(key)) this.squares.set(key, []);
          this.squares.get(key).push([f, s]);
        }
    }
  }

  /** The kind of a feature that is nearer to `p` than allowed, or null. */
  conflict(p) {
    const near = this.squares.get(`${Math.floor(p.x / this.size)}_${Math.floor(p.y / this.size)}`) ?? [];
    for (const [f, [a, b]] of near) if (toSegment2(p, a, b) < f.reach ** 2) return f.kind;
    for (const f of this.areas) {
      const [x0, y0, x1, y1] = f.box;
      if (p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1 && inside(p, f.segments)) return f.kind;
    }
    return null;
  }
}

function inside(p, segments) {
  let odd = false;
  for (const [a, b] of segments)
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) odd = !odd;
  return odd;
}

export const inSite = (p, site) => site.some((polygon) => inPolygon(p, polygon));

/**
 * Positions a new turbine may take: a triangular grid of `step` metres inside the site, clear of
 * setbacks. When that gives more than `most`, the grid is widened. Returns {points, step,
 * hectares, blocked: {[kind]: share of the site}}.
 */
export function candidates(site, setbacks, step, most = 8000) {
  const all = site.flat(2);
  const [x0, x1] = [Math.min(...all.map((p) => p.x)), Math.max(...all.map((p) => p.x))];
  const [y0, y1] = [Math.min(...all.map((p) => p.y)), Math.max(...all.map((p) => p.y))];
  for (;; step *= 1.15) {
    const rise = (step * Math.sqrt(3)) / 2;
    const points = [];
    const blocked = {};
    let total = 0;
    for (let j = 0; j <= (y1 - y0) / rise && points.length <= most; j++)
      for (let i = 0; i <= (x1 - x0) / step + 1; i++) {
        const p = { x: x0 + (i - (j % 2) / 2) * step, y: y0 + j * rise };
        if (!inSite(p, site)) continue;
        total++;
        const kind = setbacks?.conflict(p);
        if (kind) blocked[kind] = (blocked[kind] ?? 0) + 1;
        else points.push(p);
      }
    if (points.length > most) continue;
    for (const k of Object.keys(blocked)) blocked[k] /= total;
    return { points, step, hectares: (points.length * step * rise) / 1e4, blocked };
  }
}

/** Candidates too near to turbines that stay (or to neighbours) are of no use: leaves them out. */
export const awayFrom = (points, others, metres) => points.filter((p) => others.every((o) => distance(p, o) >= metres));

// Wind turbines around the site, from the worldwide OpenStreetMap list in data/turbines.

import { gunzip, readFile, readJson } from "./data.js";
import { distance } from "./geo.js";
import { makeTurbine, missingSpecs } from "./turbine.js";

const TILE = 5; // degrees
const pad = (v, n) => String(Math.abs(v)).padStart(n, "0");
const nameOf = (lat, lon) => `${lat < 0 ? "S" : "N"}${pad(lat, 2)}${lon < 0 ? "W" : "E"}${pad(lon, 3)}`;

/** All listed turbines inside `box` ({south, north, west, east}), and the date of the list. */
export async function turbinesIn(box) {
  const index = await readJson("turbines/index.json");
  const names = [];
  for (let lat = Math.floor(box.south / TILE) * TILE; lat <= box.north; lat += TILE)
    for (let lon = Math.floor(box.west / TILE) * TILE; lon <= box.east; lon += TILE)
      names.push(nameOf(lat, ((((lon + 180) % 360) + 360) % 360) - 180));
  const tiles = await Promise.all(names.filter((n) => index.tiles[n]).map(async (name) => {
    const bytes = await readFile(`turbines/tiles/${name}.tsv.gz`);
    if (!bytes) throw new Error(`The turbine list is incomplete (tile ${name}).`);
    return readTurbines(new TextDecoder().decode(await gunzip(bytes)));
  }));
  const inside = (t) => t.lat >= box.south && t.lat <= box.north && t.lon >= box.west && t.lon <= box.east;
  return { date: index.date, turbines: tiles.flat().filter(inside) };
}

function readTurbines(text) {
  const [head, ...lines] = text.trimEnd().split("\n");
  const names = head.split("\t");
  return lines.map((line) => {
    const cells = line.split("\t");
    const t = {};
    names.forEach((n, i) => {
      const v = cells[i] ?? "";
      if (["lat", "lon"].includes(n)) t[n] = Number(v);
      else if (["kw", "rotor", "hub"].includes(n)) t[n] = v === "" ? null : Number(v);
      else t[n] = v;
    });
    return t;
  });
}

/**
 * Sorts the listed turbines around a farm. `farm` and `listed` have plane coordinates x and y.
 * Returns {neighbours, same, unsure}: `same` stand within 50 m of a turbine of the farm and are
 * taken as that turbine; `unsure` stand within 200 m, too near for a separate turbine of today's
 * size, so the user should look at them. They are kept as neighbours.
 */
export function sortNeighbours(farm, listed, reach) {
  const neighbours = [];
  const same = [];
  const unsure = [];
  for (const t of listed) {
    const d = Math.min(...farm.map((f) => distance(f, t)));
    if (d <= 50) same.push(t);
    else if (d <= reach) {
      neighbours.push(t);
      if (d <= 200) unsure.push(t);
    }
  }
  return { neighbours, same, unsure };
}

/** Neighbours of one kind together, the largest group first, with the specs each group lacks. A
 * hub height at which the blades would touch the ground is taken as missing. */
export function groupNeighbours(neighbours) {
  const groups = new Map();
  for (const raw of neighbours) {
    const t = raw.hub <= raw.rotor / 2 ? { ...raw, hub: null } : raw;
    const key = JSON.stringify([t.manufacturer, t.model, t.kw, t.rotor, t.hub]);
    if (!groups.has(key)) {
      const name = [t.manufacturer, t.model].filter(Boolean).join(" ") || "Unknown type";
      groups.set(key, { key, name, kw: t.kw, rotor: t.rotor, hub: t.hub, turbines: [] });
    }
    groups.get(key).turbines.push(t);
  }
  return [...groups.values()]
    .map((g) => ({ ...g, missing: missingSpecs(g) }))
    .sort((a, b) => b.turbines.length - a.turbines.length || a.key.localeCompare(b.key));
}

/**
 * The turbines that cast wakes, as the wake model takes them, and the groups left out because
 * the user did not give the missing specs. `answers`: {[group key]: {kw, rotor, hub}}.
 */
export function wakeSources(groups, answers = {}) {
  const sources = [];
  const leftOut = [];
  for (const g of groups) {
    const spec = { name: g.name };
    for (const k of ["kw", "rotor", "hub"]) spec[k] = g[k] ?? answers[g.key]?.[k] ?? null;
    if (missingSpecs(spec).length) {
      leftOut.push(g);
      continue;
    }
    const turbine = makeTurbine(spec);
    for (const t of g.turbines) sources.push({ id: t.id, x: t.x, y: t.y, turbine, counts: false });
  }
  return { sources, leftOut };
}

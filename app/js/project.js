// What the user has entered, as plain data: this is what a project file holds.

import { KINDS } from "./features.js";
import { missingSpecs } from "./turbine.js";

export const VERSION = 1;

/** Settings the app starts with. They are placeholders for the user to replace, and the report
 * lists those left as they were. Turbine specs are never among them. */
export const START = {
  buffer: 200, // m around the old turbines
  reach: 5, // km, for neighbours
  share: 0.8, // least a further turbine must add
  along: 5, // spacing in new rotor diameters, along the prevailing wind
  across: 3,
  turbulence: 0.1,
  // WattOdds' default losses for wind, wakes left out, add up to this
  oldLosses: 0.11,
  newLosses: 0.11,
};

export const newProject = () => ({
  version: VERSION,
  name: "",
  file: "",
  sample: false, // the layout is the app's sample, whose energies are invented
  turbines: [], // [{id, lat, lon, type, speed, aep}]
  keep: [], // IDs of old turbines that stay
  types: {}, // {[type]: {kw, rotor, hub, curve}}, curve as text or null
  speedHeight: null, // m, of the wind speeds given per turbine; null: hub height
  total: null, // MWh a year of the farm, when not given per turbine
  afterLosses: true, // whether the given energy is after all losses
  future: { name: "", kw: null, rotor: null, hub: null, curve: null },
  answers: {}, // specs of neighbours: {[group key]: {kw, rotor, hub}}
  outline: null, // the site: polygons of {lat, lon}, or null for a buffer around the farm
  distances: Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, v.distance])),
  // map features in degrees: {source, date, box, list}, or null when not known. `box` is the area
  // they were loaded for, null for an uploaded file
  features: null,
  lib: null, // {name, text, roughness, density} of an uploaded wind climate
  exportMw: null, // null: the power of the old farm
  direction: null, // degrees, null: the prevailing wind
  ...START,
  effort: "normal",
  seed: 1,
});

export const typesOf = (project) => [...new Set(project.turbines.map((t) => t.type))];
const oldMw = (project) => project.turbines.reduce((s, t) => s + (Number(project.types[t.type]?.kw) || 0), 0) / 1000;
/** The export limit in MW: the user's, else what the old farm has. */
export const exportLimit = (project) => project.exportMw ?? oldMw(project);

/** What keeps the project from being calculated, as sentences; empty when nothing does. */
export function problemsOf(project) {
  const p = project;
  const out = [];
  if (!p.turbines.length) out.push("Upload the layout of the existing farm.");
  for (const name of typesOf(p)) {
    const missing = missingSpecs(p.types[name] ?? {});
    if (missing.length) out.push(`Existing turbine ${name}: enter the ${missing.join(", ")}.`);
  }
  const missing = missingSpecs(p.future);
  if (missing.length) out.push(`New turbine: enter the ${missing.join(", ")}.`);
  const inRange = (v, lo, hi, what) => {
    if (typeof v !== "number" || !(v >= lo && v <= hi)) out.push(`${what} must be between ${lo} and ${hi}.`);
  };
  if (p.total !== null) inRange(p.total, 1, 1e8, "The farm's annual energy (MWh)");
  if (p.speedHeight !== null) inRange(p.speedHeight, 5, 300, "The height of the wind speeds (m)");
  if (p.exportMw !== null) inRange(p.exportMw, 0.1, 10000, "The export limit (MW)");
  if (p.direction !== null) inRange(p.direction, 0, 360, "The direction of the spacing");
  inRange(p.buffer, 0, 5000, "The buffer (m)");
  inRange(p.reach, 0, 30, "The distance to neighbours (km)");
  inRange(p.share, 0, 1, "The least share a turbine must add");
  inRange(p.along, 1, 20, "The spacing along the wind");
  inRange(p.across, 1, 20, "The spacing across the wind");
  inRange(p.turbulence, 0.02, 0.4, "The turbulence intensity");
  inRange(p.oldLosses, 0, 0.6, "The losses of the existing farm");
  inRange(p.newLosses, 0, 0.6, "The losses of the new farm");
  if (p.lib) {
    inRange(p.lib.roughness, 0.0001, 3, "The roughness length (m)");
    inRange(p.lib.density, 0.7, 1.5, "The air density (kg/m³)");
  }
  for (const [k, v] of Object.entries(p.distances)) inRange(v, 0, 5000, `The distance to ${KINDS[k].name.toLowerCase()} (m)`);
  return out;
}

/** Settings still as the app started them, for the report. */
export function untouched(project) {
  const p = project;
  const out = [];
  const add = (same, text) => same && out.push(text);
  add(p.exportMw === null, `Export limit ${exportLimit(p).toFixed(1)} MW: the power of the existing farm`);
  add(p.outline === null, `Site: ${p.buffer} m around the existing turbines`);
  add(p.share === START.share, `A further turbine must add at least ${p.share * 100} % of its wake-free energy`);
  add(p.along === START.along && p.across === START.across, `Spacing ${p.along} rotor diameters along the wind, ${p.across} across`);
  add(p.turbulence === START.turbulence, `Turbulence intensity ${p.turbulence * 100} %`);
  add(p.oldLosses === START.oldLosses, `Losses other than wakes, existing farm: ${p.oldLosses * 100} %`);
  add(p.newLosses === START.newLosses, `Losses other than wakes, new farm: ${p.newLosses * 100} %`);
  add(p.reach === START.reach, `Neighbouring turbines up to ${p.reach} km away`);
  for (const [k, v] of Object.entries(p.distances)) if (k !== "other") add(v === KINDS[k].distance, `Distance to ${KINDS[k].name.toLowerCase()}: ${v} m`);
  return out;
}

/** Reads a project file; throws when it is not one. */
export function readProject(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("This is not a project file.");
  }
  // "repower-it" was the name of the app before its first release
  if (!["windswap", "repower-it"].includes(data?.app) || !data.project) throw new Error("This is not a project file.");
  if (data.project.version !== VERSION) throw new Error(`The project file is of version ${data.project.version}; this app reads version ${VERSION}.`);
  return { project: { ...newProject(), ...data.project }, result: data.result ?? null };
}

export const writeProject = (project, result = null) => JSON.stringify({ app: "windswap", project, result });

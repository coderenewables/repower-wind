// The uploaded layout: a CSV with one turbine per line.

import { Projection } from "./geo.js";

/** Splits CSV text into cells. The separator (comma, semicolon or tab) is found from the heading. */
export function parseTable(text) {
  const clean = text.replace(/^\uFEFF/, "");
  const first = clean.split(/\r?\n/).find((l) => l.trim()) ?? "";
  const count = (c) => first.replace(/"[^"]*"/g, "").split(c).length;
  const separator = [";", "\t", ","].reduce((best, c) => (count(c) > count(best) ? c : best));
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i <= clean.length; i++) {
    const c = clean[i];
    if (quoted) {
      if (c === undefined) throw new Error("The file ends inside a quoted cell.");
      if (c !== '"') cell += c;
      else if (clean[i + 1] === '"') cell += clean[i++];
      else quoted = false;
    } else if (c === '"' && !cell.trim()) [quoted, cell] = [true, ""];
    else if (c === separator || c === "\n" || c === undefined) {
      row.push(cell.trim());
      cell = "";
      if (c !== separator) {
        if (row.some(Boolean)) rows.push(row);
        row = [];
      }
    } else if (c !== "\r") cell += c;
  }
  if (rows.length < 2) throw new Error("The file needs a heading line and at least one turbine.");
  const [header, ...body] = rows;
  return { header, rows: body, separator };
}

/** What each field may be called. Earlier fields choose first. */
const NAMES = {
  lat: /^(lat|latitude)\b/,
  lon: /^(lon|long|lng|longitude)\b/,
  x: /^(x|easting|east|utm ?e|x ?utm|utm ?x|e)\b/,
  y: /^(y|northing|north|utm ?n|y ?utm|utm ?y|n)\b/,
  aep: /\b(aep|annual energy|energy|production|yield)\b/,
  speed: /\b(wind ?speed|mean ?speed|speed|ws|v ?mean|v ?avg)\b/,
  type: /\b(type|model|turbine type|wtg type)\b/,
  id: /\b(id|name|label|number|no|nr|wtg|turbine|unit|asset)\b/,
};

const plain = (s) => s.toLowerCase().replace(/[_\-./()[\]]+/g, " ").replace(/\s+/g, " ").trim();

/** Which column holds which field: {field: column number}. The user confirms it. */
export function guessColumns(header) {
  const found = {};
  const used = new Set();
  for (const [field, pattern] of Object.entries(NAMES)) {
    const i = header.findIndex((h, j) => !used.has(j) && pattern.test(plain(h)));
    if (i >= 0) {
      found[field] = i;
      used.add(i);
    }
  }
  return found;
}

export const TO_MWH = { kWh: 1e-3, MWh: 1, GWh: 1e3 };

/** The energy unit named in a heading, or null. */
export const energyUnit = (heading = "") => {
  const [, prefix] = heading.match(/([kmg])wh/i) ?? [];
  return prefix ? { k: "kWh", m: "MWh", g: "GWh" }[prefix.toLowerCase()] : null;
};

/** A number written with a decimal point or comma, with or without thousands marks. */
export function toNumber(text, thousands = false) {
  let s = String(text ?? "").replace(/[\s\u00A0']/g, "");
  if (!s) return NaN;
  const comma = s.lastIndexOf(",");
  const dot = s.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) s = comma > dot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  else if (comma >= 0) s = thousands ? s.replace(/,/g, "") : s.replace(",", ".");
  return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s) ? Number(s) : NaN;
}

/**
 * The turbines of a table. `columns` as from `guessColumns`; `zone` and `south` for coordinates
 * in metres (UTM); `unit` of the energy column.
 * Returns {turbines: [{id, lat, lon, type, speed, aep}], problems: [text]}: with problems, there
 * are no turbines. `speed` in m/s and `aep` in MWh are null when the file has no such column.
 */
export function readLayout({ rows }, columns, { zone, south = false, unit } = {}) {
  const problems = [];
  const has = (f) => columns[f] !== undefined && columns[f] !== null;
  const degrees = has("lat") && has("lon");
  if (!degrees && !(has("x") && has("y"))) problems.push("Choose the columns with the coordinates.");
  if (!degrees && !(zone >= 1 && zone <= 60)) problems.push("Choose the UTM zone (1 to 60) of the coordinates.");
  if (!has("id")) problems.push("Choose the column with the turbine ID.");
  if (!has("type")) problems.push("Choose the column with the turbine type.");
  if (has("aep") && !TO_MWH[unit]) problems.push("Choose the unit of the annual energy.");
  if (problems.length) return { turbines: [], problems };

  const cells = (f) => rows.map((r) => r[columns[f]] ?? "");
  const grouped = has("aep") && cells("aep").filter(Boolean).every((v) => /^\d{1,3}(,\d{3})+$/.test(v));
  const projection = degrees ? null : Projection.utm(zone, south);
  const seen = new Map();
  const turbines = rows.map((r, i) => {
    const at = (f) => (has(f) ? r[columns[f]] ?? "" : "");
    const line = `Line ${i + 2}`;
    const id = at("id");
    const type = at("type");
    if (!id) problems.push(`${line}: no turbine ID.`);
    else if (seen.has(id)) problems.push(`${line}: turbine ID ${id} is already on line ${seen.get(id)}.`);
    else seen.set(id, i + 2);
    if (!type) problems.push(`${line}: no turbine type.`);
    let place = degrees
      ? { lat: toNumber(at("lat")), lon: toNumber(at("lon")) }
      : { x: toNumber(at("x")), y: toNumber(at("y")) };
    if (!Object.values(place).every(Number.isFinite)) problems.push(`${line}: the coordinates are not numbers.`);
    else if (degrees && (Math.abs(place.lat) > 84 || Math.abs(place.lon) > 180))
      problems.push(`${line}: ${place.lat}, ${place.lon} is not a latitude and longitude in degrees.`);
    else if (!degrees && !(place.x > 1e5 && place.x < 9e5 && place.y >= 0 && place.y <= 1e7))
      problems.push(`${line}: ${place.x}, ${place.y} is not an easting and northing in a UTM zone.`);
    else if (projection) place = projection.toMap(place);
    const optional = (f, factor, top, what, thousands) => {
      if (!has(f) || at(f) === "") return null;
      const v = toNumber(at(f), thousands) * factor;
      if (v > 0 && v < top) return v;
      problems.push(`${line}: ${at(f)} is not a possible ${what}.`);
      return null;
    };
    const speed = optional("speed", 1, 25, "mean wind speed in m/s");
    const aep = optional("aep", TO_MWH[unit] ?? 1, 150000, "annual energy of one turbine", grouped);
    return { id, lat: place.lat, lon: place.lon, type, speed, aep };
  });
  for (const [field, name] of [["speed", "wind speed"], ["aep", "annual energy"]]) {
    const n = turbines.filter((t) => t[field] === null).length;
    if (has(field) && n && n < turbines.length)
      problems.push(`${n} of ${turbines.length} turbines have no ${name}. Fill in all or none.`);
  }
  if (!problems.length) {
    const lat = turbines.reduce((s, t) => s + t.lat, 0) / turbines.length;
    const lon = turbines.reduce((s, t) => s + t.lon, 0) / turbines.length;
    const far = turbines.filter((t) => Math.hypot(t.lat - lat, (t.lon - lon) * Math.cos((lat * Math.PI) / 180)) * 111 > 60);
    if (far.length) problems.push(`${far.map((t) => t.id).join(", ")}: more than 60 km from the middle of the farm. Check the coordinates.`);
  }
  return problems.length ? { turbines: [], problems } : { turbines, problems };
}

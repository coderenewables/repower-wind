// Houses, roads, railways, power lines and water around the site, from OpenStreetMap or a file.
//
// A feature is {kind, area, segments}: `segments` are pairs of plane points [a, b]; with `area`,
// they enclose a surface (holes included, whatever the order of the segments).

/** What turbines keep a distance from. The distances are starting values, not rules: they depend
 * on the country, the noise and the turbine, and the user sets them. */
export const KINDS = {
  homes: { name: "Homes, and buildings of unknown use", distance: 500 },
  buildings: { name: "Other buildings", distance: 150 },
  roads: { name: "Roads", distance: 150 },
  railways: { name: "Railways", distance: 150 },
  power: { name: "Power lines", distance: 200 },
  water: { name: "Rivers and lakes", distance: 50 },
  other: { name: "Other features in the uploaded file", distance: 100 },
};

/** Overpass servers with the whole world. Servers for one country answer with an empty list
 * elsewhere, so they must not be added. */
const SERVERS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const PATIENCE = 60; // s, per server

const ROADS = /^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street)(_link)?$/;
// Nobody lives in these. `building=yes`, the most common tag, may be a home.
const NO_HOME = new Set(["barn", "boathouse", "carport", "chicken_coop", "commercial", "construction", "container", "cowshed", "digester", "factory", "farm_auxiliary", "garage", "garages", "greenhouse", "hangar", "hut", "industrial", "kiosk", "manufacture", "office", "parking", "retail", "roof", "ruins", "service", "shed", "silo", "stable", "sty", "storage_tank", "supermarket", "transformer_tower", "warehouse", "water_tower", "wind_turbine"]);

/** The kind of a feature from its OpenStreetMap tags, or null when turbines need no distance. */
export function kindOf(tags) {
  if (tags.building && tags.building !== "no") return NO_HOME.has(tags.building) || tags.power ? "buildings" : "homes";
  if (tags.highway) return ROADS.test(tags.highway) ? "roads" : null;
  if (tags.railway) return ["rail", "light_rail", "narrow_gauge", "tram"].includes(tags.railway) ? "railways" : null;
  if (tags.power) return ["line", "minor_line"].includes(tags.power) ? "power" : null;
  if (tags.natural === "water" || tags.natural === "coastline") return "water";
  if (["river", "canal", "riverbank"].includes(tags.waterway)) return "water";
  return null;
}

export const query = ({ south, west, north, east }) => {
  const box = [south, west, north, east].map((v) => v.toFixed(4)).join(",");
  const parts = [
    '["building"]["building"!="no"]', '["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street)(_link)?$"]',
    '["railway"~"^(rail|light_rail|narrow_gauge|tram)$"]', '["power"~"^(line|minor_line)$"]', '["natural"~"^(water|coastline)$"]', '["waterway"~"^(river|canal|riverbank)$"]',
  ];
  const ways = parts.map((p) => `way${p}(${box});`).join("");
  const relations = [parts[0], parts[4], parts[5]].map((p) => `relation["type"="multipolygon"]${p}(${box});`).join("");
  return `[out:json][timeout:${PATIENCE - 10}][maxsize:268435456];(${ways}${relations});out geom qt;`;
};

const segmentsOf = (points) => points.slice(1).map((p, i) => [points[i], p]);
const closed = (l) => l.length > 3 && l[0].lat === l.at(-1).lat && l[0].lon === l.at(-1).lon;

/** Features of an Overpass answer. Throws when the answer is incomplete. */
export function fromOverpass(answer, projection) {
  if (!Array.isArray(answer?.elements)) throw new Error("the answer has no map features in it");
  if (answer.remark) throw new Error(`the answer is incomplete (${answer.remark})`);
  const plane = (l) => l.map((p) => projection.toPlane(p));
  const features = [];
  for (const e of answer.elements) {
    const kind = kindOf(e.tags ?? {});
    if (!kind) continue;
    if (e.type === "way" && e.geometry) {
      const line = e.geometry.filter(Boolean);
      const area = closed(line) && (e.tags.building || e.tags.natural === "water" || e.tags.waterway === "riverbank");
      features.push({ kind, area: Boolean(area), segments: segmentsOf(plane(line)) });
    } else if (e.type === "relation") {
      const segments = (e.members ?? []).filter((m) => m.geometry).flatMap((m) => segmentsOf(plane(m.geometry.filter(Boolean))));
      if (segments.length) features.push({ kind, area: true, segments });
    }
  }
  return features;
}

/**
 * Map features inside `box`, from the first server that gives a complete answer. Returns
 * {features, date, server}. Throws when none does: that must never be read as "nothing there".
 * `tell` is called with a line on the progress.
 */
export async function download(box, projection, { tell = () => {}, servers = SERVERS, get = fetch } = {}) {
  const failures = [];
  for (const url of servers) {
    const server = new URL(url).host;
    tell(`Asking ${server} for houses, roads, power lines and water …`);
    try {
      const answer = await get(url, { method: "POST", body: new URLSearchParams({ data: query(box) }), signal: AbortSignal.timeout(PATIENCE * 1000) });
      if (!answer.ok) throw new Error(`error ${answer.status}`);
      const data = await answer.json();
      const features = fromOverpass(data, projection);
      if (!features.length) throw new Error("it knows no feature at all here");
      return { features, date: /^\d{4}-\d\d-\d\d/.exec(data.osm3s?.timestamp_osm_base)?.[0] ?? null, server };
    } catch (e) {
      failures.push(`${server}: ${e.name === "TimeoutError" ? `no answer in ${PATIENCE} s` : e.message}`);
    }
  }
  const error = new Error(`No server gave the map features (${failures.join("; ")}). Try again later, or upload a file.`);
  error.failures = failures;
  throw error;
}

/** Features of an uploaded file: GeoJSON in degrees, or a saved Overpass answer. Features without
 * tags that tell their kind are "other". Points count as features without extent. */
export function fromFile(text, projection) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("The file is not GeoJSON.");
  }
  if (data.elements) return fromOverpass(data, projection);
  const list = data.type === "FeatureCollection" ? data.features : data.type === "Feature" ? [data] : null;
  if (!list?.length) throw new Error("The file has no features.");
  const bad = () => new Error("The file's coordinates are not longitude and latitude in degrees.");
  const point = ([lon, lat]) => {
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) throw bad();
    return projection.toPlane({ lat, lon });
  };
  const line = (l) => segmentsOf(l.map(point));
  const read = (g, kind) => {
    if (!g) return [];
    const c = g.coordinates;
    switch (g.type) {
      case "Point": return [{ kind, area: false, segments: [[point(c), point(c)]] }];
      case "MultiPoint": return c.map((p) => ({ kind, area: false, segments: [[point(p), point(p)]] }));
      case "LineString": return [{ kind, area: false, segments: line(c) }];
      case "MultiLineString": return c.map((l) => ({ kind, area: false, segments: line(l) }));
      case "Polygon": return [{ kind, area: true, segments: c.flatMap(line) }];
      case "MultiPolygon": return c.map((p) => ({ kind, area: true, segments: p.flatMap(line) }));
      case "GeometryCollection": return g.geometries.flatMap((q) => read(q, kind));
      default: throw new Error(`The file has a shape of unknown type (${g.type}).`);
    }
  };
  return list.flatMap((f) => read(f.geometry, kindOf(f.properties?.tags ?? f.properties ?? {}) ?? "other"));
}

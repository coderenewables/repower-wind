// The result as files for other tools: CSV and GeoJSON. Text only, so it can be tested in Node.

const cell = (v) => (/[",;\r\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : String(v));
const round = (v, digits) => Number(v.toFixed(digits));

const specOf = (project, t, status) => (status === "new" ? project.future : project.types[t.type]);

/** The new layout as a table that this app, too, can read. */
export function layoutCsv(project, r) {
  const rows = [["Turbine ID", "Latitude", "Longitude", "Turbine type", "Annual energy (MWh)", "Wind speed (m/s)", "Rated power (kW)", "Rotor diameter (m)", "Hub height (m)", "Status"]];
  const add = (status) => (t) => {
    const s = specOf(project, t, status);
    rows.push([t.id, t.lat.toFixed(6), t.lon.toFixed(6), t.type || "New turbine", round(t.aep, 1), round(t.speed, 2), s.kw, s.rotor, s.hub, status]);
  };
  r.new.turbines.forEach(add("new"));
  r.new.kept.forEach(add("stays"));
  return `${rows.map((row) => row.map(cell).join(",")).join("\r\n")}\r\n`;
}

/** New, staying and removed turbines and the site, in degrees (WGS 84). */
export function layoutGeoJson(project, r) {
  const at = (p) => [round(p.lon, 6), round(p.lat, 6)];
  const point = (status) => (t) => {
    const s = specOf(project, t, status);
    return {
      type: "Feature", geometry: { type: "Point", coordinates: at(t) },
      properties: { id: t.id, status, type: t.type || "New turbine", ratedPowerKw: s.kw, rotorDiameterM: s.rotor, hubHeightM: s.hub, windSpeedMs: round(t.speed, 2), annualEnergyMwh: round(t.aep, 1) },
    };
  };
  const closed = (ring) => [...ring, ring[0]].map(at);
  return JSON.stringify({
    type: "FeatureCollection",
    features: [
      { type: "Feature", geometry: { type: "MultiPolygon", coordinates: r.site.polygons.map((rings) => rings.map(closed)) }, properties: { status: "site" } },
      ...r.new.turbines.map(point("new")),
      ...r.new.kept.map(point("stays")),
      ...r.old.turbines.filter((t) => !t.keep).map(point("removed")),
    ],
  });
}

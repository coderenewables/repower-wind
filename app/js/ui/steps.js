// The form: what the user enters, step by step. Each function returns one card.

import { KINDS } from "../features.js";
import { energyUnit, readLayout, TO_MWH } from "../layout.js";
import { EFFORT } from "../optimise.js";
import { exportLimit, START, typesOf } from "../project.js";
import { featuresReach } from "../run.js";
import { parseCurve } from "../turbine.js";
import { button, check, fileButton, h, number, numberField, say, selectField, textField } from "./dom.js";

const card = (no, title, ...content) => h("section", { class: "card" }, h("div", { class: "step-head" }, h("span", { class: "step-no" }, no), h("h2", {}, title)), ...content);
const FIELDS = [["id", "Turbine ID"], ["type", "Turbine type"], ["lat", "Latitude"], ["lon", "Longitude"], ["x", "Easting (m)"], ["y", "Northing (m)"], ["aep", "Annual energy"], ["speed", "Wind speed (m/s)"]];

export const uploadCard = ({ act }) => h("div", { class: "steps" },
  h("div", { class: "intro" },
    h("h1", {}, "Plan the repowering of a wind farm"),
    h("p", {}, "Upload the turbines of your farm and name the new turbine. The app finds how many new turbines fit, where they give the most energy, and how that compares with today."),
    h("p", {}, "Everything is calculated on this computer. Your files are not sent anywhere.")),
  fileButton({ className: "drop", label: "Choose the layout file, or drop it here", more: "CSV with turbine ID, type and coordinates. Annual energy and wind speed per turbine if you have them.", accept: ".csv,.txt,.tsv", read: act.openLayout }),
  h("div", { class: "row" }, button("Try it with a sample", act.openSample), fileButton({ label: "Open a saved project", accept: ".json", read: act.openProject })));

/** The uploaded table: which column is what. */
export function columnsCard({ state, act }) {
  const { table, columns, options, file } = state.upload;
  const read = readLayout(table, columns, options);
  const metres = columns.lat === undefined && columns.x !== undefined;
  const list = [["", "Not in the file"], ...table.header.map((t, i) => [i, t || `Column ${i + 1}`])];
  const set = (field) => (v) => {
    if (v === "") delete columns[field];
    else columns[field] = Number(v);
    if (field === "aep") options.unit = energyUnit(table.header[columns.aep]) ?? options.unit;
    act.redraw();
  };
  return card("1", "Existing farm",
    h("p", { class: "hint" }, `${file}: check which column is what.`),
    h("div", { class: "fields" },
      FIELDS.map(([f, label]) => selectField({ label, value: columns[f] ?? "", options: list, set: set(f) })),
      columns.aep !== undefined && selectField({ label: "Unit of the energy", value: options.unit ?? "", options: [["", "Choose"], ...Object.keys(TO_MWH).map((u) => [u, u])], set: (v) => { options.unit = v; act.redraw(); } }),
      metres && numberField({ label: "UTM zone (1 to 60)", value: options.zone ?? null, min: 1, set: (v) => { options.zone = v; act.redraw(); } }),
      metres && selectField({ label: "Hemisphere", value: options.south ? "s" : "n", options: [["n", "North"], ["s", "South"]], set: (v) => { options.south = v === "s"; act.redraw(); } })),
    read.problems.length
      ? say("error", `${read.problems.length === 1 ? "One thing" : `${read.problems.length} things`} to put right:`, h("ul", {}, read.problems.slice(0, 8).map((p) => h("li", {}, p)), read.problems.length > 8 && h("li", {}, `and ${read.problems.length - 8} more`)))
      : say("good", `${number(read.turbines.length)} turbines read.`),
    h("div", { class: "row" },
      button("Use these turbines", () => act.useLayout(read.turbines), { class: "btn main", disabled: read.problems.length > 0 }),
      fileButton({ label: "Other file", accept: ".csv,.txt,.tsv", read: act.openLayout })));
}

/** Boxes for the specs of one turbine type and its power curve. */
function specs(spec, act) {
  const set = (k) => (v) => { spec[k] = v; act.changed(); };
  const curveBox = h("div", { class: "row" });
  const drawCurve = (error) => curveBox.replaceChildren(...[
    spec.curve ? h("span", { class: "hint" }, `Power curve: ${parseCurve(spec.curve).power.length} points${parseCurve(spec.curve).ct ? ", with thrust" : ""}`) : null,
    spec.curve ? button("Remove", () => { spec.curve = null; drawCurve(); act.changed(); }, { class: "btn link" }) : null,
    spec.curve ? null : fileButton({ label: "Add a power curve", accept: ".csv,.txt,.tsv", read: (_, text) => {
      try {
        parseCurve(text);
        spec.curve = text;
        drawCurve();
        act.changed();
      } catch (e) {
        drawCurve(e.message);
      }
    } }),
    spec.curve ? null : h("span", { class: "hint" }, error ? "" : "Speed (m/s), power (kW), thrust coefficient if known. Without one, the curve is made from the specs."),
    error ? say("error", error) : null,
  ].filter(Boolean));
  drawCurve();
  return [
    h("div", { class: "fields three" },
      numberField({ label: "Rated power", unit: "kW", value: spec.kw, set: set("kw") }),
      numberField({ label: "Rotor diameter", unit: "m", value: spec.rotor, set: set("rotor") }),
      numberField({ label: "Hub height", unit: "m", value: spec.hub, set: set("hub") })),
    curveBox,
  ];
}

export function farmCard({ project, act }) {
  const p = project;
  const perTurbine = p.turbines.every((t) => t.aep > 0);
  const speeds = p.turbines.every((t) => t.speed > 0);
  const total = p.turbines.reduce((s, t) => s + (t.aep ?? 0), 0);
  return card("1", "Existing farm",
    h("div", { class: "row" }, h("span", {}, `${number(p.turbines.length)} turbines from ${p.file || "the project"}`), button("Change the file", act.changeLayout, { class: "btn link" })),
    textField("Name of the farm", p.name, (v) => { p.name = v; act.changed(); }, "For the report"),
    p.sample && say("", "A sample: ten real positions in Denmark, from OpenStreetMap, with invented energies."),
    typesOf(p).map((name) => h("div", { class: "type" },
      h("h3", {}, `${name} (${p.turbines.filter((t) => t.type === name).length})`), specs((p.types[name] ??= { kw: null, rotor: null, hub: null, curve: null }), act))),
    h("div", { class: "type" }, h("h3", {}, "Annual energy (P50)"),
      perTurbine ? h("p", {}, `From the file: ${number(total / 1000, 1)} GWh a year for the farm.`)
        : numberField({ label: "Of the whole farm", unit: "GWh a year", scale: 1e-3, value: p.total, set: (v) => { p.total = v; act.changed(); }, hint: speeds ? "Without it, the wind speeds in the file correct the atlas." : "Without it, the atlas's wind is used unchecked." }),
      speeds && !perTurbine && p.total === null && numberField({ label: "Height of the wind speeds", unit: "m", value: p.speedHeight, set: (v) => { p.speedHeight = v; act.changed(); }, placeholder: "hub height" }),
      selectField({ label: "This energy is", value: p.afterLosses ? "after" : "before", options: [["after", "after all losses (as produced)"], ["before", "after wakes only, before other losses"]], set: (v) => { p.afterLosses = v === "after"; act.changed(); } }),
      numberField({ label: "Losses other than wakes", unit: "%", scale: 100, value: p.oldLosses, start: START.oldLosses, set: (v) => { p.oldLosses = v; act.changed(); }, hint: "Downtime, electrical, curtailment and so on. 11 % is WattOdds' default." })),
    h("details", {}, h("summary", {}, p.keep.length ? (p.keep.length === 1 ? "1 turbine stays" : `${p.keep.length} turbines stay`) : "All are replaced. Keep some?"),
      h("p", { class: "hint" }, "Turbines that stay count in the new farm's energy and in the export limit. You can also click them on the map."),
      h("div", { class: "list" }, p.turbines.map((t) => check({ label: t.id, value: p.keep.includes(t.id), set: () => act.toggleKeep(t.id) })))));
}

export const futureCard = ({ project, act }) => {
  const f = project.future;
  return card("2", "New turbine", textField("Name", f.name, (v) => { f.name = v; act.changed(); }, "New turbine"), specs(f, act));
};

export function neighboursCard({ project, state, act }) {
  const n = state.neighbours;
  const p = project;
  const content = [];
  if (n?.error) content.push(say("error", n.error));
  else if (!n) content.push(h("p", { class: "hint" }, "Looking for turbines around the farm …"));
  else {
    const open = n.groups.filter((g) => g.missing.length);
    content.push(h("p", {}, n.neighbours.length ? `${number(n.neighbours.length)} other turbines in OpenStreetMap (${n.date}). Their wakes count where rated power, rotor and hub height are known.` : `No other turbines in OpenStreetMap (${n.date}).`));
    if (n.unsure.length) content.push(say("warning", `${n.unsure.length} of them ${n.unsure.length === 1 ? "stands" : "stand"} 50 to 200 m from one of yours. If it is the same turbine, check the coordinates in your file.`));
    content.push(open.map((g) => {
      const answer = (p.answers[g.key] ??= {});
      const box = ([k, label, unit]) => (g[k] ? null : numberField({ label, unit, value: answer[k] ?? null, set: (v) => { answer[k] = v; act.changed(); } }));
      return h("div", { class: "type" }, h("h3", {}, `${g.name} (${g.turbines.length})`),
        h("p", { class: "hint" }, [g.kw && `${number(g.kw)} kW`, g.rotor && `rotor ${g.rotor} m`, g.hub && `hub ${g.hub} m`].filter(Boolean).join(", ") || "No specs known."),
        h("div", { class: "fields three" }, [["kw", "Rated power", "kW"], ["rotor", "Rotor diameter", "m"], ["hub", "Hub height", "m"]].map(box)));
    }));
    if (open.length) content.push(h("p", { class: "hint" }, "Left blank, these turbines cast no wake, and the report says so."));
  }
  return card("3", "Turbines around the farm",
    numberField({ label: "Look as far as", unit: "km", value: p.reach, start: START.reach, set: (v) => { p.reach = v; act.changed(); act.surroundings(); } }), ...content.flat());
}

/** When the servers are busy: the same query, to run on a page of OpenStreetMap's community. */
function byHand(query) {
  const box = h("textarea", { readonly: true, rows: 4, "aria-label": "Query for the map features", onfocus: () => box.select() }, query);
  return h("details", {}, h("summary", {}, "Get the features by hand"),
    h("ol", { class: "hint" },
      h("li", {}, "Copy this query. ", button("Copy", () => navigator.clipboard.writeText(query).catch(() => box.focus()), { class: "btn link" })),
      h("li", {}, "Paste it at ", h("a", { href: "https://overpass-turbo.eu", target: "_blank", rel: "noopener" }, "overpass-turbo.eu"), " and press Run."),
      h("li", {}, "Choose Export, then GeoJSON, download it, and upload the file here.")),
    box);
}

export function siteCard({ project, state, act }) {
  const p = project;
  const f = p.features;
  const counts = {};
  for (const x of f?.list ?? []) counts[x.kind] = (counts[x.kind] ?? 0) + 1;
  return card("4", "Site and distances",
    p.outline ? h("div", { class: "row" }, h("span", {}, "You changed the outline."), button("Back to a buffer around the farm", act.resetOutline, { class: "btn link" }))
      : numberField({ label: "Buffer around the existing turbines", unit: "m", value: p.buffer, start: START.buffer, set: (v) => { p.buffer = v; act.changed(); } }),
    h("div", { class: "row" }, fileButton({ label: "Upload an outline", accept: ".geojson,.json,.kml", read: act.openOutline }), h("span", { class: "hint" }, "GeoJSON or KML. Or edit it on the map.")),
    state.outlineError && say("error", state.outlineError),
    h("div", { class: "type" }, h("h3", {}, "Houses, roads, power lines, water"),
      f ? say("good", `${number(f.list.length)} ${f.list.length === 1 ? "feature" : "features"} from ${f.source}${f.date ? `, as of ${f.date}` : ""}: ${Object.entries(counts).map(([k, v]) => `${number(v)} ${KINDS[k].name.toLowerCase()}`).join("; ")}.`)
        : say("warning", "Not checked yet. Without this step, new turbines may be placed next to houses."),
      f && !featuresReach(p) && say("warning", "The site or a distance has grown since. Load them again, or the new part is not checked."),
      state.featureNote && say(state.featureNote.kind, state.featureNote.text),
      state.featureNote?.query && byHand(state.featureNote.query),
      h("div", { class: "row" },
        button(f ? "Load again" : "Load from OpenStreetMap", act.loadFeatures, { disabled: Boolean(state.loading) }),
        fileButton({ label: "Upload a file", accept: ".geojson,.json", read: act.openFeatures }),
        f && button("Remove", act.dropFeatures, { class: "btn link" })),
      h("p", { class: "hint" }, "Loading tells a public OpenStreetMap server roughly where the site is, and nothing else.")),
    h("div", { class: "type" }, h("h3", {}, "Smallest distance to"),
      h("p", { class: "hint" }, "These are placeholders, not rules. Enter those that apply to your site. 0 switches a distance off."),
      h("div", { class: "fields" }, Object.entries(KINDS).filter(([k]) => k !== "other" || counts.other).map(([k, v]) =>
        numberField({ label: v.name, unit: "m", value: p.distances[k], start: v.distance, set: (d) => { p.distances[k] = d; act.changed(); } })))));
}

export function rulesCard({ project, act }) {
  const p = project;
  const set = (k) => (v) => { p[k] = v; act.changed(); };
  return card("5", "Rules for the new farm",
    h("div", { class: "fields" },
      numberField({ label: "Export limit", unit: "MW", value: p.exportMw, set: set("exportMw"), placeholder: number(exportLimit(p), 1), hint: "Empty: the power of the existing farm." }),
      numberField({ label: "A further turbine must add at least", unit: "%", scale: 100, value: p.share, start: START.share, set: set("share"), hint: "of its energy without wakes" }),
      numberField({ label: "Losses other than wakes", unit: "%", scale: 100, value: p.newLosses, start: START.newLosses, set: set("newLosses") })),
    h("details", {}, h("summary", {}, "Spacing, turbulence and search"),
      h("div", { class: "fields" },
        numberField({ label: "Spacing along the wind", unit: "rotors", value: p.along, start: START.along, set: set("along") }),
        numberField({ label: "Spacing across the wind", unit: "rotors", value: p.across, start: START.across, set: set("across") }),
        numberField({ label: "Direction of the spacing", unit: "°", value: p.direction, set: set("direction"), placeholder: "prevailing", hint: "Empty: the prevailing wind." }),
        numberField({ label: "Turbulence intensity", unit: "%", scale: 100, value: p.turbulence, start: START.turbulence, set: set("turbulence") }),
        selectField({ label: "Search", value: p.effort, options: Object.entries(EFFORT).map(([k, v]) => [k, v.name]), set: set("effort") }),
        numberField({ label: "Seed", value: p.seed, start: 1, set: set("seed"), hint: "The same seed gives the same layout." }))),
    h("details", { open: Boolean(p.lib) }, h("summary", {}, "Use another wind climate"),
      h("p", { class: "hint" }, "For places without saved data: a .lib file from globalwindatlas.info. It holds one climate for the whole site, without its hills."),
      p.lib ? [h("div", { class: "row" }, h("span", {}, p.lib.name), button("Remove", act.dropLib, { class: "btn link" })),
        h("div", { class: "fields" },
          numberField({ label: "Roughness length", unit: "m", value: p.lib.roughness, set: (v) => { p.lib.roughness = v; act.changed(); }, hint: "0.03 open farmland, 0.1 with hedges, 0.4 villages or woods" }),
          numberField({ label: "Air density", unit: "kg/m³", value: p.lib.density, set: (v) => { p.lib.density = v; act.changed(); } }))]
        : fileButton({ label: "Upload a .lib file", accept: ".lib,.gwc,.txt", read: act.openLib })));
}


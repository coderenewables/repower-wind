// The page: holds the project, redraws the form, the map and the result, and runs the calculation.

import { DATA } from "./data.js";
import { layoutCsv, layoutGeoJson } from "./exports.js";
import { download, fromFile, query } from "./features.js";
import { simplify } from "./geo.js";
import { energyUnit, guessColumns, parseTable } from "./layout.js";
import { workerPool } from "./optimise.js";
import { newProject, problemsOf, readProject, writeProject } from "./project.js";
import { calculate, featureBox, findNeighbours, projectionOf, siteOf } from "./run.js";
import { candidates, readOutline, Setbacks } from "./site.js";
import { button, h, put, save, say } from "./ui/dom.js";
import { FarmMap, legend } from "./ui/map.js";
import { report } from "./ui/report.js";
import { resultCards } from "./ui/result.js";
import { columnsCard, farmCard, futureCard, neighboursCard, rulesCard, siteCard, uploadCard } from "./ui/steps.js";
import { compile } from "./wake.js";
import { readLib } from "./wind.js";

const $ = (id) => document.getElementById(id);
const state = { upload: null, neighbours: null, result: null, stale: false, running: null, error: null, loading: false, featureNote: null, outlineError: null, background: false, mode: "look", edits: 0, report: false };
let project = newProject();
let map;
let kernel;

// Leaving a field for a button changes the project between the press and the click. A button drawn
// anew in between would miss the click, so the drawing waits for it.
const waiting = new Set();
let pressed = false;
addEventListener("mousedown", (e) => { pressed = Boolean(e.target.closest("button, a, summary, .check, .map")); }, true);
for (const end of ["mouseup", "dragend", "contextmenu"]) {
  addEventListener(end, () => setTimeout(() => {
    pressed = false;
    const draws = [...waiting];
    waiting.clear();
    draws.forEach((draw) => draw());
  }), true);
}
const afterClick = (draw) => (pressed ? waiting.add(draw) : draw());

// ---------------------------------------------------------------- what the user can do
const act = {
  redraw: () => afterClick(drawSteps),

  /** `preset`: what else the sample comes with; an uploaded file never brings specs of its own. */
  openLayout(name, text, preset = {}) {
    try {
      const table = parseTable(text);
      const columns = guessColumns(table.header);
      state.upload = { file: name, table, columns, options: { unit: energyUnit(table.header[columns.aep]) }, preset };
      state.error = null;
    } catch (e) {
      state.upload = null;
      state.error = e.message;
    }
    drawSteps();
  },

  useLayout(turbines) {
    project = { ...project, file: state.upload.file, turbines, keep: [], ...state.upload.preset };
    if (turbines.every((t) => t.aep > 0)) project.total = null;
    state.upload = null;
    opened();
  },

  changeLayout() {
    project = project.sample ? newProject() : { ...project, turbines: [], keep: [], outline: null, features: null };
    state.result = null;
    draw();
  },

  async openSample() {
    const text = await (await fetch(new URL("../samples/ten-old-turbines.csv", DATA))).text();
    act.openLayout("ten-old-turbines.csv", text, {
      sample: true, exportMw: 20, types: { V47: { kw: 660, rotor: 47, hub: 45, curve: null } },
      future: { name: "4.8 MW, 133 m", kw: 4800, rotor: 133, hub: 90, curve: null },
    });
  },

  openProject(_, text) {
    try {
      const read = readProject(text);
      project = read.project;
      Object.assign(state, { upload: null, error: null, result: read.result, stale: false });
      opened();
    } catch (e) {
      project = newProject();
      Object.assign(state, { error: e.message, result: null });
      draw();
    }
  },

  saveCsv: () => state.stale || save(fileName("new-layout.csv"), "text/csv", layoutCsv(project, state.result)),
  saveGeoJson: () => state.stale || save(fileName("new-layout.geojson"), "application/geo+json", layoutGeoJson(project, state.result)),

  openReport() {
    if (state.stale) return;
    state.report = true;
    draw();
    scrollTo(0, 0);
  },

  closeReport() {
    state.report = false;
    draw();
    $("result").scrollIntoView({ block: "nearest" });
  },

  saveProject: () => save(fileName("repowering.json"), "application/json", writeProject(project, state.stale ? null : state.result)),

  startOver() {
    if (!confirm("Clear everything you entered?")) return;
    state.running?.cancel();
    project = newProject();
    Object.assign(state, { upload: null, neighbours: null, result: null, stale: false, error: null, featureNote: null, outlineError: null, mode: "look", report: false });
    draw();
  },

  changed() {
    state.edits++;
    if (state.result) state.stale = true;
    afterClick(refresh);
  },

  toggleKeep(id) {
    project.keep = project.keep.includes(id) ? project.keep.filter((k) => k !== id) : [...project.keep, id];
    drawSteps();
    act.changed();
  },

  surroundings,

  openOutline(_, text) {
    try {
      project.outline = readOutline(text);
      state.outlineError = null;
      const far = siteOf(project).flat(2).every((p) => Math.hypot(p.x, p.y) > 30000);
      if (far) {
        project.outline = null;
        throw new Error("The outline is more than 30 km from the farm.");
      }
      map.fit(project.outline.flat(2));
    } catch (e) {
      state.outlineError = e.message;
    }
    drawSteps();
    act.changed();
  },

  resetOutline() {
    project.outline = null;
    setMode("look");
    drawSteps();
    act.changed();
  },

  async loadFeatures() {
    const projection = projectionOf(project);
    const box = featureBox(project, 300);
    const note = (kind, text, more) => {
      state.featureNote = text && { kind, text, ...more };
      drawSteps();
    };
    state.loading = true;
    try {
      const asked = project;
      const got = await download(box, projection, { tell: (t) => note("", t) });
      if (asked !== project) return; // another farm by now
      setFeatures({ source: "OpenStreetMap", date: got.date, box }, got.features, projection);
      note();
    } catch (e) {
      note("error", e.message, { query: query(box) });
    } finally {
      state.loading = false;
      drawSteps();
    }
    act.changed();
  },

  openFeatures(name, text) {
    const projection = projectionOf(project);
    try {
      setFeatures({ source: name, date: null, box: null }, fromFile(text, projection), projection);
      state.featureNote = null;
    } catch (e) {
      state.featureNote = { kind: "error", text: e.message };
    }
    drawSteps();
    act.changed();
  },

  dropFeatures() {
    project.features = null;
    drawSteps();
    act.changed();
  },

  openLib(name, text) {
    try {
      readLib(text);
      project.lib = { name, text, roughness: null, density: null };
      state.error = null;
    } catch (e) {
      state.error = e.message;
    }
    drawSteps();
    act.changed();
  },

  dropLib() {
    project.lib = null;
    drawSteps();
    act.changed();
  },
};

const fileName = (end) => `${(project.name || project.file.replace(/\.\w+$/, "") || "project").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "")}-${end}`;

/** Features are kept in degrees, so that a project file can hold them. */
function setFeatures(about, features, projection) {
  const round = (p) => ({ lat: Number(p.lat.toFixed(6)), lon: Number(p.lon.toFixed(6)) });
  project.features = { ...about, list: features.map((f) => ({ ...f, segments: f.segments.map((s) => s.map((p) => round(projection.toMap(p)))) })) };
}

async function surroundings() {
  const asked = project;
  state.neighbours = null;
  try {
    const found = await findNeighbours(asked);
    if (asked !== project) return;
    state.neighbours = found;
  } catch (e) {
    state.neighbours = { error: `The list of turbines could not be read: ${e.message}`, groups: [], neighbours: [], unsure: [] };
  }
  drawSteps();
  refresh();
}

function opened() {
  draw();
  map.fit(project.outline?.flat(2) ?? project.turbines);
  surroundings();
}

// ---------------------------------------------------------------- the calculation
async function run() {
  if (problemsOf(project).length) return;
  const pools = new Set();
  const cores = Math.max(1, Math.min((navigator.hardwareConcurrency || 2) - 1, 8));
  const stage = h("span", {});
  const bar = h("progress", { max: 1 });
  const running = { stop: false, stage, bar, cancel() { running.stop = true; pools.forEach((p) => p.close()); } };
  setMode("look");
  state.running = running;
  state.error = null;
  const { edits } = state;
  drawRun();
  try {
    kernel ??= compile(await (await fetch(new URL("../wasm/wake.wasm", import.meta.url))).arrayBuffer());
    const result = await calculate(structuredClone(project), {
      module: await kernel,
      makePool: (setup, size = cores) => {
        if (running.stop) throw new Error("stopped");
        const pool = workerPool(setup, size);
        pools.add(pool);
        return { run: pool.run, close() { pools.delete(pool); pool.close(); } };
      },
      tell: (t) => {
        stage.textContent = `${t.stage} …`;
        if (t.done === null) bar.removeAttribute("value");
        else bar.value = t.done;
      },
    });
    if (!running.stop) Object.assign(state, { result, stale: edits !== state.edits });
  } catch (e) {
    if (!running.stop) {
      state.error = e.message;
      console.error(e);
    }
  }
  if (state.running !== running) return; // started over meanwhile
  state.running = null;
  refresh();
  if (state.result && !state.error && !running.stop) $("result").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

// ---------------------------------------------------------------- drawing
const ready = () => project.turbines.length > 0 && !state.upload;

function drawSteps() {
  const boxes = () => [...$("steps").querySelectorAll("input, select, button")];
  const at = boxes().indexOf(document.activeElement);
  drawCards();
  if (at >= 0) boxes()[at]?.focus({ preventScroll: true });
}

function drawCards() {
  const context = { project, state, act };
  const error = state.error && !ready() ? say("error", state.error) : null;
  if (state.upload) return put($("steps"), columnsCard(context), error);
  if (!ready()) return put($("steps"), uploadCard(context), error);
  // keeps open what was open when the cards are drawn again
  const open = [...$("steps").querySelectorAll("details")].map((d) => d.open);
  put($("steps"), farmCard(context), futureCard(context), neighboursCard(context), siteCard(context), rulesCard(context), h("section", { class: "card", id: "run" }));
  $("steps").querySelectorAll("details").forEach((d, i) => { if (open[i]) d.open = true; });
  drawRun();
}

function drawRun() {
  const box = $("run");
  if (!box) return;
  if (state.running) return put(box, h("div", { class: "progress", role: "status" }, state.running.stage, state.running.bar), button("Stop", () => state.running?.cancel()));
  const problems = problemsOf(project);
  put(box, button(state.result ? "Calculate again" : "Calculate", run, { class: "btn main", disabled: problems.length > 0 }),
    problems.length > 0 && say("", "Still needed:", h("ul", {}, problems.map((p) => h("li", {}, p)))),
    state.error && say("error", state.error));
}

function drawMap() {
  if (!ready()) return;
  const projection = projectionOf(project);
  const site = siteOf(project, projection);
  const degrees = site.map((rings) => rings.map((r) => r.map((p) => projection.toMap(p))));
  const { features, distances, future } = project;
  map.turbines(project.turbines, project.keep);
  map.neighbours(state.neighbours?.neighbours ?? []);
  map.site(degrees);
  map.features(features?.list ?? []);
  let spots = [];
  if (features && future.rotor > 0) {
    const plane = features.list.map((f) => ({ ...f, segments: f.segments.map((s) => s.map((p) => projection.toPlane(p))) }));
    spots = candidates(site, new Setbacks(plane, distances), Math.max(future.rotor / 2, 40), 4000).points.map((p) => projection.toMap(p));
  }
  map.spots(spots);
  const result = state.stale ? null : state.result;
  map.fresh(result?.new.turbines ?? [], future.rotor);
  put($("legend"), legend({ neighbours: state.neighbours?.neighbours.length ?? 0, spots: spots.length, fresh: result?.new.turbines.length, features, background: state.background }));
  if (state.mode === "edit") map.edit(true);
}

function setMode(mode) {
  if (state.mode === "draw" && mode !== "draw") {
    const ring = map.finish();
    if (ring && mode === "drawn") {
      project.outline = [[ring]];
      drawSteps();
    }
  }
  if (mode === "edit" && !project.outline) {
    // the automatic outline has round corners: fewer points are easier to drag
    const projection = projectionOf(project);
    project.outline = siteOf(project, projection).map((rings) => rings.map((r) => simplify(r, 15).map((p) => projection.toMap(p))));
    drawSteps();
  }
  state.mode = mode === "drawn" ? "look" : mode;
  map.edit(state.mode === "edit");
  if (mode === "draw") map.draw();
  drawTools();
  if (mode === "drawn" || mode === "edit") act.changed();
}

function drawTools() {
  const { mode } = state;
  put($("map-tools"),
    button(state.background ? "Hide the background map" : "Show the background map", () => {
      state.background = !state.background;
      map.background(state.background);
      drawTools();
      drawMap();
    }),
    mode === "draw" ? button("Finish the outline", () => setMode("drawn"), { "aria-pressed": "true" })
      : button(mode === "edit" ? "Done with the outline" : "Edit the outline", () => setMode(mode === "edit" ? "look" : "edit"), { "aria-pressed": String(mode === "edit") }),
    mode === "draw" ? button("Cancel", () => { map.finish(); state.mode = "look"; drawTools(); drawMap(); }) : button("Draw a new outline", () => setMode("draw")));
}

function drawResult() {
  put($("result"), ready() && state.result ? resultCards(project, state.result, { stale: state.stale, act }) : []);
}

/** After a change: all but the form, whose boxes would lose the cursor. */
function refresh() {
  drawMap();
  drawRun();
  drawResult();
}

function draw() {
  const on = ready();
  const reading = on && state.report && state.result;
  $("main").hidden = reading;
  $("report").hidden = !reading;
  document.title = reading ? fileName("repowering") : "WindSwap: wind farm repowering";
  if (reading) {
    put($("actions"), button("Back", act.closeReport), button("Print or save as PDF", () => print()));
    return put($("report"), report(project, state.result));
  }
  put($("actions"), on && button("Save the project", act.saveProject), (on || state.upload) && button("Start over", act.startOver));
  $("main").classList.toggle("start", !on);
  $("map-box").hidden = !on;
  $("legend").hidden = !on;
  if (on) {
    map ??= new FarmMap($("map"), {
      toggleKeep: act.toggleKeep,
      setOutline: (polygons) => { project.outline = polygons; act.changed(); },
    });
    drawTools();
  }
  drawSteps();
  drawMap();
  drawResult();
}

// on paper there is nothing to click
addEventListener("beforeprint", () => $("report").querySelectorAll("details").forEach((d) => { d.open = true; }));

draw();

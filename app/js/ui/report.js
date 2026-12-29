// The report: one page to read, print or save as PDF.

import { EFFORT } from "../optimise.js";
import { exportLimit, untouched } from "../project.js";
import { ruledOut } from "../run.js";
import { energyChart, layoutMap, shareChart, windRose } from "./charts.js";
import { h, number, percent, signed } from "./dom.js";
import { capacityFactor, newTable, remarkList, STOPS, tiles, wakeLoss } from "./result.js";

const part = (title, ...content) => h("section", { class: "part" }, h("h2", {}, title), ...content);
/** `text`: the columns that hold words, set to the left. */
const table = (head, rows, text = [0]) => h("div", { class: "scroll" }, h("table", {},
  h("thead", {}, h("tr", {}, head.map((t, i) => h("th", { scope: "col", class: text.includes(i) && "text" }, t)))),
  h("tbody", {}, rows.map((row) => h("tr", {}, row.map((v, i) => h("td", { class: text.includes(i) && "text" }, v)))))));
const facts = (rows) => h("dl", {}, rows.filter(Boolean).map(([k, v]) => h("div", {}, h("dt", {}, k), h("dd", {}, v))));
const list = (items) => h("ul", {}, items.map((t) => h("li", {}, t)));
const shift = (factor) => (Math.abs(factor - 1) < 5e-5 ? "none" : `${signed((factor - 1) * 100, 1)} %`);

const FROM = {
  turbine: "the energy given for each turbine",
  farm: "the energy given for the whole farm",
  speed: "the wind speeds given for the turbines",
  none: "nothing: no energy or wind speed was given",
};
const CURVE = { "uploaded curve": "uploaded", "basic specs": "made from the specs", "power curve": "derived from the power curve" };

export function report(project, r) {
  const p = project;
  const [a, b] = [r.old.totals, r.new.totals];
  const gone = r.old.turbines.filter((t) => !t.keep).length;
  const left = untouched(p);
  const { curve, checked } = r.search;
  const chosen = r.new.turbines.length;
  const c = r.calibration;
  const row = (t) => [t.id, t.type, t.given ? number(t.given) : "", number(t.aep), number(t.atlas, 2), number(t.speed, 2), percent(wakeLoss(t)), t.keep ? "stays" : "removed"];
  const spec = (name, s, from) => [name, number(s.kw), number(s.rotor), number(s.hub), CURVE[from.power], CURVE[from.thrust]];

  return h("article", { class: "report" },
    h("header", {},
      h("h1", {}, p.name || "Repowering study"),
      h("p", { class: "hint" }, `${p.name ? "Repowering study, " : ""}${r.calculated}. A first study made with repower-it, not a yield assessment.`),
      p.sample && h("p", { class: "hint" }, "This is the app's sample: real positions, invented energies.")),
    h("p", { class: "lead" }, chosen
      ? `${number(chosen)} new turbine${chosen > 1 ? "s" : ""} of ${number(p.future.kw / 1000, 1)} MW replace${chosen > 1 ? "" : "s"} ${gone === a.turbines ? `all ${number(gone)}` : `${number(gone)} of the ${number(a.turbines)}`} existing ones. The farm then produces ${number(b.aep / 1000, 1)} GWh a year instead of ${number(a.aep / 1000, 1)}, ${number(b.aep / a.aep, 1)} times as much.`
      : "No new turbine fits under these rules."),
    tiles(r),
    h("p", { class: "hint" }, "Energies are long-term yearly means after wakes and other losses, without a range of uncertainty."),
    remarkList(p, r),
    h("div", { class: "pair" }, layoutMap(p, r, false), layoutMap(p, r, true)),
    h("p", { class: "legend" }, [["old", "Existing"], ["new", "New, with rotor"], ["other", "Neighbour"], ["unknown", "Neighbour left out"]].map(([k, t]) => h("span", {}, h("i", { class: `mark ${k}` }), t)),
      p.features && h("span", {}, "Thin lines: houses, roads, power lines, water")),

    part("Old and new",
      table(["", "Today", "New farm", "Change"], [
        ["Turbines", number(a.turbines), number(b.turbines), signed(b.turbines - a.turbines)],
        ["Power (MW)", number(a.mw, 1), number(b.mw, 1), signed(b.mw - a.mw, 1)],
        ["Energy (GWh a year)", number(a.aep / 1000, 1), number(b.aep / 1000, 1), signed((b.aep - a.aep) / 1000, 1)],
        ["Capacity factor", percent(capacityFactor(a)), percent(capacityFactor(b)), `${signed((capacityFactor(b) - capacityFactor(a)) * 100, 1)} points`],
        ["Lost to wakes", percent(wakeLoss(a)), percent(wakeLoss(b)), `${signed((wakeLoss(b) - wakeLoss(a)) * 100, 1)} points`],
        ["Other losses", percent(p.oldLosses), percent(p.newLosses), `${signed((p.newLosses - p.oldLosses) * 100, 1)} points`],
      ])),

    curve.length > 0 && part("How many turbines",
      h("p", {}, `${number(chosen)} new turbines. ${STOPS[r.search.stop]} The export limit of ${number(exportLimit(p), 1)} MW leaves room for ${number(r.search.most)}.`),
      h("div", { class: "pair" }, energyChart(curve, chosen), shareChart(curve, chosen, p.share)),
      h("p", { class: "hint" }, "Both charts show the first pass of the search, which adds one turbine at a time. The layouts next to the chosen number are then improved, so the final energy is a little higher."),
      h("details", {}, h("summary", {}, "The numbers"), table(["New turbines", "First pass (GWh a year)", "The last one adds", "Improved (GWh a year)", "The last one adds"], curve.map((s) => {
        const better = checked.find((q) => q.count === s.count);
        return [s.count, number(s.energy / 1000, 2), percent(s.share), better ? number(better.energy / 1000, 2) : "", better ? percent(better.share) : ""];
      })))),

    r.new.turbines.length + r.new.kept.length > 0 && part("New layout", newTable(r)),

    part("Existing farm",
      table(["Turbine", "Type", "Given (MWh a year)", "Calculated", "Atlas wind (m/s)", "Corrected", "Lost to wakes", ""], r.old.turbines.map(row), [0, 1]),
      h("p", { class: "hint" }, `“Calculated” is after wakes and other losses, with the corrected wind at hub height.${p.afterLosses || c.from === "none" || c.from === "speed" ? "" : " The energy given is before other losses, so it is higher."}`)),

    part("Wind",
      h("div", { class: "pair" }, windRose(r.wind.freq), facts([
        ["Source", r.wind.source === "atlas" ? "Global Wind Atlas 4, saved in this app" : `uploaded file ${p.lib?.name ?? ""}`],
        ["Mean speed", `${number(r.wind.speed, 2)} m/s at ${number(r.wind.height)} m, mid-site, corrected`],
        ["Air density", `${number(r.wind.density, 3)} kg/m³`],
        ["Corrected by", FROM[c.from]],
        c.from !== "none" && ["Change to the wind speed", c.high - c.low > 5e-4 ? `${shift(c.mean)} on average, from ${shift(c.low)} to ${shift(c.high)} between turbines` : shift(c.mean)],
        ["Turbulence intensity", percent(p.turbulence)],
      ])),
      c.from !== "none" && h("p", { class: "hint" }, "The correction makes the calculated old farm match what was given. The same correction is applied to the new turbines.")),

    part("Turbines", table(["Type", "kW", "Rotor (m)", "Hub (m)", "Power curve", "Thrust curve"], [
      spec(`${p.future.name || "New turbine"} (new)`, p.future, r.curves.new),
      ...Object.entries(r.curves.old).map(([n, from]) => spec(n, p.types[n], from))], [0, 4, 5])),

    part("Site",
      facts([
        ["Outline", p.outline ? "set by the user" : `${number(p.buffer)} m around the existing turbines`],
        ["Area", `${number(r.site.size)} ha${r.site.polygons.length > 1 ? ` in ${r.site.polygons.length} parts` : ""}${r.site.checked ? `, of which ${number(r.site.hectares)} ha are left by the distances` : ""}`],
        ["Possible positions", `${number(r.search.candidates)}, every ${number(r.search.step)} m`],
        ["Houses, roads, power lines, water", r.site.checked ? `from ${r.site.source}${r.site.date ? `, as of ${r.site.date}` : ""}` : "not checked"],
        r.site.checked && ["Ruled out by the distances", ruledOut(r) || "nothing"],
        ["Spacing", `${number(r.spacing.along)} m along ${number(r.spacing.direction)}°/${number((r.spacing.direction + 180) % 360)}°, ${number(r.spacing.across)} m across`],
      ]),
      h("p", { class: "hint" }, "Towers stand inside the outline; rotors may reach over it. The distances are what the user entered or the app's placeholders, not legal requirements.")),

    part("Neighbours",
      h("p", {}, `From OpenStreetMap, ${r.neighbours.date}, up to ${number(p.reach)} km away. ${number(r.neighbours.used.length)} neighbouring turbines cast wakes in both calculations.`),
      r.neighbours.leftOut.length > 0 && [h("p", {}, "Left out, because specs are missing:"), table(["Group", "Turbines", "Missing"], r.neighbours.leftOut.map((g) => [g.name, number(g.count), g.missing.join(", ")]), [0, 2])]),

    left.length > 0 && part("Starting values nobody changed", h("p", {}, "These came with the app. Check that they suit this site."), list(left)),

    part("Method", list([
      "Wind: the atlas's mean speed at each position on its 250 m grid, with the spread over directions and speeds of the atlas cell, then corrected to the existing farm.",
      "Wakes: the Gaussian model of Niayifar and Porté-Agel (2016), in 72 directions and steps of 0.5 m/s.",
      "Power curves from specs: WattOdds' method. Thrust curves that were not uploaded are derived from the power curve.",
      `Search: turbines are added one at a time where they give the most, then the layout is improved by random moves (${EFFORT[p.effort].name.toLowerCase()} search, seed ${p.seed}).`,
    ])),
    part("Not covered", h("p", {}, "Noise, shadow flicker, nature protection, aviation and radar, suitability of the turbine for the site, foundations, roads, cables, grid connection, cost, permits, and the uncertainty of the energy.")),
    part("Sources", list([
      h("span", {}, "Global Wind Atlas 4 and Generalized Wind Climates, DTU Wind and Energy Systems, ", h("a", { href: "https://creativecommons.org/licenses/by/4.0/" }, "CC BY 4.0"), ". Resampled and rounded for this app."),
      h("span", {}, "Turbines, houses, roads, power lines, water: © ", h("a", { href: "https://www.openstreetmap.org/copyright" }, "OpenStreetMap contributors"), ", ODbL."),
    ])));
}

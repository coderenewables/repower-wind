// The result beside the map: the main numbers, what to know about them, and the new turbines.

import { remarks } from "../run.js";
import { button, h, number, percent, say, signed } from "./dom.js";

const HOURS = 8766;
export const capacityFactor = (t) => (t.mw ? t.aep / (t.mw * HOURS) : 0);
export const wakeLoss = (t) => (t.free ? 1 - t.net / t.free : 0);

export const STOPS = {
  limit: "The export limit allows no more.",
  share: "One more turbine would add less than the set share of its energy.",
  space: "The site has no room for more.",
};

const tile = (what, value, from) => h("div", { class: "tile" }, h("span", { class: "what" }, what), h("span", { class: "value" }, value), h("span", { class: "from" }, from));

export const tiles = (r) => {
  const [a, b] = [r.old.totals, r.new.totals];
  return h("div", { class: "tiles" },
    tile("Annual energy", `${number(b.aep / 1000, 1)} GWh`, `today ${number(a.aep / 1000, 1)} GWh (${signed((b.aep / a.aep - 1) * 100)}\u00a0%)`),
    tile("Turbines", number(b.turbines), `today ${number(a.turbines)}${r.new.kept.length ? `, ${r.new.kept.length} ${r.new.kept.length === 1 ? "stays" : "stay"}` : ""}`),
    tile("Power", `${number(b.mw, 1)} MW`, `today ${number(a.mw, 1)} MW`),
    tile("Capacity factor", percent(capacityFactor(b)), `today ${percent(capacityFactor(a))}`),
    tile("Lost to wakes", percent(wakeLoss(b)), `today ${percent(wakeLoss(a))}`));
};

export const remarkList = (project, r) => h("div", { class: "remarks" }, remarks(project, r).sort((a, b) => (a.level === b.level ? 0 : a.level === "warning" ? -1 : 1)).map((x) => say(x.level, x.text)));

const position = (t) => `${t.lat.toFixed(5)}, ${t.lon.toFixed(5)}`;

export const newTable = (r) => h("div", { class: "scroll" }, h("table", {},
  h("thead", {}, h("tr", {}, ["Turbine", "Latitude, longitude", "Wind at hub (m/s)", "Lost to wakes", "GWh a year"].map((t) => h("th", { scope: "col" }, t)))),
  h("tbody", {}, r.new.turbines.map((t) => h("tr", {}, h("td", {}, t.id), h("td", {}, position(t)), h("td", {}, number(t.speed, 2)), h("td", {}, percent(wakeLoss(t))), h("td", {}, number(t.aep / 1000, 1)))),
    r.new.kept.map((t) => h("tr", {}, h("td", {}, `${t.id} (stays)`), h("td", {}, position(t)), h("td", {}, number(t.speed, 2)), h("td", {}, percent(wakeLoss(t))), h("td", {}, number(t.aep / 1000, 1)))))));

export function resultCards(project, r, { stale, act }) {
  return [h("section", { class: "card" },
    h("h2", {}, "Result"),
    stale && say("warning", "You changed something since. Calculate again to update the result."),
    tiles(r),
    h("p", { class: "hint" }, `After wakes and other losses. ${r.new.turbines.length ? STOPS[r.search.stop] : ""}`),
    remarkList(project, r),
    h("div", { class: "row" },
      button("Open the report", act.openReport, { class: "btn main", disabled: stale }),
      button("Layout as CSV", act.saveCsv, { disabled: stale }),
      button("Layout as GeoJSON", act.saveGeoJson, { disabled: stale }))),
  r.new.turbines.length + r.new.kept.length > 0 && h("section", { class: "card" }, h("h2", {}, "New layout"), newTable(r))].filter(Boolean);
}
